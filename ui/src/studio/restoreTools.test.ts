import { describe, expect, it } from "vitest";
import { analyzeAudio, defaultRepair, noiseCurve, REPAIR_KINDS, REPAIR_PRESETS, REPAIRS, runRepairs, spectralDenoise, spectralEdit, type RepairKind } from "./restore";
import { biquad, powerFrames, rng, runBiquad } from "./restoreDsp";
import {
  bandwidthExtend,
  dehumTracking,
  deplosive,
  detectCutoff,
  detectTuning,
  dewind,
  estimateDecay,
  fillAmbience,
  measureOffset,
  resample,
  steadiestTone,
  timeShift,
  toneSpeedCurve,
  widenMono,
  wowFlutter,
  addRoom,
} from "./restoreTools";

const RATE = 48000;
const rms = (x: Float32Array, a = 0, b = x.length) => {
  a = Math.round(a);
  b = Math.round(b);
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
};
const noise = (n: number, amp: number, seed = 3) => {
  const r = rng(seed);
  return Float32Array.from({ length: n }, () => (r() * 2 - 1) * amp);
};
const tone = (seconds: number, f: number, amp = 0.4) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / RATE));
/** Power in a band, from the mean spectrum. */
function bandPower(x: Float32Array, low: number, high: number) {
  const size = 4096;
  const { power, frames, bins } = powerFrames(x, size, size / 2);
  let s = 0;
  for (let f = 0; f < frames; f++) for (let k = Math.floor((low * size) / RATE); k <= Math.min(bins - 1, Math.ceil((high * size) / RATE)); k++) s += power[f * bins + k];
  return s / frames;
}
/** Peak frequency of the mean spectrum, with parabolic refinement. */
function peakHz(x: Float32Array) {
  const size = 16384;
  const { power, frames, bins } = powerFrames(x, size, size / 2);
  const avg = new Float64Array(bins);
  for (let f = 0; f < frames; f++) for (let k = 0; k < bins; k++) avg[k] += power[f * bins + k];
  let best = 1;
  for (let k = 1; k < bins - 1; k++) if (avg[k] > avg[best]) best = k;
  const [a, b, c] = [Math.log(avg[best - 1]), Math.log(avg[best]), Math.log(avg[best + 1])];
  return ((best + (0.5 * (a - c)) / (a - 2 * b + c)) * RATE) / size;
}

describe("speed and tuning", () => {
  it("resamples to the right pitch and length", () => {
    const x = tone(2, 440);
    const y = resample(x, 1.5);
    expect(y.length).toBe(Math.floor(x.length / 1.5));
    expect(peakHz(y)).toBeCloseTo(660, 0);
  });

  it("hears music that is 30 cents sharp and tunes it back", () => {
    const f = 440 * 2 ** (30 / 1200);
    const n = RATE * 12;
    const x = Float32Array.from({ length: n }, (_, i) => {
      const t = i / RATE;
      return 0.2 * Math.sin(2 * Math.PI * f * t) + 0.15 * Math.sin(2 * Math.PI * f * 1.5 * 2 ** (2 / 1200) * t) + 0.1 * Math.sin(2 * Math.PI * f * 2 * t);
    });
    const t = detectTuning([x], RATE);
    expect(t.cents).toBeGreaterThan(22);
    expect(t.cents).toBeLessThan(38);
    const step = defaultRepair("speed", "s", { params: { tune: 1 } });
    const r = runRepairs([x], RATE, [step]);
    expect(peakHz(r.channels[0])).toBeGreaterThan(436);
    expect(peakHz(r.channels[0])).toBeLessThan(444);
  });

  it("undoes a 33 played at 45", () => {
    const x = tone(1, 594);
    const r = runRepairs([x], RATE, [defaultRepair("speed", "s", { params: { fix: 2 } })]);
    expect(peakHz(r.channels[0])).toBeCloseTo(594 * (100 / 3 / 45), -1);
    expect(r.channels[0].length).toBeGreaterThan(x.length);
  });
});

describe("wow and flutter", () => {
  // A 1 kHz tone wobbling 0.6% at 1.5 Hz (wow) and 0.15% at 9 Hz (flutter).
  const n = RATE * 8;
  let ph = 0;
  const wobbly = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const f = 1000 * (1 + 0.006 * Math.sin(2 * Math.PI * 1.5 * t) + 0.0015 * Math.sin(2 * Math.PI * 9 * t));
    ph += (2 * Math.PI * f) / RATE;
    wobbly[i] = 0.4 * Math.sin(ph);
  }
  const wobble = (x: Float32Array) => {
    const { speed } = toneSpeedCurve(x, RATE, 1000);
    const s = Array.from(speed.slice(500, speed.length - 500));
    const mean = s.reduce((a, b) => a + b, 0) / s.length;
    return Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length);
  };

  it("finds the steady tone", () => {
    expect(Math.abs(steadiestTone([wobbly], RATE) - 1000)).toBeLessThan(15);
  });

  it("follows a steady tone and flattens the wobble", () => {
    const before = wobble(wobbly);
    const r = wowFlutter([wobbly], RATE, { method: 0, tone: 0, amount: 1, drift: false });
    expect(wobble(r.channels[0])).toBeLessThan(before * 0.25);
    expect(r.text).toMatch(/wobbled/);
  });

  it("follows the music when there is no tone to use", () => {
    // A chord with the same wobble.
    const chord = new Float32Array(n);
    let a = 0, b = 0, c = 0;
    for (let i = 0; i < n; i++) {
      const t = i / RATE;
      const w = 1 + 0.006 * Math.sin(2 * Math.PI * 1.5 * t);
      a += (2 * Math.PI * 330 * w) / RATE;
      b += (2 * Math.PI * 440 * w) / RATE;
      c += (2 * Math.PI * 990 * w) / RATE;
      chord[i] = 0.2 * Math.sin(a) + 0.2 * Math.sin(b) + 0.15 * Math.sin(c);
    }
    const before = (() => {
      const { speed } = toneSpeedCurve(chord, RATE, 990);
      return Math.max(...Array.from(speed.slice(500, -500), (s) => Math.abs(s - 1)));
    })();
    const r = wowFlutter([chord], RATE, { method: 1, tone: 0, amount: 1, drift: false });
    const { speed } = toneSpeedCurve(r.channels[0], RATE, 990);
    const after = Math.max(...Array.from(speed.slice(1500, -1500), (s) => Math.abs(s - 1)));
    expect(after).toBeLessThan(before * 0.5);
  });
});

describe("hum, wind and plosives", () => {
  it("follows a hum that drifts from 49.6 to 50.4 Hz", () => {
    const n = RATE * 6;
    const music = tone(6, 700, 0.2);
    let ph = 0;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const f = 49.6 + (0.8 * i) / n;
      ph += (2 * Math.PI * f) / RATE;
      x[i] = music[i] + 0.1 * Math.sin(ph) + 0.05 * Math.sin(2 * ph) + 0.03 * Math.sin(3 * ph);
    }
    const r = dehumTracking(x, RATE, 50, 8);
    const hum = (y: Float32Array) => bandPower(y, 40, 160);
    expect(hum(r.audio) / hum(x)).toBeLessThan(0.02);
    // The music is untouched.
    expect(bandPower(r.audio, 650, 750) / bandPower(x, 650, 750)).toBeGreaterThan(0.95);
    expect(r.low).toBeLessThan(49.9);
    expect(r.high).toBeGreaterThan(50.1);
  });

  it("turns down wind bursts but leaves the voice band", () => {
    const n = RATE * 4;
    const voice = tone(4, 1200, 0.1);
    const lowNoise = runBiquad(runBiquad(noise(n, 0.8), biquad("lowpass", 120, RATE)), biquad("lowpass", 120, RATE)) as Float32Array;
    const gust = Float32Array.from(lowNoise, (s, i) => s * (i > RATE && i < RATE * 3 ? 1 : 0.02));
    const x = voice.map((s, i) => s + gust[i]);
    const r = dewind([x], RATE, 1, 400, 50);
    expect(bandPower(r.channels[0], 20, 150) / bandPower(x, 20, 150)).toBeLessThan(0.2);
    expect(bandPower(r.channels[0], 1100, 1300) / bandPower(x, 1100, 1300)).toBeGreaterThan(0.8);
  });

  it("softens a plosive pop", () => {
    const n = RATE * 2;
    const x = tone(2, 1500, 0.1);
    for (let i = 0; i < RATE * 0.05; i++) x[RATE + i] += 0.6 * Math.sin((2 * Math.PI * 50 * i) / RATE) * Math.exp(-i / (RATE * 0.015));
    const r = deplosive([x], RATE, 50, 150, 1);
    expect(r.count).toBeGreaterThanOrEqual(1);
    const pop = (y: Float32Array) => rms(y, RATE, RATE + RATE * 0.05);
    expect(pop(r.channels[0])).toBeLessThan(pop(x) * 0.6);
    expect(rms(r.channels[0], 0, n / 4)).toBeCloseTo(rms(x, 0, n / 4), 2);
  });
});

describe("lost highs, room tone and channels", () => {
  it("finds an MP3-style cut-off and rebuilds the highs above it", () => {
    const n = RATE * 4;
    let x = noise(n, 0.3);
    for (let i = 0; i < 4; i++) x = runBiquad(x, biquad("lowpass", 7000, RATE, Math.SQRT1_2)) as Float32Array;
    const cutoff = detectCutoff([x], RATE);
    expect(cutoff).toBeGreaterThan(5000);
    expect(cutoff).toBeLessThan(9000);
    const y = bandwidthExtend(x, RATE, cutoff, 1, 6, false);
    expect(bandPower(y, 9000, 13000) / bandPower(x, 9000, 13000)).toBeGreaterThan(10);
    // Below the cut-off nothing changes.
    expect(bandPower(y, 1000, 3000) / bandPower(x, 1000, 3000)).toBeCloseTo(1, 1);
  });

  it("fills digital silence with room tone at the noise floor", () => {
    const n = RATE * 4;
    const floor = noise(n, 0.01);
    const x = floor.map((s, i) => (i > RATE * 2 && i < RATE * 3 ? 0 : s + (i < RATE ? 0 : 0.2 * Math.sin((2 * Math.PI * 300 * i) / RATE))));
    const r = runRepairs([x], RATE, [defaultRepair("ambience", "a")]);
    const gap = rms(r.channels[0], RATE * 2.2, RATE * 2.8);
    expect(gap).toBeGreaterThan(rms(floor) * 0.5);
    expect(gap).toBeLessThan(rms(floor) * 1.6);
    expect(r.report[0].text).toMatch(/Filled/);
  });

  it("lays another clip's room tone under everything", () => {
    const other = noise(RATE * 3, 0.02, 9);
    const curve = noiseCurve([other], RATE);
    const x = tone(3, 500, 0.2);
    const r = runRepairs([x], RATE, [defaultRepair("ambience", "a", { params: { mode: 1, from: 2 }, noise: curve, reference: "Room" })]);
    const added = r.channels[0].map((s, i) => s - x[i]);
    expect(rms(added)).toBeGreaterThan(rms(other) * 0.4);
    expect(rms(added)).toBeLessThan(rms(other) * 2);
    expect(fillAmbience([x], RATE, [added], true)).toHaveLength(1);
  });

  it("widens mono so that left plus right is still the mono", () => {
    const x = tone(1, 800);
    const [l, r] = widenMono([x], RATE, 0.7);
    let side = 0, err = 0;
    for (let i = 0; i < x.length; i++) {
      side += (l[i] - r[i]) ** 2;
      err += ((l[i] + r[i]) / 2 - x[i]) ** 2;
    }
    expect(side).toBeGreaterThan(1);
    expect(err).toBeLessThan(1e-6);
  });

  it("measures and undoes the delay and polarity between two mics", () => {
    const ref = noise(RATE * 2, 0.3);
    const late = timeShift([ref], RATE, 3.25, true)[0];
    const m = measureOffset(late, ref, RATE);
    expect(m.ms).toBeCloseTo(3.25, 1);
    expect(m.inverted).toBe(true);
    const fixed = runRepairs([late], RATE, [defaultRepair("align", "a", { params: { shift: -m.ms, invert: 1 } })]).channels[0];
    let e = 0;
    for (let i = RATE * 0.1; i < RATE * 1.9; i++) e += (fixed[i] - ref[i]) ** 2;
    expect(e / (RATE * 1.8) / 0.03).toBeLessThan(0.01);
  });

  it("estimates the room's decay and can add a matching room", () => {
    const dry = new Float32Array(RATE * 6);
    const burst = noise(RATE * 0.05, 0.5, 4);
    for (let b = 0; b < 10; b++) dry.set(burst, Math.round(b * RATE * 0.55));
    const wet = addRoom([dry], RATE, 0.9, 0.6)[0];
    const t60 = estimateDecay([wet], RATE);
    expect(t60).toBeGreaterThan(0.5);
    expect(t60).toBeLessThan(1.6);
  });
});

describe("noise and spectral variations", () => {
  it("adaptive noise reduction follows a noise floor that gets louder", () => {
    const n = RATE * 6;
    const swell = noise(n, 1).map((s, i) => s * (0.005 + (0.05 * i) / n));
    const x = swell.map((s, i) => s + 0.2 * Math.sin((2 * Math.PI * 440 * i) / RATE) * (i % RATE < RATE / 2 ? 1 : 0));
    const fixed = spectralDenoise(x, RATE, { reduction: 20, sensitivity: 0, smoothing: 0.5, above: 0, learn: null });
    const adaptive = spectralDenoise(x, RATE, { reduction: 20, sensitivity: 0, smoothing: 0.5, above: 0, learn: null, adaptive: true });
    const tail = (y: Float32Array) => rms(y, Math.round(RATE * 5.55), Math.round(RATE * 5.95));
    expect(tail(adaptive)).toBeLessThan(tail(fixed) * 0.7);
  });

  it("edits a whistle and its harmonics in one go", () => {
    const x = tone(2, 2000, 0.2).map((s, i) => s + 0.1 * Math.sin((2 * Math.PI * 4000 * i) / RATE) + 0.1 * Math.sin((2 * Math.PI * 500 * i) / RATE));
    const y = spectralEdit(x, RATE, { start: 0.5, end: 1.5, low: 1900, high: 2100 }, 2, 60, 2);
    const mid = (z: Float32Array, lo: number, hi: number) => bandPower(z.subarray(RATE * 0.7, RATE * 1.3), lo, hi);
    expect(mid(y, 1900, 2100) / mid(x, 1900, 2100)).toBeLessThan(0.05);
    expect(mid(y, 3800, 4200) / mid(x, 3800, 4200)).toBeLessThan(0.05);
    expect(mid(y, 450, 550) / mid(x, 450, 550)).toBeGreaterThan(0.9);
  });

  it("patches a drop-out from just before it", () => {
    const x = noise(RATE * 2, 0.2);
    x.fill(0, RATE, RATE + RATE / 10);
    const y = spectralEdit(x, RATE, { start: 1, end: 1.1, low: 0, high: 24000 }, 4, 0);
    expect(rms(y, RATE + 800, RATE + RATE / 10 - 800)).toBeGreaterThan(0.06);
  });
});

describe("the whole chain", () => {
  it("every module runs, keeps the audio finite and has a label", () => {
    const x = tone(3, 330, 0.3).map((s, i) => s + 0.01 * Math.sin((2 * Math.PI * 60 * i) / RATE));
    const n = noise(x.length, 0.01);
    const ch = [x.map((s, i) => s + n[i]), x.map((s, i) => s - n[i])];
    for (const kind of REPAIR_KINDS as RepairKind[]) {
      const extra =
        kind === "spectral"
          ? { region: { start: 1, end: 1.2, low: 200, high: 400 } }
          : kind === "redraw"
            ? { region: { start: 1, end: 1.001, low: 0, high: 0 }, points: [0, 0.1, 0.2, 0.1, 0] }
            : kind === "match"
              ? { curve: new Array(48).fill(0) }
              : {};
      const r = runRepairs(ch, RATE, [defaultRepair(kind, "x", extra)]);
      expect(REPAIRS[kind].label.length, kind).toBeGreaterThan(2);
      for (const c of r.channels) {
        expect(c.length, kind).toBeGreaterThan(0);
        expect(c.every(Number.isFinite), kind).toBe(true);
      }
    }
  });

  it("every preset only uses known modules", () => {
    for (const preset of REPAIR_PRESETS) for (const s of preset.steps) expect(REPAIR_KINDS).toContain(s.kind);
  });

  it("dialogue isolate splits voice from steady background, and falls back without a model", () => {
    const n = RATE * 4;
    const bg = noise(n, 0.03, 21);
    const voice = Float32Array.from({ length: n }, (_, i) => {
      const t = i / RATE;
      const on = Math.floor(t * 2) % 2 === 0 ? 1 : 0;
      let v = 0;
      for (let h = 1; h < 12; h++) v += Math.sin(2 * Math.PI * 140 * h * t) / h;
      return 0.15 * v * on;
    });
    const x = voice.map((s, i) => s + bg[i]);
    const only = runRepairs([x], RATE, [defaultRepair("dialogue", "d", { params: { background: -60 } })]);
    expect(only.report[0].text).toMatch(/spectral/);
    // In the pauses the background is gone.
    expect(rms(only.channels[0], RATE * 0.6, RATE * 0.9)).toBeLessThan(rms(x, RATE * 0.6, RATE * 0.9) * 0.4);
    const bgOnly = runRepairs([x], RATE, [defaultRepair("dialogue", "d", { params: { voice: -60, reverb: -60, background: 0 } })]);
    expect(rms(bgOnly.channels[0], RATE * 0.1, RATE * 0.4)).toBeLessThan(rms(x, RATE * 0.1, RATE * 0.4) * 0.7);
    // A model is used when given.
    const model = (x48: Float32Array) => x48.map((s) => s * 0.5);
    const withModel = runRepairs([x], RATE, [defaultRepair("dialogue", "d")], undefined, { voice: model });
    expect(withModel.report[0].text).toMatch(/voice model/);
  });

  it("voice enhance lands on its loudness target", () => {
    const x = tone(6, 180, 0.05).map((s, i) => s * (Math.floor(i / (RATE / 3)) % 3 === 2 ? 0.1 : 1));
    const r = runRepairs([x, x], RATE, [defaultRepair("enhance", "e", { params: { target: 0 } })]);
    expect(r.report[0].text).toMatch(/-16 LUFS/);
    expect(r.channels[0].reduce((m, s) => Math.max(m, Math.abs(s)), 0)).toBeLessThanOrEqual(0.9);
  });

  it("the health check spots lost highs", () => {
    let x = noise(RATE * 6, 0.3);
    for (let i = 0; i < 4; i++) x = runBiquad(x, biquad("lowpass", 4000, RATE, Math.SQRT1_2)) as Float32Array;
    const h = analyzeAudio([x], RATE);
    expect(h.findings.map((f) => f.id)).toContain("bandwidth");
  });
});
