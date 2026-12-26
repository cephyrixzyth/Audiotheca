import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("an admin sets up automatic backups and makes one now", async ({ page }) => {
  await page.goto("/#/system/automation");
  await page.getByRole("tab", { name: "Backups" }).click();
  await expect(page.getByText("Back up automatically")).toBeVisible();
  await expect(page.getByText(/Next backup: /)).toBeVisible();

  await page.getByLabel("Backups to keep").fill("3");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Backup settings saved.")).toBeVisible();

  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByText(/^Saved audiotheca-backup-\d{8}-\d{6}\.zip/)).toBeVisible();
  const row = page.locator("tr", { has: page.locator("code", { hasText: /^audiotheca-backup-/ }) });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("button", { name: "Download" })).toBeVisible();

  await page.getByLabel("Back up automatically").click();
  await expect(page.getByText("Automatic backups are off.")).toBeVisible();
  await expect(page.getByText("No automatic backup is planned.")).toBeVisible();
  await expect(page.getByLabel("Back up automatically")).not.toBeChecked();
});
