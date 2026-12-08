import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { decodePairingTarget } from "../../packages/core/pairing/v2";
const signedTarget: { targetPeerId: string; signedPeerRecord: string } =
  JSON.parse(
    readFileSync(
      new URL(
        "../core/pairing/fixtures/signed-qr-target.json",
        import.meta.url
      ),
      "utf8"
    )
  );

test("Pairing code generation and copy keep pending, retry, and uncertainty visible", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Show my QR" }).click();
  const dialog = page.getByRole("dialog", { name: "Your pairing code" });
  await expect(dialog).toBeVisible();
  const controls = dialog.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();

  await expect(page.getByText("Creating QR code...")).toBeVisible();
  await controls.getByRole("button", { name: "Resolve code: failure" }).click();
  await expect(
    page.getByRole("alert").filter({
      hasText: "Unable to create a pairing QR code",
    })
  ).toBeVisible();

  await page.getByRole("button", { name: "Retry QR generation" }).click();
  await controls.getByRole("button", { name: "Resolve code: success" }).click();
  await expect(page.getByRole("img", { name: "Pairing QR" })).toBeVisible();

  await page.getByRole("button", { name: "Copy pairing text" }).click();
  await expect(page.getByRole("button", { name: "Copying..." })).toBeDisabled();
  await controls
    .getByRole("button", { name: "Resolve copy: rejected" })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Could not copy pairing text"
  );
  const fallback = dialog.getByRole("textbox", { name: "Pairing text" });
  await fallback.focus();
  const selected = await fallback.evaluate((element: HTMLTextAreaElement) =>
    element.value.slice(element.selectionStart, element.selectionEnd)
  );
  expect(decodePairingTarget(selected)?.targetPeerId).toBe(
    signedTarget.targetPeerId
  );
  await page.getByRole("button", { name: "Retry Copy" }).click();
  await controls
    .getByRole("button", { name: "Resolve copy: unconfirmed" })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Check your clipboard before choosing Copy again"
  );
  await expect(page.getByRole("button", { name: "Copy again" })).toBeVisible();
  await page.getByRole("button", { name: "Copy again" }).click();
  await controls
    .getByRole("button", { name: "Resolve copy: confirmed" })
    .click();
  await expect(
    dialog.getByRole("status").filter({ hasText: "Pairing text copied" })
  ).toBeVisible();
});

test("the direct code task reflows, decodes, and stays open when a Trust Request arrives", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/pairing-code.html");
  const opener = page.getByRole("button", { name: "Show my QR" });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Your pairing code" });
  const controls = dialog.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await controls.getByRole("button", { name: "Resolve code: success" }).click();
  const code = dialog.getByRole("img", { name: "Pairing QR" });
  const peerId = dialog.getByText(/^Peer ID · /);
  await expect(dialog.getByText("MacBook Air", { exact: true })).toBeVisible();
  await expect(peerId).toHaveText("Peer ID · 12D3KooW…XZLyQS");
  await expect(
    dialog.getByText(signedTarget.targetPeerId, { exact: true })
  ).toBeHidden();
  await controls.locator("summary").click();
  const screenshotStyle =
    '.ui-scenario-controls, [data-testid="pairing-code-controls"] { display: none !important; }';
  await expect(dialog).toHaveCSS("width", "478px");
  await expect(code).toHaveCSS("width", "248px");
  const pixels = PNG.sync.read(
    await code.screenshot({
      path: testInfo.outputPath("qr-pixels.png"),
    })
  );
  const decoded = jsQR(
    new Uint8ClampedArray(pixels.data),
    pixels.width,
    pixels.height,
    { inversionAttempts: "dontInvert" }
  );
  expect(decoded).not.toBeNull();
  const target = decodePairingTarget(decoded?.data ?? "");
  expect(target?.targetPeerId).toBe(signedTarget.targetPeerId);
  expect(Buffer.from(target?.signedPeerRecord ?? []).toString("base64")).toBe(
    signedTarget.signedPeerRecord
  );
  await page.screenshot({
    path: testInfo.outputPath("wide-qr.png"),
    style: screenshotStyle,
  });

  await peerId.focus();
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(dialog).toHaveCSS("width", "1100px");
  await expect(peerId).toBeFocused();
  await page.setViewportSize({ width: 1101, height: 800 });
  await expect(dialog).toHaveCSS("width", "478px");
  await expect(peerId).toBeFocused();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(dialog).toHaveCSS("width", "390px");
  await expect(dialog).toHaveCSS("height", "800px");
  await page.screenshot({
    path: testInfo.outputPath("compact-qr.png"),
    style: screenshotStyle,
  });
  await peerId.press("Enter");
  await expect(
    dialog.getByText(signedTarget.targetPeerId, { exact: true })
  ).toBeVisible();

  await page.emulateMedia({ colorScheme: "dark" });
  await page.addStyleTag({
    content:
      "html { font-size: 200%; } .ui-scenario-controls { display: none; }",
  });
  await page.setViewportSize({ width: 320, height: 360 });
  await expect(code).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(dialog).not.toHaveCSS("background-color", "rgb(255, 255, 255)");
  const close = dialog.getByRole("button", { name: "Close QR dialog" });
  await dialog
    .getByRole("button", { name: "Copy pairing text" })
    .scrollIntoViewIfNeeded();
  await expect(close).toBeInViewport();
  await page.screenshot({
    path: testInfo.outputPath("short-dark-qr.png"),
    style: screenshotStyle,
  });

  await controls.locator("summary").click();
  await controls.getByRole("button", { name: "Receive Trust Request" }).click();
  await expect(dialog).toBeVisible();
  await expect(code).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Trust requests" })
  ).toBeVisible();
  await expect(page.getByText("Request sent", { exact: true })).toBeVisible();
  const incoming = "12D3KooWGVgpvsG4YReZDibWrpQvVVWxh2njEoR4dvrmHPp3tDex";
  await expect(page.getByText(incoming, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Reject request from Phone/ })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Approve request from Phone/ })
  ).toBeVisible();
});

test("an oversized pairing target stays copyable without an image and stale writes stay retired", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/pairing-code.html");
  const opener = page.getByRole("button", { name: "Show my QR" });
  const dialog = page.getByRole("dialog", { name: "Share pairing text" });
  await opener.click();
  const controls = page.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await controls
    .getByRole("button", { name: "Resolve code: text only" })
    .click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("img", { name: "Pairing QR" })).toHaveCount(0);
  await controls.locator("summary").click();
  await page.screenshot({
    path: testInfo.outputPath("text-only-qr.png"),
    style:
      ".ui-scenario-controls, [data-testid='pairing-code-controls'] { display: none; }",
  });
  const copy = dialog.getByRole("button", { name: "Copy pairing text" });
  await copy.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(
    dialog.getByRole("button", { name: "Copying..." })
  ).toBeDisabled();
  await controls.locator("summary").click();
  const written = JSON.parse(
    (await controls.getByTestId("copy-effects").textContent()) ?? "[]"
  );
  expect(written).toHaveLength(1);
  expect(decodePairingTarget(written[0])?.targetPeerId).toBe(
    signedTarget.targetPeerId
  );
  await dialog.getByRole("button", { name: "Close QR dialog" }).click();
  await expect(opener).toBeFocused();

  await opener.click();
  await controls.locator("summary").click();
  await controls
    .getByRole("button", { name: "Resolve code: text only" })
    .click();
  const external = page.locator(".ui-scenario-controls");
  await external.locator(":scope > summary").click();
  await external.getByTestId("late-scan-controls").locator("summary").click();
  await external.getByRole("button", { name: "Resolve late QR copy" }).click();
  await expect(
    dialog.getByRole("button", { name: "Copy pairing text" })
  ).toBeVisible();
  await expect(dialog.getByText("Pairing text copied.")).toHaveCount(0);
});

test("permission recovery waits for a new user scan and scanned text uses Pairing submission", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Pair this device" }).click();
  await page
    .getByLabel("Pairing", { exact: true })
    .getByRole("button", { name: "Scan QR" })
    .click();
  const controls = page.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await expect(
    controls.getByRole("button", { name: "Resolve scan: permission denied" })
  ).toBeVisible();
  await controls
    .getByRole("button", { name: "Resolve scan: permission denied" })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Camera permission could not be confirmed"
  );

  await controls
    .getByRole("button", { name: "Return from permission settings: granted" })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Camera permission is now allowed"
  );
  await expect(controls.getByTestId("scan-effects")).toContainText("1");

  await page.getByRole("button", { name: "Scan QR" }).click();
  await controls.getByRole("button", { name: "Resolve scan: target" }).click();
  await expect(page.getByText("Submitting pairing text…")).toBeVisible();
  await expect(page.getByTestId("pairing-effects")).toContainText(
    '"scanned-target"'
  );
  await controls
    .getByRole("button", { name: "Resolve Pairing: success" })
    .click();
  await expect(
    page.getByRole("status").filter({
      hasText: "Request submitted. Waiting for approval.",
    })
  ).toBeVisible();
});

test("scan cancellation and camera failure stay distinct from a scanned Pairing result", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Pair this device" }).click();
  await page
    .getByLabel("Pairing", { exact: true })
    .getByRole("button", { name: "Scan QR" })
    .click();
  const controls = page.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await controls
    .getByRole("button", { name: "Resolve scan: cancelled" })
    .click();
  await expect(
    page.getByLabel("Pairing", { exact: true }).getByRole("button", {
      name: "Scan QR",
    })
  ).toBeEnabled();
  await expect(controls.getByTestId("pairing-effects")).toContainText("[]");

  await page
    .getByLabel("Pairing", { exact: true })
    .getByRole("button", { name: "Scan QR" })
    .click();
  await controls
    .getByRole("button", { name: "Resolve scan: camera failure" })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "The camera could not be opened"
  );
  await expect(controls.getByTestId("pairing-effects")).toContainText("[]");
});

test("leaving the scan task retires capture so a late scan cannot submit", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Pair this device" }).click();
  await page
    .getByLabel("Pairing", { exact: true })
    .getByRole("button", { name: "Scan QR" })
    .click();
  const controls = page.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await expect(controls.getByTestId("scan-effects")).toContainText("1");

  await page.getByRole("button", { name: "Close Pairing" }).click();
  await page.locator(".ui-scenario-controls > summary").click();
  const lateControls = page.getByTestId("late-scan-controls");
  await lateControls.locator("summary").click();
  await lateControls
    .getByRole("button", { name: "Resolve late scan after task close" })
    .click();
  await expect(lateControls.getByTestId("late-scan-aborted")).toContainText(
    "true"
  );
  await expect(lateControls.getByTestId("late-pairing-effects")).toContainText(
    "[]"
  );
  await expect(
    page.getByRole("button", { name: "Pair this device" })
  ).toBeVisible();
});

test("replacing the runtime owner retires capture and ignores a late scan result", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Pair this device" }).click();
  await page
    .getByLabel("Pairing", { exact: true })
    .getByRole("button", { name: "Scan QR" })
    .click();
  const diagnostics = page.locator(".ui-scenario-controls");
  await diagnostics.locator(":scope > summary").click();
  const late = diagnostics.getByTestId("late-scan-controls");
  await late.locator("summary").click();
  await late.getByRole("button", { name: "Replace runtime adapter" }).click();
  await late
    .getByRole("button", { name: "Resolve late scan after task close" })
    .click();
  await expect(late.getByTestId("late-scan-aborted")).toHaveText("true");
  await expect(late.getByTestId("late-pairing-effects")).toHaveText("[]");
});

test("changing Device Identity retires late QR generation and scan results", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Show my QR" }).click();
  await expect(page.getByText("Creating QR code...")).toBeVisible();
  const external = page.locator(".ui-scenario-controls");
  await external.locator(":scope > summary").click();
  await external.getByTestId("late-scan-controls").locator("summary").click();
  await external
    .getByRole("button", { name: "Replace Device Identity" })
    .click();
  await external
    .getByRole("button", { name: "Resolve late QR generation" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Your pairing code" })
  ).toHaveCount(0);
  await expect(page.getByRole("img", { name: "Pairing QR" })).toHaveCount(0);

  await page.getByRole("button", { name: "Pair this device" }).click();
  await page
    .getByLabel("Pairing", { exact: true })
    .getByRole("button", { name: "Scan QR" })
    .click();
  await external
    .getByRole("button", { name: "Replace Device Identity" })
    .click();
  await external
    .getByRole("button", { name: "Resolve late scan after task close" })
    .click();
  await expect(external.getByTestId("late-scan-aborted")).toContainText("true");
  await expect(external.getByTestId("late-pairing-effects")).toContainText(
    "[]"
  );
});

test("replacing the runtime owner retires an active scan and permits a new scan", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Pair this device" }).click();
  const pairing = page.getByLabel("Pairing", { exact: true });
  await pairing.getByRole("button", { name: "Scan QR" }).click();
  const external = page.locator(".ui-scenario-controls");
  await external.locator(":scope > summary").click();
  await external.getByTestId("late-scan-controls").locator("summary").click();
  await external
    .getByRole("button", { name: "Replace runtime adapter" })
    .click();
  await expect(pairing.getByRole("button", { name: "Scan QR" })).toBeEnabled();
  await external
    .getByRole("button", { name: "Resolve late scan after task close" })
    .click();
  await expect(external.getByTestId("late-scan-aborted")).toContainText("true");
  await expect(external.getByTestId("late-pairing-effects")).toContainText(
    "[]"
  );
});
