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

async function preset(page: import("@playwright/test").Page, label: string) {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label });
}

test("Editing layout: strip silence, groups, slice tool and sections", async ({ page }) => {
  await preset(page, "Editing");
  const tools = page.locator('[data-studio-panel="cliptools"]');
  await expect(tools).toBeVisible();
  const clips = page.locator(".daw-clip");
  const before = await clips.count();

  // The demo selects a clip; split it at its transients.
  await tools.getByLabel("Split at").selectOption("transients");
  await tools.getByRole("button", { name: "Split at transients" }).click();
  await expect(tools.getByRole("status")).toContainText(/part|Nothing/);

  // Slice tool: C turns it on, a click cuts, Escape ends it.
  const first = clips.first();
  await page.locator(".daw-timeline").hover();
  await page.keyboard.press("c");
  await expect(page.locator(".daw-lane-area[data-tool=slice]").first()).toBeVisible();
  const count = await clips.count();
  // Alt turns snapping off, so the cut lands exactly under the pointer.
  const box = (await first.boundingBox())!;
  await first.click({ position: { x: box.width * 0.37, y: box.height * 0.3 }, modifiers: ["Alt"] });
  await expect(clips).toHaveCount(count + 1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".daw-lane-area[data-tool]")).toHaveCount(0);
  expect(await clips.count()).toBeGreaterThanOrEqual(before);

  // Group two clips; clicking one then selects both.
  await clips.nth(0).click();
  await clips.nth(1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+g");
  await page.locator(".daw-ruler").click({ position: { x: 5, y: 5 } });
  await clips.nth(0).click();
  await expect(page.locator(".daw-clip.is-selected")).toHaveCount(2);

  // Sections need markers; one marker gives "Start" and the marked part.
  const arrange = page.locator('[data-studio-panel="arrangetools"]');
  await page.getByRole("button", { name: "Unfold Sections and scenes" }).click();
  await page.locator(".daw-ruler").click({ position: { x: 200, y: 5 } });
  await page.keyboard.press("m");
  await expect(arrange.locator("ol.daw-tool-list > li")).toHaveCount(2);
});

test("Post-production layout: timecode, ADR cues, comments and versions", async ({ page }) => {
  await preset(page, "Post-production");
  const post = page.locator('[data-studio-panel="post"]');
  await expect(post).toBeVisible();
  await post.getByLabel("Frame rate").selectOption("29.97");
  await post.getByLabel("Drop frame").check();
  await expect(post.getByLabel("Playhead timecode")).toHaveText(/^\d\d:\d\d:\d\d;\d\d$/);
  await post.getByText("ADR cues").click();
  await post.getByRole("button", { name: "Add cue (loop range)" }).click();
  await post.getByLabel("Character").fill("ANNA");
  await post.getByLabel("Line", { exact: true }).fill("We have to go.");
  await expect(post.getByRole("button", { name: "Cue sheet CSV" })).toBeEnabled();

  const collab = page.locator('[data-studio-panel="collab"]');
  await collab.getByLabel("Comment", { exact: true }).fill("Breath here is loud");
  await collab.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator(".daw-comment-pin")).toHaveCount(1);
  await collab.getByText(/Versions in this project/).click();
  await collab.getByLabel("Version name").fill("Before notes");
  await collab.getByRole("button", { name: "Save version" }).click();
  await collab.getByRole("button", { name: "Compare" }).click();
  await expect(collab.locator(".daw-compare")).toBeVisible();
});

test("Arrangement tools: scenes share audio and regions show in the ruler", async ({ page }) => {
  await preset(page, "Editing");
  const arrange = page.locator('[data-studio-panel="arrangetools"]');
  await page.getByRole("button", { name: "Unfold Sections and scenes" }).click();
  await arrange.locator("summary", { hasText: "Scenes" }).click();
  await arrange.getByLabel("New scene name").fill("Alt chorus");
  const clipCount = await page.locator(".daw-clip").count();
  await arrange.getByRole("button", { name: "New empty" }).click();
  await expect(page.locator(".daw-clip")).toHaveCount(0);
  await arrange.getByRole("button", { name: "Show" }).click();
  await expect(page.locator(".daw-clip")).toHaveCount(clipCount);

  await arrange.getByText("Loop, choke and restart regions").click();
  await arrange.getByRole("button", { name: "Restart point here" }).click();
  await expect(page.locator(".daw-region.is-start")).toHaveCount(1);
});
