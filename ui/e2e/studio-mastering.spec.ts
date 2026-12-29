import { expect, test } from "@playwright/test";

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

test("Mastering layout suggests a master chain, checks it and shows the analyser", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Mastering" });
  const panel = page.locator('[data-studio-panel="mastering"]');
  await expect(panel).toBeVisible();
  await panel.getByLabel("Genre").selectOption({ label: "Electronic / dance" });
  await panel.getByRole("button", { name: "Suggest a master chain" }).click();
  await expect(panel.locator(".daw-plan")).toContainText("Before the master", { timeout: 60_000 });
  await panel.getByRole("button", { name: "Replace master inserts" }).click();
  await expect(panel.getByRole("list", { name: /Checks for/ })).toContainText("Master:", { timeout: 60_000 });

  await panel.getByRole("button", { name: "Find frequency clashes" }).click();
  await expect(panel.getByRole("list", { name: "Frequency clashes" })).toBeVisible({ timeout: 60_000 });
  const before = await page.locator(".daw-strip:not(.is-group)").count();
  await panel.getByRole("button", { name: /Print the/ }).click();
  await expect(page.locator(".daw-strip:not(.is-group)")).toHaveCount(before + 1, { timeout: 60_000 });

  const analyser = page.locator('[data-studio-panel="analyser"]');
  await expect(analyser.getByRole("img", { name: "Vectorscope" })).toBeVisible();
  await analyser.getByRole("button", { name: "Mono" }).click();
  await expect(analyser.getByRole("button", { name: "Mono" })).toHaveAttribute("aria-pressed", "true");
  await analyser.getByLabel("Third-octave bars").check();
  await expect(analyser.getByRole("img", { name: "Third-octave spectrum" })).toBeVisible();
});

test("Mixing layout adds timeline blocks and a modulator", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Mixing" });
  await page.getByRole("button", { name: "Unfold Timeline blocks" }).click();
  const blocks = page.locator('[data-studio-panel="blocks"]');
  await blocks.getByLabel("Effect for a new block").selectOption({ label: "Spring reverb" });
  await blocks.getByRole("button", { name: "Add effect block" }).click();
  await expect(blocks.locator(".daw-block")).toHaveCount(1);
  await blocks.getByLabel("Swap effect").selectOption({ label: "Phase disperser" });
  await expect(blocks.locator(".daw-block-head")).toContainText("Phase disperser");
  await blocks.getByRole("button", { name: "Add automation block" }).click();
  await blocks.getByLabel("Automation shape").selectOption({ label: "Ramp" });
  await blocks.getByLabel("Reverse").check();
  await expect(blocks.locator(".daw-block")).toHaveCount(2);

  await page.getByRole("button", { name: "Unfold Modulators" }).click();
  const mods = page.locator('[data-studio-panel="modulators"]');
  await mods.getByRole("button", { name: "Add modulator" }).click();
  await mods.getByRole("button", { name: "Add target" }).click();
  await expect(mods.getByLabel("Target 1 depth")).toBeVisible();
  await page.getByRole("button", { name: "Unfold Snapshots and templates" }).click();
  const snaps = page.locator('[data-studio-panel="snapshots"]');
  await snaps.getByRole("button", { name: "Save snapshot" }).click();
  await expect(snaps.getByRole("list", { name: "Snapshots" })).toContainText("matches the mix");
  const strips = await page.locator(".daw-strip:not(.is-group)").count();
  await snaps.getByLabel("Track template").selectOption({ label: "Lead vocal with reverb and delay returns" });
  await expect(page.locator(".daw-strip:not(.is-group)")).toHaveCount(strips + 3);
  await snaps.getByRole("button", { name: "Recall" }).click();
  await page.getByRole("button", { name: "Play mix" }).click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: /Pause|Stop/ }).first().click();
});
