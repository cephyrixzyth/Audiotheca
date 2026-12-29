import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("checks the library, reports loudness, previews volume tags and tracks checksums", async ({ page }) => {
  await page.goto("/#/system/library-health");
  await expect(page.getByRole("heading", { name: "Health checks" })).toBeVisible();
  await page.getByRole("button", { name: "Check the library" }).click();
  await expect(page.getByText(/Finished: \d+ files? of \d+/)).toBeVisible({ timeout: 30_000 });
  const table = page.locator("table.health-table");
  await expect(table).toContainText("kick_120bpm_C.wav");
  await expect(page.getByRole("group", { name: "Filter results" })).toContainText(/All [3-9]/);

  await page.getByRole("tab", { name: "Loudness report" }).click();
  await expect(page.locator("table.health-table")).toContainText("SynthOne");

  await page.getByRole("tab", { name: "Volume tags" }).click();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.locator("table.health-table")).toContainText(/Ready|Too short|Not measured/);

  await page.getByRole("tab", { name: "Checksum watch" }).click();
  await page.getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText(/Last run done: \d+ new/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/files tracked/)).toContainText(/[1-9]\d* files tracked/);
});
