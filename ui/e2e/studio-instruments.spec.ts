import { expect, test } from "@playwright/test";

test("the thirty modeled instruments and their live variants render playable audio", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  const rendered = await page.evaluate(async () => {
    const modulePath = new URL("/src/studio/instrument.ts", location.origin).href;
    const { INSTRUMENT_PRESETS, instrumentFromPreset, playNote } = await import(modulePath) as
      typeof import("../src/studio/instrument");
    const presets = INSTRUMENT_PRESETS.filter((preset) => preset.type === "modeled");
    const result: { name: string; peak: number; tail: number; signature: string }[] = [];
    for (const preset of presets) {
      const sampleRate = 16_000;
      const context = new OfflineAudioContext(1, sampleRate * 3, sampleRate);
      const note = playNote(context, instrumentFromPreset(preset.name), 60, 0.8, 0.02, 0.53, context.destination);
      const samples = (await context.startRendering()).getChannelData(0);
      const signature = [0.083, 0.139, 0.226, 0.287, 0.439, 0.567].map((time) => samples[Math.round(sampleRate * time)].toFixed(5)).join(",");
      let peak = 0;
      let tail = 0;
      for (let i = 0; i < samples.length; i++) {
        peak = Math.max(peak, Math.abs(samples[i]));
        if (i >= (note.end() + 0.05) * sampleRate) tail = Math.max(tail, Math.abs(samples[i]));
      }
      result.push({ name: preset.name, peak, tail, signature });
    }
    return result;
  });

  expect(rendered).toHaveLength(60);
  expect(new Set(rendered.map((voice) => voice.signature)).size).toBe(60);
  for (const { name, peak, tail } of rendered) {
    expect(peak, name).toBeGreaterThan(0.025);
    expect(peak, name).toBeLessThan(1);
    expect(tail, name).toBeLessThan(0.001);
  }
});
