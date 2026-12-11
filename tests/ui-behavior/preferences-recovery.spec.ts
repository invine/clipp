import { expect, test } from "@playwright/test";

test("Settings panels fit without horizontal scrolling", async ({ page }) => {
  const sections = [
    "General",
    "Appearance",
    "Clipboard History",
    "Connections",
    "Advanced",
  ];

  for (const width of [320, 520, 768]) {
    await page.setViewportSize({ width, height: 760 });
    await page.goto("/settings-recovery.html");
    const pane = page.locator('[data-session-scroll="settings"]');

    for (const name of sections) {
      const heading = page
        .getByRole("heading")
        .getByRole("button", { name, exact: true });
      if ((await heading.getAttribute("aria-expanded")) !== "true")
        await heading.click();
      expect(
        await pane.evaluate(
          (element) => element.scrollWidth - element.clientWidth
        ),
        `${name} at ${width}px`
      ).toBe(0);
    }
  }
});

test("appearance saves keep the applied value and require refresh after an unconfirmed write", async ({
  page,
}) => {
  await page.goto("/settings-recovery.html");
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  const dark = page.getByRole("button", { name: "Dark", exact: true });

  await dark.click();
  await expect(page.getByText("Saving appearance…")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "System", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-runtime-actions")).toContainText(
    "save:theme"
  );

  await page
    .getByRole("button", { name: "Fail next settings refresh" })
    .click();
  await page
    .getByRole("button", { name: "Resolve settings save as unconfirmed" })
    .click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Appearance could not be refreshed" })
  ).toBeVisible();
  await expect(dark).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "System", exact: true })
  ).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Refresh appearance" }).click();
  await expect(dark).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "System", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-runtime-actions")).toContainText(
    "refresh"
  );
});

test("Clip history recovery suppresses duplicate cleanup and reconciles after success", async ({
  page,
}) => {
  await page.goto("/settings-recovery.html");
  const retry = page.getByRole("button", { name: "Retry history policy" });

  await retry.click();
  await expect(
    page.getByRole("button", { name: "Retrying history policy…" })
  ).toBeDisabled();
  await expect(page.getByTestId("settings-effects")).toContainText(
    "retry-history-cleanup"
  );

  await page
    .getByRole("button", { name: "Resolve history cleanup as failed" })
    .click();
  await expect(
    page.getByRole("alert").filter({
      hasText: "History policy recovery failed: history_cleanup_offline",
    })
  ).toBeVisible();
  await expect(retry).toBeEnabled();

  await retry.click();
  await page
    .getByRole("button", { name: "Resolve history cleanup as recovered" })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry history policy" })
  ).toHaveCount(0);
});

test("Auto Sync uncertainty keeps its last confirmed value until refresh", async ({
  page,
}) => {
  await page.goto("/settings-recovery.html");
  const autoSync = page.getByRole("switch", { name: "Auto Sync" });

  await autoSync.click();
  await expect(page.getByText("Saving Auto Sync…")).toBeVisible();
  await expect(autoSync).toHaveAttribute("aria-checked", "true");
  await page
    .getByRole("button", { name: "Resolve Auto Sync save as unconfirmed" })
    .click();
  await expect(
    page.getByRole("alert").filter({
      hasText: "Auto Sync Save could not be confirmed",
    })
  ).toBeVisible();
  await expect(autoSync).toBeDisabled();
  await expect(autoSync).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Refresh Auto Sync" }).click();
  await expect(autoSync).toBeEnabled();
  await expect(autoSync).toHaveAttribute("aria-checked", "true");
});

test("a rejected Clip preference keeps the authoritative applied value", async ({
  page,
}) => {
  await page.goto("/settings-recovery.html");
  const retention = page.getByRole("combobox", {
    name: "Keep unpinned history",
  });

  await retention.selectOption("0");
  await expect(page.getByTestId("settings-runtime-actions")).toContainText(
    "save:localRetentionMs"
  );
  await expect(page.getByText("Saving Clip settings…")).toBeVisible();
  await expect(retention).toHaveValue(String(30 * 86400000));
  await page
    .getByRole("button", { name: "Resolve settings save as rejected" })
    .click();

  await expect(
    page.getByRole("alert").filter({ hasText: "retention_rejected" })
  ).toBeVisible();
  await expect(retention).toHaveValue(String(30 * 86400000));
});

test("a late save response cannot replace a newer accepted settings observation", async ({
  page,
}) => {
  await page.goto("/settings-recovery.html");
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  const dark = page.getByRole("button", { name: "Dark", exact: true });

  await dark.click();
  await page
    .getByRole("button", {
      name: "Refresh to authoritative light appearance",
    })
    .click();
  await expect(
    page.getByRole("button", { name: "Light", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", {
      name: "Resolve settings save as stale dark applied",
    })
    .click();
  await expect(
    page.getByRole("button", { name: "Light", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
});

test("Settings headings toggle one panel with Enter and Space", async ({
  page,
}) => {
  await page.goto("/settings-recovery.html");
  const headings = page.getByRole("heading").getByRole("button");
  await expect(headings).toHaveText([
    "General",
    "Appearance",
    "Clipboard History",
    "Connections",
    "Advanced",
  ]);
  await expect(headings.first()).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("switch", { name: "Auto Sync" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Theme" })).toHaveCount(0);

  const appearance = page.getByRole("button", {
    name: "Appearance",
    exact: true,
  });
  await appearance.press("Enter");
  await expect(page.getByRole("group", { name: "Theme" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Auto Sync" })).toHaveCount(0);
  await appearance.press("Space");
  await expect(
    page.getByRole("heading").getByRole("button", { expanded: true })
  ).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Clipboard History", exact: true })
  ).toBeFocused();
});

test("opening a retention issue reveals Clipboard History and focuses its section", async ({
  page,
}) => {
  await page.goto("/settings-recovery.html");
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  const review = page.getByRole("button", { name: "Review issues" });
  await review.click();
  const dialog = page.getByRole("dialog", { name: "Issues and recovery" });
  await dialog
    .getByRole("button", { name: "Close", exact: true })
    .first()
    .click();
  await expect(review).toBeFocused();
  await review.click();
  await dialog
    .getByRole("button", { name: "Open Clipboard History", exact: true })
    .click();
  const history = page.getByRole("button", {
    name: "Clipboard History",
    exact: true,
  });
  await expect(history).toHaveAttribute("aria-expanded", "true");
  await expect(history).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Retry history policy" })
  ).toBeVisible();
});

test("appearance and retention reflect the runtime's applied preferences across sections", async ({
  page,
}) => {
  await page.goto("/settings-recovery.html");
  const retention = page.getByRole("combobox", {
    name: "Keep unpinned history",
  });
  await retention.selectOption(String(7 * 86400000));
  await page
    .getByRole("button", { name: "Apply pending settings save" })
    .click();
  await page
    .getByRole("button", { name: "Clipboard History", exact: true })
    .click();
  await expect(retention).toHaveValue(String(7 * 86400000));
  await retention.selectOption(String(90 * 86400000));
  await page
    .getByRole("button", { name: "Apply pending settings save" })
    .click();
  await page.getByRole("button", { name: "General", exact: true }).click();
  await expect(retention).toHaveValue(String(90 * 86400000));

  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  await page
    .getByRole("button", { name: "Apply pending settings save" })
    .click();
  await expect(
    page.getByRole("button", { name: "Dark", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute(
    "data-clipp-theme",
    "dark"
  );
});

test("rotating with Appearance expanded or every section collapsed preserves the single applied save", async ({
  page,
}) => {
  const portrait = { width: 390, height: 844 };
  const rotation = [
    { width: 844, height: 390 },
    { width: 568, height: 320 },
    portrait,
  ];
  await page.setViewportSize(portrait);
  await page.goto("/settings-recovery.html");
  const appearance = page.getByRole("button", {
    name: "Appearance",
    exact: true,
  });
  const dark = page.getByRole("button", { name: "Dark", exact: true });
  const currentSettings = page.locator(
    'button[data-session-focus="destination:settings"][aria-current="page"]'
  );
  await appearance.click();
  await dark.click();
  await page
    .getByRole("button", { name: "Apply pending settings save" })
    .click();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  for (const expanded of [true, false]) {
    if (!expanded) await appearance.click();
    for (const viewport of rotation) {
      await page.setViewportSize(viewport);
      await expect(currentSettings).toHaveCount(1);
      await expect(appearance).toHaveAttribute(
        "aria-expanded",
        String(expanded)
      );
      if (expanded) await expect(dark).toHaveAttribute("aria-pressed", "true");
      else
        await expect(
          page.getByRole("heading").getByRole("button", { expanded: true })
        ).toHaveCount(0);
      await expect(page.locator("html")).toHaveAttribute(
        "data-clipp-theme",
        "dark"
      );
      await expect(page.getByTestId("settings-runtime-actions")).toHaveText(
        '["save:theme"]'
      );
    }
  }
  await appearance.click();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
});

test("the sidebar Auto Sync shortcut opens General and focuses the switch from another section", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/settings-recovery.html");
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await page.getByRole("button", { name: "Auto Sync On", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Auto Sync" })).toBeFocused();
  await expect(
    page.getByRole("button", { name: "General", exact: true })
  ).toHaveAttribute("aria-expanded", "true");
});
