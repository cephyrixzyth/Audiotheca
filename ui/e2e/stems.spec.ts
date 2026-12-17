import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("explains how to add a stem separator when none is installed", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search paths" });
  await search.fill("kick_120bpm");
  await search.press("Enter");
  await page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ }).click();
  await page.getByRole("button", { name: "Separate stems…" }).click();
  const dialog = page.getByRole("dialog", { name: "Separate stems: kick_120bpm_C.wav" });
  await expect(dialog).toContainText("needs Demucs");
  await expect(dialog.locator("code")).toContainText("-m pip install demucs");
  await expect(dialog.getByRole("button", { name: "Separate", exact: true })).toHaveCount(0);
});
