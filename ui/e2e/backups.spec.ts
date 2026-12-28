import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("an admin makes, rehearses and confirms deletion of a backup", async ({ page }, testInfo) => {
  await page.goto("/#/system/automation");
  await page.getByRole("tab", { name: "Backups" }).click();
  await expect(page.getByText("Back up automatically")).toBeVisible();
  await expect(page.getByText(/Next backup: /)).toBeVisible();

  await page.getByLabel("Backups to keep").fill("3");
  await expect(page.getByText("Unsaved settings.")).toBeVisible();
  await expect(page.getByText(/Active destination/)).toContainText("Keep 7");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Backup settings saved.")).toBeVisible();

  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByText(/^Saved audiotheca-backup-\d{8}-\d{6}\.zip/)).toBeVisible();
  const row = page.locator("tr", { has: page.locator("code", { hasText: /^audiotheca-backup-/ }) });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("button", { name: "Download" })).toBeVisible();
  await row.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByText("Backup verified.")).toBeVisible();
  await expect(page.getByText(/Manifest complete/)).toHaveText(/SQLite checks passed \([1-9]\d*\)|No SQLite databases in this archive/);
  await expect(page.getByText(/Reports and settings/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("backups-desktop.png"), fullPage: true });

  await page.getByLabel("Back up automatically").click();
  await expect(page.getByText("Automatic backups are off.")).toBeVisible();
  await expect(page.getByText("No automatic backup is planned.")).toBeVisible();
  await expect(page.getByLabel("Back up automatically")).not.toBeChecked();
  await expect(page.getByText(/If enabled:/)).toBeVisible();
  await expect(page.getByText(/Schedules use server time/)).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await row.scrollIntoViewIfNeeded();
  await expect(row.getByRole("button", { name: "Delete" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("backups-mobile.png") });
  const name = await row.locator("code").innerText();
  await row.getByRole("button", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(name);
  await expect(dialog).toContainText("last backup");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Delete" }).click();
  await dialog.getByRole("button", { name: "Delete backup" }).click();
  await expect(row).toHaveCount(0);
});
