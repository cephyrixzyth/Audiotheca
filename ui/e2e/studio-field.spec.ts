import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
    localStorage.removeItem("audiotheca.studio.layouts.v1");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("texture field renders the same sound from its seed, and coupling changes it", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const f = await import("/src/studio/textureField.ts");
    const spec = f.randomField(1234, 6, { kinds: ["tone", "voice", "noise"] });
    const a = await f.renderField(spec, 2, 22050);
    const b = await f.renderField(spec, 2, 22050);
    const still = { ...spec, frozen: true, coupling: 0 };
    const frozen = await f.renderField(still, 2, 22050);
    const frozenAgain = await f.renderField(still, 2, 22050);
    const rms = (d: Float32Array) => Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length);
    const minus = (x: Float32Array, y: Float32Array) => x.map((v, i) => v - y[i]);
    return {
      rms: rms(a[0]),
      // Without coupling there is no feedback loop, so the seed renders the same samples.
      same: rms(minus(frozen[0], frozenAgain[0])) / rms(frozen[0]),
      // Nodes bending each other in a loop amplify rounding differences, so coupled renders are compared by level.
      level: Math.abs(rms(a[0]) - rms(b[0])) / rms(a[0]),
      apart: rms(minus(a[0], frozen[0])) / rms(a[0]),
    };
  });
  expect(result.rms).toBeGreaterThan(0.005);
  expect(result.same).toBeLessThan(1e-3);
  expect(result.level).toBeLessThan(0.05);
  expect(result.apart).toBeGreaterThan(0.2);
});

test("texture field panel previews and adds a clip to the timeline", async ({ page }) => {
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Sound design" });
  const field = page.locator('[data-studio-panel="field"]');
  await field.scrollIntoViewIfNeeded();
  await expect(field.locator(".field-node")).toHaveCount(7);
  await field.getByLabel("Number of nodes").fill("5");
  await expect(field.locator(".field-node")).toHaveCount(5);
  await field.locator(".field-node").first().click();
  await expect(field.locator(".field-node.is-off")).toHaveCount(1);
  await field.getByLabel("Field length").selectOption("4");
  if (process.env.FIELD_SHOT) await field.screenshot({ path: process.env.FIELD_SHOT });
  const tracks = await page.locator(".daw-track-head").count();
  await field.getByRole("button", { name: "Add to timeline" }).click();
  await expect(page.locator(".daw-track-head")).toHaveCount(tracks + 1);
});
