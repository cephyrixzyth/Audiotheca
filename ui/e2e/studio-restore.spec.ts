import { test, expect } from "@playwright/test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
    localStorage.removeItem("audiotheca.studio.layouts.v1");
    localStorage.removeItem("audiotheca.studio.racks");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("Restoration layout checks a clip, applies a repair chain and removes it again", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Restoration" });
  const panel = page.locator('[data-studio-panel="restore"]');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("img", { name: "Spectrogram of the clip" })).toBeVisible();
  await expect(panel.locator(".daw-spectral-wait")).toHaveCount(0);

  await panel.getByRole("button", { name: "Check audio" }).click();
  await expect(panel.getByRole("region", { name: "Health check" })).toContainText("noise floor");

  await panel.getByLabel("Repair preset").selectOption({ label: "Vinyl record" });
  await expect(panel.getByRole("list", { name: "Repair chain" }).locator("> li")).toHaveCount(4);
  await panel.getByLabel("Add a repair module").selectOption({ label: "Normalize" });
  await expect(panel.getByLabel("Normalize By")).toBeVisible();

  // Drag a box in the spectrogram and repair it.
  await panel.locator(".daw-spectral-view").scrollIntoViewIfNeeded();
  const box = (await panel.locator(".daw-spectral-view").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.5, { steps: 5 });
  await page.mouse.up();
  await panel.getByRole("button", { name: "Repair", exact: true }).click();
  await expect(panel.getByRole("list", { name: "Repair chain" })).toContainText("Spectral edit");

  await panel.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(panel.getByRole("status")).toHaveCount(0, { timeout: 30_000 });

  await panel.getByRole("button", { name: "Apply to clip" }).click();
  await expect(panel.getByRole("list", { name: "What the chain did" })).toContainText("De-click", { timeout: 60_000 });
  await expect(panel.locator(".daw-restore-head")).toContainText("restored");
  await expect(panel.getByRole("button", { name: "Apply again" })).toBeVisible();
  await panel.getByRole("button", { name: "Remove restoration" }).click();
  await expect(panel.locator(".daw-restore-head")).not.toContainText("restored");
});

test("Sound designer adds variations on a new track and re-renders a generated clip", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Sound design" });
  const panel = page.locator('[data-studio-panel="sounds"]');
  await expect(panel).toBeVisible();
  await panel.getByRole("radio", { name: "Laser" }).click();
  await panel.getByLabel("How many variations").fill("3");
  const tracks = page.locator(".daw-track-name");
  const before = await tracks.count();
  await panel.getByRole("button", { name: "Add variations" }).click();
  await expect(tracks).toHaveCount(before + 1);
  await expect(page.getByRole("button", { name: /^Laser takes · 3 clips/ })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Update selected clip" })).toBeEnabled();
  await panel.getByRole("button", { name: "Update selected clip" }).click();
  await expect(panel.getByRole("radio", { name: "Laser" })).toHaveAttribute("aria-checked", "true");
});

test("an insert chain saves as a rack and loads onto another strip", async ({ page }) => {
  await page.keyboard.press("2");
  const add = page.getByLabel(/^Add insert to /).first();
  await add.selectOption({ label: "Vocal chain (4)" });
  const inserts = page.locator(".daw-inserts").first();
  await expect(inserts.locator(".daw-insert")).toHaveCount(4);
  await expect(inserts).toContainText("De-esser");
  await inserts.getByRole("button", { name: "Save as rack" }).click();
  await page.getByLabel("Rack name").fill("My voice");
  await page.getByRole("button", { name: "Save rack" }).click();
  const second = page.locator(".daw-inserts").nth(1);
  await second.getByLabel(/^Add insert to /).selectOption({ label: "★ My voice (4)" });
  await expect(second.locator(".daw-insert")).toHaveCount(4);
});
