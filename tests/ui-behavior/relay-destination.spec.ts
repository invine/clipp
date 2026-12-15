import { expect, test } from "@playwright/test";

test("each compact header keeps its visible buttons at one height and aligned", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/relay-address.html");

  for (const target of [40, 52]) {
    await page.evaluate((size) => {
      document.documentElement.style.setProperty(
        "--clipp-target-min",
        `${size}px`
      );
    }, target);
    for (const destination of ["History", "Devices", "Settings", "Relays"]) {
      await page
        .getByRole("navigation", { name: "Clipp destinations" })
        .getByRole("button", { name: destination })
        .click();
      const positions = await page
        .locator("header.workspace-topbar button:visible")
        .evaluateAll((buttons) =>
          buttons.map((button) => {
            const { height, top } = button.getBoundingClientRect();
            const header = button.closest("header")!;
            const headerCenter =
              header.getBoundingClientRect().top + header.clientHeight / 2;
            return { height, centerOffset: top + height / 2 - headerCenter };
          })
        );
      expect(positions.length).toBeGreaterThan(0);
      for (const { height, centerOffset } of positions) {
        expect(
          height,
          `${destination} button height at ${target}px`
        ).toBeCloseTo(positions[0].height, 1);
        expect(
          centerOffset,
          `${destination} button center at ${target}px`
        ).toBeCloseTo(0, 1);
      }
      if (destination === "Relays") {
        const faceHeight = await page
          .locator("header .relay-header-add .header-action-face")
          .evaluate((face) => face.getBoundingClientRect().height);
        expect(faceHeight).toBe(38);
      }
    }
  }
});

test("History, Devices, Settings, and Relays share one header height at each viewport", async ({
  page,
}) => {
  for (const width of [390, 768, 1440]) {
    for (const target of [40, 52]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/relay-address.html");
      await page.evaluate((size) => {
        document.documentElement.style.setProperty(
          "--clipp-target-min",
          `${size}px`
        );
      }, target);
      const heights: number[] = [];
      for (const destination of ["History", "Devices", "Settings", "Relays"]) {
        const nav = page.getByRole("navigation", {
          name: "Clipp destinations",
        });

        await nav.getByRole("button", { name: destination }).click();
        const height = await page
          .locator("header.workspace-topbar")
          .evaluate((header) => header.getBoundingClientRect().height);
        heights.push(height);
      }
      for (const height of heights)
        expect(height, `${width}px viewport, ${target}px target`).toBeCloseTo(
          heights[0],
          1
        );
    }
  }
});

test("the Clipp mark and leading header content align across destinations", async ({
  page,
}) => {
  for (const width of [320, 390, 768, 1100, 1101, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/relay-address.html");
    for (const target of [40, 52]) {
      await page.evaluate((size) => {
        document.documentElement.style.setProperty(
          "--clipp-target-min",
          `${size}px`
        );
      }, target);
      const positions: {
        destination: string;
        icon: number;
        content: number;
      }[] = [];
      for (const destination of ["History", "Devices", "Settings", "Relays"]) {
        const nav = page.getByRole("navigation", {
          name: "Clipp destinations",
        });

        await nav.getByRole("button", { name: destination }).click();
        const position = await page.evaluate((desktop) => {
          const icon = document.querySelector(
            desktop
              ? ".workspace-brand .app-logo img"
              : "header .workspace-header-mark"
          )!;
          const content = document.querySelector(
            "header .workspace-current-title, header .search-field"
          )!;
          return {
            icon: icon.getBoundingClientRect().left,
            content: content.getBoundingClientRect().left,
          };
        }, width > 700);
        positions.push({ destination, ...position });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth
          ),
          `${width}px ${destination} overflow`
        ).toBe(true);
      }
      for (const position of positions) {
        expect(
          position.icon,
          `${width}px ${target}px target ${position.destination} icon`
        ).toBeCloseTo(positions[0].icon, 1);
        expect(
          position.content,
          `${width}px ${target}px target ${position.destination} header content`
        ).toBeCloseTo(positions[0].content, 1);
      }
    }
  }
});

test("a recovery notice leaves portrait navigation reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings-recovery.html");
  const notice = page
    .getByRole("status")
    .filter({ hasText: "Clipp needs attention" });
  await expect(notice).toBeVisible();
  const navigation = page.getByRole("navigation", {
    name: "Clipp destinations",
  });
  const hit = await navigation.getByRole("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const box = button.getBoundingClientRect();
      return button.contains(
        document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      );
    })
  );
  expect(hit).toEqual([true, true, true, true]);
  const message = await notice.boundingBox();
  const bar = await navigation.boundingBox();
  expect(message!.y + message!.height).toBeLessThanOrEqual(bar!.y);
});

test("navigation moves between the bottom bar and sidebar in the same session", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings-recovery.html");
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  const preference = page.getByRole("combobox", {
    name: "Clip Sharing Lifetime",
  });
  await preference.focus();
  const value = await preference.inputValue();
  const nav = page.getByRole("navigation", { name: "Clipp destinations" });
  for (const viewport of [
    { width: 844, height: 390 },
    { width: 568, height: 320 },
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const sidebar = viewport.width > viewport.height;
    const brand = page.getByRole("banner").getByRole("img", { name: "Clipp" });
    if (sidebar) await expect(brand).toBeHidden();
    else await expect(brand).toBeVisible();
    const bounds = await nav.boundingBox();
    const header = await page.getByRole("banner").boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    if (sidebar)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(header!.x + 1);
    else expect(bounds!.y).toBeGreaterThan(header!.y + header!.height);
    await expect(nav.getByRole("button", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(preference).toHaveValue(value);
    await expect(preference).toBeFocused();
    await expect(page.getByTestId("settings-runtime-actions")).toHaveText("[]");
    await preference.scrollIntoViewIfNeeded();
    await expect(preference).toBeInViewport({ ratio: 0.99 });
    const lastAction = page.getByRole("button", {
      name: "Clear all local history",
    });
    await lastAction.scrollIntoViewIfNeeded();
    await expect(lastAction).toBeInViewport({ ratio: 1 });
    if (!sidebar) {
      const lastBox = await lastAction.boundingBox();
      expect(lastBox!.y + lastBox!.height).toBeLessThanOrEqual(bounds!.y);
    }
  }
});

for (const width of [1440, 768, 390]) {
  test(`Relays is a dedicated destination at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/relay-address.html");
    const nav = page.getByRole("navigation", { name: "Clipp destinations" });

    await nav.getByRole("button", { name: "Settings" }).click();
    await expect(
      page.getByRole("heading", { name: "Managed relays" })
    ).toHaveCount(0);

    await nav.getByRole("button", { name: "Relays" }).click();
    await expect(
      page.getByRole("heading", { name: "Relays", exact: true })
    ).toBeVisible();
    if (width === 1440) {
      await expect(nav).toBeVisible();
      await expect(nav.getByRole("button", { name: "Relays" })).toHaveAttribute(
        "aria-current",
        "page"
      );
    }
    await expect(
      page.getByRole("heading", { name: "Configured relays" })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add relay" }).first()
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true);
  });
}

test("a legacy relay settings handoff opens Relays", async ({ page }) => {
  await page.goto("/relay-address.html");

  await page
    .getByRole("navigation", { name: "Clipp destinations" })
    .getByRole("button", { name: "Settings" })
    .click();
  await page.getByRole("button", { name: "Open legacy relay handoff" }).click();
  await expect(
    page.getByRole("heading", { name: "Configured relays" })
  ).toBeVisible();
});

test("returning to a suspended relay editor restores focus to its actions menu", async ({
  page,
}) => {
  await page.goto("/relay-address.html?managed");
  await page.getByRole("button", { name: "Relay A actions" }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("retained draft");
  await page
    .getByRole("button", { name: "Open Requests notification" })
    .evaluate((button: HTMLButtonElement) => button.click());
  await page.getByRole("button", { name: "Back to previous task" }).click();
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue(
    "retained draft"
  );
  await page.getByRole("button", { name: "Close relay editor" }).click();
  await expect(
    page.getByRole("button", { name: "Relay A actions" })
  ).toBeFocused();
});

test("relay action remains available after notification interruption", async ({
  page,
}) => {
  await page.goto("/relay-address.html?managed");
  await page.getByRole("button", { name: "Relay A actions" }).click();
  await page
    .locator(".device-action-popover")
    .getByRole("button", { name: "Log in" })
    .click();
  await expect(page.getByRole("button", { name: "Log in" })).toBeDisabled();
  await page
    .getByRole("button", { name: "Open Requests notification" })
    .click();
  await page.getByRole("button", { name: "Back to previous task" }).click();
  await expect(page.getByRole("button", { name: "Log in" })).toBeDisabled();
  await page.getByRole("button", { name: "Reject relay login" }).click();
  await expect(page.getByRole("button", { name: "Log in" })).toBeEnabled();
  await expect(page.locator(".managed-relay-item")).not.toContainText(
    "Login could not be confirmed"
  );
});

test("relay overview reports empty and observed attention states", async ({
  page,
}) => {
  await page.goto("/relay-address.html");
  await expect(
    page.getByRole("status", { name: "Relay status" })
  ).toContainText("No relays configured");
  await page.goto("/relay-address.html?managed");
  const overview = page.getByRole("status", { name: "Relay status" });
  await expect(overview).toContainText("1 configured");
  await expect(overview).not.toContainText("ready");
  await expect(overview).toContainText("1 needs attention");
});

for (const theme of ["light", "dark"] as const) {
  test(`mixed relay observations update in ${theme} theme`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto("/relay-address.html?managed&summary");
    const overview = page.getByRole("status", { name: "Relay status" });
    await expect(overview).toContainText("4 configured");
    await expect(overview).toContainText("1 ready");
    await expect(overview).toContainText("1 connecting or retrying");
    await expect(overview).toContainText("1 needs attention");
    await expect(overview).toContainText("1 unknown");
    await page
      .getByRole("button", { name: "Update relay observations" })
      .click();
    await expect(overview).toContainText("2 ready");
    await expect(overview).not.toContainText("connecting or retrying");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true);
  });
}

test("legacy address overview distinguishes unreported and disconnected observations", async ({
  page,
}) => {
  await page.goto("/relay-address.html?summary");
  const overview = page.getByRole("status", { name: "Relay status" });
  await expect(overview).toContainText("3 configured");
  await expect(overview).toContainText("1 connected");
  await expect(overview).toContainText("1 needs attention");
  await expect(overview).toContainText("1 unknown");
  await page.getByRole("button", { name: "Update relay observations" }).click();
  await expect(overview).toContainText("2 connected");
  await expect(overview).not.toContainText("needs attention");
});

for (const width of [1440, 768, 390]) {
  test(`relay cards and header use available workspace at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/relay-address.html?managed&summary");
    const geometry = await page.evaluate(() => {
      const bounds = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      const main = bounds("main");
      const overview = bounds('[aria-label="Relay status"]');
      const list = bounds('[aria-labelledby="configured-relays-heading"]');
      const header = bounds("header.workspace-topbar");
      const add = bounds('[data-session-focus="relay:add"]');
      return {
        mainWidth: main.width,
        overviewWidth: overview.width,
        listWidth: list.width,
        overviewLeft: overview.left,
        listLeft: list.left,
        headerRight: header.right,
        addRight: add.right,
      };
    });
    expect(geometry.overviewWidth).toBeGreaterThan(geometry.mainWidth * 0.8);
    expect(Math.abs(geometry.overviewWidth - geometry.listWidth)).toBeLessThan(
      2
    );
    expect(Math.abs(geometry.overviewLeft - geometry.listLeft)).toBeLessThan(2);
    expect(geometry.headerRight - geometry.addRight).toBeLessThan(40);
  });
}

test("relay row exposes its actions through a keyboard-operable disclosure", async ({
  page,
}) => {
  await page.goto("/relay-address.html?managed");
  const row = page
    .locator(".managed-relay-item")
    .filter({ hasText: "Relay A" });
  const disclosure = row.locator("summary");
  await expect(disclosure).toBeVisible();
  await expect(disclosure).toHaveAccessibleName(/actions/);
  await expect(row.getByRole("button", { name: "Log in" })).toBeVisible();
  await disclosure.focus();
  await page.keyboard.press("Enter");
  await expect(row.locator("details")).toHaveAttribute("open", "");
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(
    row
      .locator(".device-action-popover")
      .getByRole("button", { name: "Log in" })
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row.locator("details")).not.toHaveAttribute("open", "");
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(disclosure).toBeFocused();
});

test("login-needed relay offers a direct login action", async ({ page }) => {
  await page.goto("/relay-address.html?managed");
  const item = page
    .locator(".managed-relay-item")
    .filter({ hasText: "Relay A" });
  await item.getByRole("button", { name: "Log in" }).click();
  await expect(item.getByRole("button", { name: "Log in" })).toBeDisabled();
  await page.getByRole("button", { name: "Reject relay login" }).click();
  await expect(item.getByRole("button", { name: "Log in" })).toBeEnabled();
  await expect(item).not.toContainText("Login could not be confirmed");
});

for (const width of [1440, 768, 390]) {
  test(`long relay identity and secondary actions remain usable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/relay-address.html?managed&long");
    const row = page
      .locator(".managed-relay-item")
      .filter({ hasText: "Long relay name identifying" });
    await expect(
      row.getByText(
        "Long relay name identifying the correct office and device across a narrow screen"
      )
    ).toBeVisible();
    await expect(
      row
        .getByText(
          "https://long-relay-identity.example.com/very/long/path/that/must/remain/visible/to/the/user/for/identification"
        )
        .first()
    ).toBeVisible();
    const address = row.locator(".relay-address");
    await expect(address).toHaveAttribute(
      "title",
      "https://long-relay-identity.example.com/very/long/path/that/must/remain/visible/to/the/user/for/identification"
    );
    expect(
      await address.evaluate(
        (element) =>
          element.scrollWidth > element.clientWidth &&
          getComputedStyle(element).textOverflow === "ellipsis"
      )
    ).toBe(true);
    await row.locator("summary").click();
    await expect(
      row
        .locator(".device-action-popover")
        .getByRole("button", { name: "Log in" })
    ).toBeVisible();
    await expect(
      row.getByRole("button", { name: "Edit", exact: true })
    ).toBeVisible();
    await expect(row.getByRole("button", { name: "Remove" })).toBeVisible();
    await row.getByRole("button", { name: "Manage account" }).click();
    await expect(page.getByTestId("relay-workspace-effects")).toHaveText(
      "account:relay-a"
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true);
  });
}

test("relay recovery routes back to the Relays destination", async ({
  page,
}) => {
  await page.goto("/relay-address.html?managed");
  const nav = page.getByRole("navigation", { name: "Clipp destinations" });

  await nav.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Open relay settings" }).click();
  await expect(
    page.getByRole("heading", { name: "Configured relays" })
  ).toBeVisible();
});

test("empty relay state is centered and offers setup for both relay surfaces", async ({
  page,
}) => {
  for (const query of ["", "?managed&empty"]) {
    await page.goto(`/relay-address.html${query}`);
    const prompt = page.locator(".relay-empty-prompt");
    await expect(
      prompt.getByRole("heading", { name: "No relays configured" })
    ).toBeVisible();
    await expect(prompt).toContainText(
      "Add a relay to help your devices connect"
    );
    expect(
      await prompt.evaluate((element) => {
        const style = getComputedStyle(element);
        return style.textAlign === "center" && style.borderStyle === "none";
      })
    ).toBe(true);
    await prompt.getByRole("button", { name: "+ Add relay" }).click();
    if (query)
      await expect(page.getByRole("textbox", { name: "Name" })).toBeVisible();
    else
      await expect(
        page.getByRole("textbox", { name: "New relay address" })
      ).toBeVisible();
  }
});

test("Add relay retains an explicit draft across dismissal, resize and interruption", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/relay-address.html?managed&empty");
  const add = page.getByRole("button", { name: "Add relay", exact: true });
  const dialog = page.getByRole("dialog", { name: "Add relay" });
  const name = dialog.getByLabel("Name (optional)");
  const type = dialog.getByLabel("Type");
  const url = dialog.getByLabel("HTTPS discovery URL");
  const peerId = dialog.getByLabel("Peer ID", { exact: true });
  const addresses = dialog.getByLabel("Complete multiaddrs, one per line");
  const addressText = explicitAddresses.join("\n");

  await add.click();
  await expect(name).toBeFocused();
  await name.fill("Office relay");
  await url.fill("https://office.example/v1/relay");
  await type.selectOption("explicit");
  await expect(name).toHaveValue("Office relay");
  await expect(addresses).toHaveValue("");
  await expect(peerId).toHaveValue("");
  await expect(addresses).toHaveAccessibleDescription(
    "Each address must end with /p2p/ followed by the Peer ID above."
  );
  expect((await addresses.boundingBox())!.height).toBeGreaterThanOrEqual(80);
  await peerId.fill(explicitPeerId);
  await addresses.fill(addressText);

  await page.setViewportSize({ width: 390, height: 520 });
  await addresses.press("Escape");
  await expect(add).toBeFocused();
  await add.press("Enter");
  await expect(type).toHaveValue("explicit");
  await expect(peerId).toHaveValue(explicitPeerId);
  await expect(addresses).toHaveValue(addressText);
  await page
    .getByRole("button", { name: "Open Requests notification" })
    .evaluate((button: HTMLButtonElement) => button.click());
  await page.getByRole("button", { name: "Back to previous task" }).click();
  await expect(type).toHaveValue("explicit");
  await expect(peerId).toHaveValue(explicitPeerId);
  await expect(addresses).toHaveValue(addressText);

  await dialog.getByRole("button", { name: "Discard draft" }).click();
  await add.click();
  await expect(name).toHaveValue("");
  await expect(type).toHaveValue("managed");
  await expect(url).toHaveValue("");
});

test("authenticated discovery returns focus to each opener and preserves its draft across widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1101, height: 800 });
  await page.goto("/relay-address.html?managed&empty");
  const headerAdd = page.getByRole("button", {
    name: "Add relay",
    exact: true,
  });
  const emptyAdd = page.getByRole("button", {
    name: "+ Add relay",
    exact: true,
  });
  const dialog = page.getByRole("dialog", { name: "Add relay" });
  const close = dialog.getByRole("button", { name: "Close relay editor" });
  const discard = dialog.getByRole("button", { name: "Discard draft" });
  const name = dialog.getByRole("textbox", { name: "Name (optional)" });
  const url = dialog.getByRole("textbox", { name: "HTTPS discovery URL" });

  await emptyAdd.click();
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("");
  await expect(url).toHaveValue("");
  const type = dialog.getByLabel("Type");
  await expect(type).toHaveValue("managed");
  for (const field of [name, type, url])
    expect((await field.boundingBox())!.height).toBeGreaterThanOrEqual(42);
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(discard).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();

  await name.fill("Office relay");
  await url.fill("https://office.example/v1/relay");
  await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(478);
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(1100);
  await page.setViewportSize({ width: 390, height: 315 });
  await discard.scrollIntoViewIfNeeded();
  await expect(discard).toBeInViewport();
  await close.click();
  await expect(emptyAdd).toBeFocused();

  await headerAdd.press("Enter");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("Office relay");
  await expect(url).toHaveValue("https://office.example/v1/relay");
  await url.press("Escape");
  await expect(headerAdd).toBeFocused();
  await headerAdd.click();
  await expect(url).toHaveValue("https://office.example/v1/relay");
  await discard.click();
  await headerAdd.click();
  await expect(name).toHaveValue("");
  await expect(url).toHaveValue("");
});

test("authenticated discovery rejects the invalid endpoint, then saves once on correction", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/relay-address.html?managed&empty&controlled");
  const add = page.getByRole("button", { name: "Add relay", exact: true });
  const dialog = page.getByRole("dialog", { name: "Add relay" });
  const url = dialog.getByRole("textbox", { name: "HTTPS discovery URL" });
  const name = dialog.getByRole("textbox", { name: "Name (optional)" });
  const save = dialog.getByRole("button", { name: "Save" });
  const discard = dialog.getByRole("button", { name: "Discard draft" });
  const mutations = page.getByTestId("relay-mutations");
  const completeMutation = page.getByText("Complete relay mutation", {
    exact: true,
  });

  await add.click();
  await expect(name).toHaveValue("");
  await expect(url).toHaveValue("");
  await expect(mutations).toHaveText("[]");
  const badEndpoint = "http://relay.example.com/relay";
  await url.fill(badEndpoint);
  await url.press("Enter");
  await expect(save).toBeDisabled();
  await expect(discard).toBeDisabled();
  await url.press("Enter");
  await save.press("Enter");
  await expect
    .poll(async () => JSON.parse((await mutations.textContent()) ?? "[]"))
    .toEqual([
      {
        type: "add",
        configuration: {
          key: expect.any(String),
          kind: "managed",
          name: "",
          discoveryUrl: badEndpoint,
        },
      },
    ]);
  await completeMutation.evaluate((element: HTMLButtonElement) =>
    element.click()
  );
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("Could not save this relay.");
  await expect(alert).toContainText("exact HTTPS /v1/relay endpoint");
  await expect(url).toHaveValue(badEndpoint);
  expect((await alert.boundingBox())?.y).toBeLessThan(
    (await save.boundingBox())!.y
  );

  const endpoint = "https://relay.example.com/v1/relay";
  await url.fill(endpoint);
  await url.press("Enter");
  await expect(save).toBeDisabled();
  await completeMutation.evaluate((element: HTMLButtonElement) =>
    element.click()
  );
  await expect(dialog).toBeHidden();
  await expect(page.getByText(endpoint, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Connecting", { exact: true })).toBeVisible();

  await add.click();
  await name.fill("Office relay");
  await url.fill("https://office.example.com/v1/relay");
  await save.click();
  await expect(save).toBeDisabled();
  await completeMutation.evaluate((element: HTMLButtonElement) =>
    element.click()
  );
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Office relay", { exact: true })).toBeVisible();
  const requested = JSON.parse((await mutations.textContent()) ?? "[]");
  expect(requested.map(({ type }: { type: string }) => type)).toEqual([
    "add",
    "add",
    "add",
  ]);
  expect(requested[1].configuration).toMatchObject({
    name: "",
    discoveryUrl: endpoint,
  });
});

const explicitPeerId = "12D3KooWGVgpvsG4YReZDibWrpQvVVWxh2njEoR4dvrmHPp3tDex";
const explicitAddresses = [
  `/ip4/192.0.2.1/tcp/4001/p2p/${explicitPeerId}`,
  `/dns4/relay.example.com/tcp/443/wss/p2p/${explicitPeerId}`,
];

test("a persisted partial Add retains later edits and reopens against the assigned relay", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 530 });
  await page.goto("/relay-address.html?managed&empty&controlled");
  const add = page.getByRole("button", { name: "Add relay", exact: true });
  const dialog = page.getByRole("dialog", { name: "Add relay" });
  const name = dialog.getByLabel("Name (optional)");
  const save = dialog.getByRole("button", { name: "Save" });
  const mutations = page.getByTestId("relay-mutations");

  await add.click();
  await name.fill("Office relay");
  await dialog.getByLabel("Type").selectOption("explicit");
  await dialog.getByLabel("Peer ID", { exact: true }).fill(explicitPeerId);
  await dialog
    .getByLabel("Complete multiaddrs, one per line")
    .fill(explicitAddresses[0]);
  await save.click();
  await expect(save).toBeDisabled();
  await name.fill("Updated office relay");
  await page
    .getByRole("button", { name: "Persist partial relay mutation" })
    .evaluate((button: HTMLButtonElement) => button.click());
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("The relay configuration was saved");
  await expect(alert).toContainText("Relay setup timed out.");
  await expect(name).toHaveValue("Updated office relay");

  await dialog.getByRole("button", { name: "Close relay editor" }).click();
  const rows = page.locator(".managed-relay-item");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Office relay");
  await add.click();
  await expect(name).toHaveValue("Updated office relay");
  await expect(alert).toContainText("Relay setup timed out.");
  await save.click();
  const requested = JSON.parse((await mutations.textContent()) ?? "[]");
  expect(requested).toEqual([
    {
      type: "add",
      configuration: {
        key: expect.any(String),
        kind: "explicit",
        name: "Office relay",
        peerId: explicitPeerId,
        addresses: [explicitAddresses[0]],
      },
    },
    {
      type: "edit",
      key: requested[0].configuration.key,
      fields: { name: "Updated office relay" },
    },
  ]);
  await page
    .getByRole("button", { name: "Complete relay mutation" })
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(dialog).toBeHidden();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Updated office relay");
});

for (const persisted of [true, false]) {
  test(`an uncertain Add refreshes before retry when the relay was ${persisted ? "saved" : "absent"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 490 });
    await page.goto("/relay-address.html?managed&empty&controlled");
    const add = page.getByRole("button", { name: "Add relay", exact: true });
    const dialog = page.getByRole("dialog", { name: "Add relay" });
    const name = dialog.getByLabel("Name (optional)");
    const url = dialog.getByLabel("HTTPS discovery URL");
    const save = dialog.getByRole("button", { name: "Save" });
    const refresh = dialog.getByRole("button", {
      name: "Refresh relay configuration",
    });
    const alert = dialog.getByRole("alert");
    const mutations = page.getByTestId("relay-mutations");
    const rows = page.locator(".managed-relay-item");

    await add.click();
    await name.fill("Office relay");
    await url.fill("https://office.example/v1/relay");
    await url.press("Enter");
    await page
      .getByRole("button", {
        name: persisted
          ? "Persist unconfirmed relay mutation"
          : "Fail to confirm unwritten relay mutation",
      })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(alert).toContainText("The relay change was not confirmed");
    await expect(save).toBeDisabled();
    await url.press("Enter");
    const initial = JSON.parse((await mutations.textContent()) ?? "[]");
    expect(initial).toHaveLength(1);

    await refresh.click();
    await expect(refresh).toBeDisabled();
    await page
      .getByRole("button", { name: "Fail relay refresh" })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(alert).toContainText("Your draft is retained");
    await expect(save).toBeDisabled();
    await expect(url).toHaveValue("https://office.example/v1/relay");
    await name.fill("Reviewed office relay");

    await refresh.click();
    await page
      .getByRole("button", { name: "Complete relay refresh" })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(alert).toContainText(
      persisted ? "Your relay was found" : "No saved relay was found"
    );
    await expect(name).toHaveValue("Reviewed office relay");
    await expect(url).toHaveValue("https://office.example/v1/relay");
    await expect(save).toBeEnabled();
    await save.click();

    const requested = JSON.parse((await mutations.textContent()) ?? "[]");
    expect(requested).toEqual([
      initial[0],
      persisted
        ? {
            type: "edit",
            key: initial[0].configuration.key,
            fields: {
              name: "Reviewed office relay",
            },
          }
        : {
            type: "add",
            configuration: {
              ...initial[0].configuration,
              name: "Reviewed office relay",
            },
          },
    ]);
    await page
      .getByRole("button", { name: "Complete relay mutation" })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(dialog).toBeHidden();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Reviewed office relay");
  });
}

test("a dismissed Add's late save does not change another relay draft", async ({
  page,
}) => {
  await page.goto("/relay-address.html?managed&empty&controlled");
  const add = page.getByRole("button", { name: "Add relay", exact: true });
  const dialog = page.getByRole("dialog", { name: "Add relay" });
  await add.click();
  await dialog.getByLabel("Name (optional)").fill("Office relay");
  await dialog
    .getByLabel("HTTPS discovery URL")
    .fill("https://office.example/v1/relay");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page
    .getByRole("button", {
      name: "Persist relay mutation and hold the response",
    })
    .evaluate((button: HTMLButtonElement) => button.click());
  await dialog.getByRole("button", { name: "Close relay editor" }).click();
  await page
    .getByRole("button", { name: "Observe a newly configured relay" })
    .click();
  await page.getByRole("button", { name: "Observed relay actions" }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Relay configuration" });
  const name = edit.getByLabel("Name", { exact: true });
  await name.fill("Working draft for observed relay");
  await page
    .getByRole("button", { name: "Deliver held relay mutation response" })
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(name).toHaveValue("Working draft for observed relay");
  await expect(edit.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect(edit.getByRole("alert")).toHaveCount(0);

  await edit.getByRole("button", { name: "Close relay editor" }).click();
  await expect(page.locator(".managed-relay-item")).toHaveCount(2);
  await add.click();
  await expect(dialog.getByLabel("Name (optional)")).toHaveValue(
    "Office relay"
  );
  await expect(dialog.getByRole("alert")).toContainText(
    "Relay setup timed out."
  );
});

test("Enter adds a line and Save adds both complete addresses for one Peer ID", async ({
  page,
}) => {
  await page.goto("/relay-address.html?managed&empty&controlled");
  await page.getByRole("button", { name: "Add relay", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add relay" });
  await dialog.getByLabel("Name (optional)").fill("Office relay");
  await dialog.getByLabel("Type").selectOption("explicit");
  await dialog.getByLabel("Peer ID", { exact: true }).fill(explicitPeerId);
  const addresses = dialog.getByLabel("Complete multiaddrs, one per line");
  const mutations = page.getByTestId("relay-mutations");
  await addresses.fill(explicitAddresses[0]);
  await addresses.press("End");
  await addresses.press("Enter");
  await expect(addresses).toHaveValue(explicitAddresses[0] + "\n");
  await expect(mutations).toHaveText("[]");
  await page.keyboard.insertText(explicitAddresses[1]);
  await expect(addresses).toHaveValue(explicitAddresses.join("\n"));

  const save = dialog.getByRole("button", { name: "Save" });
  await save.click();
  await expect(save).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "Discard draft" })
  ).toBeDisabled();
  await dialog.getByLabel("Peer ID", { exact: true }).press("Enter");
  expect(JSON.parse((await mutations.textContent()) ?? "[]")).toEqual([
    {
      type: "add",
      configuration: {
        key: expect.any(String),
        name: "Office relay",
        kind: "explicit",
        peerId: explicitPeerId,
        addresses: explicitAddresses,
      },
    },
  ]);
  await page
    .getByRole("button", { name: "Complete relay mutation" })
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(dialog).toBeHidden();
  const rows = page.locator(".managed-relay-item");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Office relay");
  await expect(rows).toContainText(explicitPeerId);
  await expect(rows).toContainText("Connecting");
});

test("a rejected explicit address stays in its raw multiline draft for correction", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await page.goto("/relay-address.html?managed&empty&controlled");
  await page.getByRole("button", { name: "Add relay", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add relay" });
  await dialog.getByLabel("Type").selectOption("explicit");
  await dialog.getByLabel("Peer ID", { exact: true }).fill(explicitPeerId);
  const input = dialog.getByLabel("Complete multiaddrs, one per line");
  const rawDraft = `${explicitAddresses[0]}\n\n  /ip4/192.0.2.2/tcp/4001  `;
  await input.fill(rawDraft);
  const save = dialog.getByRole("button", { name: "Save" });
  await save.click();
  await page
    .getByRole("button", { name: "Complete relay mutation" })
    .evaluate((button: HTMLButtonElement) => button.click());
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText(
    "Explicit relay requires a complete dialable address naming its Peer ID"
  );
  await expect(input).toHaveValue(rawDraft);
  await expect(save).toBeEnabled();
  const hint = dialog.getByText("Each address must end with", { exact: false });
  expect((await hint.boundingBox())!.y).toBeLessThan(
    (await alert.boundingBox())!.y
  );
  expect((await alert.boundingBox())!.y).toBeLessThan(
    (await save.boundingBox())!.y
  );
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
  await expect(
    dialog.getByRole("button", { name: "Discard draft" })
  ).toBeInViewport();
});

for (const outcome of ["applied", "partial", "refresh"]) {
  test(`a late ${outcome} Add response preserves a newer edit on the same relay`, async ({
    page,
  }) => {
    await page.goto("/relay-address.html?managed&empty&controlled");
    const add = page.getByRole("button", { name: "Add relay", exact: true });
    const dialog = page.getByRole("dialog", { name: "Add relay" });
    const name = dialog.getByLabel("Name (optional)");
    const url = dialog.getByLabel("HTTPS discovery URL");
    const mutations = page.getByTestId("relay-mutations");
    const rows = page.locator(".managed-relay-item");
    const clickAdapter = (name: string) =>
      page
        .getByRole("button", { name, exact: true })
        .evaluate((button: HTMLButtonElement) => button.click());

    await add.click();
    await name.fill("Office relay");
    await url.fill("https://office.example/v1/relay");
    await dialog.getByRole("button", { name: "Save" }).click();
    await name.fill("Later Add name");
    await url.fill("https://updated.example/v1/relay");
    if (outcome === "refresh") {
      await clickAdapter("Persist unconfirmed relay mutation");
      await dialog
        .getByRole("button", { name: "Refresh relay configuration" })
        .click();
      await clickAdapter("Publish refreshed relay inventory");
    } else {
      await clickAdapter(
        outcome === "applied"
          ? "Persist successful relay mutation and hold the response"
          : "Persist relay mutation and hold the response"
      );
    }
    await dialog.getByRole("button", { name: "Close relay editor" }).click();
    await page.getByRole("button", { name: "Office relay actions" }).click();
    await rows.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Relay configuration" });
    const newerName = editor.getByLabel("Name", { exact: true });
    await newerName.fill("Newer inventory name");
    await clickAdapter(
      outcome === "refresh"
        ? "Complete relay refresh"
        : "Deliver held relay mutation response"
    );

    await expect(newerName).toHaveValue("Newer inventory name");
    await expect(editor.getByLabel("HTTPS discovery URL")).toHaveValue(
      "https://updated.example/v1/relay"
    );
    await expect(editor.getByRole("alert")).toHaveCount(0);
    if (outcome === "partial") {
      await editor.getByRole("button", { name: "Close relay editor" }).click();
      await add.click();
      await expect(name).toHaveValue("Newer inventory name");
      await expect(url).toHaveValue("https://updated.example/v1/relay");
      await dialog.getByRole("button", { name: "Save" }).click();
    } else await editor.getByRole("button", { name: "Save" }).click();
    const requested = JSON.parse((await mutations.textContent()) ?? "[]");
    expect(requested).toHaveLength(2);
    expect(requested[1]).toEqual({
      type: "edit",
      key: requested[0].configuration.key,
      fields: {
        name: "Newer inventory name",
        discoveryUrl: "https://updated.example/v1/relay",
      },
    });
    await clickAdapter("Complete relay mutation");
    await expect(editor).toBeHidden();
    await expect(dialog).toBeHidden();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Newer inventory name");
    await expect(rows).toContainText("https://updated.example/v1/relay");
    await add.click();
    await expect(name).toHaveValue("");
  });
}

test("notification Back restores an Add draft consolidated into the saved relay's editor", async ({
  page,
}) => {
  await page.goto("/relay-address.html?managed&empty&controlled");
  const add = page.getByRole("button", { name: "Add relay", exact: true });
  const dialog = page.getByRole("dialog", { name: "Add relay" });
  const name = dialog.getByLabel("Name (optional)");
  const url = dialog.getByLabel("HTTPS discovery URL");
  const clickAdapter = (name: string) =>
    page
      .getByRole("button", { name, exact: true })
      .evaluate((button: HTMLButtonElement) => button.click());

  await add.click();
  await name.fill("Office relay");
  await url.fill("https://office.example/v1/relay");
  await dialog.getByRole("button", { name: "Save" }).click();
  await url.fill("https://updated.example/v1/relay");
  await clickAdapter("Persist relay mutation and hold the response");
  await dialog.getByRole("button", { name: "Close relay editor" }).click();
  await page.getByRole("button", { name: "Office relay actions" }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Relay configuration" });
  await editor.getByLabel("Name", { exact: true }).fill("Newer inventory name");
  await editor.getByRole("button", { name: "Close relay editor" }).click();

  await add.click();
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  await clickAdapter("Open Requests notification");
  await clickAdapter("Deliver held relay mutation response");
  await page.getByRole("button", { name: "Back to previous task" }).click();
  await expect(name).toHaveValue("Newer inventory name");
  await expect(url).toHaveValue("https://updated.example/v1/relay");
  await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();

  await dialog.getByRole("button", { name: "Close relay editor" }).click();
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();
  await expect(page.locator(".managed-relay-item")).toHaveCount(1);
});
