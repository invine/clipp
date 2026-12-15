import { expect, test } from "@playwright/test";

test("History keeps Delete visible on desktop and touch", async ({
  browser,
}) => {
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await desktop.newPage();
  await page.goto("/history-mutations.html?history");
  const row = page.locator('[data-clip-id="clip-one"]');
  const remove = row.getByRole("button", { name: "Delete Clip" });
  await expect(remove).toHaveCSS("opacity", "1");
  await remove.focus();
  await expect(remove).toHaveCSS("opacity", "1");
  await expect(remove).toBeFocused();
  await desktop.close();

  const touch = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const phone = await touch.newPage();
  await phone.goto("/history-mutations.html?history");
  await expect(
    phone.getByRole("button", { name: "Delete Clip" }).first()
  ).toHaveCSS("opacity", "1");
  await touch.close();
});

test("portrait navigation stays below the content and every destination is one keypress away", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history-mutations.html?history&reference");
  const nav = page.getByRole("navigation", { name: "Clipp destinations" });
  const header = page.getByRole("banner");
  await expect(nav.getByRole("button")).toHaveCount(4);
  await expect(header.getByRole("img", { name: "Clipp" })).toBeVisible();
  await expect(header.getByRole("button", { name: /navigation/ })).toHaveCount(
    0
  );
  const lastClip = page.getByRole("button", { name: "Delete Clip" }).last();
  await lastClip.scrollIntoViewIfNeeded();
  await expect(lastClip).toBeInViewport({ ratio: 1 });
  const last = await lastClip.boundingBox();
  const bar = await nav.boundingBox();
  expect(last!.y + last!.height).toBeLessThanOrEqual(bar!.y);
  for (const name of ["Settings", "Devices", "Relays", "History"]) {
    const button = nav.getByRole("button", { name: new RegExp(name) });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute("aria-current", "page");
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    if (name === "History") {
      await expect(header.getByLabel("Search history")).toBeVisible();
      await expect(
        header.getByRole("button", { name: /connection status/i })
      ).toBeVisible();
    } else {
      await expect(
        header.getByRole("heading", { name, exact: true })
      ).toBeVisible();
    }
    const box = await nav.boundingBox();
    expect(box!.y).toBeGreaterThan(750);
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  }
});

test("History meets the header and portrait navigation without extra spacing", async ({
  page,
}) => {
  for (const { width, height } of [
    { width: 390, height: 844 },
    { width: 520, height: 760 },
    { width: 650, height: 844 },
    { width: 390, height: 475 },
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("/history-mutations.html?history&reference");
    const shell = page.locator(".app-shell");
    await expect(shell).toHaveClass(/workspace-narrow/);
    const header = page.getByRole("banner");
    const toolbar = page.locator(".history-toolbar");
    await expect(toolbar).toBeVisible();
    const headerBox = (await header.boundingBox())!;
    const toolbarBox = (await toolbar.boundingBox())!;
    const headerGap = toolbarBox.y - (headerBox.y + headerBox.height);
    expect(
      headerGap,
      `${width} × ${height} History header gap`
    ).toBeLessThanOrEqual(2);
    expect(headerGap).toBeGreaterThanOrEqual(-1);

    const lastClip = page.locator("[data-clip-id]").last();
    await lastClip.scrollIntoViewIfNeeded();

    const gap = await shell.evaluate((element) => {
      const content = element.querySelector(".workspace-content")!;
      const pane = element.querySelector('[data-session-scroll="history"]')!;
      content.scrollTop = content.scrollHeight;
      pane.scrollTop = pane.scrollHeight;
      const clips = pane.querySelectorAll("[data-clip-id]");
      const last = clips[clips.length - 1].getBoundingClientRect();
      const footer = element
        .querySelector(".workspace-sidebar")!
        .getBoundingClientRect();
      return footer.top - last.bottom;
    });
    expect(gap, `${width} × ${height} portrait footer gap`).toBeLessThanOrEqual(
      2
    );
    expect(gap).toBeGreaterThanOrEqual(-1);
  }
});

test("a History row has only Copy and Delete actions, while Clip details stay on the content control", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history-mutations.html?history");
  const row = page.locator('[data-clip-id="clip-one"]');

  await expect(row.getByRole("button", { name: "Copy Clip" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Delete Clip" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Pin Clip" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Time filter/i })).toHaveCount(
    0
  );

  await row.getByRole("button", { name: "Copy Clip" }).click();
  await expect(page.getByRole("dialog", { name: "Clip details" })).toHaveCount(
    0
  );
  await row.getByRole("button", { name: "View Clip details" }).click();
  await expect(
    page.getByRole("dialog", { name: "Clip details" })
  ).toBeVisible();
});

test("History row actions are compact and capture time stays beside the source", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history-mutations.html?history");
  const row = page.locator('[data-clip-id="clip-one"]');
  const source = row.locator(".history-source-label");
  const time = row.locator(".meta-time");
  const metadata = row.locator(".history-meta");
  const copy = await row
    .getByRole("button", { name: "Copy Clip" })
    .boundingBox();
  const remove = await row
    .getByRole("button", { name: "Delete Clip" })
    .boundingBox();
  const sourceBounds = await source.boundingBox();
  const timeBounds = await time.boundingBox();
  const metadataBounds = await metadata.boundingBox();

  expect(copy).not.toBeNull();
  expect(remove).not.toBeNull();
  expect(sourceBounds).not.toBeNull();
  expect(timeBounds).not.toBeNull();
  expect(metadataBounds).not.toBeNull();
  expect(copy!.width).toBe(40);
  expect(copy!.height).toBe(44);
  expect(remove!.x).toBeCloseTo(copy!.x + copy!.width, 0);
  expect(sourceBounds!.width).toBeLessThan(120);
  expect(timeBounds!.x).toBeGreaterThan(sourceBounds!.x);
  expect(timeBounds!.x).toBeLessThan(
    sourceBounds!.x + sourceBounds!.width + 48
  );
  expect(timeBounds!.x).toBeLessThan(metadataBounds!.x + metadataBounds!.width);
});

test("History has no header filter toggle and places Share Now after connectivity", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history-mutations.html?history");
  const panel = page.getByRole("group", { name: "History filters" });
  await expect(panel).toBeVisible();
  await expect(
    page.getByRole("button", { name: /History filters/ })
  ).toHaveCount(0);

  const topbar = await page.locator(".workspace-topbar").boundingBox();
  const connection = await page.locator(".connection-status").boundingBox();
  const share = await page
    .getByRole("button", { name: "Share current clipboard now" })
    .boundingBox();
  expect(connection).not.toBeNull();
  expect(share).not.toBeNull();
  expect(topbar).not.toBeNull();
  expect(share!.x).toBeGreaterThanOrEqual(connection!.x + connection!.width);
  expect(topbar!.x + topbar!.width - share!.x - share!.width).toBeCloseTo(
    12,
    0
  );
});

for (const [width, height, cardWidth, titleSize] of [
  [1440, 900, 478, "26px"],
  [390, 844, 358, "24px"],
] as const) {
  test(`Clip details opens a centered branded card at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/history-mutations.html?history");
    const opener = page
      .locator('[data-clip-id="clip-one"]')
      .getByRole("button", { name: "View Clip details" });
    if (width === 1440) await opener.press("Enter");
    else await opener.click();

    const dialog = page.getByRole("dialog", { name: "Clip details" });
    await expect(dialog.getByText("Clipp", { exact: true })).toBeVisible();
    const close = dialog.getByRole("button", { name: "Close details" });
    await expect(close).toBeFocused();
    await expect(
      dialog.getByRole("heading", { name: "Clip details" })
    ).toHaveCSS("font-size", titleSize);
    await expect(dialog.getByText(/^Scenario Device · Today/)).toBeVisible();
    const bounds = await dialog.boundingBox();
    expect(bounds!.width).toBe(cardWidth);
    expect(bounds!.x).toBeCloseTo((width - cardWidth) / 2);
    expect(bounds!.y).toBeCloseTo((height - bounds!.height) / 2, 1);
    const copy = await dialog
      .getByRole("button", { name: "Copy Clip" })
      .boundingBox();
    const pin = await dialog
      .getByRole("button", { name: "Pin Clip" })
      .boundingBox();
    expect(copy!.height).toBeGreaterThanOrEqual(42);
    expect(pin!.height).toBeGreaterThanOrEqual(42);
    expect(pin!.x - copy!.x - copy!.width).toBeCloseTo(8);

    const metadata = dialog.locator("details.clip-details-more");
    await expect(metadata).not.toHaveAttribute("open", "");
    await close.press("Shift+Tab");
    await expect(
      dialog.getByText("History scenario controls", { exact: true })
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await metadata
      .getByText("More Clip actions and information", { exact: true })
      .click();
    await expect(metadata.getByText("clip-one", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
}

test("History filters remain visible without a header toggle", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history-mutations.html?history");
  const panel = page.getByRole("group", { name: "History filters" });
  await expect(panel).toBeVisible();

  await page.getByRole("button", { name: "Pinned", exact: true }).click();
  await page.getByRole("button", { name: "Source: All" }).click();
  await expect(
    page.getByRole("button", { name: "Remote", exact: true })
  ).toBeVisible();
  await page.getByRole("button", { name: "Remote", exact: true }).click();
  await page.getByRole("textbox", { name: "Search history" }).fill("target");
  await expect(
    page.locator('[data-session-focus="history-query"]')
  ).toHaveValue("target");
  await expect(panel).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Pinned", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "Source: Remote" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /History filters/ })
  ).toHaveCount(0);
});

test("the extension-sized History view keeps filters visible without a header toggle", async ({
  page,
}) => {
  await page.setViewportSize({ width: 340, height: 600 });
  await page.goto("/history-mutations.html?history");

  await expect(
    page.getByRole("group", { name: "History filters" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /History filters/ })
  ).toHaveCount(0);
});

test("the connection glyph opens a truthful summary before its Devices route", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history-mutations.html?history");
  await page.getByRole("button", { name: "Connection status unknown" }).click();
  const summary = page.getByRole("dialog", { name: "Connection summary" });
  await expect(summary).toBeVisible();
  await expect(
    summary.getByText("Connection status unknown", { exact: true })
  ).toBeVisible();
  await expect(
    summary.getByText(/Clipp cannot confirm the current connection state/)
  ).toBeVisible();
  await summary.getByRole("button", { name: "Open Devices" }).click();
  await expect(
    page.getByRole("heading", { name: "Devices", exact: true })
  ).toBeVisible();
});

test("Copy and Delete act on the selected row and retain retry after a Delete failure", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history-mutations.html?history");
  const row = page.locator('[data-clip-id="clip-two"]');
  const targets = page.getByTestId("history-targets");

  await row.getByRole("button", { name: "Copy Clip" }).click();
  await expect(page.getByText("Copying Clip…")).toBeVisible();
  await expect(targets).toHaveText('["copy:clip-two"]');
  await page.getByLabel("Open navigation scenario controls").click();
  await page.getByRole("button", { name: "Resolve Copy: success" }).click();

  await row.getByRole("button", { name: "Delete Clip" }).click();
  await expect(row.getByRole("button", { name: "Delete Clip" })).toBeDisabled();
  await page.getByRole("button", { name: "Resolve Delete: failure" }).click();
  await expect(
    page.getByText("Could not delete this Clip. It is still in your history.")
  ).toBeVisible();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(targets).toHaveText(
    '["copy:clip-two","delete:clip-two","delete:clip-two"]'
  );
  await page.getByRole("button", { name: "Resolve Delete: success" }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Clip details" })).toHaveCount(
    0
  );
});

test("uncertain Clear blocks another attempt until History refresh is confirmed", async ({
  page,
}) => {
  await page.goto("/history-mutations.html");
  await page.getByRole("button", { name: "Clear all local history" }).click();
  const review = page.getByRole("alertdialog");
  await review.getByText("History scenario controls", { exact: true }).click();
  const clear = review.getByRole("button", { name: "Clear all local history" });
  await clear.click();
  await expect(page.getByText("Clearing local history…")).toBeVisible();
  await expect(clear).toBeDisabled();
  await expect(page.getByTestId("history-effects")).toHaveText('["clear"]');
  await review
    .getByRole("button", { name: "Resolve Clear: uncertain" })
    .click();

  await expect(
    review
      .getByRole("alert")
      .filter({ hasText: "Clear could not be confirmed" })
  ).toBeVisible();
  await expect(
    review.getByRole("button", { name: "Retry Clear" })
  ).toBeDisabled();
  await review.getByRole("button", { name: "Refresh History" }).click();
  await expect(page.getByText("Refreshing History…")).toBeVisible();
  await review
    .getByRole("button", { name: "Resolve Refresh: failure" })
    .click();
  await expect(
    review.getByRole("alert").filter({ hasText: "History refresh failed" })
  ).toBeVisible();
  await expect(
    review.getByRole("button", { name: "Retry Clear" })
  ).toBeDisabled();

  await review.getByRole("button", { name: "Refresh History" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Resolve Refresh: confirmed" })
    .click();
  await expect(
    page.getByText("History is unavailable or may have changed")
  ).toHaveCount(0);
  const retryClear = review.getByRole("button", {
    name: "Clear all local history",
  });
  await expect(retryClear).toBeEnabled();
  await retryClear.click();
  await page.getByRole("button", { name: "Resolve Clear: success" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("pin and delete failures keep observations authoritative and expose retry", async ({
  page,
}) => {
  await page.goto("/history-mutations.html?history");
  await page
    .locator('[data-clip-id="clip-one"]')
    .getByRole("button", { name: "View Clip details" })
    .click();
  const details = page.getByRole("dialog", { name: "Clip details" });
  await details.getByText("History scenario controls", { exact: true }).click();
  const pin = details.getByRole("button", { name: "Pin Clip" });
  await pin.click();
  await page.getByRole("button", { name: "Resolve Pin: failure" }).click();
  await expect(
    details
      .getByRole("status")
      .filter({ hasText: "Could not confirm this Clip's pin state" })
  ).toBeVisible();
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await details.getByRole("button", { name: "Retry", exact: true }).click();
  await page.getByRole("button", { name: "Resolve Pin: success" }).click();
  await expect(
    details.getByRole("button", { name: "Unpin Clip" })
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator('[data-clip-id="clip-one"] .history-pin-marker')
  ).toBeVisible();
  await details
    .getByText("More Clip actions and information", { exact: true })
    .click();
  await details.getByRole("button", { name: "Delete Clip" }).click();
  await details
    .getByRole("button", { name: "Resolve Delete: failure" })
    .click();
  await expect(
    details
      .getByRole("status")
      .filter({ hasText: "Could not delete this Clip" })
  ).toBeVisible();
  await expect(details.getByText("History mutation target")).toBeVisible();
});

test("Clip details returns to the visible History row at its previous scroll position", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await page.goto("/history-mutations.html?history&reference");
  const opener = page
    .locator('[data-clip-id="reference-clip-7"]')
    .getByRole("button", { name: "View Clip details" });
  await opener.scrollIntoViewIfNeeded();
  const previous = await opener.boundingBox();
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Clip details" });
  await expect(
    dialog.getByText("Pick up the documents before the meeting.")
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Close details" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect((await opener.boundingBox())!.y).toBeCloseTo(previous!.y, 0);
});

test("Clip details copies the selected multiline Clip and applies observed pin state", async ({
  page,
}) => {
  await page.goto("/history-mutations.html?history&multiline");
  const row = page.locator('[data-clip-id="clip-one"]');
  await row.getByRole("button", { name: "View Clip details" }).click();
  const dialog = page.getByRole("dialog", { name: "Clip details" });
  expect(await dialog.locator(".clip-details-content").textContent()).toBe(
    "First Clip line\nSecond Clip line"
  );
  const diagnostics = dialog.locator(".history-scenario-controls");
  await diagnostics.getByText("History scenario controls").click();
  const targets = diagnostics.getByTestId("history-targets");
  const copy = dialog.getByRole("button", { name: "Copy Clip" });
  await copy.click();
  await expect(copy).toBeDisabled();
  await expect(dialog.getByText("Applying Clip action…")).toBeVisible();
  await expect(targets).toHaveText('["copy:clip-one"]');
  await diagnostics
    .getByRole("button", { name: "Resolve Copy: failure" })
    .click();
  await expect(
    dialog.getByText(/The Copy result is unconfirmed/)
  ).toBeVisible();
  await expect(copy).toBeDisabled();
  await dialog.getByRole("button", { name: "Dismiss", exact: true }).click();
  await copy.click();
  await diagnostics
    .getByRole("button", { name: "Resolve Copy: success" })
    .click();
  await expect(dialog.getByText("Copied to clipboard.")).toBeVisible();
  await expect(targets).toHaveText('["copy:clip-one","copy:clip-one"]');

  const pin = dialog.getByRole("button", { name: "Pin Clip", exact: true });
  await pin.click();
  await expect(pin).toBeDisabled();
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await diagnostics
    .getByRole("button", { name: "Resolve Pin: success" })
    .click();
  const unpin = dialog.getByRole("button", { name: "Unpin Clip", exact: true });
  await expect(unpin).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Close details" }).click();
  await expect(row.locator(".history-pin-marker")).toBeVisible();

  await page.getByRole("button", { name: "Pinned", exact: true }).click();
  await expect(page.locator('[data-clip-id="clip-two"]')).toHaveCount(0);
  await row.getByRole("button", { name: "View Clip details" }).click();
  await unpin.click();
  await expect(unpin).toBeDisabled();
  await dialog.getByText("History scenario controls", { exact: true }).click();
  await diagnostics
    .getByRole("button", { name: "Resolve Pin: success" })
    .click();
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await expect(targets).toHaveText(
    '["copy:clip-one","copy:clip-one","pin:clip-one","pin:clip-one"]'
  );
  await dialog.getByRole("button", { name: "Close details" }).click();
  await expect(page.getByText("No pinned Clips.")).toBeVisible();
});

test("Clip details discloses Share Now only on capable hosts and deletes the selected Clip", async ({
  page,
}) => {
  await page.goto("/history-mutations.html?history");
  const row = page.locator('[data-clip-id="clip-two"]');
  await row.getByRole("button", { name: "View Clip details" }).click();
  const dialog = page.getByRole("dialog", { name: "Clip details" });
  const share = dialog.getByRole("button", {
    name: "Share current clipboard now",
  });
  await expect(share).toBeHidden();
  await dialog.getByText("More Clip actions and information").click();
  const metadata = dialog.locator("dl");
  for (const label of [
    "Source",
    "Type",
    "Location",
    "Captured",
    "Pinned",
    "Clip Sharing Lifetime ends",
    "Source Peer ID",
    "Clip ID",
  ])
    await expect(metadata.getByText(label, { exact: true })).toBeVisible();
  await expect(metadata.getByText("Link", { exact: true })).toBeVisible();
  await expect(
    metadata.getByText("Remote Clip", { exact: true })
  ).toBeVisible();
  await expect(metadata.getByText("clip-two", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText(
      "Sends your current system clipboard only; it does not send this Clip."
    )
  ).toBeVisible();
  const diagnostics = dialog.locator(".history-scenario-controls");
  await diagnostics.getByText("History scenario controls").click();
  const targets = diagnostics.getByTestId("history-targets");
  await share.click();
  await expect(share).toBeDisabled();
  await expect(targets).toHaveText('["send:current"]');
  await diagnostics
    .getByRole("button", { name: "Resolve Share Now: success" })
    .click();
  await expect(dialog.getByText("Shared current clipboard.")).toBeVisible();

  const remove = dialog.getByRole("button", { name: "Delete Clip" });
  await remove.click();
  await expect(remove).toBeDisabled();
  await expect(targets).toHaveText('["send:current","delete:clip-two"]');
  await diagnostics
    .getByRole("button", { name: "Resolve Delete: success" })
    .click();
  await expect(
    dialog.getByText("This Clip is no longer available.")
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Open History" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await expect(page.locator('[data-clip-id="clip-one"]')).toBeVisible();

  await page.goto("/history-mutations.html?history&reference");
  await page
    .locator('[data-clip-id="reference-clip-3"]')
    .getByRole("button", { name: "View Clip details" })
    .click();
  await dialog.getByText("More Clip actions and information").click();
  await expect(share).toHaveCount(0);
  await expect(
    dialog.getByText(/Sends your current system clipboard only/)
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Delete Clip" })
  ).toBeVisible();
});

test("an unavailable Clip keeps centered card gutters and Open History returns to the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history-mutations.html?history");
  await page
    .locator('[data-clip-id="clip-one"]')
    .getByRole("button", { name: "View Clip details" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Clip details" });
  await dialog.getByText("History scenario controls", { exact: true }).click();
  await dialog
    .getByRole("button", { name: "Remove Clip from History adapter" })
    .click();
  const status = dialog.getByRole("status");
  await expect(status).toHaveText("This Clip is no longer available.");
  const heading = await dialog
    .getByRole("heading", { name: "Clip details" })
    .boundingBox();
  expect((await status.boundingBox())!.x).toBeCloseTo(heading!.x);
  await expect(dialog.getByRole("button", { name: "Copy Clip" })).toHaveCount(
    0
  );
  await dialog.getByRole("button", { name: "Open History" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Search history" })
  ).toBeVisible();
  await expect(page.locator('[data-clip-id="clip-two"]')).toBeVisible();
  await expect(page.locator('[data-session-focus="workspace"]')).toBeFocused();
});

test("a short dark Clip details card lets the keyboard reach long content and actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/history-mutations.html?history&long-details");
  const opener = page
    .locator('[data-clip-id="clip-one"]')
    .getByRole("button", { name: "View Clip details" });
  await opener.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Clip details" });
  const content = dialog.getByRole("region", { name: "Clip content" });
  await expect(content).toHaveCSS("user-select", "text");
  await expect(content).toHaveCSS("white-space", "pre-wrap");
  const contentLayout = await content.evaluate((element) => ({
    wraps: element.scrollWidth === element.clientWidth,
    scrolls: element.scrollHeight > element.clientHeight,
  }));
  expect(contentLayout).toEqual({ wraps: true, scrolls: true });
  await expect(
    dialog.getByRole("button", { name: "Close details" })
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(content).toBeFocused();
  await page.keyboard.press("End");
  await expect
    .poll(() => content.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Copy Clip" })).toBeFocused();

  await dialog.getByText("More Clip actions and information").press("Enter");
  const remove = dialog.getByRole("button", { name: "Delete Clip" });
  await remove.focus();
  await expect(remove).toBeInViewport();
  const cardLayout = await dialog.evaluate((element) => ({
    fits: element.scrollWidth === element.clientWidth,
    scrolls: element.scrollHeight > element.clientHeight,
    scrolled: element.scrollTop > 0,
  }));
  expect(cardLayout).toEqual({ fits: true, scrolls: true, scrolled: true });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});
