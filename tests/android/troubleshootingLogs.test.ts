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
      ],
      agedOut: 1,
      rotated: 2,
      dropped: 0,
    }),
    shareTextReport: async ({ text }: { text: string }) => {
      report = text;
    },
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
  expect(await reopened.exportReport()).toBe("shared");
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
  expect(app.report()).toContain("Clipboard History capture attempted");
  expect(app.report()).not.toContain(synthetic);
});

test("reports an unavailable share without preventing a subsequent attempt", async () => {
  const app = fixture();
  const share = app.ports.shareTextReport;
  app.ports.shareTextReport = async () => {
    throw new Error(synthetic);
  };
  const logs = app.recreate();

  expect(await logs.exportReport()).toBe("unavailable");
  app.ports.shareTextReport = share;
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
