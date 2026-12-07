import { test, expect } from "@playwright/test";

/**
 * Navigation smoke test for the routing adoption.
 *
 * Verifies that every tab/sub-tab is reachable by URL (HashRouter), renders
 * inside the app shell, and that top-level nav still drives the router. This is
 * the regression gate that guarantees no screen was dropped by the migration.
 */

const TAB_PATHS: string[] = [
  "/dashboard",
  "/studio",
  "/library",
  "/review/deep-identify",
  "/scan",
  "/review/investigation",
  "/review/duplicates",
  "/review/restructure",
  "/review/archives",
  "/review/scene-renames",
  "/review/scan-audit",
  "/review/skipped",
  "/system/space-recovery",
  "/system/plugins",
  "/system/automation",
  "/system/security",
  "/system/environment",
  "/system/vendors",
  "/help",
];

test("root redirects to dashboard", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("header.topbar")).toBeVisible();
  await expect(page).toHaveURL(/#\/dashboard(\?|$)/);
});

test("all workspaces keep the document within a narrow viewport", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 320, height: 740 });
  for (const path of [...TAB_PATHS, "/studio?studioMode=dj"]) {
    await test.step(path, async () => {
      await page.goto(`/#${path}`);
      await expect(page.getByRole("main")).toBeVisible();
      await expect(page.getByRole("button", { name: "Open workspace menu" })).toBeInViewport();
      expect(await page.locator("html").evaluate((root) => root.scrollWidth)).toBe(320);
    });
  }
});

for (const path of TAB_PATHS) {
  test(`route ${path} renders inside the shell`, async ({ page }) => {
    await page.goto(`/#${path}`);
    // Shell chrome is always present.
    await expect(page.locator(".app-shell")).toBeVisible();
    await expect(page.locator("header.topbar")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Audiotheca", level: 1 })).toBeVisible();
    // The main content region rendered something.
    await expect(page.locator("main.main")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#${path.replace(/\//g, "\\/")}(\\?|$)`));
  });
}

test("top navigation drives the router", async ({ page }) => {
  await page.goto("/#/dashboard");
  await expect(page).toHaveURL(/run=/);
  const nav = page.getByRole("navigation", { name: "Main sections" });
  for (const [name, path] of [["Scan", /#\/scan(\?|$)/], ["Review", /#\/review\//],
    ["System", /#\/system\//], ["Help", /#\/help(\?|$)/]] as const) {
    const link = nav.getByRole("link", { name, exact: true });
    await link.click();
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(page).toHaveURL(path);
  }
});

test("ui-kit gallery route renders the primitives", async ({ page }) => {
  await page.goto("/#/ui-kit");
  await expect(page.getByRole("heading", { name: "Audiotheca UI kit" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Primary", exact: true })).toBeVisible();
});

test("command palette opens (Ctrl+K / button), filters, and navigates", async ({ page }) => {
  await page.goto("/#/dashboard");
  await expect(page.getByRole("heading", { name: "Library workspace", exact: true })).toBeVisible();

  // Keyboard shortcut opens it.
  await page.keyboard.press("Control+k");
  const input = page.getByPlaceholder("Search tabs, actions, and spec codes…");
  await expect(input).toBeVisible();
  await input.fill("Restructure");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#\/review\/restructure/);

  // Topbar button opens it too, and spec codes are searchable.
  await page.getByRole("button", { name: /^Search / }).click();
  const input2 = page.getByPlaceholder("Search tabs, actions, and spec codes…");
  await expect(input2).toBeVisible();
  await input2.fill("WEB-SPDR");
  await expect(page.getByRole("option", { name: /WEB-SPDR/ })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("selected run is deep-linked via ?run= and survives tab changes", async ({ page }) => {
  // Default run param is applied to the URL once runs load.
  await page.goto("/#/dashboard");
  await expect(page).toHaveURL(/run=/);

  // Deep-linking a specific run + tab selects that run in the toolbar.
  await page.goto("/#/review/duplicates?run=20260704_1300");
  await expect(page).toHaveURL(/#\/review\/duplicates\?run=20260704_1300/);
  await expect(page.getByRole("combobox", {name: "Run", exact: true})).toHaveValue("20260704_1300");

  // Changing tabs preserves the run param.
  await page.getByRole("link", { name: "Scan audit", exact: true }).click();
  await expect(page).toHaveURL(/run=20260704_1300/);
});

test("mobile navigation keeps keyboard focus in the drawer and restores it on close", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto("/#/dashboard");
  await expect(page).toHaveURL(/run=/);
  const menu = page.getByRole("button", { name: "Open workspace menu" });
  const drawer = page.getByRole("complementary", { name: "Workspace navigation" });
  const close = drawer.getByRole("button", { name: "Close navigation" });
  await menu.click();
  await expect(drawer.getByRole("link", { name: "Dashboard" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(drawer.getByRole("button", { name: "Browse library roots" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await drawer.getByRole("link", { name: "Scan", exact: true }).click();
  await expect(page).toHaveURL(/#\/scan(\?|$)/);
  await expect(page.getByRole("main")).toBeFocused();
});

test("Review and System section links fit without horizontal scrolling on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  for (const [path, label, lastLink] of [
    ["/review/investigation", "Review sections", "Skipped"],
    ["/system/space-recovery", "System sections", "Vendors"],
  ]) {
    await page.goto(`/#${path}`);
    const nav = page.getByRole("navigation", { name: label });
    await expect(nav.getByRole("link", { name: lastLink })).toBeInViewport({ ratio: 1 });
    expect(await nav.evaluate((element) => element.scrollWidth)).toBe(await nav.evaluate((element) => element.clientWidth));
  }
});
