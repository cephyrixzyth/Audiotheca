import { expect, test } from "@playwright/test";
import { join } from "node:path";

test.use({ viewport: { width: 1400, height: 1000 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("lassoes sounds on the map and collects them, or picks a whole group", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const root = (await page.getByTitle(/[\\/]library$/).first().getAttribute("title")) ?? "";
  const folder = join(root, "a", "AcmeAudio", "SynthOne");
  const point = (name: string, x: number, y: number, cluster: number) => ({ path: join(folder, name), name, folder, x, y, cluster, duration_s: 0.3 });
  // The demo sounds are silent, so the index is empty here; the map answers with a fixed layout.
  await page.route(/\/api\/samples\/similarity\/map\?/, (route) =>
    route.fulfill({
      json: {
        points: [
          point("kick_120bpm_C.wav", -0.8, 0.7, 0),
          point("snare_120bpm.wav", -0.6, 0.5, 0),
          point("pad_a.wav", 0.7, -0.6, 1),
          point("pad_b.wav", 0.8, -0.7, 1),
        ],
        clusters: [
          { id: 0, size: 2, tags: ["short", "punchy"], x: -0.7, y: 0.6 },
          { id: 1, size: 2, tags: ["long", "soft"], x: 0.75, y: -0.65 },
        ],
        indexed: 4,
        total: 4,
        method: "features",
      },
    }),
  );
  await page.getByRole("button", { name: "Sound map" }).click();
  const map = page.getByRole("region", { name: "Sound map" });
  await expect(map).toContainText("drag a loop around points");
  const canvas = map.locator("canvas");
  const box = (await canvas.boundingBox())!;
  // Loop around the top-left quarter, where the two drums sit.
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
  await page.mouse.move(...at(0.02, 0.02));
  await page.mouse.down();
  for (const [fx, fy] of [[0.45, 0.02], [0.45, 0.45], [0.02, 0.45], [0.02, 0.03]] as const) await page.mouse.move(...at(fx, fy), { steps: 4 });
  await page.mouse.up();

  const bar = page.getByRole("toolbar", { name: "2 items selected" });
  await expect(bar).toBeVisible();
  await bar.getByRole("combobox", { name: "Add selected items to a collection" }).selectOption({ label: "New collection…" });
  await bar.getByRole("textbox", { name: "New collection name" }).fill("Drum kit " + Date.now());
  await bar.getByRole("button", { name: "Create" }).click();
  await expect(page.getByText(/Made the collection Drum kit \d+ with 2 items\./)).toBeVisible();
  await bar.getByRole("button", { name: "Clear selection" }).click();
  await expect(bar).toHaveCount(0);

  // Without a pointer: highlight a group, then pick all of it.
  await map.getByRole("button", { name: /^long, soft/ }).click();
  await map.getByRole("button", { name: "Pick this group" }).click();
  await expect(page.getByRole("toolbar", { name: "2 items selected" })).toBeVisible();
});
