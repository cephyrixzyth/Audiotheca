import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("phone library keeps the first result in view and exposes both drawers", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/library");
  await expect(page.getByRole("searchbox", { name: "Search paths" })).toBeInViewport();
  await expect(page.locator(".explorer-name-cell").first()).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("library-mobile.png") });
  await page.getByRole("button", { name: "Locations & collections" }).click();
  await expect(page.getByLabel("Library locations", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Locations & collections" }).click();
  await page.getByRole("button", { name: "Filters & tools" }).click();
  await expect(page.getByRole("button", { name: "Facets", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("Dashboard and Skipped files compare both bundled runs", async ({ page }) => {
  await page.goto("/#/dashboard?run=20260704_1600");
  await page.getByRole("button", { name: "Run analysis" }).click();
  await page.route("**/api/runs/compare?*", route => route.fulfill({
    status: 503, json: { detail: "Comparison temporarily unavailable" },
  }), { times: 1 });
  await page.getByRole("combobox", { name: "Baseline run" }).selectOption("20260704_1300");
  await page.getByRole("alert").getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("route ready pct", { exact: true })).toBeVisible();
  await page.goto("/#/review/skipped?run=20260704_1600");
  await page.getByRole("tab", { name: "Compare runs" }).click();
  await page.getByLabel("Run A", { exact: true }).selectOption("20260704_1300");
  await page.getByLabel("Run B", { exact: true }).selectOption("20260704_1600");
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(page.getByText(/New failures: \d+/)).toBeVisible();
});

test("appearance follows the signed-in account on its first render", async ({ page }) => {
  let id = 1;
  await page.route("**/api/auth/state", route => route.fulfill({ json: {
    accounts_enabled: true, login_required: true, signed_in: true, setup_allowed: false,
    user: { kind: "user", role: "admin", username: "example", display_name: "Example", owner: true, id },
  } }));
  await page.route("**/api/me/prefs", route => route.fulfill({ json: { updated_at: 1, values: {
    "audiotheca.firstRunComplete": "1",
    ...(id === 1 ? { "audiotheca.look.textSize.v1": "larger", "audiotheca.look.density.v1": "compact",
      "audiotheca.look.motion.v1": "reduced" } : {}),
  } } }));
  await page.goto("/#/system/environment?workspace=workspace");
  const root = page.locator("html");
  const heading = page.getByRole("heading", { name: "Look and density", exact: true });
  await expect(heading).toBeVisible();
  await expect(root).toHaveCSS("font-size", "20px");
  await expect(root).toHaveAttribute("data-motion", "reduced");
  await expect(root).toHaveAttribute("data-density", "compact");
  id = 2;
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(root).toHaveCSS("font-size", "16px");
  await expect(root).not.toHaveAttribute("data-motion", "reduced");
  await expect(root).not.toHaveAttribute("data-density", "compact");
});
