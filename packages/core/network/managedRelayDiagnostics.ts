import {
  parseRelayIncidentEvent,
  type RelayIncidentContext,
} from "./relaySignInIncidents.js";
import { debug, info } from "../logger.js";
import { RelayAccessError } from "./managedRelayTokens.js";
import type { RelayRenewalDiagnostic } from "./managedRelays.js";

export type RelayAccessDiagnostic =
  | { phase: "cached"; expiresAt: number }
  | {
      phase: "credential_unavailable";
      state: "missing" | "refreshing" | "unreadable" | "erase_failed";
    }
  | {
      phase: "credential_read";
      state: "ready" | "pending" | "missing" | "unavailable" | "lost";
    }
  | {
      phase: "credential_write";
      state: "ready" | "pending";
      outcome: "saved" | "failed";
    }
  | { phase: "recovery_started" | "enrollment_started" | "exchange_succeeded" }
  | { phase: "refresh_started" | "refresh_joined" | "refresh_succeeded" }
  | { phase: "refresh_failed"; reason: string };

const SAFE_REFRESH_REASONS = new Set([
  "aborted",
  "invalid_credentials",
  "invalid_relay_token_response",
  "invalid_token_response",
  "relay_login_needed",
  "relay_http_failed",
  "relay_token_response_missing_body",
  "relay_token_response_too_large",
  "relay_token_timeout",
  "relay_token_unavailable",
  "token_exchange_failed",
  "token_response_too_large",
]);

export function relayRefreshFailureReason(error: unknown): string {
  if (error instanceof RelayAccessError) return error.code;
  if (error instanceof SyntaxError) return "invalid_token_response";
  const code = error instanceof Error ? error.message : "";
  return SAFE_REFRESH_REASONS.has(code) ? code : "unexpected_failure";
}

export function logRelayAccess(event: RelayAccessDiagnostic, at = Date.now()) {
  const log =
    event.phase === "credential_read" ||
    event.phase === "credential_write" ||
    event.phase === "recovery_started" ||
    event.phase === "enrollment_started" ||
    event.phase === "exchange_succeeded" ||
    (event.phase === "refresh_failed" &&
      (event.reason === "refresh_outcome_pending" ||
        event.reason === "relay_refused_refresh"))
      ? info
      : debug;
  log("relay.access_token", { ...event, at });
}

export function logRelayRenewal(event: RelayRenewalDiagnostic) {
  debug("relay.session_renewal", event);
}

export type RelayAccessReporter = typeof logRelayAccess;

export function relayAccessReporter(
  context?: RelayIncidentContext,
  log: RelayAccessReporter = logRelayAccess
): RelayAccessReporter {
  if (!context) return log;
  return (event, at) => {
    log(event, at);
    try {
      const incident = parseRelayIncidentEvent(
        event.phase === "credential_unavailable"
          ? {
              phase: "credential_read",
              state:
                event.state === "unreadable"
                  ? "lost"
                  : event.state === "refreshing"
                    ? "pending"
                    : event.state === "erase_failed"
                      ? "unavailable"
                      : "missing",
            }
          : event
      );
      if (incident) context.record(incident);
    } catch {
      // A diagnostic observer cannot fail credential handling.
    }
  };
}
