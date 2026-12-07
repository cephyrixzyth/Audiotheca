import { expect, test } from "@playwright/test";
import type { EnvironmentPayload } from "../src/types";

const snapshot: EnvironmentPayload = {
  platform: "Windows",
  checked_at: "2026-12-06T12:00:00Z",
  workspace: "C:/Audiotheca",
  manifest_path: "C:/Audiotheca/environment.json",
  dependencies: [{
    id: "seven_zip",
    name: "7-Zip",
    category: "required",
    status: "ok",
    detail: "Available",
    install_hints: [],
  }],
  summary: { total: 1, ok: 1, missing: 0, degraded: 0, required_missing: 0, recommended_missing: 0, healthy: true },
  manifest: { library_roots: ["C:/Library"] },
  recent_operations: [],
  repair_actions: {},
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("environment health uses the available width and hides unavailable repairs", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/environment", route => route.fulfill({ json: snapshot }));
  await page.goto("/#/system/environment");
  const health = page.getByRole("heading", { name: "Toolchain health" }).locator("xpath=ancestor::section[1]");
  const dependencies = page.getByRole("heading", { name: "Dependencies" }).locator("xpath=ancestor::section[1]");
  await expect(dependencies.getByRole("table")).toBeVisible();
  const workspaceWidth = (await page.locator(".environment-panel").boundingBox())!.width;
  expect((await health.boundingBox())!.width).toBeGreaterThanOrEqual(workspaceWidth - 4);
  expect((await dependencies.boundingBox())!.width).toBeGreaterThanOrEqual(workspaceWidth - 4);
  await expect(page.getByRole("table", { name: "Dependencies" })).toBeVisible();
  await expect(health.getByRole("button", { name: /repair[- ]all/i })).toHaveCount(0);
  await expect(health.getByText("No automatic repairs are available.")).toBeVisible();

  await page.setViewportSize({ width: 320, height: 760 });
  const results = page.getByRole("region", { name: "Dependency results" });
  await expect.poll(() => results.evaluate((region) => region.scrollWidth > region.clientWidth)).toBe(true);
  await expect.poll(() => page.locator("html").evaluate((root) => root.scrollWidth)).toBe(320);
});

test("a failed health request offers a retry and an empty dependency report explains itself", async ({ page }) => {
  let retrying = false;
  await page.route("**/api/environment", (route) => retrying
    ? route.fulfill({ json: { ...snapshot, dependencies: [] } })
    : route.fulfill({ status: 503, body: "Health is temporarily unavailable" }));
  await page.goto("/#/system/environment");
  await expect(page.getByRole("alert").filter({ hasText: "Health is temporarily unavailable" })).toBeVisible();
  await expect(page.getByText("Loading environment…", { exact: true })).toHaveCount(0);
  retrying = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No dependency checks were reported. Refresh toolchain health to check again.")).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "Health is temporarily unavailable" })).toHaveCount(0);
});

test("refreshing toolchain health preserves a manifest draft until discarded", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/environment", route => {
    requests++;
    return route.fulfill({ json: { ...snapshot, manifest: { library_roots: ["C:/Library"], check: requests } } });
  });
  await page.goto("/#/system/environment?workspace=policy");
  const editor = page.getByRole("textbox", { name: "Manifest JSON", exact: true });
  await expect(editor).toHaveValue(/"check": [0-9]+/);
  await editor.fill('{"library_roots":["C:/New Library"]}');
  const initialRequests = requests;
  await page.getByRole("tab", { name: "Health & repairs" }).click();
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect.poll(() => requests).toBeGreaterThan(initialRequests);
  await page.getByRole("tab", { name: "Storage & policies" }).click();
  await expect(editor).toHaveValue('{"library_roots":["C:/New Library"]}');
  await page.getByRole("button", { name: "Discard edits" }).click();
  await expect(editor).toHaveValue(new RegExp(`"check": ${requests}`));
});
