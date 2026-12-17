import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("draws a spectrogram for the selected sound, with a larger view and numbers", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search paths" });
  await search.fill("kick_120bpm");
  await search.press("Enter");
  await page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ }).click();

  await page.getByText("Spectrogram", { exact: true }).click();
  const picture = page.getByRole("img", { name: /^Spectrogram of kick_120bpm_C\.wav, 0\.30 seconds\./ });
  await expect(picture).toBeVisible();

  await page.getByRole("button", { name: "Show as numbers" }).click();
  await expect(page.getByRole("table", { name: /Average level by frequency band/ })).toContainText("Bass (60–250 Hz)");

  await page.getByRole("button", { name: "Larger" }).click();
  const dialog = page.getByRole("dialog", { name: "Spectrogram: kick_120bpm_C.wav" });
  await expect(dialog.getByRole("img", { name: /^Spectrogram of kick_120bpm_C\.wav/ })).toBeVisible();
});
