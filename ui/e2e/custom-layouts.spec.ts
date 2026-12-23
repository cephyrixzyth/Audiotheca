import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
  });
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("DJ mode runs five decks, moves blocks and keeps the layout", async ({ page }) => {
  await page.goto("/#/studio");
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await page.getByLabel("Number of decks").selectOption("5");
  for (const id of ["A", "B", "C", "D", "E"]) {
    await expect(page.getByRole("region", { name: `Deck ${id}`, exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: `Channel ${id}` })).toBeVisible();
  }
  await expect(page.getByRole("region", { name: "Deck F", exact: true })).toHaveCount(0);

  // Deck E goes through the mixer without the crossfader; C stays on the left.
  const e = page.getByRole("region", { name: "Channel E" });
  await e.getByRole("radio", { name: "Deck E: Not on the crossfader" }).click();
  await expect(e.getByRole("radio", { name: "Deck E: Not on the crossfader" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".dj-crossfade-track b").first()).toHaveText("A C");

  // Arrange: move deck E up to its own row at the top.
  await page.getByRole("button", { name: "Arrange", exact: true }).click();
  await page.getByRole("button", { name: "Move Deck E up a row" }).click();
  const deckE = page.getByRole("region", { name: "Deck E", exact: true });
  const deckA = page.getByRole("region", { name: "Deck A", exact: true });
  expect((await deckE.boundingBox())!.y).toBeLessThan((await deckA.boundingBox())!.y);
  await expect(page.getByLabel("DJ layout")).toHaveValue("");

  // Group decks A and B and name the group.
  await page.getByRole("button", { name: "Group Deck A with the next block" }).click();
  await page.getByLabel("Name of Deck A, Deck B").fill("Main pair");
  await expect(page.getByRole("region", { name: "Main pair" })).toBeVisible();

  // Drag the master section out of the mixer into a new row.
  await page.locator('[data-item="master"] .arr-handle').dragTo(page.getByText("Drop here for a new row"));
  const master = page.locator('[data-item="master"]');
  const mixer = page.getByRole("region", { name: "DJ mixer" });
  expect((await master.boundingBox())!.y).toBeGreaterThan((await mixer.boundingBox())!.y + (await mixer.boundingBox())!.height - 1);

  await page.getByRole("button", { name: "Save layout…" }).click();
  await page.getByLabel("DJ layout name").fill("Five deck set");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByLabel("DJ layout")).toHaveValue("Five deck set");
  await page.getByRole("button", { name: "Done arranging" }).click();

  await page.reload();
  await expect(page.getByLabel("Number of decks")).toHaveValue("5");
  await expect(page.getByRole("region", { name: "Main pair" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Channel E" }).getByRole("radio", { name: "Deck E: Not on the crossfader" }))
    .toHaveAttribute("aria-checked", "true");
  await expect(page.getByLabel("DJ layout")).toHaveValue("Five deck set");

  // Back to two decks with a built-in layout.
  await page.getByLabel("Number of decks").selectOption("2");
  await page.getByLabel("DJ layout").selectOption("club-mixer");
  await expect(page.getByRole("region", { name: "Deck C", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "DJ mixer" })).toBeVisible();
});

test("Studio mixer strips group, stack in rows and go compact", async ({ page }) => {
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByRole("tab", { name: "Mix" }).click();
  const mixer = page.getByRole("group", { name: "Mixer", exact: true });
  const strips = mixer.locator(".daw-strip");
  const names = await strips.locator("header b").allTextContents();
  expect(names.length).toBeGreaterThan(2);
  const [first, second, third] = names;

  await page.getByRole("button", { name: "Arrange strips" }).click();
  await page.getByRole("button", { name: `Group ${first} with the next block` }).click();
  await page.getByLabel(`Name of ${first}, ${second}`).fill("Group one");
  await page.getByRole("button", { name: "Compact strips: fader, meter, mute and solo only: Group one" }).click();
  await page.getByRole("button", { name: "Move Group one down a row" }).click();
  await page.getByRole("button", { name: "Done arranging" }).click();

  const group = page.getByRole("region", { name: "Group one" });
  await expect(group).toBeVisible();
  const firstStrip = page.getByRole("region", { name: `Channel ${first}` });
  const thirdStrip = page.getByRole("region", { name: `Channel ${third}` });
  expect((await firstStrip.boundingBox())!.y).toBeGreaterThan((await thirdStrip.boundingBox())!.y);
  await expect(firstStrip.getByRole("slider", { name: `Volume ${first}` })).toBeVisible();
  await expect(firstStrip.getByLabel(`Automation mode for ${first}`)).toHaveCount(0);
  await expect(thirdStrip.getByLabel(`Automation mode for ${third}`)).toBeVisible();

  await group.getByRole("button", { name: "Fold Group one" }).click();
  await expect(firstStrip).toHaveCount(0);
  await page.getByRole("button", { name: "Show Group one" }).click();
  await expect(firstStrip).toBeVisible();

  await page.getByRole("button", { name: "Reset layout" }).click();
  await expect(page.getByRole("region", { name: "Group one" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reset layout" })).toHaveCount(0);
});

test("a mixer group gets a fader, mute, solo, a colour and a set width", async ({ page }) => {
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByRole("tab", { name: "Mix" }).click();
  const mixer = page.getByRole("group", { name: "Mixer", exact: true });
  const [first, second, third] = await mixer.locator(".daw-strip header b").allTextContents();

  await page.getByRole("button", { name: "Arrange strips" }).click();
  await page.getByRole("button", { name: `Group ${first} with the next block` }).click();
  await page.getByLabel(`Name of ${first}, ${second}`).fill("Rhythm");
  await page.getByRole("button", { name: "Group fader: Rhythm" }).click();
  await page.getByLabel("Colour of Rhythm").selectOption({ label: "Teal" });
  const width = page.getByRole("separator", { name: "Width of Rhythm" });
  await width.focus();
  await width.press("ArrowRight");
  await expect(width).toHaveAttribute("aria-valuetext", /% of the row/);
  await width.press("Home");
  await expect(width).toHaveAttribute("aria-valuetext", "Automatic");
  await page.getByRole("button", { name: "Done arranging" }).click();

  const group = page.getByRole("region", { name: "Rhythm", exact: true });
  await expect(group).toHaveAttribute("data-color", "");
  const fader = page.getByRole("slider", { name: "Group volume Rhythm" });
  await expect(fader).toHaveValue("0");
  await fader.focus();
  for (let i = 0; i < 30; i++) await fader.press("ArrowDown");
  await expect(page.getByRole("region", { name: "Group fader Rhythm" }).locator("output")).toHaveText("-3.0 dB");
  // The members' own faders stay where they were.
  await expect(page.getByRole("slider", { name: `Volume ${first}` })).not.toHaveValue("-3");

  const firstStrip = page.getByRole("region", { name: `Channel ${first}` });
  const thirdStrip = page.getByRole("region", { name: `Channel ${third}` });
  await page.getByRole("button", { name: "Mute group Rhythm" }).click();
  await expect(firstStrip).toHaveClass(/is-silent/);
  await expect(thirdStrip).not.toHaveClass(/is-silent/);
  await page.getByRole("button", { name: "Mute group Rhythm" }).click();
  await page.getByRole("button", { name: "Solo group Rhythm" }).click();
  await expect(firstStrip).not.toHaveClass(/is-silent/);
  await expect(thirdStrip).toHaveClass(/is-silent/);

  // Folded, the group still shows its mute, solo and level.
  await page.getByRole("button", { name: "Fold Rhythm" }).click();
  await expect(page.getByRole("button", { name: "Solo group Rhythm" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Group level Rhythm")).toHaveText("-3.0 dB");

  await page.getByRole("button", { name: "Reset layout" }).click();
  await expect(thirdStrip).not.toHaveClass(/is-silent/);
});

test("DJ mode gives each pair of decks its own crossfader", async ({ page }) => {
  await page.goto("/#/studio");
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await expect(page.getByLabel("Number of crossfaders")).toHaveCount(0);
  await page.getByLabel("Number of decks").selectOption("4");
  await page.getByLabel("Number of crossfaders").selectOption("2");
  const one = page.locator('[data-crossfader="1"]');
  const two = page.locator('[data-crossfader="2"]');
  await expect(one.locator(".dj-crossfade-track b")).toHaveText(["A", "B"]);
  await expect(two.locator(".dj-crossfade-track b")).toHaveText(["C", "D"]);
  await expect(page.getByRole("combobox", { name: "Deck C crossfader" })).toHaveValue("1");

  await page.getByRole("slider", { name: "Crossfader 2", exact: true }).press("End");
  await expect(two.locator("output")).toHaveText("D 100%");
  await expect(page.getByRole("slider", { name: "Crossfader 1", exact: true })).toHaveValue("0");

  await page.getByRole("combobox", { name: "Deck C crossfader" }).selectOption("0");
  await expect(one.locator(".dj-crossfade-track b").first()).toHaveText("A C");
  await expect(page.getByRole("slider", { name: "Booth level" })).toBeDisabled();

  await page.reload();
  await expect(page.getByLabel("Number of crossfaders")).toHaveValue("2");
  await expect(page.getByRole("combobox", { name: "Deck C crossfader" })).toHaveValue("0");
  // Two decks leave one pair, so one crossfader.
  await page.getByLabel("Number of decks").selectOption("2");
  await expect(page.locator('[data-crossfader="2"]')).toHaveCount(0);
  await expect(page.getByRole("slider", { name: "Crossfader", exact: true })).toBeVisible();
});

test("a group fader takes automation and MIDI learn", async ({ page }) => {
  // A stand-in controller so MIDI learn can be driven without hardware.
  await page.addInitScript(() => {
    const port = { id: "fake", name: "Test controller", onmidimessage: null as null | ((e: { data: Uint8Array }) => void) };
    const access = { inputs: new Map([["fake", port]]), onstatechange: null };
    Object.defineProperty(navigator, "requestMIDIAccess", { value: async () => access, configurable: true });
    (window as unknown as { midiSend: (b: number[]) => void }).midiSend = (b) => port.onmidimessage?.({ data: new Uint8Array(b) });
  });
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
  const fader = page.getByRole("slider", { name: "Group volume Rhythm" });
  const level = page.getByRole("region", { name: "Group fader Rhythm" }).locator("output");
  await expect(page.getByLabel("Automation mode for group Rhythm")).toHaveValue("read");

  // The group gets its own row under the tracks, with a lane to draw on.
  await page.getByRole("tab", { name: "Arrange" }).click();
  await page.getByRole("button", { name: "Show automation for group Rhythm" }).click();
  const lane = page.getByRole("img", { name: /^Volume automation for Rhythm, / });
  await expect(lane).toHaveAccessibleName(/, 0 points$/);
  await lane.scrollIntoViewIfNeeded();
  // Scrolling the lane into view can slide it under the sticky track headers.
  await page.locator(".daw-timeline").evaluate((el) => (el.scrollLeft = 0));
  const box = (await lane.boundingBox())!;
  await page.mouse.click(box.x + 60, box.y + box.height * 0.9);
  await expect(lane).toHaveAccessibleName(/, 1 points$/);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Add automation point");

  // In Read the fader shows the lane's level, not where it was left.
  await page.getByRole("tab", { name: "Mix" }).click();
  await expect(page.getByRole("region", { name: "Group fader Rhythm" })).toHaveClass(/is-automated/);
  await expect(level).not.toHaveText("0.0 dB");
  await page.getByLabel("Automation mode for group Rhythm").selectOption("off");
  await expect(level).toHaveText("0.0 dB");

  // A controller fader learns the group fader and then moves it.
  await page.getByRole("tab", { name: "Arrange" }).click();
  await page.getByText("Recording", { exact: true }).click();
  await page.getByText(/^MIDI controller mappings/).click();
  await page.getByRole("combobox", { name: "Control strip" }).selectOption({ label: "Group Rhythm" });
  await page.getByRole("combobox", { name: "Control to map" }).selectOption({ label: "Volume" });
  await page.getByRole("button", { name: "Learn" }).click();
  await page.evaluate(() => (window as unknown as { midiSend: (b: number[]) => void }).midiSend([0xb0, 30, 64]));
  await expect(page.getByRole("list", { name: "MIDI mappings" })).toContainText("CC 30 · ch 1 → Group Rhythm · Volume");
  await page.evaluate(() => (window as unknown as { midiSend: (b: number[]) => void }).midiSend([0xb0, 30, 0]));
  await page.getByRole("tab", { name: "Mix" }).click();
  await expect(fader).toHaveValue("-60");
  await expect(page.getByRole("slider", { name: `Volume ${first}` })).not.toHaveValue("-60");
});
