import { test, expect } from "@playwright/test";

// Tall enough that the drags below stay inside the window.
test.use({ viewport: { width: 1400, height: 1000 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("right-clicking a clip opens its menu and splits where you clicked", async ({ page }) => {
  const clips = page.getByRole("button", { name: /^Clip Glass keys/ });
  await expect(clips).toHaveCount(1);
  const box = (await clips.boundingBox())!;
  await clips.click({ button: "right", position: { x: box.width / 3, y: box.height / 2 } });
  const menu = page.getByRole("menu", { name: "Clip actions" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Copy/ })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Split here" }).click();
  await expect(menu).toBeHidden();
  await expect(clips).toHaveCount(2);
  // Escape closes a menu without doing anything.
  await clips.first().click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Clip actions" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(clips).toHaveCount(2);
});

test("track header menu renames, duplicates and sizes a track", async ({ page }) => {
  await page.getByRole("button", { name: /^Glass keys ·/ }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Track actions" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Duplicate track" }).click();
  await expect(page.getByRole("button", { name: /^Glass keys copy ·/ })).toBeVisible();

  await page.getByRole("button", { name: /^Glass keys copy ·/ }).click({ button: "right" });
  await page.getByRole("menu", { name: "Track actions" }).getByRole("menuitem", { name: "Rename…" }).click();
  const name = page.getByRole("textbox", { name: "Track name" });
  await name.fill("Keys double");
  await name.press("Enter");
  await expect(page.getByRole("button", { name: /^Keys double ·/ })).toBeVisible();

  await page.getByRole("button", { name: /^Keys double ·/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Track height" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Extra large" }).click();
  await expect(page.getByRole("separator", { name: "Height of Keys double" })).toHaveAttribute("aria-valuenow", "164");
});

test("drags a track's bottom edge to size it, and Shift sizes every track", async ({ page }) => {
  await page.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Fit to window" }) }).selectOption("standard");
  const handle = page.getByRole("separator", { name: "Height of Glass keys" });
  await expect(handle).toHaveAttribute("aria-valuenow", "76");
  await handle.scrollIntoViewIfNeeded();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute("aria-valuenow", "136");
  const row = page.locator(".daw-row-group", { has: handle }).locator(".daw-row");
  await expect(row).toHaveCSS("height", "136px");
  // One undo step puts it back.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(handle).toHaveAttribute("aria-valuenow", "76");

  // Shift-drag sizes every track together.
  const other = page.getByRole("separator", { name: "Height of Low tide" });
  await page.keyboard.down("Shift");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 30, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(handle).toHaveAttribute("aria-valuenow", "46");
  await expect(other).toHaveAttribute("aria-valuenow", "46");

  // Double-click resets it to the Track height setting; the keyboard works too.
  await handle.dblclick();
  await expect(handle).toHaveAttribute("aria-valuenow", "76");
  await handle.focus();
  await page.keyboard.press("ArrowDown");
  await expect(handle).toHaveAttribute("aria-valuenow", "84");
});

test("ruler and mixer strips have their own menus", async ({ page }) => {
  await page.getByRole("slider", { name: "Timeline ruler" }).click({ button: "right", position: { x: 200, y: 10 } });
  const ruler = page.getByRole("menu", { name: "Timeline actions" });
  await expect(ruler).toBeVisible();
  const markers = page.locator(".daw-marker");
  const before = await markers.count();
  await ruler.getByRole("menuitem", { name: /Add marker here/ }).click();
  await expect(markers).toHaveCount(before + 1);

  await page.getByRole("tab", { name: "Mix" }).click();
  await page.getByRole("region", { name: "Channel Low tide" }).locator("header").click({ button: "right" });
  const strip = page.getByRole("menu", { name: "Channel actions" });
  await expect(strip).toBeVisible();
  await strip.getByRole("menuitem", { name: "Add insert" }).click();
  await page.getByRole("menuitem", { name: "Compressor", exact: true }).click();
  await expect(page.getByRole("region", { name: "Compressor settings" })).toBeVisible();
});

test("a clip name still being typed is kept when another clip is picked", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Low tide/ }).click();
  await page.getByRole("textbox", { name: "Clip name" }).fill("Deep tide");
  await page.getByRole("button", { name: /^Clip Glass keys/ }).click();
  await expect(page.getByRole("button", { name: /^Clip Deep tide/ })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Clip name" })).toHaveValue("Glass keys");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Rename clip");
});
