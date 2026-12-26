import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("chooses duplicate keepers by rule, then undoes it", async ({ page }) => {
  await page.goto("/#/review/duplicates?run=20260704_1600");
  const keeperRow = page.locator(".member-row").filter({ has: page.locator("strong", { hasText: /^SynthOne$/ }) }).first();
  await expect(keeperRow).toBeVisible();
  await page.getByRole("button", { name: "Choose keepers by rule…" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose keepers by rule" });

  await dialog.getByRole("combobox").selectOption("prefer_folder");
  await dialog.getByRole("button", { name: "Preview" }).click();
  await expect(dialog.getByRole("alert")).toContainText("needs at least one folder");
  await dialog.getByRole("button", { name: 'Remove "Keep the copy in a preferred folder"' }).click();

  await dialog.getByRole("button", { name: "Preview" }).click();
  await expect(dialog.getByText(/1 new keeper/)).toBeVisible();
  await expect(dialog.getByRole("cell", { name: "no copy marker in its path" })).toBeVisible();
  await dialog.getByRole("button", { name: "Apply" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Chose keepers in 1 group by rule.")).toBeVisible();
  await expect(keeperRow.getByText("Keeper", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(keeperRow.getByText("Keeper", { exact: true })).toHaveCount(0);
});

test("retrying a failed page of groups keeps keeper picks that are not saved yet", async ({ page }) => {
  let failing = false;
  await page.route("**/api/**", (route) =>
    failing && new URL(route.request().url()).pathname.endsWith("/duplicates")
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "Temporary failure" }) })
      : route.fallback(),
  );
  await page.goto("/#/review/duplicates?run=20260704_1600");
  const keep = page.getByRole("button", { name: /^Keep SynthOne at / }).first();
  await expect(keep).toBeVisible();
  await keep.click();
  await expect(page.getByRole("button", { name: /^Clear keeper SynthOne at / }).first()).toBeVisible();

  // The next load of the groups fails; it works again by the time Try again is pressed.
  failing = true;
  await page.getByRole("combobox", { name: "Confidence" }).selectOption("MEDIUM");
  const issue = page.getByRole("alert").filter({ hasText: "Temporary failure" });
  await expect(issue).toBeVisible();
  failing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(issue).toHaveCount(0);
  await page.getByRole("combobox", { name: "Confidence" }).selectOption("");
  await expect(page.getByRole("button", { name: /^Clear keeper SynthOne at / }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Save decisions" })).toBeEnabled();
});
