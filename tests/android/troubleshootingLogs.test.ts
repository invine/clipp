import { createAndroidTroubleshootingLogs } from "../../apps/android/src/troubleshootingLogs";
import type { TroubleshootingEvent } from "../../packages/core/runtime/troubleshootingLogs";

const now = Date.UTC(2026, 11, 3, 21, 0);
const synthetic = "DO-NOT-EXPORT-ANDROID-CLIPBOARD";
const occurred = (
  event: string,
  level: TroubleshootingEvent["level"] = "info"
) => ({
  event,
  at: now - 1_000,
  level,
  details: { content: synthetic },
});

function fixture() {
  let stored: string | null = null;
  let report = "";
  const ports = {
    packageVersion: async () => ({ version: "1.0.6" }),
    readWebViewLog: async () => ({ value: stored }),
    writeWebViewLog: async ({ value }: { value: string }) => {
      stored = value;
    },
    readContinuityLog: async () => ({
      entries: [
        {
          timestamp: now - 2_000,
          event: "service_transition",
          value: "running",
          version: "1.0.5",
          content: synthetic,
        },
        {
          timestamp: now - 2_000,
          event: "environment_snapshot",
          androidApiLevel: 36,
          powerSaveMode: false,
          ignoringBatteryOptimizations: true,
          backgroundRestricted: false,
          version: "1.0.5",
        },
      ],
      exportedAt: now,
      environment: {
        androidApiLevel: 36,
        androidRelease: "16",
        manufacturer: "Example Manufacturer",
        model: "Example Model",
        powerSaveMode: true,
        ignoringBatteryOptimizations: false,
        backgroundRestricted: true,
        deviceName: synthetic,
      },
      observedBackgroundFailureCount: 3,
      supportState: "limited",
      agedOut: 1,
      rotated: 2,
      dropped: 0,
    }),
    shareTextReport: jest.fn(async ({ text }: { text: string }) => {
      report = text;
    }),
  };
  return {
    ports,
    report: () => report,
    stored: () => stored,
    recreate: () => createAndroidTroubleshootingLogs(ports, () => now),
  };
}

test("shares a readable offline report with retained WebView and native events after recreation", async () => {
  const app = fixture();
  const previous = app.recreate();
  previous.write(occurred("Clipboard History capture attempted"));
  expect(await previous.exportReport()).toBe("shared");

  const reopened = app.recreate();
  app.ports.shareTextReport.mockClear();
  expect(await reopened.exportReport()).toBe("shared");
  expect(app.ports.shareTextReport).toHaveBeenCalledTimes(1);
  expect(app.report()).toContain("Clipp 1.0.6 · android");
  expect(app.report()).toMatch(
    /2026-12-03T20:59:59\.000Z \[INFO\] webview .*Clipboard History capture attempted/
  );
  expect(app.report()).toMatch(
    /2026-12-03T20:59:58\.000Z \[INFO\] native \(Clipp 1.0.5\) Android background service transition.*running/
  );
  expect(
    app.report().match(/Android background service transition/g)
  ).toHaveLength(1);
  expect(app.report()).toContain(
    "Android Background Continuity settings sampled at export: 2026-12-03T21:00:00.000Z"
  );
  expect(app.report()).toContain("Android version: 16 (API 36)");
  expect(app.report()).toContain("Manufacturer: Example Manufacturer");
  expect(app.report()).toContain("Model: Example Model");
  expect(app.report()).toContain("Power saver: yes");
  expect(app.report()).toContain("Exempt from battery optimization: no");
  expect(app.report()).toContain("Background restricted: yes");
  expect(app.report()).toContain("Observed background failures: 3");
  expect(app.report()).toContain("Background Continuity support: limited");
  expect(app.report()).not.toContain("Heartbeat trace");
  expect(app.report()).toMatch(
    /20:59:58\.000Z \[DEBUG\] native .*Android background environment .*"androidPowerSaveMode":"no"/
  );
  expect(app.report()).toContain('"androidBatteryOptimizationExempt":"yes"');
  expect(app.report()).toContain('"androidBackgroundRestricted":"no"');
  expect(app.report()).toContain("Expired events: 1");
  expect(app.report()).toContain("Source-buffer-rotated events: 2");
  expect(app.report()).not.toContain(synthetic);
  expect(app.stored()).not.toContain(synthetic);
  expect(app.stored()).not.toContain("service_transition");
});

test("shares surviving native evidence when WebView storage is unavailable", async () => {
  const app = fixture();
  app.ports.writeWebViewLog = async () => {
    throw new Error(synthetic);
  };
  const logs = app.recreate();
  logs.write(occurred("Clipboard History capture attempted"));

  expect(await logs.exportReport()).toBe("shared");
  expect(app.report()).toContain("Log storage is currently unavailable");
  expect(app.report()).toContain("Android background service transition");
  expect(app.report()).not.toContain(synthetic);
});

test("shares WebView evidence and identifies native coverage loss", async () => {
  const app = fixture();
  app.ports.readContinuityLog = async () => {
    throw new Error(synthetic);
  };
  const logs = app.recreate();
  logs.write(occurred("Clipboard History capture attempted"));

  expect(await logs.exportReport()).toBe("shared");
  expect(app.report()).toContain(
    "native (no retained events; currently unavailable)"
  );
  expect(app.report()).toContain(
    "Android Background Continuity settings sampled at export: unavailable"
  );
  expect(app.report()).toContain("Clipboard History capture attempted");
  expect(app.report()).not.toContain(synthetic);
});

test("reports an unavailable share without preventing a subsequent attempt", async () => {
  const app = fixture();
  app.ports.shareTextReport.mockRejectedValueOnce(new Error(synthetic));
  const logs = app.recreate();

  expect(await logs.exportReport()).toBe("unavailable");
  expect(await logs.exportReport()).toBe("shared");
});

test("shares incident evidence in the same Settings report after process recreation", async () => {
  const app = fixture();
  let incidentSnapshot: string | null = null;
  const ports = {
    ...app.ports,
    readIncidents: async () => ({ value: incidentSnapshot }),
    writeIncidents: async ({ value }: { value: string }) => {
      incidentSnapshot = value;
    },
  };
  const relay = {
    kind: "managed" as const,
    key: "private-config",
    name: "Private relay",
    discoveryUrl: "https://private-relay.example/v1/relay",
  };
  const before = createAndroidTroubleshootingLogs(ports, () => now);
  before.incidents?.setConfigurations([relay]);
  before.incidents?.record(relay.discoveryUrl, undefined, {
    phase: "sign_in_required",
    reason: "refresh_outcome_unknown",
  });
  await before.incidents?.flush();

  const after = createAndroidTroubleshootingLogs(ports, () => now + 1000);
  after.incidents?.setConfigurations([relay]);
  after.incidents?.record(relay.discoveryUrl, undefined, {
    phase: "authenticated",
  });

  expect(await after.exportReport()).toBe("shared");
  expect(app.report()).toContain("Android background service transition");
  expect(app.report()).toContain(
    "Sign-in required: Legacy refresh outcome unknown"
  );
  expect(app.report()).toContain("Authenticated relay session");
  expect(app.report()).not.toMatch(
    /private-config|private-relay|Private relay/
  );
  expect(incidentSnapshot).not.toMatch(
    /private-config|private-relay|Private relay/
  );
});

test("allows extra native report capacity only for relay scopes rendered in the incident section", async () => {
  const shared = jest.fn(
    async (_value: { text: string; incidentRelayCount?: number }) => undefined
  );
  const app = fixture();
  const logs = createAndroidTroubleshootingLogs(
    {
      ...app.ports,
      readIncidents: async () => ({ value: null }),
      writeIncidents: async () => undefined,
      shareTextReport: shared,
    },
    () => now
  );
  const relays = Array.from({ length: 150 }, (_, index) => ({
    key: String(index),
    kind: "managed" as const,
    discoveryUrl: `https://synthetic-${index}.invalid/v1/relay`,
    name: "Synthetic",
  }));
  logs.incidents?.setConfigurations(relays);
  await logs.incidents?.flush();
  for (const { discoveryUrl } of relays.slice(0, 100)) {
    logs.incidents?.record(discoveryUrl, undefined, {
      phase: "sign_in_required",
      reason: "relay_refused_refresh",
    });
  }
  expect(await logs.exportReport()).toBe("shared");
  expect(shared).toHaveBeenCalledWith({
    text: expect.stringContaining("Sign-in required: Relay refused refresh"),
    incidentRelayCount: 100,
  });
});

test("exports retained service-owned Clip delivery through Settings after the service exits", async () => {
  const app = fixture();
  const logs = createAndroidTroubleshootingLogs(
    {
      ...app.ports,
      readServicePeerLog: async () => ({
        value: JSON.stringify({
          schema: 1,
          entries: [
            {
              ...occurred("Live Clip received"),
              source: "service-peer",
              version: "1.0.4",
            },
          ],
          agedOut: 0,
          budgetRotated: 1,
          dropped: 0,
        }),
      }),
    },
    () => now,
    async () => false
  );

  expect(await logs.exportReport()).toBe("shared");
  expect(app.report()).toMatch(/service-peer \([^\n]+currently unavailable\)/);
  expect(app.report()).toContain(
    "service-peer (Clipp 1.0.4) Live Clip received"
  );
  expect(app.report()).not.toContain(synthetic);
});

test("the consolidated share marks incomplete native history and keeps available evidence", async () => {
  const app = fixture();
  const base = await app.ports.readContinuityLog();
  const logs = createAndroidTroubleshootingLogs(
    {
      ...app.ports,
      readContinuityLog: async () => ({ ...base, historyIncomplete: true }),
    },
    () => now
  );
  expect(await logs.exportReport()).toBe("shared");
  expect(app.report()).toContain(
    "Native Background Continuity event history may be incomplete."
  );
  expect(app.report()).toContain(
    "Android Background Continuity settings sampled at export"
  );
  expect(app.report()).toContain("Android background service transition");
});

test("reads Android exit reasons only at export, independently of the continuity log", async () => {
  const app = fixture();
  const exit = {
    timestamp: now - 5000,
    process: "main",
    reason: 3,
    importance: 125,
    pssKb: 12345,
    rssKb: 23456,
    description: synthetic,
    trace: synthetic,
    processName: synthetic,
  };
  const readProcessExitHistory = jest.fn(async () => ({
    supported: true,
    lowMemoryKillReportSupported: false,
    entries: [
      {
        ...exit,
        process: "service-peer",
        reason: 2,
        status: 9,
        timestamp: now - 4000,
      },
      exit,
      { ...exit, reason: 99, importance: synthetic, rssKb: -1 },
      { ...exit, reason: 6, timestamp: now + 1 },
      { ...exit, reason: 4, timestamp: now - 7 * 86400000 },
      { ...exit, reason: 5, process: synthetic },
      null,
    ],
  }));
  const logs = createAndroidTroubleshootingLogs(
    {
      ...app.ports,
      readContinuityLog: async () => {
        throw new Error(synthetic);
      },
      readProcessExitHistory,
    },
    () => now
  );
  logs.write(occurred("Clipboard History capture attempted"));
  expect(readProcessExitHistory).not.toHaveBeenCalled();
  expect(await logs.exportReport()).toBe("shared");
  expect(app.report()).toContain("Low-memory kill reporting supported: no");
  expect(app.report()).toContain(
    "2026-12-03T20:59:56.000Z service-peer reason=SIGNALED (2) signal=9"
  );
  expect(app.report()).toContain(
    "2026-12-03T20:59:55.000Z main reason=LOW_MEMORY (3) importance=125 pssKb=12345 rssKb=23456"
  );
  expect(app.report()).toContain("main reason=UNKNOWN (99)");
  expect(app.report()).not.toMatch(/reason=(ANR|CRASH)|rssKb=-1/);
  expect(app.report()).not.toContain(synthetic);
  expect(app.stored()).not.toContain("LOW_MEMORY");
});

test("limits Android process exit history and refreshes it for each share", async () => {
  const app = fixture();
  const readProcessExitHistory = jest
    .fn()
    .mockResolvedValueOnce({
      supported: true,
      entries: Array.from({ length: 40 }, (_, i) => ({
        timestamp: now - i,
        process: "main",
        reason: 1,
        status: i,
      })),
    })
    .mockResolvedValueOnce({ supported: true, entries: [] })
    .mockResolvedValueOnce({ supported: false })
    .mockRejectedValueOnce(new Error(synthetic));
  const logs = createAndroidTroubleshootingLogs(
    { ...app.ports, readProcessExitHistory },
    () => now
  );
  expect(await logs.exportReport()).toBe("shared");
  expect(app.report().match(/reason=EXIT_SELF/g)).toHaveLength(32);
  expect(app.report()).toContain("exitCode=0");
  expect(app.report()).not.toContain("exitCode=32");
  for (const message of [
    "No retained exits",
    "requires Android 11",
    "unavailable",
  ]) {
    expect(await logs.exportReport()).toBe("shared");
    expect(app.report()).toContain("Android process exit history: " + message);
    expect(app.report()).toContain("Android background service transition");
    expect(app.report()).not.toContain("EXIT_SELF");
    expect(app.report()).not.toContain(synthetic);
  }
});

test("a stalled Android exit query cannot block the other diagnostics", async () => {
  jest.useFakeTimers();
  try {
    const app = fixture();
    const logs = createAndroidTroubleshootingLogs(
      { ...app.ports, readProcessExitHistory: () => new Promise(() => {}) },
      () => now
    );
    const result = logs.exportReport();
    await jest.advanceTimersByTimeAsync(2000);
    expect(await result).toBe("shared");
    expect(app.report()).toContain("Android process exit history: unavailable");
    expect(app.report()).toContain("Android background service transition");
  } finally {
    jest.useRealTimers();
  }
});

test("the consolidated share includes the bounded trace from a trace-enabled build", async () => {
  const app = fixture();
  const base = await app.ports.readContinuityLog();
  const logs = createAndroidTroubleshootingLogs(
    {
      ...app.ports,
      packageVersion: async () => ({
        version: "1.0.6",
        continuityTraceEnabled: true,
      }),
      readContinuityLog: async () => ({
        ...base,
        heartbeatTrace: {
          native: [
            {
              stage: "ACTIVITY_STOPPED",
              timestamp: now - 200,
              interactive: false,
              error: synthetic,
            },
            { stage: synthetic, timestamp: now - 100 },
          ],
          webView: [
            {
              stage: "bridge_send",
              timestamp: now - 10,
              tickAtMs: now - 10,
              visible: true,
              content: synthetic,
            },
            {
              stage: "bridge_rejected",
              timestamp: now - 8 * 24 * 60 * 60_000,
              tickAtMs: now - 20,
            },
          ],
        },
      }),
    },
    () => now
  );

  expect(await logs.exportReport()).toBe("shared");
  expect(app.report()).toContain("Heartbeat trace (trace-enabled build)");
  expect(app.report()).toContain(
    'native ACTIVITY_STOPPED {"interactive":false}'
  );
  expect(app.report()).toMatch(/webview bridge_send .*"visible":true/);
  expect(app.report()).not.toContain("bridge_rejected");
  expect(app.report()).not.toContain(synthetic);
});
