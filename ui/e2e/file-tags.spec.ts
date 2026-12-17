import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("previews file tag changes as a diff, writes them and undoes the write", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search paths" });
  await search.fill("120bpm");
  await search.press("Enter");
  await page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ }).click();
  await page.locator("button.linkish-btn", { hasText: /^snare_120bpm\.wav$/ }).click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "File tags…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("table", { name: "Current file tags" })).toBeVisible();

  await dialog.getByRole("textbox", { name: "Tag", exact: true }).fill("pack");
  await dialog.getByRole("textbox", { name: "Value", exact: true }).fill("Drums One");
  const diff = dialog.getByRole("table", { name: "Changes that will be written" });
  await expect(diff.getByRole("row").filter({ hasText: "kick_120bpm_C.wav" })).toContainText("Added");
  await expect(diff).toContainText("Drums One");
  await dialog.getByRole("button", { name: "Write tags" }).click();
  await expect(page.getByText(/Wrote tags to \d+ files?\./)).toBeVisible();
  await expect(page.locator("button.linkish-btn", { hasText: /\.audiotheca\.json$/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(/Put back the old tags on \d+ files?\./)).toBeVisible();
  await page.getByRole("button", { name: "File tags…" }).click();
  await expect(page.getByRole("dialog")).not.toContainText("Drums One");
});

test("reads tags from file names with a pattern and previews them per file", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search paths" });
  await search.fill("120bpm");
  await search.press("Enter");
  await page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ }).click();
  await page.locator("button.linkish-btn", { hasText: /^snare_120bpm\.wav$/ }).click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "File tags…" }).click();
  const dialog = page.getByRole("dialog");
  const pattern = dialog.getByRole("combobox", { name: "Read tags from file names" });
  await pattern.fill("{title}_{bpm}bpm_{key}");
  await expect(dialog.getByText("The pattern fits 1 file name of 2.", { exact: false })).toBeVisible();
  const diff = dialog.getByRole("table", { name: "Changes that will be written" });
  // One row per changed tag; the file name heads the first.
  await expect(diff.getByRole("row").filter({ hasText: "kick_120bpm_C.wav" })).toContainText("bpm (Added)");
  await expect(diff.getByRole("row").filter({ hasText: "title (Added)" })).toContainText("kick");
  await expect(diff.getByRole("row").filter({ hasText: "key (Added)" })).toContainText("C");
  await expect(diff.getByRole("row").filter({ hasText: "snare_120bpm.wav" })).toHaveCount(0);
  await pattern.fill("{a}{b}");
  await expect(dialog.getByText("Put some text between two fields")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
});
