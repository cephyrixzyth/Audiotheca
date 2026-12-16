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

test("the navigation shrinks to icons, hides completely and comes back the way it was", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/studio");
  const rail = page.getByRole("complementary", { name: "Workspace navigation" });
  const edge = page.getByRole("button", { name: "Show icons only" });
  await expect(rail).toBeVisible();
  const { y: edgeTop } = (await edge.boundingBox())!;

  await edge.click();
  const expand = page.getByRole("button", { name: "Show navigation labels" });
  await expect(expand).toBeVisible();
  // The toggle stays level instead of dropping below the logo.
  expect((await expand.boundingBox())!.y).toBeCloseTo(edgeTop, 0);
  // The rail narrows with a transition, so wait for it to settle.
  await expect.poll(async () => (await rail.boundingBox())!.width).toBeLessThan(80);

  await page.getByRole("button", { name: "Hide navigation" }).click();
  await expect(rail).toBeHidden();
  await expect(expand).toHaveCount(0);
  const content = page.locator(".workspace-main-column");
  expect((await content.boundingBox())!.x).toBe(0);

  await page.reload();
  // Wait for the app itself (not just an empty page) before using its shortcut.
  await expect(page.getByRole("button", { name: "Show navigation" })).toBeVisible();
  await expect(rail).toBeHidden();
  await page.keyboard.press("Control+Shift+Backslash");
  await expect(rail).toBeVisible();
  await expect(page.getByRole("button", { name: "Show navigation labels" })).toBeVisible();

  await page.keyboard.press("Control+Backslash");
  await expect(page.getByRole("button", { name: "Show icons only" })).toBeVisible();
  await page.getByRole("button", { name: /^Search / }).click();
  await page.getByRole("combobox", { name: "Command search" }).fill("Hide or show the navigation");
  await page.getByRole("option", { name: /Hide or show the navigation/ }).click();
  await expect(rail).toBeHidden();
});
