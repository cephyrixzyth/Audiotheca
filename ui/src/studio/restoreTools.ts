/**
 * More repair modules for the restoration chain: speed and pitch fixes, wow
 * and flutter, tracking hum removal, wind, rustle, plosives, lost highs,
 * room tone, mono widening, time alignment, voice isolation and decay
 * estimates. Pure functions over Float32Array channels, so they run in the
 * restoration worker or on the main thread.
 */
import {
  biquad,
  dbToGain,
  envelope,
  fftInPlace,
  frameStart,
  median,
  powerFrames,
  rng,
  runBiquad,
  sqrtHann,
  stftProcess,
  stftSize,
  zeroPhase,
} from "./restoreDsp";

/* ---------------- Reading between samples ---------------- */

const SINC_HALF = 8;
const sincTable = (() => {
  // Blackman-windowed sinc, 512 steps per sample.
  const steps = 512, len = SINC_HALF * steps;
  const t = new Float32Array(len + 1);
  for (let i = 0; i <= len; i++) {
    const x = i / steps;
    const s = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = 0.42 + 0.5 * Math.cos((Math.PI * x) / SINC_HALF) + 0.08 * Math.cos((2 * Math.PI * x) / SINC_HALF);
    t[i] = s * w;
  }
  return { t, steps };
})();

/**
 * The value of `x` at fractional position `pos`. `cutoff` below 1 also
 * low-passes (for reading faster than the original rate).
 */
export function readAt(x: Float32Array, pos: number, cutoff = 1) {
  const i0 = Math.floor(pos);
  const frac = pos - i0;
  const reach = Math.ceil(SINC_HALF / cutoff);
  let s = 0, wsum = 0;
  const { t, steps } = sincTable;
  for (let k = -reach + 1; k <= reach; k++) {
    const d = Math.abs((k - frac) * cutoff);
    if (d >= SINC_HALF) continue;
    const di = d * steps, lo = Math.floor(di);
    const w = t[lo] + (t[Math.min(t.length - 1, lo + 1)] - t[lo]) * (di - lo);
    const j = i0 + k;
    if (j >= 0 && j < x.length) s += x[j] * w;
    wsum += w;
  }
  return wsum > 0 ? s / wsum : 0;
}

/** Plays `x` back at `speed` times its speed (2 is twice as fast and an octave up). */
export function resample(x: Float32Array, speed: number) {
  if (Math.abs(speed - 1) < 1e-9) return Float32Array.from(x);
  const n = Math.max(1, Math.floor(x.length / speed));
  const cutoff = Math.min(1, 1 / speed);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = readAt(x, i * speed, cutoff);
  return y;
}

/** Changes the sample rate, keeping the sound the same. */
export const convertRate = (x: Float32Array, from: number, to: number) => (from === to ? x : resample(x, from / to));

/* ---------------- Speed and tuning ---------------- */

/** Transfer mistakes and the playback speed that undoes each one. */
export const SPEED_FIXES: { label: string; speed: number }[] = [
  { label: "No change", speed: 1 },
  { label: "45 rpm transferred at 33⅓", speed: 45 / (100 / 3) },
  { label: "33⅓ rpm transferred at 45", speed: 100 / 3 / 45 },
  { label: "78 rpm transferred at 33⅓", speed: 78 / (100 / 3) },
  { label: "78 rpm transferred at 45", speed: 78 / 45 },
  { label: "16⅔ rpm transferred at 33⅓", speed: 0.5 },
  { label: "Tape played at half speed", speed: 2 },
  { label: "Tape played at double speed", speed: 0.5 },
  { label: "Film sped up for PAL (25 to 24 fps)", speed: 24 / 25 },
  { label: "PAL slowed to film (24 to 25 fps)", speed: 25 / 24 },
  { label: "Pulled down 0.1% (NTSC)", speed: 1.001 },
  { label: "Pulled up 0.1% (NTSC)", speed: 1 / 1.001 },
  { label: "44.1 kHz audio played as 48 kHz", speed: 44100 / 48000 },
  { label: "48 kHz audio played as 44.1 kHz", speed: 48000 / 44100 },
  { label: "32 kHz audio played as 48 kHz", speed: 32000 / 48000 },
  { label: "22.05 kHz audio played as 44.1 kHz", speed: 0.5 },
];

/** Long-term average power spectrum (bins 0..size/2) of the first few minutes. */
function averageSpectrum(ch: Float32Array[], rate: number, size: number, seconds = 180) {
  const bins = size / 2 + 1;
  const sum = new Float64Array(bins);
  let count = 0;
  for (const x of ch) {
    const { power, frames } = powerFrames(x.subarray(0, Math.min(x.length, Math.round(rate * seconds))), size, size / 2);
    for (let f = 0; f < frames; f++) for (let k = 0; k < bins; k++) sum[k] += power[f * bins + k];
    count += frames;
  }
  for (let k = 0; k < bins; k++) sum[k] /= Math.max(1, count);
  return sum;
}

/**
 * How far the music sits from A = 440 Hz tuning, in cents (-50..50), from the
 * spectral peaks of the whole clip. `confidence` is 0..1.
 */
export function detectTuning(ch: Float32Array[], rate: number): { cents: number; confidence: number } {
  const size = 2 ** Math.round(Math.log2(rate * 0.17));
  const avg = averageSpectrum(ch, rate, size);
  const db = Array.from(avg, (p) => 10 * Math.log10(p + 1e-30));
  let sx = 0, sy = 0, total = 0;
  const k0 = Math.ceil((80 * size) / rate), k1 = Math.min(db.length - 2, Math.floor((4000 * size) / rate));
  for (let k = k0; k <= k1; k++) {
    if (!(db[k] > db[k - 1] && db[k] >= db[k + 1])) continue;
    // A peak well above its surroundings.
    const around = (db[Math.max(0, k - 6)] + db[Math.min(db.length - 1, k + 6)]) / 2;
    if (db[k] - around < 8) continue;
    const a = db[k - 1], b = db[k], c = db[k + 1];
    const shift = (0.5 * (a - c)) / (a - 2 * b + c || 1e-9);
    const f = ((k + shift) * rate) / size;
    const cents = 1200 * Math.log2(f / 440);
    const angle = (2 * Math.PI * cents) / 100;
    const w = Math.sqrt(avg[k]);
    sx += w * Math.cos(angle);
    sy += w * Math.sin(angle);
    total += w;
  }
  if (!total) return { cents: 0, confidence: 0 };
  const cents = (Math.atan2(sy, sx) / (2 * Math.PI)) * 100;
  return { cents: Math.round(cents * 10) / 10, confidence: Math.hypot(sx, sy) / total };
}

/* ---------------- Wow and flutter ---------------- */

/** The strongest steady tone between `low` and `high` Hz (a pilot tone, hum or held note). */
export function steadiestTone(ch: Float32Array[], rate: number, low = 40, high = rate * 0.45) {
  const size = 2 ** Math.round(Math.log2(rate * 0.17));
  const avg = averageSpectrum(ch, rate, size, 60);
  let best = 0, bestScore = 0;
  for (let k = Math.max(2, Math.ceil((low * size) / rate)); k < Math.min(avg.length - 8, (high * size) / rate); k++) {
    if (!(avg[k] > avg[k - 1] && avg[k] >= avg[k + 1])) continue;
    const around = (avg[k - 6] + avg[k + 6] + avg[k - 8] + avg[k + 8]) / 4 + 1e-30;
    const score = 10 * Math.log10(avg[k] / around);
    if (score > bestScore) (bestScore = score), (best = k);
  }
  return bestScore > 10 ? (best * rate) / size : 0;
}

/**
 * Pitch deviation of a steady tone near `tone` Hz, as a speed ratio per
 * sample of a 1 kHz control rate. The tone is shifted to 0 Hz and its phase
 * followed, which resolves flutter well above 50 Hz.
 */
export function toneSpeedCurve(x: Float32Array, rate: number, tone: number) {
  const n = x.length;
  const bw = Math.max(4, Math.min(150, tone * 0.08));
  const lp = [biquad("lowpass", bw, rate, 0.54), biquad("lowpass", bw, rate, 1.31)];
  const i = new Float32Array(n), q = new Float32Array(n);
  const w = (2 * Math.PI * tone) / rate;
  for (let t = 0; t < n; t++) {
    i[t] = x[t] * Math.cos(w * t);
    q[t] = -x[t] * Math.sin(w * t);
  }
  let I: Float32Array = i, Q: Float32Array = q;
  for (const c of lp) {
    I = runBiquad(I, c) as Float32Array;
    Q = runBiquad(Q, c) as Float32Array;
  }
  const step = Math.max(1, Math.round(rate / 1000));
  const m = Math.floor(n / step);
  const speed = new Float32Array(m);
  let prev = Math.atan2(Q[0], I[0]);
  for (let k = 1; k < m; k++) {
    const a = Math.atan2(Q[k * step], I[k * step]);
    let d = a - prev;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    prev = a;
    const hz = (d * rate) / (2 * Math.PI * step);
    speed[k] = 1 + hz / tone;
  }
  speed[0] = speed[1] ?? 1;
  return { speed, step };
}

/**
 * Pitch drift of music in general: the exact frequency of every strong
 * partial in each frame (from the phase change between frames), compared
 * with that partial's average. Returns the log of the pitch factor per frame.
 */
export function musicSpeedCurve(x: Float32Array, rate: number) {
  const size = stftSize(rate, 0.085), hop = size / 8, bins = size / 2 + 1;
  const { re, im, frames } = stftFrames(x, size, hop);
  const k0 = Math.max(2, Math.ceil((150 * size) / rate)), k1 = Math.min(bins - 2, Math.floor((Math.min(5000, rate * 0.45) * size) / rate));
  const peaks: { f: number; k: number; logF: number; w: number }[] = [];
  const sum = new Float64Array(bins), weight = new Float64Array(bins);
  for (let f = 1; f < frames; f++) {
    let top = 0;
    const mag = (k: number) => Math.hypot(re[f * bins + k], im[f * bins + k]);
    for (let k = k0; k <= k1; k++) top = Math.max(top, mag(k));
    if (top < 1e-6) continue;
    for (let k = k0; k <= k1; k++) {
      const m = mag(k);
      if (m < top * 0.03 || m < mag(k - 1) || m < mag(k + 1)) continue;
      const a = Math.atan2(im[f * bins + k], re[f * bins + k]);
      const b = Math.atan2(im[(f - 1) * bins + k], re[(f - 1) * bins + k]);
      let d = a - b - (2 * Math.PI * k * hop) / size;
      d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
      const bin = k + (d * size) / (2 * Math.PI * hop);
      if (Math.abs(bin - k) > 1) continue;
      const logF = Math.log(bin);
      const w = m * m;
      peaks.push({ f, k, logF, w });
      sum[k] += logF * w;
      weight[k] += w;
    }
  }
  const dev = new Float64Array(frames), wsum = new Float64Array(frames);
  // A partial that wobbles can sit in either of two bins: average its neighbours too.
  const mean = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    let s = 0, w = 0;
    for (let j = Math.max(0, k - 2); j <= Math.min(bins - 1, k + 2); j++) (s += sum[j]), (w += weight[j]);
    mean[k] = w > 0 ? s / w : 0;
  }
  for (const p of peaks) {
    dev[p.f] += (p.logF - mean[p.k]) * p.w;
    wsum[p.f] += p.w;
  }
  const logSpeed = new Float64Array(frames);
  let last = 0;
  for (let f = 0; f < frames; f++) {
    if (wsum[f] > 0) last = dev[f] / wsum[f];
    logSpeed[f] = last;
  }
  return { logSpeed, hop, size };
}

/** Removes the slow trend (over `seconds`) from a curve sampled `perSecond` times a second. */
function highpassCurve(c: Float64Array, perSecond: number, seconds: number) {
  const half = Math.max(1, Math.round((perSecond * seconds) / 2));
  const out = new Float64Array(c.length);
  // Running mean with a prefix sum.
  const sum = new Float64Array(c.length + 1);
  for (let i = 0; i < c.length; i++) sum[i + 1] = sum[i] + c[i];
  for (let i = 0; i < c.length; i++) {
    const a = Math.max(0, i - half), b = Math.min(c.length, i + half + 1);
    out[i] = c[i] - (sum[b] - sum[a]) / (b - a);
  }
  return out;
}

/**
 * Plays each channel back with a speed that changes over time, undoing
 * `speed` (the speed the audio was recorded or played at, one value per
 * `step` source samples; 1.01 means 1% fast).
 */
export function warpBySpeed(ch: Float32Array[], speed: Float32Array | Float64Array, step: number) {
  const n = ch[0]?.length ?? 0;
  if (!n) return ch;
  const at = (i: number) => {
    const p = i / step, k = Math.floor(p), t = p - k;
    const a = speed[Math.min(speed.length - 1, k)], b = speed[Math.min(speed.length - 1, k + 1)];
    return a * (1 - t) + b * t;
  };
  // True time of each source sample: the integral of the speed.
  const tau = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) tau[i + 1] = tau[i] + at(i);
  const out = Math.max(1, Math.floor(tau[n]));
  const pos = new Float64Array(out);
  let j = 0;
  for (let k = 0; k < out; k++) {
    while (j < n - 1 && tau[j + 1] < k) j++;
    const span = tau[j + 1] - tau[j] || 1;
    pos[k] = j + (k - tau[j]) / span;
  }
  return ch.map((x) => {
    const y = new Float32Array(out);
    for (let k = 0; k < out; k++) y[k] = readAt(x, pos[k]);
    return y;
  });
}

export type WowOptions = { method: number; tone: number; amount: number; drift: boolean };

/**
 * Wow and flutter: measures the speed wobble from a steady tone (method 0) or
 * from the music (method 1) and plays the audio back against it. With
 * `drift`, slow speed changes are corrected too.
 */
export function wowFlutter(ch: Float32Array[], rate: number, o: WowOptions) {
  const mix = new Float32Array(ch[0]?.length ?? 0);
  for (const x of ch) for (let i = 0; i < mix.length; i++) mix[i] += x[i] / ch.length;
  let speed: Float64Array, step: number;
  let tone = 0;
  if (o.method === 0) {
    tone = o.tone > 0 ? o.tone : steadiestTone([mix], rate);
    if (!tone) return { channels: ch, text: "No steady tone found. Set its frequency or follow the music instead." };
    const r = toneSpeedCurve(mix, rate, tone);
    speed = Float64Array.from(r.speed, (s) => Math.log(Math.max(0.5, Math.min(2, s))));
    step = r.step;
  } else {
    const r = musicSpeedCurve(mix, rate);
    // Line each frame's reading up with the samples it describes.
    const lead = Math.round((r.size / 2 - r.hop) / r.hop);
    speed = Float64Array.from({ length: r.logSpeed.length }, (_, i) => r.logSpeed[Math.min(r.logSpeed.length - 1, i + lead)]);
    step = r.hop;
  }
  const perSecond = rate / step;
  // Long-term musical pitch is not wobble: keep changes faster than 3 s, or 30 s with drift on.
  let dev = highpassCurve(speed, perSecond, o.drift ? 30 : 3);
  if (o.method === 0) dev = smoothCurve(dev, Math.max(1, Math.round(perSecond / 400)));
  let peak = 0;
  const factor = new Float64Array(dev.length);
  for (let i = 0; i < dev.length; i++) {
    peak = Math.max(peak, Math.abs(dev[i]));
    factor[i] = Math.exp(dev[i] * o.amount);
  }
  if (!o.drift) {
    // Wobble only: the clip keeps its length exactly.
    const mean = factor.reduce((a, b) => a + b, 0) / Math.max(1, factor.length);
    for (let i = 0; i < factor.length; i++) factor[i] /= mean;
  }
  let out = warpBySpeed(ch, factor, step);
  if (!o.drift)
    out = out.map((y, c) => {
      const z = new Float32Array(ch[c].length);
      z.set(y.subarray(0, z.length));
      return z;
    });
  const pct = (Math.exp(peak) - 1) * 100;
  return { channels: out, text: `${tone ? `Followed the ${tone.toFixed(1)} Hz tone. ` : ""}Speed wobbled by up to ${pct.toFixed(2)}%; corrected ${Math.round(o.amount * 100)}%.` };
}

function smoothCurve(c: Float64Array, half: number) {
  const out = new Float64Array(c.length);
  for (let i = 0; i < c.length; i++) {
    let s = 0, k = 0;
    for (let d = -half; d <= half; d++) if (c[i + d] !== undefined) (s += c[i + d]), k++;
    out[i] = s / k;
  }
  return out;
}

/* ---------------- Hum that drifts ---------------- */

/**
 * Hum and buzz removal that follows a drifting mains frequency: the clip is
 * cut into overlapping blocks, the hum's exact frequency is found in each,
 * and the fitted harmonics are subtracted (cross-faded between blocks).
 */
export function dehumTracking(x: Float32Array, rate: number, base: number, harmonics: number, oddOnly = false) {
  const n = x.length;
  const L = Math.round(rate * 0.4), hop = L / 2;
  const y = Float32Array.from(x);
  const hann = new Float64Array(L);
  for (let i = 0; i < L; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / L);
  const hs: number[] = [];
  for (let h = 1; h <= harmonics; h++) if (base * h < rate * 0.45 && (!oddOnly || h % 2 === 1)) hs.push(h);
  let f0 = base;
  const drift: number[] = [];
  for (let s = -hop; s < n; s += hop) {
    const a = Math.max(0, s), b = Math.min(n, s + L);
    if (b - a < L / 4) continue;
    // Refine the base frequency: search near the last one, then near that.
    const energy = (f: number) => {
      let e = 0;
      for (const h of hs.slice(0, 6)) {
        const w = (2 * Math.PI * f * h) / rate;
        let re = 0, im = 0;
        for (let i = a; i < b; i += 2) {
          const v = x[i] * hann[i - s];
          re += v * Math.cos(w * i);
          im += v * Math.sin(w * i);
        }
        e += re * re + im * im;
      }
      return e;
    };
    for (const span of [0.4, 0.08, 0.016]) {
      let best = f0, top = -1;
      for (let d = -2; d <= 2; d++) {
        const f = Math.max(base * 0.97, Math.min(base * 1.03, f0 + d * span));
        const e = energy(f);
        if (e > top) (top = e), (best = f);
      }
      f0 = best;
    }
    drift.push(f0);
    for (const h of hs) {
      const w = (2 * Math.PI * f0 * h) / rate;
      // Least-squares fit of a sine and cosine under the window.
      let cc = 0, ss = 0, cs = 0, xc = 0, xs = 0;
      for (let i = a; i < b; i++) {
        const win = hann[i - s];
        const c = Math.cos(w * i), sn = Math.sin(w * i);
        cc += win * c * c;
        ss += win * sn * sn;
        cs += win * c * sn;
        xc += win * x[i] * c;
        xs += win * x[i] * sn;
      }
      const det = cc * ss - cs * cs || 1e-12;
      const A = (xc * ss - xs * cs) / det, B = (xs * cc - xc * cs) / det;
      for (let i = a; i < b; i++) y[i] -= hann[i - s] * (A * Math.cos(w * i) + B * Math.sin(w * i));
    }
  }
  const lo = Math.min(...drift), hi = Math.max(...drift);
  return { audio: y, low: drift.length ? lo : base, high: drift.length ? hi : base };
}

/* ---------------- Wind, rustle, plosives ---------------- */

/** Wind on outdoor mics: low-frequency rumble bursts, and with two mics, low sound the mics don't share. */
export function dewind(ch: Float32Array[], rate: number, amount: number, cutoff: number, sensitivity: number) {
  const size = stftSize(rate), hop = size / 4, bins = size / 2 + 1;
  const kc = Math.min(bins - 2, Math.round((cutoff * size) / rate));
  const kr = Math.min(bins - 1, kc * 2);
  const allowance = dbToGain(4 + (100 - sensitivity) * 0.2);
  // Low bins may not rise this far above the band just above the cutoff.
  const spectra = ch.map((x) => stftFrames(x, size, hop));
  const frames = spectra[0].frames;
  const gains = new Float32Array(frames * bins).fill(1);
  const smooth = new Float64Array(bins).fill(1);
  const cohNum = new Float64Array(bins), cohL = new Float64Array(bins), cohR = new Float64Array(bins), cohI = new Float64Array(bins);
  let found = 0;
  for (let f = 0; f < frames; f++) {
    let ref = 0;
    for (const s of spectra) for (let k = kc; k < kr; k++) ref += s.re[f * bins + k] ** 2 + s.im[f * bins + k] ** 2;
    ref /= Math.max(1, (kr - kc) * spectra.length);
    let hit = false;
    for (let k = 1; k < kc + kc / 2 && k < bins; k++) {
      let p = 0;
      for (const s of spectra) p += s.re[f * bins + k] ** 2 + s.im[f * bins + k] ** 2;
      p /= spectra.length;
      // Wind gets louder towards the bottom, so allow more there.
      const tilt = Math.max(1, kc / Math.max(1, k)) ** 0.5;
      const limit = ref * allowance * allowance * tilt;
      let g = p > limit ? Math.sqrt(limit / p) : 1;
      if (spectra.length >= 2) {
        const a = spectra[0], b = spectra[1];
        const i = f * bins + k;
        cohNum[k] = 0.7 * cohNum[k] + 0.3 * (a.re[i] * b.re[i] + a.im[i] * b.im[i]);
        cohI[k] = 0.7 * cohI[k] + 0.3 * (a.im[i] * b.re[i] - a.re[i] * b.im[i]);
        cohL[k] = 0.7 * cohL[k] + 0.3 * (a.re[i] ** 2 + a.im[i] ** 2);
        cohR[k] = 0.7 * cohR[k] + 0.3 * (b.re[i] ** 2 + b.im[i] ** 2);
        const coh = (cohNum[k] ** 2 + cohI[k] ** 2) / (cohL[k] * cohR[k] + 1e-30);
        g = Math.min(g, Math.max(0.05, coh));
      }
      // Fade the effect out above the cutoff.
      const fade = k <= kc ? 1 : 1 - (k - kc) / (kc / 2);
      g = 1 - fade * amount * (1 - g);
      smooth[k] = g < smooth[k] ? g : 0.7 * smooth[k] + 0.3 * g;
      gains[f * bins + k] = Math.max(0.01, smooth[k]);
      if (smooth[k] < 0.5) hit = true;
    }
    if (hit) found++;
  }
  const out = ch.map((x) => stftProcess(x, size, hop, (f, re, im) => {
    for (let k = 0; k < bins; k++) {
      const g = gains[f * bins + k];
      re[k] *= g;
      im[k] *= g;
    }
  }));
  return { channels: out, text: `Wind turned down in ${((found * hop) / rate).toFixed(1)} s of the clip.` };
}

/** Clothing rustle on lavalier mics: short, noisy, broadband bursts over the voice. */
export function derustle(ch: Float32Array[], rate: number, amount: number, sensitivity: number) {
  const size = stftSize(rate, 0.021), hop = size / 4, bins = size / 2 + 1;
  const k0 = Math.round((800 * size) / rate);
  const jump = dbToGain(3 + (100 - sensitivity) * 0.12) ** 2;
  let bursts = 0;
  const out = ch.map((x) => {
    const typical = new Float64Array(bins);
    let inBurst = false;
    return stftProcess(x, size, hop, (_f, re, im) => {
      let sum = 0, logSum = 0, base = 0, count = 0;
      const p = new Float64Array(bins);
      for (let k = k0; k < bins; k++) {
        p[k] = re[k] * re[k] + im[k] * im[k] + 1e-20;
        sum += p[k];
        logSum += Math.log(p[k]);
        base += typical[k] || p[k];
        count++;
      }
      const flatness = Math.exp(logSum / count) / (sum / count);
      // A noisy (flat) frame that jumped well above the usual level.
      const burst = flatness > 0.25 && sum > jump * base;
      if (burst && !inBurst) bursts++;
      inBurst = burst;
      for (let k = k0; k < bins; k++) {
        const t = typical[k] || p[k];
        if (burst) {
          const g = Math.sqrt(Math.min(1, t / p[k]));
          const final = 1 - amount * (1 - g);
          re[k] *= final;
          im[k] *= final;
        } else typical[k] = 0.9 * t + 0.1 * p[k];
      }
    });
  });
  return { channels: out, text: `Turned down ${bursts} rustle ${bursts === 1 ? "burst" : "bursts"}.` };
}

/** Plosives (p, b pops): low bursts that suddenly outweigh the rest of the voice. */
export function deplosive(ch: Float32Array[], rate: number, sensitivity: number, below: number, amount: number) {
  const n = ch[0]?.length ?? 0;
  const lows = ch.map((x) => zeroPhase(x, [biquad("lowpass", below, rate, 0.54), biquad("lowpass", below, rate, 1.31)]));
  const lowEnv = new Float32Array(n), highEnv = new Float32Array(n);
  ch.forEach((x, c) => {
    const lo = envelope(lows[c], rate, 0.001, 0.03);
    const hiSig = x.map((s, i) => s - lows[c][i]);
    const hi = envelope(hiSig, rate, 0.001, 0.03);
    for (let i = 0; i < n; i++) (lowEnv[i] = Math.max(lowEnv[i], lo[i])), (highEnv[i] = Math.max(highEnv[i], hi[i]));
  });
  const ratio = 1 + (100 - sensitivity) * 0.03;
  const a = Math.exp(-1 / (0.001 * rate)), r = Math.exp(-1 / (0.04 * rate));
  const hold = Math.round(rate * 0.04);
  const m = new Float32Array(n);
  let v = 0, count = 0, held = 0;
  for (let i = 0; i < n; i++) {
    const hit = lowEnv[i] > ratio * highEnv[i] && lowEnv[i] > 0.02;
    if (hit && held === 0) count++;
    held = hit ? hold : Math.max(0, held - 1);
    const target = held > 0 ? amount : 0;
    v = target > v ? a * v + (1 - a) * target : r * v + (1 - r) * target;
    m[i] = v;
  }
  return { channels: ch.map((x, c) => x.map((s, i) => s - lows[c][i] * m[i])), count };
}

/* ---------------- Lost highs ---------------- */

/**
 * Where a hard low-pass cut the clip off (an MP3, phone line, AM radio or
 * tape), in Hz, or 0. The level must fall from 12 dB to 45 dB under the body
 * of the sound within an octave; music that simply gets quieter up high does
 * not count.
 */
export function detectCutoff(ch: Float32Array[], rate: number) {
  const size = stftSize(rate);
  const avg = averageSpectrum(ch, rate, size, 120);
  const db = Array.from(avg, (p) => 10 * Math.log10(p + 1e-30));
  const bins = db.length;
  const smooth = db.map((_, k) => {
    let s = 0, c = 0;
    for (let d = -3; d <= 3; d++) if (db[k + d] !== undefined) (s += db[k + d]), c++;
    return s / c;
  });
  const ref = Math.max(...smooth.slice(Math.round((300 * size) / rate), Math.round((3000 * size) / rate)));
  let top = bins - 1;
  while (top > 0 && smooth[top] < ref - 45) top--;
  if ((top * rate) / size > rate * 0.45) return 0;
  let knee = top;
  while (knee > 0 && smooth[knee] < ref - 12) knee--;
  const hz = (knee * rate) / size;
  if (hz < 1500 || Math.log2(top / Math.max(1, knee)) > 1) return 0;
  return Math.round(hz);
}

/**
 * Restores lost high frequencies above `cutoff` by copying the octave below
 * up (with its phase advanced to match), shaped to fall away naturally.
 */
export function bandwidthExtend(x: Float32Array, rate: number, cutoff: number, amount: number, rolloff: number, codec: boolean) {
  const size = stftSize(rate), hop = size / 4, bins = size / 2 + 1;
  const kc = Math.round((cutoff * size) / rate);
  if (kc < 8 || kc >= bins - 4) return x;
  const shift = Math.max(4, Math.floor(kc / 2));
  const prevMag = new Float64Array(bins);
  const random = rng(17);
  let refSmooth = 0;
  return stftProcess(x, size, hop, (f, re, im) => {
    if (codec) {
      // Fill the holes a lossy codec punches in the spectrum.
      for (let k = Math.round((2000 * size) / rate); k < kc; k++) {
        const m = Math.hypot(re[k], im[k]);
        const want = 0.35 * prevMag[k];
        if (m < 0.12 * prevMag[k]) {
          const ph = m > 1e-12 ? Math.atan2(im[k], re[k]) : random() * 2 * Math.PI;
          re[k] = want * Math.cos(ph);
          im[k] = want * Math.sin(ph);
        }
        prevMag[k] = 0.6 * prevMag[k] + 0.4 * Math.hypot(re[k], im[k]);
      }
    }
    // Level just under the cutoff against the level an octave lower.
    let top = 0, low = 0;
    for (let k = kc - 6; k < kc - 1; k++) top += Math.hypot(re[k], im[k]);
    for (let k = kc - shift - 6; k < kc - shift - 1; k++) low += Math.hypot(re[k], im[k]);
    const ratio = low > 1e-12 ? Math.min(1, top / low) : 0;
    refSmooth = 0.7 * refSmooth + 0.3 * ratio;
    // Phase advance that keeps a shifted partial continuous from frame to frame.
    const advance = (2 * Math.PI * shift * hop * f) / size;
    for (let k = kc; k < bins - 1; k++) {
      const src = k - shift;
      if (src < 1) continue;
      const octaves = Math.log2(k / kc);
      const g = amount * refSmooth * dbToGain(-rolloff * octaves) * Math.min(1, (k - kc + 1) / 4);
      const sr = re[src], si = im[src];
      const c = Math.cos(advance), s = Math.sin(advance);
      // Add to whatever little is left above the cutoff.
      re[k] += g * (sr * c - si * s);
      im[k] += g * (sr * s + si * c);
    }
  });
}

/* ---------------- Room tone ---------------- */

/** The noise floor as mean power per bin, scaled per Hz so clips at other rates can share it. */
export function noiseDensity(noisePower: Float64Array, size: number) {
  return Float64Array.from(noisePower, (p) => p / (size / 2));
}

/**
 * Room tone with the spectrum `density` (from noiseDensity), as long as `n`.
 * The noise is shaped white noise, so it never repeats audibly.
 */
export function roomTone(n: number, rate: number, densityAt: (hz: number) => number, seed = 5) {
  const size = stftSize(rate), hop = size / 4;
  const random = rng(seed);
  const white = new Float32Array(n);
  // Three uniforms: variance 1/4, doubled to 1.
  for (let i = 0; i < n; i++) white[i] = (random() + random() + random() - 1.5) * 2;
  return stftProcess(white, size, hop, (_f, re, im) => {
    for (let k = 0; k <= size / 2; k++) {
      const g = Math.sqrt(Math.max(0, densityAt((k * rate) / size)));
      re[k] *= g;
      im[k] *= g;
    }
  });
}

/**
 * Fills gaps (digital silence, gated pauses, cut edits) with room tone up to
 * the noise floor, or adds the tone under everything. Gaps get exactly the
 * power that is missing, so they meet the floor without a bump.
 */
export function fillAmbience(ch: Float32Array[], rate: number, tone: Float32Array[], everywhere: boolean) {
  const n = ch[0]?.length ?? 0;
  if (everywhere) return ch.map((x, c) => x.map((s, i) => s + tone[c % tone.length][i]));
  const win = Math.round(rate * 0.03);
  const k = Math.exp(-1 / (0.02 * rate));
  let filled = 0;
  const out = ch.map((x, c) => {
    const t = tone[c % tone.length];
    const y = Float32Array.from(x);
    let es = 0, et = 0, g = 0;
    for (let i = 0; i < n; i++) {
      es = es + (x[i] * x[i] - (i >= win ? x[i - win] * x[i - win] : 0));
      et = et + (t[i] * t[i] - (i >= win ? t[i - win] * t[i - win] : 0));
      const want = et > 1e-20 ? Math.sqrt(Math.max(0, 1 - Math.max(0, es) / et)) : 0;
      g = k * g + (1 - k) * want;
      if (c === 0 && g > 0.5) filled++;
      y[i] = x[i] + t[i] * g;
    }
    return y;
  });
  return { channels: out, seconds: filled / rate };
}

/* ---------------- Channels ---------------- */

/**
 * Pseudo-stereo from mono: the mid plus and minus a delayed, high-passed copy.
 * Left and right always add back up to the original mono.
 */
export function widenMono(ch: Float32Array[], rate: number, width: number) {
  const n = ch[0]?.length ?? 0;
  const m = new Float32Array(n);
  for (const x of ch) for (let i = 0; i < n; i++) m[i] += x[i] / ch.length;
  const side = new Float32Array(n);
  // Two delays with opposite signs spread the comb so no single note jumps sideways.
  const d1 = Math.round(rate * 0.0113), d2 = Math.round(rate * 0.0171);
  for (let i = 0; i < n; i++) side[i] = 0.6 * (i >= d1 ? m[i - d1] : 0) - 0.4 * (i >= d2 ? m[i - d2] : 0);
  const hp = runBiquad(runBiquad(side, biquad("highpass", 180, rate, Math.SQRT1_2)), biquad("highpass", 180, rate, Math.SQRT1_2)) as Float32Array;
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    l[i] = m[i] + width * hp[i];
    r[i] = m[i] - width * hp[i];
  }
  return [l, r];
}

/** Delays (positive) or advances (negative) every channel by `ms`, and flips polarity if asked. */
export function timeShift(ch: Float32Array[], rate: number, ms: number, invert: boolean) {
  const d = (ms / 1000) * rate;
  const sign = invert ? -1 : 1;
  if (Math.abs(d) < 1e-6) return ch.map((x) => x.map((s) => s * sign));
  return ch.map((x) => {
    const y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) y[i] = sign * readAt(x, i - d);
    return y;
  });
}

/**
 * How far `x` lags `ref` (in ms, positive when `x` is late) and whether it is
 * upside down, from cross-correlation over the first 20 seconds.
 */
export function measureOffset(x: Float32Array, ref: Float32Array, rate: number, maxMs = 50) {
  const len = Math.min(x.length, ref.length, Math.round(rate * 20));
  const max = Math.round((maxMs / 1000) * rate);
  const size = 2 ** Math.ceil(Math.log2(len + max + 1));
  const a = new Float64Array(size), ai = new Float64Array(size), b = new Float64Array(size), bi = new Float64Array(size);
  for (let i = 0; i < len; i++) (a[i] = x[i]), (b[i] = ref[i]);
  fftInPlace(a, ai);
  fftInPlace(b, bi);
  // x correlated with ref: X * conj(R).
  for (let k = 0; k < size; k++) {
    const re = a[k] * b[k] + ai[k] * bi[k], im = ai[k] * b[k] - a[k] * bi[k];
    a[k] = re;
    ai[k] = im;
  }
  fftInPlace(a, ai, true);
  let best = 0, bestV = 0;
  for (let lag = -max; lag <= max; lag++) {
    const v = a[(lag + size) % size] / size;
    if (Math.abs(v) > Math.abs(bestV)) (bestV = v), (best = lag);
  }
  // Parabolic refinement to a fraction of a sample.
  const at = (l: number) => Math.abs(a[(l + size) % size]);
  const p = at(best - 1), c = at(best), q = at(best + 1);
  const frac = (0.5 * (p - q)) / (p - 2 * c + q || 1e-9);
  let ex = 0, er = 0;
  for (let i = 0; i < len; i++) (ex += x[i] * x[i]), (er += ref[i] * ref[i]);
  const corr = bestV / (Math.sqrt(ex * er) || 1);
  return { ms: Math.round(((best + (Math.abs(frac) < 1 ? frac : 0)) / rate) * 1000 * 1000) / 1000, inverted: corr < 0, corr: Math.abs(corr) };
}

/* ---------------- Room decay ---------------- */

/**
 * Reverb time (T60, seconds) estimated from how fast the sound dies away
 * after it stops: the median of the decay slopes after each sharp drop.
 */
export function estimateDecay(ch: Float32Array[], rate: number) {
  const hop = Math.round(rate * 0.01);
  const n = ch[0]?.length ?? 0;
  const frames = Math.floor(n / hop);
  const raw = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (const x of ch) for (let i = f * hop; i < (f + 1) * hop; i++) s += x[i] * x[i];
    raw[f] = s / (hop * ch.length);
  }
  // Smooth over 30 ms so the noisy tail reads as a line.
  const db = raw.map((_, f) => 10 * Math.log10((raw[f] + (raw[f - 1] ?? raw[f]) + (raw[f + 1] ?? raw[f])) / 3 + 1e-20));
  const slopes: number[] = [];
  for (let f = 2; f < frames - 20; f++) {
    if (!(db[f] >= db[f - 1] && db[f] >= db[f + 1] && db[f] > -50)) continue;
    let g = f + 1, low = db[f];
    while (g < frames - 1 && db[g + 1] <= low + 2 && db[f] - db[g] < 35) {
      g++;
      low = Math.min(low, db[g]);
    }
    if (db[f] - low < 20) continue;
    let a0 = -1, b0 = -1;
    for (let i = f; i <= g; i++) {
      if (a0 < 0 && db[f] - db[i] >= 5) a0 = i;
      if (b0 < 0 && db[f] - db[i] >= 20) b0 = i;
    }
    if (a0 < 0 || b0 < 0 || b0 - a0 < 2) continue;
    slopes.push((db[a0] - db[b0]) / (((b0 - a0) * hop) / rate));
    f = g;
  }
  if (slopes.length < 3) return 0;
  return Math.round((60 / median(Float32Array.from(slopes))) * 100) / 100;
}

/**
 * A plain room: decaying noise with high frequencies dying faster, for adding
 * a matching room to dry recordings. Convolved in blocks.
 */
export function addRoom(ch: Float32Array[], rate: number, t60: number, wet: number, seed = 11) {
  const len = Math.min(Math.round(rate * Math.min(4, t60 * 1.2)), rate * 4);
  const random = rng(seed);
  const irs = ch.map(() => {
    const ir = new Float32Array(len);
    const k = Math.log(1000) / (t60 * rate);
    for (let i = 0; i < len; i++) ir[i] = (random() * 2 - 1) * Math.exp(-k * i);
    // Darken the tail.
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const c = 0.2 + 0.7 * (i / len);
      lp = c * lp + (1 - c) * ir[i];
      ir[i] = lp;
    }
    let e = 0;
    for (const v of ir) e += v * v;
    const g = 1 / Math.sqrt(e || 1);
    for (let i = 0; i < len; i++) ir[i] *= g;
    // Pre-delay of 12 ms.
    const pre = Math.round(rate * 0.012);
    const out = new Float32Array(len + pre);
    out.set(ir, pre);
    return out;
  });
  return ch.map((x, c) => {
    const wetSig = convolve(x, irs[c]);
    return x.map((s, i) => s + wet * wetSig[i]);
  });
}

/** Overlap-add FFT convolution, trimmed to the length of `x`. */
export function convolve(x: Float32Array, h: Float32Array) {
  const size = 2 ** Math.ceil(Math.log2(Math.max(h.length, 4096) * 2));
  const step = size - h.length + 1;
  const hr = new Float64Array(size), hi = new Float64Array(size);
  for (let i = 0; i < h.length; i++) hr[i] = h[i];
  fftInPlace(hr, hi);
  const out = new Float32Array(x.length);
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let s = 0; s < x.length; s += step) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < step && s + i < x.length; i++) re[i] = x[s + i];
    fftInPlace(re, im);
    for (let k = 0; k < size; k++) {
      const a = re[k] * hr[k] - im[k] * hi[k], b = re[k] * hi[k] + im[k] * hr[k];
      re[k] = a;
      im[k] = b;
    }
    fftInPlace(re, im, true);
    for (let i = 0; i < size && s + i < x.length; i++) out[s + i] += re[i] / size;
  }
  return out;
}

/* ---------------- Voice isolation ---------------- */

/** A voice model: takes 48 kHz mono and returns the voice it hears, already lined up. */
export type VoiceModel = (x48: Float32Array) => Float32Array;

/**
 * Splits voice from background without a model: a voice-band spectral mask
 * that follows harmonic, changing energy and holds back the steady floor.
 */
export function spectralVoice(x: Float32Array, rate: number) {
  const size = stftSize(rate, 0.032), hop = size / 4, bins = size / 2 + 1;
  const noise = new Float64Array(bins);
  const smooth = new Float64Array(bins);
  let started = false;
  return stftProcess(x, size, hop, (_f, re, im) => {
    for (let k = 0; k < bins; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      smooth[k] = started ? 0.8 * smooth[k] + 0.2 * p : p;
      // Minimum tracking: falls at once, rises slowly.
      noise[k] = !started ? p : smooth[k] < noise[k] ? smooth[k] : noise[k] * 1.01 + 1e-24;
    }
    started = true;
    for (let k = 0; k < bins; k++) {
      const hz = (k * rate) / size;
      const band = hz < 70 ? 0 : hz < 120 ? (hz - 70) / 50 : hz > 9000 ? Math.max(0, 1 - (hz - 9000) / 4000) : 1;
      const p = re[k] * re[k] + im[k] * im[k];
      const snr = p / (noise[k] * 4 + 1e-20);
      const g = band * (snr > 1 ? (1 - 1 / snr) ** 2 : 0);
      re[k] *= g;
      im[k] *= g;
    }
  });
}

/** Runs a voice model over a clip at any rate, returning the voice at the clip's rate. */
export function voiceWith(model: VoiceModel | undefined, x: Float32Array, rate: number) {
  if (!model) return spectralVoice(x, rate);
  const at48 = convertRate(x, rate, 48000);
  const v = model(at48);
  const back = convertRate(v, 48000, rate);
  const y = new Float32Array(x.length);
  y.set(back.subarray(0, Math.min(back.length, y.length)));
  return y;
}

/* ---------------- Helpers ---------------- */

/** Every STFT frame of `x`, kept (for modules that look at several channels at once). */

export function stftFrames(x: Float32Array, size: number, hop: number) {
  const w = sqrtHann(size);
  const n = x.length, bins = size / 2 + 1;
  const frames = Math.max(1, Math.ceil((n + size - hop) / hop));
  const re = new Float32Array(frames * bins), im = new Float32Array(frames * bins);
  const a = new Float64Array(size), b = new Float64Array(size);
  for (let f = 0; f < frames; f++) {
    const start = frameStart(f, size, hop);
    for (let i = 0; i < size; i++) {
      const j = start + i;
      a[i] = j >= 0 && j < n ? x[j] * w[i] : 0;
      b[i] = 0;
    }
    fftInPlace(a, b);
    for (let k = 0; k < bins; k++) (re[f * bins + k] = a[k]), (im[f * bins + k] = b[k]);
  }
  return { re, im, frames, bins };
}
