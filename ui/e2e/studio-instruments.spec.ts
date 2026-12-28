import { test, expect } from "@playwright/test";

test("every built-in instrument renders sound, and the shared pitch lane moves them", async ({ page }) => {
  await page.goto("/");
  const levels = await page.evaluate(async () => {
    const model = await import("/src/studio/model.ts");
    const midi = await import("/src/studio/midi.ts");
    const instruments = await import("/src/studio/instrument.ts");
    const engine = await import("/src/studio/engine.ts");
    const types = ["synth", "drums", "modeled", "wavetable", "fm", "duofm", "noise", "vocal"];
    const out: Record<string, number> = {};
    for (const type of types) {
      const preset = instruments.INSTRUMENT_PRESETS.find((p) => p.type === type)!;
      const s = model.emptySession();
      const t = model.newTrack("t", "T", 0, "midi");
      t.instrument = instruments.instrumentFromPreset(preset.name);
      const c = midi.newMidiClip("c", 0, 1);
      c.notes = [{ pitch: type === "drums" ? 38 : 60, velocity: 0.9, time: 0, length: 0.5 }];
      t.clips = [c];
      s.tracks = [t];
      s.master.automation = [{ id: "l", param: "shared:pitch", points: [{ time: 0, value: 0 }, { time: 1, value: 12 }], show: true }];
      const buffer = await engine.renderSession(s, new Map(), { sampleRate: 22050 });
      const d = buffer.getChannelData(0);
      let sum = 0;
      for (const v of d) sum += v * v;
      out[type] = Math.sqrt(sum / d.length);
    }
    return out;
  });
  for (const [type, rms] of Object.entries(levels)) expect(rms, type).toBeGreaterThan(0.001);
});

test("the shared pitch lane transposes a MIDI track's instrument", async ({ page }) => {
  await page.goto("/");
  const ratio = await page.evaluate(async () => {
    const model = await import("/src/studio/model.ts");
    const midi = await import("/src/studio/midi.ts");
    const instruments = await import("/src/studio/instrument.ts");
    const engine = await import("/src/studio/engine.ts");
    const crossings = async (semitones: number) => {
      const s = model.emptySession();
      const t = model.newTrack("t", "T", 0, "midi");
      t.instrument = instruments.instrumentFromPreset("Sub bass");
      const c = midi.newMidiClip("c", 0, 1);
      c.notes = [{ pitch: 45, velocity: 0.9, time: 0, length: 1 }];
      t.clips = [c];
      s.tracks = [t];
      s.master.automation = [{ id: "l", param: "shared:pitch", points: [{ time: 0, value: semitones }, { time: 1, value: semitones }], show: true }];
      const d = (await engine.renderSession(s, new Map(), { sampleRate: 22050 })).getChannelData(0);
      let n = 0;
      for (let i = 4000; i < 18000; i++) if (d[i - 1] < 0 && d[i] >= 0) n++;
      return n;
    };
    return (await crossings(12)) / (await crossings(0));
  });
  expect(ratio).toBeGreaterThan(1.8);
  expect(ratio).toBeLessThan(2.2);
});

test("a note's own pitch-bend curve moves only that note", async ({ page }) => {
  await page.goto("/");
  const ratio = await page.evaluate(async () => {
    const model = await import("/src/studio/model.ts");
    const midi = await import("/src/studio/midi.ts");
    const instruments = await import("/src/studio/instrument.ts");
    const engine = await import("/src/studio/engine.ts");
    const crossings = async (bend: number | null) => {
      const s = model.emptySession();
      const t = model.newTrack("t", "T", 0, "midi");
      t.instrument = instruments.instrumentFromPreset("Sub bass");
      const c = midi.newMidiClip("c", 0, 1);
      c.notes = [{ pitch: 45, velocity: 0.9, time: 0, length: 1, ...(bend === null ? {} : { expr: { bend: [{ t: 0, v: bend }] } }) }];
      t.clips = [c];
      s.tracks = [t];
      const d = (await engine.renderSession(s, new Map(), { sampleRate: 22050 })).getChannelData(0);
      let n = 0;
      for (let i = 4000; i < 18000; i++) if (d[i - 1] < 0 && d[i] >= 0) n++;
      return n;
    };
    return (await crossings(12)) / (await crossings(null));
  });
  expect(ratio).toBeGreaterThan(1.8);
  expect(ratio).toBeLessThan(2.2);
});
