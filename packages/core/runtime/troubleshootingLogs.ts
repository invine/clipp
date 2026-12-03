import {
  isTroubleshootingEventName,
  safeTroubleshootingDetails,
} from "./troubleshootingEvents.js";
import type { LogLevel } from "../logger.js";

export const TROUBLESHOOTING_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
export const TROUBLESHOOTING_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const TROUBLESHOOTING_LOG_BATCH_SIZE = 128;

export type TroubleshootingRuntime = "electron" | "chrome" | "android";
export type TroubleshootingSource =
  | "main"
  | "renderer"
  | "worker"
  | "offscreen"
  | "extension-ui"
  | "webview"
  | "native";

export type TroubleshootingExportResult =
  "saved" | "downloaded" | "shared" | "cancelled" | "unavailable";

export type TroubleshootingEvent = {
  at: number;
  level: LogLevel;
  event: string;
  details?: Record<string, string | number>;
};

type StoredEvent = TroubleshootingEvent & {
  source: TroubleshootingSource;
  version: string;
};

type Snapshot = {
  schema: 1;
  entries: StoredEvent[];
  agedOut: number;
  budgetRotated: number;
  dropped: number;
};

/** One installation owner reads and atomically replaces this snapshot. */
export type TroubleshootingLogPersistence = {
  read(): Promise<unknown>;
  write(snapshot: Snapshot): Promise<void>;
};

const levels = new Set(["debug", "info", "warn", "error"]);
const encoder = new TextEncoder();
const versionPattern =
  /^\d{1,6}(?:\.\d{1,6}){1,3}(?:[-+][a-zA-Z0-9.-]{1,32})?$/;
const emptySnapshot = (): Snapshot => ({
  schema: 1,
  entries: [],
  agedOut: 0,
  budgetRotated: 0,
  dropped: 0,
});

export function validateTroubleshootingEvent(
  input: unknown
): TroubleshootingEvent | undefined {
  if (!input || typeof input !== "object") return;
  const { at, level, event, details } = input as Partial<TroubleshootingEvent>;
  if (
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at < 0 ||
    at > 8.64e15 ||
    !level ||
    !levels.has(level) ||
    !isTroubleshootingEventName(event)
  )
    return;
  const safeDetails = safeTroubleshootingDetails(details);
  return { at, level, event, ...(safeDetails && { details: safeDetails }) };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
}

function appVersion(version: unknown): string {
  return typeof version === "string" && versionPattern.test(version)
    ? version
    : "unknown";
}

function bytes(value: unknown) {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

function loadSnapshot(
  input: unknown,
  sources: ReadonlySet<TroubleshootingSource>,
  now: number
): { snapshot: Snapshot; scrubbed: boolean } {
  const snapshot = emptySnapshot();
  if (input === null || input === undefined)
    return { snapshot, scrubbed: false };
  if (typeof input !== "object") throw new Error("invalid_troubleshooting_log");
  const value = input as Partial<Snapshot>;
  if (value.schema !== 1 || !Array.isArray(value.entries))
    throw new Error("invalid_troubleshooting_log");
  snapshot.agedOut = count(value.agedOut);
  snapshot.budgetRotated = count(value.budgetRotated);
  snapshot.dropped = count(value.dropped);
  for (const row of value.entries) {
    const event = validateTroubleshootingEvent(row);
    if (!event || !sources.has(row.source)) {
      snapshot.dropped++;
      continue;
    }
    snapshot.entries.push({
      ...event,
      at: Math.min(now, event.at),
      source: row.source,
      version: appVersion(row.version),
    });
  }
  return {
    snapshot,
    scrubbed: JSON.stringify(input) !== JSON.stringify(snapshot),
  };
}

function retained(snapshot: Snapshot, now: number): Snapshot {
  const next = { ...snapshot };
  next.entries = snapshot.entries
    .filter((entry) => entry.at > now - TROUBLESHOOTING_LOG_MAX_AGE_MS)
    .sort((left, right) => left.at - right.at);
  next.agedOut += snapshot.entries.length - next.entries.length;
  let size = bytes(next);
  let start = 0;
  while (size > TROUBLESHOOTING_LOG_MAX_BYTES && start < next.entries.length) {
    size -= bytes(next.entries[start++]) + 1;
    next.budgetRotated++;
  }
  if (start) {
    next.entries = next.entries.slice(start);
    // Include the last separator adjustment and any counter digits added by rotation.
    while (bytes(next) > TROUBLESHOOTING_LOG_MAX_BYTES) {
      next.entries.shift();
      next.budgetRotated++;
    }
  }
  return next;
}

export function createTroubleshootingLogStore({
  runtime,
  version: rawVersion,
  sources: expectedSources,
  persistence,
  now = Date.now,
}: {
  runtime: TroubleshootingRuntime;
  version: string;
  sources: readonly TroubleshootingSource[];
  persistence: TroubleshootingLogPersistence;
  now?: () => number;
}) {
  const sources = new Set(expectedSources);
  const version = appVersion(rawVersion);
  let saved: Snapshot | undefined;
  let pending: StoredEvent[] = [];
  let dropped = 0;
  let unavailable = false;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiration: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    if (running || timer) return;
    timer = setTimeout(() => void flush(), 40);
  }

  async function drain() {
    do {
      const batch = pending;
      const losses = dropped;
      pending = [];
      dropped = 0;
      try {
        let scrubbed = false;
        if (!saved) {
          const loaded = loadSnapshot(await persistence.read(), sources, now());
          saved = loaded.snapshot;
          scrubbed = loaded.scrubbed;
        }
        const snapshot = retained(
          {
            ...saved,
            entries: [...saved.entries, ...batch],
            dropped: saved.dropped + losses,
          },
          now()
        );
        if (
          scrubbed ||
          batch.length ||
          losses ||
          snapshot.agedOut !== saved.agedOut ||
          snapshot.budgetRotated !== saved.budgetRotated
        )
          await persistence.write(snapshot);
        saved = snapshot;
        unavailable = false;
      } catch {
        dropped += batch.length + losses;
        unavailable = true;
        return;
      }
    } while (pending.length || dropped);
  }

  function flush() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!running) {
      running = drain().finally(() => {
        running = undefined;
        if (expiration) clearTimeout(expiration);
        if (!unavailable && (pending.length || dropped)) schedule();
        if (!unavailable && saved?.entries.length) {
          const nextExpiry =
            saved.entries[0].at + TROUBLESHOOTING_LOG_MAX_AGE_MS;
          expiration = setTimeout(
            () => void flush(),
            Math.max(
              1,
              Math.min(TROUBLESHOOTING_LOG_MAX_AGE_MS, nextExpiry - now())
            )
          );
          if (typeof expiration === "object") expiration.unref?.();
        }
      });
    }
    return running;
  }

  schedule();
  return {
    append(source: TroubleshootingSource, events: unknown, lost = 0) {
      if (!sources.has(source) || !Array.isArray(events)) return;
      const receivedAt = now();
      dropped += Math.min(count(lost), 1_000_000);
      const accepted = Math.min(
        events.length,
        TROUBLESHOOTING_LOG_BATCH_SIZE - pending.length
      );
      dropped += events.length - accepted;
      for (let index = 0; index < accepted; index++) {
        const event = validateTroubleshootingEvent(events[index]);
        if (event)
          pending.push({
            ...event,
            at: Math.min(event.at, receivedAt),
            source,
            version,
          });
        else dropped++;
      }
      schedule();
    },
    flush,
    async exportReport(
      unavailableSources: readonly TroubleshootingSource[] = []
    ) {
      await flush();
      const snapshot = retained(saved ?? emptySnapshot(), now());
      const entries = snapshot.entries;
      const first = entries[0];
      const last = entries[entries.length - 1];
      const iso = (at: number) => new Date(at).toISOString();
      const observed = new Map<
        TroubleshootingSource,
        { first: number; last: number }
      >();
      for (const entry of entries) {
        const interval = observed.get(entry.source);
        if (interval) interval.last = entry.at;
        else observed.set(entry.source, { first: entry.at, last: entry.at });
      }
      return [
        "Clipp troubleshooting logs",
        `Clipp ${version} · ${runtime}`,
        `Exported: ${iso(now())}`,
        `Coverage: ${first && last ? `${iso(first.at)} through ${iso(last.at)}` : "no retained events"}`,
        `Source coverage: ${expectedSources
          .map((source) => {
            const interval = observed.get(source);
            const bounds = interval
              ? `${iso(interval.first)} through ${iso(interval.last)}`
              : "no retained events";
            const status = unavailableSources.includes(source)
              ? `${bounds}; currently unavailable`
              : bounds;
            return `${source} (${status})`;
          })
          .join(", ")}`,
        "Retention: seven days or 5 MiB, whichever comes first",
        `Expired events: ${snapshot.agedOut}`,
        `Size-rotated events: ${snapshot.budgetRotated}`,
        `Dropped events: ${snapshot.dropped + dropped}`,
        ...(unavailable
          ? [
              "Log storage is currently unavailable. Coverage may be incomplete.",
            ]
          : []),
        "",
        ...entries.map(
          ({ at, level, source, version, event, details }) =>
            `${iso(at)} [${level.toUpperCase()}] ${source} (Clipp ${version}) ${event}${details ? ` ${JSON.stringify(details)}` : ""}`
        ),
        "",
      ].join("\n");
    },
  };
}

/** Keeps at most one batch in transit and one batch waiting for the owner. */
export function createTroubleshootingLogForwarder(
  send: (
    events: readonly TroubleshootingEvent[],
    dropped: number
  ) => Promise<boolean>
) {
  let pending: TroubleshootingEvent[] = [];
  let dropped = 0;
  let running: Promise<boolean> | undefined;

  function flush(): Promise<boolean> {
    return (running ??= drain().finally(() => {
      running = undefined;
      if (pending.length) queueMicrotask(() => void flush());
    }));
  }

  async function drain() {
    do {
      const batch = pending;
      const losses = dropped;
      if (!batch.length && !losses) return true;
      pending = [];
      dropped = 0;
      try {
        if (await send(batch, losses)) continue;
      } catch {
        // Retry the loss count on the next available producer write.
      }
      dropped += losses + batch.length + pending.length;
      pending = [];
      return false;
    } while (pending.length || dropped);
    return true;
  }

  return {
    write(event: TroubleshootingEvent) {
      if (pending.length < TROUBLESHOOTING_LOG_BATCH_SIZE) pending.push(event);
      else dropped++;
      if (!running && pending.length === 1) queueMicrotask(() => void flush());
    },
    flush,
  };
}
