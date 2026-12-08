import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { createPairingCode } from "../../packages/core/pairing/qrCode";
import {
  decodePairingTarget,
  encodePairingTarget,
} from "../../packages/core/pairing/v2";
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
  const pair = page.getByRole("dialog", { name: "Pair another device" });
  const text = pair.getByRole("textbox", { name: "Pairing text" });
  await text.fill("draft before camera permission");
  await pair.getByRole("button", { name: "Scan QR code" }).click();
  const controls = page.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await expect(
    controls.getByRole("button", { name: "Resolve scan: permission denied" })
  ).toBeVisible();
  await controls
    .getByRole("button", { name: "Resolve scan: permission denied" })
    .click();
  const recovery = page.getByRole("dialog", { name: "Camera access needed" });
  await expect(recovery).toBeVisible();
  await expect(
    recovery.getByText("Camera permission could not be confirmed", {
      exact: false,
    })
  ).toBeVisible();
  await expect(
    recovery.getByRole("button", { name: "Use pairing text" })
  ).toBeFocused();
  await recovery.getByRole("button", { name: "Use pairing text" }).click();
  await expect(text).toHaveValue("draft before camera permission");
  await expect(text).toBeFocused();
  await pair.getByRole("button", { name: "Scan QR code" }).click();
  await controls
    .getByRole("button", { name: "Resolve scan: permission denied" })
    .click();
  await expect(recovery).toBeVisible();

  await controls
    .getByRole("button", { name: "Return from permission settings: granted" })
    .click();
  await expect(
    recovery
      .getByRole("status")
      .filter({ hasText: "Camera permission is now allowed" })
  ).toBeVisible();
  await expect(controls.getByTestId("scan-effects")).toHaveText("2");

  await recovery.getByRole("button", { name: "Try scanner again" }).click();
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
    .getByRole("dialog", { name: "Pair another device" })
    .getByRole("button", { name: "Scan QR code" })
    .click();
  const controls = page.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await controls
    .getByRole("button", { name: "Resolve scan: cancelled" })
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "Pair another device" })
      .getByRole("button", {
        name: "Scan QR code",
      })
  ).toBeEnabled();
  await expect(controls.getByTestId("pairing-effects")).toContainText("[]");

  await page
    .getByRole("dialog", { name: "Pair another device" })
    .getByRole("button", { name: "Scan QR code" })
    .click();
  await controls
    .getByRole("button", { name: "Resolve scan: camera failure" })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "The camera could not be opened"
  );
  await expect(controls.getByTestId("pairing-effects")).toContainText("[]");
});

test("a busy camera leaves actionable feedback and retains the draft", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Pair this device" }).click();
  const pairing = page.getByRole("dialog", { name: "Pair another device" });
  const draft = pairing.getByRole("textbox", { name: "Pairing text" });
  await draft.fill("other device draft");
  const scan = pairing.getByRole("button", { name: "Scan QR code" });
  await scan.click();
  const controls = pairing.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await controls
    .getByRole("button", { name: "Resolve scan: camera busy" })
    .click();
  await expect(pairing.getByRole("alert")).toContainText(
    "Finish it, then retry, or paste pairing text."
  );
  await expect(scan).toBeEnabled();
  await expect(draft).toHaveValue("other device draft");
  await expect(controls.getByTestId("pairing-effects")).toHaveText("[]");
});

test("leaving the scan task retires capture so a late scan cannot submit", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Pair this device" }).click();
  await page
    .getByRole("dialog", { name: "Pair another device" })
    .getByRole("button", { name: "Scan QR code" })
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
    .getByRole("dialog", { name: "Pair another device" })
    .getByRole("button", { name: "Scan QR code" })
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
    .getByRole("dialog", { name: "Pair another device" })
    .getByRole("button", { name: "Scan QR code" })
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
  const pairing = page.getByRole("dialog", { name: "Pair another device" });
  await pairing.getByRole("button", { name: "Scan QR code" }).click();
  const external = page.locator(".ui-scenario-controls");
  await external.locator(":scope > summary").click();
  await external.getByTestId("late-scan-controls").locator("summary").click();
  await external
    .getByRole("button", { name: "Replace runtime adapter" })
    .click();
  await expect(
    pairing.getByRole("button", { name: "Scan QR code" })
  ).toBeEnabled();
  await external
    .getByRole("button", { name: "Resolve late scan after task close" })
    .click();
  await expect(external.getByTestId("late-scan-aborted")).toContainText("true");
  await expect(external.getByTestId("late-pairing-effects")).toContainText(
    "[]"
  );
});

test("import recovery leaves the direct Pair draft editable and decoded QR uses the submission path", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        readText: async () => {
          throw new DOMException("refused", "NotAllowedError");
        },
      },
    });
  });
  await page.goto("/pairing-code.html?imports");
  await page.getByRole("button", { name: "Pair this device" }).click();
  const dialog = page.getByRole("dialog", { name: "Pair another device" });
  const text = dialog.getByRole("textbox", { name: "Pairing text" });
  const controls = dialog.getByTestId("pairing-code-controls");
  await text.fill("retained manual text");
  const methods = dialog
    .getByRole("button")
    .filter({ hasText: /Scan QR code|Import QR image|Read clipboard/ });
  await expect(methods).toHaveText([
    "Scan QR code",
    "Import QR image",
    "Read clipboard",
  ]);
  await dialog.getByRole("button", { name: "Read clipboard" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Unable to read clipboard"
  );
  await expect(text).toHaveValue("retained manual text");

  const pickImage = async (buffer: Buffer) => {
    const picking = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "Import QR image" }).click();
    await (
      await picking
    ).setFiles({ name: "target.png", mimeType: "image/png", buffer });
  };
  await pickImage(Buffer.from("unreadable image"));
  await expect(dialog.getByRole("alert")).toContainText(
    "Unable to load this image"
  );
  await expect(text).toHaveValue("retained manual text");

  const code = await createPairingCode(
    encodePairingTarget({
      targetPeerId: signedTarget.targetPeerId,
      signedPeerRecord: Buffer.from(signedTarget.signedPeerRecord, "base64"),
    })
  );
  if (!code.image)
    throw new Error("The signed target fixture must fit a QR image");
  await pickImage(Buffer.from(code.image.split(",")[1], "base64"));
  await expect(text).toHaveValue("retained manual text");
  await expect(
    dialog.getByRole("button", { name: "Send pairing request" })
  ).toBeDisabled();
  await controls.locator("summary").click();
  const sent = controls.getByTestId("pairing-effects");
  await expect(sent).not.toHaveText("[]");
  const submissions: string[] = JSON.parse(await sent.innerText());
  expect(submissions).toHaveLength(1);
  expect(decodePairingTarget(submissions[0])).toEqual(
    decodePairingTarget(code.text)
  );
  await controls
    .getByRole("button", { name: "Resolve Pairing: tracked" })
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "Waiting for approval" })
      .getByText(signedTarget.targetPeerId, { exact: true })
      .first()
  ).toBeVisible();
});

test("a known missing camera leaves a text-only form and connecting one preserves the draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 731 });
  await page.goto("/pairing-code.html?camera=absent");
  await page.getByRole("button", { name: "Pair this device" }).click();
  const pair = page.getByRole("dialog", { name: "Pair another device" });
  const scan = pair.getByRole("button", { name: "Scan QR code" });
  const text = pair.getByRole("textbox", { name: "Pairing text" });
  await expect(scan).toHaveCount(0);
  await expect(pair.getByText("Or use pairing text")).toHaveCount(0);
  await text.fill("unfinished manual target");
  const controls = pair.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await controls
    .getByRole("button", { name: "Connect camera", exact: true })
    .click();
  await expect(scan).toBeVisible();
  await expect(controls.getByTestId("scan-effects")).toHaveText("0");
  await expect(text).toHaveValue("unfinished manual target");

  await scan.click();
  await controls
    .getByRole("button", { name: "Disconnect camera", exact: true })
    .click();
  await expect(scan).toHaveCount(0);
  await expect(controls.getByTestId("scan-aborted")).toHaveText("true");
  await controls.getByRole("button", { name: "Resolve scan: target" }).click();
  await expect(controls.getByTestId("pairing-effects")).toHaveText("[]");
  await expect(text).toHaveValue("unfinished manual target");
});

test("a failed QR submission leaves the manual Pairing draft editable", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  await page.getByRole("button", { name: "Pair this device" }).click();
  const pair = page.getByRole("dialog", { name: "Pair another device" });
  const text = pair.getByRole("textbox", { name: "Pairing text" });
  const controls = pair.getByTestId("pairing-code-controls");
  await text.fill("draft from the other device");
  await pair.getByRole("button", { name: "Scan QR code" }).click();
  await expect(text).not.toBeEditable();
  await controls.locator("summary").click();
  await controls.getByRole("button", { name: "Resolve scan: target" }).click();
  await expect(controls.getByTestId("pairing-effects")).toHaveText(
    '["scanned-target"]'
  );
  await expect(text).toBeEditable();
  await controls
    .getByRole("button", { name: "Resolve Pairing: invalid" })
    .click();
  await expect(
    pair.getByRole("status").filter({ hasText: "Invalid pairing payload" })
  ).toBeVisible();
  await expect(text).toHaveValue("draft from the other device");
  await expect(text).toBeEditable();
  await pair.getByRole("button", { name: "Send pairing request" }).click();
  await expect(controls.getByTestId("pairing-effects")).toHaveText(
    '["scanned-target","draft from the other device"]'
  );
});

test("Chrome keeps imports after camera loss and offers permission recovery beside its draft", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    const media = navigator.mediaDevices;
    let cameraAvailable = true;
    media.enumerateDevices = async () =>
      cameraAvailable
        ? [
            {
              kind: "videoinput",
              label: "",
              deviceId: "",
              groupId: "",
              toJSON: () => ({}),
            },
          ]
        : [];
    media.getUserMedia = async () => {
      document.documentElement.dataset.fixtureCameraRequest = "true";
      throw new Error("Opening Pair must not request media");
    };
    window.addEventListener("fixture-camera-removed", () => {
      cameraAvailable = false;
      media.dispatchEvent(new Event("devicechange"));
    });
  });
  const screenshotStyle =
    '.ui-scenario-controls, [data-testid="pairing-code-controls"], [data-testid="late-scan-controls"] { display: none !important; }';
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/pairing-code.html?camera=chrome&imports");
  await page.getByRole("button", { name: "Pair this device" }).click();

  const pair = page.getByRole("dialog", { name: "Pair another device" });
  const methods = pair.locator("fieldset button");
  await expect(methods).toHaveText([
    "Scan QR code",
    "Import QR image",
    "Read clipboard",
  ]);
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-fixture-camera-request",
    "true"
  );
  await page.screenshot({
    path: testInfo.outputPath("chrome-management-layout.png"),
    style: screenshotStyle,
  });
  await page.setViewportSize({ width: 440, height: 560 });
  await page.screenshot({
    path: testInfo.outputPath("compact-chrome-camera.png"),
    style: screenshotStyle,
  });
  const draft = pair.getByRole("textbox", { name: "Pairing text" });
  await draft.fill("Chrome manual draft");
  await pair.getByRole("button", { name: "Scan QR code" }).click();
  const controls = pair.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await controls
    .getByRole("button", { name: "Resolve scan: permission denied" })
    .click();
  const permission = page.getByRole("dialog", { name: "Camera access needed" });
  await expect(permission.getByRole("alert")).toContainText(
    "Chrome’s site settings"
  );
  await page.screenshot({
    path: testInfo.outputPath("chrome-permission-recovery.png"),
    style: screenshotStyle,
  });
  await permission.getByRole("button", { name: "Use pairing text" }).click();
  await expect(draft).toHaveValue("Chrome manual draft");

  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture-camera-removed"))
  );
  await expect(methods).toHaveText(["Import QR image", "Read clipboard"]);
  await expect(draft).toHaveValue("Chrome manual draft");
  await page.screenshot({
    path: testInfo.outputPath("compact-chrome-no-camera.png"),
    style: screenshotStyle,
  });
});

test("the receiving camera task starts once and cancellation restores the transferred draft", async ({
  page,
}) => {
  await page.goto("/pairing-code.html?camera-handoff&imports");
  const pair = page.getByRole("dialog", { name: "Pair another device" });
  const controls = pair.getByTestId("pairing-code-controls");
  await controls.locator("summary").click();
  await expect(controls.getByTestId("scan-effects")).toHaveText("1");
  await controls
    .getByRole("button", { name: "Resolve scan: cancelled" })
    .click();
  await expect(
    pair.getByRole("button", { name: "Scan QR code" })
  ).toBeEnabled();
  await expect(pair.getByRole("textbox", { name: "Pairing text" })).toHaveValue(
    "camera handoff draft"
  );
  await expect(controls.getByTestId("scan-effects")).toHaveText("1");
  await expect(controls.getByTestId("pairing-effects")).toHaveText("[]");
});
