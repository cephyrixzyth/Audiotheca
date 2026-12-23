import { expect, test } from "@playwright/test";

/**
 * The run list arrives a moment after the app opens, and the newest run is then
 * written into the address. These tests hold the run list back so that moment
 * lands after the person has already moved on, which is when it used to undo
 * what they had just done.
 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("opening another page as the run list arrives stays on that page", async ({ page }) => {
  // The bounce back needs the run list to land within a few milliseconds of the
  // navigation, so several gaps are tried; before the fix about a third failed.
  for (const gap of [0, 10, 20, 30, 40, 60, 80, 120]) {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.unrouteAll({ behavior: "wait" });
    await page.route(/\/api\/runs(\?.*)?$/, async (route) => {
      await held;
      await new Promise((resolve) => setTimeout(resolve, gap));
      await route.continue();
    });
    await page.goto("/#/dashboard");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Library workspace", exact: true })).toBeVisible();
    await page.keyboard.press("Control+k");
    const input = page.getByPlaceholder("Search tabs, actions, and spec codes…");
    await input.fill("Restructure");
    release();
    await page.keyboard.press("Enter");
    await expect(page, `run list ${gap} ms after the navigation`).toHaveURL(/#\/review\/restructure\?run=/);
  }
});

test("a Library search started before the run list arrives keeps its results and selection", async ({ page }) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/runs(\?.*)?$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search paths" });
  await search.fill("kick_120bpm");
  await search.press("Enter");
  const kick = page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ });
  await kick.click();
  await expect(page.getByRole("button", { name: "Separate stems…" })).toBeVisible();

  const reload = page.waitForResponse((response) => response.url().includes("/api/browse/enriched") && response.url().includes("stamp=2"));
  release();
  await expect(page).toHaveURL(/run=/);
  await reload;
  await expect(kick).toBeVisible();
  await expect(page.getByRole("button", { name: "Separate stems…" })).toBeVisible();
});
