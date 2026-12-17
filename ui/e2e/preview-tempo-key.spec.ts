import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("previews a sound in the project's tempo and key and drags the range out", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search paths" });
  await search.fill("kick_120bpm");
  await search.press("Enter");
  await page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ }).click();

  const match = page.getByRole("group", { name: "Preview in the project's tempo and key" });
  await expect(match.getByRole("checkbox", { name: "Play at" })).toBeEnabled();
  // The demo kick has a tempo in its name but no key the analyzer trusts.
  await expect(match.getByRole("checkbox", { name: "In key" })).toBeDisabled();
  await expect(match.getByRole("status")).toHaveText("As recorded");

  await match.getByRole("spinbutton", { name: "Project tempo in BPM" }).fill("90");
  await match.getByRole("checkbox", { name: "Play at" }).check();
  await expect(match.getByRole("status")).toHaveText("75% speed");

  // Playing renders the matched audio; no error appears.
  await page.getByRole("complementary", { name: "Asset inspector" }).getByRole("button", { name: "Preview kick_120bpm_C.wav" }).click();
  await expect(match.getByRole("status")).toHaveText("75% speed");
  await expect(page.locator(".audio-preview-strip [role=alert]")).toHaveCount(0);

  // A drag carries the path, the range and (once rendered) a WAV for the desktop.
  const handle = match.getByText("Drag out");
  await handle.hover();
  await expect(match.getByRole("status")).toHaveText("75% speed");
  const data = await handle.evaluate((element) => {
    const transfer = new DataTransfer();
    element.dispatchEvent(new DragEvent("dragstart", { dataTransfer: transfer, bubbles: true }));
    return {
      clip: transfer.getData("application/x-audiotheca-clip"),
      download: transfer.getData("DownloadURL"),
    };
  });
  expect(JSON.parse(data.clip)).toMatchObject({ start: 0, end: 1 });
  expect(data.download).toMatch(/^audio\/wav:kick_120bpm_C \(75% speed\)\.wav:blob:/);

  // A pitch change (from the System preview settings) renders the audio before it plays.
  const setShift = (st: number) =>
    page.evaluate((value) => {
      const key = "audiotheca.previewSession.v1";
      const current = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...current, pitchShiftSemitones: value }));
      window.dispatchEvent(new Event("audiotheca-preview-session"));
    }, st);
  await setShift(2);
  await expect(match.getByRole("status")).toHaveText("75% speed, +2 semitones");
  await page.getByRole("complementary", { name: "Asset inspector" }).getByRole("button", { name: /kick_120bpm_C\.wav$/ }).click();
  await expect(match.getByRole("status")).toHaveText("75% speed, +2 semitones");
  await expect(page.locator(".audio-preview-strip [role=alert]")).toHaveCount(0);
  await setShift(0);

  // Reset for other tests that preview audio.
  await match.getByRole("checkbox", { name: "Play at" }).uncheck();
});
