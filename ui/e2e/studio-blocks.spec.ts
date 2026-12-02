import { test, expect } from "@playwright/test";

test.use({
  launchOptions: { args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader", "--autoplay-policy=no-user-gesture-required"] },
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("makes linked copies that share edits, and reverses clips", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Glass keys/ }).click();
  await page.getByRole("button", { name: "Linked copy" }).click();
  const linked = page.getByRole("button", { name: /^Clip Glass keys.*, linked/ });
  await expect(linked).toHaveCount(2);
  await expect(page.locator(".daw-clip-inspector")).toContainText("Linked with 1 other clip");
  // Reversing one reverses both.
  await page.getByLabel("Reverse").check();
  await expect(page.getByRole("button", { name: /^Clip Glass keys.*reversed, linked/ })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Reverse clip");
  await page.getByRole("button", { name: "Unlink" }).click();
  await expect(linked).toHaveCount(0);
});

test("bounces a track in place onto a new audio track", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Low tide/ }).click();
  await page.getByRole("button", { name: "Bounce in place" }).click();
  await expect(page.getByRole("button", { name: /^Clip Low tide \(bounced\)/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Bounce track in place");
  await expect(page.getByRole("button", { name: "Mute Low tide", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("jumps around the session from the map", async ({ page }) => {
  const map = page.getByRole("slider", { name: "Session map" });
  await expect(map).toBeVisible();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2);
  await expect.poll(() => page.locator(".daw-timeline").evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await map.focus();
  await page.keyboard.press("Home");
  await expect.poll(() => page.locator(".daw-timeline").evaluate((el) => el.scrollLeft)).toBe(0);
});

test("adds the new effects and toggles the master soft clipper", async ({ page }) => {
  await page.getByRole("tab", { name: "Mix" }).click();
  await page.getByRole("combobox", { name: "Add insert to Low tide" }).selectOption("filter");
  await expect(page.getByRole("region", { name: "Filter (sweepable) settings" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Filter (sweepable) settings" })).toContainText("Low-pass");
  await page.getByRole("combobox", { name: "Preset" }).selectOption({ label: "Wobble" });
  await page.getByRole("combobox", { name: "Add insert to Glass keys" }).selectOption("resonator");
  await expect(page.getByRole("region", { name: "Resonator settings" })).toBeVisible();
  const soft = page.getByLabel("Soft clip");
  await expect(soft).toBeChecked();
  await soft.uncheck();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Soft clipper off");
});

test("inserts and removes time across every track", async ({ page }) => {
  // The demo's clips start at zero, so a bar inserted at the start pushes them all along.
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Command search" }).fill("insert a bar");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Clip Low tide, 0:01\.500 to/ })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Command search" }).fill("remove the loop range");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Clip Low tide, 0:00\.000 to/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Remove bar");
});
