import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
    localStorage.removeItem("audiotheca.studio.layouts.v1");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("score view shows a MIDI clip on a grand staff and exports MusicXML", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Beats and sequencing" });
  await page.getByRole("button", { name: "Add MIDI track" }).first().click();
  const chords = page.locator('[data-studio-panel="chords"]');
  await chords.getByText("Write a progression").click();
  await chords.getByLabel("Progression").selectOption({ index: 2 });
  await chords.getByRole("button", { name: /Write from bar/ }).click();
  await chords.getByText("Make a part from the chords").click();
  await chords.getByLabel("Part style").selectOption({ index: 0 });
  await chords.getByRole("button", { name: "Add as a new MIDI track" }).click();

  const score = page.locator('[data-studio-panel="score"]');
  await score.scrollIntoViewIfNeeded();
  await expect(score.locator("svg.score-svg")).toBeVisible();
  await expect(score.locator(".score-chord ellipse").first()).toBeVisible();
  expect(await score.locator(".score-measure").count()).toBeGreaterThan(1);
  await score.getByLabel("Score key").selectOption({ label: "D major / B minor" });
  await expect(score.locator(".score-acc").first()).toBeVisible();
  if (process.env.SCORE_SHOT) await score.screenshot({ path: process.env.SCORE_SHOT });

  const download = page.waitForEvent("download");
  await score.getByRole("button", { name: "Export MusicXML" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.musicxml$/);
});
