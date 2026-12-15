import { openSettingsSection } from "../../../tests/harness/settingsSections.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const extensionPath = fileURLToPath(new URL("../dist", import.meta.url));
const { version } = JSON.parse(
  await readFile(join(extensionPath, "manifest.json"), "utf8")
);
const profile = await mkdtemp(join(tmpdir(), "clipp-diagnostics-"));

async function launch() {
  return chromium.launchPersistentContext(profile, {
    headless: false,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
  });
}

async function diagnostics(context) {
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 15_000 }));
  const id = await worker.evaluate(() => chrome.runtime.id);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.goto(`chrome-extension://${id}/src/options.html`);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await openSettingsSection(page, "General");
  const panel = page.getByRole("region", { name: "General", exact: true });
  const button = panel.getByRole("button", {
    name: "Export troubleshooting logs",
  });
  await button.waitFor();
  return { page, panel, button, worker };
}

async function exportReport({ page, panel, button }) {
  const downloaded = page.waitForEvent("download", { timeout: 10_000 });
  await button.click();
  const file = await downloaded;
  assert.equal(file.suggestedFilename(), "clipp-troubleshooting.txt");
  assert.equal(await file.failure(), null);
  await panel.getByText("Troubleshooting log download started.").waitFor();
  return readFile(await file.path(), "utf8");
}

async function capture(page, content) {
  const reply = await page.evaluate(
    (text) =>
      chrome.runtime.sendMessage({
        type: "shareClip",
        clip: { content: text },
      }),
    content
  );
  assert.equal(reply.ok, true);
}

async function holdOneWorkerWrite({ page, worker }) {
  const event = "Clipboard History cleared";
  await worker.evaluate((heldEvent) => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (
        this.transaction.db.name === "clipp-troubleshooting" &&
        value?.entries?.some((entry) => entry.event === heldEvent)
      ) {
        globalThis.fixtureDiagnosticsWritePending = true;
        this.transaction.addEventListener(
          "complete",
          (completed) => completed.stopImmediatePropagation(),
          { once: true }
        );
        return {};
      }
      return put.call(this, value, key);
    };
  }, event);
  await page.evaluate((eventName) => {
    void chrome.runtime
      .sendMessage({
        target: "troubleshooting-logs",
        action: "append",
        events: [{ at: Date.now(), level: "info", event: eventName }],
      })
      .then(
        () => {
          globalThis.fixtureDiagnosticsWriteAcknowledged = true;
        },
        () => {}
      );
  }, event);

  const deadline = Date.now() + 5_000;
  while (
    !(await worker.evaluate(
      () => globalThis.fixtureDiagnosticsWritePending === true
    ))
  ) {
    assert.ok(Date.now() < deadline, "wait for the worker's uncommitted write");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(
    await page.evaluate(
      () => globalThis.fixtureDiagnosticsWriteAcknowledged === true
    ),
    false
  );
}

function count(report, event) {
  return report.split("\n").filter((line) => line.endsWith(event)).length;
}

const canary = "synthetic-sensitive-diagnostics-clip";
let context;
try {
  context = await launch();
  const first = await diagnostics(context);
  await context.setOffline(true);
  assert.equal(await first.page.evaluate(() => navigator.onLine), false);
  const relay = await first.page.evaluate(() =>
    chrome.runtime.sendMessage({ type: "managedRelayGet" })
  );
  assert.deepEqual(relay.configurations, []);

  await capture(first.page, canary + "-info");
  const ordinary = await exportReport(first);
  assert.ok(ordinary.includes(`Clipp ${version} · chrome`));
  assert.match(ordinary, /\[INFO\] worker .* Background script initialized/);
  assert.match(ordinary, /\[INFO\] offscreen .* Offscreen messaging started/);
  assert.match(ordinary, /\[INFO\] extension-ui .* Workspace opened/);
  assert.match(ordinary, /\[INFO\] worker .* Local Clip stored/);
  assert.doesNotMatch(
    ordinary,
    /\[DEBUG\] worker .* Clipboard History capture attempted/
  );

  await first.panel
    .getByRole("combobox", { name: "Log level" })
    .selectOption("debug");
  await first.panel.getByText("Log level saved.").waitFor();
  await first.worker.evaluate(() => chrome.offscreen.closeDocument());
  const debugNetwork = await first.page.evaluate(() =>
    chrome.runtime.sendMessage({ type: "getStatus" })
  );
  assert.equal(debugNetwork.started, true);
  await capture(first.page, canary + "-debug");
  const verbose = await exportReport(first);
  assert.match(
    verbose,
    /\[DEBUG\] worker .* Clipboard History capture attempted/
  );
  assert.doesNotMatch(ordinary, /\[DEBUG\] offscreen .* Registered protocol/);
  assert.match(verbose, /\[DEBUG\] offscreen .* Registered protocol/);
  assert.equal(count(verbose, "Local Clip stored"), 2);
  await first.panel
    .getByRole("combobox", { name: "Log level" })
    .selectOption("info");
  await first.panel.getByText("Log level saved.").waitFor();

  await holdOneWorkerWrite(first);

  // A new browser process opens the same profile, ensuring the worker, UI and
  // offscreen contexts are all new without interacting with their DevTools.
  await context.close();
  context = await launch();
  const second = await diagnostics(context);
  await context.setOffline(true);
  assert.equal(await second.page.evaluate(() => navigator.onLine), false);
  const reopened = await exportReport(second);
  assert.equal(count(reopened, "Local Clip stored"), 2);
  assert.equal(count(reopened, "Clipboard History cleared"), 0);
  assert.equal(count(reopened, "Workspace opened"), 2);
  assert.equal(count(reopened, "Background script initialized"), 2);
  assert.equal(count(reopened, "Offscreen messaging started"), 3);
  assert.match(
    reopened,
    /\[DEBUG\] worker .* Clipboard History capture attempted/
  );

  // Export reads the retained offscreen history without rebuilding its network.
  await second.worker.evaluate(() => chrome.offscreen.closeDocument());
  const partial = await exportReport(second);
  assert.match(partial, /offscreen \(.*; currently unavailable\)/);
  assert.equal(count(partial, "Offscreen messaging started"), 3);
  await second.panel
    .getByRole("combobox", { name: "Log level" })
    .selectOption("warn");
  await second.panel.getByText("Log level saved.").waitFor();
  await context.close();
  context = await launch();
  const third = await diagnostics(context);
  const quiet = await exportReport(third);
  assert.equal(count(quiet, "Workspace opened"), 2);
  assert.equal(count(quiet, "Background script initialized"), 2);
  assert.equal(count(quiet, "Offscreen messaging started"), 3);
  assert.match(quiet, /\[DEBUG\] offscreen .* Registered protocol/);
  for (const report of [ordinary, verbose, reopened, partial, quiet])
    assert.equal(report.includes(canary), false);

  const relayName = "synthetic-private-chrome-relay";
  const configured = await third.page.evaluate(
    (name) =>
      chrome.runtime.sendMessage({
        type: "managedRelayMutate",
        mutation: {
          type: "add",
          configuration: {
            kind: "managed",
            key: name,
            name,
            discoveryUrl: "https://" + name + ".invalid/v1/relay",
          },
        },
      }),
    relayName
  );
  assert.equal(configured.result.status, "applied");
  await third.page.getByRole("button", { name: "Relays", exact: true }).click();
  await third.page
    .getByRole("button", { name: "Log in", exact: true })
    .waitFor({ state: "visible" });
  await third.page
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  await openSettingsSection(third.page, "General");
  const incident = await exportReport(third);
  assert.match(
    incident,
    /Relay sign-in incidents[\s\S]+Trigger: connect[\s\S]+Credential read: missing[\s\S]+Sign-in required: No local credential[\s\S]+Sign-in action rendered/
  );
  assert.equal(incident.includes(relayName), false);

  console.log(
    "Chrome Settings downloaded durable worker, offscreen and UI evidence, with verbosity, redaction and partial coverage verified after restarting during an unacknowledged write."
  );
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
