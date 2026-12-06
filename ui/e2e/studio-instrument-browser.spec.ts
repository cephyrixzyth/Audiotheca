import { expect, test } from "@playwright/test";

test.use({ launchOptions: { args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"] } });

test("browse room instrument variants and audition without recording", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    document.addEventListener("DOMContentLoaded", () => {
      document.body.dataset.instrumentAuditionNotes = "0";
    });
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      document.body.dataset.instrumentAuditionNotes = String(Number(document.body.dataset.instrumentAuditionNotes) + 1);
      return start.apply(this, args);
    };
  });
  await page.goto("/#/studio");
  await page.getByRole("tab", { name: "Room", exact: true }).click();
  const instrument = page.getByRole("region", { name: "Room instrument" });
  const search = instrument.getByRole("searchbox", { name: "Find an instrument" });
  const preset = instrument.getByLabel("Virtual instrument");
  await search.fill("violin");
  await expect(preset.locator("option[value='Violin']")).toHaveText("Violin · Close");
  await expect(preset.locator("option[value='Violin · Live']")).toHaveText("Violin · Live");
  await expect(preset.locator("option[value='Flute']")).toHaveCount(0);
  await preset.selectOption("Violin · Live");
  const started = Number(await page.locator("body").getAttribute("data-instrument-audition-notes"));
  await instrument.getByRole("button", { name: "Preview instrument" }).click();
  await expect(instrument.getByRole("button", { name: "Stop instrument preview" })).toBeVisible();
  await expect.poll(async () => Number(await page.locator("body").getAttribute("data-instrument-audition-notes"))).toBeGreaterThan(started);
  await instrument.getByRole("button", { name: "Stop instrument preview" }).click();
  await expect(instrument.getByRole("button", { name: "Preview instrument" })).toBeVisible();
  await expect(preset).toHaveValue("Violin · Live");
  await search.fill("unlisted voice");
  await expect(instrument.getByText("No matching presets.")).toBeVisible();
  await expect(preset).toHaveValue("Violin · Live");
  await page.getByRole("tab", { name: "Arrange", exact: true }).click();
  await expect(page.getByRole("button", { name: /^MIDI clip Recorded MIDI/ })).toHaveCount(0);
});
