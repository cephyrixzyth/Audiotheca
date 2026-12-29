import { expect, test } from "@playwright/test";

test("new inserts, sidechains, timed sends and effect blocks render in the mix", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  const result = await page.evaluate(async () => {
    const at = (p: string) => new URL(p, location.origin).href;
    const engine = (await import(at("/src/studio/engine.ts"))) as typeof import("../src/studio/engine");
    const model = (await import(at("/src/studio/model.ts"))) as typeof import("../src/studio/model");
    const effects = (await import(at("/src/studio/effects.ts"))) as typeof import("../src/studio/effects");
    const rate = 22050;
    const tone = (seconds: number, f: (t: number) => number) => {
      const b = new AudioBuffer({ numberOfChannels: 2, length: rate * seconds, sampleRate: rate });
      for (let c = 0; c < 2; c++) {
        const d = b.getChannelData(c);
        for (let i = 0; i < d.length; i++) d[i] = f(i / rate);
      }
      return b;
    };
    const saw = tone(2, (t) => 0.4 * (((t * 110) % 1) * 2 - 1));
    const clicks = tone(2, (t) => ((t % 0.5) < 0.01 ? 0.9 : 0));
    const steady = tone(2, (t) => 0.3 * Math.sin(2 * Math.PI * 220 * t));
    const bank = new Map<string, AudioBuffer>([["saw", saw], ["kick", clicks], ["sine", steady], ["ir", tone(1, (t) => Math.exp(-t * 8) * Math.sin(t * 9000))]]) as unknown as import("../src/studio/engine").AudioBank;
    const clip = (id: string, src: string, start: number, length: number) => ({ ...model.newClip(id, { id: src, name: src, duration: 2 }, start), length });
    const base = () => {
      const s = model.emptySession();
      s.sources = [{ id: "saw", name: "saw", duration: 2 }, { id: "kick", name: "kick", duration: 2 }, { id: "sine", name: "sine", duration: 2 }, { id: "ir", name: "ir", duration: 1 }];
      const t = model.newTrack("t", "Saw", 0);
      t.clips = [clip("c", "saw", 0, 2)];
      s.tracks = [t];
      s.master.softClip = false;
      return s;
    };
    const stats = (b: AudioBuffer, from = 0, to = b.duration) => {
      const d = b.getChannelData(0);
      let sum = 0, peak = 0, bad = 0;
      const a = Math.floor(from * b.sampleRate), z = Math.min(d.length, Math.floor(to * b.sampleRate));
      for (let i = a; i < z; i++) {
        if (!Number.isFinite(d[i])) bad++;
        sum += d[i] * d[i];
        peak = Math.max(peak, Math.abs(d[i]));
      }
      return { rms: Math.sqrt(sum / Math.max(1, z - a)), peak, bad };
    };
    const out: Record<string, { rms: number; peak: number; bad: number }> = {};
    const fresh = ["dyneq", "ducker", "convolver", "amp", "cabinet", "pedal", "wah", "tape", "vocoder", "pitch", "harmonizer", "widener", "formant", "reverser", "grainhold", "vowel", "disperser", "cyclebend", "spring"] as const;
    for (const type of fresh) {
      for (const preset of effects.PRESETS[type]) {
        const s = base();
        s.tracks[0].inserts = [{ ...effects.defaultEffect(type, "e"), params: { ...effects.defaultEffect(type, "e").params, ...preset.params }, ...(effects.IR_TYPES.has(type) ? { ir: "ir" } : {}) }];
        const b = await engine.renderSession(s, bank, { sampleRate: rate, tail: 0.5 });
        out[type + " / " + preset.name] = stats(b);
      }
    }
    // Sidechain: the kick track keys a compressor on a steady tone.
    const duck = async (keyed: boolean) => {
      const s = base();
      const k = model.newTrack("k", "Kick", 1);
      k.clips = [clip("ck", "kick", 0, 2)];
      k.volume = 0;
      s.tracks[0].clips = [clip("c", "sine", 0, 2)];
      s.tracks[0].inserts = [{ ...effects.defaultEffect("compressor", "comp"), params: { ...effects.defaultEffect("compressor", "comp").params, threshold: -40, ratio: 20, attack: 0.001, release: 0.1 }, ...(keyed ? { sidechain: "k" } : {}) }];
      s.tracks.push(k);
      const b = await engine.renderSession(s, bank, { sampleRate: rate });
      return stats(b, 0.505, 0.56).rms;
    };
    // A delayed send to a bus, and the same bus looping back into itself.
    const echo = async (feedback: boolean) => {
      const s = base();
      // One click, in a clip that is still playing when the echoes arrive: some browser versions
      // stop a delay's output once the source feeding it has ended.
      s.tracks[0].clips = [clip("c", "kick", 0, 0.45)];
      const bus = model.newTrack("bus", "Echo", 1, "bus");
      s.tracks.push(bus);
      s.tracks[0].sends = [{ id: "s", target: "bus", level: 1, pre: false, delay: 0.3 }];
      if (feedback) bus.sends = [{ id: "fb", target: "bus", level: 0.5, pre: false, delay: 0.3 }];
      const b = await engine.renderSession(s, bank, { sampleRate: rate, to: 1.5 });
      return { first: stats(b, 0.29, 0.33).peak, second: stats(b, 0.59, 0.63).peak, before: stats(b, 0.15, 0.28).peak };
    };
    // An effect block over the first second only.
    const region = async () => {
      const s = base();
      s.tracks[0].clips = [clip("c", "sine", 0, 2)];
      s.blocks = { fx: [{ id: "g", scope: "above", under: "t", start: 0, end: 1, effect: { ...effects.defaultEffect("gain", "x"), params: { ...effects.defaultEffect("gain", "x").params, gain: -24 } } }], automation: [], sends: [] };
      const b = await engine.renderSession(s, bank, { sampleRate: rate });
      return { inside: stats(b, 0.2, 0.8).rms, outside: stats(b, 1.2, 1.8).rms };
    };
    // Modulators: an LFO on volume, a macro turning volume down, and a follower ducking under the kick.
    const mods = await import(at("/src/studio/modulators.ts")) as typeof import("../src/studio/modulators");
    const modulated = async (setup: (s: import("../src/studio/model").Session) => void) => {
      const s = base();
      s.tracks[0].clips = [clip("c", "sine", 0, 2)];
      s.tracks[0].volume = 0.5;
      setup(s);
      return engine.renderSession(s, bank, { sampleRate: rate });
    };
    const windows = (b: AudioBuffer) => Array.from({ length: 16 }, (_, i) => stats(b, i * 0.125, (i + 1) * 0.125).rms);
    const lfo = windows(await modulated((s) => {
      const m = mods.newModulator("l", "lfo", 0);
      m.sync = 0;
      m.rate = 2;
      m.targets = [{ strip: "t", param: "volume", depth: 0.4 }];
      s.modulators = [m];
    }));
    const flat = windows(await modulated(() => undefined));
    const macro = windows(await modulated((s) => {
      const m = mods.newModulator("k", "macro", 0);
      m.value = 1;
      m.targets = [{ strip: "t", param: "volume", depth: -0.2 }];
      s.modulators = [m];
    }));
    const modResult = { lfoSpread: Math.max(...lfo) - Math.min(...lfo), flatSpread: Math.max(...flat) - Math.min(...flat), macro: macro[8], flat: flat[8] };
    return { mods: modResult, out, duck: { keyed: await duck(true), plain: await duck(false) }, echo: await echo(false), loop: await echo(true), region: await region() };
  });

  for (const [name, s] of Object.entries(result.out)) {
    expect(s.bad, name).toBe(0);
    expect(s.rms, name).toBeGreaterThan(0.002);
    expect(s.peak, name).toBeLessThan(8);
  }
  expect(Object.keys(result.out).length).toBeGreaterThan(40);
  expect(result.duck.keyed).toBeLessThan(result.duck.plain * 0.7);
  expect(result.echo.before).toBeLessThan(0.05);
  expect(result.echo.first).toBeGreaterThan(0.3);
  expect(result.echo.second).toBeLessThan(0.05);
  expect(result.loop.second).toBeGreaterThan(0.1);
  expect(result.mods.lfoSpread).toBeGreaterThan(0.05);
  expect(result.mods.flatSpread).toBeLessThan(0.01);
  expect(result.mods.macro).toBeLessThan(result.mods.flat * 0.8);
  expect(result.region.inside).toBeLessThan(result.region.outside * 0.2);
});
