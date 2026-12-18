import type { TroubleshootingEvent } from "./troubleshootingLogs.js";

export const networkEventNames = [
  "Reconnect check",
  "Network work deferred",
  "Connection dial",
  "Relay retry scheduled",
  "Relay reservation check",
  "Relay retry check",
  "Rendezvous registration",
  "Rendezvous exact lookup",
  "Network observations dropped",
] as const;

export const networkTriggers = [
  "startup",
  "scheduled",
  "requested",
  "discovery",
  "relay-startup",
  "managed-relay",
  "relay-retry",
  "reservation-timer",
  "registration-renewal",
  "rendezvous",
] as const;

export const networkOutcomes = [
  "checked",
  "no_trusted_devices",
  "already_connected",
  "already_running",
  "no_eligible_address",
  "transport_unavailable",
  "reservations_disabled",
  "no_relays",
  "already_reserved",
  "reserved",
  "backoff",
  "attempted",
  "connected",
  "succeeded",
  "no_record",
  "failed",
] as const;

const networkEvents = new Set<string>(networkEventNames);
export const isTroubleshootingNetworkEvent = (event: string) =>
  networkEvents.has(event);

export type NetworkEventName = Exclude<
  (typeof networkEventNames)[number],
  "Network observations dropped"
>;
export type NetworkTrigger = (typeof networkTriggers)[number];
const networkTriggerValues = new Set<string>(networkTriggers);
export function isNetworkTrigger(value: unknown): value is NetworkTrigger {
  return typeof value === "string" && networkTriggerValues.has(value);
}
export type NetworkOutcome = (typeof networkOutcomes)[number];
export type NetworkObservationDetails = {
  intervalMs?: number;
  elapsedMs?: number;
  waitMs?: number;
  reason?:
    | "no_eligible_address"
    | "dial_denied"
    | "aborted"
    | "timeout"
    | "dial_failed";
};

const WINDOW_MS = 60_000;
// At most 48 first rows and 48 repeat summaries per producer per activity
// window, plus a loss row. Explicit exports can drain a window sooner.
const MAX_GROUPS = 48;
const MAX_INFO_GROUPS = 40;
const MAX_COUNT = 1_000_000;
type Group = {
  event: NetworkEventName;
  level: TroubleshootingEvent["level"];
  networkTrigger: NetworkTrigger;
  networkOutcome: NetworkOutcome;
  count: number;
  firstRepeatAt: number;
  lastRepeatAt: number;
  timing?: NetworkObservationDetails;
};

/** First observations are durable candidates immediately. Repeats wait for existing work or export. */
export function createTroubleshootingNetworkObservations(
  write: (event: TroubleshootingEvent) => void
) {
  const groups = new Map<string, Group>();
  let windowStartedAt: number | undefined;
  let infoGroups = 0;
  let dropped = 0;
  let lastDroppedAt = 0;

  function flush() {
    for (const group of groups.values()) {
      if (!group.count) continue;
      const { intervalMs, elapsedMs, waitMs, reason } = group.timing ?? {};
      write({
        // Expire the whole summary when its earliest included sample ages out.
        at: group.firstRepeatAt,
        level: group.level,
        event: group.event,
        details: {
          networkTrigger: group.networkTrigger,
          networkOutcome: group.networkOutcome,
          networkCount: group.count,
          observedFrom: group.firstRepeatAt,
          observedTo: group.lastRepeatAt,
          ...(reason !== undefined && { reason }),
          ...(intervalMs !== undefined && { intervalMs }),
          ...(elapsedMs !== undefined && { lastElapsedMs: elapsedMs }),
          ...(waitMs !== undefined && { lastWaitMs: waitMs }),
        },
      });
      group.count = 0;
    }
    if (dropped) {
      write({
        at: lastDroppedAt,
        level: "warn",
        event: "Network observations dropped",
        details: { networkCount: dropped },
      });
      dropped = 0;
    }
  }

  return {
    flush,
    reset() {
      groups.clear();
      infoGroups = 0;
      windowStartedAt = undefined;
      dropped = 0;
    },
    record(
      at: number,
      event: NetworkEventName,
      networkTrigger: NetworkTrigger,
      networkOutcome: NetworkOutcome,
      timing?: NetworkObservationDetails
    ) {
      if (
        windowStartedAt === undefined ||
        at < windowStartedAt ||
        at - windowStartedAt >= WINDOW_MS
      ) {
        flush();
        groups.clear();
        infoGroups = 0;
        windowStartedAt = at;
      }
      const key = `${event}:${networkTrigger}:${networkOutcome}:${timing?.intervalMs ?? ""}:${timing?.reason ?? ""}`;
      const existing = groups.get(key);
      if (existing && existing.count < MAX_COUNT) {
        if (!existing.count) existing.firstRepeatAt = at;
        existing.count++;
        existing.lastRepeatAt = at;
        existing.timing = timing;
        return;
      }
      const level = networkOutcome === "failed" ? "warn" : "info";
      if (
        existing ||
        groups.size >= MAX_GROUPS ||
        (level === "info" && infoGroups >= MAX_INFO_GROUPS)
      ) {
        dropped = Math.min(MAX_COUNT, dropped + 1);
        lastDroppedAt = at;
        return;
      }
      if (level === "info") infoGroups++;
      groups.set(key, {
        event,
        level,
        networkTrigger,
        networkOutcome,
        count: 0,
        firstRepeatAt: 0,
        lastRepeatAt: 0,
      });
      write({
        at,
        event,
        level,
        details: { networkTrigger, networkOutcome, networkCount: 1, ...timing },
      });
    },
  };
}
