import {
  TROUBLESHOOTING_LOG_MAX_AGE_MS,
  type TroubleshootingReportSource,
} from "@core/runtime/troubleshootingLogs";
import { readWebViewTrace } from "./backgroundContinuityNative";

const MAX_NATIVE_EVENTS = 2 * 512;

export type NativeContinuityLog = {
  entries: unknown[];
  agedOut: number;
  rotated: number;
  dropped: number;
  exportedAt?: unknown;
  environment?: unknown;
  observedBackgroundFailureCount?: unknown;
  supportState?: unknown;
  heartbeatTrace?: unknown;
  historyIncomplete?: unknown;
};

const nativeEvents = new Map([
  ["service_transition", "Android background service transition"],
  ["heartbeat_transition", "Android background heartbeat"],
  ["lifecycle_transition", "Android background lifecycle transition"],
  ["connection_transition", "Android background connection transition"],
  ["pending_action_count", "Android background pending actions"],
  ["pending_application_presence", "Android background pending application"],
  ["clipboard_capture_eligibility", "Android background clipboard eligibility"],
  ["notification_availability", "Android background notification availability"],
  ["environment_snapshot", "Android background environment"],
  ["observed_background_failure", "Android background continuity failure"],
]);

function nativeRow(raw: unknown) {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  const event =
    typeof row.event === "string" ? nativeEvents.get(row.event) : undefined;
  if (!event) return undefined;
  const truth = row.present ?? row.eligible ?? row.available;
  const continuityState =
    typeof truth === "boolean" ? (truth ? "yes" : "no") : row.value;
  return {
    event,
    at: row.timestamp,
    version: row.version,
    level:
      row.event === "observed_background_failure" ||
      (row.event === "heartbeat_transition" && row.value === "expired")
        ? "warn"
        : row.event === "environment_snapshot"
          ? "debug"
          : "info",
    details: {
      continuityState,
      continuityCount: row.count,
      continuityDurationMs: row.durationMs,
      androidApiLevel: row.androidApiLevel,
      ...(row.event === "environment_snapshot" && {
        androidPowerSaveMode: yesNo(row.powerSaveMode),
        androidBatteryOptimizationExempt: yesNo(
          row.ignoringBatteryOptimizations
        ),
        androidBackgroundRestricted: yesNo(row.backgroundRestricted),
      }),
    },
  };
}

function toReportSource(
  snapshot: NativeContinuityLog
): TroubleshootingReportSource {
  if (!Array.isArray(snapshot.entries))
    throw new Error("diagnostics_unavailable");
  return {
    source: "native",
    entries: snapshot.entries.slice(-MAX_NATIVE_EVENTS).map(nativeRow),
    agedOut: snapshot.agedOut,
    rotated: snapshot.rotated,
    dropped: snapshot.dropped,
  };
}

function fields(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function observationTime(value: unknown): string {
  return natural(value) && value <= 8.64e15
    ? new Date(value).toISOString()
    : "unknown";
}

function hardwareLabel(value: unknown): string {
  return typeof value === "string" && /^[\p{L}\p{N} ._()+-]{1,96}$/u.test(value)
    ? value
    : "unknown";
}

function yesNo(value: unknown): string {
  if (value === true) return "yes";
  if (value === false) return "no";
  return "unknown";
}

function continuitySettings(snapshot: NativeContinuityLog): string {
  const heading = "Android Background Continuity settings sampled at export";
  if (!natural(snapshot.exportedAt)) return `\n${heading}: unavailable\n`;

  const env = fields(snapshot.environment);
  const api = natural(env.androidApiLevel) ? env.androidApiLevel : "unknown";
  const failures = natural(snapshot.observedBackgroundFailureCount)
    ? snapshot.observedBackgroundFailureCount
    : "unknown";
  const support =
    snapshot.supportState === "limited" ||
    snapshot.supportState === "unqualified"
      ? snapshot.supportState
      : "unknown";
  return [
    "",
    `${heading}: ${observationTime(snapshot.exportedAt)}`,
    `Android version: ${hardwareLabel(env.androidRelease)} (API ${api})`,
    `Manufacturer: ${hardwareLabel(env.manufacturer)}`,
    `Model: ${hardwareLabel(env.model)}`,
    `Power saver: ${yesNo(env.powerSaveMode)}`,
    `Exempt from battery optimization: ${yesNo(env.ignoringBatteryOptimizations)}`,
    `Background restricted: ${yesNo(env.backgroundRestricted)}`,
    `Observed background failures: ${failures}`,
    `Background Continuity support: ${support}`,
    "",
  ].join("\n");
}

// Android ApplicationExitInfo.REASON_* values. Keep new platform codes visible
// without ever interpolating OS descriptions, process names or crash traces.
const exitReasons: Record<number, string> = {
  0: "UNKNOWN",
  1: "EXIT_SELF",
  2: "SIGNALED",
  3: "LOW_MEMORY",
  4: "CRASH",
  5: "CRASH_NATIVE",
  6: "ANR",
  7: "INITIALIZATION_FAILURE",
  8: "PERMISSION_CHANGE",
  9: "EXCESSIVE_RESOURCE_USAGE",
  10: "USER_REQUESTED",
  11: "USER_STOPPED",
  12: "DEPENDENCY_DIED",
  13: "OTHER",
  14: "FREEZER",
  15: "PACKAGE_STATE_CHANGE",
  16: "PACKAGE_UPDATED",
  17: "MEMORY_LIMITER",
  18: "ANOMALY",
};

export function processExitSection(raw: unknown, now: number): string {
  const heading = "\nAndroid process exit history";
  const { supported, entries, lowMemoryKillReportSupported } = fields(raw);
  if (supported === false) return `${heading}: requires Android 11 or later\n`;
  if (supported !== true || !Array.isArray(entries))
    return `${heading}: unavailable\n`;

  const lines: string[] = [];
  for (const entry of entries.slice(0, 32)) {
    const row = fields(entry);
    const { timestamp, process, reason, status } = row;
    if (
      !natural(timestamp) ||
      timestamp > now ||
      timestamp <= now - TROUBLESHOOTING_LOG_MAX_AGE_MS ||
      (process !== "main" && process !== "service-peer") ||
      !natural(reason)
    )
      continue;

    const details = [
      observationTime(timestamp),
      process,
      `reason=${exitReasons[reason] ?? "UNKNOWN"} (${reason})`,
    ];
    if (natural(status) && (reason === 1 || reason === 2))
      details.push(`${reason === 2 ? "signal" : "exitCode"}=${status}`);
    for (const key of ["importance", "pssKb", "rssKb"]) {
      const value = row[key];
      if (natural(value)) details.push(`${key}=${value}`);
    }
    lines.push(details.join(" "));
  }
  if (!lines.length)
    return `${heading}: No retained exits for Clipp in the last seven days\n`;
  return [
    `${heading} (up to 32 recent records, last seven days, newest first)`,
    "Android may retain only some exits. The service peer can also exit during a normal stop.",
    `Low-memory kill reporting supported: ${yesNo(lowMemoryKillReportSupported)}`,
    ...lines,
    "",
  ].join("\n");
}

const traceSources = {
  native: {
    limit: 128,
    stages: new Set([
      "ACTIVITY_CREATED",
      "ACTIVITY_STARTED",
      "ACTIVITY_RESUMED",
      "ACTIVITY_PAUSED",
      "ACTIVITY_STOPPED",
      "ACTIVITY_DESTROYED",
      "RENDERER_CRASHED",
      "RENDERER_KILLED",
      "RENDERER_UNRESPONSIVE",
      "RENDERER_RESPONSIVE",
      "BRIDGE_RECEIVED",
      "BRIDGE_FENCED",
      "SERVICE_START_REJECTED",
      "SERVICE_HEARTBEAT_RECEIVED",
      "WATCHDOG_ARMED",
      "HEARTBEAT_APPLIED",
      "WATCHDOG_EXPIRED",
    ]),
    numbers: ["tickAtMs", "elapsedRealtimeMs", "uptimeMs", "heartbeatAgeMs"],
    flags: ["wakeLockHeld", "interactive", "deviceIdle", "lightDeviceIdle"],
  },
  webView: {
    limit: 120,
    stages: new Set([
      "timer_tick",
      "bridge_send",
      "bridge_resolved",
      "bridge_rejected",
    ]),
    numbers: ["tickAtMs"],
    flags: ["visible", "focused"],
  },
};

function traceRows(
  input: unknown,
  source: keyof typeof traceSources,
  now: number
) {
  if (!Array.isArray(input)) return [];
  const schema = traceSources[source];
  const rows = [];
  for (const raw of input.slice(-schema.limit)) {
    const row = fields(raw);
    const { stage, timestamp } = row;
    if (
      typeof stage !== "string" ||
      !schema.stages.has(stage) ||
      !natural(timestamp) ||
      timestamp > now ||
      timestamp <= now - TROUBLESHOOTING_LOG_MAX_AGE_MS ||
      (source === "webView" && (!natural(row.tickAtMs) || row.tickAtMs === 0))
    )
      continue;
    const details: Record<string, number | boolean> = {};
    for (const field of schema.numbers) {
      const value = row[field];
      if (natural(value)) details[field] = value;
    }
    for (const field of schema.flags) {
      const value = row[field];
      if (typeof value === "boolean") details[field] = value;
    }
    rows.push({ stage, timestamp, ...details });
  }
  return rows;
}

function heartbeatTraceSection(trace: unknown, now: number): string {
  if (trace === undefined) return "";
  if (trace === null) return "\nHeartbeat trace: unavailable\n";
  const { native, webView } = fields(trace);
  const lines = [
    ...traceRows(native, "native", now).map((row) => ({
      ...row,
      source: "native",
    })),
    ...traceRows(webView, "webView", now).map((row) => ({
      ...row,
      source: "webview",
    })),
  ].sort((left, right) => left.timestamp - right.timestamp);
  return [
    "",
    "Heartbeat trace (trace-enabled build)",
    ...(lines.length
      ? lines.map(
          ({ timestamp, stage, source, ...details }) =>
            `${observationTime(timestamp)} ${source} ${stage} ${JSON.stringify(details)}`
        )
      : ["No retained trace entries"]),
    "",
  ].join("\n");
}

export function prepareContinuityReport(
  snapshot: NativeContinuityLog,
  now: number
) {
  return {
    source: toReportSource(snapshot),
    text:
      continuitySettings(snapshot) +
      (snapshot.historyIncomplete === true
        ? "\nNative Background Continuity event history may be incomplete. Available events are included.\n"
        : "") +
      heartbeatTraceSection(snapshot.heartbeatTrace, now),
  };
}

export function continuityWebViewTrace(now: number) {
  return traceRows(readWebViewTrace(), "webView", now);
}
