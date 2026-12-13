import {
  createTroubleshootingLogForwarder,
  createTroubleshootingLogStore,
  TROUBLESHOOTING_LOG_MAX_AGE_MS,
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

it("retains a network summary only while all included observations fall within the age limit", async () => {
  const now = Date.parse("2026-12-03T10:00:00.000Z");
  const cutoff = now - TROUBLESHOOTING_LOG_MAX_AGE_MS;
  const logs = createTroubleshootingLogStore({
    runtime: "electron",
    version: "1.2.3",
    sources: ["main"],
    now: () => now,
    persistence: { read: async () => undefined, write: async () => {} },
  });
  const summary = (from: number, to: number, count: number) => ({
    at: from,
    level: "info",
    event: "Reconnect check",
    details: {
      observedFrom: from,
      observedTo: to,
      networkTrigger: "scheduled",
      networkOutcome: "checked",
      networkCount: count,
    },
  });
  logs.append("main", [
    summary(cutoff, cutoff + 2_000, 7),
    summary(now - 200, now - 100, 2),
  ]);

  const report = await logs.exportReport();
  expect(report).toContain("Expired events: 1");
  expect(report).not.toContain('"networkCount":7');
  expect(report).toContain('"networkCount":2');
  expect(report).toContain(
    "Coverage: 2026-12-03T09:59:59.800Z through 2026-12-03T09:59:59.900Z"
  );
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

function gate() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

it("exports the requested evidence while newer batches keep arriving", async () => {
  const now = Date.parse("2026-12-03T10:00:00.000Z");
  const firstWriteStarted = gate();
  const firstWrite = gate();
  const laterWrite = gate();
  let writes = 0;
  const logs = createTroubleshootingLogStore({
    runtime: "electron",
    version: "1.2.3",
    sources: ["main", "renderer"],
    now: () => now,
    persistence: {
      read: async () => undefined,
      write: async () => {
        switch (++writes) {
          case 1:
            firstWriteStarted.release();
            await firstWrite.pending;
            break;
          case 2:
            logs.append("main", [
              { at: now, level: "info", event: "Local Clip stored" },
            ]);
            break;
          default:
            await laterWrite.pending;
        }
      },
    },
  });

  logs.append("main", [
    { at: now - 1_000, level: "info", event: "Clipboard service started" },
  ]);
  const firstFlush = logs.flush();
  await firstWriteStarted.pending;
  logs.append("renderer", [
    { at: now, level: "info", event: "Workspace opened" },
  ]);
  let report: string | undefined;
  const exported = logs.exportReport().then((value) => {
    report = value;
  });

  try {
    expect(report).toBeUndefined();
    firstWrite.release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(report).toContain("Clipboard service started");
    expect(report).toContain("Workspace opened");
  } finally {
    firstWrite.release();
    laterWrite.release();
    await Promise.all([firstFlush, exported]);
    await logs.flush();
  }
});

it("acknowledges a renderer export barrier without waiting for newer sends", async () => {
  const now = Date.parse("2026-12-03T10:00:00.000Z");
  const firstSendStarted = gate();
  const firstSend = gate();
  const laterSend = gate();
  const forwarded: string[] = [];
  const sender = createTroubleshootingLogForwarder(async (entries) => {
    for (const entry of entries) {
      forwarded.push(entry.event);
      if (entry.event === "Workspace opened") {
        firstSendStarted.release();
        await firstSend.pending;
      }
      if (entry.event === "Workspace state unavailable")
        sender.write({
          at: now,
          level: "info",
          event: "Workspace state restored",
        });
      if (entry.event === "Workspace state restored") await laterSend.pending;
    }
    return true;
  });
  sender.write({ at: now, level: "info", event: "Workspace opened" });
  await firstSendStarted.pending;
  sender.write({
    at: now,
    level: "warn",
    event: "Workspace state unavailable",
  });
  let acknowledged: boolean | undefined;
  const readyToExport = sender.flush().then((result) => {
    acknowledged = result;
  });

  try {
    expect(acknowledged).toBeUndefined();
    firstSend.release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(forwarded).toContain("Workspace state unavailable");
    expect(acknowledged).toBe(true);
  } finally {
    firstSend.release();
    laterSend.release();
    await readyToExport;
    await sender.flush();
  }
});

it("exports retained evidence if storage stalls and keeps one storage writer", async () => {
  jest.useFakeTimers();
  const now = Date.parse("2026-12-03T10:00:00.000Z");
  const blockedWriteStarted = gate();
  const blockedWrite = gate();
  let writes = 0;
  const logs = createTroubleshootingLogStore({
    runtime: "electron",
    version: "1.2.3",
    sources: ["main"],
    now: () => now,
    persistence: {
      read: async () => undefined,
      write: async () => {
        if (++writes === 2) {
          blockedWriteStarted.release();
          await blockedWrite.pending;
        }
      },
    },
  });

  logs.append("main", [
    { at: now, level: "info", event: "Clipboard service started" },
  ]);
  await logs.flush();
  logs.append(
    "main",
    [{ at: now, level: "info", event: "Local Clip stored" }],
    2
  );
  const writing = logs.flush();
  await blockedWriteStarted.pending;
  logs.append("main", [
    { at: now, level: "info", event: "Clipboard History cleared" },
  ]);
  let report: string | undefined;
  const exported = logs.exportReport().then((value) => {
    report = value;
  });

  try {
    await jest.advanceTimersByTimeAsync(10_000);
    expect(report).toContain("Clipboard service started");
    expect(report).toContain("Log storage is currently unavailable");
    expect(report).toContain("Dropped events: 2");
    expect(report).not.toContain("Local Clip stored");
    expect(writes).toBe(2);
  } finally {
    blockedWrite.release();
    await Promise.all([writing, exported]);
    await logs.flush();
    jest.useRealTimers();
  }

  const recovered = await logs.exportReport();
  expect(recovered).toContain("Local Clip stored");
  expect(recovered).toContain("Clipboard History cleared");
  expect(recovered).toContain("Dropped events: 2");
  expect(recovered).not.toContain("Log storage is currently unavailable");
});

it("lets export continue with partial coverage when the renderer send stalls", async () => {
  jest.useFakeTimers();
  const sendStarted = gate();
  const sending = gate();
  const event = {
    at: 1_000,
    level: "info" as const,
    event: "Workspace opened",
  };
  let sends = 0;
  const sender = createTroubleshootingLogForwarder(async () => {
    if (++sends === 1) {
      sendStarted.release();
      await sending.pending;
    }
    return true;
  });
  sender.write(event);
  let available: boolean | undefined;
  const exported = sender.flush().then((value) => {
    available = value;
  });
  await sendStarted.pending;
  sender.write(event);

  try {
    await jest.advanceTimersByTimeAsync(10_000);
    expect(available).toBe(false);
    expect(sends).toBe(1);
  } finally {
    sending.release();
    await exported;
    await sender.flush();
    jest.useRealTimers();
  }
  expect(sends).toBe(2);
});
