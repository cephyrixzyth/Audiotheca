import { expect, test } from "@playwright/test";

test("import shows pending and restored items, and only files the displayed page", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  const items = Array.from({ length: 501 }, (_, i) => ({
    name: `sample-${i}.wav`, path: `Incoming/sample-${i}.wav`, revision: `revision-${i}`, restored: i === 0,
    size_mb: 1, vendor: "", library_status: "unidentified", as_is_destination: `a/sample-${i}.wav`,
    recommended: i === 500 ? "skip" : "as_is",
  }));
  await page.route("**/api/import", route => route.fulfill({ json: {
    settings: { incoming: "Incoming", library_root: "", default_bin: "a", auto_apply_threshold: null },
    configured: true, items, waiting: ["pack"], waiting_reasons: { pack: "Unfinished download: disc.part" },
  } }));
  const batches: unknown[][] = [];
  await page.route("**/api/import/apply", route => {
    const { items: batch, dry_run } = route.request().postDataJSON();
    batches.push(batch);
    return route.fulfill({ json: { dry_run, batch_id: null, moves: dry_run ? 499 : 0, skipped: dry_run ? 0 : 1,
      failed: 0, results: batch.map((row: object) => ({ ...row, ok: true })) } });
  });
  await page.goto("/#/system/automation");
  await page.getByRole("tab", { name: "Import", exact: true }).click();
  await page.getByText("Waiting for downloads (1)").click();
  await expect(page.getByText(/Unfinished download: disc.part/)).toBeVisible();
  await expect(page.getByText("Restored by undo.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByText(/Preview would file 499 and skip 0, 0 failed, 2 pending/)).toBeVisible();
  expect(batches[0]).toHaveLength(499);
  expect(batches[0][0]).toMatchObject({ path: items[1].path, revision: items[1].revision });
  await page.getByLabel("Decision for sample-1.wav", { exact: true }).selectOption("pending");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/Only items 501–501 of 501/)).toBeVisible();
  await page.getByRole("button", { name: "File this page" }).click();
  await expect(page.getByText(/Filed 0, skipped 1, 0 failed, 500 pending/)).toBeVisible();
  expect(batches[1]).toEqual([{ path: items[500].path, revision: items[500].revision, action: "skip" }]);
  await expect(page.getByLabel("Decision for sample-1.wav", { exact: true })).toHaveValue("pending");
});
