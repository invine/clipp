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

import {
  continuityWebViewTrace,
  prepareContinuityReport,
  processExitSection,
  type NativeContinuityLog,
} from "./continuityTroubleshootingReport";
import { SERVICE_PEER_LOG_BYTES } from "./servicePeerLogs";

const TRACE_STORAGE_RESERVE = 64 * 1024;
const NATIVE_STORAGE_RESERVE = 256 * 1024;
const BRIDGE_WAIT_MS = 2_000;

type AndroidTroubleshootingNative = {
  packageVersion(): Promise<{
    version: string;
    continuityTraceEnabled?: boolean;
  }>;
  readWebViewLog(): Promise<{ value: string | null }>;
  writeWebViewLog(options: { value: string }): Promise<void>;
  readContinuityLog(options?: {
    webViewTrace: readonly unknown[];
  }): Promise<NativeContinuityLog>;
  readServicePeerLog?(): Promise<{ value: string | null }>;
  readProcessExitHistory?(): Promise<unknown>;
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
  const packageInfo = boundedRead(() => bridge.packageVersion()).catch(() => ({
    version: "unknown",
    continuityTraceEnabled: false,
  }));
  const owner = packageInfo.then(({ version, continuityTraceEnabled }) =>
    createTroubleshootingLogStore({
      runtime: "android",
      version,
      now,
      sources: ["webview", "native", "service-peer"],
      maxOwnedBytes:
        TROUBLESHOOTING_LOG_MAX_BYTES -
        NATIVE_STORAGE_RESERVE -
        SERVICE_PEER_LOG_BYTES -
        (continuityTraceEnabled ? TRACE_STORAGE_RESERVE : 0),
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
      log.flushTroubleshootingNetworkObservations();
      const [store, webviewReady, continuity, servicePeer, exits] =
        await Promise.all([
          owner,
          forwarder.flush(),
          packageInfo
            .then(({ continuityTraceEnabled }) =>
              boundedRead(() =>
                bridge.readContinuityLog(
                  continuityTraceEnabled
                    ? { webViewTrace: continuityWebViewTrace(now()) }
                    : undefined
                )
              )
            )
            .then((snapshot) => prepareContinuityReport(snapshot, now()))
            .catch(() => undefined),
          readServicePeerEvidence(),
          boundedRead(async () => bridge.readProcessExitHistory?.()).catch(
            () => undefined
          ),
        ]);
      try {
        const report = await store.exportReport(
          [
            ...(webviewReady ? [] : (["webview"] as const)),
            ...(continuity ? [] : (["native"] as const)),
            ...(servicePeer.active && servicePeer.source
              ? []
              : (["service-peer"] as const)),
          ],
          [continuity?.source, servicePeer.source].filter(
            (source): source is TroubleshootingReportSource =>
              source !== undefined
          )
        );
        await bridge.shareTextReport(
          await composeRelaySignInReport(
            report +
              (continuity?.text ??
                "\nAndroid Background Continuity settings sampled at export: unavailable\n") +
              processExitSection(exits, now()) +
              (servicePeer.active || servicePeer.source?.entries.length
                ? "\nRelay sign-in incidents from the Android service peer are unavailable.\n"
                : ""),
            incidents
          )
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
