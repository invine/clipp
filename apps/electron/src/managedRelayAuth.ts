import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  executeLoginGrantExchange,
  loginGrantSuccessor,
  parseLoginGrantRecoveryState,
  prepareLoginGrantExchange,
  probeLoginGrantRecovery,
  type LoginGrantExchangeSource,
  type LoginGrantRecoveryState,
  type LoginGrantTokenReply,
  type PendingLoginGrantExchange,
} from "../../../packages/core/network/loginGrantRecovery.js";
import type { RelayIncidentContext } from "../../../packages/core/network/relaySignInIncidents.js";
import {
  logRelayAccess,
  relayAccessReporter,
  type RelayAccessReporter,
} from "../../../packages/core/network/managedRelayDiagnostics.js";
import { canonicalDiscoveryUrl } from "../../../packages/core/network/managedRelays.js";
import {
  RelayAccessError,
  parseManagedRelayTokenResponse,
  relayRefreshWasRefused,
  type ManagedRelayTokenResponse,
  type RelayAccessFailureCode,
} from "../../../packages/core/network/managedRelayTokens.js";

type CredentialStorage = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
};

type Protection = {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};

type Options = {
  storage: CredentialStorage;
  protection: Protection;
  openExternal(url: string): Promise<void>;
  postToken?(url: string, params: URLSearchParams): Promise<unknown>;
  isOnline?(): boolean;
  now?(): number;
};

type Credential = {
  refresh: string;
  access: string;
  accessExpiresAt: number;
  recoverySecret?: string;
  memoryOnly?: boolean;
};
const recoveryPrefix = "clipp-login-grant-v1:";
const warning =
  "Credential is held in memory only; sign in again after restart.";

class TokenExchangeError extends Error {
  constructor(readonly httpStatus: number) {
    super(
      httpStatus === 400 || httpStatus === 401
        ? "invalid_credentials"
        : "token_exchange_failed"
    );
  }
}

/** Keep only allowlisted diagnostics; error messages can contain credentials. */
function renewalFailureReason(error: unknown): string {
  if (!(error instanceof Error)) return "token_exchange_failed";
  const status = (error as Error & { httpStatus?: unknown }).httpStatus;
  if (
    typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
  )
    return `HTTP ${status}`;
  if (error.name === "TimeoutError") return "network_timeout";
  if (error.name === "AbortError") return "request_aborted";
  const cause = (error as Error & { cause?: { code?: unknown } }).cause;
  switch (cause?.code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "dns_lookup_failed";
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
    case "UND_ERR_HEADERS_TIMEOUT":
    case "UND_ERR_BODY_TIMEOUT":
      return "network_timeout";
    case "ECONNRESET":
    case "UND_ERR_SOCKET":
      return "connection_reset";
    case "ECONNREFUSED":
      return "connection_refused";
    case "CERT_HAS_EXPIRED":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "ERR_TLS_CERT_ALTNAME_INVALID":
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
      return "tls_verification_failed";
  }
  if (
    [
      "invalid_credentials",
      "invalid_token_response",
      "token_response_too_large",
    ].includes(error.message)
  )
    return error.message;
  if (error instanceof SyntaxError) return "invalid_token_response";
  return "token_exchange_failed";
}

function refreshNotSent(
  error: unknown,
  reason: string
): RelayAccessFailureCode | undefined {
  if (error instanceof RelayAccessError && error.requestWasNotSent)
    return error.code;
  if (reason === "dns_lookup_failed") return reason;
  if (reason === "connection_refused" || reason === "tls_verification_failed")
    return "refresh_not_sent";
  const cause = (
    error as { cause?: { code?: unknown; syscall?: unknown } } | null
  )?.cause;
  if (cause?.syscall === "connect" || cause?.code === "UND_ERR_CONNECT_TIMEOUT")
    return "refresh_not_sent";
}

function tokenEndpoint(discoveryUrl: string): string {
  return new URL("/oauth/token", discoveryUrl).href;
}

async function fetchTokenReply(
  url: string,
  params?: URLSearchParams
): Promise<LoginGrantTokenReply> {
  const response = await fetch(url, {
    method: params ? "POST" : "GET",
    redirect: "manual",
    cache: "no-store",
    ...(params && {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const reader = response.body?.getReader();
  if (!reader) return { status: response.status, body: undefined };
  const buffer = new Uint8Array(16_384);
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (length + next.value.length > buffer.length) {
        void reader.cancel().catch(() => undefined);
        return { status: response.status, body: undefined };
      }
      buffer.set(next.value, length);
      length += next.value.length;
    }
  } finally {
    reader.releaseLock();
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(buffer.subarray(0, length)));
  } catch {
    // A relay can be old or return an incomplete body after committing.
  }
  return { status: response.status, body };
}

async function postToken(
  url: string,
  params: URLSearchParams
): Promise<unknown> {
  const reply = await fetchTokenReply(url, params);
  if (reply.status < 200 || reply.status >= 300)
    throw new TokenExchangeError(reply.status);
  return reply.body;
}

function savedRecoveryState(
  decrypted: string
): LoginGrantRecoveryState | undefined {
  try {
    return parseLoginGrantRecoveryState(
      JSON.parse(decrypted.slice(recoveryPrefix.length))
    );
  } catch {
    return undefined;
  }
}

export function createElectronManagedRelayAuth(options: Options) {
  const now = options.now ?? Date.now;
  const credentials = new Map<string, Credential>();
  const exchanges = new Map<string, PendingLoginGrantExchange>();
  const loaded = new Set<string>();
  const lost = new Map<string, RelayAccessFailureCode>();
  const credentialGeneration = new Map<string, number>();
  const writes = new Map<string, Set<Promise<void>>>();
  const warnings = new Map<string, string>();
  const refreshFlights = new Map<string, Promise<string | null>>();
  const logins = new Map<string, Promise<void>>();
  const listeners = new Map<string, Server>();
  const cancelPending = new Map<string, (error: Error) => void>();
  const loginGeneration = new Map<string, number>();
  const requestTokens = options.postToken ?? postToken;

  async function trackWrite(url: string, write: Promise<void>): Promise<void> {
    const pending = writes.get(url) ?? new Set<Promise<void>>();
    pending.add(write);
    writes.set(url, pending);
    try {
      await write;
    } finally {
      pending.delete(write);
      if (pending.size === 0 && writes.get(url) === pending) writes.delete(url);
    }
  }

  function key(url: string): string {
    return `managedRelayRefresh:${encodeURIComponent(canonicalDiscoveryUrl(url))}`;
  }

  function usesMemoryOnlyBackend(): boolean {
    const backend = options.protection.getSelectedStorageBackend?.();
    return (
      backend === "basic_text" ||
      (process.platform === "linux" && backend === "unknown")
    );
  }

  function canPersist(): boolean {
    try {
      return (
        options.protection.isEncryptionAvailable() && !usesMemoryOnlyBackend()
      );
    } catch {
      return false;
    }
  }

  function decryptCredential(ciphertext: Buffer): string | undefined {
    if (!canPersist())
      throw new RelayAccessError("credential_storage_unavailable");
    try {
      return options.protection.decryptString(ciphertext);
    } catch {
      const probe = "clipp credential storage availability";
      try {
        const encoded = options.protection.encryptString(probe);
        if (options.protection.decryptString(encoded) !== probe)
          throw new Error("protection_probe_failed");
      } catch {
        throw new RelayAccessError("credential_storage_unavailable");
      }
      // Recheck the original after confirming protection is usable. A keychain
      // can become accessible between the first attempt and the availability check.
      try {
        return options.protection.decryptString(ciphertext);
      } catch {
        return undefined;
      }
    }
  }

  async function load(url: string, report: RelayAccessReporter): Promise<void> {
    if (loaded.has(url)) return;
    const generation = credentialGeneration.get(url) ?? 0;
    let stored: string | null;
    try {
      stored = await options.storage.get(key(url));
    } catch {
      report({ phase: "credential_read", state: "unavailable" }, now());
      throw new RelayAccessError("credential_storage_unavailable");
    }
    if ((credentialGeneration.get(url) ?? 0) !== generation) return;
    if (stored === null) {
      report({ phase: "credential_read", state: "missing" }, now());
      loaded.add(url);
      return;
    }

    const ciphertext = Buffer.from(stored, "base64");
    if (ciphertext.length && ciphertext.toString("base64") === stored) {
      let decrypted: string | undefined;
      try {
        decrypted = decryptCredential(ciphertext);
      } catch (error) {
        report({ phase: "credential_read", state: "unavailable" }, now());
        throw error;
      }
      if (decrypted) {
        if (!decrypted.startsWith(recoveryPrefix)) {
          credentials.set(url, {
            refresh: decrypted,
            access: "",
            accessExpiresAt: 0,
          });
          report({ phase: "credential_read", state: "ready" }, now());
          loaded.add(url);
          return;
        }
        const state = savedRecoveryState(decrypted);
        if (state) {
          if (state.kind === "pending") {
            exchanges.set(url, state.exchange);
          } else {
            credentials.set(url, {
              refresh: state.refreshToken,
              recoverySecret: state.recoverySecret,
              access: "",
              accessExpiresAt: 0,
            });
          }
          report({ phase: "credential_read", state: state.kind }, now());
          loaded.add(url);
          return;
        }
      }
    }
    await eraseProtectedCredential(url);
    if ((credentialGeneration.get(url) ?? 0) !== generation) return;
    report({ phase: "credential_read", state: "lost" }, now());
    lost.set(url, "credential_lost");
    warnings.set(url, "Saved credential could not be read; sign in again.");
    loaded.add(url);
  }

  async function eraseProtectedCredential(url: string): Promise<void> {
    try {
      await trackWrite(url, options.storage.delete(key(url)));
    } catch {
      throw new RelayAccessError("credential_storage_unavailable");
    }
  }

  function publishTokens(
    url: string,
    token: ManagedRelayTokenResponse,
    recoverySecret?: string
  ): void {
    credentials.set(url, {
      refresh: token.refresh_token,
      access: token.access_token,
      accessExpiresAt: now() + token.expires_in * 1_000,
      recoverySecret,
    });
    exchanges.delete(url);
    loaded.add(url);
    lost.delete(url);
  }

  async function acceptTokens(
    url: string,
    raw: unknown,
    report: RelayAccessReporter,
    recoverySecret?: string
  ): Promise<void> {
    url = canonicalDiscoveryUrl(url);
    const token = parseManagedRelayTokenResponse(raw);
    const generation = credentialGeneration.get(url) ?? 0;
    publishTokens(url, token, recoverySecret);
    await saveRefresh(
      url,
      token.refresh_token,
      generation,
      report,
      recoverySecret
    );
  }

  async function saveRefresh(
    url: string,
    refresh: string,
    generation: number,
    report: RelayAccessReporter,
    recoverySecret?: string
  ): Promise<void> {
    const noteMemoryOnly = () => {
      if ((credentialGeneration.get(url) ?? 0) !== generation) return;
      const credential = credentials.get(url);
      if (credential?.refresh === refresh && !recoverySecret)
        credential.memoryOnly = true;
      warnings.set(url, warning);
    };
    const write = (async () => {
      if (!canPersist()) {
        await options.storage.delete(key(url));
        noteMemoryOnly();
        report(
          { phase: "credential_write", state: "ready", outcome: "failed" },
          now()
        );
        return;
      }
      try {
        await options.storage.set(
          key(url),
          options.protection
            .encryptString(
              recoverySecret
                ? recoveryPrefix +
                    JSON.stringify({
                      version: 1,
                      kind: "ready",
                      refreshToken: refresh,
                      recoverySecret,
                    } satisfies LoginGrantRecoveryState)
                : refresh
            )
            .toString("base64")
        );
        if ((credentialGeneration.get(url) ?? 0) === generation)
          warnings.delete(url);
        report(
          { phase: "credential_write", state: "ready", outcome: "saved" },
          now()
        );
      } catch {
        report(
          { phase: "credential_write", state: "ready", outcome: "failed" },
          now()
        );
        await options.storage.delete(key(url)).catch(() => undefined);
        noteMemoryOnly();
      }
    })();
    await trackWrite(url, write);
  }

  async function detectRecovery(
    url: string,
    allowMemoryOnly: boolean
  ): Promise<boolean> {
    if (options.postToken) return false;
    if (allowMemoryOnly) {
      try {
        if (usesMemoryOnlyBackend()) return false;
      } catch {
        throw new RelayAccessError("credential_storage_unavailable");
      }
    }
    return probeLoginGrantRecovery(async () => {
      try {
        return await fetchTokenReply(tokenEndpoint(url));
      } catch (error) {
        throw new RelayAccessError(
          refreshNotSent(error, renewalFailureReason(error)) ??
            "refresh_not_sent"
        );
      }
    });
  }

  async function persistRecovery(
    url: string,
    state: LoginGrantRecoveryState,
    report: RelayAccessReporter
  ): Promise<void> {
    try {
      if (!canPersist()) throw new Error("protection_unavailable");
      const encrypted = options.protection.encryptString(
        recoveryPrefix + JSON.stringify(state)
      );
      await trackWrite(
        url,
        options.storage.set(key(url), encrypted.toString("base64"))
      );
      report(
        { phase: "credential_write", state: state.kind, outcome: "saved" },
        now()
      );
    } catch {
      report(
        { phase: "credential_write", state: state.kind, outcome: "failed" },
        now()
      );
      throw new RelayAccessError("credential_storage_unavailable");
    }
  }

  async function finishRecovery(
    url: string,
    exchange: PendingLoginGrantExchange,
    mode: "initial" | "recover",
    owned: () => boolean,
    report: RelayAccessReporter,
    signal?: AbortSignal
  ): Promise<string | null> {
    if (!owned()) return null;
    let token: ManagedRelayTokenResponse;
    try {
      token = await executeLoginGrantExchange(
        "electron",
        exchange,
        async (form, phase) => {
          if (!owned() || signal?.aborted)
            throw new RelayAccessError("refresh_not_sent");
          if (options.isOnline?.() === false)
            throw new RelayAccessError("offline");
          report({ phase }, now());
          try {
            return await fetchTokenReply(tokenEndpoint(url), form);
          } catch (error) {
            const reason = refreshNotSent(error, renewalFailureReason(error));
            if (reason) throw new RelayAccessError(reason);
            throw error;
          }
        },
        mode
      );
    } catch (error) {
      if (!owned()) return null;
      if (!(error instanceof RelayAccessError)) throw error;
      report({ phase: "refresh_failed", reason: error.code }, now());
      if (error.requiresLogin) {
        await eraseProtectedCredential(url);
        if (!owned()) return null;
        exchanges.delete(url);
        credentials.delete(url);
        lost.set(url, error.code);
        warnings.set(url, "Relay declined credential renewal. Sign in again.");
      } else {
        warnings.set(
          url,
          "Credential renewal was interrupted. Clipp will retry automatically."
        );
      }
      throw error;
    }
    if (!owned()) return null;
    report({ phase: "exchange_succeeded" }, now());
    await persistRecovery(
      url,
      loginGrantSuccessor(token, exchange.recoverySecret),
      report
    );
    if (!owned()) return null;
    publishTokens(url, token, exchange.recoverySecret);
    warnings.delete(url);
    report({ phase: "refresh_succeeded" }, now());
    return token.access_token;
  }

  async function startRecovery(
    url: string,
    source: LoginGrantExchangeSource,
    owned: () => boolean,
    report: RelayAccessReporter,
    recoverySecret?: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    if (!owned()) return null;
    const exchange = prepareLoginGrantExchange(source, recoverySecret);
    await persistRecovery(
      url,
      { version: 1, kind: "pending", exchange },
      report
    );
    if (!owned()) return null;
    exchanges.set(url, exchange);
    credentials.delete(url);
    loaded.add(url);
    return finishRecovery(url, exchange, "initial", owned, report, signal);
  }

  async function readOrRefresh(
    url: string,
    report: RelayAccessReporter,
    signal?: AbortSignal
  ): Promise<string | null> {
    const generation = credentialGeneration.get(url) ?? 0;
    const ownsCredential = () =>
      (credentialGeneration.get(url) ?? 0) === generation;
    await load(url, report);
    if (!ownsCredential()) return null;
    const credential = credentials.get(url);
    const exchange = exchanges.get(url);
    if (!credential && !exchange) {
      const failure = lost.get(url);
      if (failure) throw new RelayAccessError(failure);
      report({ phase: "credential_unavailable", state: "missing" }, now());
      return null;
    }
    if (exchange)
      return finishRecovery(
        url,
        exchange,
        "recover",
        ownsCredential,
        report,
        signal
      );
    if (!credential) return null;
    if (signal?.aborted) throw new RelayAccessError("refresh_not_sent");
    if (options.isOnline?.() === false) throw new RelayAccessError("offline");
    const supported = await detectRecovery(url, credential.memoryOnly === true);
    if (!ownsCredential()) return null;
    if (signal?.aborted) throw new RelayAccessError("refresh_not_sent");
    if (supported) {
      return startRecovery(
        url,
        { kind: "refresh", refreshToken: credential.refresh },
        ownsCredential,
        report,
        credential.recoverySecret,
        signal
      );
    }
    // A refresh is single-use. Remove the old generation before any ambiguous network outcome.
    try {
      await trackWrite(url, options.storage.delete(key(url)));
    } catch {
      report({ phase: "credential_unavailable", state: "erase_failed" }, now());
      if ((credentialGeneration.get(url) ?? 0) !== generation) return null;
      throw new RelayAccessError("credential_storage_unavailable");
    }
    if ((credentialGeneration.get(url) ?? 0) !== generation) return null;
    credentials.delete(url);
    let responseReceived = false;
    try {
      if (signal?.aborted) throw new RelayAccessError("refresh_not_sent");
      report({ phase: "refresh_started" }, now());
      const token = await requestTokens(
        tokenEndpoint(url),
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: "electron",
          refresh_token: credential.refresh,
        })
      );
      responseReceived = true;
      if ((credentialGeneration.get(url) ?? 0) !== generation) return null;
      report({ phase: "exchange_succeeded" }, now());
      await acceptTokens(url, token, report, credential.recoverySecret);
      if ((credentialGeneration.get(url) ?? 0) !== generation) return null;
      report({ phase: "refresh_succeeded" }, now());
      return credentials.get(url)?.access ?? null;
    } catch (error) {
      if ((credentialGeneration.get(url) ?? 0) !== generation) return null;
      const reason = renewalFailureReason(error);
      report({ phase: "refresh_failed", reason }, now());
      const notSent = responseReceived
        ? undefined
        : refreshNotSent(error, reason);
      if (notSent) {
        // Restore the predecessor only when this attempt could not reach the relay.
        credentials.set(url, credential);
        await saveRefresh(
          url,
          credential.refresh,
          generation,
          report,
          credential.recoverySecret
        );
        if ((credentialGeneration.get(url) ?? 0) !== generation) return null;
        const storageWarning = warnings.get(url);
        warnings.set(
          url,
          `Credential renewal failed (${reason}); retrying automatically.${storageWarning ? ` ${storageWarning}` : ""}`
        );
        throw new RelayAccessError(notSent);
      }
      const httpStatus = (error as { httpStatus?: unknown } | null)?.httpStatus;
      const failure =
        typeof httpStatus === "number" && relayRefreshWasRefused(httpStatus)
          ? "relay_refused_refresh"
          : "refresh_outcome_unknown";
      lost.set(url, failure);
      warnings.set(
        url,
        `Credential renewal failed (${reason}); sign in again.`
      );
      throw new RelayAccessError(failure);
    }
  }

  async function accessToken(
    url: string,
    signal?: AbortSignal,
    diagnostics?: RelayIncidentContext
  ): Promise<string | null> {
    url = canonicalDiscoveryUrl(url);
    const credential = credentials.get(url);
    if (credential?.access && credential.accessExpiresAt > now() + 30_000) {
      logRelayAccess(
        { phase: "cached", expiresAt: credential.accessExpiresAt },
        now()
      );
      return credential.access;
    }
    if (logins.has(url)) throw new RelayAccessError("refresh_not_sent");
    const existing = refreshFlights.get(url);
    if (existing) {
      logRelayAccess({ phase: "refresh_joined" }, now());
      return existing;
    }
    const flight = readOrRefresh(url, relayAccessReporter(diagnostics), signal);
    refreshFlights.set(url, flight);
    try {
      return await flight;
    } finally {
      if (refreshFlights.get(url) === flight) refreshFlights.delete(url);
    }
  }

  async function erase(url: string): Promise<void> {
    url = canonicalDiscoveryUrl(url);
    credentialGeneration.set(url, (credentialGeneration.get(url) ?? 0) + 1);
    cancel(url);
    exchanges.delete(url);
    credentials.delete(url);
    warnings.delete(url);
    lost.delete(url);
    loaded.add(url);
    await Promise.allSettled([...(writes.get(url) ?? [])]);
    await options.storage.delete(key(url));
  }

  async function interactiveLogin(
    url: string,
    diagnostics?: RelayIncidentContext
  ): Promise<void> {
    const report = relayAccessReporter(diagnostics);
    url = canonicalDiscoveryUrl(url);
    const existing = logins.get(url);
    if (existing) return existing;
    const generation = loginGeneration.get(url) ?? 0;
    const credentialVersion = (credentialGeneration.get(url) ?? 0) + 1;
    credentialGeneration.set(url, credentialVersion);
    const login = (async () => {
      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256")
        .update(verifier)
        .digest("base64url");
      const state = randomBytes(32).toString("base64url");
      let server: Server | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let callbackUsed = false;
      try {
        const code = await new Promise<{ code: string; redirect: string }>(
          (resolve, reject) => {
            server = createServer((request, response) => {
              const address = server?.address();
              const port =
                address && typeof address !== "string" ? address.port : 0;
              const redirect = `http://127.0.0.1:${port}/oauth/callback`;
              const rejectCallback = () => {
                response
                  .writeHead(400, { "Cache-Control": "no-store" })
                  .end("Invalid authorization callback");
              };
              if (
                callbackUsed ||
                request.method !== "GET" ||
                request.headers.host !== `127.0.0.1:${port}` ||
                !request.url
              ) {
                rejectCallback();
                return;
              }
              let incoming: URL;
              try {
                incoming = new URL(request.url, redirect);
              } catch {
                rejectCallback();
                return;
              }
              if (
                incoming.pathname !== "/oauth/callback" ||
                incoming.hash ||
                incoming.searchParams.getAll("state").length !== 1 ||
                incoming.searchParams.get("state") !== state
              ) {
                rejectCallback();
                return;
              }
              if (
                incoming.searchParams.getAll("error").length === 1 &&
                incoming.searchParams.get("error") === "access_denied" &&
                incoming.searchParams.size === 2
              ) {
                callbackUsed = true;
                warnings.set(
                  url,
                  "Relay account access is pending or unavailable. Manage the account in the relay portal, then try again."
                );
                response
                  .writeHead(200, {
                    "Cache-Control": "no-store",
                    "Content-Type": "text/plain",
                  })
                  .end(
                    "Relay account access is pending or unavailable. Manage the account in the relay portal, then try again."
                  );
                server?.close();
                reject(new Error("access_denied"));
                return;
              }
              if (
                incoming.searchParams.getAll("code").length !== 1 ||
                !incoming.searchParams.get("code") ||
                incoming.searchParams.size !== 2
              ) {
                rejectCallback();
                return;
              }
              callbackUsed = true;
              response
                .writeHead(200, {
                  "Cache-Control": "no-store",
                  "Content-Type": "text/plain",
                })
                .end("Clipp authorization received. You may close this tab.");
              server?.close();
              resolve({ code: incoming.searchParams.get("code")!, redirect });
            });
            listeners.set(url, server);
            cancelPending.set(url, reject);
            server.once("error", reject);
            server.listen(0, "127.0.0.1", async () => {
              const address = server?.address();
              if (
                !address ||
                typeof address === "string" ||
                address.port < 1024
              ) {
                reject(new Error("invalid_callback_port"));
                return;
              }
              const redirect = `http://127.0.0.1:${address.port}/oauth/callback`;
              const authorize = new URL("/oauth/authorize", url);
              authorize.search = new URLSearchParams({
                response_type: "code",
                client_id: "electron",
                redirect_uri: redirect,
                code_challenge_method: "S256",
                code_challenge: challenge,
                state,
              }).toString();
              try {
                await options.openExternal(authorize.href);
              } catch (error) {
                reject(error);
              }
            });
            timer = setTimeout(
              () => reject(new Error("authorization_timeout")),
              600_000
            );
          }
        );
        const owned = () =>
          (loginGeneration.get(url) ?? 0) === generation &&
          (credentialGeneration.get(url) ?? 0) === credentialVersion;
        if (!owned()) throw new Error("authorization_cancelled");
        await load(url, report);
        if (!owned()) throw new Error("authorization_cancelled");
        const priorExchange = exchanges.get(url);
        const supported = await detectRecovery(url, !priorExchange);
        if (!owned()) throw new Error("authorization_cancelled");
        if (supported) {
          await Promise.allSettled([...(writes.get(url) ?? [])]);
          try {
            const token = await startRecovery(
              url,
              {
                kind: "authorization_code",
                code: code.code,
                redirectUri: code.redirect,
                verifier,
              },
              owned,
              report
            );
            if (!token) throw new Error("authorization_cancelled");
          } catch (error) {
            // The controller can retry an enrolled exchange without opening
            // another browser. Before preparation, the user still owns sign-in.
            if (
              owned() &&
              exchanges.get(url) !== priorExchange &&
              error instanceof RelayAccessError &&
              !error.requiresLogin
            )
              throw new RelayAccessError(
                error.requestWasNotSent
                  ? error.code
                  : "refresh_outcome_pending",
                true
              );
            throw error;
          }
          return;
        }
        const token = await requestTokens(
          tokenEndpoint(url),
          new URLSearchParams({
            grant_type: "authorization_code",
            client_id: "electron",
            code: code.code,
            redirect_uri: code.redirect,
            code_verifier: verifier,
          })
        );
        await Promise.allSettled([...(writes.get(url) ?? [])]);
        if (!owned()) throw new Error("authorization_cancelled");
        report({ phase: "exchange_succeeded" }, now());
        await acceptTokens(url, token, report);
      } finally {
        if (timer) clearTimeout(timer);
        server?.close();
        listeners.delete(url);
        cancelPending.delete(url);
      }
    })();
    logins.set(url, login);
    try {
      return await login;
    } finally {
      logins.delete(url);
    }
  }

  function cancel(url: string): void {
    loginGeneration.set(url, (loginGeneration.get(url) ?? 0) + 1);
    cancelPending.get(url)?.(new Error("authorization_cancelled"));
    listeners.get(url)?.close();
    listeners.delete(url);
    cancelPending.delete(url);
  }

  function cancelAll(): void {
    for (const url of [...logins.keys()]) cancel(url);
  }

  return {
    accessToken,
    acceptTokens: (url: string, raw: unknown, recoverySecret?: string) =>
      acceptTokens(url, raw, logRelayAccess, recoverySecret),
    interactiveLogin,
    erase,
    cancelAll,
    warning: (url: string) => warnings.get(canonicalDiscoveryUrl(url)),
  };
}
