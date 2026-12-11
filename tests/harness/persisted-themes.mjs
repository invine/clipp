import { openSettingsSection, themeChoice } from "./settingsSections.mjs";
import { build } from "esbuild";
import { chromium } from "@playwright/test";
import {
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import {
  selectCampaign,
  navigateDestination,
  collectHistoryRecovery,
  validateRecoveryPalette,
  allowFixtureDocument,
} from "./persistedThemeRecovery.mjs";

import { createControlledElectronStartupBridge } from "./persistedThemeElectronBridge.mjs";

// Isolated browser acceptance through production Electron/Chrome entries and
// the shared Android-facing consumer. OS/native appearance is not qualified.
const repo = fileURLToPath(new URL("../..", import.meta.url));
const campaign = selectCampaign(process.argv.slice(3));
assert.ok(process.argv[2], "fresh owned output directory is required");
const out = resolve(process.argv[2]);
const buildArtifacts = ["authority.mjs"];
await mkdir(out, { recursive: true });
const fixtureDocument = join(out, "fixture.html");
const fixtureDocumentUrl = pathToFileURL(fixtureDocument).href;
await writeFile(
  fixtureDocument,
  '<!doctype html><html><head><meta name="color-scheme" content="light dark"></head><body><div id="root"></div></body></html>',
  { flag: "wx" }
);
buildArtifacts.push("fixture.html");
await build({
  entryPoints: [join(repo, "packages/core/runtime/settingsAuthority.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: join(out, "authority.mjs"),
});
const { createSettingsHandler } = await import(join(out, "authority.mjs"));
const values = new Map();
const pages = new Set();
const writes = [];
let failWrite = false,
  loseReply = false;
const owner = createSettingsHandler({
  sessionId: "theme-fixture",
  storage: {
    get: async (key) => values.get(key),
    set: async (key, value) => {
      if (failWrite) throw new Error("fixture_storage_denied");
      values.set(key, value);
      writes.push({ key, value });
    },
  },
  applyAutoSync: () => {},
  applyLogLevel: () => {},
  publish: async (snapshot) => {
    await Promise.all(
      [...pages].map((page) =>
        page.evaluate(
          (snapshot) =>
            window.fixtureNotify?.({ type: "settingsState", snapshot }),
          snapshot
        )
      )
    );
  },
});
const runtime = {
  clips: [],
  devices: [],
  pending: [],
  waiting: [],
  pairingErrors: [],
  peers: [],
  identity: { deviceId: "fixture-device", deviceName: "Fixture installation" },
  pinnedIds: [],
  relayAddresses: [],
  managedRelayConfigurations: [],
  managedRelayStates: [],
  pairingState: {
    sessionId: "runtime-fixture",
    revision: 1,
    waiting: [],
    errors: [],
    outcomes: [],
  },
};
const request = async (message) => {
  if (message.type === "getSettings")
    return { ok: true, snapshot: await owner.read() };
  if (message.type === "setSettings") {
    const result = await owner.write(message.settings);
    if (loseReply) throw new Error("fixture_reply_lost");
    return result;
  }
  if (message.type === "getRuntimeState") return { state: runtime };
  if (message.type === "getRuntimeAuthority")
    return { sessionId: "runtime-fixture" };
  if (message.type === "getInitializationError") return { error: null };
  if (message.type === "getClipHistory")
    return {
      ok: true,
      snapshot: {
        sessionId: "history-fixture",
        revision: 1,
        clips: [],
        pinnedIds: [],
      },
    };
  if (message.type === "getTrustedDevices") return { devices: [] };
  if (message.type === "getPendingRequests") return { pending: [] };
  if (message.type === "getConnectedPeers")
    return { peers: [], peerConnections: [] };
  if (message.type === "getIdentity") return { identity: runtime.identity };
  return { ok: true };
};
const shim = `
window.fixtureMessages=[];window.fixtureClipboard=[];window.fixtureListeners=new Set();
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:async()=>{window.fixtureClipboard.push('memory-read');return '';},writeText:async value=>{window.fixtureClipboard.push({memoryWrite:value});}}});
window.fixtureNotify=message=>{for(const listener of window.fixtureListeners)listener(message);};
window.chrome={runtime:{id:'fixture',getURL:value=>'chrome-extension://fixture/'+value,onMessage:{addListener:listener=>window.fixtureListeners.add(listener),removeListener:listener=>window.fixtureListeners.delete(listener)},sendMessage:(message,callback)=>{window.fixtureMessages.push(message);const result=window.fixtureRequest(message);if(callback)result.then(callback,()=>callback(undefined));return result;}},tabs:{create:()=>{}}};
window.fixturePort={send:message=>window.fixtureRequest(message),subscribe:listener=>{window.fixtureListeners.add(listener);return()=>window.fixtureListeners.delete(listener);}};
window.clipp={getSettings:()=>window.fixtureRequest({type:'getSettings'}),setTheme:theme=>window.fixtureRequest({type:'setSettings',settings:{theme}}),onSettingsUpdate:listener=>{const wrapped=message=>{if(message.type==='settingsState')listener(message.snapshot);};window.fixtureListeners.add(wrapped);return()=>window.fixtureListeners.delete(wrapped);},getState:async()=>({...${JSON.stringify(runtime)},...(window.fixtureHistoryUnavailable?{historyUnavailable:true}:{})}),getRuntimeAuthority:async()=>'runtime-fixture',getInitializationError:async()=>null,onUpdate:()=>()=>{},onLog:()=>()=>{},refreshManagedRelays:async()=>[],setAutoSync:async()=>({status:'applied'}),refreshAutoSync:async()=>true};
Object.assign(window.clipp,(${createControlledElectronStartupBridge.toString()})({request:message=>window.fixtureRequest(message),subscribe:window.fixturePort.subscribe}));
`;
const entries = {
  electron: "apps/electron/src/renderer.tsx",
  popup: "apps/extension/src/popup.tsx",
  options: "apps/extension/src/options.tsx",
};
for (const [name, entry] of Object.entries(entries)) {
  if (campaign === "history-retry" && name !== "electron") continue;
  await build({
    entryPoints: [join(repo, entry)],
    bundle: true,
    platform: "browser",
    format: "iife",
    loader: { ".png": "dataurl" },
    outfile: join(out, name + ".js"),
  });
  buildArtifacts.push(name + ".js", name + ".css");
}
if (campaign === "full") {
  await build({
    stdin: {
      contents: `import React from 'react';import{createRoot}from'react-dom/client';import{ClipboardApp}from'${repo}/packages/ui/src/ClipboardApp';import{createUiSession}from'${repo}/packages/ui/src/uiSession';import{useRuntimeSettings}from'${repo}/packages/ui/src/useRuntimeSettings';import'${repo}/packages/ui/src/styles.css';import'${repo}/packages/ui/src/host.css';import'${repo}/apps/android/src/android-host.css';window.fixtureSession=createUiSession();function App(){const appearanceSettings=useRuntimeSettings(window.fixturePort);return <div className="android-host"><ClipboardApp session={window.fixtureSession} appearanceSettings={appearanceSettings} onSaveAppearanceSettings={appearanceSettings.save} onRefreshAppearanceSettings={appearanceSettings.refresh} {...${JSON.stringify(runtime)}} onDeleteClip={()=>{}} onUnpair={()=>{}} onAccept={async()=>({status:'accepted'})} onReject={async()=>({status:'rejected'})} onPairText={async()=>({status:'invalid-input'})} onRequestPairingCode={async()=>({text:'fixture'})} onCopyPairingText={async()=>({status:'copied'})} onReuseClip={async()=> 'complete'} onShareNow={()=>{}} onSetPinned={()=>{}} onClearAll={()=>{}} onMutateManagedRelay={async()=>({status:'rejected',error:'fixture-only'})}/></div>}createRoot(document.getElementById('root')).render(<App/>);`,
      loader: "tsx",
      resolveDir: repo,
    },
    bundle: true,
    format: "iife",
    loader: { ".png": "dataurl" },
    outfile: join(out, "android-shared.js"),
  });
  buildArtifacts.push("android-shared.js", "android-shared.css");
}
const report = {
  campaign,
  documentPrerequisites: [],
  actualNativeHost: false,
  appearance: "Playwright emulated color scheme",
  clipboard: "memory API installed before entry",
  ports: [],
  cases: [],
  errors: [],
  closed: false,
};
const profile = await mkdtemp(join(tmpdir(), "clipp-theme-fixture-"));
report.profile = profile;
const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  viewport: { width: 1280, height: 800 },
  colorScheme: "light",
});
await context.route("**/*", (route) =>
  allowFixtureDocument(
    route.request().url(),
    route.request().isNavigationRequest(),
    fixtureDocumentUrl
  )
    ? route.continue()
    : route.abort()
);
async function open(name, historyUnavailable = false, bridgeFault) {
  const page = await context.newPage();
  if (bridgeFault === "missing") page.setDefaultTimeout(5000);
  pages.add(page);
  await page.exposeBinding("fixtureRequest", (_, message) => request(message));
  page.on("pageerror", (error) =>
    report.errors.push({
      name: bridgeFault ? `${name}-${bridgeFault}` : name,
      error: error.message,
    })
  );
  await page.goto(fixtureDocumentUrl);
  const documentPrerequisite = await page.evaluate(() => ({
    url: location.href,
    isSecureContext,
    randomUUIDType: typeof crypto.randomUUID,
  }));
  report.documentPrerequisites.push({ name, ...documentPrerequisite });
  assert.equal(
    documentPrerequisite.url,
    fixtureDocumentUrl,
    "exact owned file document URL"
  );
  assert.equal(
    documentPrerequisite.isSecureContext,
    true,
    "actual secure document context"
  );
  assert.equal(
    documentPrerequisite.randomUUIDType,
    "function",
    "standard crypto.randomUUID availability"
  );
  await page.addScriptTag({ content: shim });
  await page.evaluate((value) => {
    window.fixtureHistoryUnavailable = value;
  }, historyUnavailable);
  await page.addStyleTag({ path: join(out, name + ".css") });
  if (bridgeFault)
    await page.evaluate((fault) => {
      if (fault === "missing") {
        window.fixtureSavedBridge = window.clipp;
        delete window.clipp;
      } else {
        window.fixtureRestoreReads = {
          getSettings: window.clipp.getSettings,
          getState: window.clipp.getState,
        };
        const unavailable = async () => {
          throw new Error("bridge_unavailable");
        };
        Object.assign(window.clipp, {
          getSettings: unavailable,
          getState: unavailable,
        });
      }
    }, bridgeFault);
  await page.addScriptTag({ path: join(out, name + ".js") });
  await navigateDestination(page, "Settings");
  await openSettingsSection(page, "Appearance");
  if (!bridgeFault)
    await page.waitForFunction(
      () => !document.querySelector(".theme-choice").disabled
    );
  return page;
}
const luminance = (rgb) => {
  const channels = rgb
    .match(/[\d.]+/g)
    .slice(0, 3)
    .map(Number)
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
};
const ratio = (a, b) => {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
async function inspect(page, name, mode) {
  const field = page.locator('.theme-choice[aria-pressed="true"]');
  await field.focus();
  await field.press("Shift+Tab");
  await page.keyboard.press("Tab");
  assert.equal(
    await field.evaluate(
      (el) => el === document.activeElement && el.matches(":focus-visible")
    ),
    true,
    `${name} ${mode} keyboard focus`
  );
  const colors = await field.evaluate((el) => {
    const s = getComputedStyle(el),
      body = getComputedStyle(document.body);
    return {
      text: s.color,
      field: s.backgroundColor,
      border: s.borderColor,
      focus: s.outlineColor,
      outline: s.outlineWidth,
      body: body.backgroundColor,
      bodyText: body.color,
      scheme: getComputedStyle(document.documentElement).colorScheme,
    };
  });
  assert.ok(
    ratio(colors.text, colors.field) >= 4.5,
    `${name} ${mode} field contrast`
  );
  assert.ok(
    ratio(colors.bodyText, colors.body) >= 4.5,
    `${name} ${mode} text contrast`
  );
  assert.ok(
    ratio(colors.border, colors.field) >= 3,
    `${name} ${mode} border contrast`
  );
  assert.ok(
    ratio(colors.focus, colors.body) >= 3,
    `${name} ${mode} focus contrast`
  );
  assert.equal(colors.outline, "3px");
  report.cases.push({
    name,
    mode,
    colors,
    textContrast: ratio(colors.text, colors.field),
    focusContrast: ratio(colors.focus, colors.body),
  });
  await page.screenshot({
    path: join(out, `${name}-${mode}.png`),
    fullPage: true,
  });
  return colors;
}
async function inspectPairingPortal(page, mode) {
  const portal = page.getByRole("dialog", {
    name: "Your pairing code",
    exact: true,
  });
  await portal.waitFor();
  const palette = await portal.evaluate((el) => {
    const surface = getComputedStyle(el);
    const button = getComputedStyle(el.querySelector(".pairing-code-copy"));
    const hint = getComputedStyle(el.querySelector(".pairing-task-lead"));
    return {
      text: surface.color,
      background: surface.backgroundColor,
      actionText: button.color,
      action: button.backgroundColor,
      hint: hint.color,
    };
  });
  assert.ok(
    ratio(palette.text, palette.background) >= 4.5,
    "portal text contrast"
  );
  assert.ok(
    ratio(palette.hint, palette.background) >= 4.5,
    "portal hint contrast"
  );
  assert.ok(
    ratio(palette.actionText, palette.action) >= 4.5,
    "portal action contrast"
  );
  report.cases.push({ name: "android-shared", mode, portal: palette });
}

try {
  if (campaign === "history-retry") {
    const recoveryPage = await open("electron", true);
    for (const mode of ["light", "dark"]) {
      const sample = await collectHistoryRecovery(
        recoveryPage,
        mode,
        join(out, `electron-${mode}-history-recovery.png`)
      );
      report.cases.push({
        name: "electron-history-retry",
        ...sample,
        controlledHistoryUnavailable: true,
        actualNativeHost: false,
      });
      await writeFile(
        join(out, `electron-${mode}-history-recovery.json`),
        JSON.stringify(sample, null, 2)
      );
      const contrasts = validateRecoveryPalette(sample.colors, mode);
      report.cases.at(-1).contrasts = contrasts;
    }
    assert.equal(report.errors.length, 0, JSON.stringify(report.errors));
    report.retryPalettesQualified = true;
    report.clipboard = await recoveryPage.evaluate(
      () => window.fixtureClipboard
    );
    assert.deepEqual(
      report.clipboard,
      [],
      "Retry color sampling does not use clipboard"
    );
    pages.delete(recoveryPage);
    await recoveryPage.close();
  } else {
    const opened = {};
    for (const name of ["electron", "popup", "options", "android-shared"])
      opened[name] = await open(name);
    for (const [name, page] of Object.entries(opened))
      await inspect(page, name, "system-light");
    const recoveryPage = await open("electron", true);
    for (const mode of ["light", "dark"]) {
      const sample = await collectHistoryRecovery(
        recoveryPage,
        mode,
        join(out, `electron-${mode}-history-recovery.png`)
      );
      report.cases.push({
        name: "electron-history-retry",
        ...sample,
        controlledHistoryUnavailable: true,
        actualNativeHost: false,
      });
      await writeFile(
        join(out, `electron-${mode}-history-recovery.json`),
        JSON.stringify(sample, null, 2)
      );
      report.cases.at(-1).contrasts = validateRecoveryPalette(
        sample.colors,
        mode
      );
      if (mode === "light") report.historyRecoveryPalette = sample.colors;
    }
    await owner.write({ theme: "system" });
    pages.delete(recoveryPage);
    await recoveryPage.close();
    // Run both contracts independently so one startup failure leaves the other journeys observable.
    for (const bridgeFault of ["missing", "unavailable-reads"]) {
      try {
        const unavailableBridge = await open("electron", false, bridgeFault);
        await unavailableBridge
          .getByRole("alert")
          .filter({
            hasText: "Appearance could not be refreshed: bridge_unavailable",
          })
          .waitFor();
        assert.equal(
          await unavailableBridge
            .getByText("Loading appearance…", { exact: true })
            .count(),
          0,
          "unavailable settings read must end pending load"
        );
        assert.equal(
          await themeChoice(unavailableBridge, "system").isDisabled(),
          true
        );
        await unavailableBridge.screenshot({
          path: join(out, `electron-${bridgeFault}.png`),
          fullPage: true,
        });
        await unavailableBridge.evaluate((fault) => {
          if (fault === "missing") window.clipp = window.fixtureSavedBridge;
          else Object.assign(window.clipp, window.fixtureRestoreReads);
        }, bridgeFault);
        await unavailableBridge
          .getByRole("button", { name: "Retry appearance", exact: true })
          .click();
        await unavailableBridge.waitForFunction(
          () => !document.querySelector(".theme-choice").disabled
        );
        await openSettingsSection(unavailableBridge, "Advanced");
        await unavailableBridge
          .getByRole("button", { name: "Review issues", exact: true })
          .click();
        const recoveryDialog = unavailableBridge.getByRole("dialog", {
          name: "Issues and recovery",
        });
        const runtimeIssue = recoveryDialog.locator(
          '[data-issue-id="runtime:host:unavailable"]'
        );
        await runtimeIssue
          .getByRole("button", { name: "Retry", exact: true })
          .click();
        await runtimeIssue.waitFor({ state: "detached" });
        await recoveryDialog
          .getByRole("button", { name: "Close", exact: true })
          .first()
          .click();
        await openSettingsSection(unavailableBridge, "Appearance");
        await owner.write({ theme: "dark" });
        await unavailableBridge.waitForFunction(
          () =>
            document.querySelector('.theme-choice[aria-pressed="true"]')
              ?.value === "dark"
        );
        await inspect(
          unavailableBridge,
          "electron",
          "recovered-bridge-live-dark"
        );
        if (bridgeFault === "missing")
          report.missingBridgeRecoveredWithLiveSubscription = true;
        else report.runtimeReadsRecoveredWithLiveSubscription = true;
        report.runtimeRecoveryStillReachable = true;
        pages.delete(unavailableBridge);
        await unavailableBridge.close();
      } catch (error) {
        report.errors.push({
          name: `electron-${bridgeFault}`,
          error: error.message,
        });
      }
    }
    await owner.write({ theme: "system" });
    for (const page of Object.values(opened))
      await page.waitForFunction(
        () =>
          document.querySelector('.theme-choice[aria-pressed="true"]')
            ?.value === "system"
      );

    const before = writes.length;
    await Promise.all(
      Object.values(opened).map((page) =>
        page.emulateMedia({ colorScheme: "dark" })
      )
    );
    for (const [name, page] of Object.entries(opened)) {
      await inspect(page, name, "system-dark");
      assert.equal(
        await page
          .locator('.theme-choice[aria-pressed="true"]')
          .getAttribute("value"),
        "system"
      );
    }
    assert.equal(
      writes.length,
      before,
      "System appearance changes must never persist a preference"
    );
    await themeChoice(opened.popup, "light").click();
    for (const [name, page] of Object.entries(opened)) {
      await page.waitForFunction(
        () =>
          document.querySelector('.theme-choice[aria-pressed="true"]')
            ?.value === "light"
      );
      const light = await inspect(page, name, "explicit-light");
      assert.equal(light.scheme, "light");
    }
    // Sample explicit palettes on the active Appearance controls before opening tasks.
    await themeChoice(opened.popup, "dark").click();
    for (const [name, page] of Object.entries(opened)) {
      await page.waitForFunction(
        () => document.documentElement.dataset.clippTheme === "dark"
      );
      assert.equal((await inspect(page, name, "explicit-dark")).scheme, "dark");
      await page.emulateMedia({ colorScheme: "light" });
      assert.equal(
        (await inspect(page, name, "dark-host-light")).scheme,
        "dark"
      );
    }
    await themeChoice(opened.popup, "light").click();
    await openSettingsSection(opened.options, "General");
    await opened.options
      .getByRole("switch", { name: "Auto Sync", exact: true })
      .click();
    await opened.options.waitForFunction(
      () =>
        document.querySelector("#auto-sync")?.getAttribute("aria-checked") ===
        "false"
    );
    assert.equal((await owner.read()).state.theme, "light");
    assert.equal((await owner.read()).state.autoSync, false);
    assert.equal(
      await opened.options
        .locator(".appearance-settings")
        .getByText("Appearance saved.")
        .count(),
      0,
      "unrelated save cannot claim Appearance saved"
    );
    const destination = (page, name) =>
      page
        .getByRole("navigation", { name: "Clipp destinations", exact: true })
        .getByRole("button", { name, exact: true })
        .click();
    await destination(opened.options, "Relays");
    await opened.options
      .getByRole("button", { name: "Add relay", exact: true })
      .click();
    const relayName = opened.options.getByRole("textbox", {
      name: "Name (optional)",
      exact: true,
    });
    await relayName.fill("Preserved relay draft");
    for (const [page, query] of [
      [opened.popup, "Retained query"],
      [opened.electron, "Desktop query"],
    ]) {
      await destination(page, "History");
      await page.getByLabel("Search history", { exact: true }).fill(query);
    }
    await destination(opened.popup, "Settings");
    await openSettingsSection(opened.popup, "Appearance");
    const android = opened["android-shared"];
    await destination(android, "Devices");
    await android
      .getByRole("button", { name: "Pair this device", exact: true })
      .click();
    await android
      .getByRole("textbox", { name: "Pairing text", exact: true })
      .fill("Retained pairing draft");
    await android
      .getByRole("button", { name: "Close Pairing", exact: true })
      .click();
    await android
      .getByRole("button", { name: "Show my QR", exact: true })
      .click();
    await inspectPairingPortal(android, "light-portal");
    await themeChoice(opened.popup, "dark").click();
    for (const page of Object.values(opened)) {
      await page.waitForFunction(
        () =>
          document.documentElement.dataset.clippTheme === "dark" &&
          getComputedStyle(document.documentElement).colorScheme === "dark"
      );
    }
    await inspectPairingPortal(android, "dark-portal");
    assert.equal(await relayName.inputValue(), "Preserved relay draft");
    await destination(opened.popup, "History");
    for (const [page, expected] of [
      [opened.popup, "Retained query"],
      [opened.electron, "Desktop query"],
    ])
      assert.equal(
        await page.getByLabel("Search history", { exact: true }).inputValue(),
        expected
      );
    await destination(opened.popup, "Settings");
    await openSettingsSection(opened.popup, "Appearance");
    const draftColors = await relayName.evaluate((el) => {
      const s = getComputedStyle(el);
      return { text: s.color, bg: s.backgroundColor };
    });
    assert.ok(ratio(draftColors.text, draftColors.bg) >= 4.5);
    assert.equal(
      await opened["android-shared"].evaluate(
        () => window.fixtureSession.pairing.getSnapshot().raw
      ),
      "Retained pairing draft"
    );
    await opened["android-shared"]
      .getByRole("button", { name: "Close QR dialog", exact: true })
      .click();
    failWrite = true;
    await themeChoice(opened.popup, "light").click();
    await opened.popup
      .getByRole("alert")
      .filter({ hasText: "Appearance was not saved" })
      .waitFor();
    assert.equal(
      await opened.popup
        .locator('.theme-choice[aria-pressed="true"]')
        .getAttribute("value"),
      "dark"
    );
    const rejectedPalette = await opened.popup
      .getByRole("alert")
      .filter({ hasText: "Appearance was not saved" })
      .evaluate((el) => ({
        text: getComputedStyle(el).color,
        background: getComputedStyle(document.body).backgroundColor,
      }));
    assert.ok(
      ratio(rejectedPalette.text, rejectedPalette.background) >= 4.5,
      "visible rejection contrast"
    );
    await opened.popup.screenshot({
      path: join(out, "popup-rejected.png"),
      fullPage: true,
    });
    report.rejectedPalette = rejectedPalette;
    failWrite = false;
    loseReply = true;
    await themeChoice(opened.popup, "light").click();
    await opened.popup
      .getByRole("alert")
      .filter({ hasText: "Appearance save could not be confirmed" })
      .waitFor();
    assert.equal(
      await opened.popup
        .locator('.theme-choice[aria-pressed="true"]')
        .getAttribute("value"),
      "light"
    );
    loseReply = false;
    pages.delete(opened.popup);
    await opened.popup.close();
    const reopened = await open("popup");
    assert.equal(
      await reopened
        .locator('.theme-choice[aria-pressed="true"]')
        .getAttribute("value"),
      "light"
    );
    await inspect(reopened, "popup", "reopened-light");
    await themeChoice(reopened, "system").click();
    await reopened.waitForFunction(
      () =>
        document.querySelector('.theme-choice[aria-pressed="true"]')?.value ===
        "system"
    );
    await reopened.emulateMedia({ colorScheme: "dark" });
    assert.equal(
      (await inspect(reopened, "popup", "system-restored-dark")).scheme,
      "dark"
    );
    report.writes = writes;
    report.sharedDraftAndSearchPreserved = true;
    report.failedAndUnconfirmedVisible = true;
    report.reopenedApplied = true;
    report.clipboard = await reopened.evaluate(() => window.fixtureClipboard);
    assert.equal(report.errors.length, 0, JSON.stringify(report.errors));
  }
} catch (error) {
  report.failure = { name: error.name, message: error.message };
  throw error;
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
  report.profileRemoved = await stat(profile).then(
    () => false,
    () => true
  );
  report.buildHashes = {};
  for (const name of buildArtifacts)
    report.buildHashes[name] = createHash("sha256")
      .update(await readFile(join(out, name)))
      .digest("hex");
  report.closed = true;
  report.profiles =
    "Owned fixture profile removed after context/browser closure; no user profile, font, OS appearance or clipboard touched";
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
}
console.log(
  JSON.stringify({
    cases: report.cases.length,
    closed: report.closed,
    errors: report.errors.length,
  })
);
