import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
  });
  await page.setViewportSize({ width: 1440, height: 900 });
});

const play = (page: Page) => page.getByRole("button", { name: "Play mix" }).click();
const pause = (page: Page) => page.getByRole("button", { name: "Pause mix" }).click();
const toStart = (page: Page) => page.getByRole("button", { name: "Return to start" }).click();
const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true });

/** Opens the mixer and returns the first strip's name and its mute button. */
async function firstStrip(page: Page) {
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByRole("tab", { name: "Mix" }).click();
  const mixer = page.getByRole("group", { name: "Mixer", exact: true });
  const name = (await mixer.locator(".daw-strip header b").first().textContent())!;
  return { name, mute: mixer.getByRole("button", { name: "Mute " + name, exact: true }) };
}

/** How many points the track's mute lane holds, read from the lane's label. */
async function mutePoints(page: Page, track: string) {
  await page.getByRole("tab", { name: "Arrange" }).click();
  const lane = page.getByRole("img", { name: new RegExp(`^Mute automation for ${track}, `) });
  await expect(lane).toBeVisible();
  const label = (await lane.getAttribute("aria-label"))!;
  await page.getByRole("tab", { name: "Mix" }).click();
  return Number(/, (\d+) points/.exec(label)![1]);
}

test("pressing mute while playing in Touch records it, and Read plays it back", async ({ page }) => {
  const { name, mute } = await firstStrip(page);
  await page.getByLabel("Automation mode for " + name, { exact: true }).selectOption("touch");
  await play(page);
  await page.waitForTimeout(600);
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  // A button has no hold: Touch keeps the press until the transport stops.
  await page.waitForTimeout(500);
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await page.waitForTimeout(400);
  await pause(page);
  await expect(undo(page)).toHaveAttribute("title", "Undo Write automation");
  // The button itself goes back to how it stood; the lane holds the move.
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  expect(await mutePoints(page, name)).toBeGreaterThanOrEqual(3);

  // Played back in Read, the button follows the lane: off, then on, then off again.
  await page.getByLabel("Automation mode for " + name, { exact: true }).selectOption("read");
  await toStart(page);
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await play(page);
  await expect(mute).toHaveAttribute("aria-pressed", "true", { timeout: 3000 });
  await expect(mute).toHaveAttribute("aria-pressed", "false", { timeout: 3000 });
  await pause(page);
});

test("a press in Latch on an empty lane leaves the time before it unmuted", async ({ page }) => {
  const { name, mute } = await firstStrip(page);
  await page.getByLabel("Automation mode for " + name, { exact: true }).selectOption("latch");
  await play(page);
  await page.waitForTimeout(700);
  await mute.click();
  await page.waitForTimeout(400);
  await pause(page);
  await page.getByLabel("Automation mode for " + name, { exact: true }).selectOption("read");
  await toStart(page);
  // At 0 s the lane still says unmuted: a lane holds its first point back to the start.
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await play(page);
  await expect(mute).toHaveAttribute("aria-pressed", "true", { timeout: 3000 });
  await pause(page);
  // Past the mode change, one undo removes the whole pass.
  await expect(undo(page)).toHaveAttribute("title", "Undo Automation mode");
  await undo(page).click();
  await expect(undo(page)).toHaveAttribute("title", "Undo Write automation");
  await undo(page).click();
  await page.getByRole("tab", { name: "Arrange" }).click();
  await expect(page.getByRole("img", { name: new RegExp(`^Mute automation for ${name}, `) })).toHaveCount(0);
});

test("a group's mute records in Latch like a strip's", async ({ page }) => {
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
  await page.getByLabel("Automation mode for group Rhythm").selectOption("latch");
  const mute = page.getByRole("button", { name: "Mute group Rhythm" });

  await play(page);
  await page.waitForTimeout(600);
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(400);
  await pause(page);
  await expect(undo(page)).toHaveAttribute("title", "Undo Write automation");
  // Parked inside the muted stretch, the button shows the lane.
  await expect(mute).toHaveAttribute("aria-pressed", "true");

  await page.getByLabel("Automation mode for group Rhythm").selectOption("read");
  await toStart(page);
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await play(page);
  await expect(mute).toHaveAttribute("aria-pressed", "true", { timeout: 3000 });
  await pause(page);
});
