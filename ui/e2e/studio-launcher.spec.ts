import { test, expect } from "@playwright/test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
    localStorage.removeItem("audiotheca.studio.layouts.v1");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("clip launcher takes the selected clip, launches it and stops it", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Live" });
  const launcher = page.locator('[data-studio-panel="launcher"]');
  await expect(launcher).toBeVisible();
  await launcher.getByLabel("Launch quantize").selectOption({ label: "None" });
  const empty = launcher.locator(".launch-empty:not([disabled])").first();
  await empty.click();
  await expect(launcher.locator(".launch-slot")).toHaveCount(1);
  await launcher.getByLabel("Launch mode").selectOption("toggle");
  await launcher.getByText("Follow action").click();
  await expect(launcher.getByLabel("Follow action A")).toHaveValue("next");
  await launcher.locator(".launch-play").first().click();
  await expect(launcher.locator(".launch-slot.is-playing")).toHaveCount(1);
  if (process.env.LAUNCH_SHOT) await launcher.screenshot({ path: process.env.LAUNCH_SHOT });
  await launcher.locator(".launch-play").first().click();
  await expect(launcher.locator(".launch-slot.is-playing")).toHaveCount(0);
});
