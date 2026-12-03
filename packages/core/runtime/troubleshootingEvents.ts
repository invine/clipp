// Keep only fixed Clipp-owned names here. Never register user or third-party strings.
const names = new Set([
  "Clipboard changed",
  "Clipboard History cleared",
  "Clipboard History capture attempted",
  "Clipboard History capture queued after storage failure",
  "Clipboard service started",
  "Clipboard service stopped",
  "Clipp Electron bootstrap",
  "Clipp bootstrap failed",
  "DCUtR service missing or invalid; skipping",
  "DCUtR service unavailable; continuing without",
  "Database close failed",
  "Device identity initialization failed",
  "Discovered peer",
  "Discovered peer dial failed",
  "Discovered peer has no dialable addresses",
  "Dock icon could not be shown",
  "Ensuring relay reservations",
  "Failed to apply live Clip to clipboard",
  "Failed to clear history",
  "Failed to clear live Clip application recovery",
  "Failed to persist live Clip application recovery",
  "Failed to persist updated multiaddrs",
  "Failed to recheck Clip before live side effect",
  "Failed to store live Clip",
  "Failed to store local clip",
  "History request delivery failed",
  "History snapshot busy",
  "History snapshot delivery failed",
  "History snapshot framing failed",
  "History snapshot propagation failed",
  "History snapshot read failed",
  "History snapshot sender inactive",
  "History snapshot skipped ineligible Clip",
  "History snapshot storage failed",
  "Incoming chunk empty or not bytes",
  "Incoming protocol stream",
  "Incoming stream failed",
  "Incoming stream missing async iterator",
  "Incoming stream missing peer id",
  "Invalid relay addrs filtered out",
  "Invalid relay circuit listen addr skipped",
  "Live Clip delivery failed",
  "Live Clip not eligible for delivery",
  "Loaded identity",
  "Local Clip stored",
  "Log level changed",
  "Managed relay startup failed",
  "Managed relay stop failed",
  "Managed relay stop failed during identity rotation",
  "Membership Signed Peer Record ignored",
  "Messaging send completed",
  "Messaging send failed",
  "Messaging send requested",
  "Messaging start failed",
  "Messaging stream send failed",
  "Messaging transport started",
  "Messaging transport stop failed",
  "Messaging transport stopped",
  "Native WebRTC cleanup failed",
  "No handlers for incoming protocol",
  "Paired peer exact lookup failed; using known reachability",
  "Paired peer reconnect failed",
  "Paired peer reconnect pass failed",
  "Paired peer reconnect skipped: no target",
  "Paired peer reconnect succeeded",
  "Pairing message processing failed",
  "Peer ID dial resolved stored targets",
  "Peer connection closed",
  "Peer connection observed",
  "Peer connection snapshot",
  "Peer connection upgraded from relay to direct",
  "Peer dial requested",
  "Peer has direct connection after relay dial",
  "Peer relay dial connection status",
  "Pending clipboard capture dropped",
  "Pending clipboard capture evicted",
  "Pending clipboard capture exceeds history capacity",
  "Pending Clipboard History capture processing finished",
  "Processing local clipboard text",
  "Registered protocol handler",
  "Registered protocol stream handler",
  "Relay addresses could not load",
  "Relay addresses could not save",
  "Relay dial failed",
  "Relay keep-alive tag removal failed during shutdown",
  "Relay reservation address available",
  "Relay reservation did not produce all circuit addresses",
  "Relay reservation retry failed",
  "Relay reservation retry skipped: transport manager unavailable",
  "Relay reservation setup",
  "Relay reservation skipped",
  "Rendezvous client diagnostic",
  "Rendezvous discovery pass failed",
  "Rendezvous lookup relay unavailable",
  "Rendezvous lookup returned an invalid Signed Peer Record",
  "Rendezvous registration skipped: relay reservation unavailable",
  "TCP transport missing or invalid; skipping",
  "TCP transport unavailable; continuing without",
  "Troubleshooting export cancelled",
  "Troubleshooting export failed",
  "Troubleshooting export saved",
  "Upgraded relay connection cleanup failed",
  "WebRTC Direct transport missing or invalid; skipping",
  "WebRTC transport factory invalid; skipping",
  "WebRTC transport missing; skipping",
  "WebRTC transports unavailable; continuing without",
  "Workspace opened",
  "Workspace state restored",
  "Workspace state unavailable",
  "Writing clip to clipboard",
  "Writing remote clip",
  "[wrtc] filter proto check failed",
  "[wrtc] filtered out invalid addrs",
  "pairing_message_rejected",
  "relay.access_token",
  "relay.session_renewal",
]);

// Event metadata is opt-in, with fixed string values and bounded numeric fields.
const allowedText = {
  reason: new Set([
    "aborted",
    "authentication_failed",
    "quota_exhausted",
    "session_limit_exceeded",
    "unsupported_protocol",
    "temporarily_unavailable",
    "rate_limited",
    "deadline_exceeded",
    "relay_access_timeout",
    "relay_access_disconnected",
    "relay_access_unavailable",
    "invalid_auth_result",
    "erase_failed",
    "invalid_credentials",
    "invalid_entry",
    "invalid_framing",
    "invalid_signature",
    "oversized_frame",
    "protobuf_decoding_failed",
    "authenticated_identity_mismatch",
    "wrong_target",
    "premature_issued_at",
    "expired_request",
    "revoked_peer",
    "invalid_relay_token_response",
    "invalid_token_response",
    "relay_http_failed",
    "relay_login_needed",
    "refresh_outcome_pending",
    "relay_refused_refresh",
    "relay_token_response_missing_body",
    "relay_token_response_too_large",
    "relay_token_timeout",
    "relay_token_unavailable",
    "token_exchange_failed",
    "token_response_too_large",
    "unexpected_failure",
  ]),
  phase: new Set([
    "cached",
    "scheduled",
    "timer_fired",
    "started",
    "token_unavailable",
    "authenticating",
    "succeeded",
    "failed",
    "credential_unavailable",
    "refresh_failed",
    "credential_read",
    "credential_write",
    "recovery_started",
    "enrollment_started",
    "exchange_succeeded",
    "refresh_joined",
    "refresh_started",
    "refresh_succeeded",
  ]),
  state: new Set([
    "missing",
    "refreshing",
    "unreadable",
    "erase_failed",
    "ready",
    "pending",
    "unavailable",
    "lost",
  ]),
  outcome: new Set(["saved", "failed"]),
  logLevel: new Set(["debug", "info", "warn", "error"]),
  direction: new Set(["incoming"]),
  messageType: new Set(["request", "response", "unknown"]),
  connectionPath: new Set(["direct", "relayed", "unknown"]),
  transport: new Set(["tcp", "wss", "webrtc_direct", "unknown"]),
  stage: new Set(["access_token", "authentication"]),
};
const allowedNumber = new Set([
  "suppressedCount",
  "elapsedMs",
  "attempt",
  "frameSize",
]);

export function isTroubleshootingEventName(value: unknown): value is string {
  return typeof value === "string" && names.has(value);
}

export function safeTroubleshootingDetails(
  value: unknown
): Record<string, string | number> | undefined {
  if (!value || typeof value !== "object") return;
  const details = value as Record<string, unknown>;
  const safe: Record<string, string | number> = {};
  for (const [field, allowed] of Object.entries(allowedText)) {
    const detail = details[field];
    if (typeof detail === "string" && allowed.has(detail)) safe[field] = detail;
  }
  for (const field of allowedNumber) {
    const detail = details[field];
    if (
      typeof detail === "number" &&
      Number.isInteger(detail) &&
      detail >= 0 &&
      detail <= 7 * 24 * 60 * 60_000
    )
      safe[field] = detail;
  }
  for (const timestamp of ["scheduledAt", "sessionExpiresAt", "expiresAt"]) {
    const detail = details[timestamp];
    if (
      typeof detail === "number" &&
      Number.isSafeInteger(detail) &&
      detail >= 0 &&
      detail <= 8.64e15
    )
      safe[timestamp] = detail;
  }
  if (Object.keys(safe).length) return safe;
}
