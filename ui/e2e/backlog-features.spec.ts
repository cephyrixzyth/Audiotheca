import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("saves reference folders for a run and checks the library against them", async ({ page }) => {
  await page.goto("/#/review/duplicates?run=20260704_1600");
  await page.getByRole("button", { name: /^Reference extras/ }).click();
  const panel = page.getByRole("region", { name: "Reference libraries" });
  const folders = panel.getByLabel("Reference folders, one per line");
  await expect(folders).not.toHaveValue("");
  await expect(panel.getByText(/No reference folders saved for this run/)).toBeVisible();
  const library = (await folders.inputValue()).split("\n")[0];
  await folders.fill(`${library}/a/AcmeAudio`);
  await panel.getByRole("button", { name: "Save for this run" }).click();
  await expect(panel.getByText("Saved 1 reference folder(s) for this run.")).toBeVisible();
  await expect(panel.getByText("Reference folders saved for this run: 1.")).toBeVisible();
  await panel.getByRole("button", { name: "Check library now" }).click();
  await expect(panel.getByText(/library file\(s\) duplicate a reference file|No library files outside the reference folders/)).toBeVisible();

  await folders.fill("/definitely/outside/the/library");
  await panel.getByRole("button", { name: "Check library now" }).click();
  const problem = panel.locator(".banner");
  await expect(problem).toContainText("reference_root must be under a configured library root");
  await expect(problem).not.toContainText("{");
});

test("lists recorded scan jobs in the scan diagnostics", async ({ page }) => {
  await page.goto("/#/scan");
  await page.getByRole("button", { name: "Diagnostics", exact: true }).click();
  await expect(page.getByText("Scan history", { exact: true })).toBeVisible();
  await expect(page.getByText(/recorded job\(s\), newest first/)).toBeVisible();
});

test("flags duplicate copies that a DAW project still uses", async ({ page }) => {
  await page.goto("/#/review/duplicates?run=20260704_1600");
  const copy = page.locator(".member-row").filter({ has: page.locator("strong", { hasText: /^SynthOne Copy$/ }) }).first();
  const badge = copy.getByText("in 1 project", { exact: true });
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute("title", "Used by 1 project: Demo Song");
  const original = page.locator(".member-row").filter({ has: page.locator("strong", { hasText: /^SynthOne$/ }) }).first();
  await expect(original).toBeVisible();
  await expect(original.getByText(/in \d+ project/)).toHaveCount(0);
});
