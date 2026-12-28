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

/** 16-bit mono WAV of a short melody: C4, E4, G4, C5. */
function melody(rate = 22050): Buffer {
  const seq = [60, 64, 67, 72];
  const each = 0.35;
  const n = Math.round(rate * each * seq.length);
  const data = Buffer.alloc(n * 2);
  seq.forEach((midi, k) => {
    const hz = 440 * 2 ** ((midi - 69) / 12);
    const len = Math.round(rate * (each - 0.05));
    for (let i = 0; i < len; i++) {
      const env = Math.min(1, i / 100, (len - i) / 100);
      const v = 0.5 * env * Math.sin((2 * Math.PI * hz * i) / rate);
      data.writeInt16LE(Math.round(v * 32000), (Math.round(k * each * rate) + i) * 2);
    }
  });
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

test("converts a melody clip into notes on a new MIDI track", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const root = (await page.getByTitle(/[\\/]library$/).first().getAttribute("title")) ?? "";
  const folder = join(root, "zz-to-midi");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "lead line.wav");
  writeFileSync(file, melody());
  try {
    await page.goto("/#/studio?path=" + encodeURIComponent(file));
    await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
    await page.getByRole("button", { name: "Add lead line.wav" }).click();
    await page.getByRole("button", { name: /^Clip lead line\.wav/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Convert to MIDI" }).click();
    await page.getByRole("menuitem", { name: "Melody (one note at a time)" }).click();
    await expect(page.getByRole("button", { name: /^lead line notes ·/ })).toBeVisible();
    const midiClip = page.getByRole("button", { name: /^MIDI clip lead line \(MIDI\)/ });
    await expect(midiClip).toBeVisible();
    await midiClip.dblclick();
    const roll = page.getByRole("region", { name: /^Piano roll/ });
    await expect(roll.locator("rect.daw-roll-note")).toHaveCount(4);
    await expect(roll.locator("rect.daw-roll-note title")).toHaveText([/^C4/, /^E4/, /^G4/, /^C5/]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
