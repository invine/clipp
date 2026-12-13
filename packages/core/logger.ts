import {
  isTroubleshootingEventName,
  safeTroubleshootingDetails,
} from "./runtime/troubleshootingEvents.js";
import {
  createTroubleshootingNetworkObservations,
  type NetworkEventName,
  type NetworkOutcome,
  type NetworkObservationDetails,
  type NetworkTrigger,
} from "./runtime/troubleshootingNetwork.js";
import type { TroubleshootingEvent } from "./runtime/troubleshootingLogs.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

let currentLevel: LogLevel | undefined;
let consoleLevel: LogLevel | undefined;
let troubleshootingSink: ((event: TroubleshootingEvent) => void) | undefined;

const networkObservations = createTroubleshootingNetworkObservations(
  (observation) => {
    try {
      const details = safeTroubleshootingDetails(observation.details);
      troubleshootingSink?.({ ...observation, details });
    } catch {
      // A diagnostic producer must not interfere with network work.
    }
  }
);

export function flushTroubleshootingNetworkObservations() {
  networkObservations.flush();
}

export function observeNetworkWork(
  event: NetworkEventName,
  trigger: NetworkTrigger,
  outcome: NetworkOutcome,
  timing?: NetworkObservationDetails
) {
  const level = outcome === "failed" ? "warn" : "info";
  if (troubleshootingSink && order[level] >= order[currentLevel ?? "info"])
    networkObservations.record(Date.now(), event, trigger, outcome, timing);
}

const dialFailureReasons = new Map<string, NetworkObservationDetails["reason"]>(
  [
    ["NoValidAddressesError", "no_eligible_address"],
    ["DialDeniedError", "dial_denied"],
    ["AbortError", "aborted"],
    ["TimeoutError", "timeout"],
  ]
);

export async function observeConnectionDial<T>(
  trigger: NetworkTrigger,
  dial: () => Promise<T>,
  validate?: (result: T) => void
): Promise<T> {
  if (!troubleshootingSink) {
    const connection = await dial();
    validate?.(connection);
    return connection;
  }
  const startedAt = performance.now();
  observeNetworkWork("Connection dial", trigger, "attempted");
  try {
    const connection = await dial();
    validate?.(connection);
    observeNetworkWork("Connection dial", trigger, "connected", {
      elapsedMs: Math.round(performance.now() - startedAt),
    });
    return connection;
  } catch (error) {
    const reason =
      error instanceof Error ? dialFailureReasons.get(error.name) : undefined;
    observeNetworkWork("Connection dial", trigger, "failed", {
      elapsedMs: Math.round(performance.now() - startedAt),
      reason: reason ?? "dial_failed",
    });
    throw error;
  }
}

/** A runtime attaches its component-local producer before starting its services. */
export function setTroubleshootingLogSink(
  sink: (event: TroubleshootingEvent) => void
) {
  flushTroubleshootingNetworkObservations();
  networkObservations.reset();
  troubleshootingSink = sink;
  return () => {
    if (troubleshootingSink !== sink) return;
    flushTroubleshootingNetworkObservations();
    networkObservations.reset();
    troubleshootingSink = undefined;
  };
}
const MAX_LOG_STRING_LENGTH = 256;
const MAX_LOG_ARRAY_LENGTH = 50;
// Only fixed classifications may survive redaction; never emit arbitrary text
// from transport errors, which can embed addresses, tokens, or user content.
const SAFE_ERROR_NAMES = new Map([
  ["UnexpectedEOFError", "unexpected_eof"],
  ["NotFoundError", "not_found"],
  ["AbortError", "aborted"],
  ["TimeoutError", "timeout"],
  ["UnsupportedProtocolError", "unsupported_protocol"],
]);
const SAFE_ERROR_MESSAGES = new Set([
  "messaging_not_started",
  "peer_not_connected",
  "no_eligible_address",
  "revoked_peer",
  "history_snapshot_busy",
  "history_stream_timeout",
  "live_clip_stream_timeout",
  "stream_progress_timeout",
  "stream_cancelled",
  "stream_not_consumed",
  "signed_peer_record_unavailable",
  "invalid_signed_peer_record",
  "managed_relay_host_unavailable",
]);
const REDACTED_LOG_KEYS = new Set([
  "content",
  "devicename",
  "deviceid",
  "localdevicealias",
  "localdevicealiases",
  "peerid",
  "peerids",
  "authenticatedpeerid",
  "targetpeerid",
  "remotepeerid",
  "initiatorpeerid",
  "senderpeerid",
  "from",
  "to",
  "target",
  "targets",
  "storedtargets",
  "addr",
  "addrs",
  "directaddr",
  "multiaddr",
  "multiaddrs",
  "selfaddrs",
  "relay",
  "relays",
  "configuredrelays",
  "circuitrelays",
  "activeconnections",
  "privatekey",
  "rawshareintent",
  "rawprotocolframe",
  "protocolframe",
  "frame",
  "frames",
  "requestenvelope",
  "rawpairingenvelope",
  "signature",
  "signedpayload",
  "signedpeerrecord",
  "error",
  "message",
  "stack",
]);

const order: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export function setLogLevel(level: LogLevel) {
  currentLevel = level;
}

export function setConsoleLogLevel(level: LogLevel) {
  consoleLevel = level;
}

function isBrowserDocumentRuntime() {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function boundLogString(value: string): string {
  return value.length <= MAX_LOG_STRING_LENGTH
    ? value
    : `${value.slice(0, MAX_LOG_STRING_LENGTH)}…[truncated]`;
}

function sanitizeLogArg(
  arg: unknown,
  key?: string,
  seen = new WeakSet<object>()
): unknown {
  const normalizedKey = key?.replace(/[^a-z0-9]/gi, "").toLowerCase();
  if (normalizedKey && REDACTED_LOG_KEYS.has(normalizedKey))
    return "[REDACTED]";
  if (typeof arg === "string") {
    return boundLogString(arg);
  }
  if (
    typeof arg === "undefined" ||
    typeof arg === "number" ||
    typeof arg === "boolean" ||
    arg === null
  ) {
    return arg;
  }
  if (typeof arg === "bigint") return arg.toString();
  if (typeof arg === "function") return `[Function ${arg.name || "anonymous"}]`;
  if (arg instanceof ArrayBuffer || ArrayBuffer.isView(arg)) {
    return `[binary ${arg.byteLength} bytes]`;
  }
  if (arg instanceof Error) {
    const reason =
      SAFE_ERROR_NAMES.get(arg.name) ??
      (SAFE_ERROR_MESSAGES.has(arg.message) ? arg.message : undefined);
    return {
      name: boundLogString(arg.name),
      message: "[REDACTED]",
      ...(reason ? { reason } : {}),
    };
  }
  if (typeof arg !== "object") return boundLogString(String(arg));
  if (seen.has(arg)) return "[Circular]";
  seen.add(arg);
  if (Array.isArray(arg)) {
    const sanitized = arg
      .slice(0, MAX_LOG_ARRAY_LENGTH)
      .map((value) => sanitizeLogArg(value, undefined, seen));
    if (arg.length > MAX_LOG_ARRAY_LENGTH)
      sanitized.push(`[${arg.length - MAX_LOG_ARRAY_LENGTH} more items]`);
    seen.delete(arg);
    return sanitized;
  }
  const prototype = Object.getPrototypeOf(arg);
  if (prototype !== Object.prototype && prototype !== null) {
    const sanitized = boundLogString(String(arg));
    seen.delete(arg);
    return sanitized;
  }
  const sanitized = Object.fromEntries(
    Object.entries(arg).map(([entryKey, value]) => [
      entryKey,
      sanitizeLogArg(value, entryKey, seen),
    ])
  );
  seen.delete(arg);
  return sanitized;
}

function serializeLogArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (typeof arg === "undefined") return "undefined";
  try {
    const serialized = JSON.stringify(arg);
    return serialized ?? String(arg);
  } catch {
    return String(arg);
  }
}

function consoleArgs(message: string, details: unknown[]): unknown[] {
  const sanitized = [
    boundLogString(message),
    ...details.map((detail) =>
      typeof detail === "string" ? "[REDACTED]" : sanitizeLogArg(detail)
    ),
  ];
  if (!isBrowserDocumentRuntime()) return sanitized;
  return [sanitized.map(serializeLogArg).join(" ")];
}

function emit(level: LogLevel, message: string, details: unknown[]) {
  if (
    order[level] >= order[currentLevel ?? "info"] &&
    troubleshootingSink &&
    isTroubleshootingEventName(message)
  ) {
    try {
      const safeDetails = safeTroubleshootingDetails(details[0]);
      troubleshootingSink({
        at: Date.now(),
        level,
        event: message,
        ...(safeDetails && { details: safeDetails }),
      });
    } catch {
      // Troubleshooting evidence must never prevent the underlying operation.
    }
  }
  if (order[level] >= order[consoleLevel ?? currentLevel ?? "debug"])
    console[level](...consoleArgs(message, details));
}

export function debug(message: string, ...details: unknown[]) {
  emit("debug", message, details);
}

export function info(message: string, ...details: unknown[]) {
  emit("info", message, details);
}

export function warn(message: string, ...details: unknown[]) {
  emit("warn", message, details);
}

export function error(message: string, ...details: unknown[]) {
  emit("error", message, details);
}
