import { expect, test, type Page } from "@playwright/test";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

async function libraryRoot(page: Page): Promise<string> {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  return (await page.getByTitle(/[\\/]library$/).first().getAttribute("title")) ?? "";
}

/** A one-bar C major arpeggio at 120 BPM. */
function midiBytes(): Buffer {
  const events: number[] = [0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20];
  for (const note of [60, 64, 67, 72]) events.push(0x00, 0x90, note, 100, 0x60, 0x80, note, 0);
  events.push(0x00, 0xff, 0x2f, 0x00);
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 0x60];
  const len = events.length;
  return Buffer.from([...header, 0x4d, 0x54, 0x72, 0x6b, (len >> 24) & 255, (len >> 16) & 255, (len >> 8) & 255, len & 255, ...events]);
}

test("keeps notes and markers on a file and analyses it from the Library", async ({ page }) => {
  await libraryRoot(page);
  const search = page.getByRole("searchbox", { name: "Search paths" });
  await search.fill("kick_120bpm");
  await search.press("Enter");
  await page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ }).click();

  await page.getByText("Notes and markers", { exact: true }).click();
  await page.getByPlaceholder("Only you see these notes").fill("Punchy, use for the intro");
  await page.getByRole("textbox", { name: "Marker label" }).fill("Hit");
  await page.getByRole("spinbutton", { name: "Marker start in seconds" }).fill("0.1");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: "Delete marker Hit" })).toBeVisible();

  await page.getByText("Key, chords and sections", { exact: true }).click();
  await expect(page.locator(".tools-analysis .health-stats")).toContainText(/Kind\s*(one-shot|loop|phrase|track)/, { timeout: 30_000 });
});

test("splits an album with a CUE sheet and finds MIDI files", async ({ page }) => {
  const root = await libraryRoot(page);
  const cueFolder = join(root, "zz-cue");
  const midiFolder = join(root, "zz-midi");
  mkdirSync(cueFolder, { recursive: true });
  mkdirSync(midiFolder, { recursive: true });
  copyFileSync(join(root, "a", "UnknownVendor", "MysteryPack", "ambience_loop.wav"), join(cueFolder, "album.wav"));
  writeFileSync(join(cueFolder, "album.cue"), [
    'PERFORMER "Test Artist"', 'TITLE "Test Album"', 'FILE "album.wav" WAVE',
    "  TRACK 01 AUDIO", '    TITLE "First"', "    INDEX 01 00:00:00",
    "  TRACK 02 AUDIO", '    TITLE "Second"', "    INDEX 01 00:00:30", "",
  ].join("\n"));
  writeFileSync(join(midiFolder, "arp C 120bpm.mid"), midiBytes());
  try {
    await page.goto("/#/system/library-tools");
    await page.getByRole("tab", { name: "CUE sheets" }).click();
    const folder = page.getByPlaceholder("Choose a folder").first();
    await folder.fill(cueFolder);
    await folder.press("Enter");
    await page.getByRole("button", { name: "Open" }).click();
    await expect(page.getByText("Test Artist – Test Album")).toBeVisible();
    await page.getByRole("button", { name: "Split into 2 tracks" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Split" }).click();
    await expect(page.getByText(/Wrote 2 tracks to/)).toBeVisible({ timeout: 30_000 });
    await page.getByText(/^Recent changes/).click();
    await page.getByRole("button", { name: "Undo" }).first().click();
    await expect(page.getByText(/Removed 2 track files/)).toBeVisible();

    await page.getByRole("tab", { name: "MIDI files" }).click();
    const midi = page.getByPlaceholder("Choose a folder").first();
    await midi.fill(midiFolder);
    await midi.press("Enter");
    await expect(page.getByText(/Indexed 1 MIDI file/)).toBeVisible();
    await page.getByRole("cell", { name: "arp C 120bpm", exact: true }).click();
    await expect(page.getByRole("img", { name: /Piano roll/ }).or(page.getByLabel(/Piano roll/))).toBeVisible();
    await expect(page.locator(".tools-midi")).toContainText("120");

    await page.getByRole("tab", { name: "Listening" }).click();
    await expect(page.getByRole("heading", { name: "ListenBrainz" })).toBeVisible();
    await page.getByRole("tab", { name: "Plugin updates" }).click();
    await expect(page.getByRole("button", { name: "Check now" })).toBeVisible();
  } finally {
    rmSync(cueFolder, { recursive: true, force: true });
    rmSync(midiFolder, { recursive: true, force: true });
  }
});

test("opens every library tool", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/#/system/library-tools");
  for (const [tab, heading] of [
    ["Album lookup", "Album lookup"], ["Tempo and key", "Tempo and key"], ["Rename from tags", "Rename from tags"], ["CUE sheets", "CUE sheets"],
    ["UCS editor", "UCS editor"], ["Sample packs", "Sample packs"], ["MIDI files", "MIDI files"], ["Presets", "Presets"],
    ["Listening", "Listening"], ["Plugin updates", "Plugin updates"], ["Offsite copies", "Offsite copies"],
  ]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    if (process.env.TOOLS_SHOTS) await page.screenshot({ path: `${process.env.TOOLS_SHOTS}/${tab.replace(/\W+/g, "-")}.png`, fullPage: true });
  }
  expect(errors).toEqual([]);
});
