import { expect, test, type Route } from "@playwright/test";

// Fixture: 201 archive rows for one run, 3 for the other, served through the real
// archive-peek contract (verdict, q, limit, offset) so paging and filters are exercised.
const BIG = "20260704_1300";
const SMALL = "20260704_1600";

function rows(stamp: string) {
  const count = stamp === BIG ? 201 : 3;
  return Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(3, "0");
    return {
      section: "a",
      item_name: `Pack ${n}`,
      item_path: `Z:\\lib\\a\\Pack ${n}`,
      archive_name: `${stamp}-pack-${n}.zip`,
      archive_path: `Z:\\lib\\a\\${stamp}-pack-${n}.zip`,
      extracted_folder: `Z:\\lib\\a\\Pack ${n}`,
      name_similarity: 100,
      archive_size_mb: 10,
      verdict: i % 2 ? "MATCHES_EXTRACTED_FOLDER" : "DIFFERS",
      inferred_product: "",
    };
  });
}

test("archive review pages through 201 rows and ignores stale responses", async ({ page }) => {
  const delays: Record<string, number> = {};
  await page.route("**/api/runs/*/archive-peek?**", async (route: Route) => {
    const url = new URL(route.request().url());
    const stamp = url.pathname.split("/")[3];
    const verdict = url.searchParams.get("verdict");
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const limit = Number(url.searchParams.get("limit") ?? 200);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const all = rows(stamp).filter((r) => (!verdict || r.verdict === verdict) && (!q || r.item_name.toLowerCase().includes(q)));
    const key = `${stamp}|${verdict ?? ""}|${offset}`;
    if (delays[key]) await new Promise((done) => setTimeout(done, delays[key]));
    const counts: Record<string, number> = {};
    for (const r of rows(stamp)) counts[r.verdict] = (counts[r.verdict] ?? 0) + 1;
    await route.fulfill({
      json: {
        items: all.slice(offset, offset + limit), total: all.length, limit, offset, verdict_counts: counts,
        delete_candidates: [], delete_candidate_files: 0, delete_candidate_mb: 0,
      },
    });
  });
  const confirmations: Record<string, Record<string, string>> = { [BIG]: {}, [SMALL]: {} };
  await page.route("**/api/runs/*/archive-peek/feedback", (route) => {
    const stamp = new URL(route.request().url()).pathname.split("/")[3];
    return route.fulfill({ json: { rejected_archives: {}, confirmed_deletes: confirmations[stamp] ?? {},
      keeper_choice: {}, reject_reasons: [] } });
  });
  confirmations[BIG] = { "z:/lib/a/one.zip": "x", "z:/lib/a/two.zip": "y" };
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));

  await page.goto(`/#/review/archives?run=${BIG}`);
  const range = page.getByRole("navigation", { name: "Archive row pages" });
  await expect(range.getByText("1–200 of 201 rows")).toBeVisible();
  await expect(page.getByText("Pack 001", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stage confirmed (2)" })).toBeVisible();

  await range.getByRole("button", { name: "Next" }).click();
  await expect(range.getByText("201–201 of 201 rows")).toBeVisible();
  await expect(page.getByText("Pack 201", { exact: true })).toBeVisible();
  await expect(range.getByRole("button", { name: "Next" })).toBeDisabled();
  await range.getByRole("button", { name: "Previous" }).click();
  await expect(range.getByText("1–200 of 201 rows")).toBeVisible();
  await expect(page.getByText("Pack 001", { exact: true })).toBeVisible();

  // Go to the last page, then filter while that page's request is still pending:
  // the slow, stale response must not replace the filtered rows, and the range resets.
  await range.getByRole("button", { name: "Next" }).click();
  await expect(range.getByText("201–201 of 201 rows")).toBeVisible();
  delays[`${BIG}||0`] = 1500;
  await range.getByRole("button", { name: "Previous" }).click();
  await page.getByRole("button", { name: /^differs/i }).click();
  await expect(page.getByText("101 archive rows")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Archive row pages" })).toBeHidden();
  await page.waitForTimeout(1700);
  await expect(page.getByText("101 archive rows")).toBeVisible();
  await expect(page.getByText("Pack 002", { exact: true })).toHaveCount(0);

  // Switch runs while a request for the old run is pending; approvals follow the run.
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(range.getByText("1–200 of 201 rows")).toBeVisible();
  await range.getByRole("button", { name: "Next" }).click();
  delays[`${BIG}||0`] = 1500;
  await range.getByRole("button", { name: "Previous" }).click();
  await page.getByRole("combobox", { name: "Run", exact: true }).selectOption(SMALL);
  await expect(page.getByText("3 archive rows")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stage confirmed (0)" })).toBeVisible();
  await page.waitForTimeout(1700);
  await expect(page.getByText("3 archive rows")).toBeVisible();
  await expect(page.getByText("Pack 004", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stage confirmed (0)" })).toBeVisible();
});
