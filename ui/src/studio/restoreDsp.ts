/**
 * Signal-processing building blocks for audio restoration: a fast real STFT
 * with overlap-add resynthesis, autoregressive (AR) modelling and
 * least-squares AR interpolation of damaged samples, and zero-phase biquads.
 * Everything here works on plain Float32Arrays so it runs in a worker.
 */

/* ---------------- FFT ---------------- */

type FftPlan = { n: number; rev: Uint32Array; cos: Float64Array; sin: Float64Array };
const plans = new Map<number, FftPlan>();

function plan(n: number): FftPlan {
  let p = plans.get(n);
  if (p) return p;
  const bits = Math.log2(n);
  if (!Number.isInteger(bits)) throw new Error("FFT size must be a power of two.");
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((-2 * Math.PI * i) / n);
    sin[i] = Math.sin((-2 * Math.PI * i) / n);
  }
  p = { n, rev, cos, sin };
  plans.set(n, p);
  return p;
}

/** In-place complex FFT (inverse when `inverse`, unscaled). */
export function fftInPlace(re: Float64Array, im: Float64Array, inverse = false) {
  const { n, rev, cos, sin } = plan(re.length);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const wr = cos[t], wi = sign * sin[t];
        const a = start + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

/* ---------------- STFT ---------------- */

export type Stft = { size: number; hop: number; bins: number; frames: number };

const windows = new Map<number, Float64Array>();
/** Square root of a periodic Hann window: used for both analysis and synthesis. */
export function sqrtHann(n: number) {
  let w = windows.get(n);
  if (!w) {
    w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
    windows.set(n, w);
  }
  return w;
}

/**
 * Frame layout: frame f covers samples [f*hop - (size - hop), f*hop + hop), so
 * every sample sits under the same number of frames and resynthesis is exact.
 */
export function frameCount(length: number, size: number, hop: number) {
  return Math.max(1, Math.ceil((length + size - hop) / hop));
}
export const frameStart = (f: number, size: number, hop: number) => f * hop - (size - hop);
/** The frame whose centre is nearest to sample `i`. */
export const frameAt = (i: number, size: number, hop: number) => Math.round((i + size - hop - size / 2) / hop);

/**
 * Runs `each(frame, re, im)` over every STFT frame of `x` (bins 0..size/2 are
 * meaningful; the callback edits them in place and the mirror half is rebuilt),
 * then overlap-adds the result. Returns a new signal the same length as `x`.
 */
export function stftProcess(
  x: Float32Array,
  size: number,
  hop: number,
  each: (frame: number, re: Float64Array, im: Float64Array) => void,
): Float32Array {
  const w = sqrtHann(size);
  const n = x.length;
  const frames = frameCount(n, size, hop);
  const out = new Float64Array(n + size * 2);
  const re = new Float64Array(size), im = new Float64Array(size);
  const half = size / 2;
  // Sum of w^2 over overlapping frames, for exact reconstruction.
  let norm = 0;
  for (let k = 0; k < size / hop; k++) norm += w[(k * hop) % size] ** 2;
  for (let f = 0; f < frames; f++) {
    const start = frameStart(f, size, hop);
    for (let i = 0; i < size; i++) {
      const j = start + i;
      re[i] = j >= 0 && j < n ? x[j] * w[i] : 0;
      im[i] = 0;
    }
    fftInPlace(re, im);
    each(f, re, im);
    for (let k = 1; k < half; k++) {
      re[size - k] = re[k];
      im[size - k] = -im[k];
    }
    im[0] = 0;
    im[half] = 0;
    fftInPlace(re, im, true);
    for (let i = 0; i < size; i++) {
      const j = start + i;
      if (j >= 0 && j < n) out[j + size] += (re[i] / size) * w[i];
    }
  }
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = out[i + size] / norm;
  return y;
}

/** Power spectrum (bins 0..size/2) of every frame, as one flat array frame by frame. */
export function powerFrames(x: Float32Array, size: number, hop: number): { power: Float32Array; frames: number; bins: number } {
  const w = sqrtHann(size);
  const n = x.length, half = size / 2, bins = half + 1;
  const frames = frameCount(n, size, hop);
  const power = new Float32Array(frames * bins);
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let f = 0; f < frames; f++) {
    const start = frameStart(f, size, hop);
    for (let i = 0; i < size; i++) {
      const j = start + i;
      re[i] = j >= 0 && j < n ? x[j] * w[i] : 0;
      im[i] = 0;
    }
    fftInPlace(re, im);
    for (let k = 0; k < bins; k++) power[f * bins + k] = re[k] * re[k] + im[k] * im[k];
  }
  return { power, frames, bins };
}

/** FFT size near 43 ms at this sample rate (2048 at 48 kHz). */
export function stftSize(rate: number, seconds = 0.043) {
  return 2 ** Math.max(8, Math.min(14, Math.round(Math.log2(rate * seconds))));
}

/* ---------------- Biquads ---------------- */

export type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };

export function biquad(type: "lowpass" | "highpass" | "notch" | "bandpass" | "highshelf" | "peak", freq: number, rate: number, q = Math.SQRT1_2, gainDb = 0): Biquad {
  const w = (2 * Math.PI * Math.min(freq, rate * 0.49)) / rate;
  const cw = Math.cos(w), sw = Math.sin(w);
  const alpha = sw / (2 * q);
  const A = 10 ** (gainDb / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (type) {
    case "lowpass":
      b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
      break;
    case "highpass":
      b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
      break;
    case "notch":
      b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
      break;
    case "bandpass":
      b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
      break;
    case "peak":
      b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
      break;
    case "highshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cw + s); b1 = -2 * A * (A - 1 + (A + 1) * cw); b2 = A * (A + 1 + (A - 1) * cw - s);
      a0 = A + 1 - (A - 1) * cw + s; a1 = 2 * (A - 1 - (A + 1) * cw); a2 = A + 1 - (A - 1) * cw - s;
      break;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** Runs a biquad over `x` in place. */
export function runBiquad(x: Float32Array | Float64Array, c: Biquad, reverse = false) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const n = x.length;
  for (let k = 0; k < n; k++) {
    const i = reverse ? n - 1 - k : k;
    const v = x[i];
    const y = c.b0 * v + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = v; y2 = y1; y1 = y;
    x[i] = y;
  }
  return x;
}

/**
 * Forward then backward: no phase shift, twice the attenuation. Both ends are
 * padded with an odd reflection of the signal, so narrow filters do not ring
 * at the start and end.
 */
export function zeroPhase(x: Float32Array, filters: Biquad[], pad = 24000) {
  const n = x.length;
  const p = Math.max(0, Math.min(pad, n - 1));
  const y = new Float32Array(n + 2 * p);
  for (let i = 0; i < p; i++) {
    y[i] = 2 * x[0] - x[p - i];
    y[n + p + i] = 2 * x[n - 1] - x[n - 2 - i];
  }
  y.set(x, p);
  for (const f of filters) runBiquad(y, f);
  for (const f of filters) runBiquad(y, f, true);
  return y.slice(p, p + n);
}

/* ---------------- AR modelling ---------------- */

/** Autocorrelation of `x[from..to)` up to lag `order`, added into `r`. */
export function autocorrelate(x: ArrayLike<number>, from: number, to: number, order: number, r: Float64Array) {
  from = Math.max(0, from);
  to = Math.min(x.length, to);
  for (let lag = 0; lag <= order; lag++) {
    let s = 0;
    for (let i = from + lag; i < to; i++) s += x[i] * x[i - lag];
    r[lag] += s;
  }
}

/**
 * Levinson-Durbin: prediction-error filter c (c[0] = 1) for autocorrelation r,
 * so that e[n] = sum c[k] x[n-k] is as small as possible.
 */
export function levinson(r: Float64Array, order: number): Float64Array {
  const c = new Float64Array(order + 1);
  c[0] = 1;
  if (r[0] <= 0) return c;
  // A little white noise keeps the system well conditioned.
  const r0 = r[0] * 1.0001 + 1e-12;
  let err = r0;
  const tmp = new Float64Array(order + 1);
  for (let i = 1; i <= order; i++) {
    let acc = r[i];
    for (let j = 1; j < i; j++) acc += c[j] * r[i - j];
    const k = -acc / err;
    tmp.set(c);
    for (let j = 1; j < i; j++) c[j] = tmp[j] + k * tmp[i - j];
    c[i] = k;
    err *= 1 - k * k;
    if (err <= 1e-15 * r0) break;
  }
  return c;
}

/** AR model fitted to the samples around `[gapStart, gapEnd)`, ignoring the gap. */
export function localAr(x: Float32Array, gapStart: number, gapEnd: number, order: number, context: number) {
  const r = new Float64Array(order + 1);
  autocorrelate(x, gapStart - context, gapStart, order, r);
  autocorrelate(x, gapEnd, gapEnd + context, order, r);
  return levinson(r, order);
}

/** Solves A y = b in place for a symmetric positive definite A (n×n, row-major). Returns false if it is singular. */
function cholesky(A: Float64Array, b: Float64Array, n: number): boolean {
  for (let j = 0; j < n; j++) {
    let d = A[j * n + j];
    for (let k = 0; k < j; k++) d -= A[j * n + k] ** 2;
    if (d <= 1e-18) return false;
    d = Math.sqrt(d);
    A[j * n + j] = d;
    for (let i = j + 1; i < n; i++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= A[i * n + k] * A[j * n + k];
      A[i * n + j] = s / d;
    }
  }
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= A[i * n + k] * b[k];
    b[i] = s / A[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k < n; k++) s -= A[k * n + i] * b[k];
    b[i] = s / A[i * n + i];
  }
  return true;
}

/**
 * Least-squares AR interpolation: replaces `x[start..start+length)` with the
 * samples that make the AR prediction error smallest across the gap, so the
 * repair follows the music on both sides. Edits `x` in place.
 */
export function interpolateGap(x: Float32Array, start: number, length: number, order = 32, context = 0) {
  const n = x.length;
  start = Math.max(0, start);
  length = Math.min(length, n - start);
  if (length <= 0) return;
  const p = Math.max(2, Math.min(order, 64));
  const ctx = context || Math.max(4 * p, length * 3, 256);
  const c = localAr(x, start, start + length, p, ctx);
  const m = length;
  // Toeplitz normal matrix: R[d] = sum c[k] c[k+d].
  const R = new Float64Array(m);
  for (let d = 0; d < m && d <= p; d++) {
    let s = 0;
    for (let k = 0; k + d <= p; k++) s += c[k] * c[k + d];
    R[d] = s;
  }
  const A = new Float64Array(m * m);
  for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) A[i * m + j] = R[Math.abs(i - j)];
  const known = (i: number) => (i >= 0 && i < n && (i < start || i >= start + m) ? x[i] : 0);
  // Error contribution from known samples at each n in [start, start+m+p).
  const span = m + p;
  const e = new Float64Array(span);
  for (let t = 0; t < span; t++) {
    const at = start + t;
    let s = 0;
    for (let k = 0; k <= p; k++) s += c[k] * known(at - k);
    e[t] = s;
  }
  const rhs = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    let s = 0;
    for (let k = 0; k <= p; k++) {
      const t = i + k;
      if (t < span) s += c[k] * e[t];
    }
    rhs[i] = -s;
  }
  if (!cholesky(A, rhs, m)) {
    // Fall back to a straight line between the edges.
    const a = start > 0 ? x[start - 1] : 0, b = start + m < n ? x[start + m] : 0;
    for (let i = 0; i < m; i++) x[start + i] = a + ((b - a) * (i + 1)) / (m + 1);
    return;
  }
  for (let i = 0; i < m; i++) x[start + i] = rhs[i];
}

/** AR prediction error of `x` with a model refitted every `block` samples. */
export function residual(x: Float32Array, order: number, block: number): Float32Array {
  const n = x.length;
  const e = new Float32Array(n);
  for (let b0 = 0; b0 < n; b0 += block) {
    const b1 = Math.min(n, b0 + block);
    const r = new Float64Array(order + 1);
    autocorrelate(x, b0 - block / 2, b1 + block / 2, order, r);
    const c = levinson(r, order);
    for (let i = b0; i < b1; i++) {
      let s = 0;
      for (let k = 0; k <= order; k++) {
        const j = i - k;
        if (j >= 0) s += c[k] * x[j];
      }
      e[i] = s;
    }
  }
  return e;
}

/* ---------------- Small helpers ---------------- */

export const dbToGain = (db: number) => 10 ** (db / 20);
export const gainToDb = (g: number) => (g > 1e-12 ? 20 * Math.log10(g) : -240);

/** Median of a sample of `values` (copies and sorts at most `limit` of them, evenly spaced). */
export function median(values: ArrayLike<number>, limit = 4096) {
  return quantile(values, 0.5, limit);
}

export function quantile(values: ArrayLike<number>, q: number, limit = 4096) {
  const n = values.length;
  if (!n) return 0;
  const take = Math.min(n, limit);
  const a = new Float64Array(take);
  for (let i = 0; i < take; i++) a[i] = values[Math.floor((i * n) / take)];
  a.sort();
  return a[Math.min(take - 1, Math.max(0, Math.round(q * (take - 1))))];
}

/** One-pole envelope follower on |x| with separate attack and release, in seconds. */
export function envelope(x: Float32Array, rate: number, attack: number, release: number) {
  const a = Math.exp(-1 / Math.max(1, attack * rate)), r = Math.exp(-1 / Math.max(1, release * rate));
  const out = new Float32Array(x.length);
  let v = 0;
  for (let i = 0; i < x.length; i++) {
    const s = Math.abs(x[i]);
    v = s > v ? a * v + (1 - a) * s : r * v + (1 - r) * s;
    out[i] = v;
  }
  return out;
}

/** Deterministic pseudo-random numbers in [0, 1). */
export function rng(seed: number) {
  let s = seed >>> 0 || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x100000000;
  };
}
