import { describe, expect, it } from "vitest";
import { NAM_MAX_BLOCK, NamError, ampModelWeights, createNamRunner, decodeWeights, encodeWeights, fastTanh, levelMatchGain, parseNamFile, runNam } from "./nam";

/** Small seeded random numbers for weights. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return (s / 2 ** 32) * 2 - 1;
  };
}

type ArrayCfg = { input_size: number; condition_size: number; head_size: number; channels: number; bottleneck?: number; kernel_size: number; dilations: number[]; activation: string; gated: boolean; head_bias: boolean; head?: { out_channels: number; kernel_size: number; bias: boolean } };

function weightCount(layers: ArrayCfg[]) {
  let n = 0;
  for (const a of layers) {
    const B = a.bottleneck ?? a.channels;
    const zc = a.gated ? 2 * B : B;
    n += a.input_size * a.channels;
    for (let l = 0; l < a.dilations.length; l++) n += a.channels * zc * a.kernel_size + zc + a.condition_size * zc + B * a.channels + a.channels;
    const hk = a.head?.kernel_size ?? 1;
    const hs = a.head?.out_channels ?? a.head_size;
    n += B * hs * hk + ((a.head?.bias ?? a.head_bias) ? hs : 0);
  }
  return n + 1;
}

/**
 * A plain, sample-by-sample WaveNet written straight from the maths, with whole
 * histories instead of ring buffers, to check the fast player against.
 */
function referenceWaveNet(layers: ArrayCfg[], w: Float32Array, input: Float32Array, act: (v: number) => number) {
  let p = 0;
  const take = () => w[p++];
  const conv = (cin: number, cout: number, k: number, d: number, bias: boolean) => {
    const W: number[][][] = Array.from({ length: cout }, () => Array.from({ length: cin }, () => new Array(k).fill(0)));
    for (let o = 0; o < cout; o++) for (let j = 0; j < cin; j++) for (let t = 0; t < k; t++) W[o][j][t] = take();
    const b = Array.from({ length: cout }, () => (bias ? take() : 0));
    // x: [time][cin]
    return (x: number[][], t: number) => {
      const y = b.slice();
      for (let o = 0; o < cout; o++)
        for (let j = 0; j < cin; j++)
          for (let tap = 0; tap < k; tap++) {
            const ti = t - d * (k - 1 - tap);
            y[o] += W[o][j][tap] * (ti >= 0 ? x[ti][j] : 0);
          }
      return y;
    };
  };
  const arrays = layers.map((a) => {
    const B = a.bottleneck ?? a.channels;
    const zc = a.gated ? 2 * B : B;
    const rech = conv(a.input_size, a.channels, 1, 1, false);
    const ls = a.dilations.map((d) => ({ conv: conv(a.channels, zc, a.kernel_size, d, true), mix: conv(a.condition_size, zc, 1, 1, false), l1: conv(B, a.channels, 1, 1, true) }));
    const head = conv(B, a.head?.out_channels ?? a.head_size, a.head?.kernel_size ?? 1, 1, a.head?.bias ?? a.head_bias);
    return { a, B, rech, ls, head };
  });
  const scale = take();
  expect(p).toBe(w.length);
  const T = input.length;
  const cond = Array.from(input, (v) => [v]);
  let x: number[][] = cond;
  let headIn: number[][] | null = null;
  for (const arr of arrays) {
    const xs = x.map((_, t) => arr.rech(x, t));
    const heads = Array.from({ length: T }, (_, t) => (headIn ? headIn[t].slice() : new Array(arr.B).fill(0)));
    let cur = xs;
    for (const l of arr.ls) {
      const next: number[][] = [];
      for (let t = 0; t < T; t++) {
        const z = l.conv(cur, t).map((v, i) => v + l.mix(cond, t)[i]);
        const h = arr.a.gated ? z.slice(0, arr.B).map((v, i) => act(v) * (1 / (1 + Math.exp(-z[arr.B + i])))) : z.map(act);
        for (let i = 0; i < arr.B; i++) heads[t][i] += h[i];
        const l1 = l.l1([h], 0);
        next.push(cur[t].map((v, i) => v + l1[i]));
      }
      cur = next;
    }
    headIn = heads.map((_, t) => arr.head(heads, t));
    x = cur;
  }
  return Float32Array.from(headIn!, (h) => scale * h[0]);
}

function namFile(architecture: string, config: unknown, weights: Float32Array, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ version: "0.5.4", architecture, config, weights: Array.from(weights), sample_rate: 48000, metadata: { name: "Test amp", loudness: -24, gear_type: "amp" }, ...extra });
}

/** Feeds the input in uneven blocks so ring buffers wrap at odd places. */
function runInBlocks(r: ReturnType<typeof createNamRunner>, input: Float32Array, sizes: number[]) {
  const out = new Float32Array(input.length);
  let i = 0,
    s = 0;
  while (i < input.length) {
    const n = Math.min(sizes[s++ % sizes.length], input.length - i);
    const a = new Float32Array(NAM_MAX_BLOCK),
      b = new Float32Array(NAM_MAX_BLOCK);
    a.set(input.subarray(i, i + n));
    r.process(a, b, n);
    out.set(b.subarray(0, n), i);
    i += n;
  }
  return out;
}

describe("neural amp models", () => {
  const layers: ArrayCfg[] = [
    { input_size: 1, condition_size: 1, head_size: 3, channels: 5, kernel_size: 3, dilations: [1, 2, 4, 64], activation: "Tanh", gated: false, head_bias: false },
    { input_size: 5, condition_size: 1, head_size: 1, channels: 3, kernel_size: 2, dilations: [8, 1], activation: "Tanh", gated: true, head_bias: true },
  ];
  const r = rng(7);
  const weights = Float32Array.from({ length: weightCount(layers) }, () => r() * 0.6);
  const input = Float32Array.from({ length: 700 }, (_, i) => 0.6 * Math.sin(i * 0.07) + 0.2 * r());

  it("plays a WaveNet the same as the sample-by-sample maths, whatever the block size", () => {
    const m = parseNamFile(namFile("WaveNet", { layers, head: null, head_scale: 0.5 }, weights), "m1", "file.nam");
    expect(m).toMatchObject({ name: "Test amp", architecture: "WaveNet", sampleRate: 48000, loudness: -24, gear: "amp" });
    const want = referenceWaveNet(layers, weights, input, fastTanh);
    const fast = createNamRunner(m.architecture, m.config, ampModelWeights(m));
    const got = runInBlocks(fast, input, [7, 512, 100, 1, 33]);
    for (let i = 0; i < input.length; i++) expect(got[i]).toBeCloseTo(want[i], 4);
    // Reset clears the history: the same input gives the same output again.
    fast.reset();
    const again = runNam(fast, input);
    for (let i = 0; i < input.length; i += 37) expect(again[i]).toBeCloseTo(want[i], 4);
  });

  it("supports a bottleneck and a nested head with its own kernel", () => {
    const cfg: ArrayCfg[] = [{ input_size: 1, condition_size: 1, head_size: 1, channels: 6, bottleneck: 4, kernel_size: 3, dilations: [1, 3], activation: "Tanh", gated: false, head_bias: false, head: { out_channels: 1, kernel_size: 2, bias: true } }];
    const w = Float32Array.from({ length: weightCount(cfg) }, () => r() * 0.5);
    const config = { layers: cfg.map(({ head_size: _h, head_bias: _b, ...rest }) => rest), head_scale: 1 };
    const runner = createNamRunner("WaveNet", config, w);
    // The nested head conv reads the summed skips at t and t-1.
    const ref = referenceWaveNet(cfg, w, input, fastTanh);
    const got = runNam(runner, input);
    for (let i = 0; i < input.length; i += 11) expect(got[i]).toBeCloseTo(ref[i], 4);
  });

  it("plays a two-layer LSTM the same as the maths", () => {
    const H = 4;
    const n = (1 + H) * 4 * H + 4 * H + 2 * H + (H + H) * 4 * H + 4 * H + 2 * H + H + 1;
    const w = Float32Array.from({ length: n }, () => r() * 0.5);
    const m = parseNamFile(namFile("LSTM", { input_size: 1, hidden_size: H, num_layers: 2 }, w), "m2", "lstm.nam");
    const got = runInBlocks(createNamRunner(m.architecture, m.config, ampModelWeights(m)), input, [5, 300]);
    // Reference.
    let p = 0;
    const take = (k: number) => Array.from(w.subarray(p, (p += k)));
    const sig = (v: number) => 1 / (1 + Math.exp(-v));
    const cells = [1, H].map((inSize) => {
      const W = take(4 * H * (inSize + H)),
        b = take(4 * H),
        h = take(H),
        c = take(H);
      return { inSize, W, b, h, c };
    });
    const hw = take(H),
      hb = take(1)[0];
    expect(p).toBe(w.length);
    for (let t = 0; t < input.length; t++) {
      let x = [input[t]];
      for (const cell of cells) {
        const xh = [...x, ...cell.h];
        const g = cell.b.map((bv, row) => bv + xh.reduce((a, v, j) => a + cell.W[row * xh.length + j] * v, 0));
        cell.c = cell.c.map((cv, i) => sig(g[H + i]) * cv + sig(g[i]) * Math.tanh(g[2 * H + i]));
        cell.h = cell.c.map((cv, i) => sig(g[3 * H + i]) * Math.tanh(cv));
        x = cell.h;
      }
      const y = hb + hw.reduce((a, v, i) => a + v * x[i], 0);
      expect(got[t]).toBeCloseTo(y, 5);
    }
  });

  it("refuses files it can't play with a reason", () => {
    expect(() => parseNamFile("not json", "x", "a.nam")).toThrow(NamError);
    expect(() => parseNamFile(namFile("ConvNet", {}, new Float32Array(3)), "x", "a.nam")).toThrow(/can't play "ConvNet"/);
    expect(() => parseNamFile(namFile("WaveNet", { layers, head: null, head_scale: 1 }, weights.subarray(1)), "x", "a.nam")).toThrow(/fewer weights/);
    const film = [{ ...layers[0], conv_pre_film: { active: true } }, layers[1]];
    expect(() => parseNamFile(namFile("WaveNet", { layers: film, head: null, head_scale: 1 }, weights), "x", "a.nam")).toThrow(/FiLM/);
  });

  it("plays the largest model in a slimmable container", () => {
    const inner = JSON.parse(namFile("WaveNet", { layers, head: null, head_scale: 0.5 }, weights));
    const file = JSON.stringify({ architecture: "SlimmableContainer", config: { submodels: [{ max_value: 0.5, model: JSON.parse(namFile("LSTM", { input_size: 1, hidden_size: 1, num_layers: 1 }, new Float32Array(4 * 2 + 4 + 2 + 2))) }, { max_value: 1, model: inner }] }, metadata: { name: "Pack" } });
    const m = parseNamFile(file, "c", "pack.nam");
    expect(m).toMatchObject({ architecture: "WaveNet", name: "Pack" });
  });

  it("keeps weights exactly through the project encoding and matches levels", () => {
    expect(Array.from(decodeWeights(encodeWeights(weights)))).toEqual(Array.from(weights));
    expect(20 * Math.log10(levelMatchGain({ loudness: -24 }))).toBeCloseTo(6, 5);
    expect(levelMatchGain({})).toBe(1);
  });

  it("fast tanh stays close to tanh", () => {
    for (let x = -8; x <= 8; x += 0.01) expect(Math.abs(fastTanh(x) - Math.tanh(x))).toBeLessThan(5e-4);
  });
});
