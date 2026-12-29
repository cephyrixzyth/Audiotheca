import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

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
  for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(9000 * Math.sin(i * Math.PI * 2 * frequency / rate)), 44 + i * 2);
  return wav;
}

async function libraryRoot(page: Page) {
  const listing = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/browse" && response.ok());
  await page.getByRole("button", { name: "Browse folders" }).click();
  const directory = await (await listing).json();
  return (directory.path || directory.entries.find((entry: { is_dir: boolean }) => entry.is_dir)?.path) as string;
}

const open = (page: Page, name: string) => page.locator("details.dj-tool > summary", { hasText: name }).click();

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
});

test("logs a track heard for ten seconds in the set history and saves its tracklist", async ({ page }) => {
  test.setTimeout(90_000);
  const a = page.getByRole("region", { name: "Deck A" });
  await a.getByLabel("Load audio for Deck A").setInputFiles({ name: "Night Owl - First Light.wav", mimeType: "audio/wav", buffer: tone(440, 16) });
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  await page.getByRole("slider", { name: "Crossfader" }).press("Home");
  await a.getByRole("button", { name: "Play Deck A" }).click();
  await open(page, "Set history");
  const played = page.getByRole("list", { name: "Tracks played" });
  await expect(played).toContainText("Night Owl – First Light", { timeout: 30_000 });
  await expect(played).toContainText("Deck A");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save tracklist" }).click()]);
  const text = await readFile((await download.path())!, "utf8");
  expect(text).toMatch(/01\. 00:00 Night Owl - First Light/);
});

test("plays hot cues 5 to 8 from the keyboard and switches pad modes", async ({ page }) => {
  const a = page.getByRole("region", { name: "Deck A" });
  await a.getByLabel("Load audio for Deck A").setInputFiles({ name: "pads.wav", mimeType: "audio/wav", buffer: tone(330) });
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  const position = a.getByRole("slider", { name: "Deck A position" });
  await position.press("ArrowRight");
  await a.getByRole("button", { name: "Set cue 5" }).click();
  await position.press("Home");
  expect(Number(await position.inputValue())).toBe(0);
  await page.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Shift+Digit1");
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(0);

  const mode = a.getByLabel("Deck A pad mode");
  await mode.selectOption("roll");
  await expect(a.getByRole("button", { name: /roll/i }).first()).toBeVisible();
  await mode.selectOption("sampler");
  await expect(a.getByRole("button", { name: /^Sampler pad 1/ })).toBeDisabled();
  await page.reload();
  await expect(page.getByLabel("Deck A pad mode")).toHaveValue("sampler");
});

test("imports a rekordbox collection, finds its files, suggests the next track and queues automix", async ({ page }) => {
  const root = await libraryRoot(page);
  const clip = await readFile(join(__dirname, "fixtures", "library-tone.opus"));
  await writeFile(join(root, "Warm Up.opus"), clip);
  await writeFile(join(root, "Peak Time.opus"), clip);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="2">
<TRACK TrackID="1" Name="Warm Up" Artist="Tester" AverageBpm="124.00" Tonality="Am" Location="file://localhost/D:/Old%20Drive/Music/Warm%20Up.opus">
<TEMPO Inizio="0.050" Bpm="124.00" Metro="4/4" Battito="1"/><POSITION_MARK Name="Drop" Type="0" Start="0.400" Num="0"/></TRACK>
<TRACK TrackID="2" Name="Peak Time" Artist="Tester" AverageBpm="125.00" Tonality="Em" Location="file://localhost/D:/Old%20Drive/Music/Peak%20Time.opus"/>
</COLLECTION><PLAYLISTS><NODE Type="0" Name="ROOT" Count="1">
<NODE Name="Friday" Type="1" KeyType="0" Entries="2"><TRACK Key="1"/><TRACK Key="2"/></NODE></NODE></PLAYLISTS></DJ_PLAYLISTS>`;
  const library = page.getByRole("region", { name: "DJ library" });
  await library.getByLabel("Import a DJ library or playlist").setInputFiles({ name: "collection.xml", mimeType: "text/xml", buffer: Buffer.from(xml) });
  await expect(library).toContainText("2 of 2 tracks found");
  await library.getByLabel("DJ playlist").selectOption({ index: 1 });
  await library.getByRole("button", { name: "Load Warm Up.opus to Deck A" }).click();
  const a = page.getByRole("region", { name: "Deck A" });
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  await expect(a.getByRole("button", { name: "Jump to cue 1" })).toBeVisible();
  await expect(a).toContainText("8A");

  await open(page, "Next track");
  const suggestions = page.getByRole("list", { name: "Suggested next tracks" });
  await expect(suggestions).toContainText("Peak Time");

  await open(page, "Automix");
  await library.getByRole("button", { name: "Queue Peak Time.opus for automix" }).click();
  await expect(page.getByRole("list", { name: "Automix queue" })).toContainText("Peak Time");
  await expect(page.getByRole("button", { name: "Start automix" })).toBeEnabled();
});
