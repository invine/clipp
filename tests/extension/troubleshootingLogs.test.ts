import { IDBFactory } from "fake-indexeddb";
import { startChromeTroubleshootingLogs } from "../../apps/extension/src/troubleshootingLogs";
import type { TroubleshootingEvent } from "../../packages/core/runtime/troubleshootingLogs";

const extension = "test-extension";
const origin = `chrome-extension://${extension}`;
const optionsUrl = `${origin}/src/options.html`;
const offscreenUrl = `${origin}/offscreen.html`;
const runtime = {
  id: extension,
  getManifest: () => ({ version: "1.2.3" }),
  sendMessage: async () => {
    throw new Error("offscreen_unavailable");
  },
} as unknown as typeof chrome.runtime;
const ui = { id: extension, url: optionsUrl };
const offscreen = { id: extension, url: offscreenUrl };
const content = { id: extension, url: "https://example.invalid" };
const sources = {
  popupUrl: `${origin}/src/popup.html`,
  optionsUrl,
  offscreenUrl,
};
const event = (name: string, details?: TroubleshootingEvent["details"]) => ({
  at: Date.now(),
  level: "info",
  event: name,
  details,
});
const append = (events: unknown[]) => ({
  target: "troubleshooting-logs",
  action: "append",
  events,
});
const exportReport = {
  target: "troubleshooting-logs",
  action: "export",
  producerAvailable: true,
};

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

test("the worker preserves acknowledged producer events across recreation and validates both sender and payload", async () => {
  const first = startChromeTroubleshootingLogs(runtime, sources);
  const sensitive = "synthetic-credential-value";
  await expect(first.handle(exportReport, content)).resolves.toEqual({
    ok: false,
  });
  await expect(first.handle(exportReport, offscreen)).resolves.toEqual({
    ok: false,
  });
  await expect(
    first.handle(append([event("Workspace state unavailable")]), content)
  ).resolves.toEqual({ ok: false });
  await expect(
    first.handle(
      append([
        event("Workspace opened", { token: sensitive }),
        event(sensitive),
      ]),
      ui
    )
  ).resolves.toEqual({ ok: true });
  await expect(
    first.handle(append([event("Offscreen messaging started")]), offscreen)
  ).resolves.toEqual({ ok: true });

  const reopened = startChromeTroubleshootingLogs(runtime, sources);
  const reply = await reopened.handle(exportReport, ui);
  if (!reply?.ok || !("report" in reply)) throw new Error("report_unavailable");
  expect(reply?.report).toMatch(
    /\[INFO\] extension-ui \(Clipp 1\.2\.3\) Workspace opened/
  );
  expect(reply?.report).toMatch(
    /\[INFO\] offscreen \(Clipp 1\.2\.3\) Offscreen messaging started/
  );
  expect(reply?.report).toMatch(/offscreen \(.*; currently unavailable\)/);
  expect(reply?.report).toContain("Dropped events: 1");
  expect(reply?.report).not.toContain("Workspace state unavailable");
  expect(reply?.report).not.toContain(sensitive);

  const stored = await new Promise<unknown>((resolve, reject) => {
    const request = indexedDB.open("clipp-troubleshooting");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const tx = database.transaction("reports");
      const read = tx.objectStore("reports").get("retained");
      tx.oncomplete = () => {
        database.close();
        resolve(read.result);
      };
      tx.onabort = () => {
        database.close();
        reject(tx.error);
      };
    };
  });
  expect(JSON.stringify(stored)).not.toContain(sensitive);
});

test("worker recreation reads the last durable batch while an interrupted write remains unacknowledged", async () => {
  let snapshot: unknown;
  let interruptNextWrite = false;
  let markPending!: () => void;
  const pending = new Promise<void>((resolve) => {
    markPending = resolve;
  });
  const persistence = {
    read: async () => structuredClone(snapshot),
    async write(value: unknown) {
      if (interruptNextWrite) {
        markPending();
        await new Promise<never>(() => {});
      }
      snapshot = structuredClone(value);
    },
  };

  const first = startChromeTroubleshootingLogs(runtime, sources, persistence);
  await expect(
    first.handle(append([event("Workspace opened")]), ui)
  ).resolves.toEqual({ ok: true });
  interruptNextWrite = true;
  let acknowledged = false;
  void first
    .handle(append([event("Workspace state restored")]), ui)
    ?.then(() => {
      acknowledged = true;
    });
  await pending;
  interruptNextWrite = false;

  const reopened = startChromeTroubleshootingLogs(
    runtime,
    sources,
    persistence
  );
  await expect(
    reopened.handle(append([event("Offscreen messaging started")]), offscreen)
  ).resolves.toEqual({ ok: true });
  const reply = await reopened.handle(exportReport, ui);
  if (!reply?.ok || !("report" in reply)) throw new Error("report_unavailable");
  expect(acknowledged).toBe(false);
  expect(reply.report?.match(/Workspace opened/g)).toHaveLength(1);
  expect(reply.report).toContain("Offscreen messaging started");
  expect(reply.report).not.toContain("Workspace state restored");
});
