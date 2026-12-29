import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
    localStorage.removeItem("audiotheca.studio.layouts.v1");
  });
});

test("network tempo sync joins through the server and follows the shared tempo", async ({ page }) => {
  let enabled = false;
  const posts: unknown[] = [];
  await page.route("**/api/studio/link", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { enabled?: boolean };
      posts.push(body);
      if (body.enabled !== undefined) enabled = body.enabled;
    }
    const beat = (Date.now() / 1000) * 2; // 120 BPM
    await route.fulfill({ json: enabled
      ? { available: true, enabled: true, install: null, tempo: 123.5, beat, phase: beat % 4, quantum: 4, peers: 2, playing: false }
      : { available: true, enabled: false, install: null } });
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  const panel = page.locator("details", { hasText: "Network tempo sync" });
  await panel.getByText("Network tempo sync", { exact: true }).click();
  await panel.getByLabel("Join network tempo").click();
  await expect(panel.getByLabel("Join network tempo")).toBeChecked();
  await expect(panel.getByText("2 other apps")).toBeVisible();
  expect(posts[0]).toMatchObject({ enabled: true, quantum: 4 });
  await expect(page.locator(".daw-tempo input")).toHaveValue("123.5");
  await expect(panel.getByRole("status")).toContainText("123.50 BPM");
  await panel.getByRole("button", { name: "Play on the next bar" }).click();
  await expect(page.getByRole("button", { name: /Pause|Stop/ }).first()).toBeVisible({ timeout: 5000 });
});

test("network tempo sync explains how to install the server package", async ({ page }) => {
  await page.route("**/api/studio/link", (route) => route.fulfill({ json: { available: false, enabled: false, install: "pip install aalink" } }));
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  const panel = page.locator("details", { hasText: "Network tempo sync" });
  await panel.getByText("Network tempo sync", { exact: true }).click();
  await expect(panel.getByText("pip install aalink")).toBeVisible();
});
