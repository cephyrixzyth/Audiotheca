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

/** 16-bit mono WAV of short noise clicks at a tempo, with quieter off-beats. */
function clickTrack(bpm: number, seconds = 8, rate = 22050): Buffer {
  const n = Math.round(rate * seconds);
  const data = Buffer.alloc(n * 2);
  let seed = 11;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const half = 60 / bpm / 2;
  for (let k = 0; k * half < seconds; k++) {
    const start = Math.round((0.1 + k * half) * rate);
    const level = k % 2 === 0 ? 0.9 : 0.3;
    for (let i = 0; i < rate * 0.02 && start + i < n; i++) {
      data.writeInt16LE(Math.round(noise() * level * Math.exp(-i / (rate * 0.005)) * 32000), (start + i) * 2);
    }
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

test("hears the tempo of a sound in the Library and sets the Studio tempo from a clip", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const root = (await page.getByTitle(/[\\/]library$/).first().getAttribute("title")) ?? "";
  const folder = join(root, "zz-beats");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "groove loop.wav");
  writeFileSync(file, clickTrack(100));
  try {
    const search = page.getByRole("searchbox", { name: "Search paths" });
    await search.fill("groove loop");
    await search.press("Enter");
    await page.locator("button.linkish-btn", { hasText: /^groove loop\.wav$/ }).click();
    await page.getByText("Tempo and beats", { exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /BPM/ })).toContainText(/(99|100|101)(\.\d)? BPM/);
    await expect(page.getByRole("img", { name: /beats in the first/ })).toBeVisible();
    await page.getByRole("button", { name: /^Double:/ }).click();
    await expect(page.getByRole("status").filter({ hasText: /BPM/ })).toContainText("double of what was heard");

    await page.goto("/#/studio?path=" + encodeURIComponent(file));
    await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
    await page.getByRole("button", { name: "Add groove loop.wav" }).click();
    const clip = page.getByRole("button", { name: /^Clip groove loop\.wav/ });
    await clip.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Set project tempo from this clip" }).click();
    await expect.poll(async () => Number(await page.getByRole("spinbutton", { name: "Tempo" }).inputValue())).toBeGreaterThan(98.5);
    expect(Number(await page.getByRole("spinbutton", { name: "Tempo" }).inputValue())).toBeLessThan(101.5);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
