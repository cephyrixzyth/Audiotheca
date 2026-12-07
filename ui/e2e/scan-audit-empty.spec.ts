import { expect, test } from "@playwright/test";

test("restores unfiltered audit rows after a search and quick filter find no matches", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.route("**/runs/20260704_1300/audit?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const items = query.has("q") || query.has("flags") ? [] : [{
      section: "TEST", item_name: "Piano library", current_path: "/demo/piano",
      vendor: "Studio B", status: "READY", flags: "", planned_destination: "",
    }];
    return route.fulfill({ json: { items, total: items.length } });
  });
  await page.goto("/#/review/scan-audit?run=20260704_1300");
  await expect(page.getByText("Piano library", { exact: true })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search", exact: true });
  const quickFilter = page.getByRole("button", { name: "UNKNOWN vendor", exact: true });
  await quickFilter.click();
  await search.fill("missing");

  const empty = page.getByRole("region", { name: "No matching audit rows" });
  await empty.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
  await expect(quickFilter).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("Piano library", { exact: true })).toBeVisible();
});
