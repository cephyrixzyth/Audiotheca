import { expect, test } from "@playwright/test";

test.describe("Scan Flow smoke", () => {
  test("custom next-run options survive reconnecting to an active scan and reloading", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
    const existing = {
      job_id: "existing", status: "running", dry_run: true, root: "/library",
      stamp: null, exit_code: null, error: null,
      scan_options: { skip_phases: [], pause_between_phases: false },
    };
    await page.route("**/api/jobs", (route) => route.fulfill({ json: [existing] }));
    await page.route("**/api/jobs/existing", (route) => route.fulfill({ json: existing }));
    await page.goto("/#/scan");
    const enableMalware = page.getByRole("switch", { name: "Enable Malware heuristics" });
    await expect(enableMalware).toBeVisible();
    await enableMalware.click();
    await page.getByLabel("Pause between phases").check();
    await page.reload();
    await expect(page.getByRole("switch", { name: "Skip Malware heuristics" })).toBeVisible();
    await expect(page.getByLabel("Pause between phases")).toBeChecked();
    await expect(page.getByLabel("Preset", { exact: true })).toHaveValue("custom");
  });

  test("activity keeps skipped phases compact and permits keyboard inspection", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
    const snapshot = {
      job_id: "phase-test", status: "paused", dry_run: true, root: "/library",
      stamp: null, exit_code: null, error: null,
      current_phase: "Phase 1.5 - Vendor reconciliation",
      phase_states: { "Phase 1.4 - Malware heuristics": "skipped", "Phase 1b - Parallel scan": "done" },
      active_seconds: 45, paused_seconds: 3600, runtime_limit_seconds: 43200,
    };
    await page.route("**/api/jobs", (route) => route.fulfill({ json: [snapshot] }));
    await page.route("**/api/jobs/phase-test", (route) => route.fulfill({ json: snapshot }));
    await page.goto("/#/scan");
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    const skipped = page.getByRole("button", { name: "Malware heuristics · skipped" });
    await expect(skipped).toBeVisible();
    await expect(skipped).toHaveAttribute("aria-expanded", "false");
    await skipped.press("Enter");
    await expect(skipped).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: "Activity", exact: true }).focus();
    await expect(skipped).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("button", { name: "Vendor reconciliation · paused" })).toBeVisible();
    await expect(page.getByText(/Active 45s · Paused 1h/)).toBeVisible();
  });

  test("live discovery waits for a separate approval before file actions", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
    const snapshot = {
      job_id: "approval-test", status: "paused", dry_run: false, root: "/library",
      current_phase: "Approve live file actions", live_actions: "awaiting_approval",
      stamp: null, exit_code: null, error: null,
    };
    await page.route("**/api/jobs", (route) => route.fulfill({
      json: route.request().method() === "POST" ? snapshot : [],
    }));
    await page.route("**/api/jobs/approval-test", (route) => route.fulfill({ json: snapshot }));
    await page.route("**/api/jobs/approval-test/control", (route) => route.fulfill({
      json: { ...snapshot, status: "running", live_actions: "applying" },
    }));
    await page.goto("/#/scan");
    await page.getByLabel("Staging day (live)").check();
    await page.getByRole("button", { name: "Start LIVE staging run" }).click();
    await page.getByLabel("Type STAGE LIVE to confirm").fill("STAGE LIVE");
    const launched = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/jobs"));
    await page.getByRole("button", { name: "Execute LIVE run" }).click();
    expect((await launched).postDataJSON()).toMatchObject({
      dry_run: false,
      scan_options: { approve_live_actions: true, pause_between_phases: false, skip_phases: ["malware_scan"] },
    });
    await expect(page.getByText(/Discovery finished/)).toBeVisible();
    const approved = page.waitForRequest("**/api/jobs/approval-test/control");
    await page.getByRole("button", { name: "Approve live file actions", exact: true }).click();
    expect((await approved).postDataJSON()).toEqual({ action: "continue" });
  });

  test("Scan tab shows flow presets including Almost full", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
    await page.goto("/#/scan");
    const preset = page.getByRole("combobox", { name: "Preset", exact: true });
    await expect(preset).toBeVisible();
    await expect(preset.locator("option").filter({ hasText: "Almost full" })).toHaveCount(1);
    await expect(preset.locator("option").filter({ hasText: "Full audit" })).toHaveCount(1);
  });

  test("live retry confirms the saved library and options it will submit", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("audiotheca.firstRunComplete", "1");
      localStorage.setItem("audiotheca.scanFlowDraft.v1", JSON.stringify({
        skipPhases: [], pauseBetweenPhases: false,
      }));
    });
    const record = {
      job_id: "failed-live", status: "failed", dry_run: 0, root: "/saved-library",
      stamp: null, exit_code: -9, error: "Engine exceeded active runtime",
      event_count: 1, started_at: 1, finished_at: 2,
      scan_options_json: JSON.stringify({
        skip_phases: ["malware_scan"], pause_between_phases: true, staging_root: "/saved-stage",
      }),
    };
    await page.route("**/api/jobs/history?*", (route) => route.fulfill({ json: { jobs: [record] } }));
    await page.route("**/api/jobs", (route) => route.fulfill({
      json: route.request().method() === "POST" ? { ...record, status: "running", dry_run: false } : [],
    }));
    await page.goto("/#/scan");
    await page.getByRole("button", { name: "Diagnostics", exact: true }).click();
    await page.getByText("Run details", { exact: true }).click();
    await page.getByRole("button", { name: "Review retry settings" }).click();
    await page.getByRole("button", { name: "Start LIVE staging run" }).click();
    await expect(page.getByText("Library: /saved-library", { exact: true })).toBeVisible();
    await expect(page.getByText("Staging: /saved-stage", { exact: true })).toBeVisible();
    await expect(page.getByText("Malware heuristics off · Pause after phases", { exact: true })).toBeVisible();
    await page.getByLabel("Type STAGE LIVE to confirm").fill("STAGE LIVE");
    const posted = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/jobs"));
    await page.getByRole("button", { name: "Execute LIVE run" }).click();
    expect((await posted).postDataJSON()).toMatchObject({
      root: "/saved-library", dry_run: false,
      scan_options: { approve_live_actions: true, pause_between_phases: true, skip_phases: ["malware_scan"], staging_root: "/saved-stage" },
    });
  });
});
