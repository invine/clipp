import { build } from "esbuild";
import { chromium } from "@playwright/test";
import { readFile, writeFile, mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
// Controlled native geometry fixture; no operator profile, clipboard or camera access.
const repo = fileURLToPath(new URL("../..", import.meta.url));
const out = process.argv[2]
  ? resolve(process.argv[2])
  : await mkdtemp(join(tmpdir(), "clipp-host-geometry-"));
await mkdir(out, { recursive: true });
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {ClipboardApp} from '${repo}/packages/ui/src/ClipboardApp';import {bindHostGeometry} from '${repo}/packages/ui/src/hostGeometry';import {createPairingScannerOverlay} from '${repo}/apps/android/src/qrCameraScanner';window.fixture={bind(){return bindHostGeometry({getSnapshot:async()=>window.snapshot,addListener:async callback=>{window.geometryChanged=callback;return {remove(){window.geometryChanged=undefined}}}},window,document)},scanner:createPairingScannerOverlay};createRoot(document.getElementById('root')).render(<div className="android-host"><ClipboardApp clips={[]} devices={[]} pending={[]} peers={[]} pinnedIds={[]} identity={{deviceId:'geometry-owned',deviceName:'Geometry'}} onDeleteClip={()=>{}} onUnpair={()=>{}} onAccept={async()=>({status:'accepted'})} onReject={async()=>({status:'rejected'})} onPairText={async()=>({status:'invalid-input'})} onCopyPairingText={async()=>({status:'copied'})} onRequestPairingCode={async()=>({text:'fixture-only',image:'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" />'})} onReuseClip={()=>({status:'complete'})} onShareNow={()=>{}} onSetPinned={()=>{}} onClearAll={()=>{}} onMutateManagedRelay={async()=>({status:'rejected',error:'fixture-only'})}/></div>);`,
    resolveDir: repo,
    loader: "tsx",
  },
  bundle: true,
  loader: { ".png": "dataurl" },
  format: "iife",
  outfile: `${out}/host-geometry-fixture.js`,
  target: ["chrome91"],
});
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const results = [];
await page.route("https://fonts.googleapis.com/**", (route) =>
  route.fulfill({ status: 200, body: "" })
);
try {
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 1200, height: 900 },
    { width: 412, height: 732 },
    { width: 568, height: 320 },
    { width: 340, height: 350 },
    { width: 320, height: 640 },
  ]) {
    await page.setViewportSize(viewport);
    await page.setContent(
      '<html><head></head><body><div id="root"></div></body></html>'
    );
    await page.addStyleTag({
      content: await readFile(`${repo}/packages/ui/src/styles.css`, "utf8"),
    });
    await page.addStyleTag({
      content: await readFile(`${repo}/packages/ui/src/host.css`, "utf8"),
    });
    await page.addStyleTag({
      content: await readFile(
        `${repo}/apps/android/src/android-host.css`,
        "utf8"
      ),
    });
    await page.addScriptTag({ path: `${out}/host-geometry-fixture.js` });
    await page.locator(".app-shell").waitFor();
    if (viewport.width === 1280) {
      assert.equal(
        await page
          .locator(".app-shell")
          .evaluate((e) => e.getBoundingClientRect().height),
        900
      );
      results.push({
        name: "desktop/full-page browser fixture without native geometry retains viewport shell",
        viewport,
        result: "passed",
      });
      continue;
    }
    await page.evaluate(({ width, height }) => {
      window.snapshot = {
        sequence: 1,
        windowPx: { left: 0, top: 0, width: width * 3, height: height * 3 },
        webViewPx: { left: 0, top: 0, width: width * 3, height: height * 3 },
        safeAreaPx: {
          left: 24,
          top: 72,
          width: width === 1200 ? 3180 : width * 3 - 48,
          height: height * 3 - 150,
        },
        systemBarsPx: { left: 0, top: 72, right: 0, bottom: 78 },
        cutoutPx: { left: 24, top: 0, right: 24, bottom: 0 },
        imePx: { left: 0, top: 0, right: 0, bottom: 0 },
        density: 2,
        fontScale: 1,
        imeVisible: false,
      };
      window.disposeGeometry = window.fixture.bind();
    }, viewport);
    await page.waitForFunction(
      () => document.documentElement.dataset.hostGeometry === "android"
    );
    const safe = await page.evaluate(() =>
      Object.fromEntries(
        ["left", "top", "width", "height"].map((key) => [
          key,
          parseFloat(
            document.documentElement.style.getPropertyValue(
              "--clipp-content-" + key
            )
          ),
        ])
      )
    );
    const nav = page.getByRole("navigation", { name: "Clipp destinations" });
    const navBounds = await nav.boundingBox();
    const hostBottom = safe.top + safe.height;
    assert.ok(
      navBounds.x >= safe.left &&
        navBounds.x + navBounds.width <= safe.left + safe.width + 1
    );
    if (viewport.width <= viewport.height) {
      assert.ok(
        Math.abs(navBounds.y + navBounds.height - hostBottom) <= 5,
        "bottom destinations clear native system bars"
      );
    } else {
      const content = await page.locator(".workspace-content").boundingBox();
      assert.ok(
        navBounds.x + navBounds.width <= content.x + 1,
        "landscape destinations occupy the inset sidebar"
      );
    }
    if (viewport.width === 568) {
      assert.ok(
        navBounds.y + navBounds.height <= hostBottom,
        "all four destinations fit the short landscape safe area"
      );
    }
    async function openDestination(name) {
      await nav.getByRole("button", { name, exact: true }).click();
    }
    let imeNav;
    if (viewport.width === 412) {
      const search = page.getByRole("textbox", { name: "Search history" });
      await search.fill("typing with the keyboard");
      await page.evaluate(() => {
        window.geometryChanged({
          ...window.snapshot,
          sequence: 2,
          safeAreaPx: { ...window.snapshot.safeAreaPx, height: 365 * 3 },
          imeVisible: true,
          imePx: { left: 0, top: 0, right: 0, bottom: 1026 },
        });
      });
      await page.waitForFunction(
        () =>
          document.documentElement.style.getPropertyValue(
            "--clipp-content-height"
          ) === "365px"
      );
      imeNav = await nav.boundingBox();
      assert.ok(
        Math.abs(imeNav.y + imeNav.height - (safe.top + 365)) <= 5,
        "portrait navigation stays above the visible IME"
      );
      assert.equal(await search.inputValue(), "typing with the keyboard");
      assert.equal(
        await search.evaluate((element) => element === document.activeElement),
        true
      );
      await page.evaluate(() =>
        window.geometryChanged({ ...window.snapshot, sequence: 3 })
      );
    }
    const relay = page.getByRole("dialog", {
      name: "Add relay",
      exact: true,
    });
    const addRelay = page.getByRole("banner").getByRole("button", {
      name: "Add relay",
      exact: true,
    });
    await openDestination("Relays");
    await addRelay.click();
    await relay.waitFor();
    assert.equal(
      await relay.evaluate(
        (e) =>
          e.clientHeight <=
          parseFloat(
            document.documentElement.style.getPropertyValue(
              "--clipp-content-height"
            )
          )
      ),
      true,
      "task scroller must fit effective content height even when native cutout narrows a wide viewport"
    );
    const relayName = relay.getByRole("textbox", { name: /Name/ });
    await relayName.fill("retained-through-safe-geometry");
    await page.evaluate(() => {
      window.snapshot = {
        ...window.snapshot,
        sequence: 4,
        safeAreaPx: { ...window.snapshot.safeAreaPx, height: 495 },
        imeVisible: true,
        imePx: { left: 0, top: 0, right: 0, bottom: 700 },
      };
      window.geometryChanged(window.snapshot);
    });
    await page.waitForTimeout(60);
    assert.equal(
      await relay.evaluate(
        (e) =>
          e.clientHeight <=
          parseFloat(
            document.documentElement.style.getPropertyValue(
              "--clipp-content-height"
            )
          )
      ),
      true,
      "task scroller remains within the effective IME content height"
    );
    const saveRelay = relay.getByRole("button", { name: "Save", exact: true });
    await saveRelay.scrollIntoViewIfNeeded();
    await page.evaluate(() =>
      window.geometryChanged({ ...window.snapshot, sequence: 5 })
    );
    await page.waitForTimeout(60);
    const action = await saveRelay.boundingBox();
    assert.ok(action.y >= 24 && action.y + action.height <= 189);
    assert.equal(
      await relayName.inputValue(),
      "retained-through-safe-geometry"
    );
    const cancelRelay = relay.getByRole("button", {
      name: "Close relay editor",
    });
    await cancelRelay.click();
    await page.evaluate(() => {
      window.snapshot = {
        ...window.snapshot,
        sequence: 6,
        safeAreaPx: {
          ...window.snapshot.safeAreaPx,
          height: window.snapshot.windowPx.height - 150,
        },
        imeVisible: false,
      };
      window.geometryChanged(window.snapshot);
    });
    await openDestination("Devices");
    const showQr = page.getByRole("button", {
      name: "Show my QR",
      exact: true,
    });
    await showQr.click();
    const qr = page.getByRole("dialog", {
      name: "Your pairing code",
      exact: true,
    });
    await qr.getByRole("img", { name: "Pairing QR", exact: true }).waitFor();
    await qr
      .getByRole("button", { name: "Close QR dialog", exact: true })
      .scrollIntoViewIfNeeded();
    const close = await qr
      .getByRole("button", { name: "Close QR dialog", exact: true })
      .boundingBox();
    assert.ok(
      close.y >= safe.top && close.y + close.height <= safe.top + safe.height
    );
    await qr
      .getByRole("button", { name: "Close QR dialog", exact: true })
      .click();
    assert.equal(
      await showQr.evaluate((element) => element === document.activeElement),
      true
    );
    await openDestination("Relays");
    await addRelay.click();
    await relayName.waitFor();
    await cancelRelay.click();
    await page.evaluate(() => (window.scan = window.fixture.scanner()));
    const scanner = await page
      .locator("#clipp-android-qr-scanner")
      .boundingBox();
    assert.ok(
      Math.abs(scanner.y - safe.top) < 1 &&
        Math.abs(scanner.height - safe.height) < 1
    );
    await page.evaluate(() => window.scan.dispose());
    assert.equal(await page.locator("#clipp-android-qr-scanner").count(), 0);
    await page.evaluate(() => window.disposeGeometry());
    results.push({
      name: "rendered owning shell/relay task/QR/scanner responds to controlled nonzero bars/cutout/IME; draft and final actions reachable",
      viewport,
      result: "passed",
      safe,
      navBounds,
      imeNav,
      action,
      close,
      scanner,
    });
  }
} finally {
  await writeFile(
    `${out}/host-geometry-result.json`,
    JSON.stringify(results, null, 2)
  );
  await browser.close();
}
