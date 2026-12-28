import { expect, test } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

test.use({ viewport: { width: 1400, height: 1000 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
  });
});

/** A 16-bit mono WAV of a decaying low sine: a kick drum. */
function kickWav(seconds = 0.5): Buffer {
  const rate = 22050;
  const n = Math.round(rate * seconds);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const phase = 2 * Math.PI * (50 * t + 3 * (1 - Math.exp(-t / 0.05)));
    data.writeInt16LE(Math.round(Math.sin(phase) * Math.exp(-t / 0.12) * 30000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test("swaps a Library clip in Studio for a similar sound, keeping its place", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const root = (await page.getByTitle(/[\\/]library$/).first().getAttribute("title")) ?? "";
  expect(root).toMatch(/library$/);
  const folder = join(root, "zz-swap-similar");
  mkdirSync(folder, { recursive: true });
  const first = join(folder, "kick one.wav");
  const second = join(folder, "kick two.wav");
  writeFileSync(first, kickWav(0.5));
  writeFileSync(second, kickWav(0.3));
  try {
    // The index is built from real folders elsewhere; here it answers with the second kick.
    await page.route(/\/api\/samples\/similar\?/, (route) =>
      route.fulfill({
        json: {
          query: first,
          duration_s: 0.5,
          method: "features",
          results: [{ path: second, name: "kick two.wav", folder, score: 0.91, duration_s: 0.3 }],
        },
      }),
    );
    await page.goto("/#/studio?path=" + encodeURIComponent(first));
    await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
    await page.getByRole("button", { name: "Add kick one.wav" }).click();
    const clip = page.getByRole("button", { name: /^Clip kick one\.wav/ });
    await expect(clip).toHaveCount(1);

    await clip.click({ button: "right" });
    await page.getByRole("menu", { name: "Clip actions" }).getByRole("menuitem", { name: "Swap for a similar sound…" }).click();
    const dialog = page.getByRole("dialog", { name: /Swap .kick one\.wav. for a similar sound/ });
    await expect(dialog.getByText("91% alike")).toBeVisible();
    await dialog.getByRole("button", { name: "Use kick two.wav" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: /^Clip kick two\.wav/ })).toHaveCount(1);
    await expect(clip).toHaveCount(0);

    // Demo clips came from no Library file, so they offer no swap.
    await page.getByRole("button", { name: /^Clip Glass keys/ }).first().click({ button: "right" });
    await expect(page.getByRole("menu", { name: "Clip actions" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Swap for a similar sound…" })).toHaveCount(0);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
