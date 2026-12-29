import { test, expect } from "@playwright/test";

/** A short 16-bit mono WAV of a sine tone. */
function toneWav(seconds = 0.5, rate = 22050): Buffer {
  const n = Math.round(seconds * rate);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVE", 8);
  head.write("fmt ", 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
    localStorage.removeItem("audiotheca.studio.layouts.v1");
  });
});

test("generate panel explains how to add a generator when none is installed", async ({ page }) => {
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Sound design" });
  const panel = page.locator('[data-studio-panel="generate"]');
  await panel.scrollIntoViewIfNeeded();
  await expect(panel.getByText("generate_audio(prompt, kind, seconds, out_path)", { exact: false })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Generate", exact: true })).toBeDisabled();
});

test("generate panel places a generated sound on a new track", async ({ page }) => {
  let polls = 0;
  const job = { id: "j1", kind: "sfx", prompt: "door slam", voice: "", seconds: 2, path: null, error: null, engine: "extension:test" };
  await page.route("**/api/generate/status", (r) => r.fulfill({ json: {
    generate: "extension:test", voice: null, max_seconds: 300, help: null,
    kinds: [{ id: "music", label: "Music" }, { id: "sfx", label: "Sound effect" }],
  } }));
  await page.route("**/api/generate/start", async (r) => {
    expect(r.request().postDataJSON()).toEqual({ kind: "sfx", prompt: "door slam", seconds: 2 });
    await r.fulfill({ json: { ...job, status: "running" } });
  });
  await page.route("**/api/generate/jobs/j1", (r) => r.fulfill({ json: { ...job, status: ++polls > 1 ? "done" : "running", path: "/lib/Generated/sfx.wav" } }));
  await page.route("**/api/media/stream**", (r) => r.fulfill({ body: toneWav(), contentType: "audio/wav" }));
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption({ label: "Sound design" });
  const panel = page.locator('[data-studio-panel="generate"]');
  await panel.scrollIntoViewIfNeeded();
  const tracks = await page.locator(".daw-track-head").count();
  await panel.getByLabel("Seconds").fill("2");
  await panel.getByLabel("Description").fill("door slam");
  await panel.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".daw-track-head")).toHaveCount(tracks + 1, { timeout: 10_000 });
  await expect(panel.getByRole("list", { name: "Generated sounds" })).toContainText("door slam");
});
