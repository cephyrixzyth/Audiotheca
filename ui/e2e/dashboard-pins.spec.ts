import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("pins a filtered review queue from the command palette and opens it from the dashboard", async ({ page }) => {
  await page.goto("/#/review/duplicates?run=20260704_1600&confidence=HIGH");
  await expect(page.getByRole("button", { name: "Choose keepers by rule…" })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("pin this view");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Pinned “Duplicates (run 20260704_1600, confidence HIGH)” to the dashboard.")).toBeVisible();

  await page.goto("/#/dashboard");
  const pin = page.getByRole("button", { name: /^Duplicates \(run 20260704_1600, confidence HIGH\)/ });
  await expect(pin).toBeVisible();
  await pin.click();
  await expect(page).toHaveURL(/review\/duplicates\?run=20260704_1600&confidence=HIGH/);

  await page.goto("/#/dashboard");
  const unpin = page.getByRole("button", { name: "Unpin Duplicates (run 20260704_1600, confidence HIGH)" });
  await unpin.click();
  await expect(unpin).toHaveCount(0);
});

test("pins a saved Library search and reopens it from the dashboard", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search paths" }).fill("kick");
  await page.getByRole("searchbox", { name: "Search paths" }).press("Enter");
  await expect(page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ })).toBeVisible();
  await page.getByRole("button", { name: "Save search" }).click();
  await expect(page.getByText('Saved search "kick".')).toBeVisible();
  await page.getByRole("button", { name: "Pin kick to the dashboard" }).click();
  await expect(page.getByText("Pinned “kick” to the dashboard.")).toBeVisible();

  await page.goto("/#/dashboard");
  await page.getByRole("button", { name: /^kick/ }).click();
  await expect(page).toHaveURL(/library\?search=/);
  // The saved search only belongs to the Library; other pages drop it from their links.
  await expect(page.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("href", /search=/);
  await expect(page.getByRole("searchbox", { name: "Search paths" })).toHaveValue("kick");
  await expect(page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ })).toBeVisible();

  // Leave the dashboard as it was for the other tests.
  await page.goto("/#/dashboard");
  await page.getByRole("button", { name: "Unpin kick" }).click();
  await expect(page.getByRole("button", { name: "Unpin kick" })).toHaveCount(0);
});
