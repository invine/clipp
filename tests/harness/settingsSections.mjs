/** Navigate via the same accordion buttons and theme choices a user operates. */
export async function openSettingsSection(page, name) {
  const button = page
    .getByRole("heading")
    .getByRole("button", { name, exact: true });
  if ((await button.getAttribute("aria-expanded")) !== "true")
    await button.click();
  return button;
}

export function themeChoice(page, theme) {
  return page
    .getByRole("group", { name: "Theme", exact: true })
    .getByRole("button", {
      name: theme[0].toUpperCase() + theme.slice(1),
      exact: true,
    });
}
