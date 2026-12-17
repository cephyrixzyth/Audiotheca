import { expect, test } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

function tone(frequency: number, seconds = 6) {
  const rate = 16_000;
  const frames = rate * seconds;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(9000 * Math.sin((i * Math.PI * 2 * frequency) / rate)), 44 + i * 2);
  return wav;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
});

test("plays a separated song as stems on a deck and mutes one", async ({ page }) => {
  const listing = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/browse" && response.ok());
  await page.getByRole("button", { name: "Browse folders" }).click();
  const directory = await (await listing).json();
  const root: string = directory.path || directory.entries.find((entry: { is_dir: boolean }) => entry.is_dir)?.path;
  expect(basename(root)).toBe("library");
  const song = join(root, "Stem Song.wav");
  const stemFolder = join(root, "Stems", "Stem Song");
  writeFileSync(song, tone(220));
  mkdirSync(stemFolder, { recursive: true });
  for (const [name, hz] of [["drums", 110], ["bass", 55], ["vocals", 440], ["other", 330]] as const) writeFileSync(join(stemFolder, name + ".wav"), tone(hz));
  try {
    const library = page.getByRole("region", { name: "DJ library" });
    await library.getByRole("searchbox", { name: "Search library audio" }).fill("Stem Song");
    await library.getByRole("button", { name: "Search", exact: true }).click();
    await library.getByRole("button", { name: "Load Stem Song.wav to Deck A" }).click();
    const deck = page.getByRole("region", { name: "Deck A" });
    const stems = deck.getByRole("group", { name: "Deck A stems" });
    await stems.getByRole("button", { name: "Play as 4 stems" }).click();
    await expect(stems.getByRole("slider", { name: "vocals level on Deck A" })).toBeVisible();
    await stems.getByRole("button", { name: "Mute vocals on Deck A" }).click();
    await expect(stems.getByRole("button", { name: "Mute vocals on Deck A" })).toHaveAttribute("aria-pressed", "true");
    await deck.getByRole("button", { name: "Play Deck A" }).click();
    await expect.poll(async () => Number(await deck.getByRole("slider", { name: "Deck A position" }).inputValue())).toBeGreaterThan(0.1);
    await deck.getByRole("button", { name: "Pause Deck A" }).click();
    await stems.getByRole("button", { name: "Full track" }).click();
    await expect(stems.getByRole("button", { name: "Play as 4 stems" })).toBeVisible();
  } finally {
    rmSync(song, { force: true });
    rmSync(join(root, "Stems"), { recursive: true, force: true });
  }
});
