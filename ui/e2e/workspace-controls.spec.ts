import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("returns focus to Search after dismissing the command palette", async ({ page }) => {
  await page.goto("/#/dashboard");
  const search = page.getByRole("button", { name: /^Search / });
  await search.click();
  await expect(page.getByRole("combobox", { name: "Command search" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
});

test("command navigation keeps the run and drops Studio-specific query parameters", async ({ page }) => {
  await page.goto("/#/studio?run=20260704_1300&studioMode=dj&path=demo.wav");
  await page.getByRole("button", { name: /^Search / }).click();
  await page.getByRole("combobox", { name: "Command search" }).fill("Dashboard");
  await page.getByRole("option", { name: "Dashboard Tab" }).click();
  await expect(page).toHaveURL(/#\/dashboard\?run=20260704_1300$/);
});

test("the keyboard-operable contrast preview lives in Theme studio", async ({ page }) => {
  await page.goto("/#/system/environment");
  await page.getByRole("button", { name: "Select UI theme" }).press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("slider")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Workspace setup" }).click();
  const contrast = page.getByRole("slider", { name: "Preview contrast" });
  await expect(contrast).toHaveValue("100");
  await contrast.press("ArrowRight");
  await expect(contrast).toHaveValue("101");
});

test("the Library explorer contains focus only while modal and restores the opener", async ({ page }) => {
  await page.goto("/#/dashboard");
  const launcher = page.getByRole("button", { name: "Browse library roots" });
  await launcher.click();
  const explorer = page.getByRole("dialog", { name: "Library explorer" });
  await expect(explorer.getByRole("button", { name: "Close", exact: true })).toBeFocused();
  await launcher.evaluate((button: HTMLElement) => button.focus());
  await expect(explorer.getByRole("button", { name: "Close", exact: true })).toBeFocused();
  const folder = explorer.getByRole("button", { name: /Open folder / }).first();
  const folderLabel = await folder.getAttribute("aria-label");
  if (!folderLabel) throw new Error("The library fixture did not expose a folder.");
  await folder.click({ button: "right" });
  await explorer.getByRole("menuitem", { name: "Browse", exact: true }).click();
  await expect(explorer.getByRole("navigation", { name: "Current path" }))
    .toContainText(folderLabel.replace("Open folder ", ""));
  await explorer.getByRole("button", { name: "Pin", exact: true }).click();
  await launcher.focus();
  await expect(launcher).toBeFocused();
  await explorer.getByRole("button", { name: "Unpin", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(explorer).toHaveCount(0);
  await expect(launcher).toBeFocused();
});
