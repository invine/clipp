import type { RelayIncidentContext } from "@core/network/relaySignInIncidents";
import type { IdentityBoundWorkFence } from "../../../packages/core/runtime/identityInitialization";
import { canonicalDiscoveryUrl } from "@core/network/managedRelays";
import {
  executeLoginGrantExchange,
  parseLoginGrantRecoveryState,
  prepareLoginGrantExchange,
  probeLoginGrantRecovery,
  type LoginGrantExchangeSource,
  type LoginGrantRecoveryState,
  type LoginGrantTokenReply,
  type PendingLoginGrantExchange,
} from "@core/network/loginGrantRecovery";
import {
  logRelayAccess,
  relayAccessReporter,
  type RelayAccessReporter,
  relayRefreshFailureReason,
} from "@core/network/managedRelayDiagnostics";
import {
  parseManagedRelayTokenResponse,
  RelayAccessError,
  relayNetworkOffline,
  relayRefreshWasRefused,
  type ManagedRelayTokenResponse,
  type RelayAccessFailureCode,
} from "@core/network/managedRelayTokens";

/** This value is also pinned by AndroidManifest.xml and the relay public-client configuration. */
export const ANDROID_RELAY_REDIRECT = "clipp-relay://oauth/callback";
const LOGIN_LIFETIME_MS = 10 * 60_000;
const RECOVERY_PREFIX = "clipp-login-grant-recovery-v1:";

type NativeTokenReply = { status: number; body: string };

export type AndroidRelaySecretBridge = {
  readCredential(discoveryUrl: string): Promise<string | null>;
  writeCredential(discoveryUrl: string, credential: string): Promise<void>;
  eraseCredential(discoveryUrl: string): Promise<void>;
  openBrowser(url: string): Promise<void>;
  postToken?(discoveryUrl: string, form: string): Promise<NativeTokenReply>;
  getTokenCapability?(discoveryUrl: string): Promise<NativeTokenReply>;
};

type PendingLogin = {
  endpoint: string;
  state: string;
  verifier: string;
  startedAt: number;
  report: RelayAccessReporter;
  resolve(): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

type Access = { token: string; expiresAt: number };

function randomBase64Url(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function challenge(verifier: string): Promise<string> {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  );
  return btoa(String.fromCharCode(...hash))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function oauthUrl(endpoint: string, path: string): string {
  const url = new URL(canonicalDiscoveryUrl(endpoint));
  url.pathname = path;
  return url.href;
}

function recoveryRecord(state: LoginGrantRecoveryState): string {
  return RECOVERY_PREFIX + JSON.stringify(state);
}

function decodeRecoveryRecord(
  value: string
): LoginGrantRecoveryState | undefined {
  try {
    return parseLoginGrantRecoveryState(
      JSON.parse(value.slice(RECOVERY_PREFIX.length))
    );
  } catch {
    return undefined;
  }
}

function tokenReply({ status, body }: NativeTokenReply): LoginGrantTokenReply {
  try {
    return { status, body: JSON.parse(body) as unknown };
  } catch {
    return { status, body: undefined };
  }
}

/** Activity-owned credentials and browser flow. No renewable credential enters ordinary Preferences. */
export class AndroidManagedRelayAuth {
  private pending: PendingLogin | null = null;
  private loginPreparing = false;
  private readonly access = new Map<string, Access>();
  private readonly renewable = new Map<string, string>();
  private readonly flights = new Map<string, Promise<string | null>>();
  private readonly loginFlights = new Map<string, Promise<void>>();
  private readonly generations = new Map<string, number>();
  private readonly credentialTurns = new Map<string, Promise<void>>();
  private readonly removing = new Map<string, Promise<void>>();
  private readonly warnings = new Map<string, string>();
  private readonly failedRefresh = new Map<string, RelayAccessFailureCode>();

  constructor(
    private readonly bridge: AndroidRelaySecretBridge,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly workFence?: IdentityBoundWorkFence
  ) {}

  private runtimeCurrent(generation: string | undefined): boolean {
    try {
      this.workFence?.assertOpen(generation);
      return true;
    } catch {
      return false;
    }
  }

  warning(endpoint: string): string | undefined {
    return this.warnings.get(endpoint);
  }

  private async serializedCredential<T>(
    endpoint: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const previous = this.credentialTurns.get(endpoint);
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.credentialTurns.set(endpoint, turn);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.credentialTurns.get(endpoint) === turn)
        this.credentialTurns.delete(endpoint);
    }
  }

  async accessToken(
    endpoint: string,
    signal: AbortSignal,
    diagnostics?: RelayIncidentContext
  ): Promise<string | null> {
    this.workFence?.assertOpen();
    endpoint = canonicalDiscoveryUrl(endpoint);
    if (this.removing.has(endpoint))
      throw new RelayAccessError("refresh_not_sent");
    const cached = this.access.get(endpoint);
    if (cached && cached.expiresAt - this.now() > 60_000) {
      logRelayAccess(
        { phase: "cached", expiresAt: cached.expiresAt },
        this.now()
      );
      return cached.token;
    }
    if (this.loginFlights.has(endpoint))
      throw new RelayAccessError("refresh_not_sent");
    const existing = this.flights.get(endpoint);
    if (existing) {
      logRelayAccess({ phase: "refresh_joined" }, this.now());
      return existing;
    }
    const flight = this.refresh(
      endpoint,
      signal,
      relayAccessReporter(diagnostics)
    );
    this.flights.set(endpoint, flight);
    try {
      return await flight;
    } finally {
      if (this.flights.get(endpoint) === flight) this.flights.delete(endpoint);
    }
  }

  private async refresh(
    endpoint: string,
    signal: AbortSignal,
    report: RelayAccessReporter
  ): Promise<string | null> {
    const runtimeGeneration = this.workFence?.generation();
    const generation = this.generations.get(endpoint) ?? 0;
    const owned = () =>
      this.runtimeCurrent(runtimeGeneration) &&
      (this.generations.get(endpoint) ?? 0) === generation;
    let old = this.renewable.get(endpoint);
    if (!old) {
      try {
        old = (await this.bridge.readCredential(endpoint)) ?? undefined;
      } catch (error) {
        if (!owned()) return null;
        if (
          error instanceof RelayAccessError &&
          error.code === "credential_lost"
        ) {
          this.failedRefresh.set(endpoint, error.code);
          report({ phase: "credential_read", state: "lost" }, this.now());
          throw error;
        }
        report({ phase: "credential_read", state: "unavailable" }, this.now());
        throw new RelayAccessError("credential_storage_unavailable");
      }
    }
    if (
      !this.runtimeCurrent(runtimeGeneration) ||
      (this.generations.get(endpoint) ?? 0) !== generation
    )
      return null;
    if (!old) {
      const failure = this.failedRefresh.get(endpoint);
      if (failure) throw new RelayAccessError(failure);
      report({ phase: "credential_read", state: "missing" }, this.now());
      return null;
    }
    const recovery = old.startsWith(RECOVERY_PREFIX)
      ? decodeRecoveryRecord(old)
      : null;
    if (recovery === undefined) {
      if (!(await this.eraseProtected(endpoint, owned))) return null;
      this.renewable.delete(endpoint);
      this.failedRefresh.set(endpoint, "credential_lost");
      report({ phase: "credential_read", state: "lost" }, this.now());
      throw new RelayAccessError("credential_lost");
    }
    report(
      { phase: "credential_read", state: recovery?.kind ?? "ready" },
      this.now()
    );
    if (signal.aborted) throw new RelayAccessError("refresh_not_sent");
    if (relayNetworkOffline()) throw new RelayAccessError("offline");
    if (recovery?.kind === "pending") {
      this.renewable.set(endpoint, old);
      return this.finishRecovery(
        endpoint,
        recovery.exchange,
        "recover",
        owned,
        report,
        signal
      );
    }

    const supporting = await this.supportsRecovery(endpoint);
    if (!owned()) return null;
    if (signal.aborted) throw new RelayAccessError("refresh_not_sent");
    if (relayNetworkOffline()) throw new RelayAccessError("offline");
    const refreshToken = recovery?.refreshToken ?? old;
    const recoverySecret = recovery?.recoverySecret;
    if (supporting) {
      return this.startRecovery(
        endpoint,
        { kind: "refresh", refreshToken },
        owned,
        report,
        recoverySecret,
        signal
      );
    }

    this.renewable.set(endpoint, old);
    // A refresh can consume its input even when the response or later save fails.
    // Remove the durable old token before sending it, so restart cannot replay it.
    const erased = await this.serializedCredential(endpoint, async () => {
      if (
        !this.runtimeCurrent(runtimeGeneration) ||
        (this.generations.get(endpoint) ?? 0) !== generation
      )
        return false;
      try {
        await this.bridge.eraseCredential(endpoint);
      } catch {
        report(
          { phase: "credential_unavailable", state: "erase_failed" },
          this.now()
        );
        throw new RelayAccessError("credential_storage_unavailable");
      }
      return true;
    });
    if (
      !erased ||
      !this.runtimeCurrent(runtimeGeneration) ||
      (this.generations.get(endpoint) ?? 0) !== generation
    )
      return null;
    this.renewable.delete(endpoint);
    let result: ManagedRelayTokenResponse;
    try {
      report({ phase: "refresh_started" }, this.now());
      result = await this.postToken(
        endpoint,
        {
          grant_type: "refresh_token",
          client_id: "android",
          refresh_token: refreshToken,
        },
        signal
      );
    } catch (error) {
      if (
        !this.runtimeCurrent(runtimeGeneration) ||
        (this.generations.get(endpoint) ?? 0) !== generation
      )
        return null;
      report(
        { phase: "refresh_failed", reason: relayRefreshFailureReason(error) },
        this.now()
      );
      if (error instanceof RelayAccessError && error.requestWasNotSent) {
        this.renewable.set(endpoint, old);
        try {
          await this.serializedCredential(endpoint, async () => {
            if (
              !this.runtimeCurrent(runtimeGeneration) ||
              (this.generations.get(endpoint) ?? 0) !== generation
            )
              return;
            await this.bridge.writeCredential(endpoint, old);
          });
        } catch {
          if (
            this.runtimeCurrent(runtimeGeneration) &&
            (this.generations.get(endpoint) ?? 0) === generation
          )
            this.warnings.set(
              endpoint,
              "Relay credential is held only in memory. Log in again after restart."
            );
        }
        if (
          !this.runtimeCurrent(runtimeGeneration) ||
          (this.generations.get(endpoint) ?? 0) !== generation
        )
          return null;
        throw error;
      }
      this.access.delete(endpoint);
      const failure =
        error instanceof RelayAccessError &&
        error.code === "relay_refused_refresh"
          ? error.code
          : "refresh_outcome_unknown";
      this.failedRefresh.set(endpoint, failure);
      throw new RelayAccessError(failure);
    }
    if (!owned()) return null;
    const successor = recoverySecret
      ? recoveryRecord({
          version: 1,
          kind: "ready",
          refreshToken: result.refresh_token,
          recoverySecret,
        })
      : result.refresh_token;
    return this.acceptLegacy(endpoint, result, successor, owned, report);
  }

  private async acceptLegacy(
    endpoint: string,
    result: ManagedRelayTokenResponse,
    successor: string,
    owned: () => boolean,
    report: RelayAccessReporter
  ): Promise<string | null> {
    this.failedRefresh.delete(endpoint);
    this.renewable.set(endpoint, successor);
    this.access.set(endpoint, {
      token: result.access_token,
      expiresAt: this.now() + result.expires_in * 1_000,
    });
    report({ phase: "exchange_succeeded" }, this.now());
    try {
      await this.serializedCredential(endpoint, async () => {
        if (owned()) await this.bridge.writeCredential(endpoint, successor);
      });
      if (owned()) {
        this.warnings.delete(endpoint);
        report(
          { phase: "credential_write", state: "ready", outcome: "saved" },
          this.now()
        );
      }
    } catch {
      if (owned()) {
        this.warnings.set(
          endpoint,
          "Relay credential is held only in memory. Log in again after restart."
        );
        report(
          { phase: "credential_write", state: "ready", outcome: "failed" },
          this.now()
        );
      }
    }
    if (!owned()) return null;
    report({ phase: "refresh_succeeded" }, this.now());
    return result.access_token;
  }

  private supportsRecovery(endpoint: string): Promise<boolean> {
    const get = this.bridge.getTokenCapability;
    return get
      ? probeLoginGrantRecovery(async () =>
          tokenReply(await get.call(this.bridge, endpoint))
        )
      : Promise.resolve(false);
  }

  private async eraseProtected(
    endpoint: string,
    owned: () => boolean
  ): Promise<boolean> {
    try {
      await this.serializedCredential(endpoint, async () => {
        if (owned()) await this.bridge.eraseCredential(endpoint);
      });
    } catch {
      if (owned()) throw new RelayAccessError("credential_storage_unavailable");
    }
    return owned();
  }

  private async persistRecovery(
    endpoint: string,
    state: LoginGrantRecoveryState,
    owned: () => boolean,
    report: RelayAccessReporter
  ): Promise<boolean> {
    const record = recoveryRecord(state);
    try {
      await this.serializedCredential(endpoint, async () => {
        if (!owned()) return;
        await this.bridge.writeCredential(endpoint, record);
      });
    } catch {
      if (!owned()) return false;
      report(
        { phase: "credential_write", state: state.kind, outcome: "failed" },
        this.now()
      );
      throw new RelayAccessError("credential_storage_unavailable");
    }
    if (!owned()) return false;
    this.renewable.set(endpoint, record);
    report(
      { phase: "credential_write", state: state.kind, outcome: "saved" },
      this.now()
    );
    return true;
  }

  private async startRecovery(
    endpoint: string,
    source: LoginGrantExchangeSource,
    owned: () => boolean,
    report: RelayAccessReporter,
    recoverySecret?: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const exchange = prepareLoginGrantExchange(source, recoverySecret);
    if (
      !(await this.persistRecovery(
        endpoint,
        { version: 1, kind: "pending", exchange },
        owned,
        report
      ))
    )
      return null;
    this.access.delete(endpoint);
    return this.finishRecovery(
      endpoint,
      exchange,
      "initial",
      owned,
      report,
      signal
    );
  }

  private async finishRecovery(
    endpoint: string,
    exchange: PendingLoginGrantExchange,
    mode: "initial" | "recover",
    owned: () => boolean,
    report: RelayAccessReporter,
    signal?: AbortSignal
  ): Promise<string | null> {
    let result: ManagedRelayTokenResponse;
    try {
      result = await executeLoginGrantExchange(
        "android",
        exchange,
        async (form) => {
          if (!owned() || signal?.aborted || relayNetworkOffline())
            throw new RelayAccessError("refresh_not_sent");
          const grant = form.get("grant_type");
          report(
            {
              phase:
                grant === "clipp_recover_login_grant"
                  ? "recovery_started"
                  : grant === "authorization_code"
                    ? "enrollment_started"
                    : "refresh_started",
            },
            this.now()
          );
          return tokenReply(
            await this.sendTokenForm(endpoint, form.toString(), signal)
          );
        },
        mode
      );
    } catch (error) {
      if (!owned()) return null;
      report(
        { phase: "refresh_failed", reason: relayRefreshFailureReason(error) },
        this.now()
      );
      if (error instanceof RelayAccessError && error.requiresLogin) {
        if (!(await this.eraseProtected(endpoint, owned))) return null;
        this.renewable.delete(endpoint);
        this.access.delete(endpoint);
        this.failedRefresh.set(endpoint, error.code);
      }
      throw error;
    }
    if (!owned()) return null;
    report({ phase: "exchange_succeeded" }, this.now());
    if (
      !(await this.persistRecovery(
        endpoint,
        {
          version: 1,
          kind: "ready",
          refreshToken: result.refresh_token,
          recoverySecret: exchange.recoverySecret,
        },
        owned,
        report
      ))
    )
      return null;
    this.failedRefresh.delete(endpoint);
    this.warnings.delete(endpoint);
    this.access.set(endpoint, {
      token: result.access_token,
      expiresAt: this.now() + result.expires_in * 1_000,
    });
    report({ phase: "refresh_succeeded" }, this.now());
    return result.access_token;
  }

  private async sendTokenForm(
    endpoint: string,
    form: string,
    signal?: AbortSignal
  ): Promise<NativeTokenReply> {
    if (signal?.aborted) throw new RelayAccessError("refresh_not_sent");
    if (relayNetworkOffline()) throw new RelayAccessError("offline");
    const nativeResponse = await this.bridge
      .postToken?.(endpoint, form)
      .catch((error: unknown) => {
        if (
          (error as { message?: unknown } | null)?.message ===
          "relay_request_not_sent"
        )
          throw new RelayAccessError("refresh_not_sent");
        throw error;
      });
    if (nativeResponse) {
      if (nativeResponse.body.length > 16_384)
        throw new Error("token_response_too_large");
      return nativeResponse;
    }
    const response = await this.fetcher(oauthUrl(endpoint, "/oauth/token"), {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
      signal,
    });
    const length = Number(response.headers.get("content-length"));
    if (length > 16_384) throw new Error("token_response_too_large");
    const body = await response.text();
    if (body.length > 16_384) throw new Error("token_response_too_large");
    return { status: response.status, body };
  }

  private async postToken(
    endpoint: string,
    fields: Record<string, string>,
    signal?: AbortSignal
  ) {
    const { status, body } = await this.sendTokenForm(
      endpoint,
      new URLSearchParams(fields).toString(),
      signal
    );
    if (fields.grant_type === "refresh_token" && relayRefreshWasRefused(status))
      throw new RelayAccessError("relay_refused_refresh");
    if (status < 200 || status >= 300)
      throw new Error(
        status === 400 || status === 401
          ? "invalid_credentials"
          : "token_exchange_failed"
      );
    if (body.length > 16_384) throw new Error("token_response_too_large");
    return parseManagedRelayTokenResponse(JSON.parse(body));
  }

  async login(
    endpoint: string,
    diagnostics?: RelayIncidentContext
  ): Promise<void> {
    this.workFence?.assertOpen();
    const runtimeGeneration = this.workFence?.generation();
    endpoint = canonicalDiscoveryUrl(endpoint);
    if (this.removing.has(endpoint)) throw new Error("login_cancelled");
    if (this.pending || this.loginPreparing || this.loginFlights.size)
      throw new Error("login_already_pending");
    this.loginPreparing = true;
    const generation = this.generations.get(endpoint) ?? 0;
    let state: string;
    let verifier: string;
    let codeChallenge: string;
    try {
      state = randomBase64Url();
      verifier = randomBase64Url();
      codeChallenge = await challenge(verifier);
      if (
        !this.runtimeCurrent(runtimeGeneration) ||
        (this.generations.get(endpoint) ?? 0) !== generation
      )
        throw new Error("login_cancelled");
    } finally {
      this.loginPreparing = false;
    }
    const authorize = new URL(oauthUrl(endpoint, "/oauth/authorize"));
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: "android",
      redirect_uri: ANDROID_RELAY_REDIRECT,
      code_challenge_method: "S256",
      code_challenge: codeChallenge,
      state,
    }).toString();
    let pending!: PendingLogin;
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending === pending) this.pending = null;
        reject(new Error("login_expired"));
      }, LOGIN_LIFETIME_MS);
      pending = {
        endpoint,
        state,
        verifier,
        startedAt: this.now(),
        report: relayAccessReporter(diagnostics),
        resolve,
        reject,
        timer,
      };
    });
    this.pending = pending;
    try {
      await this.bridge.openBrowser(authorize.href);
    } catch (error) {
      clearTimeout(pending.timer);
      pending.reject(
        error instanceof Error ? error : new Error("browser_open_failed")
      );
      this.pending = null;
    }
    return done;
  }

  async acceptCallback(raw: string): Promise<boolean> {
    this.workFence?.assertOpen();
    const pending = this.pending;
    if (!pending || this.now() - pending.startedAt >= LOGIN_LIFETIME_MS) {
      if (pending) {
        this.pending = null;
        clearTimeout(pending.timer);
        pending.reject(new Error("login_expired"));
      }
      return false;
    }
    // Some WebViews parse this custom scheme as an opaque pathname. Validate
    // its pinned raw redirect before parsing only the query parameters.
    const prefix = `${ANDROID_RELAY_REDIRECT}?`;
    if (
      typeof raw !== "string" ||
      !raw.startsWith(prefix) ||
      raw.includes("#") ||
      /[\u0000-\u0020\u007f]/.test(raw)
    )
      return false;
    let query: URLSearchParams;
    try {
      query = new URLSearchParams(raw.slice(prefix.length));
    } catch {
      return false;
    }
    if (
      query.getAll("state").length !== 1 ||
      query.get("state") !== pending.state
    )
      return false;
    const codes = query.getAll("code");
    const errors = query.getAll("error");
    if (
      (codes.length !== 1 || !codes[0]) &&
      (errors.length !== 1 || !errors[0])
    )
      return false;
    if (codes.length && errors.length) return false;
    if (
      [...query.keys()].some((key) => !["code", "state", "error"].includes(key))
    )
      return false;
    this.pending = null;
    clearTimeout(pending.timer);
    if (errors.length) {
      pending.reject(new Error("authorization_denied"));
      return true;
    }
    // A newly accepted explicit login supersedes any refresh already in flight.
    // Its code exchange may finish before that older refresh response arrives.
    this.generations.set(
      pending.endpoint,
      (this.generations.get(pending.endpoint) ?? 0) + 1
    );
    const exchange = this.exchangeCallback(pending, codes[0]);
    this.loginFlights.set(pending.endpoint, exchange);
    try {
      await exchange;
      pending.resolve();
    } catch (error) {
      pending.reject(
        error instanceof Error ? error : new Error("token_exchange_failed")
      );
    } finally {
      if (this.loginFlights.get(pending.endpoint) === exchange)
        this.loginFlights.delete(pending.endpoint);
    }
    return true;
  }

  private async exchangeCallback(
    pending: PendingLogin,
    code: string
  ): Promise<void> {
    const runtimeGeneration = this.workFence?.generation();
    const generation = this.generations.get(pending.endpoint) ?? 0;
    const owned = () =>
      this.runtimeCurrent(runtimeGeneration) &&
      (this.generations.get(pending.endpoint) ?? 0) === generation;
    const supporting = await this.supportsRecovery(pending.endpoint);
    if (!owned()) throw new Error("login_cancelled");
    if (supporting) {
      try {
        const result = await this.startRecovery(
          pending.endpoint,
          {
            kind: "authorization_code",
            code,
            redirectUri: ANDROID_RELAY_REDIRECT,
            verifier: pending.verifier,
          },
          owned,
          pending.report
        );
        if (!result) throw new Error("login_cancelled");
      } catch (error) {
        const record = this.renewable.get(pending.endpoint);
        if (
          owned() &&
          record?.startsWith(RECOVERY_PREFIX) &&
          decodeRecoveryRecord(record)?.kind === "pending" &&
          error instanceof RelayAccessError &&
          !error.requiresLogin
        )
          throw new RelayAccessError("refresh_outcome_pending");
        throw error;
      }
      return;
    }
    // An existing grant must not remain durable if a new code consumes its replacement.
    await this.serializedCredential(pending.endpoint, async () => {
      if (
        !this.runtimeCurrent(runtimeGeneration) ||
        (this.generations.get(pending.endpoint) ?? 0) !== generation
      )
        throw new Error("login_cancelled");
      await this.bridge.eraseCredential(pending.endpoint);
    });
    if (
      !this.runtimeCurrent(runtimeGeneration) ||
      (this.generations.get(pending.endpoint) ?? 0) !== generation
    )
      throw new Error("login_cancelled");
    this.renewable.delete(pending.endpoint);
    this.access.delete(pending.endpoint);
    pending.report({ phase: "enrollment_started" }, this.now());
    const result = await this.postToken(pending.endpoint, {
      grant_type: "authorization_code",
      client_id: "android",
      redirect_uri: ANDROID_RELAY_REDIRECT,
      code,
      code_verifier: pending.verifier,
    });
    if (
      !owned() ||
      !(await this.acceptLegacy(
        pending.endpoint,
        result,
        result.refresh_token,
        owned,
        pending.report
      ))
    )
      throw new Error("login_cancelled");
  }

  async openAccount(endpoint: string): Promise<void> {
    this.workFence?.assertOpen();
    await this.bridge.openBrowser(
      new URL(canonicalDiscoveryUrl(endpoint)).origin + "/"
    );
  }

  async erase(endpoint: string): Promise<void> {
    this.workFence?.assertOpen();
    endpoint = canonicalDiscoveryUrl(endpoint);
    const existing = this.removing.get(endpoint);
    if (existing) return existing;
    const removal = this.removeCredential(endpoint);
    this.removing.set(endpoint, removal);
    try {
      await removal;
    } finally {
      if (this.removing.get(endpoint) === removal)
        this.removing.delete(endpoint);
    }
  }

  private async removeCredential(endpoint: string): Promise<void> {
    const runtimeGeneration = this.workFence?.generation();
    this.generations.set(endpoint, (this.generations.get(endpoint) ?? 0) + 1);
    if (this.pending?.endpoint === endpoint) {
      const pending = this.pending;
      this.pending = null;
      clearTimeout(pending.timer);
      pending.reject(new Error("login_cancelled"));
    }
    await Promise.allSettled([
      this.flights.get(endpoint),
      this.loginFlights.get(endpoint),
    ]);
    this.workFence?.assertOpen(runtimeGeneration);
    this.access.delete(endpoint);
    this.renewable.delete(endpoint);
    this.failedRefresh.delete(endpoint);
    this.warnings.delete(endpoint);
    await this.serializedCredential(endpoint, async () => {
      this.workFence?.assertOpen(runtimeGeneration);
      await this.bridge.eraseCredential(endpoint);
    });
  }
}
