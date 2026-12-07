import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

const layoutMenu = (page: import("@playwright/test").Page) => page.getByRole("button", { name: "Studio layout" });

test("switches layout presets and keeps the choice", async ({ page }) => {
  await expect(layoutMenu(page)).toHaveText(/Standard/);
  await layoutMenu(page).click();
  await page.getByRole("menuitem", { name: "Mixing" }).click();
  await expect(page.getByRole("tab", { name: "Mix" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-panel="meters"]')).toContainText("Master");
  await layoutMenu(page).click();
  await page.getByRole("menuitem", { name: "Mastering" }).click();
  // The mixer sits under the timeline in Mastering, so there is no Mix tab and 2 reveals the docked mixer.
  await expect(page.getByRole("tab", { name: "Mix" })).toHaveCount(0);
  await expect(page.locator('.daw-dock-bottom [data-panel="mixer"]')).toBeVisible();
  await page.reload();
  await expect(layoutMenu(page)).toHaveText(/Mastering/);
});

test("moves, folds, hides and saves panels", async ({ page }) => {
  await page.getByRole("button", { name: "Tempo map panel options" }).click();
  await page.getByRole("menuitem", { name: "Dock left" }).click();
  await expect(page.locator('.daw-dock-left [data-panel="tempo"]')).toBeVisible();
  await expect(layoutMenu(page)).toHaveText(/Custom/);
  const sep = page.getByRole("separator", { name: "Resize left panels" });
  await sep.focus();
  await page.keyboard.press("ArrowRight");
  await expect(sep).toHaveAttribute("aria-valuenow", "296");
  await page.getByRole("button", { name: "Inspector", exact: true }).click();
  await expect(page.getByRole("button", { name: "Inspector", exact: true })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Shortcuts panel options" }).click();
  await page.getByRole("menuitem", { name: "Hide panel" }).click();
  await expect(page.locator('[data-panel="shortcuts"]')).toHaveCount(0);
  await layoutMenu(page).click();
  await page.getByRole("menuitem", { name: "Save layout…" }).click();
  await page.getByLabel("Layout name").fill("My desk");
  await page.getByRole("button", { name: "Save layout" }).click();
  await expect(layoutMenu(page)).toHaveText(/My desk/);
  await layoutMenu(page).click();
  await page.getByRole("menuitem", { name: "Standard" }).click();
  await expect(page.locator('[data-panel="shortcuts"]')).toHaveCount(1);
  await layoutMenu(page).click();
  await page.getByRole("menuitem", { name: "My desk" }).click();
  await expect(page.locator('.daw-dock-left [data-panel="tempo"]')).toBeVisible();
  await expect(page.locator('[data-panel="shortcuts"]')).toHaveCount(0);
});

test("markers and history panels edit the session", async ({ page }) => {
  await layoutMenu(page).click();
  await page.getByRole("menuitem", { name: "Editing" }).click();
  await page.getByRole("button", { name: /^Add marker at/ }).click();
  await page.getByLabel("Name of marker 1").fill("Intro");
  await page.keyboard.press("Enter");
  await expect(page.locator(".daw-history")).toContainText("Rename marker");
  await page.locator(".daw-history li:not(.is-undone) button").last().click();
  await expect(page.locator(".daw-markers")).toContainText("No markers yet");
  await page.locator(".daw-history li.is-undone button").first().click();
  await expect(page.getByLabel("Name of marker 1")).toHaveValue("Intro");
});
