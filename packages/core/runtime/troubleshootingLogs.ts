import {
  isTroubleshootingEventName,
  safeTroubleshootingDetails,
} from "./troubleshootingEvents.js";
import { isTroubleshootingNetworkEvent } from "./troubleshootingNetwork.js";
import type { LogLevel } from "../logger.js";

export const TROUBLESHOOTING_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
export const TROUBLESHOOTING_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const TROUBLESHOOTING_LOG_BATCH_SIZE = 128;
const EXPORT_WAIT_MS = 2_000;

export type TroubleshootingRuntime = "electron" | "chrome" | "android";
export type TroubleshootingSource =
  | "main"
  | "renderer"
  | "worker"
  | "offscreen"
  | "extension-ui"
  | "webview"
  | "service-peer"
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

/** A separate durable producer contributes a read-only snapshot to the report. */
export type TroubleshootingReportSource = {
  source: TroubleshootingSource;
  entries: readonly unknown[];
  agedOut: number;
  rotated: number;
  dropped: number;
};

/** One installation owner reads and atomically replaces this snapshot. */
export type TroubleshootingLogPersistence = {
  read(): Promise<unknown>;
  write(snapshot: Snapshot): Promise<void>;
};

const producerOpenedEvents = new Set([
  "Android runtime opened",
  "Background script initialized",
  "Clipp Electron bootstrap",
  "Offscreen messaging started",
  "Workspace opened",
]);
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

function retained(
  snapshot: Snapshot,
  now: number,
  maxBytes = TROUBLESHOOTING_LOG_MAX_BYTES
): Snapshot {
  const next = { ...snapshot };
  next.entries = snapshot.entries
    .filter((entry) => entry.at > now - TROUBLESHOOTING_LOG_MAX_AGE_MS)
    .sort((left, right) => left.at - right.at);
  next.agedOut += snapshot.entries.length - next.entries.length;
  let size = bytes(next);
  let start = 0;
  while (size > maxBytes && start < next.entries.length) {
    size -= bytes(next.entries[start++]) + 1;
    next.budgetRotated++;
  }
  if (start) {
    next.entries = next.entries.slice(start);
    // Include the last separator adjustment and any counter digits added by rotation.
    while (next.entries.length && bytes(next) > maxBytes) {
      next.entries.shift();
      next.budgetRotated++;
    }
  }
  return next;
}

/** A flush joins its current batch and at most one following batch. */
function createBatchFlusher<Outcome>(
  hasPending: () => boolean,
  writeBatch: () => Promise<Outcome>,
  onSettled: (outcome: Outcome) => void
) {
  let running: Promise<Outcome> | undefined;
  let queued: Promise<Outcome> | undefined;

  function startBatch() {
    running = writeBatch().then((outcome) => {
      running = undefined;
      onSettled(outcome);
      return outcome;
    });
    return running;
  }

  return {
    busy: () => !!(running || queued),
    flush() {
      if (queued) return queued;
      if (!running) return startBatch();
      if (!hasPending()) return running;
      queued = running.then(() => {
        queued = undefined;
        return startBatch();
      });
      return queued;
    },
  };
}

function beforeExportDeadline(work: Promise<boolean>) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), EXPORT_WAIT_MS);
    }),
  ]).finally(() => clearTimeout(timeout));
}

export function createTroubleshootingLogStore({
  runtime,
  version: rawVersion,
  sources: expectedSources,
  persistence,
  now = Date.now,
  maxOwnedBytes = TROUBLESHOOTING_LOG_MAX_BYTES,
}: {
  runtime: TroubleshootingRuntime;
  version: string;
  sources: readonly TroubleshootingSource[];
  persistence: TroubleshootingLogPersistence;
  now?: () => number;
  maxOwnedBytes?: number;
}) {
  const sources = new Set(expectedSources);
  const version = appVersion(rawVersion);
  let saved: Snapshot | undefined;
  let pending: StoredEvent[] = [];
  let pendingNetwork = false;
  let dropped = 0;
  let unavailable = false;
  let activeLosses = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activityFlushQueued = false;
  const hasPending = () => !!(pending.length || dropped);

  function schedule() {
    if (batches.busy() || activityFlushQueued) return;
    if (pendingNetwork) {
      // Work already woke the producer. Publish its bounded evidence during
      // this turn instead of scheduling a separate delayed wakeup.
      clearTimeout(timer);
      timer = undefined;
      activityFlushQueued = true;
      queueMicrotask(() => {
        activityFlushQueued = false;
        if (hasPending()) void flush();
      });
    } else if (!timer) {
      timer = setTimeout(() => void flush(), 40);
    }
  }

  async function writeBatch() {
    const batch = pending;
    const losses = dropped;
    activeLosses = losses;
    pending = [];
    pendingNetwork = false;
    dropped = 0;
    // Claim the batch synchronously and register its owner before storage runs.
    await Promise.resolve();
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
        now(),
        maxOwnedBytes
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
    } finally {
      activeLosses = 0;
    }
  }

  const batches = createBatchFlusher(hasPending, writeBatch, () => {
    if (!unavailable && hasPending()) schedule();
  });

  function flush() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    return batches.flush();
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
        if (event) {
          pending.push({
            ...event,
            at: Math.min(event.at, receivedAt),
            source,
            version,
          });
          pendingNetwork ||= isTroubleshootingNetworkEvent(event.event);
        } else dropped++;
      }
      schedule();
    },
    flush,
    async exportReport(
      unavailableSources: readonly TroubleshootingSource[] = [],
      additionalSources: readonly TroubleshootingReportSource[] = []
    ) {
      const storageReady = await beforeExportDeadline(flush().then(() => true));
      const capturedAt = now();
      const owned = saved ?? emptySnapshot();
      const combined = { ...owned, entries: [...owned.entries] };
      let sourceRotated = 0;
      for (const additional of additionalSources) {
        if (!sources.has(additional.source)) continue;
        combined.agedOut += count(additional.agedOut);
        sourceRotated += count(additional.rotated);
        combined.dropped += count(additional.dropped);
        for (const row of additional.entries) {
          const event = validateTroubleshootingEvent(row);
          if (!event) {
            combined.dropped++;
            continue;
          }
          combined.entries.push({
            ...event,
            source: additional.source,
            at: Math.min(event.at, capturedAt),
            version: appVersion((row as { version?: unknown }).version),
          });
        }
      }
      const snapshot = retained(combined, capturedAt);
      const entries = snapshot.entries;
      const first = entries[0];
      let lastObservedAt = first?.at;
      const iso = (at: number) => new Date(at).toISOString();
      const observed = new Map<
        TroubleshootingSource,
        { first: number; last: number }
      >();
      const lastPossibleGap = new Map<
        TroubleshootingSource,
        { after: number; reopenedAt: number }
      >();
      for (const entry of entries) {
        const summaryEnd = entry.details?.observedTo;
        const observedUntil =
          isTroubleshootingNetworkEvent(entry.event) &&
          typeof summaryEnd === "number"
            ? Math.max(entry.at, Math.min(summaryEnd, capturedAt))
            : entry.at;
        lastObservedAt = Math.max(lastObservedAt ?? entry.at, observedUntil);
        const interval = observed.get(entry.source);
        if (interval) {
          if (producerOpenedEvents.has(entry.event) && interval.last < entry.at)
            lastPossibleGap.set(entry.source, {
              after: interval.last,
              reopenedAt: entry.at,
            });
          interval.last = Math.max(interval.last, observedUntil);
        } else
          observed.set(entry.source, { first: entry.at, last: observedUntil });
      }
      return [
        "Clipp troubleshooting logs",
        `Clipp ${version} · ${runtime}`,
        `Exported: ${iso(now())}`,
        `Coverage: ${first && lastObservedAt !== undefined ? `${iso(first.at)} through ${iso(lastObservedAt)}` : "no retained events"}`,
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
        "Coverage describes retained observations. An inactive, restarted or unavailable producer may leave gaps.",
        ...Array.from(
          lastPossibleGap,
          ([source, gap]) =>
            `Possible ${source} coverage gap before reopening: ${iso(gap.after)} through ${iso(gap.reopenedAt)}`
        ),
        "Connection dial counts describe calls at the libp2p dial boundary. Repeated observations carry their own count and interval.",
        "Retention: seven days or 5 MiB, whichever comes first",
        `Expired events: ${snapshot.agedOut}`,
        `Size-rotated events: ${snapshot.budgetRotated}`,
        ...(additionalSources.length
          ? [`Source-buffer-rotated events: ${sourceRotated}`]
          : []),
        `Dropped events: ${snapshot.dropped + dropped + activeLosses}`,
        ...(!storageReady || unavailable
          ? [
              "Log storage is currently unavailable. Coverage may be incomplete.",
            ]
          : []),
        "",
        ...entries.map(({ at, level, source, version, event, details }) => {
          const displayDetails = details && { ...details };
          if (typeof displayDetails?.observedFrom === "number")
            displayDetails.observedFrom = iso(displayDetails.observedFrom);
          if (typeof displayDetails?.observedTo === "number")
            displayDetails.observedTo = iso(displayDetails.observedTo);
          return `${iso(at)} [${level.toUpperCase()}] ${source} (Clipp ${version}) ${event}${displayDetails ? ` ${JSON.stringify(displayDetails)}` : ""}`;
        }),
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
  let scheduled = false;

  function schedule() {
    if (batches.busy() || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (pending.length) void batches.flush();
    });
  }

  async function sendBatch() {
    const batch = pending;
    const losses = dropped;
    if (!batch.length && !losses) return true;
    pending = [];
    dropped = 0;
    await Promise.resolve();
    try {
      if (await send(batch, losses)) return true;
    } catch {
      // Report the lost batch with the next available producer write.
    }
    dropped += losses + batch.length;
    return false;
  }

  const batches = createBatchFlusher(
    () => !!(pending.length || dropped),
    sendBatch,
    (sent) => {
      if (sent && pending.length) schedule();
    }
  );

  return {
    write(event: TroubleshootingEvent) {
      if (pending.length < TROUBLESHOOTING_LOG_BATCH_SIZE) pending.push(event);
      else dropped++;
      schedule();
    },
    flush: () => beforeExportDeadline(batches.flush()),
  };
}
