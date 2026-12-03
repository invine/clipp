import {
  parseManagedRelayTokenResponse,
  RelayAccessError,
  type ManagedRelayTokenResponse,
} from "./managedRelayTokens.js";

export type LoginGrantClient = "electron" | "extension" | "android";

export type LoginGrantExchangeSource =
  | { kind: "refresh"; refreshToken: string }
  | {
      kind: "authorization_code";
      code: string;
      redirectUri: string;
      verifier: string;
    };

export type PendingLoginGrantExchange = {
  exchangeId: string;
  recoverySecret: string;
  source: LoginGrantExchangeSource;
};

export type LoginGrantRecoveryState =
  | { version: 1; kind: "ready"; refreshToken: string; recoverySecret: string }
  | { version: 1; kind: "pending"; exchange: PendingLoginGrantExchange };

export type LoginGrantTokenReply = { status: number; body: unknown };
type ExchangePhase =
  "enrollment_started" | "refresh_started" | "recovery_started";
type SubmitForm = (
  form: URLSearchParams,
  phase: ExchangePhase
) => Promise<LoginGrantTokenReply>;

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function randomValue(): string {
  return base64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

function isEncodedValue(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value)
  );
}

function boundedToken(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 16_384
  );
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
}

function parseSource(value: unknown): LoginGrantExchangeSource | undefined {
  const fields = record(value);
  if (fields?.kind === "refresh" && boundedToken(fields.refreshToken))
    return { kind: "refresh", refreshToken: fields.refreshToken };
  if (
    fields?.kind === "authorization_code" &&
    boundedToken(fields.code) &&
    boundedToken(fields.redirectUri) &&
    typeof fields.verifier === "string" &&
    /^[a-zA-Z0-9._~-]{43,128}$/.test(fields.verifier)
  )
    return {
      kind: "authorization_code",
      code: fields.code,
      redirectUri: fields.redirectUri,
      verifier: fields.verifier,
    };
}

export function parseLoginGrantRecoveryState(
  value: unknown
): LoginGrantRecoveryState | undefined {
  const fields = record(value);
  if (fields?.version !== 1) return;
  if (
    fields.kind === "ready" &&
    isEncodedValue(fields.recoverySecret) &&
    boundedToken(fields.refreshToken)
  )
    return {
      version: 1,
      kind: "ready",
      refreshToken: fields.refreshToken,
      recoverySecret: fields.recoverySecret,
    };

  const exchange = record(fields.exchange);
  const source = parseSource(exchange?.source);
  if (
    fields.kind === "pending" &&
    source &&
    isEncodedValue(exchange?.exchangeId) &&
    isEncodedValue(exchange?.recoverySecret)
  )
    return {
      version: 1,
      kind: "pending",
      exchange: {
        exchangeId: exchange.exchangeId,
        recoverySecret: exchange.recoverySecret,
        source,
      },
    };
}

export async function probeLoginGrantRecovery(
  get: () => Promise<LoginGrantTokenReply>
): Promise<boolean> {
  let reply: LoginGrantTokenReply;
  try {
    reply = await get();
  } catch (error) {
    if (error instanceof RelayAccessError && error.requestWasNotSent)
      throw error;
    throw new RelayAccessError("refresh_not_sent");
  }
  if (reply.status === 200)
    return record(reply.body)?.login_grant_recovery === 1;
  if (reply.status === 404 || reply.status === 405) return false;
  throw new RelayAccessError("refresh_not_sent");
}

export function prepareLoginGrantExchange(
  source: LoginGrantExchangeSource,
  existingSecret?: string
): PendingLoginGrantExchange {
  return {
    source,
    exchangeId: randomValue(),
    recoverySecret: existingSecret ?? randomValue(),
  };
}

function originalForm(
  clientId: LoginGrantClient,
  exchange: PendingLoginGrantExchange
): URLSearchParams {
  const { source } = exchange;
  return new URLSearchParams({
    client_id: clientId,
    recovery_exchange_id: exchange.exchangeId,
    recovery_secret: exchange.recoverySecret,
    ...(source.kind === "refresh"
      ? { grant_type: "refresh_token", refresh_token: source.refreshToken }
      : {
          grant_type: "authorization_code",
          code: source.code,
          redirect_uri: source.redirectUri,
          code_verifier: source.verifier,
        }),
  });
}

async function recoveryForm(
  clientId: LoginGrantClient,
  exchange: PendingLoginGrantExchange
): Promise<URLSearchParams> {
  const crypto = globalThis.crypto.subtle;
  const secret = Uint8Array.from(
    atob(exchange.recoverySecret.replace(/-/g, "+").replace(/_/g, "/")),
    (byte) => byte.charCodeAt(0)
  );
  const key = await crypto.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const message = new TextEncoder().encode(
    `clipp-login-grant-recovery-v1:${exchange.exchangeId}`
  );
  const proof = await crypto.sign("HMAC", key, message);
  return new URLSearchParams({
    grant_type: "clipp_recover_login_grant",
    client_id: clientId,
    recovery_exchange_id: exchange.exchangeId,
    recovery_proof: base64url(new Uint8Array(proof)),
  });
}

export function loginGrantSuccessor(
  token: ManagedRelayTokenResponse,
  recoverySecret: string
): Extract<LoginGrantRecoveryState, { kind: "ready" }> {
  return {
    version: 1,
    kind: "ready",
    refreshToken: token.refresh_token,
    recoverySecret,
  };
}

/** The owner must persist the exchange before executing and the successor before using it. */
export async function executeLoginGrantExchange(
  clientId: LoginGrantClient,
  exchange: PendingLoginGrantExchange,
  post: SubmitForm,
  mode: "initial" | "recover"
): Promise<ManagedRelayTokenResponse> {
  let reply: LoginGrantTokenReply;
  let firstSubmissionOutstanding = mode === "initial";
  const recover = async () =>
    post(await recoveryForm(clientId, exchange), "recovery_started");
  const submit = async () => {
    const original = await post(
      originalForm(clientId, exchange),
      exchange.source.kind === "authorization_code"
        ? "enrollment_started"
        : "refresh_started"
    );
    firstSubmissionOutstanding = false;
    return original.status === 409 &&
      record(original.body)?.error === "recovery_required"
      ? recover()
      : original;
  };
  try {
    if (mode === "recover") {
      reply = await recover();
      if (
        reply.status === 404 &&
        record(reply.body)?.error === "exchange_not_found"
      )
        reply = await submit();
    } else {
      reply = await submit();
    }
  } catch (error) {
    if (
      firstSubmissionOutstanding &&
      error instanceof RelayAccessError &&
      error.requestWasNotSent
    )
      throw error;
    throw new RelayAccessError("refresh_outcome_pending");
  }
  if (reply.status === 401) throw new RelayAccessError("relay_refused_refresh");
  if (reply.status === 200) {
    try {
      return parseManagedRelayTokenResponse(reply.body);
    } catch {
      // A successful HTTP exchange may already have committed the rotation.
    }
  }
  throw new RelayAccessError("refresh_outcome_pending");
}
