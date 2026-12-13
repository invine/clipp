import { Capacitor, registerPlugin } from "@capacitor/core";
import {
  composeRelaySignInReport,
  createRelaySignInIncidents,
} from "@core/network/relaySignInIncidents";
import * as log from "@core/logger";
import {
  createTroubleshootingLogForwarder,
  createTroubleshootingLogStore,
  TROUBLESHOOTING_LOG_MAX_BYTES,
  type TroubleshootingExportResult,
  type TroubleshootingReportSource,
} from "@core/runtime/troubleshootingLogs";

import { SERVICE_PEER_LOG_BYTES } from "./servicePeerLogs";

const NATIVE_STORAGE_RESERVE = 256 * 1024;
const MAX_NATIVE_EVENTS = 512;
const BRIDGE_WAIT_MS = 2_000;

type NativeContinuityLog = {
  entries: unknown[];
  agedOut: number;
  rotated: number;
  dropped: number;
};

type AndroidTroubleshootingNative = {
  packageVersion(): Promise<{ version: string }>;
  readWebViewLog(): Promise<{ value: string | null }>;
  writeWebViewLog(options: { value: string }): Promise<void>;
  readContinuityLog(): Promise<NativeContinuityLog>;
  readServicePeerLog?(): Promise<{ value: string | null }>;
  readIncidents?(): Promise<{ value: string | null }>;
  writeIncidents?(options: { value: string }): Promise<void>;
  shareTextReport(options: {
    text: string;
    incidentRelayCount?: number;
  }): Promise<void>;
};

const native = registerPlugin<AndroidTroubleshootingNative>(
  "TroubleshootingLogs"
);

function boundedRead<T>(read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.resolve().then(read),
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("diagnostics_unavailable")),
        BRIDGE_WAIT_MS
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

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

function servicePeerReportSource(
  value: string | null
): TroubleshootingReportSource {
  if (value === null) {
    return {
      source: "service-peer",
      entries: [],
      agedOut: 0,
      rotated: 0,
      dropped: 0,
    };
  }
  const snapshot = JSON.parse(value);
  if (snapshot?.schema !== 1 || !Array.isArray(snapshot.entries))
    throw new Error("diagnostics_unavailable");
  return {
    source: "service-peer",
    entries: snapshot.entries,
    agedOut: snapshot.agedOut,
    rotated: snapshot.budgetRotated,
    dropped: snapshot.dropped,
  };
}

export function createAndroidTroubleshootingLogs(
  bridge: AndroidTroubleshootingNative,
  now = Date.now,
  flushServicePeerLogs?: () => Promise<boolean>
) {
  const incidents =
    bridge.readIncidents && bridge.writeIncidents
      ? createRelaySignInIncidents(
          {
            async read() {
              const { value } = await bridge.readIncidents!();
              return value === null ? null : JSON.parse(value);
            },
            write: (value) =>
              bridge.writeIncidents!({ value: JSON.stringify(value) }),
          },
          now
        )
      : undefined;
  const owner = boundedRead(() => bridge.packageVersion())
    .then(({ version }) => version)
    .catch(() => "unknown")
    .then((version) =>
      createTroubleshootingLogStore({
        runtime: "android",
        version,
        now,
        sources: ["webview", "native", "service-peer"],
        maxOwnedBytes:
          TROUBLESHOOTING_LOG_MAX_BYTES -
          NATIVE_STORAGE_RESERVE -
          SERVICE_PEER_LOG_BYTES,
        persistence: {
          async read() {
            const { value } = await bridge.readWebViewLog();
            return value === null ? null : JSON.parse(value);
          },
          async write(snapshot) {
            await bridge.writeWebViewLog({ value: JSON.stringify(snapshot) });
          },
        },
      })
    );
  const forwarder = createTroubleshootingLogForwarder(
    async (entries, dropped) => {
      const store = await owner;
      store.append("webview", entries, dropped);
      await store.flush();
      return true;
    }
  );

  async function readServicePeerEvidence() {
    const active = flushServicePeerLogs
      ? await boundedRead(flushServicePeerLogs).catch(() => false)
      : false;
    const source = bridge.readServicePeerLog
      ? await boundedRead(() => bridge.readServicePeerLog!())
          .then(({ value }) => servicePeerReportSource(value))
          .catch(() => undefined)
      : undefined;
    return { active, source };
  }

  return {
    write: forwarder.write,
    incidents,
    async exportReport(): Promise<TroubleshootingExportResult> {
      const [store, webviewReady, nativeSource, servicePeer] =
        await Promise.all([
          owner,
          forwarder.flush(),
          boundedRead(() => bridge.readContinuityLog())
            .then(toReportSource)
            .catch(() => undefined),
          readServicePeerEvidence(),
        ]);
      try {
        const report = await store.exportReport(
          [
            ...(webviewReady ? [] : (["webview"] as const)),
            ...(nativeSource ? [] : (["native"] as const)),
            ...(servicePeer.active && servicePeer.source
              ? []
              : (["service-peer"] as const)),
          ],
          [nativeSource, servicePeer.source].filter(
            (source): source is TroubleshootingReportSource =>
              source !== undefined
          )
        );
        await bridge.shareTextReport(
          await composeRelaySignInReport(report, incidents)
        );
        return "shared";
      } catch {
        return "unavailable";
      }
    },
  };
}

export type AndroidTroubleshootingLogs = ReturnType<
  typeof createAndroidTroubleshootingLogs
>;

export function startAndroidTroubleshootingLogs(
  flushServicePeerLogs: () => Promise<boolean>
): AndroidTroubleshootingLogs | undefined {
  if (Capacitor.getPlatform() !== "android") return;
  const collector = createAndroidTroubleshootingLogs(
    native,
    Date.now,
    flushServicePeerLogs
  );
  log.setTroubleshootingLogSink(collector.write);
  return collector;
}
