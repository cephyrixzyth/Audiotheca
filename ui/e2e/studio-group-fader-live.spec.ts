import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
  });
  await page.setViewportSize({ width: 1440, height: 900 });
});

/** Groups the first two strips as "Rhythm" with a group fader in the given automation mode. */
async function groupFader(page: Page, mode: string) {
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByRole("tab", { name: "Mix" }).click();
  const mixer = page.getByRole("group", { name: "Mixer", exact: true });
  const [first, second] = await mixer.locator(".daw-strip header b").allTextContents();
  await page.getByRole("button", { name: "Arrange strips" }).click();
  await page.getByRole("button", { name: `Group ${first} with the next block` }).click();
  await page.getByLabel(`Name of ${first}, ${second}`).fill("Rhythm");
  await page.getByRole("button", { name: "Group fader: Rhythm" }).click();
  await page.getByRole("button", { name: "Done arranging" }).click();
  await page.getByLabel("Automation mode for group Rhythm").selectOption(mode);
  return {
    fader: page.getByRole("slider", { name: "Group volume Rhythm" }),
    level: page.getByRole("region", { name: "Group fader Rhythm" }).locator("output"),
  };
}

/** The group's volume lane: where its points sit (x in pixels along the timeline). */
async function lanePoints(page: Page) {
  await page.getByRole("tab", { name: "Arrange" }).click();
  const lane = page.getByRole("img", { name: /^Volume automation for Rhythm, / });
  if (!(await lane.count())) await page.getByRole("button", { name: "Show automation for group Rhythm" }).click();
  await expect(lane).toBeVisible();
  const xs = await lane.locator("circle").evaluateAll((els) => els.map((el) => Number(el.getAttribute("cx"))));
  await page.getByRole("tab", { name: "Mix" }).click();
  return xs;
}

const db = async (level: ReturnType<Page["locator"]>) => parseFloat((await level.textContent()) ?? "");
const play = (page: Page) => page.getByRole("button", { name: "Play mix" }).click();
const pause = (page: Page) => page.getByRole("button", { name: "Pause mix" }).click();
const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true });

/** Presses the mouse on the fader a fraction of the way down its travel, and leaves it held. */
async function grab(page: Page, fader: ReturnType<Page["locator"]>, down: number) {
  const box = (await fader.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = (f: number) => box.y + 10 + (box.height - 20) * f;
  await page.mouse.move(x, y(down));
  await page.mouse.down();
  // A short move makes it a drag, as a hand would.
  await page.mouse.move(x, y(down) + 2);
}

test("a Latch pass keeps the level after the release; Write records from the moment playback starts", async ({ page }) => {
  const { fader, level } = await groupFader(page, "latch");
  await play(page);
  await grab(page, fader, 0.5);
  await expect.poll(() => db(level)).toBeLessThan(-12);
  const held = await level.textContent();
  await page.mouse.up();
  await page.waitForTimeout(400);
  // Latch holds what the hand left until playback stops.
  await expect(level).toHaveText(held!);
  await pause(page);
  await expect(undo(page)).toHaveAttribute("title", "Undo Write automation");
  await expect(level).toHaveText(held!);
  const latched = await lanePoints(page);
  expect(latched.length).toBeGreaterThan(1);

  // Write needs no touch: it records the fader from the start of playback.
  await page.getByLabel("Automation mode for group Rhythm").selectOption("write");
  await page.getByRole("button", { name: "Return to start" }).click();
  await play(page);
  await page.waitForTimeout(400);
  await pause(page);
  const written = await lanePoints(page);
  expect(written[0]).toBe(0);
});

test("a Touch pass over a drawn lane shows the hand, then hands back to the lane", async ({ page }) => {
  const { fader, level } = await groupFader(page, "latch");
  // First pass: a lane that sits low for the whole pass.
  await play(page);
  await grab(page, fader, 0.9);
  await expect.poll(() => db(level)).toBeLessThan(-30);
  await page.mouse.up();
  await page.waitForTimeout(1500);
  await pause(page);
  const low = await db(level);
  const before = await lanePoints(page);

  await page.getByLabel("Automation mode for group Rhythm").selectOption("touch");
  await page.getByRole("button", { name: "Return to start" }).click();
  await play(page);
  await page.waitForTimeout(500);
  await expect.poll(() => db(level)).toBeLessThan(-30);
  // Held near the top, the fader shows the hand and not the old lane under it.
  await grab(page, fader, 0.15);
  await expect.poll(() => db(level)).toBeGreaterThan(-6);
  await page.waitForTimeout(200);
  expect(await db(level)).toBeGreaterThan(-6);
  await page.mouse.up();
  // Let go: the lane takes over again, and nothing keeps writing.
  await expect.poll(() => db(level)).toBeCloseTo(low, 0);
  await page.waitForTimeout(300);
  expect(await db(level)).toBeCloseTo(low, 0);
  await pause(page);

  const after = await lanePoints(page);
  expect(after.length).toBeGreaterThan(before.length);
  // The touch was one pass: one undo brings the first lane back.
  await undo(page).click();
  expect(await lanePoints(page)).toEqual(before);
});

test("a controller records a Touch pass on a group fader and lets go when it rests", async ({ page }) => {
  await page.addInitScript(() => {
    const port = { id: "fake", name: "Test controller", onmidimessage: null as null | ((e: { data: Uint8Array }) => void) };
    const access = { inputs: new Map([["fake", port]]), onstatechange: null };
    Object.defineProperty(navigator, "requestMIDIAccess", { value: async () => access, configurable: true });
    (window as unknown as { midiSend: (b: number[]) => void }).midiSend = (b) => port.onmidimessage?.({ data: new Uint8Array(b) });
  });
  const send = (value: number) => page.evaluate((v) => (window as unknown as { midiSend: (b: number[]) => void }).midiSend([0xb0, 30, v]), value);
  const { fader, level } = await groupFader(page, "touch");
  await page.getByRole("tab", { name: "Arrange" }).click();
  await page.getByText("Recording", { exact: true }).click();
  await page.getByText(/^MIDI controller mappings/).click();
  await page.getByRole("combobox", { name: "Control strip" }).selectOption({ label: "Group Rhythm" });
  await page.getByRole("combobox", { name: "Control to map" }).selectOption({ label: "Volume" });
  await page.getByRole("button", { name: "Learn" }).click();
  await send(100);
  await expect(page.getByRole("list", { name: "MIDI mappings" })).toContainText("Group Rhythm · Volume");
  await page.getByRole("tab", { name: "Mix" }).click();
  const rest = await level.textContent();

  await play(page);
  await page.waitForTimeout(300);
  for (const v of [60, 40, 20, 0]) {
    await send(v);
    await page.waitForTimeout(60);
  }
  await expect(fader).toHaveValue("-60");
  // The controller rests: the pass ends by itself and the fader goes back to where it stood.
  await expect(level).toHaveText(rest!);
  await pause(page);
  await expect(undo(page)).toHaveAttribute("title", "Undo Write automation");
  expect((await lanePoints(page)).length).toBeGreaterThan(2);
});

test("a Latch pass carries on round the loop", async ({ page }) => {
  const { fader, level } = await groupFader(page, "latch");
  await page.getByRole("button", { name: "Loop", exact: true }).click();
  const playhead = page.getByRole("slider", { name: "Playhead" });
  // The demo loop runs from 0 to 6 s. Start inside it, far enough from its end
  // that a slow machine still touches the fader before the wrap.
  await playhead.fill("4.4");
  await play(page);
  await fader.focus();
  await fader.press("ArrowDown");
  expect(Number(await playhead.inputValue())).toBeGreaterThanOrEqual(4.4);
  for (let i = 1; i < 30; i++) await fader.press("ArrowDown");
  await expect(level).toHaveText("-3.0 dB");
  // Round the loop's end and a little way into the next pass.
  await expect.poll(async () => Number(await playhead.inputValue()), { timeout: 8000 }).toBeLessThan(4);
  await page.waitForTimeout(300);
  await expect(level).toHaveText("-3.0 dB");
  await pause(page);
  await expect(level).toHaveText("-3.0 dB");
  const xs = await lanePoints(page);
  // Written both before the loop's end and again from its start.
  expect(xs[0]).toBe(0);
  expect(xs[xs.length - 1]).toBeGreaterThan(xs[0] + 100);
});
