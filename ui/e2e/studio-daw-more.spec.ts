import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.use({
  launchOptions: {
    args: [
      "--enable-unsafe-swiftshader",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  },
  permissions: ["microphone"],
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

/** A one-note format 0 MIDI file: middle C for one beat at 120 BPM. */
function midiFile() {
  const track = [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0x90, 60, 100, 0x83, 0x60, 0x80, 60, 0, 0, 0xff, 0x2f, 0];
  return Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]);
}

async function bounceReport(page: Page) {
  await page.getByText("Bounce mix or stems…").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Bounce mix" }).click()]);
  await expect(page.locator(".daw-report-list")).toContainText("LUFS");
  return { download, report: await page.locator(".daw-report-list").innerText() };
}

test("writes notes in the piano roll and hears them in the bounce", async ({ page }) => {
  await page.getByRole("button", { name: "Add MIDI track" }).click();
  const roll = page.getByRole("region", { name: /^Piano roll · MIDI clip/ });
  await expect(roll).toBeVisible();
  const grid = roll.locator("svg.daw-roll-grid");
  await grid.scrollIntoViewIfNeeded();
  const scroller = roll.locator(".daw-roll-scroll");
  const box = (await scroller.boundingBox())!;
  // Two notes, one beat apart.
  await page.mouse.click(box.x + 80, box.y + box.height / 2);
  await page.mouse.click(box.x + 150, box.y + box.height / 2 - 24);
  await expect(roll).toContainText("2 notes");
  // Arrow up transposes the selected note; Ctrl+Z undoes it.
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Transpose");
  // The timeline clip shows the notes.
  await expect(page.locator(".daw-clip.is-midi .daw-clip-notes rect")).toHaveCount(2);

  // Export the clip as a MIDI file.
  const [mid] = await Promise.all([page.waitForEvent("download"), roll.getByRole("button", { name: "Export .mid" }).click()]);
  expect((await readFile((await mid.path())!)).toString("ascii", 0, 4)).toBe("MThd");

  // Solo the MIDI track: the bounce is not silent.
  await page.getByRole("button", { name: "Solo MIDI 1" }).click();
  const { report } = await bounceReport(page);
  expect(report).not.toMatch(/-∞ LUFS/);
});

test("imports a MIDI file onto a new instrument track", async ({ page }) => {
  await page.getByLabel("Import audio files").setInputFiles({ name: "riff.mid", mimeType: "audio/midi", buffer: midiFile() });
  await expect(page.getByRole("button", { name: /^riff · 1 MIDI clips/ })).toBeVisible();
  await expect(page.getByRole("region", { name: /^Piano roll · riff/ })).toContainText("1 notes");
  await expect(page.getByRole("combobox", { name: "Instrument preset" })).toHaveValue("Soft keys");
  await page.getByRole("combobox", { name: "Instrument preset" }).selectOption("Pluck");
  await expect(page.getByRole("button", { name: /^riff · 1 MIDI clips/ })).toContainText("Pluck");
});

test("automates the master volume", async ({ page }) => {
  await page.getByRole("button", { name: "Show automation for Master" }).click();
  const lane = page.getByRole("img", { name: /Volume automation for Master/ });
  await lane.scrollIntoViewIfNeeded();
  // Scrolling the lane into view can slide it under the sticky track headers.
  await page.locator(".daw-timeline").evaluate((el) => (el.scrollLeft = 0));
  await expect(lane).toHaveAttribute("aria-label", /0 points/);
  const box = (await lane.boundingBox())!;
  await page.mouse.click(box.x + 60, box.y + box.height * 0.2);
  await page.mouse.click(box.x + 300, box.y + box.height * 0.9);
  await expect(lane).toHaveAttribute("aria-label", /2 points/);
});

test("time-stretches a clip without losing the original", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Glass keys/ }).click();
  await page.getByText("Time and pitch").click();
  const speed = page.getByRole("slider", { name: "Speed" });
  await speed.focus();
  // Each step is 0.001 octaves; jump to half speed.
  await speed.evaluate((el: HTMLInputElement) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(el, "-1");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator(".daw-timepitch")).toContainText("50%");
  await page.locator(".daw-timepitch").getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("button", { name: /^Clip Glass keys, 0:00\.000 to 0:24\.000/ })).toBeVisible({ timeout: 30_000 });
  await page.locator(".daw-timepitch").getByRole("button", { name: "Reset" }).click();
  await expect(page.getByRole("button", { name: /^Clip Glass keys, 0:00\.000 to 0:12\.000/ })).toBeVisible();
});

test("records loop passes as takes and comps them", async ({ page }) => {
  await page.getByRole("button", { name: "Add track" }).click();
  await page.getByRole("button", { name: "Record-arm Audio 4" }).click();
  // Loop the first 1.5 seconds.
  await page.getByRole("combobox", { name: "Edit mode" }).selectOption("slip");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator(".daw-timeline").evaluate((el) => {
    el.scrollLeft = 0;
    el.scrollTop = 0;
  });
  const ruler = page.getByRole("slider", { name: "Timeline ruler" });
  const r = (await ruler.boundingBox())!;
  await page.keyboard.down("Shift");
  await page.mouse.move(r.x + 8, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + 98, r.y + r.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByRole("button", { name: "Loop", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByText("Recording", { exact: true }).click();
  await page.getByLabel("One-bar count-in").uncheck();
  await page.getByRole("button", { name: "● Record" }).click();
  await page.waitForTimeout(3600);
  await page.getByRole("button", { name: "Stop recording" }).click();
  const takes = page.getByRole("group", { name: /^Take \d+ on Audio 4/ });
  await expect(page.getByRole("button", { name: "Show takes for Audio 4" })).toHaveAttribute("aria-pressed", "true");
  expect(await takes.count()).toBeGreaterThanOrEqual(2);
  // Clicking the first take puts its pass into the comp.
  await page.getByRole("button", { name: /^Use Take 1$/ }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Use take");
});

test("saves a bounce into the library", async ({ page }) => {
  await bounceReport(page);
  await page.getByRole("button", { name: "Save to library" }).click();
  await expect(page.locator(".daw-export")).toContainText(/Saved to .*Studio Bounces/);
});

test("shows an imported video in sync with the playhead", async ({ page }) => {
  // Make a short WebM in the page and hand it to the video input.
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const g = canvas.getContext("2d")!;
    const stream = canvas.captureStream(15);
    const rec = new MediaRecorder(stream, { mimeType: "video/webm" });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start();
    for (let i = 0; i < 15; i++) {
      g.fillStyle = `hsl(${i * 20} 70% 50%)`;
      g.fillRect(0, 0, 160, 90);
      await new Promise((r) => setTimeout(r, 70));
    }
    rec.stop();
    await done;
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Import video file"]')!;
    const dt = new DataTransfer();
    dt.items.add(new File(parts, "film.webm", { type: "video/webm" }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.getByRole("region", { name: "Video" })).toBeVisible();
  await expect(page.getByRole("slider", { name: "Video film.webm start" })).toBeVisible();
  await page.getByRole("slider", { name: "Video film.webm start" }).press("ArrowRight");
  await expect(page.locator(".daw-video .daw-hint")).toContainText(/starts at 0:00\.[1-9]/);
  await page.getByRole("button", { name: "Remove video" }).click();
  await expect(page.getByRole("region", { name: "Video" })).toHaveCount(0);
});
