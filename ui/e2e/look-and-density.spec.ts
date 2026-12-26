import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/system/environment?workspace=workspace");
});

const lookPanel = (page: import("@playwright/test").Page) =>
  page.locator("section.ui-panel").filter({ has: page.getByRole("heading", { name: "Look and density", exact: true }) });

test("text size, density, motion and menu size apply at once and last after a reload", async ({ page }) => {
  const look = lookPanel(page);
  const html = page.locator("html");
  const rootSize = () => html.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(await rootSize()).toBe(16);

  await look.getByRole("group", { name: "Text size" }).getByLabel("Larger").check();
  expect(await rootSize()).toBe(20);
  await look.getByRole("group", { name: "Density" }).getByLabel(/^Compact/).check();
  await expect(html).toHaveAttribute("data-density", "compact");
  await look.getByRole("group", { name: "Motion" }).getByLabel(/^Reduce motion/).check();
  await expect(html).toHaveAttribute("data-motion", "reduced");
  await look.getByRole("group", { name: "Menu size" }).getByLabel(/^Icons only/).check();
  await expect(page.locator(".workspace-shell")).toHaveClass(/collapsed|icons/);

  await page.reload();
  expect(await rootSize()).toBe(20);
  await expect(html).toHaveAttribute("data-density", "compact");
  await expect(html).toHaveAttribute("data-motion", "reduced");
  await expect(lookPanel(page).getByRole("group", { name: "Menu size" }).getByLabel(/^Icons only/)).toBeChecked();

  await page.getByRole("button", { name: /^Search / }).click();
  await page.getByRole("combobox", { name: "Command search" }).fill("Text size: Default");
  await page.getByRole("option", { name: /Text size: Default/ }).click();
  expect(await rootSize()).toBe(16);
});

test("a hard-to-read accent is adjusted, and Reset brings back the theme's own", async ({ page }) => {
  const look = lookPanel(page);
  const accent = () => page.locator("html").evaluate((el) => getComputedStyle(el).getPropertyValue("--accent").trim());
  const themeAccent = await accent();

  // A near-black accent on a dark theme cannot be read, so it is lightened.
  await look.getByLabel("Accent color").fill("#101010");
  await expect(look.getByRole("status")).toContainText("lightened or darkened");
  const adjusted = await accent();
  expect(adjusted).not.toBe("#101010");
  expect(adjusted).not.toBe(themeAccent);

  // A clear color is kept as chosen.
  await look.getByLabel("Accent color").fill("#ffd166");
  await expect(look.getByRole("status")).toContainText("Reads clearly");
  expect(await accent()).toBe("#ffd166");

  await page.reload();
  expect(await accent()).toBe("#ffd166");

  await lookPanel(page).getByRole("button", { name: "Reset accent" }).click();
  expect(await accent()).toBe(themeAccent);
  await expect(lookPanel(page).getByRole("status")).toContainText("theme's own accent");
});

test("the theme can be chosen here, and a custom accent follows it", async ({ page }) => {
  const look = lookPanel(page);
  await look.getByLabel("Accent color").fill("#ffd166");
  await look.getByLabel("Theme").selectOption({ label: "Paper Archive" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "paper-archive");
  // Pale yellow cannot be read on cream paper, so it is darkened for this theme.
  await expect(look.getByRole("status")).toContainText("lightened or darkened");
  const accent = await page.locator("html").evaluate((el) => getComputedStyle(el).getPropertyValue("--accent").trim());
  expect(accent).not.toBe("#ffd166");
});
