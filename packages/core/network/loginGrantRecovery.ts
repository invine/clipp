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

// The packed credential lives only inside the runtime's protected grant record.
function deviceCredential(value: string): [string, string, string] | undefined {
  const [secret, publicKey, privateKey, extra] = value.split(".");
  if (
    extra === undefined &&
    isEncodedValue(secret) &&
    /^[A-Za-z0-9_-]{87}$/.test(publicKey ?? "") &&
    /^[A-Za-z0-9_-]{120,256}$/.test(privateKey ?? "")
  )
    return [secret, publicKey, privateKey];
}

function isStoredRecoveryCredential(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (isEncodedValue(value) || deviceCredential(value) !== undefined)
  );
}

function decodeBase64url(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(
    atob(value.replace(/-/g, "+").replace(/_/g, "/")),
    (byte) => byte.charCodeAt(0)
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
    isStoredRecoveryCredential(fields.recoverySecret) &&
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
    isStoredRecoveryCredential(exchange?.recoverySecret)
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
    return record(reply.body)?.login_grant_recovery === 2;
  if (reply.status === 404 || reply.status === 405) return false;
  throw new RelayAccessError("refresh_not_sent");
}

export async function prepareLoginGrantExchange(
  source: LoginGrantExchangeSource,
  existingSecret?: string
): Promise<PendingLoginGrantExchange> {
  let recoverySecret = existingSecret;
  if (!recoverySecret || !deviceCredential(recoverySecret)) {
    const crypto = globalThis.crypto.subtle;
    const keys = await crypto.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"]
    );
    const [publicKey, privateKey] = await Promise.all([
      crypto.exportKey("raw", keys.publicKey),
      crypto.exportKey("pkcs8", keys.privateKey),
    ]);
    recoverySecret = [
      randomValue(),
      base64url(new Uint8Array(publicKey)),
      base64url(new Uint8Array(privateKey)),
    ].join(".");
  }
  return { source, exchangeId: randomValue(), recoverySecret };
}

function originalForm(
  clientId: LoginGrantClient,
  exchange: PendingLoginGrantExchange,
  secret: string,
  publicKey: string
): URLSearchParams {
  const { source } = exchange;
  return new URLSearchParams({
    client_id: clientId,
    recovery_exchange_id: exchange.exchangeId,
    recovery_secret: secret,
    recovery_device_key: publicKey,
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
  exchange: PendingLoginGrantExchange,
  secret: string
): Promise<URLSearchParams> {
  const crypto = globalThis.crypto.subtle;
  const key = await crypto.importKey(
    "raw",
    decodeBase64url(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const message = new TextEncoder().encode(
    `clipp-login-grant-recovery-v2:${exchange.exchangeId}`
  );
  const proof = await crypto.sign("HMAC", key, message);
  return new URLSearchParams({
    grant_type: "clipp_recover_login_grant",
    client_id: clientId,
    recovery_exchange_id: exchange.exchangeId,
    recovery_proof: base64url(new Uint8Array(proof)),
  });
}

async function openDeviceRecovery(
  envelope: unknown,
  exchangeId: string,
  storedPrivateKey: string
): Promise<unknown> {
  const fields = record(envelope);
  if (
    typeof fields?.recovery_public_key !== "string" ||
    fields.recovery_public_key.length !== 87 ||
    typeof fields.recovery_sealed_response !== "string" ||
    fields.recovery_sealed_response.length > 4096
  )
    throw new Error("invalid_device_recovery_response");
  const crypto = globalThis.crypto.subtle;
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const [privateKey, publicKey] = await Promise.all([
    crypto.importKey("pkcs8", decodeBase64url(storedPrivateKey), curve, false, [
      "deriveBits",
    ]),
    crypto.importKey(
      "raw",
      decodeBase64url(fields.recovery_public_key),
      curve,
      false,
      []
    ),
  ]);
  const shared = await crypto.deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256
  );
  const exchange = decodeBase64url(exchangeId);
  const derivationKey = await crypto.importKey("raw", shared, "HKDF", false, [
    "deriveKey",
  ]);
  const key = await crypto.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: exchange,
      info: new TextEncoder().encode("clipp-login-grant-device-response-v2"),
    },
    derivationKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const sealed = decodeBase64url(fields.recovery_sealed_response);
  const plaintext = await crypto.decrypt(
    {
      name: "AES-GCM",
      iv: sealed.subarray(0, 12),
      additionalData: exchange,
    },
    key,
    sealed.subarray(12)
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

export function loginGrantSuccessor(
  refreshToken: string,
  recoverySecret: string
): Extract<LoginGrantRecoveryState, { kind: "ready" }> {
  return {
    version: 1,
    kind: "ready",
    refreshToken,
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
  const credential = deviceCredential(exchange.recoverySecret);
  if (!credential) throw new RelayAccessError("relay_refused_refresh");
  const [secret, publicKey, privateKey] = credential;
  let reply: LoginGrantTokenReply;
  let firstSubmissionOutstanding = mode === "initial";
  const recover = async () => {
    const reply = await post(
      await recoveryForm(clientId, exchange, secret),
      "recovery_started"
    );
    return reply.status === 200
      ? {
          status: 200,
          body: await openDeviceRecovery(
            reply.body,
            exchange.exchangeId,
            privateKey
          ),
        }
      : reply;
  };
  const submit = async () => {
    const original = await post(
      originalForm(clientId, exchange, secret, publicKey),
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
