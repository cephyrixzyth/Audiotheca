import { expect, test } from "@playwright/test";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("previews where converted copies go, then converts them without touching the originals", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const root = (await page.getByTitle(/[\\/]library$/).first().getAttribute("title")) ?? "";
  const folder = join(root, "zz-convert");
  mkdirSync(folder, { recursive: true });
  const source = join(root, "a", "AcmeAudio", "SynthOne", "kick_120bpm_C.wav");
  copyFileSync(source, join(folder, "convert me.wav"));
  try {
    const search = page.getByRole("searchbox", { name: "Search paths" });
    await search.fill("convert me");
    await search.press("Enter");
    await page.locator("button.linkish-btn", { hasText: /^convert me\.wav$/ }).click();
    await page.getByRole("button", { name: "Convert…" }).click();
    const dialog = page.getByRole("dialog", { name: "Convert 1 file" });
    await dialog.getByRole("combobox", { name: "Format" }).selectOption("flac");
    await expect(dialog.getByRole("table", { name: "Files that will be written" })).toContainText("convert me.flac");
    await expect(dialog).toContainText(/Converted[\\/]FLAC/);
    const available = await dialog.getByRole("button", { name: "Convert 1 file" }).count();
    if (!available) {
      await expect(dialog).toContainText("needs ffmpeg");
      return;
    }
    await dialog.getByRole("button", { name: "Convert 1 file" }).click();
    await expect(dialog.getByRole("status")).toContainText("Converted 1 file.");
    expect(existsSync(join(folder, "Converted", "FLAC", "convert me.flac"))).toBe(true);
    expect(existsSync(join(folder, "convert me.wav"))).toBe(true);
    await dialog.getByRole("button", { name: "Close" }).first().click();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
