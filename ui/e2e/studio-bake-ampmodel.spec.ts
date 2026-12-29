import { expect, test } from "@playwright/test";

test("a baked effect block sounds the same as the live block", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  const result = await page.evaluate(async () => {
    const at = (p: string) => new URL(p, location.origin).href;
    const engine = (await import(at("/src/studio/engine.ts"))) as typeof import("../src/studio/engine");
    const model = (await import(at("/src/studio/model.ts"))) as typeof import("../src/studio/model");
    const effects = (await import(at("/src/studio/effects.ts"))) as typeof import("../src/studio/effects");
    const bake = (await import(at("/src/studio/bake.ts"))) as typeof import("../src/studio/bake");
    const blocks = (await import(at("/src/studio/blocks.ts"))) as typeof import("../src/studio/blocks");
    const rate = 22050;
    const saw = new AudioBuffer({ numberOfChannels: 2, length: rate * 2, sampleRate: rate });
    for (let c = 0; c < 2; c++) {
      const d = saw.getChannelData(c);
      for (let i = 0; i < d.length; i++) d[i] = 0.4 * ((((i / rate) * 110) % 1) * 2 - 1);
    }
    const bank = new Map<string, AudioBuffer>([["saw", saw]]) as unknown as import("../src/studio/engine").AudioBank;
    const s = model.emptySession();
    s.sources = [{ id: "saw", name: "saw", duration: 2 }];
    const t = model.newTrack("t", "Saw", 0);
    t.clips = [{ ...model.newClip("c", s.sources[0], 0), length: 2 }];
    t.inserts = [effects.defaultEffect("eq", "eq")];
    t.volume = 0.7;
    t.pan = -0.4;
    s.tracks = [t];
    s.master.softClip = false;
    const fx = { ...effects.defaultEffect("filter", "f"), params: { ...effects.defaultEffect("filter", "f").params, cutoff: 600 } };
    s.blocks = { fx: [{ id: "b", scope: "tracks", tracks: ["t"], start: 0.5, end: 1.5, effect: fx }], automation: [{ id: "v", scope: "tracks", tracks: ["t"], start: 0, end: 2, param: "volume", points: [{ time: 0, value: 1 }, { time: 2, value: 0.3 }] }], sends: [] };
    const live = await engine.renderSession(s, bank, { sampleRate: rate, tail: 0.5 });
    // Bake as the Studio does.
    const block = s.blocks.fx[0];
    const rendered = await bake.renderBake(s, block, "t", (x, o) => engine.renderSession(x, bank, { ...o, sampleRate: rate }), 2);
    bank.set("baked", rendered);
    const baked = { ...s, sources: [...s.sources, { id: "baked", name: "baked", duration: rendered.duration }], blocks: { ...s.blocks, fx: [{ ...block, bake: { key: "", tracks: { t: { sourceId: "baked", start: 0.5 } } } }] } };
    baked.blocks.fx[0].bake!.key = bake.bakeKey(baked, baked.blocks.fx[0]);
    const state = bake.bakeState(baked, baked.blocks.fx[0]);
    const inserts = blocks.expandBlocks(baked).tracks[0].inserts.length;
    const played = await engine.renderSession(baked, bank, { sampleRate: rate, tail: 0.5 });
    let diff = 0, peak = 0, inBlock = 0;
    for (let c = 0; c < 2; c++) {
      const a = live.getChannelData(c), b = played.getChannelData(c);
      for (let i = 0; i < a.length; i++) {
        diff = Math.max(diff, Math.abs(a[i] - b[i]));
        peak = Math.max(peak, Math.abs(a[i]));
        if (i > rate * 0.6 && i < rate * 1.4) inBlock = Math.max(inBlock, Math.abs(b[i]));
      }
    }
    // Editing the block makes the bake stale and the block runs live again.
    const edited = { ...baked, blocks: { ...baked.blocks, fx: [{ ...baked.blocks.fx[0], end: 1.6 }] } };
    return { state, inserts, diff, peak, inBlock, stale: bake.bakeState(edited, edited.blocks.fx[0]), liveAgain: blocks.expandBlocks(edited).tracks[0].inserts.length };
  });
  expect(result.state).toBe("baked");
  expect(result.inserts).toBe(1);
  expect(result.peak).toBeGreaterThan(0.1);
  expect(result.inBlock).toBeGreaterThan(0.01);
  expect(result.diff).toBeLessThan(0.01);
  expect(result.stale).toBe("stale");
  expect(result.liveAgain).toBe(2);
});

test("a neural amp model insert plays its model in the mix", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  const result = await page.evaluate(async () => {
    const at = (p: string) => new URL(p, location.origin).href;
    const engine = (await import(at("/src/studio/engine.ts"))) as typeof import("../src/studio/engine");
    const model = (await import(at("/src/studio/model.ts"))) as typeof import("../src/studio/model");
    const effects = (await import(at("/src/studio/effects.ts"))) as typeof import("../src/studio/effects");
    const nam = (await import(at("/src/studio/nam.ts"))) as typeof import("../src/studio/nam");
    const rate = 48000;
    // A small WaveNet: one layer array, 4 channels, kernel 3, dilations 1 2 4 8.
    const C = 4, K = 3, dil = [1, 2, 4, 8];
    const count = C + dil.length * (C * C * K + C + C + C * C + C) + C + 1 + 1;
    let seed = 3;
    const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const weights = Array.from({ length: count }, () => r() * 0.5);
    const file = JSON.stringify({ version: "0.5.4", architecture: "WaveNet", sample_rate: rate, metadata: { name: "Small amp", loudness: -20 }, config: { layers: [{ input_size: 1, condition_size: 1, head_size: 1, channels: C, kernel_size: K, dilations: dil, activation: "Tanh", gated: false, head_bias: true }], head: null, head_scale: 0.8 }, weights });
    const amp = nam.parseNamFile(file, "amp1", "small.nam");
    const input = new AudioBuffer({ numberOfChannels: 2, length: rate, sampleRate: rate });
    for (let c = 0; c < 2; c++) {
      const d = input.getChannelData(c);
      for (let i = 0; i < d.length; i++) d[i] = 0.5 * Math.sin((2 * Math.PI * 196 * i) / rate);
    }
    const bank = new Map<string, AudioBuffer>([["gtr", input]]) as unknown as import("../src/studio/engine").AudioBank;
    const s = model.emptySession();
    s.sources = [{ id: "gtr", name: "gtr", duration: 1 }];
    const t = { ...model.newTrack("t", "Guitar", 0), volume: 1 };
    t.clips = [{ ...model.newClip("c", s.sources[0], 0), length: 1 }];
    const e = effects.defaultEffect("ampmodel", "a");
    t.inserts = [{ ...e, model: "amp1", params: { ...e.params, level: 0 } }];
    s.tracks = [t];
    s.ampModels = [amp];
    s.master.softClip = false;
    const out = await engine.renderSession(s, bank, { sampleRate: rate });
    // The same model run directly, after the same settling on silence.
    const runner = nam.createNamRunner(amp.architecture, amp.config, nam.ampModelWeights(amp));
    nam.prewarm(runner, 8192);
    const want = nam.runNam(runner, input.getChannelData(0));
    const got = out.getChannelData(0);
    let diff = 0, peak = 0;
    for (let i = 0; i < rate; i++) {
      diff = Math.max(diff, Math.abs(got[i] - want[i]));
      peak = Math.max(peak, Math.abs(want[i]));
    }
    // Without a model the insert passes the tone controls only.
    const dry = { ...s, tracks: [{ ...t, inserts: [{ ...e, params: { ...e.params, level: 0 } }] }] };
    const plain = (await engine.renderSession(dry, bank, { sampleRate: rate })).getChannelData(0);
    let plainDiff = 0;
    for (let i = 0; i < rate; i++) plainDiff = Math.max(plainDiff, Math.abs(plain[i] - input.getChannelData(0)[i]));
    return { name: amp.name, diff, peak, plainDiff };
  });
  expect(result.name).toBe("Small amp");
  expect(result.peak).toBeGreaterThan(0.01);
  expect(result.diff).toBeLessThan(1e-4);
  expect(result.plainDiff).toBeLessThan(1e-3);
});
