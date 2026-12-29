import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("docks, resizes, folds and restores a saved Studio layout", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  const preset = page.getByLabel("Studio layout preset");
  await expect(preset.locator("option:not([value=''])")).toHaveCount(10);
  await preset.selectOption("editing");

  const markers = page.locator('[data-studio-panel="markers"]');
  const history = page.locator('[data-studio-panel="history"]');
  await page.getByLabel("Dock Markers", { exact: true }).selectOption("left");
  await expect(page.locator('[data-studio-dock="left"]')).toContainText("Markers");
  const size = markers.getByRole("separator", { name: "Resize Markers" });
  await size.press("End");
  await expect(size).toHaveAttribute("aria-valuenow", "900");
  await markers.getByRole("button", { name: "Fold Markers" }).click();
  await history.locator("[draggable=true]").dragTo(page.locator('[data-studio-panel="arrangement"] .daw-dock-header'));
  await expect(page.locator('[data-studio-dock="center"]').locator(history)).toBeVisible();

  await page.getByLabel("Layout name", { exact: true }).fill("Edit  takes");
  await page.getByRole("button", { name: "Save layout", exact: true }).click();
  await preset.selectOption("default");
  await expect(markers).toHaveCount(0);
  await page.getByLabel("Saved Studio layouts").selectOption({ value: "Edit  takes" });
  await page.getByRole("button", { name: "Load layout", exact: true }).click();
  await page.reload();
  await expect(markers.getByRole("button", { name: "Unfold Markers" })).toBeVisible();
  await markers.getByRole("button", { name: "Unfold Markers" }).click();
  await expect(size).toHaveAttribute("aria-valuenow", "900");
});

test("reveals hidden panels when opening a Studio command", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption("live");
  await expect(page.locator(".daw-export")).toHaveCount(0);
  const command = async (name: string) => {
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox", { name: "Command search" }).fill(name);
    await page.keyboard.press("Enter");
  };
  await command("bounce mix or stems");
  await expect(page.getByRole("button", { name: "Bounce mix", exact: true })).toBeVisible();

  await page.getByLabel("Studio layout preset").selectOption("podcast");
  await page.getByRole("button", { name: "Add MIDI track" }).click();
  await expect(page.getByRole("region", { name: /^Piano roll/ })).toHaveCount(0);
  await page.getByRole("button", { name: /^MIDI clip MIDI clip/ }).dblclick();
  await expect(page.getByRole("region", { name: /^Piano roll/ })).toBeVisible();
});

test("edits markers and navigates Studio history with live meters available", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption("editing");
  const markers = page.locator('[data-studio-panel="markers"]');
  const history = page.locator('[data-studio-panel="history"]');
  await markers.getByRole("button", { name: "Add marker" }).click();
  await markers.getByLabel("Marker name 1").fill("Verse");
  await markers.getByLabel("Marker name 1").press("Enter");
  await expect(history).toContainText("Rename marker");
  await history.getByRole("button", { name: "Undo edit" }).click();
  await expect(markers.getByLabel("Marker name 1")).toHaveValue("Marker 1");
  await history.getByRole("button", { name: "Redo edit" }).click();
  await expect(markers.getByLabel("Marker name 1")).toHaveValue("Verse");
  await markers.getByRole("button", { name: "Jump to Verse" }).click();
  await page.getByRole("button", { name: "Marker Verse", exact: true }).dblclick();
  const rename = page.getByRole("dialog", { name: "Rename marker" });
  await rename.getByRole("textbox", { name: "Marker name" }).fill("Chorus");
  await rename.getByRole("button", { name: "Rename marker", exact: true }).click();
  await expect(markers.getByLabel("Marker name 1")).toHaveValue("Chorus");
  const timelineMarker = page.getByRole("button", { name: "Marker Chorus", exact: true });
  await expect(timelineMarker).toBeFocused();
  await timelineMarker.press("F2");
  await expect(rename.getByRole("textbox", { name: "Marker name" })).toHaveValue("Chorus");
  await page.keyboard.press("Escape");
  await expect(timelineMarker).toBeFocused();
  await markers.getByRole("button", { name: "Delete Chorus" }).click();
  await expect(markers.getByText("No markers yet")).toBeVisible();

  await page.getByLabel("Studio layout preset").selectOption("mastering");
  const meter = page.locator('[data-studio-panel="meters"]');
  await expect(meter.getByText("Master", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Play mix" }).click();
  await expect(meter.locator(".daw-meter small")).not.toHaveText("-∞");
  await page.getByRole("button", { name: "Pause mix" }).click();
});

test("scales and hides Studio waveforms without hiding clips", async ({ page }) => {
  const height = page.getByRole("combobox", { name: "Track height" });
  const waveform = page.locator(".daw-row-group canvas.daw-clip-wave").first();
  const clip = page.locator(".daw-row-group .daw-clip").first();
  await expect(height).toHaveValue("fit");
  await height.selectOption("compact");
  await expect(waveform).toBeVisible();
  const before = await waveform.evaluate((canvas) => canvas.getBoundingClientRect().height);
  await height.selectOption("large");
  await expect.poll(() => waveform.evaluate((canvas) => canvas.getBoundingClientRect().height)).toBeGreaterThan(before);
  await page.getByRole("checkbox", { name: "Show waveforms" }).uncheck();
  await expect(waveform).toHaveCount(0);
  await expect(clip).toBeVisible();
  await page.reload();
  await expect(height).toHaveValue("large");
  await expect(page.getByRole("checkbox", { name: "Show waveforms" })).not.toBeChecked();
  await page.getByRole("checkbox", { name: "Show waveforms" }).check();
  await expect(waveform).toBeVisible();
});

test("docks Library, reorders panels by keyboard, and restores side widths and help preferences", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const library = page.locator('[data-studio-panel="library"]');
  await expect(library).toBeVisible();
  await library.getByLabel("Dock Library").selectOption("right");
  const right = page.locator('[data-studio-dock="right"]');
  await expect(right.locator(library)).toBeVisible();
  await library.getByRole("button", { name: "Move Library up" }).click();
  await expect(right.locator("[data-studio-panel]").last()).not.toHaveAttribute("data-studio-panel", "library");
  const width = page.getByRole("separator", { name: "Resize right dock" });
  await width.press("ArrowLeft");
  await expect(width).toHaveAttribute("aria-valuenow", "320");
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Show timeline editing tips" }).uncheck();
  await expect(page.getByText("Drag clips to move", { exact: false })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("separator", { name: "Resize right dock" })).toHaveAttribute("aria-valuenow", "320");
  await expect(right.locator(library)).toBeVisible();
  await expect(page.getByText("Drag clips to move", { exact: false })).toHaveCount(0);
});

test("fits every track and mixer strip to the window", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  for (let i = 0; i < 6; i++) await page.getByRole("button", { name: "Add MIDI track" }).click();
  const timeline = page.locator(".daw-timeline");
  await expect(page.getByRole("combobox", { name: "Track height" })).toHaveValue("fit");
  // Ten tracks and the master row fit without a vertical scrollbar, inside the window.
  await expect.poll(() => timeline.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await expect.poll(() => timeline.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(1080);

  // Measure before the resize: the fit can re-run before a measurement taken just after it.
  const row = page.locator(".daw-row-group .daw-row").first();
  const short = await row.evaluate((el) => el.getBoundingClientRect().height);
  await page.setViewportSize({ width: 1920, height: 1300 });
  await expect.poll(() => row.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(short);

  await page.getByRole("tab", { name: "Mix" }).click();
  const mixer = page.getByRole("group", { name: "Mixer" });
  await expect.poll(() => mixer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const fader = page.locator(".daw-fader").first();
  const tall = await fader.evaluate((el) => el.getBoundingClientRect().height);
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect.poll(() => fader.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(tall);
});

test("exports, imports and renames Studio layouts, and opens them from the command palette", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption("live");
  await page.getByLabel("Layout name", { exact: true }).fill("Stage");
  await page.getByRole("button", { name: "Save layout", exact: true }).click();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export layouts" }).click();
  const file = await (await download).path();
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(file, "utf8");
  expect(JSON.parse(text).layouts.map((item: { name: string }) => item.name)).toEqual(["Stage"]);

  await page.getByLabel("Saved Studio layouts").selectOption({ value: "Stage" });
  await page.getByRole("button", { name: "Delete layout", exact: true }).click();
  const picker = page.getByLabel("Studio layouts file");
  await picker.setInputFiles({ name: "broken.json", mimeType: "application/json", buffer: Buffer.from("{nope") });
  await expect(page.getByRole("status").filter({ hasText: "not a Studio layouts file" })).toBeVisible();
  await picker.setInputFiles({ name: "layouts.json", mimeType: "application/json", buffer: Buffer.from(text) });
  await expect(page.getByRole("status").filter({ hasText: "Imported 1 layout" })).toBeVisible();
  await expect(page.getByLabel("Saved Studio layouts")).toHaveValue("Stage");

  await page.getByLabel("Layout name", { exact: true }).fill("Front of house");
  await page.getByRole("button", { name: "Rename layout", exact: true }).click();
  await expect(page.getByLabel("Saved Studio layouts").locator("option", { hasText: "Front of house" })).toHaveCount(1);

  await page.getByLabel("Studio layout preset").selectOption("default");
  await expect(page.locator('[data-studio-panel="meters"]')).toHaveCount(0);
  await page.getByRole("button", { name: /^Search / }).click();
  await page.getByRole("combobox", { name: "Command search" }).fill("Studio layout: Front of house");
  await page.getByRole("option", { name: /Front of house \(saved\)/ }).click();
  await expect(page.locator('[data-studio-panel="meters"]')).toBeVisible();
});
