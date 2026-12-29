import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/system/environment?workspace=workspace");
});

const languagePanel = (page: Page, heading: string) =>
  page.locator("section.ui-panel").filter({ has: page.getByRole("heading", { name: heading, exact: true }) });

test("a person's own language changes the whole app at once and stays after a reload", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Main sections" });
  await expect(nav.getByRole("link", { name: "Dashboard" })).toBeVisible();
  const panel = languagePanel(page, "Language");
  // Admins also see the default for everyone; this test only changes its own choice.
  await expect(panel.getByRole("combobox", { name: /^Default for everyone/ })).toBeVisible();
  await panel.getByLabel("Your language").selectOption("de-DE");

  await expect(page.locator("html")).toHaveAttribute("lang", "de-DE");
  const german = page.getByRole("navigation", { name: "Hauptbereiche" });
  await expect(german.getByRole("link", { name: "Übersicht" })).toBeVisible();
  await expect(german.getByRole("link", { name: "Bibliothek" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Aussehen und Dichte", exact: true })).toBeVisible();
  // Names that people chose are left alone.
  await expect(page.locator(".rail-identity h1")).toHaveText("Audiotheca");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "de-DE");
  await expect(german.getByRole("link", { name: "Übersicht" })).toBeVisible();

  await page.getByRole("button", { name: /^Suchen/ }).click();
  await page.getByRole("combobox", { name: "Befehlssuche" }).fill("Text size");
  await expect(page.getByRole("option", { name: /Textgröße: Groß/ }).first()).toBeVisible();
  await page.keyboard.press("Escape");

  await languagePanel(page, "Sprache").getByLabel("Deine Sprache").selectOption("");
  await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
  await expect(nav.getByRole("link", { name: "Dashboard" })).toBeVisible();
});

test("regional versions use their own words", async ({ page }) => {
  await languagePanel(page, "Language").getByLabel("Your language").selectOption("es-MX");
  await expect(page.locator("html")).toHaveAttribute("lang", "es-MX");
  await page.goto("/#/system/environment?workspace=workspace");
  await expect(page.getByRole("navigation", { name: "Secciones principales" }).getByRole("link", { name: "Biblioteca" })).toBeVisible();
  // Mexican Spanish says "Agregar" where Spain says "Añadir".
  await page.getByRole("button", { name: /^Buscar/ }).click();
  await page.getByRole("combobox", { name: "Búsqueda de comandos" }).fill("audio track");
  await expect(page.getByRole("option", { name: /Agregar pista de audio/ })).toBeVisible();
});
