import type { IdentityBoundWorkFence } from "../../../packages/core/runtime/identityInitialization";
import type { RelayIncidentContext } from "../../../packages/core/network/relaySignInIncidents";
import {
  relayAccessReporter,
  type RelayAccessReporter,
} from "../../../packages/core/network/managedRelayDiagnostics";
import { canonicalDiscoveryUrl } from "../../../packages/core/network/managedRelays";
import {
  relayRefreshFailureReason,
  type RelayAccessDiagnostic,
} from "../../../packages/core/network/managedRelayDiagnostics";
import {
  parseManagedRelayTokenResponse,
  RelayAccessError,
  relayNetworkOffline,
  type RelayAccessFailureCode,
  type ManagedRelayTokenResponse,
} from "../../../packages/core/network/managedRelayTokens";
import {
  executeLoginGrantExchange,
  parseLoginGrantRecoveryState,
  prepareLoginGrantExchange,
  probeLoginGrantRecovery,
  type LoginGrantRecoveryState,
  type LoginGrantTokenReply,
  type PendingLoginGrantExchange,
} from "../../../packages/core/network/loginGrantRecovery";
import { MANAGED_RELAY_CREDENTIAL_PREFIX } from "./managedRelayConstants";

export { MANAGED_RELAY_CREDENTIAL_PREFIX } from "./managedRelayConstants";

type StoredCredential =
  | { status: "ready"; refreshToken: string }
  | { status: "refreshing" }
  | LoginGrantRecoveryState;

export type CredentialStorage = {
  restrict(): Promise<void>;
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
};

export type BrowserIdentity = {
  extensionId: string;
  redirectUrl: string;
  launch(url: string): Promise<string | undefined>;
  open(url: string): Promise<void>;
};

type TokenResponse = ManagedRelayTokenResponse;

type CredentialOptions = {
  workFence?: IdentityBoundWorkFence;
  storage: CredentialStorage;
  identity: BrowserIdentity;
  fetchToken(url: string, form: URLSearchParams): Promise<TokenResponse>;
  requestToken?(
    url: string,
    form?: URLSearchParams
  ): Promise<LoginGrantTokenReply>;
  registeredExtensionId: string;
  now?: () => number;
  randomBytes?: (length: number) => Uint8Array;
  digest?: (bytes: Uint8Array) => Promise<Uint8Array>;
  onAccessDiagnostic?(event: RelayAccessDiagnostic): void;
};

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function tokenEndpoint(discoveryUrl: string): string {
  return new URL("/oauth/token", discoveryUrl).href;
}

function authorizeEndpoint(discoveryUrl: string): string {
  return new URL("/oauth/authorize", discoveryUrl).href;
}

function requireToken(value: unknown): TokenResponse {
  try {
    return parseManagedRelayTokenResponse(value);
  } catch {
    throw new Error("invalid_relay_token_response");
  }
}

function loadedCredential(value: unknown): StoredCredential | null {
  const recovery = parseLoginGrantRecoveryState(value);
  if (recovery) return recovery;
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.status === "refreshing") return { status: "refreshing" };
  if (
    record.status === "ready" &&
    typeof record.refreshToken === "string" &&
    record.refreshToken
  ) {
    return { status: "ready", refreshToken: record.refreshToken };
  }
  return null;
}

export function createExtensionManagedRelayCredentials(
  options: CredentialOptions
) {
  const storage =
    options.workFence?.protect(options.storage) ?? options.storage;
  const assertCurrent = (generation?: string) =>
    options.workFence?.assertOpen(generation);
  const now = options.now ?? Date.now;
  const randomBytes =
    options.randomBytes ??
    ((length: number) => crypto.getRandomValues(new Uint8Array(length)));
  const digest =
    options.digest ??
    (async (bytes: Uint8Array) =>
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", bytes as BufferSource)
      ));
  let restricted: Promise<void> | undefined;
  const access = new Map<string, { token: string; expiresAt: number }>();
  const renewable = new Map<string, StoredCredential>();
  const flights = new Map<string, Promise<string | null>>();
  const loginFlights = new Map<string, Promise<void>>();
  const warnings = new Set<string>();
  const failedRefresh = new Map<string, RelayAccessFailureCode>();
  const erasing = new Set<string>();
  const locks = new Map<string, Promise<void>>();
  const generations = new Map<string, number>();

  function nextGeneration(url: string): number {
    const next = (generations.get(url) ?? 0) + 1;
    generations.set(url, next);
    return next;
  }

  function withEndpointLock<Result>(
    url: string,
    operation: () => Promise<Result>
  ): Promise<Result> {
    const prior = locks.get(url) ?? Promise.resolve();
    const result = prior.then(operation);
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    locks.set(url, settled);
    void settled.then(() => {
      if (locks.get(url) === settled) locks.delete(url);
    });
    return result;
  }

  function key(discoveryUrl: string): string {
    return (
      MANAGED_RELAY_CREDENTIAL_PREFIX + canonicalDiscoveryUrl(discoveryUrl)
    );
  }

  function requireRegisteredRedirect(): string {
    const id = options.identity.extensionId;
    const expected = options.registeredExtensionId;
    const redirect = `https://${id}.chromiumapp.org/clipp-relay`;
    if (
      !/^[a-p]{32}$/.test(id) ||
      id !== expected ||
      options.identity.redirectUrl !== redirect
    ) {
      throw new Error("unregistered_extension_id");
    }
    return redirect;
  }

  function restrictStorage(): Promise<void> {
    return (restricted ??= (async () => {
      await storage.restrict();
    })().catch(() => {
      restricted = undefined;
      throw new RelayAccessError("credential_storage_unavailable");
    }));
  }

  // Restrict the storage area on worker startup before any content script can read it.
  void restrictStorage().catch(() => undefined);

  async function read(
    discoveryUrl: string,
    report: RelayAccessReporter
  ): Promise<StoredCredential | null> {
    let stored: unknown;
    try {
      await restrictStorage();
      const cached = renewable.get(discoveryUrl);
      if (cached) return cached;
      stored = await storage.read(key(discoveryUrl));
    } catch {
      report({
        phase: "credential_read",
        state: "unavailable",
      });
      throw new RelayAccessError("credential_storage_unavailable");
    }
    const parsed = loadedCredential(stored);
    if (stored != null && !parsed) {
      report({ phase: "credential_read", state: "lost" });
      throw new RelayAccessError("credential_lost");
    }
    if (stored == null)
      report({
        phase: "credential_read",
        state: "missing",
      });
    return parsed;
  }

  async function save(
    discoveryUrl: string,
    token: TokenResponse,
    report: RelayAccessReporter,
    runtimeGeneration?: string,
    recoverySecret?: string
  ): Promise<string> {
    assertCurrent(runtimeGeneration);
    const value: StoredCredential = recoverySecret
      ? {
          version: 1,
          kind: "ready",
          refreshToken: token.refresh_token,
          recoverySecret,
        }
      : { status: "ready", refreshToken: token.refresh_token };
    renewable.set(discoveryUrl, value);
    failedRefresh.delete(discoveryUrl);
    access.set(discoveryUrl, {
      token: token.access_token,
      expiresAt: now() + token.expires_in * 1000,
    });
    try {
      await storage.write(key(discoveryUrl), value);
      warnings.delete(discoveryUrl);
      report({ phase: "credential_write", state: "ready", outcome: "saved" });
    } catch {
      warnings.add(discoveryUrl);
      report({ phase: "credential_write", state: "ready", outcome: "failed" });
    }
    assertCurrent(runtimeGeneration);
    return token.access_token;
  }

  async function writeRecovery(
    url: string,
    state: LoginGrantRecoveryState,
    report: RelayAccessReporter
  ): Promise<void> {
    try {
      await storage.write(key(url), state);
    } catch {
      report({
        phase: "credential_write",
        state: state.kind,
        outcome: "failed",
      });
      throw new RelayAccessError("credential_storage_unavailable");
    }
    report({
      phase: "credential_write",
      state: state.kind,
      outcome: "saved",
    });
  }

  async function finishRecovery(
    url: string,
    exchange: PendingLoginGrantExchange,
    mode: "initial" | "recover",
    owned: () => boolean,
    report: RelayAccessReporter
  ): Promise<string | null> {
    const requestToken = options.requestToken;
    if (!owned()) return null;
    if (!requestToken) throw new RelayAccessError("refresh_outcome_pending");

    let token: TokenResponse;
    try {
      token = await executeLoginGrantExchange(
        "extension",
        exchange,
        (form) => {
          if (!owned()) throw new Error("relay_recovery_superseded");
          const grant = form.get("grant_type");
          report({
            phase:
              grant === "clipp_recover_login_grant"
                ? "recovery_started"
                : grant === "authorization_code"
                  ? "enrollment_started"
                  : "refresh_started",
          });
          return requestToken(tokenEndpoint(url), form);
        },
        mode
      );
    } catch (error) {
      if (!owned()) return null;
      report({
        phase: "refresh_failed",
        reason: relayRefreshFailureReason(error),
      });
      if (error instanceof RelayAccessError && error.requiresLogin) {
        try {
          await storage.remove(key(url));
        } catch {
          throw new RelayAccessError("credential_storage_unavailable");
        }
        if (!owned()) return null;
        renewable.delete(url);
        access.delete(url);
        failedRefresh.set(url, error.code);
      }
      throw error;
    }

    if (!owned()) return null;
    report({ phase: "exchange_succeeded" });
    const ready: LoginGrantRecoveryState = {
      version: 1,
      kind: "ready",
      refreshToken: token.refresh_token,
      recoverySecret: exchange.recoverySecret,
    };
    await writeRecovery(url, ready, report);
    if (!owned()) return null;
    renewable.set(url, ready);
    access.set(url, {
      token: token.access_token,
      expiresAt: now() + token.expires_in * 1000,
    });
    failedRefresh.delete(url);
    warnings.delete(url);
    report({ phase: "refresh_succeeded" });
    return token.access_token;
  }

  async function persistPrepared(
    url: string,
    exchange: PendingLoginGrantExchange,
    owned: () => boolean,
    report: RelayAccessReporter
  ): Promise<boolean> {
    if (!owned()) return false;
    const pending: LoginGrantRecoveryState = {
      version: 1,
      kind: "pending",
      exchange,
    };
    await writeRecovery(url, pending, report);
    if (!owned()) return false;
    renewable.set(url, pending);
    access.delete(url);
    return true;
  }

  async function supportsRecovery(url: string): Promise<boolean> {
    const requestToken = options.requestToken;
    return requestToken
      ? probeLoginGrantRecovery(() => requestToken(tokenEndpoint(url)))
      : false;
  }

  async function refresh(
    discoveryUrl: string,
    report: RelayAccessReporter,
    runtimeGeneration?: string
  ): Promise<string | null> {
    return withEndpointLock(discoveryUrl, async () => {
      const owned = () => {
        assertCurrent(runtimeGeneration);
        return !erasing.has(discoveryUrl);
      };
      if (!owned()) return null;
      const credential = await read(discoveryUrl, report);
      if (!owned()) return null;
      if (
        !credential ||
        ("status" in credential && credential.status === "refreshing")
      ) {
        report({
          phase: "credential_unavailable",
          state: credential ? "refreshing" : "missing",
        });
        const failure = failedRefresh.get(discoveryUrl);
        if (failure || credential)
          throw new RelayAccessError(failure ?? "refresh_outcome_unknown");
        return null;
      }
      if (relayNetworkOffline()) throw new RelayAccessError("offline");
      if ("kind" in credential && credential.kind === "pending") {
        report({
          phase: "credential_read",
          state: "pending",
        });
        return finishRecovery(
          discoveryUrl,
          credential.exchange,
          "recover",
          owned,
          report
        );
      }
      report({ phase: "credential_read", state: "ready" });
      const recoverySecret =
        "recoverySecret" in credential ? credential.recoverySecret : undefined;
      if (await supportsRecovery(discoveryUrl)) {
        const exchange = prepareLoginGrantExchange(
          { kind: "refresh", refreshToken: credential.refreshToken },
          recoverySecret
        );
        if (!(await persistPrepared(discoveryUrl, exchange, owned, report)))
          return null;
        return finishRecovery(discoveryUrl, exchange, "initial", owned, report);
      }
      if (!owned()) return null;
      renewable.set(discoveryUrl, credential);
      // Durable marker makes a service-worker crash or uncertain HTTP response fail closed.
      try {
        await storage.write(key(discoveryUrl), {
          status: "refreshing",
        } satisfies StoredCredential);
      } catch {
        throw new RelayAccessError("credential_storage_unavailable");
      }
      assertCurrent(runtimeGeneration);
      if (erasing.has(discoveryUrl)) return null;
      renewable.set(discoveryUrl, { status: "refreshing" });
      const form = new URLSearchParams({
        grant_type: "refresh_token",
        client_id: "extension",
        refresh_token: credential.refreshToken,
      });
      report({ phase: "refresh_started" });
      try {
        const response = await options.fetchToken(
          tokenEndpoint(discoveryUrl),
          form
        );
        assertCurrent(runtimeGeneration);
        if (erasing.has(discoveryUrl)) return null;
        report({ phase: "exchange_succeeded" });
        const token = await save(
          discoveryUrl,
          requireToken(response),
          report,
          runtimeGeneration,
          recoverySecret
        );
        report({ phase: "refresh_succeeded" });
        return token;
      } catch (error) {
        assertCurrent(runtimeGeneration);
        if (erasing.has(discoveryUrl)) return null;
        report({
          phase: "refresh_failed",
          reason: relayRefreshFailureReason(error),
        });
        if (error instanceof RelayAccessError && error.requestWasNotSent) {
          // The HTTP client can report an offline check before it starts the request.
          renewable.set(discoveryUrl, credential);
          try {
            await storage.write(key(discoveryUrl), credential);
            warnings.delete(discoveryUrl);
          } catch {
            warnings.add(discoveryUrl);
          }
          assertCurrent(runtimeGeneration);
          if (erasing.has(discoveryUrl)) return null;
          throw error;
        }
        const failure =
          error instanceof RelayAccessError &&
          error.code === "relay_refused_refresh"
            ? error.code
            : "refresh_outcome_unknown";
        failedRefresh.set(discoveryUrl, failure);
        throw new RelayAccessError(failure);
      }
    });
  }

  function singleFlight(
    discoveryUrl: string,
    operation: () => Promise<string | null>
  ): Promise<string | null> {
    const pending = flights.get(discoveryUrl);
    if (pending) {
      options.onAccessDiagnostic?.({ phase: "refresh_joined" });
      return pending;
    }
    const flight = operation().finally(() => {
      flights.delete(discoveryUrl);
    });
    flights.set(discoveryUrl, flight);
    return flight;
  }

  return {
    warning(discoveryUrl: string): string | undefined {
      return warnings.has(canonicalDiscoveryUrl(discoveryUrl))
        ? "Credential save failed. Login will be required after restart."
        : undefined;
    },
    async accessToken(
      discoveryUrl: string,
      requestOptions?: {
        forceRefresh?: boolean;
        diagnostics?: RelayIncidentContext;
      }
    ): Promise<string | null> {
      const runtimeGeneration = options.workFence?.generation();
      assertCurrent(runtimeGeneration);
      const url = canonicalDiscoveryUrl(discoveryUrl);
      if (erasing.has(url)) return null;
      const cached = access.get(url);
      if (
        !requestOptions?.forceRefresh &&
        cached &&
        cached.expiresAt - now() > 15_000
      ) {
        options.onAccessDiagnostic?.({
          phase: "cached",
          expiresAt: cached.expiresAt,
        });
        return cached.token;
      }
      const token = await singleFlight(url, () =>
        refresh(
          url,
          relayAccessReporter(
            requestOptions?.diagnostics,
            options.onAccessDiagnostic ?? (() => undefined)
          ),
          runtimeGeneration
        )
      );
      assertCurrent(runtimeGeneration);
      return erasing.has(url) ? null : token;
    },
    async interactiveLogin(
      discoveryUrl: string,
      diagnostics?: RelayIncidentContext
    ): Promise<void> {
      const report = relayAccessReporter(
        diagnostics,
        options.onAccessDiagnostic ?? (() => undefined)
      );
      const runtimeGeneration = options.workFence?.generation();
      assertCurrent(runtimeGeneration);
      const url = canonicalDiscoveryUrl(discoveryUrl);
      const pending = loginFlights.get(url);
      if (pending) return pending;
      const login = (async () => {
        const redirect = requireRegisteredRedirect();
        await restrictStorage();
        assertCurrent(runtimeGeneration);
        const generation = nextGeneration(url);
        const state = encodeBase64Url(randomBytes(32));
        const verifier = encodeBase64Url(randomBytes(32));
        const challenge = encodeBase64Url(
          await digest(new TextEncoder().encode(verifier))
        );
        const authorization = new URL(authorizeEndpoint(url));
        authorization.search = new URLSearchParams({
          response_type: "code",
          client_id: "extension",
          redirect_uri: redirect,
          code_challenge_method: "S256",
          code_challenge: challenge,
          state,
        }).toString();
        assertCurrent(runtimeGeneration);
        const result = await options.identity.launch(authorization.href);
        assertCurrent(runtimeGeneration);
        if (!result) throw new Error("relay_login_cancelled");
        let callback: URL;
        try {
          callback = new URL(result);
        } catch {
          throw new Error("invalid_relay_callback");
        }
        if (
          `${callback.origin}${callback.pathname}` !== redirect ||
          callback.hash ||
          callback.username ||
          callback.password
        ) {
          throw new Error("invalid_relay_callback");
        }
        if (
          callback.searchParams.get("state") !== state ||
          callback.searchParams.getAll("state").length !== 1
        ) {
          throw new Error("relay_state_mismatch");
        }
        if (callback.searchParams.has("error")) {
          if (
            callback.searchParams.getAll("error").length !== 1 ||
            [...callback.searchParams.keys()].some(
              (name) => name !== "error" && name !== "state"
            )
          ) {
            throw new Error("invalid_relay_callback");
          }
          if (callback.searchParams.get("error") === "access_denied") {
            throw new Error(
              "Relay authorization was denied. If your account is pending approval, open Manage account to check its status."
            );
          }
          throw new Error(
            "Relay authorization failed. Please try again from the relay settings."
          );
        }
        const code = callback.searchParams.get("code");
        if (
          !code ||
          callback.searchParams.getAll("code").length !== 1 ||
          [...callback.searchParams.keys()].some(
            (name) => name !== "code" && name !== "state"
          )
        ) {
          throw new Error("invalid_relay_callback");
        }
        await withEndpointLock(url, async () => {
          const owned = () => {
            assertCurrent(runtimeGeneration);
            return generations.get(url) === generation;
          };
          if (!owned()) throw new Error("relay_login_superseded");
          const supported = await supportsRecovery(url);
          if (!owned()) throw new Error("relay_login_superseded");
          if (supported) {
            const exchange = prepareLoginGrantExchange({
              kind: "authorization_code",
              code,
              redirectUri: redirect,
              verifier,
            });
            if (!(await persistPrepared(url, exchange, owned, report)))
              throw new Error("relay_login_superseded");
            erasing.delete(url);
            try {
              const token = await finishRecovery(
                url,
                exchange,
                "initial",
                owned,
                report
              );
              if (!token) throw new Error("relay_login_superseded");
            } catch (error) {
              if (
                owned() &&
                error instanceof RelayAccessError &&
                !error.requiresLogin
              )
                throw new RelayAccessError("refresh_outcome_pending");
              throw error;
            }
            return;
          }
          await storage.write(key(url), {
            status: "refreshing",
          } satisfies StoredCredential);
          if (!owned()) throw new Error("relay_login_superseded");
          renewable.set(url, { status: "refreshing" });
          const form = new URLSearchParams({
            grant_type: "authorization_code",
            client_id: "extension",
            redirect_uri: redirect,
            code,
            code_verifier: verifier,
          });
          report({ phase: "enrollment_started" });
          const token = requireToken(
            await options.fetchToken(tokenEndpoint(url), form)
          );
          if (!owned()) throw new Error("relay_login_superseded");
          report({ phase: "exchange_succeeded" });
          await save(url, token, report, runtimeGeneration);
          if (!owned()) throw new Error("relay_login_superseded");
          erasing.delete(url);
        });
      })().finally(() => {
        loginFlights.delete(url);
      });
      loginFlights.set(url, login);
      return login;
    },
    async eraseCredentials(discoveryUrl: string): Promise<void> {
      const url = canonicalDiscoveryUrl(discoveryUrl);
      nextGeneration(url);
      erasing.add(url);
      await restrictStorage();
      access.delete(url);
      await withEndpointLock(url, async () => {
        renewable.delete(url);
        warnings.delete(url);
        failedRefresh.delete(url);
        await storage.remove(key(url));
      });
    },
    async openAccount(discoveryUrl: string): Promise<void> {
      await options.identity.open(
        new URL("/", canonicalDiscoveryUrl(discoveryUrl)).href
      );
    },
  };
}
