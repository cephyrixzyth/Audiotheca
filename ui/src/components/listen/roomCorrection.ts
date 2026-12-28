/**
 * Room and headphone correction: sweep measurement, response smoothing,
 * automatic parametric EQ, and reading or writing parametric EQ text files.
 *
 * Everything here is plain math so it can be tested without a browser. The
 * filters match the Web Audio BiquadFilterNode formulas, so the predicted
 * curve is what the player really does.
 */

import type { CorrectionFilter, CorrectionProfile } from "./player";

// --------------------------------------------------------------------------- FFT

/** In-place iterative radix-2 FFT. `re` and `im` must have a power-of-two length. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (n !== im.length || (n & (n - 1)) !== 0) throw new Error("FFT size must be a power of two");
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

// --------------------------------------------------------------------------- sweep and measurement

export interface SweepSpec {
  sampleRate: number;
  seconds: number;
  startHz: number;
  endHz: number;
  /** Peak level, linear (0.5 is -6 dBFS). */
  level: number;
}

export const DEFAULT_SWEEP: Omit<SweepSpec, "sampleRate"> = { seconds: 6, startHz: 15, endHz: 22000, level: 0.35 };

/** Exponential (log) sine sweep with short fades at both ends. */
export function logSweep(spec: SweepSpec): Float32Array<ArrayBuffer> {
  const { sampleRate, seconds, startHz, level } = spec;
  const endHz = Math.min(spec.endHz, sampleRate / 2 * 0.98);
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  const k = Math.log(endHz / startHz);
  const fadeIn = Math.round(0.05 * sampleRate);
  const fadeOut = Math.round(0.01 * sampleRate);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const phase = ((2 * Math.PI * startHz * seconds) / k) * (Math.exp((t / seconds) * k) - 1);
    let env = 1;
    if (i < fadeIn) env = 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeIn);
    else if (i > n - fadeOut) env = 0.5 - 0.5 * Math.cos((Math.PI * (n - i)) / fadeOut);
    out[i] = level * env * Math.sin(phase);
  }
  return out;
}

/**
 * The room's impulse response from a recording of the sweep, by regularised
 * spectral division (Y / X), then gated around its peak.
 */
export function impulseResponse(sweep: Float32Array, recorded: Float32Array, sampleRate: number, gateMs = 500): Float32Array {
  const n = nextPow2(sweep.length + recorded.length);
  const xr = new Float64Array(n);
  const xi = new Float64Array(n);
  const yr = new Float64Array(n);
  const yi = new Float64Array(n);
  xr.set(sweep);
  yr.set(recorded);
  fft(xr, xi);
  fft(yr, yi);
  let maxPower = 0;
  for (let i = 0; i < n; i++) maxPower = Math.max(maxPower, xr[i] * xr[i] + xi[i] * xi[i]);
  const eps = maxPower * 1e-6;
  for (let i = 0; i < n; i++) {
    const power = xr[i] * xr[i] + xi[i] * xi[i] + eps;
    // Y * conj(X) / |X|^2
    const r = (yr[i] * xr[i] + yi[i] * xi[i]) / power;
    const im = (yi[i] * xr[i] - yr[i] * xi[i]) / power;
    yr[i] = r;
    yi[i] = im;
  }
  fft(yr, yi, true);
  let peak = 0;
  for (let i = 0; i < n; i++) if (Math.abs(yr[i]) > Math.abs(yr[peak])) peak = i;
  const pre = Math.round(0.005 * sampleRate);
  const len = Math.round((gateMs / 1000) * sampleRate);
  const fade = Math.max(1, Math.round(len * 0.2));
  const out = new Float32Array(pre + len);
  for (let i = 0; i < out.length; i++) {
    const src = (peak - pre + i + n) % n;
    let w = 1;
    if (i < pre) w = 0.5 - 0.5 * Math.cos((Math.PI * i) / pre);
    else if (i > out.length - fade) w = 0.5 - 0.5 * Math.cos((Math.PI * (out.length - i)) / fade);
    out[i] = yr[src] * w;
  }
  return out;
}

/** Log-spaced frequencies, `perOctave` points per octave. */
export function logGrid(startHz = 20, endHz = 20000, perOctave = 48): number[] {
  const out: number[] = [];
  const steps = Math.round(Math.log2(endHz / startHz) * perOctave);
  for (let i = 0; i <= steps; i++) out.push(startHz * Math.pow(2, i / perOctave));
  return out;
}

/** Magnitude response in dB of an impulse response, on the given frequencies. */
export function responseDb(ir: Float32Array, sampleRate: number, freqs: number[]): number[] {
  const n = nextPow2(Math.max(ir.length, 65536));
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(ir);
  fft(re, im);
  const binHz = sampleRate / n;
  const mag = (bin: number) => {
    const b = Math.max(0, Math.min(n / 2, bin));
    return Math.hypot(re[b], im[b]);
  };
  return freqs.map((f, i) => {
    // Average the power of the bins between this point and its neighbours.
    const lo = i > 0 ? Math.sqrt(freqs[i - 1] * f) : f / Math.pow(2, 1 / 96);
    const hi = i < freqs.length - 1 ? Math.sqrt(freqs[i + 1] * f) : f * Math.pow(2, 1 / 96);
    const a = Math.max(1, Math.floor(lo / binHz));
    const b = Math.max(a, Math.ceil(hi / binHz));
    let sum = 0;
    for (let k = a; k <= b; k++) sum += mag(k) ** 2;
    return 10 * Math.log10(sum / (b - a + 1) + 1e-20);
  });
}

/** Fractional-octave smoothing (power average over 1/`fraction` octave). */
export function smooth(freqs: number[], db: number[], fraction: number): number[] {
  if (!fraction) return db.slice();
  const half = 1 / (2 * fraction);
  return freqs.map((f) => {
    const lo = f * Math.pow(2, -half);
    const hi = f * Math.pow(2, half);
    let sum = 0;
    let count = 0;
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i] >= lo && freqs[i] <= hi) {
        sum += Math.pow(10, db[i] / 10);
        count++;
      }
    }
    return count ? 10 * Math.log10(sum / count) : db[freqs.indexOf(f)];
  });
}

/** Power average of several measurements (more mic positions = a steadier picture). */
export function averageDb(curves: number[][]): number[] {
  if (!curves.length) return [];
  return curves[0].map((_, i) => 10 * Math.log10(curves.reduce((s, c) => s + Math.pow(10, c[i] / 10), 0) / curves.length));
}

/** Linear interpolation of a (freq, dB) list onto other frequencies, on a log axis. */
export function interpolateDb(points: Array<[number, number]>, freqs: number[]): number[] {
  const sorted = points.filter(([f, d]) => f > 0 && Number.isFinite(d)).sort((a, b) => a[0] - b[0]);
  if (!sorted.length) return freqs.map(() => 0);
  return freqs.map((f) => {
    if (f <= sorted[0][0]) return sorted[0][1];
    if (f >= sorted[sorted.length - 1][0]) return sorted[sorted.length - 1][1];
    let i = 1;
    while (sorted[i][0] < f) i++;
    const [f0, d0] = sorted[i - 1];
    const [f1, d1] = sorted[i];
    const t = Math.log(f / f0) / Math.log(f1 / f0);
    return d0 + t * (d1 - d0);
  });
}

// --------------------------------------------------------------------------- target curves

export interface TargetSpec {
  /** Slope in dB per octave around 1 kHz (negative tilts the top end down). */
  tiltDbPerOctave: number;
  /** Extra bass below `bassHz`, as a smooth shelf. */
  bassDb: number;
  bassHz: number;
  /** Extra treble above `trebleHz`. */
  trebleDb: number;
  trebleHz: number;
}

export const TARGET_PRESETS: Record<string, TargetSpec> = {
  Flat: { tiltDbPerOctave: 0, bassDb: 0, bassHz: 120, trebleDb: 0, trebleHz: 8000 },
  "Gentle room curve": { tiltDbPerOctave: -0.8, bassDb: 3, bassHz: 120, trebleDb: 0, trebleHz: 8000 },
  "Warm room curve": { tiltDbPerOctave: -1, bassDb: 6, bassHz: 110, trebleDb: -1, trebleHz: 10000 },
  "Near-field monitors": { tiltDbPerOctave: -0.3, bassDb: 0, bassHz: 100, trebleDb: 0, trebleHz: 8000 },
  "Headphones, neutral": { tiltDbPerOctave: 0, bassDb: 4, bassHz: 105, trebleDb: -2, trebleHz: 9000 },
};

const shelf = (f: number, corner: number, db: number) => db / (1 + Math.pow(f / corner, 2));
const shelfHigh = (f: number, corner: number, db: number) => db / (1 + Math.pow(corner / f, 2));

export function targetDb(spec: TargetSpec, freqs: number[]): number[] {
  return freqs.map((f) => spec.tiltDbPerOctave * Math.log2(f / 1000) + shelf(f, spec.bassHz, spec.bassDb) + shelfHigh(f, spec.trebleHz, spec.trebleDb));
}

// --------------------------------------------------------------------------- biquads

/** Magnitude in dB of one filter at `f`, using the Web Audio BiquadFilterNode formulas. */
export function biquadDb(filter: CorrectionFilter, f: number, sampleRate = 48000): number {
  const f0 = Math.max(1, Math.min(sampleRate / 2 - 1, filter.frequency));
  const w0 = (2 * Math.PI * f0) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const A = Math.pow(10, filter.gain / 40);
  const q = Math.max(0.05, filter.q);
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  switch (filter.type) {
    case "peaking": {
      const alpha = sin / (2 * q);
      b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
      break;
    }
    case "lowshelf": {
      const alpha = (sin / 2) * Math.SQRT2; // Web Audio fixes the shelf slope at 1
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cos + s); b1 = 2 * A * (A - 1 - (A + 1) * cos); b2 = A * (A + 1 - (A - 1) * cos - s);
      a0 = A + 1 + (A - 1) * cos + s; a1 = -2 * (A - 1 + (A + 1) * cos); a2 = A + 1 + (A - 1) * cos - s;
      break;
    }
    case "highshelf": {
      const alpha = (sin / 2) * Math.SQRT2;
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cos + s); b1 = -2 * A * (A - 1 + (A + 1) * cos); b2 = A * (A + 1 + (A - 1) * cos - s);
      a0 = A + 1 - (A - 1) * cos + s; a1 = 2 * (A - 1 - (A + 1) * cos); a2 = A + 1 - (A - 1) * cos - s;
      break;
    }
    case "lowpass":
    case "highpass": {
      const alpha = sin / (2 * q);
      const lp = filter.type === "lowpass";
      b0 = lp ? (1 - cos) / 2 : (1 + cos) / 2; b1 = lp ? 1 - cos : -(1 + cos); b2 = b0;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    }
    case "notch": {
      const alpha = sin / (2 * q);
      b0 = 1; b1 = -2 * cos; b2 = 1; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    }
    case "bandpass": {
      const alpha = sin / (2 * q);
      b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    }
    default:
      return 0;
  }
  const w = (2 * Math.PI * f) / sampleRate;
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2);
  const dr = a0 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
}

export function filtersDb(filters: CorrectionFilter[], freqs: number[], sampleRate = 48000, channel: "left" | "right" | "both" = "both"): number[] {
  const used = filters.filter((f) => channel === "both" || !f.channel || f.channel === "both" || f.channel === channel);
  return freqs.map((f) => used.reduce((sum, filter) => sum + biquadDb(filter, f, sampleRate), 0));
}

/** The preamp (negative dB) that keeps the boosted parts of the filters from clipping. */
export function safePreamp(filters: CorrectionFilter[], sampleRate = 48000): number {
  const grid = logGrid(20, 20000, 24);
  const peak = Math.max(0, ...filtersDb(filters, grid, sampleRate, "left"), ...filtersDb(filters, grid, sampleRate, "right"));
  return -Math.round(peak * 10) / 10;
}

// --------------------------------------------------------------------------- automatic EQ

export interface FitOptions {
  maxFilters: number;
  minHz: number;
  maxHz: number;
  /** Largest boost allowed (dips are often room nulls that boosting can't fill). */
  maxBoostDb: number;
  maxCutDb: number;
  minQ: number;
  maxQ: number;
  sampleRate: number;
  /** Line the measurement up with the target over 300 Hz to 3 kHz first. */
  normalize: boolean;
  /** Stop once the remaining error is below this (dB). */
  toleranceDb: number;
}

export const DEFAULT_FIT: FitOptions = {
  maxFilters: 10, minHz: 20, maxHz: 500, maxBoostDb: 3, maxCutDb: 15, minQ: 0.5, maxQ: 10,
  sampleRate: 48000, normalize: true, toleranceDb: 1,
};

function rms(values: number[]): number {
  return Math.sqrt(values.reduce((s, v) => s + v * v, 0) / Math.max(1, values.length));
}

/** Measured minus target, lined up so the midrange sits on 0 dB. */
export function deviation(freqs: number[], measured: number[], target: number[], normalize = true): number[] {
  let offset = 0;
  if (normalize) {
    const mid = freqs.map((f, i) => (f >= 300 && f <= 3000 ? measured[i] - target[i] : NaN)).filter(Number.isFinite);
    offset = mid.length ? mid.reduce((a, b) => a + b, 0) / mid.length : 0;
  }
  return measured.map((m, i) => m - offset - target[i]);
}

/**
 * Greedy parametric EQ fit: put a filter on the biggest remaining bump, tune it,
 * repeat; then tune all filters together. Returns peaking filters only.
 */
export function fitFilters(freqs: number[], measured: number[], target: number[], options: Partial<FitOptions> = {}): CorrectionFilter[] {
  const o = { ...DEFAULT_FIT, ...options };
  const error = deviation(freqs, measured, target, o.normalize);
  const idx = freqs.map((f, i) => (f >= o.minHz && f <= o.maxHz ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return [];
  const filters: CorrectionFilter[] = [];
  const residual = () => {
    const applied = filtersDb(filters, idx.map((i) => freqs[i]), o.sampleRate);
    return idx.map((i, k) => error[i] + applied[k]);
  };
  const clampFilter = (f: CorrectionFilter): CorrectionFilter => ({
    ...f,
    frequency: Math.max(o.minHz, Math.min(o.maxHz, f.frequency)),
    gain: Math.max(-o.maxCutDb, Math.min(o.maxBoostDb, f.gain)),
    q: Math.max(o.minQ, Math.min(o.maxQ, f.q)),
  });
  const tune = (k: number, rounds: number) => {
    let steps = { frequency: 1.06, gain: 0.5, q: 1.15 };
    let best = rms(residual());
    for (let round = 0; round < rounds; round++) {
      let improved = false;
      for (const key of ["frequency", "gain", "q"] as const) {
        for (const dir of [1, -1]) {
          const old = filters[k];
          const value = key === "gain" ? old.gain + dir * steps.gain : old[key] * Math.pow(steps[key], dir);
          filters[k] = clampFilter({ ...old, [key]: value });
          const score = rms(residual());
          if (score + 1e-6 < best) {
            best = score;
            improved = true;
          } else {
            filters[k] = old;
          }
        }
      }
      if (!improved) {
        steps = { frequency: 1 + (steps.frequency - 1) / 2, gain: steps.gain / 2, q: 1 + (steps.q - 1) / 2 };
        if (steps.gain < 0.02) break;
      }
    }
  };
  for (let n = 0; n < o.maxFilters; n++) {
    const res = residual();
    // Weigh cuts fully, boosts by how much we are allowed to boost.
    let at = -1;
    let worst = o.toleranceDb;
    res.forEach((v, k) => {
      const weight = v > 0 ? v : Math.min(-v, o.maxBoostDb);
      if (weight > worst) {
        worst = weight;
        at = k;
      }
    });
    if (at < 0) break;
    const peak = res[at];
    const sign = Math.sign(peak);
    let lo = at;
    let hi = at;
    while (lo > 0 && sign * res[lo - 1] > Math.abs(peak) / 2) lo--;
    while (hi < res.length - 1 && sign * res[hi + 1] > Math.abs(peak) / 2) hi++;
    const fLo = freqs[idx[lo]];
    const fHi = freqs[idx[hi]];
    const bw = Math.max(1 / 12, Math.log2(fHi / fLo));
    const q = Math.sqrt(Math.pow(2, bw)) / (Math.pow(2, bw) - 1);
    const center = Math.sqrt(fLo * fHi);
    const gain = peak > 0 ? -peak : Math.min(o.maxBoostDb, -peak / 2);
    filters.push(clampFilter({ type: "peaking", frequency: center, gain, q }));
    tune(filters.length - 1, 40);
    if (Math.abs(filters[filters.length - 1].gain) < 0.3) filters.pop();
  }
  for (let pass = 0; pass < 2; pass++) for (let k = 0; k < filters.length; k++) tune(k, 20);
  return filters
    .filter((f) => Math.abs(f.gain) >= 0.3)
    .map((f) => ({ ...f, frequency: Math.round(f.frequency * 10) / 10, gain: Math.round(f.gain * 10) / 10, q: Math.round(f.q * 100) / 100 }))
    .sort((a, b) => a.frequency - b.frequency);
}

// --------------------------------------------------------------------------- text formats

const TYPE_CODES: Record<string, BiquadFilterType> = {
  PK: "peaking", PEQ: "peaking", MODAL: "peaking",
  LS: "lowshelf", LSC: "lowshelf", LSQ: "lowshelf", LS6: "lowshelf", LS12: "lowshelf",
  HS: "highshelf", HSC: "highshelf", HSQ: "highshelf", HS6: "highshelf", HS12: "highshelf",
  LP: "lowpass", LPQ: "lowpass", HP: "highpass", HPQ: "highpass",
  NO: "notch", BP: "bandpass",
};

export interface ParsedProfile {
  filters: CorrectionFilter[];
  preampDb: number;
  /** Lines that were not understood. */
  skipped: string[];
  /** A GraphicEQ curve (frequency, dB) that was turned into filters. */
  graphic?: Array<[number, number]>;
}

function bandwidthToQ(octaves: number): number {
  const p = Math.pow(2, octaves);
  return Math.sqrt(p) / (p - 1);
}

/**
 * Reads parametric EQ text: Equalizer APO configs, AutoEq ParametricEQ.txt and
 * GraphicEQ.txt, and REW filter exports. "Channel: L" lines assign the filters
 * that follow to one speaker.
 */
export function parseEqText(text: string, sampleRate = 48000): ParsedProfile {
  const filters: CorrectionFilter[] = [];
  const skipped: string[] = [];
  let preampDb = 0;
  let channel: CorrectionFilter["channel"] = "both";
  let graphic: Array<[number, number]> | undefined;
  let sawPreamp = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const pre = /^preamp\s*:\s*(-?[\d.]+)\s*db/i.exec(line);
    if (pre) {
      preampDb += Number(pre[1]);
      sawPreamp = true;
      continue;
    }
    const ch = /^channel\s*:\s*(.+)$/i.exec(line);
    if (ch) {
      const value = ch[1].trim().toUpperCase();
      channel = value === "L" || value === "1" ? "left" : value === "R" || value === "2" ? "right" : "both";
      continue;
    }
    const geq = /^graphiceq\s*:\s*(.+)$/i.exec(line);
    if (geq) {
      graphic = geq[1].split(";").map((pair) => pair.trim().split(/\s+/).map(Number) as [number, number]).filter((p) => p.length === 2 && p.every(Number.isFinite));
      continue;
    }
    const m = /^(?:filter\s*\d*\s*:\s*)?(on|off)?\s*([A-Z]{2,5}\d{0,2})\b(.*)$/i.exec(line);
    if (!m) {
      skipped.push(raw.trim());
      continue;
    }
    if ((m[1] || "").toUpperCase() === "OFF" || m[2].toUpperCase() === "NONE") continue;
    const type = TYPE_CODES[m[2].toUpperCase()];
    const rest = m[3];
    const fc = /fc\s*(-?[\d.]+)\s*(k?)hz/i.exec(rest);
    if (!type || !fc) {
      skipped.push(raw.trim());
      continue;
    }
    const gain = /gain\s*(-?[\d.]+)\s*db/i.exec(rest);
    const q = /\bq\s*(-?[\d.]+)/i.exec(rest);
    const bw = /bw\s*oct\s*(-?[\d.]+)/i.exec(rest);
    const frequency = Number(fc[1]) * (fc[2] ? 1000 : 1);
    const defaultQ = type === "lowpass" || type === "highpass" ? Math.SQRT1_2 : type === "peaking" ? 1 : 0.71;
    filters.push({
      type,
      frequency,
      gain: gain ? Number(gain[1]) : 0,
      q: q ? Number(q[1]) : bw ? bandwidthToQ(Number(bw[1])) : defaultQ,
      channel,
    });
  }
  if (graphic && graphic.length && !filters.length) {
    const grid = logGrid(20, 20000, 24);
    const curve = interpolateDb(graphic, grid);
    // Filters should add up to the curve: fit "measured = -curve" to a flat target.
    const fitted = fitFilters(grid, curve.map((v) => -v), grid.map(() => 0), {
      maxFilters: 12, minHz: 20, maxHz: 16000, maxBoostDb: 12, maxCutDb: 18, normalize: false, toleranceDb: 0.4, sampleRate, maxQ: 6,
    });
    filters.push(...fitted);
    if (!sawPreamp) preampDb = safePreamp(fitted, sampleRate);
  }
  return { filters, preampDb, skipped, graphic };
}

const CODE_FOR: Record<string, string> = { peaking: "PK", lowshelf: "LSC", highshelf: "HSC", lowpass: "LP", highpass: "HP", notch: "NO", bandpass: "BP" };

/** Writes a profile in Equalizer APO format (also read by many other EQ apps). */
export function formatEqText(profile: CorrectionProfile, title = "Audiotheca correction"): string {
  const lines = [`# ${title}`, `Preamp: ${profile.preampDb.toFixed(1)} dB`];
  const groups: Array<["both" | "left" | "right", CorrectionFilter[]]> = [
    ["both", profile.filters.filter((f) => !f.channel || f.channel === "both")],
    ["left", profile.filters.filter((f) => f.channel === "left")],
    ["right", profile.filters.filter((f) => f.channel === "right")],
  ];
  let n = 1;
  for (const [channel, list] of groups) {
    if (!list.length) continue;
    if (channel !== "both" || groups.some(([c, l]) => c !== "both" && l.length)) lines.push(`Channel: ${channel === "left" ? "L" : channel === "right" ? "R" : "ALL"}`);
    for (const f of list) {
      const code = CODE_FOR[f.type] ?? "PK";
      const gain = f.type === "lowpass" || f.type === "highpass" || f.type === "notch" || f.type === "bandpass" ? "" : ` Gain ${f.gain.toFixed(1)} dB`;
      lines.push(`Filter ${n++}: ON ${code} Fc ${Math.round(f.frequency)} Hz${gain} Q ${f.q.toFixed(2)}`);
    }
  }
  return lines.join("\n") + "\n";
}

/**
 * Reads a measurement or a microphone calibration file: lines of
 * "frequency dB [phase]", separated by spaces, tabs, commas or semicolons.
 * Header lines (text, or REW's "*" comments) are skipped. A UMIK-style
 * "Sens Factor" line is ignored.
 */
export function parseMeasurementText(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^[*#"]/.test(line) || /sens\s*factor/i.test(line)) continue;
    const parts = line.split(/[\s,;]+/).map(Number);
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0] > 0) out.push([parts[0], parts[1]]);
  }
  return out;
}

// --------------------------------------------------------------------------- saved profiles

const STORE = "audiotheca.listen.correction";

export interface SavedCorrections {
  active: string;
  profiles: Record<string, CorrectionProfile>;
}

export function loadCorrections(): SavedCorrections {
  try {
    const data = JSON.parse(localStorage.getItem(STORE) || "{}");
    if (data && typeof data === "object" && data.profiles && typeof data.profiles === "object") {
      return { active: typeof data.active === "string" ? data.active : "", profiles: data.profiles };
    }
  } catch {
    // fall through
  }
  return { active: "", profiles: {} };
}

export function saveCorrections(value: SavedCorrections): void {
  localStorage.setItem(STORE, JSON.stringify(value));
}

export function activeCorrection(): CorrectionProfile | null {
  const saved = loadCorrections();
  return (saved.active && saved.profiles[saved.active]) || null;
}
