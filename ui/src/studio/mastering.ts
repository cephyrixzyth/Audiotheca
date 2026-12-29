/**
 * Delivery targets and mastering tools: loudness statistics (integrated,
 * range, short-term and momentary maxima, RMS, noise floor), named platform
 * targets with pass/fail checks, an offline true-peak limiter, tonal balance in
 * octave bands, and genre profiles the mastering assistant aims a master chain at.
 */
import { kWeighting, samplePeak, truePeak } from "./loudness";
import { fftInPlace, sqrtHann } from "./restoreDsp";
import { defaultEffect } from "./effects";
import type { Effect } from "./effects";

/* ---------------- Loudness statistics ---------------- */

export type LoudnessStats = {
  integrated: number;
  /** EBU Tech 3342 loudness range, in LU. */
  range: number;
  maxMomentary: number;
  maxShortTerm: number;
  peak: number;
  truePeak: number;
  /** Unweighted RMS of the whole file, in dBFS (the ACX measure). */
  rms: number;
  /** RMS of the quietest half second, in dBFS: the noise floor between words. */
  noiseFloor: number;
  /** Seconds of near-silence at the start and end (room tone). */
  head: number;
  tail: number;
  /** Mean correlation of left and right (1 mono, 0 wide, below 0 out of phase). */
  correlation: number;
  channels: number;
  duration: number;
};

function biquadRun(x: Float32Array, b: [number, number, number], a: [number, number]) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

const lufsOf = (p: number) => (p > 0 ? -0.691 + 10 * Math.log10(p) : -Infinity);
const dbOf = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

/** Mean K-weighted power over windows of `seconds`, stepping `step` seconds. */
function blockPowers(weighted: Float32Array[], rate: number, seconds: number, step: number) {
  const block = Math.max(1, Math.round(seconds * rate));
  const hop = Math.max(1, Math.round(step * rate));
  const n = weighted[0]?.length ?? 0;
  // Running sums of squares make each window O(1).
  const cum = weighted.map((w) => {
    const c = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) c[i + 1] = c[i] + w[i] * w[i];
    return c;
  });
  const out: number[] = [];
  for (let start = 0; start + block <= n || (start === 0 && n > 0); start += hop) {
    const end = Math.min(n, start + block);
    let sum = 0;
    for (const c of cum) sum += (c[end] - c[start]) / block;
    out.push(sum);
    if (end >= n) break;
  }
  return out;
}

/** K-weighted loudness (LUFS) over sliding windows of `seconds`, one value every `step` seconds. */
export function loudnessCurve(channels: Float32Array[], rate: number, seconds = 1, step = 0.25): number[] {
  const [shelf, hp] = kWeighting(rate);
  const weighted = channels.slice(0, 2).map((c) => biquadRun(biquadRun(c, shelf.b, shelf.a), hp.b, hp.a));
  return blockPowers(weighted, rate, seconds, step).map(lufsOf);
}

export function loudnessStats(channels: Float32Array[], rate: number): LoudnessStats {
  const n = channels[0]?.length ?? 0;
  const [shelf, hp] = kWeighting(rate);
  const weighted = channels.slice(0, 2).map((c) => biquadRun(biquadRun(c, shelf.b, shelf.a), hp.b, hp.a));
  const momentary = blockPowers(weighted, rate, 0.4, 0.1);
  const short = blockPowers(weighted, rate, 3, 0.1);
  const abs = momentary.filter((p) => lufsOf(p) > -70);
  const mean = (l: number[]) => l.reduce((a, b) => a + b, 0) / Math.max(1, l.length);
  let integrated = -Infinity;
  if (abs.length) {
    const rel = lufsOf(mean(abs)) - 10;
    const gated = abs.filter((p) => lufsOf(p) > rel);
    integrated = gated.length ? lufsOf(mean(gated)) : -Infinity;
  }
  // Loudness range: short-term values above -70 LUFS and above (mean - 20 LU), 10th to 95th percentile.
  const st = short.map(lufsOf).filter((v) => v > -70);
  let range = 0;
  if (st.length > 1) {
    const stAbs = short.filter((p) => lufsOf(p) > -70);
    const gate = lufsOf(mean(stAbs)) - 20;
    const kept = st.filter((v) => v > gate).sort((a, b) => a - b);
    if (kept.length > 1) range = kept[Math.min(kept.length - 1, Math.round(0.95 * (kept.length - 1)))] - kept[Math.round(0.1 * (kept.length - 1))];
  }
  let sq = 0;
  for (const c of channels) for (let i = 0; i < n; i++) sq += c[i] * c[i];
  const rms = dbOf(Math.sqrt(sq / Math.max(1, n * channels.length)));
  // Quietest half second (steps of 0.1 s), unweighted.
  const win = Math.max(1, Math.round(rate * 0.5));
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const c of channels) s += c[i] * c[i];
    cum[i + 1] = cum[i] + s / channels.length;
  }
  let floor = Infinity;
  for (let s = 0; s + win <= n; s += Math.max(1, Math.round(rate * 0.1))) floor = Math.min(floor, (cum[s + win] - cum[s]) / win);
  if (!Number.isFinite(floor)) floor = n ? cum[n] / n : 0;
  const silence = 10 ** (-50 / 20);
  let head = 0;
  while (head < n && channels.every((c) => Math.abs(c[head]) < silence)) head++;
  let tail = 0;
  while (tail < n - head && channels.every((c) => Math.abs(c[n - 1 - tail]) < silence)) tail++;
  let lr = 0, ll = 0, rr = 0;
  if (channels.length > 1) {
    const [l, r] = channels;
    for (let i = 0; i < n; i++) {
      lr += l[i] * r[i];
      ll += l[i] * l[i];
      rr += r[i] * r[i];
    }
  }
  return {
    integrated,
    range,
    maxMomentary: Math.max(-Infinity, ...momentary.map(lufsOf)),
    maxShortTerm: Math.max(-Infinity, ...short.map(lufsOf)),
    peak: samplePeak(channels),
    truePeak: truePeak(channels),
    rms,
    noiseFloor: dbOf(Math.sqrt(floor)),
    head: head / rate,
    tail: tail / rate,
    correlation: channels.length > 1 && ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : 1,
    channels: channels.length,
    duration: n / rate,
  };
}

/* ---------------- Delivery targets ---------------- */

export type TargetId =
  | "spotify" | "spotifyLoud" | "apple" | "youtube" | "amazon" | "tidal" | "deezer" | "soundcloud" | "social"
  | "podcast" | "podcastMono" | "applePodcasts" | "acx"
  | "ebu" | "atsc" | "netflix" | "games" | "gamesMobile"
  | "club" | "cd";

export type DeliveryTarget = {
  id: TargetId;
  label: string;
  group: "Streaming" | "Podcast and audiobook" | "Broadcast and film" | "Games" | "Loud masters";
  /** Integrated loudness aimed at; ACX aims at RMS instead (see `rms`). */
  lufs: number;
  /** Allowed distance from `lufs`, in LU. */
  tolerance: number;
  /** Highest true peak, dBTP (sample peak for ACX). */
  truePeak: number;
  /** Highest loudness range, LU (broadcast and film). */
  maxRange?: number;
  /** ACX: RMS window and noise floor limits. */
  rms?: [number, number];
  noiseFloor?: number;
  /** ACX: room tone at the head and tail, seconds. */
  head?: [number, number];
  tail?: [number, number];
  /** Suggested delivery format. */
  format?: { kind: "mp3" | "aac" | "opus" | "wav" | "flac"; kbps?: number; rate: number; bits?: 16 | 24; mono?: boolean };
  note: string;
};

export const DELIVERY_TARGETS: DeliveryTarget[] = [
  { id: "spotify", label: "Spotify", group: "Streaming", lufs: -14, tolerance: 1, truePeak: -1, format: { kind: "wav", rate: 44100, bits: 16 }, note: "Normal volume setting. Louder masters are turned down to -14 LUFS." },
  { id: "spotifyLoud", label: "Spotify (Loud setting)", group: "Streaming", lufs: -11, tolerance: 1, truePeak: -2, format: { kind: "wav", rate: 44100, bits: 16 }, note: "For listeners on the Loud setting; peaks need -2 dBTP." },
  { id: "apple", label: "Apple Music", group: "Streaming", lufs: -16, tolerance: 1, truePeak: -1, format: { kind: "wav", rate: 48000, bits: 24 }, note: "Sound Check plays at -16 LUFS. 24-bit masters qualify for lossless." },
  { id: "youtube", label: "YouTube", group: "Streaming", lufs: -14, tolerance: 1, truePeak: -1, format: { kind: "wav", rate: 48000, bits: 24 }, note: "Louder uploads are turned down; quieter ones are not raised." },
  { id: "amazon", label: "Amazon Music", group: "Streaming", lufs: -14, tolerance: 1, truePeak: -2, format: { kind: "wav", rate: 44100, bits: 16 }, note: "Normalises near -14 LUFS; keep peaks at -2 dBTP." },
  { id: "tidal", label: "TIDAL", group: "Streaming", lufs: -14, tolerance: 1, truePeak: -1, format: { kind: "flac", rate: 44100, bits: 24 }, note: "Album normalization near -14 LUFS." },
  { id: "deezer", label: "Deezer", group: "Streaming", lufs: -15, tolerance: 1, truePeak: -1, format: { kind: "wav", rate: 44100, bits: 16 }, note: "Normalises to about -15 LUFS." },
  { id: "soundcloud", label: "SoundCloud / Bandcamp", group: "Streaming", lufs: -14, tolerance: 2, truePeak: -1, format: { kind: "wav", rate: 44100, bits: 16 }, note: "No normalization; their own encoders clip loud peaks, so leave -1 dBTP." },
  { id: "social", label: "TikTok, Instagram, Reels", group: "Streaming", lufs: -14, tolerance: 2, truePeak: -1, format: { kind: "aac", kbps: 256, rate: 48000 }, note: "Phone speakers: keep the low end in check." },
  { id: "podcast", label: "Podcast (stereo)", group: "Podcast and audiobook", lufs: -16, tolerance: 1, truePeak: -1, format: { kind: "mp3", kbps: 128, rate: 44100 }, note: "The common podcast target." },
  { id: "podcastMono", label: "Podcast (mono)", group: "Podcast and audiobook", lufs: -19, tolerance: 1, truePeak: -1, format: { kind: "mp3", kbps: 96, rate: 44100, mono: true }, note: "Mono plays 3 LU louder per channel, so it aims at -19 LUFS." },
  { id: "applePodcasts", label: "Apple Podcasts", group: "Podcast and audiobook", lufs: -16, tolerance: 1, truePeak: -1, format: { kind: "aac", kbps: 128, rate: 44100 }, note: "Apple asks for -16 LUFS within 1 LU." },
  { id: "acx", label: "ACX / Audible audiobook", group: "Podcast and audiobook", lufs: -20, tolerance: 2.5, truePeak: -3, rms: [-23, -18], noiseFloor: -60, head: [0.5, 1], tail: [1, 5], format: { kind: "mp3", kbps: 192, rate: 44100, mono: true }, note: "RMS between -23 and -18 dB, peaks under -3 dB, noise floor under -60 dB, room tone at both ends, 192 kbps MP3." },
  { id: "ebu", label: "EBU R128 broadcast", group: "Broadcast and film", lufs: -23, tolerance: 0.5, truePeak: -1, maxRange: 20, format: { kind: "wav", rate: 48000, bits: 24 }, note: "European TV and radio." },
  { id: "atsc", label: "ATSC A/85 (US TV)", group: "Broadcast and film", lufs: -24, tolerance: 2, truePeak: -2, format: { kind: "wav", rate: 48000, bits: 24 }, note: "US broadcast (CALM Act)." },
  { id: "netflix", label: "Streaming film (Netflix)", group: "Broadcast and film", lufs: -27, tolerance: 2, truePeak: -2, format: { kind: "wav", rate: 48000, bits: 24 }, note: "Measured on dialogue there; this check uses the whole programme." },
  { id: "games", label: "Games (console and PC)", group: "Games", lufs: -23, tolerance: 2, truePeak: -1, format: { kind: "wav", rate: 48000, bits: 24 }, note: "Common console target (ASWG-R001)." },
  { id: "gamesMobile", label: "Games (mobile)", group: "Games", lufs: -18, tolerance: 2, truePeak: -1, format: { kind: "opus", kbps: 128, rate: 48000 }, note: "Phones play quieter, so mobile games aim louder." },
  { id: "club", label: "Club / DJ master", group: "Loud masters", lufs: -8, tolerance: 1.5, truePeak: -0.5, format: { kind: "wav", rate: 44100, bits: 24 }, note: "Played without normalization on club systems." },
  { id: "cd", label: "CD master", group: "Loud masters", lufs: -10, tolerance: 2, truePeak: -0.3, format: { kind: "wav", rate: 44100, bits: 16 }, note: "Red Book: 44.1 kHz 16-bit with dither." },
];

export const targetById = (id: string) => DELIVERY_TARGETS.find((t) => t.id === id);

export type Check = { label: string; ok: boolean; value: string; want: string };

const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "-∞");

/** Pass/fail lines for a measured file against a target. */
export function checkTarget(s: LoudnessStats, t: DeliveryTarget): Check[] {
  const checks: Check[] = [];
  if (t.rms) {
    checks.push({ label: "RMS level", ok: s.rms >= t.rms[0] && s.rms <= t.rms[1], value: f1(s.rms) + " dB", want: `${t.rms[0]} to ${t.rms[1]} dB` });
    checks.push({ label: "Peak", ok: dbOf(s.peak) <= t.truePeak, value: f1(dbOf(s.peak)) + " dB", want: `at most ${t.truePeak} dB` });
  } else {
    checks.push({ label: "Integrated loudness", ok: Math.abs(s.integrated - t.lufs) <= t.tolerance, value: f1(s.integrated) + " LUFS", want: `${t.lufs} ± ${t.tolerance} LUFS` });
    checks.push({ label: "True peak", ok: dbOf(s.truePeak) <= t.truePeak + 0.05, value: f1(dbOf(s.truePeak)) + " dBTP", want: `at most ${t.truePeak} dBTP` });
  }
  if (t.maxRange !== undefined) checks.push({ label: "Loudness range", ok: s.range <= t.maxRange, value: f1(s.range) + " LU", want: `at most ${t.maxRange} LU` });
  if (t.noiseFloor !== undefined) checks.push({ label: "Noise floor", ok: s.noiseFloor <= t.noiseFloor, value: f1(s.noiseFloor) + " dB", want: `at most ${t.noiseFloor} dB` });
  if (t.head) checks.push({ label: "Room tone at the start", ok: s.head >= t.head[0] - 0.05 && s.head <= t.head[1] + 0.05, value: s.head.toFixed(2) + " s", want: `${t.head[0]} to ${t.head[1]} s` });
  if (t.tail) checks.push({ label: "Room tone at the end", ok: s.tail >= t.tail[0] - 0.05 && s.tail <= t.tail[1] + 0.05, value: s.tail.toFixed(2) + " s", want: `${t.tail[0]} to ${t.tail[1]} s` });
  if (t.format?.mono && s.channels > 1 && s.correlation < 0.98) checks.push({ label: "Mono", ok: false, value: "stereo", want: "mono (one channel)" });
  if (t.id === "acx" && s.duration > 120 * 60) checks.push({ label: "Length", ok: false, value: (s.duration / 60).toFixed(0) + " min", want: "at most 120 min per file" });
  if (s.correlation < 0) checks.push({ label: "Phase", ok: false, value: s.correlation.toFixed(2), want: "above 0 (left and right not cancelling)" });
  return checks;
}

/** Gain (dB) that moves a measured file onto a target before limiting. */
export function targetGainDb(s: LoudnessStats, t: DeliveryTarget) {
  if (t.rms) return Number.isFinite(s.rms) ? (t.rms[0] + t.rms[1]) / 2 - s.rms : 0;
  return Number.isFinite(s.integrated) ? t.lufs - s.integrated : 0;
}

/* ---------------- True-peak limiter (offline) ---------------- */

const TAPS = 8;
const PHASE_KERNELS = [0.25, 0.5, 0.75].map((frac) => {
  const k = new Float64Array(TAPS * 2);
  for (let j = -TAPS + 1; j <= TAPS; j++) {
    const t = j - frac;
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    k[j + TAPS - 1] = sinc * (0.5 + 0.5 * Math.cos((Math.PI * t) / (TAPS + 1)));
  }
  return k;
});

/** Linked inter-sample peak at each sample (4x oversampled), ignoring quiet samples. */
function peakTrack(channels: Float32Array[], floor: number) {
  const n = channels[0]?.length ?? 0;
  const out = new Float32Array(n);
  for (const c of channels) {
    for (let i = 0; i < n; i++) {
      let p = Math.abs(c[i]);
      if (p >= floor || (i + 1 < n && Math.abs(c[i + 1]) >= floor)) {
        for (const k of PHASE_KERNELS) {
          let v = 0;
          for (let j = 0; j < k.length; j++) {
            const idx = i + j - TAPS + 1;
            if (idx >= 0 && idx < n) v += c[idx] * k[j];
          }
          p = Math.max(p, Math.abs(v));
        }
      }
      if (p > out[i]) out[i] = p;
    }
  }
  return out;
}

/**
 * Brickwall limiter that keeps true peaks under `ceilingDb`: a lookahead
 * gain curve (sliding minimum, release, then a smoothing ramp as long as the
 * lookahead) so the gain is already down when each peak arrives.
 */
export function truePeakLimit(channels: Float32Array[], rate: number, ceilingDb: number, gainDb = 0, releaseMs = 80, lookaheadMs = 1.5) {
  const pre = 10 ** (gainDb / 20);
  let audio = channels.map((c) => (pre === 1 ? Float32Array.from(c) : c.map((x) => x * pre)));
  const n = audio[0]?.length ?? 0;
  let reduction = 0;
  for (let pass = 0; pass < 2 && n; pass++) {
    // The second pass catches the little that overshoots after the first.
    const ceiling = 10 ** ((ceilingDb - pass * 0.1) / 20);
    const peaks = peakTrack(audio, ceiling * 0.9);
    const look = Math.max(1, Math.round((lookaheadMs / 1000) * rate));
    const need = new Float32Array(n);
    let any = false;
    for (let i = 0; i < n; i++) {
      need[i] = peaks[i] > ceiling ? ceiling / peaks[i] : 1;
      if (need[i] < 1) any = true;
    }
    if (!any) break;
    // Sliding minimum over [i, i + look].
    const min = new Float32Array(n);
    const dq: number[] = [];
    let head = 0;
    for (let i = n - 1; i >= 0; i--) {
      while (dq.length > head && need[dq[dq.length - 1]] >= need[i]) dq.pop();
      dq.push(i);
      while (dq[head] > i + look) head++;
      min[i] = need[dq[head]];
      if (head > 4096) {
        dq.splice(0, head);
        head = 0;
      }
    }
    const rel = Math.exp(-1 / ((releaseMs / 1000) * rate));
    const env = new Float32Array(n);
    let g = 1;
    for (let i = 0; i < n; i++) {
      g = min[i] < g ? min[i] : min[i] + (g - min[i]) * rel;
      env[i] = g;
    }
    // Moving average over the lookahead keeps the gain at or under the need at each peak.
    let sum = 0;
    const gain = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      sum += env[i];
      if (i >= look) sum -= env[i - look];
      gain[i] = sum / Math.min(i + 1, look);
    }
    // Each averaged sample only spans values the lookahead minimum already lowered, so peaks stay covered.
    for (let i = 0; i < n; i++) reduction = Math.max(reduction, -20 * Math.log10(gain[i]));
    audio = audio.map((c) => c.map((x, i) => x * gain[i]));
  }
  return { channels: audio, reductionDb: reduction };
}

/* ---------------- Tonal balance ---------------- */

/** Octave band centres the tonal balance is shown in. */
export const BANDS = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const BAND_LABELS = ["31", "63", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"];

/**
 * Average power per octave band (dB, mean across bands set to 0), from an
 * averaged spectrum of the mid signal. Quiet frames (more than 30 dB below the
 * loudest) are skipped so silence does not flatten the curve.
 */
export function tonalBalance(channels: Float32Array[], rate: number, normalize = true): number[] {
  const n = channels[0]?.length ?? 0;
  const size = 4096, hop = 2048;
  const w = sqrtHann(size);
  const re = new Float64Array(size), im = new Float64Array(size);
  const sum = new Float64Array(size / 2 + 1);
  const frames: { energy: number; spec: Float64Array }[] = [];
  const step = Math.max(hop, Math.floor(n / 600) * 1);
  for (let start = 0; start + size <= n; start += step) {
    let energy = 0;
    for (let i = 0; i < size; i++) {
      let v = 0;
      for (const c of channels) v += c[start + i];
      v /= channels.length;
      re[i] = v * w[i] * w[i];
      im[i] = 0;
      energy += v * v;
    }
    if (energy <= 1e-12) continue;
    fftInPlace(re, im);
    const spec = new Float64Array(size / 2 + 1);
    for (let k = 0; k <= size / 2; k++) spec[k] = re[k] * re[k] + im[k] * im[k];
    frames.push({ energy, spec });
  }
  if (!frames.length) return BANDS.map(() => (normalize ? 0 : -200));
  const loud = Math.max(...frames.map((f) => f.energy));
  for (const f of frames) if (f.energy > loud * 1e-3) for (let k = 0; k < sum.length; k++) sum[k] += f.spec[k];
  const levels = BANDS.map((centre) => {
    const lo = centre / Math.SQRT2, hi = Math.min(rate / 2, centre * Math.SQRT2);
    let p = 0;
    for (let k = Math.max(1, Math.floor((lo * size) / rate)); k <= Math.min(sum.length - 1, Math.ceil((hi * size) / rate)); k++) p += sum[k];
    return 10 * Math.log10(p + 1e-20);
  });
  if (!normalize) return levels;
  const avg = levels.reduce((a, b) => a + b, 0) / levels.length;
  return levels.map((l) => l - avg);
}

/* ---------------- Genre profiles ---------------- */

export type GenreId = "pop" | "edm" | "hiphop" | "rock" | "metal" | "rnb" | "acoustic" | "jazz" | "classical" | "ambient" | "lofi" | "speech" | "film";

export type GenreProfile = {
  id: GenreId;
  label: string;
  /** Octave-band shape (dB, mean 0) the tonal balance aims at. */
  curve: number[];
  /** Loudness the master aims at before a platform target is chosen. */
  lufs: number;
  ceiling: number;
  /** Multiband glue: ratio and how far under the band level the thresholds sit (dB). */
  ratio: number;
  glue: number;
  width: number;
  /** Exciter amount (0 none). */
  air: number;
  hpf: number;
  note: string;
};

const curve = (...v: number[]) => {
  const avg = v.reduce((a, b) => a + b, 0) / v.length;
  return v.map((x) => x - avg);
};

// Octave bands 31.5 Hz to 16 kHz.
export const GENRES: GenreProfile[] = [
  { id: "pop", label: "Pop", curve: curve(4, 9, 10, 8, 6, 4, 2, 0, -2, -7), lufs: -9, ceiling: -1, ratio: 2.5, glue: 4, width: 1.1, air: 0.15, hpf: 25, note: "Bright, forward vocals, controlled low end." },
  { id: "edm", label: "Electronic / dance", curve: curve(8, 12, 11, 7, 5, 3, 1, -1, -2, -6), lufs: -8, ceiling: -1, ratio: 3, glue: 5, width: 1.15, air: 0.2, hpf: 20, note: "Big sub and kick, loud and dense." },
  { id: "hiphop", label: "Hip-hop / trap", curve: curve(9, 12, 10, 7, 5, 3, 1, -1, -3, -8), lufs: -8.5, ceiling: -1, ratio: 2.5, glue: 4, width: 1.05, air: 0.12, hpf: 20, note: "Heavy 808s, clear vocal, mono low end." },
  { id: "rock", label: "Rock", curve: curve(2, 7, 9, 9, 7, 5, 3, 1, -2, -8), lufs: -9, ceiling: -1, ratio: 2.5, glue: 4, width: 1.1, air: 0.1, hpf: 30, note: "Strong mids for guitars, punchy drums." },
  { id: "metal", label: "Metal", curve: curve(2, 8, 9, 8, 6, 5, 4, 2, -1, -7), lufs: -8, ceiling: -1, ratio: 3, glue: 5, width: 1.1, air: 0.1, hpf: 35, note: "Tight lows, aggressive upper mids." },
  { id: "rnb", label: "R&B / soul", curve: curve(5, 10, 10, 8, 6, 4, 2, 0, -2, -7), lufs: -10, ceiling: -1, ratio: 2, glue: 3, width: 1.1, air: 0.15, hpf: 25, note: "Warm and smooth with silky highs." },
  { id: "acoustic", label: "Acoustic / folk", curve: curve(0, 5, 8, 8, 7, 5, 3, 1, -1, -6), lufs: -12, ceiling: -1, ratio: 1.8, glue: 2, width: 1.05, air: 0.12, hpf: 35, note: "Natural, open dynamics." },
  { id: "jazz", label: "Jazz", curve: curve(1, 6, 9, 8, 7, 5, 3, 0, -2, -8), lufs: -14, ceiling: -1, ratio: 1.5, glue: 2, width: 1, air: 0.05, hpf: 25, note: "Keeps the dynamics, gentle top end." },
  { id: "classical", label: "Classical / orchestral", curve: curve(0, 5, 8, 8, 7, 5, 3, 0, -3, -9), lufs: -18, ceiling: -1, ratio: 1.2, glue: 1, width: 1, air: 0, hpf: 20, note: "Barely compressed; loudness range matters more than level." },
  { id: "ambient", label: "Ambient / cinematic", curve: curve(4, 8, 9, 8, 6, 4, 2, 0, -2, -6), lufs: -16, ceiling: -1, ratio: 1.5, glue: 2, width: 1.2, air: 0.1, hpf: 20, note: "Wide and spacious, soft transients." },
  { id: "lofi", label: "Lo-fi", curve: curve(3, 8, 10, 9, 7, 4, 1, -2, -6, -14), lufs: -12, ceiling: -1, ratio: 2, glue: 3, width: 1, air: 0, hpf: 30, note: "Rolled-off highs, warm mids." },
  { id: "speech", label: "Podcast / speech", curve: curve(-12, -2, 6, 8, 8, 7, 6, 4, 0, -8), lufs: -16, ceiling: -1, ratio: 2.5, glue: 4, width: 1, air: 0.1, hpf: 80, note: "Clear voice, no rumble, steady level." },
  { id: "film", label: "Film / TV mix", curve: curve(3, 7, 8, 8, 7, 5, 3, 1, -2, -7), lufs: -24, ceiling: -2, ratio: 1.5, glue: 2, width: 1, air: 0, hpf: 20, note: "Wide dynamics for broadcast and streaming film." },
];
export const genreById = (id: string) => GENRES.find((g) => g.id === id);

export type MasterPlan = {
  inserts: Effect[];
  /** What the plan changed, one line each. */
  notes: string[];
  /** Tonal difference target minus mix, per band (dB). */
  difference: number[];
};

const clampN = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const r1 = (x: number) => Math.round(x * 10) / 10;

/**
 * A master chain (EQ, multiband glue, exciter, width, limiter) that moves a mix
 * toward a tonal target. `intensity` scales every move (0 to 1.5).
 */
export function planMaster(mix: number[], stats: LoudnessStats, genre: GenreProfile, target: number[], intensity: number, newId: () => string, lufs = genre.lufs, ceiling = genre.ceiling): MasterPlan {
  const diff = target.map((t, i) => (t - mix[i]) * intensity);
  const notes: string[] = [];
  const eq = defaultEffect("eq", newId());
  eq.params.hpf = genre.hpf;
  eq.params.lowFreq = 110;
  eq.params.lowGain = r1(clampN((diff[1] + diff[2]) / 2, -6, 6));
  eq.params.highFreq = 9000;
  eq.params.highGain = r1(clampN((diff[8] + diff[9]) / 2, -6, 6));
  // The mid bell goes where the mix is furthest off, between 250 Hz and 4 kHz.
  let worst = 3;
  for (let i = 3; i <= 7; i++) if (Math.abs(diff[i]) > Math.abs(diff[worst])) worst = i;
  eq.params.midFreq = BANDS[worst];
  eq.params.midGain = r1(clampN(diff[worst], -6, 6));
  eq.params.midQ = 0.8;
  notes.push(`EQ: low shelf ${sign(eq.params.lowGain)} dB, ${BAND_LABELS[worst]} Hz ${sign(eq.params.midGain)} dB, high shelf ${sign(eq.params.highGain)} dB, high-pass at ${genre.hpf} Hz.`);
  const mb = defaultEffect("multiband", newId());
  const glue = genre.glue * clampN(intensity, 0, 1.5);
  // Thresholds sit under the mix's short-term level so the bands only catch loud moments.
  const level = Number.isFinite(stats.maxShortTerm) ? stats.maxShortTerm : -18;
  mb.params.lowThreshold = r1(clampN(level - glue - 2, -60, 0));
  mb.params.midThreshold = r1(clampN(level - glue, -60, 0));
  mb.params.highThreshold = r1(clampN(level - glue - 3, -60, 0));
  mb.params.ratio = genre.ratio;
  mb.params.attack = genre.id === "classical" || genre.id === "jazz" ? 0.03 : 0.015;
  mb.params.release = 0.2;
  notes.push(`Multiband glue: ${genre.ratio}:1, thresholds about ${r1(glue)} dB under the loudest passages.`);
  const inserts: Effect[] = [eq, mb];
  if (genre.air > 0) {
    const ex = defaultEffect("exciter", newId());
    ex.params.frequency = 7000;
    ex.params.amount = r1(clampN(genre.air * intensity, 0, 0.5) * 100) / 100;
    inserts.push(ex);
    notes.push(`Exciter adds air above 7 kHz (${Math.round(ex.params.amount * 100)}%).`);
  }
  const width = stats.correlation < 0.2 ? 1 : genre.width;
  if (width !== 1) {
    const w = defaultEffect("width", newId());
    w.params.width = width;
    inserts.push(w);
    notes.push(`Stereo width ${Math.round(width * 100)}%.`);
  } else if (stats.correlation < 0.2) notes.push("The mix is already very wide (correlation " + stats.correlation.toFixed(2) + "), so width is left alone.");
  const lim = defaultEffect("limiter", newId());
  lim.params.ceiling = ceiling;
  lim.params.input = r1(clampN(Number.isFinite(stats.integrated) ? lufs - stats.integrated : 0, 0, 24));
  lim.params.release = 0.08;
  inserts.push(lim);
  notes.push(`Limiter: ceiling ${ceiling} dB, input gain set for about ${lufs} LUFS.`);
  return { inserts, notes, difference: diff };
}

const sign = (x: number) => (x > 0 ? "+" : "") + x.toFixed(1);
