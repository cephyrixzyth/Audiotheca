import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

function tone(frequency: number) {
  const rate = 16_000;
  const frames = rate * 6;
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
  for (let i = 0; i < frames; i++) {
    wav.writeInt16LE(Math.round(9000 * Math.sin(i * Math.PI * 2 * frequency / rate)), 44 + i * 2);
  }
  return wav;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
});

test("loads both decks, syncs tempo, recalls a hot cue and records the master mix", async ({ page }) => {
  const a = page.getByRole("region", { name: "Deck A" });
  const b = page.getByRole("region", { name: "Deck B" });
  await a.getByLabel("Load audio for Deck A").setInputFiles({ name: "one.wav", mimeType: "audio/wav", buffer: tone(440) });
  await b.getByLabel("Load audio for Deck B").setInputFiles({ name: "two.wav", mimeType: "audio/wav", buffer: tone(660) });
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  await expect(b.getByRole("button", { name: "Play Deck B" })).toBeEnabled();
  await a.getByLabel("Deck A track BPM").fill("120");
  await a.getByLabel("Deck A track BPM").press("Enter");
  await b.getByLabel("Deck B track BPM").fill("100");
  await b.getByLabel("Deck B track BPM").press("Enter");
  await b.getByRole("button", { name: "Sync to Deck A" }).click();
  await expect(b.getByLabel("Deck B effective BPM")).toHaveText("120.0 BPM");

  const position = a.getByRole("slider", { name: "Deck A position" });
  await position.press("ArrowRight");
  await a.getByRole("button", { name: "Set cue 1" }).click();
  await position.press("Home");
  await a.getByRole("button", { name: "Jump to cue 1" }).click();
  expect(Number(await position.inputValue())).toBeGreaterThan(0);
  await a.getByLabel("Deck A loop length").selectOption("4");
  await a.getByRole("button", { name: "Loop Deck A" }).click();
  await expect(a.getByRole("button", { name: "Loop Deck A" })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("slider", { name: "Crossfader" }).press("Home");
  await page.getByRole("button", { name: "Record mix" }).click();
  await a.getByRole("button", { name: "Play Deck A" }).click();
  await b.getByRole("button", { name: "Play Deck B" }).click();
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(0.65);
  await page.getByRole("button", { name: "Stop mix recording" }).click();
  const recording = page.getByRole("link", { name: "Download mix" });
  const [download] = await Promise.all([page.waitForEvent("download"), recording.click()]);
  const bytes = await readFile((await download.path())!);
  const result = await page.evaluate(async (samples) => {
    const ctx = new OfflineAudioContext(1, 128, 16000);
    const audio = await ctx.decodeAudioData(Uint8Array.from(samples).buffer);
    const channel = audio.getChannelData(0);
    const powerAt = (hz: number) => {
      let real = 0, imaginary = 0;
      for (let i = 0; i < channel.length; i++) {
        const phase = 2 * Math.PI * i * hz / audio.sampleRate;
        real += channel[i] * Math.cos(phase);
        imaginary += channel[i] * Math.sin(phase);
      }
      return Math.hypot(real, imaginary) / channel.length;
    };
    return { duration: audio.duration, left: powerAt(440), right: powerAt(660 * 1.2) };
  }, Array.from(bytes));
  expect(result.duration).toBeGreaterThan(0.5);
  expect(result.left).toBeGreaterThan(0.025);
  expect(result.right).toBeLessThan(result.left / 10);

  await page.getByRole("link", { name: "Workstation", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  await page.getByRole("tab", { name: "Library", exact: true }).click();
  await expect(page.getByRole("region", { name: "Library explorer" })).toBeVisible();
  await page.getByRole("tab", { name: "Studio", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Studio", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await expect(recording).toBeVisible();
});

test("browses a disposable library and loads a real streamed track into a deck", async ({ page }) => {
  const listing = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/browse" && response.ok());
  await page.getByRole("button", { name: "Browse folders" }).click();
  const directory = await (await listing).json();
  const root = directory.path || directory.entries.find((entry: { is_dir: boolean }) => entry.is_dir)?.path;
  expect(basename(root)).toBe("library");
  expect(basename(dirname(root))).toMatch(/^audiotheca-browser-/);
  const filename = "DJ library tone.wav";
  await writeFile(join(root, filename), tone(330));
  const library = page.getByRole("region", { name: "DJ library" });
  await library.getByRole("searchbox", { name: "Search library audio" }).fill("DJ library tone");
  await library.getByRole("button", { name: "Search", exact: true }).click();
  await library.getByRole("button", { name: `Load ${filename} to Deck B` }).click();
  const deck = page.getByRole("region", { name: "Deck B" });
  await expect(deck.getByText(filename, { exact: true })).toBeVisible();
  await deck.getByRole("button", { name: "Play Deck B" }).click();
  await expect.poll(async () => Number(await deck.getByRole("slider", { name: "Deck B position" }).inputValue())).toBeGreaterThan(0.1);
});

test("runs a Workstation command when DJ mode was opened directly", async ({ page }) => {
  await page.reload();
  await expect(page.getByRole("region", { name: "DJ mode", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Command search" }).fill("add audio track");
  await page.getByRole("option", { name: "Add audio track Studio", exact: true }).click();
  await expect(page.getByRole("link", { name: "Workstation", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: /^Audio \d+ ·/ })).toBeVisible();
});
