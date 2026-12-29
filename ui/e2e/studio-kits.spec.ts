import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
    localStorage.removeItem("audiotheca.studio.layouts.v1");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("sample kits slice a clip, make a slice sampler and export a kit", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Sound design" });
  const kits = page.locator('[data-studio-panel="kits"]');
  await kits.scrollIntoViewIfNeeded();
  await expect(kits.locator(".kit-wave")).toBeVisible();
  await kits.getByLabel("Slice mode").selectOption("equal");
  await kits.getByLabel("Slice parts").fill("4");
  await expect(kits.locator(".kit-cut")).toHaveCount(4);
  await kits.getByRole("button", { name: "Add slices to kit" }).click();
  await expect(kits.locator(".kit-pad")).toHaveCount(4);
  await kits.locator(".kit-pad").nth(1).click();
  await kits.getByText("Loop while held").click();
  await expect(kits.locator(".kit-pad.is-loop")).toHaveCount(1);
  if (process.env.KIT_SHOT) await kits.screenshot({ path: process.env.KIT_SHOT });

  for (const format of ["sfz", "octatrack"]) {
    await kits.getByLabel("Kit format").selectOption(format);
    const download = page.waitForEvent("download");
    await kits.getByRole("button", { name: "Export kit" }).click();
    expect((await download).suggestedFilename()).toBe("My kit.zip");
  }

  const tracks = await page.locator(".daw-track-head").count();
  await kits.getByRole("button", { name: "Make a slice sampler" }).click();
  await expect(page.locator(".daw-track-head")).toHaveCount(tracks + 1);
});
