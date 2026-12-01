import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

// A fake microphone lets the recording path run headless.
test.use({
  launchOptions: {
    args: [
      "--enable-unsafe-swiftshader",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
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

test("splits, undoes and edits clips on the timeline", async ({ page }) => {
  const clips = page.getByRole("button", { name: /^Clip Glass keys/ });
  await expect(clips).toHaveCount(1);
  await page.getByRole("button", { name: /^Glass keys ·/ }).click();
  // Move the playhead with the ruler keys (one grid beat per press).
  const ruler = page.getByRole("slider", { name: "Timeline ruler" });
  await ruler.focus();
  for (let i = 0; i < 8; i++) await ruler.press("ArrowRight");
  await page.getByRole("button", { name: "Split", exact: true }).first().click();
  await expect(clips).toHaveCount(2);
  // The right half is selected; duplicate it and then undo twice.
  await page.keyboard.press("Control+d");
  await expect(clips).toHaveCount(3);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(clips).toHaveCount(1);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(clips).toHaveCount(2);
  // Select the right half and fade it from the inspector.
  await clips.nth(1).click();
  await page.getByRole("slider", { name: "Fade in" }).focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("slider", { name: "Fade in" })).toHaveValue("0.005");
});

test("routes effects and automation into the bounce, with stems and FLAC", async ({ page }) => {
  await page.getByRole("tab", { name: "Mix" }).click();
  await page.getByRole("combobox", { name: "Add insert to Low tide" }).selectOption("eq");
  await expect(page.getByRole("region", { name: "EQ (5-band) settings" })).toBeVisible();
  await page.getByRole("combobox", { name: "Preset" }).selectOption({ label: "Telephone" });
  await expect(page.getByRole("button", { name: "Edit EQ (5-band) on Low tide" })).toBeVisible();
  await page.getByRole("button", { name: "Add bus" }).click();
  await page.getByRole("combobox", { name: "Add send from Glass keys" }).selectOption({ label: "Bus 2" });
  await expect(page.getByRole("slider", { name: "Send from Glass keys to Bus 2" })).toBeVisible();

  await page.getByRole("tab", { name: "Arrange" }).click();
  await page.getByRole("button", { name: "Show automation for Low tide" }).click();
  const lane = page.getByRole("img", { name: /Volume automation for Low tide/ });
  await lane.scrollIntoViewIfNeeded();
  await page.locator(".daw-timeline").evaluate((el) => (el.scrollLeft = 0));
  await expect(lane).toHaveAttribute("aria-label", /0 points/);
  const box = (await lane.boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + box.height * 0.8);
  await page.mouse.click(box.x + 300, box.y + box.height * 0.2);
  await expect(lane).toHaveAttribute("aria-label", /2 points/);

  await page.getByText("Bounce mix or stems…").click();
  await page.locator(".daw-export select").first().selectOption("flac16");
  const [mix] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Bounce mix" }).click()]);
  const flac = await readFile((await mix.path())!);
  expect(flac.toString("ascii", 0, 4)).toBe("fLaC");
  await expect(page.locator(".daw-report-list")).toContainText("LUFS");

  await page.getByLabel("Stems (one file per track, zipped)").check();
  const [stems] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Bounce stems" }).click()]);
  const zip = await readFile((await stems.path())!);
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  expect(zip.readUInt16LE(zip.length - 22 + 10)).toBe(3);
  expect(stems.suggestedFilename()).toMatch(/stems\.zip$/);
});

test("records a take from the input onto an armed track", async ({ page }) => {
  await page.getByRole("button", { name: "Add track" }).click();
  await page.getByRole("button", { name: "Record-arm Audio 4" }).click();
  await page.getByText("Recording", { exact: true }).click();
  await page.getByLabel("One-bar count-in").uncheck();
  await page.getByRole("button", { name: "● Record" }).click();
  await expect(page.getByRole("button", { name: "Stop recording" })).toBeVisible();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect(page.getByRole("button", { name: /^Clip Take 1/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Audio 4" })).toBeVisible();
});

test("loops playback inside the loop range", async ({ page }) => {
  await page.getByRole("button", { name: "Loop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Loop", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Play mix" }).click();
  // The demo loop is 6 s; after 7 s of playing the playhead has wrapped.
  await page.waitForTimeout(7000);
  const value = Number(await page.getByRole("slider", { name: "Playhead" }).inputValue());
  await page.getByRole("button", { name: "Pause mix" }).click();
  expect(value).toBeLessThan(6);
});

test("the command palette drives studio actions", async ({ page }) => {
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Command search" }).fill("show the mixer");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Mix" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Command search" }).fill("add bus");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Channel Bus 2" })).toBeVisible();
});
