import { describe, expect, it } from "vitest";
import {
  analyzeAudio,
  channelOffset,
  declick,
  declip,
  defaultRepair,
  dehum,
  detectHum,
  REPAIR_KINDS,
  REPAIR_PRESETS,
  REPAIRS,
  runRepairs,
  spectralDenoise,
  spectralEdit,
  spectrogramImage,
  stereoRepair,
  toneCurve,
  matchTone,
  breathControl,
} from "./restore";
import { interpolateGap, rng, stftProcess } from "./restoreDsp";

const RATE = 48000;
const tone = (seconds: number, f: number, amp = 0.5, rate = RATE) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / rate));
/** A few partials with a slow swell: closer to music than a pure tone. */
const music = (seconds: number) => {
  const n = Math.round(seconds * RATE);
  return Float32Array.from({ length: n }, (_, i) => {
    const t = i / RATE;
    return (0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.15 * Math.sin(2 * Math.PI * 330 * t + 1) + 0.08 * Math.sin(2 * Math.PI * 1320 * t)) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.7 * t));
  });
};
const rms = (x: Float32Array, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
};
const diff = (a: Float32Array, b: Float32Array) => a.map((v, i) => v - b[i]);
const whiteNoise = (n: number, amp: number, seed = 7) => {
  const r = rng(seed);
  return Float32Array.from({ length: n }, () => (r() * 2 - 1) * amp);
};

describe("STFT", () => {
  it("rebuilds the signal exactly when nothing is changed", () => {
    const x = music(0.5);
    const y = stftProcess(x, 2048, 512, () => undefined);
    expect(rms(diff(x, y))).toBeLessThan(1e-6);
  });
});

describe("AR interpolation", () => {
  it("fills a gap in a tone with almost the original samples", () => {
    const x = tone(0.2, 440);
    const original = Float32Array.from(x);
    for (let i = 4000; i < 4060; i++) x[i] = 0.9;
    interpolateGap(x, 4000, 60);
    expect(rms(diff(x, original), 4000, 4060)).toBeLessThan(0.01);
  });
});

describe("modules", () => {
  it("de-click removes spikes and leaves the music", () => {
    const clean = music(1);
    const x = Float32Array.from(clean);
    const spots = [3000, 9000, 15000, 22000, 31000, 40000];
    for (const at of spots) for (let i = 0; i < 12; i++) x[at + i] += (i % 2 ? -1 : 1) * 0.6;
    const r = declick(x, RATE, { sensitivity: 50, widthMs: 2, protect: true });
    expect(r.count).toBeGreaterThanOrEqual(spots.length);
    expect(rms(diff(r.audio, clean))).toBeLessThan(rms(diff(x, clean)) * 0.15);
  });

  it("de-clip rebuilds clipped peaks above the clip level", () => {
    const clean = tone(0.3, 200, 0.9);
    const clipped = clean.map((v) => Math.max(-0.6, Math.min(0.6, v)));
    const { channels, count } = declip([clipped], null, false);
    expect(count).toBeGreaterThan(50);
    expect(rms(diff(channels[0], clean))).toBeLessThan(rms(diff(clipped, clean)) * 0.4);
  });

  it("finds and removes 60 Hz hum", () => {
    const n = RATE * 3;
    const noise = whiteNoise(n, 0.05);
    const hum = Float32Array.from({ length: n }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 60 * i) / RATE) + 0.08 * Math.sin((2 * Math.PI * 180 * i) / RATE));
    const x = noise.map((v, i) => v + hum[i]);
    const found = detectHum([x], RATE);
    expect(found.frequency).toBeCloseTo(60, 0);
    const y = dehum(x, RATE, found.frequency, 8, 2);
    // What is left should be close to the noise alone.
    expect(rms(diff(y, noise))).toBeLessThan(rms(hum) * 0.2);
  });

  it("noise reduction lowers noise in the gaps and keeps the signal", () => {
    const n = RATE * 2;
    const sig = tone(2, 500, 0.4);
    for (let i = 0; i < n / 2; i++) sig[i] = 0; // first second is only noise
    const noise = whiteNoise(n, 0.02);
    const x = sig.map((v, i) => v + noise[i]);
    const y = spectralDenoise(x, RATE, { reduction: 20, sensitivity: 0, smoothing: 0.5, above: 0, learn: null });
    expect(rms(y, 4800, RATE - 4800)).toBeLessThan(rms(x, 4800, RATE - 4800) * 0.25);
    expect(rms(y, RATE + 4800, n - 4800)).toBeGreaterThan(rms(sig, RATE + 4800, n - 4800) * 0.9);
  });

  it("repairs one area of the spectrogram", () => {
    const n = RATE;
    const bed = whiteNoise(n, 0.05, 3);
    const beep = Float32Array.from({ length: n }, (_, i) => (i > 20000 && i < 26000 ? 0.4 * Math.sin((2 * Math.PI * 3000 * i) / RATE) : 0));
    const x = bed.map((v, i) => v + beep[i]);
    const y = spectralEdit(x, RATE, { start: 20000 / RATE, end: 26000 / RATE, low: 2700, high: 3300 }, 1, 0);
    const residualBeep = diff(y, bed);
    expect(rms(residualBeep, 20500, 25500)).toBeLessThan(rms(beep, 20500, 25500) * 0.25);
    // Far from the region nothing changes.
    expect(rms(diff(y, x), 0, 10000)).toBeLessThan(1e-6);
  });

  it("lines up a late channel", () => {
    const l = music(1);
    const r = new Float32Array(l.length);
    for (let i = 12; i < l.length; i++) r[i] = l[i - 12];
    expect(channelOffset(l, r, RATE).lag).toBe(12);
    const out = stereoRepair([l, r], RATE, true, true, 0).channels;
    expect(rms(diff(out[0], out[1]), 100, l.length - 100)).toBeLessThan(1e-6);
  });
});

describe("chains", () => {
  it("every module and preset runs without changing the input", () => {
    const x = music(0.6);
    const copy = Float32Array.from(x);
    const steps = REPAIR_KINDS.map((k, i) =>
      defaultRepair(k, "s" + i, k === "spectral" ? { region: { start: 0.1, end: 0.2, low: 200, high: 400 } } : k === "match" ? { curve: toneCurve([tone(0.5, 3000)], RATE) } : {}),
    );
    const { channels } = runRepairs([x, Float32Array.from(x)], RATE, steps);
    expect(channels).toHaveLength(2);
    expect(channels[0].length).toBe(x.length);
    expect(channels[0].every(Number.isFinite)).toBe(true);
    expect(x).toEqual(copy);
    for (const preset of REPAIR_PRESETS) for (const s of preset.steps) expect(REPAIRS[s.kind]).toBeTruthy();
  });

  it("skips modules that are turned off", () => {
    const x = music(0.3);
    const step = { ...defaultRepair("normalize", "n"), on: false };
    expect(runRepairs([x], RATE, [step]).channels[0]).toEqual(x);
  });
});

describe("health check", () => {
  it("reports clipping, hum and clicks with fixes", () => {
    const n = RATE * 4;
    const base = Float32Array.from({ length: n }, (_, i) => 1.4 * Math.sin((2 * Math.PI * 300 * i) / RATE) * (i < n / 2 ? 1 : 0.05));
    const x = base.map((v, i) => Math.max(-1, Math.min(1, v)) + 0.03 * Math.sin((2 * Math.PI * 50 * i) / RATE));
    const report = analyzeAudio([x], RATE);
    const ids = report.findings.map((f) => f.id);
    expect(ids).toContain("clip");
    expect(ids).toContain("hum");
    expect(report.findings.find((f) => f.id === "hum")!.fix![0].params!.base).toBe(1);
  });

  it("calls clean audio clean", () => {
    const report = analyzeAudio([music(2)], RATE);
    expect(report.findings.map((f) => f.id)).toEqual(["ok"]);
  });
});

describe("spectrogram image", () => {
  it("puts a tone in the right row", () => {
    const img = spectrogramImage([tone(0.5, 1000)], RATE, 0, 0.5, 40, 64);
    const col = 20;
    let best = 0;
    for (let r = 0; r < img.rows; r++) if (img.db[col * img.rows + r] > img.db[col * img.rows + best]) best = r;
    const hz = img.low * (img.high / img.low) ** ((best + 0.5) / img.rows);
    expect(hz).toBeGreaterThan(800);
    expect(hz).toBeLessThan(1250);
  });
});

describe("health check noise", () => {
  it("hears a noisy recording", () => {
    const x = music(2).map((v, i) => v * (i < RATE ? 0 : 1));
    const hiss = whiteNoise(x.length, 0.01, 5);
    const noisy = x.map((v, i) => v + hiss[i]);
    expect(analyzeAudio([noisy], RATE).findings.map((f) => f.id)).toContain("noise");
  });
});

describe("tone match and breaths", () => {
  it("moves a dark clip towards a bright reference", () => {
    const dark = whiteNoise(RATE, 0.1, 9);
    const lp = Float32Array.from(dark);
    for (let i = 1; i < lp.length; i++) lp[i] = lp[i - 1] * 0.9 + lp[i] * 0.1;
    const bright = whiteNoise(RATE, 0.1, 11);
    const ref = toneCurve([bright], RATE);
    const before = toneCurve([lp], RATE);
    const after = toneCurve([matchTone(lp, RATE, ref, 1, 18)], RATE);
    const top = ref.length - 6;
    expect(Math.abs(after[top] - ref[top])).toBeLessThan(Math.abs(before[top] - ref[top]));
  });

  it("turns down a breath between two phrases", () => {
    const phrase = tone(0.5, 200, 0.5);
    const breath = whiteNoise(Math.round(RATE * 0.3), 0.02, 4);
    const gap = new Float32Array(Math.round(RATE * 0.1));
    const x = new Float32Array(phrase.length * 2 + breath.length + gap.length * 2);
    x.set(phrase, 0);
    x.set(gap, phrase.length);
    x.set(breath, phrase.length + gap.length);
    x.set(phrase, phrase.length + gap.length * 2 + breath.length);
    const r = breathControl([x], RATE, 12, 50);
    expect(r.count).toBe(1);
    const a = phrase.length + gap.length + 2400, b = a + breath.length - 4800;
    expect(rms(r.channels[0], a, b)).toBeLessThan(rms(x, a, b) * 0.4);
  });
});
