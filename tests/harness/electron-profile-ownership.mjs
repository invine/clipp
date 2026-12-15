import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";

// Exercise the built app in owned profiles with inert clipboard and network
// boundaries. A secondary process uses the same final userData through the
// relay acceptance selector, while an independent profile remains live.
const require = createRequire(import.meta.url);
const executablePath = require("electron");
const main = resolve("apps/electron/dist/main.cjs");
const root = await mkdtemp(join(tmpdir(), "clipp-profile-ownership-"));
const profile = join(root, "primary");
const spareDefault = join(root, "spare-default");
const independent = join(root, "independent");
const wrapper = join(root, "main.cjs");
const duplicateWindowMarker = join(root, "duplicate-window");
const children = [];
let duplicate;

function settings(defaultProfile, acceptanceProfile) {
  const env = { ...process.env };
  delete env.CLIPP_DELIVERY_PROBE_PROFILE;
  delete env.CLIPP_DELIVERY_PROBE_TOKEN;
  delete env.CLIPP_RELAY_ACCEPTANCE_PROFILE;
  delete env.CLIPP_RELAY_ACCEPTANCE_TRANSPORT;
  delete env.VITE_DEV_SERVER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CLIPP_TEST_WINDOW_MARKER;
  env.CLIPP_TEST_DEFAULT_PROFILE = defaultProfile;
  if (acceptanceProfile) {
    env.CLIPP_RELAY_ACCEPTANCE_PROFILE = acceptanceProfile;
    env.CLIPP_RELAY_ACCEPTANCE_TRANSPORT = "tcp";
  }
  return env;
}

function observeExit(child) {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

async function within(operation, message) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 5_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function launch(defaultProfile, acceptanceProfile) {
  const instance = await electron.launch({
    executablePath,
    args: [wrapper],
    env: settings(defaultProfile, acceptanceProfile),
    timeout: 15_000,
  });
  const child = instance.process();
  children.push(child);
  child.stdout.resume();
  child.stderr.resume();
  const page = await instance.firstWindow();
  await page.getByRole("navigation", { name: "Clipp destinations" }).waitFor();
  return instance;
}

async function quit(instance) {
  const exited = observeExit(instance.process());
  await instance.evaluate(({ app }) => {
    setTimeout(() => app.quit(), 0);
  });
  assert.deepEqual(await within(exited, "Profile owner did not quit"), {
    code: 0,
    signal: null,
  });
}

try {
  await Promise.all(
    [profile, spareDefault, independent].map((path) => mkdir(path))
  );
  await writeFile(
    wrapper,
    `const { app, clipboard, dialog } = require("electron");
    app.setPath("userData", process.env.CLIPP_TEST_DEFAULT_PROFILE);
    app.on("browser-window-created", () => {
      const marker = process.env.CLIPP_TEST_WINDOW_MARKER;
      if (marker) require("node:fs").writeFileSync(marker, "window");
    });
    const offline = () => { throw new Error("fixture_offline"); };
    require("node:net").Socket.prototype.connect = offline;
    require("node:dgram").createSocket = offline;
    require("node:module").syncBuiltinESMExports();
    clipboard.readText = () => "";
    clipboard.writeText = () => {};
    dialog.showErrorBox = () => app.exit(1);
    require(${JSON.stringify(main)});`
  );

  const primary = await launch(profile);
  const mainWindow = async () =>
    primary.evaluate(({ BrowserWindow }) => ({
      visible: BrowserWindow.getAllWindows()[0]?.isVisible(),
      minimized: BrowserWindow.getAllWindows()[0]?.isMinimized(),
    }));
  async function waitForWindow(predicate, message) {
    const deadline = Date.now() + 5_000;
    do {
      if (predicate(await mainWindow())) return;
      await delay(50);
    } while (Date.now() < deadline);
    assert.fail(message);
  }
  await waitForWindow(
    (state) => state.visible,
    "Primary window did not first become visible"
  );
  await primary.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].minimize()
  );
  await waitForWindow(
    (state) => state.minimized,
    "Primary window did not minimize"
  );

  duplicate = spawn(executablePath, [wrapper], {
    env: {
      ...settings(spareDefault, profile),
      CLIPP_TEST_WINDOW_MARKER: duplicateWindowMarker,
    },
    stdio: "ignore",
  });
  assert.deepEqual(
    await within(
      observeExit(duplicate),
      "A second process remained open for the same profile"
    ),
    { code: 0, signal: null }
  );
  await assert.rejects(access(duplicateWindowMarker), { code: "ENOENT" });

  await waitForWindow(
    ({ visible, minimized }) => visible && !minimized,
    "A duplicate launch did not restore the primary window"
  );

  const other = await launch(profile, independent);
  assert.notEqual(primary.process().pid, other.process().pid);
  await quit(primary);
  const restarted = await launch(profile);
  assert.notEqual(restarted.process().pid, other.process().pid);
  await quit(restarted);
  await quit(other);
  console.log(
    "PASS: one app owns a selected Electron profile, a duplicate restores its window, independent profiles coexist, and Quit permits restart"
  );
} finally {
  if (
    duplicate &&
    duplicate.exitCode === null &&
    duplicate.signalCode === null
  ) {
    const exited = observeExit(duplicate);
    duplicate.kill("SIGKILL");
    await exited;
  }
  for (const child of children.reverse()) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = observeExit(child);
      child.kill("SIGKILL");
      await exited;
    }
  }
  await rm(root, { recursive: true, force: true });
}
