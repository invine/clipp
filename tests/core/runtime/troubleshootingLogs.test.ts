import {
  createTroubleshootingLogStore,
  type TroubleshootingLogPersistence,
} from "../../../packages/core/runtime/troubleshootingLogs";

it("exports validated events from both processes after reopening installation storage", async () => {
  let saved: unknown;
  const persistence: TroubleshootingLogPersistence = {
    read: async () => saved,
    write: async (value) => {
      saved = JSON.parse(JSON.stringify(value));
    },
  };
  const now = () => Date.parse("2026-12-03T10:00:00.000Z");
  const options = {
    runtime: "electron" as const,
    version: "1.2.3",
    sources: ["main", "renderer"] as const,
    persistence,
    now,
  };
  const live = createTroubleshootingLogStore(options);
  live.append("main", [
    {
      at: now() - 1_000,
      level: "info",
      event: "Clipboard service started",
      details: { content: "SECRET_CLIP", peerId: "SECRET_DEVICE" },
    },
  ]);
  live.append("renderer", [
    { at: now(), level: "debug", event: "Workspace opened" },
    {
      at: now(),
      level: "warn",
      event: "Failed at /ip4/192.0.2.1 SECRET_RELAY",
    },
  ]);
  await live.flush();

  const restarted = createTroubleshootingLogStore({
    ...options,
    version: "1.2.4",
  });
  const report = await restarted.exportReport();
  expect(report).toContain("Clipp 1.2.4 · electron");
  expect(report).toContain(
    "2026-12-03T09:59:59.000Z [INFO] main (Clipp 1.2.3) Clipboard service started"
  );
  expect(report).toContain(
    "2026-12-03T10:00:00.000Z [DEBUG] renderer (Clipp 1.2.3) Workspace opened"
  );
  expect(report).toContain("Dropped events: 1");
  expect(JSON.stringify(saved)).not.toContain("SECRET");
  expect(report).not.toContain("SECRET");
});

it("expires records at seven days and applies the 5 MiB cap to recovered history", async () => {
  const now = Date.parse("2026-12-03T10:00:00.000Z");
  const sevenDays = 7 * 24 * 60 * 60_000;
  const first = {
    at: now - sevenDays,
    level: "info",
    event: "Clipboard service started",
    source: "main",
    version: "1.2.3",
  };
  const entries = [
    first,
    ...Array.from({ length: 32_000 }, (_, index) => ({
      ...first,
      at: now - 40_000 + index,
      event: "Rendezvous registration skipped: relay reservation unavailable",
      details: {
        suppresssedCount: "ignored",
        reason: "relay_token_response_too_large",
        direction: "incoming",
        messageType: "response",
        connectionPath: "relayed",
        suppressedCount: index,
      },
    })),
    { ...first, at: now + 100_000, event: "Workspace opened" },
  ];
  let bytesWritten = 0;
  const logs = createTroubleshootingLogStore({
    runtime: "electron",
    version: first.version,
    sources: ["main", "renderer"],
    now: () => now,
    persistence: {
      read: async () => ({ schema: 1, entries }),
      write: async (snapshot) => {
        bytesWritten = Buffer.byteLength(JSON.stringify(snapshot), "utf8");
      },
    },
  });
  const report = await logs.exportReport(["renderer"]);
  expect(bytesWritten).toBeGreaterThan(5 * 1024 * 1024 - 512);
  expect(bytesWritten).toBeLessThanOrEqual(5 * 1024 * 1024);
  expect(report).toContain("Expired events: 1");
  expect(report).toMatch(/Size-rotated events: [1-9]\d*/);
  expect(report).toContain(
    "renderer (no retained events; currently unavailable)"
  );
  expect(report).toContain(
    "2026-12-03T10:00:00.000Z [INFO] main (Clipp 1.2.3) Workspace opened"
  );
  expect(report).not.toContain("ignored");
});

it("bounds producer queues while storage is busy and reports gaps after a failed write", async () => {
  const now = Date.parse("2026-12-03T10:00:00.000Z");
  let unblockWrite!: () => void;
  let enteredWrite!: () => void;
  const writeEntered = new Promise<void>((resolve) => {
    enteredWrite = resolve;
  });
  const finishWrite = new Promise<void>((resolve) => {
    unblockWrite = resolve;
  });
  let firstWrite = true;
  let persisted: unknown;
  const logs = createTroubleshootingLogStore({
    runtime: "electron",
    version: "1.2.3",
    sources: ["main", "renderer"],
    now: () => now,
    persistence: {
      read: async () => persisted,
      write: async (snapshot) => {
        if (firstWrite) {
          firstWrite = false;
          enteredWrite();
          await finishWrite;
          throw new Error("UNKNOWN_STORAGE_PATH_SECRET");
        }
        persisted = snapshot;
      },
    },
  });
  logs.append("main", [
    { at: now, level: "info", event: "Clipboard service started" },
  ]);
  const interruptedReport = logs.exportReport();
  await writeEntered;
  logs.append(
    "renderer",
    Array.from({ length: 140 }, () => ({
      at: now,
      level: "info",
      event: "Workspace opened",
    }))
  );
  unblockWrite();

  const partial = await interruptedReport;
  expect(partial).toContain("Log storage is currently unavailable");
  expect(partial).not.toContain("UNKNOWN_STORAGE_PATH_SECRET");
  const recovered = await logs.exportReport();
  expect(recovered).toContain("Dropped events: 13");
  expect(recovered.match(/Workspace opened/g)).toHaveLength(128);
  expect(recovered).not.toContain("Log storage is currently unavailable");
  expect(JSON.stringify(persisted)).not.toContain(
    "UNKNOWN_STORAGE_PATH_SECRET"
  );
});

it("keeps an unavailable store distinguishable from an empty one", async () => {
  const options = {
    runtime: "electron" as const,
    version: "1.2.3",
    sources: ["main", "renderer"] as const,
  };
  const corrupt = createTroubleshootingLogStore({
    ...options,
    persistence: {
      read: async () => "LEGACY_OR_CORRUPTED_SNAPSHOT",
      write: async () => undefined,
    },
  });
  const empty = createTroubleshootingLogStore({
    ...options,
    persistence: {
      read: async () => undefined,
      write: async () => undefined,
    },
  });
  await expect(corrupt.exportReport()).resolves.toContain(
    "Log storage is currently unavailable"
  );
  await expect(empty.exportReport()).resolves.not.toContain(
    "Log storage is currently unavailable"
  );
});
