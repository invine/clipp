import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";

// Real production main, preload and renderer with isolated clipboard/profile
// and a controlled save-dialog boundary. No saved relay or account is used.
const require = createRequire(import.meta.url);
const main = resolve("apps/electron/dist/main.cjs");
const version = require("../../apps/electron/package.json").version;
const profile = await mkdtemp(join(tmpdir(), "clipp-troubleshooting-"));
const output = join(profile, "clipp-troubleshooting.txt");
const secret = "synthetic-clipboard-content-DO-NOT-EXPORT";
await writeFile(
  join(profile, "package.json"),
  JSON.stringify({ name: "clipp-export-fixture", version, main: "main.cjs" })
);
await writeFile(
  join(profile, "main.cjs"),
  `const { app, clipboard, dialog } = require("electron");
if (!process.env.CLIPP_RELAY_ACCEPTANCE_PROFILE) app.setPath("userData", ${JSON.stringify(profile)});
const offline = () => { throw new Error("fixture_offline"); };
require("node:net").Socket.prototype.connect = offline;
require("node:dgram").createSocket = offline;
require("node:module").syncBuiltinESMExports();
clipboard.readText = () => globalThis.fixtureClipboard ?? "";
clipboard.writeText = value => { globalThis.fixtureClipboard = value; };
dialog.showErrorBox = () => app.exit(1);
dialog.showSaveDialog = async () => {
  if (globalThis.fixtureDialog === "cancelled") return { canceled: true };
  if (globalThis.fixtureDialog === "unavailable")
    return { canceled: false, filePath: ${JSON.stringify(profile)} };
  return { canceled: false, filePath: ${JSON.stringify(output)} };
};
require(${JSON.stringify(main)});
`
);

async function launch(relayOnly = false) {
  const app = await electron.launch({
    executablePath: require("electron"),
    args: [profile],
    env: {
      ...process.env,
      ...(relayOnly
        ? {
            CLIPP_RELAY_ACCEPTANCE_PROFILE: profile,
            CLIPP_RELAY_ACCEPTANCE_TRANSPORT: "tcp",
          }
        : {}),
    },
    timeout: 15_000,
  });
  app.process().stdout.resume();
  app.process().stderr.resume();
  return app;
}

async function quit(instance) {
  const child = instance.process();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    await instance.evaluate(({ app }) => setTimeout(() => app.quit(), 0));
    const deadline = setTimeout(() => child.kill("SIGKILL"), 5_000);
    try {
      assert.equal(await exited, 0, "Electron quits normally");
    } finally {
      clearTimeout(deadline);
    }
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await exited;
    throw error;
  }
}

async function openDiagnostics(instance, expectEmpty = true) {
  const page = await instance.firstWindow();
  page.setDefaultTimeout(8_000);
  const navigation = page.getByRole("button", { name: "Open navigation" });
  await navigation.click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const diagnostics = page.getByRole("region", { name: "Diagnostics" });
  const button = diagnostics.getByRole("button", {
    name: "Export troubleshooting logs",
  });
  await button.waitFor();
  if (expectEmpty)
    assert.deepEqual(
      await page.evaluate(
        async () => (await window.clipp.getState()).managedRelayConfigurations
      ),
      []
    );
  return { page, diagnostics, button };
}

async function waitForClip(page, expected) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (
      await page.evaluate(
        async (value) =>
          (await window.clipp.getState()).clips.some(
            (clip) => clip.content === value
          ),
        expected
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Synthetic clipboard change did not reach Clipboard History");
}

let instance;
try {
  instance = await launch();
  const first = await openDiagnostics(instance);
  await instance.evaluate((_, value) => {
    globalThis.fixtureClipboard = value;
  }, secret);
  await waitForClip(first.page, secret);
  await first.diagnostics
    .getByRole("combobox", { name: "Log level" })
    .selectOption("debug");
  await first.diagnostics.getByText("Log level saved.").waitFor();
  await instance.evaluate((_, value) => {
    globalThis.fixtureClipboard = value;
  }, secret + "-debug");
  await waitForClip(first.page, secret + "-debug");
  await first.diagnostics
    .getByRole("combobox", { name: "Log level" })
    .selectOption("info");
  await first.diagnostics.getByText("Log level saved.").waitFor();
  await quit(instance);

  instance = await launch();
  const second = await openDiagnostics(instance);
  await second.diagnostics
    .getByRole("combobox", { name: "Log level" })
    .waitFor();
  await instance.evaluate(() => {
    globalThis.fixtureDialog = "cancelled";
  });
  await second.button.click();
  await second.diagnostics
    .getByText("Troubleshooting log export cancelled.")
    .waitFor();
  await instance.evaluate(() => {
    globalThis.fixtureDialog = "unavailable";
  });
  await second.button.click();
  await second.diagnostics
    .getByRole("alert")
    .filter({ hasText: "Could not export troubleshooting logs." })
    .waitFor();
  await instance.evaluate(() => {
    globalThis.fixtureDialog = "saved";
  });
  await second.button.click();
  await second.diagnostics.getByText("Troubleshooting logs saved.").waitFor();

  const report = await readFile(output, "utf8");
  assert.match(report, /Clipp \d+\.\d+\.\d+ · electron/);
  assert.match(report, /\[INFO\] main .* Local Clip stored/);
  assert.match(report, /\[DEBUG\] main .* Clipboard History capture attempted/);
  assert.match(report, /\[INFO\] renderer .* Workspace opened/);
  assert.match(report, /Source coverage: main \(.*renderer \(/);
  assert.match(report, /\[INFO\] main .* Troubleshooting export cancelled/);
  assert.match(report, /\[WARN\] main .* Troubleshooting export failed/);
  assert.equal(report.includes(secret), false);
  assert.equal(
    (await readFile(join(profile, "troubleshooting-v1.json"), "utf8")).includes(
      secret
    ),
    false
  );
  const relayName = "synthetic-private-electron-relay";
  const added = await second.page.evaluate(
    (name) =>
      window.clipp.mutateManagedRelay({
        type: "add",
        configuration: {
          kind: "managed",
          key: name,
          name,
          discoveryUrl: "https://" + name + ".invalid/v1/relay",
        },
      }),
    relayName
  );
  assert.equal(added.status, "applied");
  await quit(instance);
  instance = await launch(true);
  const third = await openDiagnostics(instance, false);
  const navigation = third.page.getByRole("button", {
    name: "Open navigation",
  });
  await navigation.click();
  await third.page.getByRole("button", { name: "Relays", exact: true }).click();
  await third.page
    .getByRole("button", { name: "Log in", exact: true })
    .waitFor({ state: "visible" });
  await navigation.click();
  await third.page
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  await third.button.click();
  await third.diagnostics.getByText("Troubleshooting logs saved.").waitFor();
  const incident = await readFile(output, "utf8");
  assert.match(
    incident,
    /Relay sign-in incidents[\s\S]+Trigger: connect[\s\S]+Credential read: missing[\s\S]+Sign-in required: No local credential[\s\S]+Sign-in action rendered/
  );
  assert.equal(incident.includes(relayName), false);

  console.log(
    "PASS: Electron Settings saves retained main and renderer evidence after restart, including redacted Clipboard History activity, verbosity, cancellation and retry."
  );
} finally {
  try {
    if (instance) await quit(instance);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
