import { test, expect } from "@playwright/test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
    localStorage.removeItem("audiotheca.studio.layouts.v1");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("step sequencer, MIDI effects and the chord track", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Beats and sequencing" });
  const steps = page.locator('[data-studio-panel="steps"]');
  await expect(steps).toBeVisible();

  await page.getByRole("button", { name: "Add MIDI track" }).first().click();
  await steps.getByRole("button", { name: /Add a (drum|melodic) pattern/ }).first().click();
  await steps.getByLabel("Pattern preset").selectOption({ label: "Four on the floor" });
  await expect(steps.locator(".daw-step.is-on").first()).toBeVisible();
  const before = await steps.locator(".daw-step.is-on").count();
  await steps.locator(".daw-step").nth(1).click();
  await expect(steps.locator(".daw-step.is-on")).toHaveCount(before + 1);
  await steps.locator(".daw-step").nth(1).click({ button: "right" });
  await steps.getByLabel("Step condition").selectOption({ label: "Pass 1 of 2" });
  await expect(steps.locator(".daw-step.is-chance")).toHaveCount(1);

  // MIDI effects live in the inspector for the MIDI track.
  const fx = page.getByRole("region", { name: "MIDI effects" });
  await fx.getByLabel("MIDI effect to add").selectOption({ label: "Arpeggiator" });
  await fx.getByRole("button", { name: "Add effect" }).click();
  await expect(fx.getByLabel("Arpeggiator Mode")).toBeVisible();
  await fx.getByLabel("MIDI effect to add").selectOption({ label: "Chord" });
  await fx.getByRole("button", { name: "Add effect" }).click();
  await expect(fx.locator(".daw-midi-fx-item")).toHaveCount(2);

  const chords = page.locator('[data-studio-panel="chords"]');
  await chords.getByText("Write a progression").click();
  await chords.getByLabel("Progression").selectOption({ index: 2 });
  await chords.getByRole("button", { name: /Write from bar/ }).click();
  await expect(chords.locator(".daw-chord-block")).toHaveCount(3);
  await chords.getByText("Make a part from the chords").click();
  await chords.getByLabel("Part style").selectOption({ label: "Bass line (root, eighths)" });
  await chords.getByRole("button", { name: "Add as a new MIDI track" }).click();
  await expect(page.getByText(/Chords: Bass line/)).not.toHaveCount(0);

  await page.getByRole("button", { name: "Play mix" }).click();
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /Pause|Stop/ }).first().click();
});
