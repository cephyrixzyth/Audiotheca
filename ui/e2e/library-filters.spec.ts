import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("filters the listing by marks with removable chips and keeps it as a smart playlist", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search paths" });
  await search.fill("120bpm");
  await search.press("Enter");
  const kick = page.locator("button.linkish-btn", { hasText: /^kick_120bpm_C\.wav$/ });
  const snare = page.locator("button.linkish-btn", { hasText: /^snare_120bpm\.wav$/ });
  await expect(kick).toBeVisible();
  // Mark the kick from the keyboard: F for favorite, 4 for four stars.
  await kick.click();
  await page.keyboard.press("f");
  await page.keyboard.press("4");
  await expect(page.getByText(/favorites|Rated/i).first()).toBeVisible();

  const filters = page.getByRole("group", { name: "Filter by marks" });
  await filters.getByRole("button", { name: "Favorites" }).click();
  await expect(kick).toBeVisible();
  await expect(snare).toHaveCount(0);
  await filters.getByRole("combobox", { name: "Minimum rating" }).selectOption("5");
  await expect(kick).toHaveCount(0);
  await filters.getByRole("button", { name: "Remove filter 5 stars" }).click();
  await expect(kick).toBeVisible();

  await filters.getByRole("button", { name: "Save as smart playlist…" }).click();
  const name = "Faves " + Date.now();
  await filters.getByRole("textbox", { name: "Smart playlist name" }).fill(name);
  await filters.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(`Saved smart playlist “${name}”`)).toBeVisible();
  await filters.getByRole("button", { name: "Clear filters" }).click();
  await expect(snare).toBeVisible();

  const shelves = page.getByRole("navigation", { name: "Library shelves" });
  await shelves.getByRole("button", { name, exact: true }).click();
  await expect(kick).toBeVisible();
  await expect(snare).toHaveCount(0);
  await shelves.getByRole("button", { name: `Remove smart playlist ${name}` }).click();

  // Leave the marks as they were for other tests.
  await kick.click();
  await page.keyboard.press("f");
  await page.keyboard.press("0");
});
