import { expect, test } from "@playwright/test";

const stamp = "20260704_1300";
const items = [
  { item_name: "Brass Sessions", method: "FUZZY", path: "/demo/brass", vendor: "Studio A" },
  { item_name: "Piano Sessions", method: "SIBLING", path: "/demo/piano", vendor: "Studio B" },
].map((row) => ({ ...row, evidence: "", score: "", previous_vendor: "", section: "" }));

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("keeps method counts and selection when search excludes that method", async ({ page }) => {
  await page.route(`**/runs/${stamp}/deep-identify?**`, (route) =>
    route.fulfill({ json: { items, total: items.length } }));
  await page.goto(`/#/review/deep-identify?run=${stamp}`);

  const method = page.getByRole("combobox", { name: "Identification method" });
  const search = page.getByRole("searchbox", { name: "Search", exact: true });
  await method.selectOption("FUZZY");
  await search.fill("Piano Sessions");
  await expect(method).toHaveValue("FUZZY");
  await expect(method.getByRole("option", { name: "FUZZY (1)" })).toBeAttached();
  await expect(method.getByRole("option", { name: "SIBLING (1)" })).toBeAttached();
  await expect(page.getByRole("region", { name: "No matching recoveries" })).toBeVisible();
  await page.getByRole("button", { name: "Show all methods" }).click();
  await expect(page.getByText("Piano Sessions", { exact: true })).toBeVisible();

  await search.fill("no results");
  await expect(method).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByText("Brass Sessions", { exact: true })).toBeVisible();
});

test("offers a route to Scan when the selected run has no recoveries", async ({ page }) => {
  await page.route(`**/runs/${stamp}/deep-identify?**`, (route) =>
    route.fulfill({ json: { items: [], total: 0 } }));
  await page.goto(`/#/review/deep-identify?run=${stamp}`);
  const empty = page.getByRole("region", { name: "No recoveries in this scan" });
  await expect(empty).toContainText("Deep identify");
  await expect(empty.getByRole("link", { name: "Open Scan" })).toHaveAttribute("href", `#/scan?run=${stamp}`);
});
