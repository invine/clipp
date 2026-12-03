const accessFailureActions = {
  credential_missing: "login",
  credential_lost: "login",
  credential_storage_unavailable: "retry",
  dns_lookup_failed: "retry",
  offline: "retry",
  refresh_not_sent: "retry",
  refresh_outcome_unknown: "login",
  refresh_outcome_pending: "retry",
  relay_refused_refresh: "login",
} as const;

export type RelayAccessFailureCode = keyof typeof accessFailureActions;

export function isRelayAccessFailureCode(
  value: unknown
): value is RelayAccessFailureCode {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(accessFailureActions, value)
  );
}

export class RelayAccessError extends Error {
  constructor(
    readonly code: RelayAccessFailureCode,
    private readonly preparedLoginGrant = false
  ) {
    super(code);
  }

  get requiresLogin(): boolean {
    return accessFailureActions[this.code] === "login";
  }

  get canResumeLoginGrantExchange(): boolean {
    return this.preparedLoginGrant || this.code === "refresh_outcome_pending";
  }

  get requestWasNotSent(): boolean {
    return (
      this.code === "offline" ||
      this.code === "dns_lookup_failed" ||
      this.code === "refresh_not_sent"
    );
  }
}

export function relayRefreshWasRefused(status: number): boolean {
  return status === 401;
}

export function relayNetworkOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export type ManagedRelayTokenResponse = {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
};

const maxTokenLength = 16_384;
const maxAccessLifetimeSeconds = 900;

/** Validate the public relay token response while keeping token values opaque. */
export function parseManagedRelayTokenResponse(
  value: unknown
): ManagedRelayTokenResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid_token_response");
  }

  const token = value as Record<string, unknown>;
  if (
    typeof token.access_token !== "string" ||
    token.access_token.length === 0 ||
    token.access_token.length > maxTokenLength ||
    typeof token.refresh_token !== "string" ||
    token.refresh_token.length === 0 ||
    token.refresh_token.length > maxTokenLength ||
    typeof token.token_type !== "string" ||
    token.token_type.toLowerCase() !== "bearer" ||
    !Number.isSafeInteger(token.expires_in) ||
    (token.expires_in as number) < 1 ||
    (token.expires_in as number) > maxAccessLifetimeSeconds
  ) {
    throw new Error("invalid_token_response");
  }

  return token as ManagedRelayTokenResponse;
}
