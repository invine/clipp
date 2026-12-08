import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";

async function captureOutcome(page: Page, file: string) {
  const outputDirectory = process.env.CLIPP_PAIRING_OUTCOME_CAPTURE_DIR;
  if (outputDirectory)
    await page.screenshot({
      path: join(outputDirectory, file),
      style: ".ui-scenario-controls { display: none !important; }",
    });
}

async function submitTrackedPairing(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Pair this device" }).click();
  await page.getByRole("textbox", { name: "Pairing text" }).fill("target");
  await page.getByRole("button", { name: "Send pairing request" }).click();
  await page.getByText("Pairing diagnostics", { exact: true }).click();
  await page.getByRole("button", { name: "Resolve tracked Pairing" }).click();
}

test("a submitted target shows where to approve and survives closing Pair", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await submitTrackedPairing(page);
  const opener = page.getByRole("button", { name: "Pair this device" });
  const waiting = page.getByRole("dialog", { name: "Waiting for approval" });
  await expect(waiting).toContainText("Open Devices on Phone");
  await expect.poll(async () => (await waiting.boundingBox())?.width).toBe(478);
  await captureOutcome(page, "waiting-wide.png");
  await waiting.getByRole("button", { name: "Back to Devices" }).click();
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(waiting).toBeVisible();
  await expect(page.getByTestId("pairing-effects")).toHaveText('["target"]');
});

test("only the submitted Peer ID can finish pairing and membership takes precedence", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 731 });
  await submitTrackedPairing(page);
  await page.getByRole("button", { name: "Other phone admitted" }).click();
  await expect(
    page.getByRole("dialog", { name: "Waiting for approval" })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Target accepted with storage retry" })
    .click();
  const finishing = page.getByRole("dialog", { name: "Finishing pairing" });
  await expect(finishing).toContainText("retrying local membership storage");
  await expect
    .poll(async () => (await finishing.boundingBox())?.width)
    .toBe(390);
  await captureOutcome(page, "finishing-compact.png");
  await expect(
    page.getByRole("heading", { name: "Device paired" })
  ).toHaveCount(0);

  await page
    .getByRole("button", { name: "Target membership confirmed" })
    .click();
  const paired = page.getByRole("dialog", { name: "Device paired" });
  await expect(paired).toContainText("Travel phone");
  await captureOutcome(page, "paired-compact.png");
  await paired.getByText(/Peer ID ·/).click();
  await expect(
    paired.getByText("12D3KooWGVgpvsG4YReZDibWrpQvVVWxh2njEoR4dvrmHPp3tDex", {
      exact: true,
    })
  ).toBeVisible();
  await paired.getByRole("button", { name: "Done", exact: true }).click();
  const opener = page.getByRole("button", { name: "Pair this device" });
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(
    page.getByRole("dialog", { name: "Pair another device" })
  ).toBeVisible();
});

test("a stale rejection does not replace waiting and a lost response is distinct from a decline", async ({
  page,
}) => {
  await submitTrackedPairing(page);
  await page
    .getByRole("button", { name: "Earlier rejection observation" })
    .click();
  const waiting = page.getByRole("dialog", { name: "Waiting for approval" });
  await expect(waiting).toBeVisible();

  await page.getByRole("button", { name: "Target declined" }).click();
  const declined = page.getByRole("dialog", { name: "Request declined" });
  await expect(declined).toContainText("Phone declined your pairing request");
  await captureOutcome(page, "declined-wide.png");
  await declined.getByRole("button", { name: "Back to pairing" }).click();
  await page
    .getByRole("textbox", { name: "Pairing text" })
    .fill("another target");
  await page.getByRole("button", { name: "Send pairing request" }).click();
  await page
    .getByRole("button", { name: "Resolve second tracked Pairing" })
    .click();
  await expect(
    waiting
      .getByText("12D3KooWMPoirWdaRggouABdceTnMFz2SXT7KbVw9N2mEuqfyzRC", {
        exact: true,
      })
      .first()
  ).toBeVisible();

  await page.getByRole("button", { name: "Target wait expired" }).click();
  const ended = page.getByRole("dialog", { name: "No response observed" });
  await expect(ended).toContainText(
    "Waiting ended without an observed response"
  );
  await expect(
    ended
      .getByText("12D3KooWMPoirWdaRggouABdceTnMFz2SXT7KbVw9N2mEuqfyzRC", {
        exact: true,
      })
      .first()
  ).toBeVisible();
  await ended.getByRole("button", { name: "Back to pairing" }).click();
  await expect(
    page.getByRole("dialog", { name: "Pair another device" })
  ).toBeVisible();
});

test("a dismissed decline does not become an unobserved response", async ({
  page,
}) => {
  await submitTrackedPairing(page);
  await page.getByRole("button", { name: "Target declined" }).click();
  const decline = page.getByRole("dialog", { name: "Request declined" });
  await decline.getByRole("button", { name: "Close Pairing" }).click();
  await page.getByRole("button", { name: /^Dismiss notice for / }).click();
  await expect(page.getByText("Rejection response received.")).toHaveCount(0);

  await page.getByRole("button", { name: "Pair this device" }).click();
  await expect(
    page.getByRole("dialog", { name: "Pairing status unavailable" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "No response observed" })
  ).toHaveCount(0);
});

test("starting another draft leaves the signed request active even when a newer task opens", async ({
  page,
}) => {
  await submitTrackedPairing(page);
  const waiting = page.getByRole("dialog", { name: "Waiting for approval" });
  await waiting.getByRole("button", { name: "Back to pairing" }).click();
  const input = page.getByRole("textbox", { name: "Pairing text" });
  await input.fill("another draft");
  await page.getByRole("button", { name: "Other phone admitted" }).click();
  await expect(input).toHaveValue("another draft");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Pairing status")).toContainText(
    "Waiting for approval."
  );
  await page.getByRole("button", { name: "Pair this device" }).click();
  await expect(input).toHaveValue("another draft");
});

test("a newer draft keeps access to the first receipt until Identity Rotation", async ({
  page,
}) => {
  await page.goto("/");
  const opener = page.getByRole("button", { name: "Pair this device" });
  await opener.click();
  const input = page.getByRole("textbox", { name: "Pairing text" });
  const send = page.getByRole("button", { name: "Send pairing request" });
  await input.fill("first target");
  await send.click();
  await input.fill("newer draft");
  await page.getByText("Pairing diagnostics", { exact: true }).click();
  await page.getByRole("button", { name: "Resolve tracked Pairing" }).click();
  await expect(input).toHaveValue("newer draft");
  await expect(
    page
      .getByRole("dialog", { name: "Pair another device" })
      .getByRole("status")
  ).toHaveCount(0);

  const view = page.getByRole("button", { name: "View pairing status" });
  await view.click();
  const waiting = page.getByRole("dialog", { name: "Waiting for approval" });
  await expect(waiting).toContainText("Open Devices on Phone");
  await page
    .getByRole("button", { name: "Target accepted with storage retry" })
    .click();
  const finishing = page.getByRole("dialog", { name: "Finishing pairing" });
  await expect(finishing).toContainText("Phone accepted");
  await finishing.getByRole("button", { name: "Back to pairing" }).click();
  await expect(input).toHaveValue("newer draft");
  await expect(input).toBeEditable();

  await send.click();
  await page.getByRole("button", { name: "Rotate Device Identity" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Resolve tracked Pairing" }).click();
  await opener.click();
  await expect(input).toHaveValue("");
  await expect(view).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Waiting for approval" })
  ).toHaveCount(0);
});

test("camera submission shares the tracked Pairing outcome and retires it when the adapter changes", async ({
  page,
}) => {
  await page.goto("/pairing-code.html");
  const opener = page.getByRole("button", { name: "Pair this device" });
  await opener.click();
  const input = page.getByRole("textbox", { name: "Pairing text" });
  await input.fill("draft for a different device");
  await page.getByRole("button", { name: "Scan QR code" }).click();
  const effects = page.getByTestId("pairing-code-controls");
  await effects.locator("summary").click();
  await effects.getByRole("button", { name: "Resolve scan: target" }).click();
  await expect(effects.getByTestId("pairing-effects")).toHaveText(
    '["scanned-target"]'
  );
  await effects
    .getByRole("button", { name: "Resolve Pairing: tracked" })
    .click();
  const waiting = page.getByRole("dialog", { name: "Waiting for approval" });
  await expect(
    waiting
      .getByText("12D3KooWGVgpvsG4YReZDibWrpQvVVWxh2njEoR4dvrmHPp3tDex", {
        exact: true,
      })
      .first()
  ).toBeVisible();

  await waiting.getByRole("button", { name: "Back to Devices" }).click();
  await page.getByText("Pairing diagnostics", { exact: true }).click();
  const ownerControls = page.getByTestId("late-scan-controls");
  await ownerControls.locator("summary").click();
  await ownerControls
    .getByRole("button", { name: "Replace runtime adapter" })
    .click();
  await opener.click();
  await expect(
    page.getByRole("dialog", { name: "Pair another device" })
  ).toBeVisible();
  await expect(input).toHaveValue("draft for a different device");
});

test("a compact dark outcome keeps Close and recovery reachable at larger text size", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 340 });
  await page.emulateMedia({ colorScheme: "dark" });
  await submitTrackedPairing(page);
  await page.addStyleTag({
    content:
      "html { font-size: 150%; } .ui-scenario-controls { display: none !important; }",
  });
  const waiting = page.getByRole("dialog", { name: "Waiting for approval" });
  const recovery = waiting.getByRole("button", { name: "Back to pairing" });
  await recovery.scrollIntoViewIfNeeded();
  await expect(recovery).toBeInViewport();
  await expect(
    waiting.getByRole("button", { name: "Close Pairing" })
  ).toBeInViewport();
  await captureOutcome(page, "waiting-compact-dark-scaled.png");
  await recovery.click();
  await expect(
    page.getByRole("dialog", { name: "Pair another device" })
  ).toBeVisible();
});
