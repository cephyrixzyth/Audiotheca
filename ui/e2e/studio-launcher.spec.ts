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

test("setlists are made, named and kept in the browser", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Live" });
  const setlist = page.locator('[data-studio-panel="setlist"]');
  await expect(setlist).toBeVisible();
  await setlist.getByRole("button", { name: "New setlist" }).click();
  await setlist.getByLabel("Setlist name").fill("Friday gig");
  await expect(setlist.getByRole("button", { name: "Add this project" })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Live" });
  await expect(page.locator('[data-studio-panel="setlist"]').getByLabel("Choose setlist")).toContainText("Friday gig");
});

test("the launcher mutes a track's timeline clips while it plays and records into the arrangement", async ({ page }) => {
  await page.getByRole("button", { name: "Unfold Clip launcher" }).click();
  const launcher = page.locator('[data-studio-panel="launcher"]');
  await launcher.scrollIntoViewIfNeeded();
  await launcher.getByLabel("Launch quantize").selectOption({ label: "None" });
  await launcher.locator(".launch-empty:not([disabled])").first().click();
  const before = await page.locator(".daw-clip").count();
  await launcher.getByRole("button", { name: "● Record to arrangement" }).click();
  await expect(launcher.getByRole("button", { name: "■ Stop recording" })).toBeVisible();
  await launcher.locator(".launch-play").first().click();
  await expect(launcher.locator(".launch-slot.is-playing")).toHaveCount(1);
  await page.waitForTimeout(1200);
  await launcher.getByRole("button", { name: "■ Stop recording" }).click();
  await launcher.getByRole("button", { name: "Stop all clips" }).click();
  await expect(launcher.locator(".launch-slot.is-playing")).toHaveCount(0);
  // The take lands on the timeline, cutting the clip it covers.
  await expect.poll(() => page.locator(".daw-clip").count()).toBeGreaterThan(before);
});
