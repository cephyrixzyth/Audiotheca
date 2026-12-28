import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

test.use({ colorScheme: "light" });

async function selectTheme(page: Page, name: string) {
  const switcher = page.getByRole("button", { name: "Select UI theme" });
  await switcher.click();
  const option = page.getByRole("menuitem", { name, exact: true });
  await expect(option).toBeVisible();
  await option.click();
  await expect(switcher).toContainText(name);
}

async function openThemeStudio(page: Page) {
  await page.goto("/#/system/environment");
  await page.getByRole("tab", { name: "Workspace setup" }).click();
  await expect(page.getByRole("heading", { name: "Theme studio", exact: true })).toBeVisible();
}

test.describe("before the app loads", () => {
  test.use({ javaScriptEnabled: false });

  test("the branded boot screen is dark even on light systems", async ({ page }) => {
    await page.goto("/");
    const bootScreen = page.getByRole("status").filter({ hasText: "Opening workspace" });
    await expect(bootScreen).toBeVisible();
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
    await expect(bootScreen).toHaveCSS("background-color", "rgb(24, 24, 23)");
    await expect.poll(() => bootScreen.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  });
});

test("an unconfigured appearance starts dark even on light systems", async ({ page }) => {
  await page.goto("/#/dashboard");
  await expect(page.getByRole("button", { name: "Select UI theme" })).toContainText("Tape Room");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
});

test("workspace themes change the shell and restore the selected design after reload", async ({ page }) => {
  await page.goto("/#/dashboard");
  const rail = page.getByRole("complementary", { name: "Workspace navigation" });
  const station = page.getByRole("button", { name: /Sound library/ });
  const heading = page.getByRole("heading", { name: "Library workspace" });
  const originalRadius = await station.evaluate((element) => getComputedStyle(element).borderRadius);
  const originalRailGap = await rail.evaluate((element) => getComputedStyle(element).gap);

  await selectTheme(page, "Broadcast Desk");
  await expect(heading).toHaveCSS("font-family", /IBM Plex Mono/);
  await expect(station).not.toHaveCSS("border-radius", originalRadius);
  await expect(rail).not.toHaveCSS("gap", originalRailGap);

  await selectTheme(page, "Vinyl Lounge");
  await expect(station).toHaveCSS("border-radius", "22px");
  await expect(page.locator(".workspace-shell")).not.toHaveCSS("background-image", "none");

  await selectTheme(page, "Session Ledger");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await page.reload();
  await expect(page.getByRole("button", { name: "Select UI theme" })).toContainText("Session Ledger");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await expect(page.locator(".overview-cover img")).toHaveJSProperty("complete", true);
  expect(await page.locator(".overview-cover img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

  await selectTheme(page, "Tape Room");
  await expect(station).toHaveCSS("border-radius", originalRadius);
  await expect(rail).toHaveCSS("gap", originalRailGap);
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
});

test("the boot screen opens in the chosen theme instead of flashing the default", async ({ page }) => {
  await page.goto("/#/dashboard");
  await selectTheme(page, "Paper Archive");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  // Hold the app bundle back so only the pre-paint boot screen is on the page.
  // Vite can add a cache-busting query parameter after a source update.
  await page.route(url => url.pathname === "/src/main.tsx", route => route.abort());
  await page.reload();
  const bootScreen = page.getByRole("status").filter({ hasText: "Opening workspace" });
  await expect(bootScreen).toBeVisible();
  await expect(bootScreen).toHaveCSS("background-color", "rgb(243, 236, 223)");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
});

test("any theme can be chosen from the command palette", async ({ page }) => {
  await page.goto("/#/dashboard");
  await page.getByRole("button", { name: /^Search / }).click();
  await page.getByRole("combobox", { name: "Command search" }).fill("Theme: Paper Archive");
  await page.getByRole("option", { name: /Theme: Paper Archive/ }).click();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await expect(page.getByRole("button", { name: "Select UI theme" })).toContainText("Paper Archive");
});

test("workspace appearance controls fit a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/#/dashboard");
  const switcher = page.getByRole("button", { name: "Select UI theme" });

  for (const name of ["Broadcast Desk", "Vinyl Lounge", "Session Ledger"]) {
    await selectTheme(page, name);
    await expect(switcher).toBeInViewport({ ratio: 1 });
    expect(await page.locator("html").evaluate((root) => root.scrollWidth)).toBe(320);
  }
});

test("custom copies preserve their workspace appearance through export and import", async ({ page }) => {
  await openThemeStudio(page);
  await selectTheme(page, "Broadcast Desk");
  await page.getByLabel("Save copy as").fill("My Desk");
  await page.getByRole("button", { name: "Duplicate & save" }).click();
  await expect(page.getByRole("button", { name: "Select UI theme" })).toContainText("My Desk");
  await expect(page.getByRole("heading", { name: "Environment", exact: true })).toHaveCSS("font-family", /IBM Plex Mono/);

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export active" }).click();
  const exported = await download;
  const theme = JSON.parse(await readFile(await exported.path(), "utf8"));
  theme.theme.name = "Imported Desk";
  delete theme.theme.id;

  await selectTheme(page, "Tape Room");
  await page.locator(".theme-file-input").setInputFiles({
    name: "custom-theme.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(theme)),
  });
  await expect(page.getByRole("button", { name: "Select UI theme" })).toContainText("Imported Desk");
  await expect(page.getByRole("heading", { name: "Environment", exact: true })).toHaveCSS("font-family", /IBM Plex Mono/);
});

test("an older color-only theme still imports with its saved colors", async ({ page }) => {
  await openThemeStudio(page);
  await page.locator(".theme-file-input").setInputFiles({
    name: "legacy-theme.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      format: "audiotheca-theme",
      version: 1,
      theme: { name: "Legacy palette", tokens: { bg: "#211122" } },
    })),
  });

  await expect(page.getByRole("button", { name: "Select UI theme" })).toContainText("Legacy palette");
  await expect(page.locator("html")).toHaveCSS("background-color", "rgb(33, 17, 34)");
  await expect(page.getByRole("heading", { name: "Environment", exact: true })).not.toHaveCSS("font-family", /IBM Plex Mono/);
});

test("built-in palettes keep text, accent and status colors legible on every surface", async ({ page }) => {
  await page.goto("/#/dashboard");
  const violations = await page.evaluate(async () => {
    const presetsModule = "/src/themes/presets.ts";
    const engineModule = "/src/themes/themeEngine.ts";
    const { BUILTIN_THEMES } = await import(presetsModule) as typeof import("../src/themes/presets");
    const { applyTheme } = await import(engineModule) as typeof import("../src/themes/themeEngine");
    const sample = document.createElement("span");
    document.body.append(sample);
    const context = document.createElement("canvas").getContext("2d")!;
    const luminance = (token: string) => {
      sample.style.color = `var(--${token})`;
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = getComputedStyle(sample).color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, (value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    // Shared rule: text, muted text, accent and status colors reach 4.5:1 on ground, surface and raised.
    const pairs = ["text", "text-muted", "text-dim", "accent", "success", "warning", "danger", "ready", "review"]
      .flatMap((text) => ["bg", "bg-panel", "bg-elevated"].map((surface) => [text, surface]));
    pairs.push(["accent-contrast", "accent"]);
    return BUILTIN_THEMES.flatMap((theme) => {
      applyTheme(theme);
      return pairs.flatMap(([text, surface]) => {
        const a = luminance(text);
        const b = luminance(surface);
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        return ratio < 4.5 ? [`${theme.id} ${text}/${surface} ${ratio.toFixed(2)}`] : [];
      });
    });
  });
  expect(violations).toEqual([]);
});

test("rejects malformed theme palettes and keeps the active workspace readable", async ({ page }) => {
  await openThemeStudio(page);
  await page.locator(".theme-file-input").setInputFiles({
    name: "invalid-theme.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ name: "Invalid palette", tokens: { bg: "not-a-color" } })),
  });
  await expect(page.getByRole("alert")).toContainText("Invalid theme token: bg");
  await expect(page.getByRole("button", { name: "Select UI theme" })).toContainText("Tape Room");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
});

test("custom theme edits apply only valid CSS values", async ({ page }) => {
  await openThemeStudio(page);
  await page.getByLabel("Save copy as").fill("Studio test colors");
  await page.getByRole("button", { name: "Duplicate & save" }).click();
  const bg = page.getByRole("textbox", { name: "bg", exact: true });
  const applied = () => page.locator("html").evaluate((root) => root.style.getPropertyValue("--bg"));
  const original = await applied();
  await bg.fill("invalid-color");
  await bg.press("Tab");
  await expect(bg).toHaveAttribute("aria-invalid", "true");
  expect(await applied()).toBe(original);
  await bg.fill("#273348");
  await bg.press("Enter");
  await expect(bg).not.toHaveAttribute("aria-invalid", "true");
  expect(await applied()).toBe("#273348");
  await page.reload();
  expect(await applied()).toBe("#273348");
});

test("rig themes skin the studio gear and a per-piece pick survives a reload", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await expect(page.locator("html")).not.toHaveAttribute("data-gear-console", /.+/);
  await selectTheme(page, "Oxford Room");
  await expect(page.locator("html")).toHaveAttribute("data-gear-console", "oxford-e");
  await expect(page.locator("html")).toHaveAttribute("data-gear-deck", "kadoma-black");
  await page.getByRole("tab", { name: "Mix" }).click();
  const strip = page.getByRole("region", { name: "Channel Low tide" });
  await expect(strip).toHaveCSS("background-image", /linear-gradient/);

  await openThemeStudio(page);
  const consoles = page.getByRole("group", { name: "Mixing console skin" });
  await expect(consoles.getByRole("button", { name: "Theme: Oxford E" })).toHaveAttribute("aria-pressed", "true");
  await consoles.getByRole("button", { name: "Melbourn 80" }).click();
  await page.getByRole("group", { name: "Turntable decks skin" }).getByRole("button", { name: "Plain" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-gear-console", "melbourn-80");
  await expect(page.locator("html")).not.toHaveAttribute("data-gear-deck", /.+/);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-gear-console", "melbourn-80");
  await expect(page.locator("html")).toHaveAttribute("data-gear-mixer", "club-booth");
  await expect(page.locator("html")).not.toHaveAttribute("data-gear-deck", /.+/);
});
