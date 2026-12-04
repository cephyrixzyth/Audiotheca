import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("docks, resizes, folds and restores a saved Studio layout", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  const preset = page.getByLabel("Studio layout preset");
  await expect(preset.locator("option:not([value=''])")).toHaveCount(8);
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
  await markers.getByRole("button", { name: "Delete Verse" }).click();
  await expect(markers.getByText("No markers yet")).toBeVisible();

  await page.getByLabel("Studio layout preset").selectOption("mastering");
  const meter = page.locator('[data-studio-panel="meters"]');
  await expect(meter.getByText("Master", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Play mix" }).click();
  await expect(meter.locator(".daw-meter small")).not.toHaveText("-∞");
  await page.getByRole("button", { name: "Pause mix" }).click();
});
