/** ITU-R BS.1770 loudness, sample peak and true peak, plus normalisation gain. */

type Biquad = { b: [number, number, number]; a: [number, number] };

export function kWeighting(rate: number): [Biquad, Biquad] {
  let f0 = 1681.974450955533;
  const G = 3.999843853973347;
  let Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / rate);
  const Vh = 10 ** (G / 20);
  const Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf: Biquad = {
    b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0],
    a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0],
  };
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / rate);
  a0 = 1 + K / Q + K * K;
  const highpass: Biquad = { b: [1, -2, 1], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
  return [shelf, highpass];
}

function filter(x: Float32Array, f: Biquad): Float32Array {
  const y = new Float32Array(x.length);
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  const [b0, b1, b2] = f.b,
    [a1, a2] = f.a;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

/** Integrated loudness in LUFS (-Infinity for silence). */
export function integratedLoudness(channels: Float32Array[], rate: number): number {
  const [shelf, hp] = kWeighting(rate);
  const weighted = channels.map((c) => filter(filter(c, shelf), hp));
  const block = Math.round(0.4 * rate),
    step = Math.round(0.1 * rate);
  const n = channels[0]?.length ?? 0;
  if (n < block) {
    if (!n) return -Infinity;
  }
  const powers: number[] = [];
  for (let start = 0; start + block <= Math.max(n, block); start += step) {
    let sum = 0;
    for (const w of weighted) {
      let s = 0;
      const end = Math.min(n, start + block);
      for (let i = start; i < end; i++) s += w[i] * w[i];
      sum += s / block;
    }
    powers.push(sum);
    if (start + block >= n) break;
  }
  const lufs = (p: number) => -0.691 + 10 * Math.log10(p);
  const absolute = powers.filter((p) => p > 0 && lufs(p) > -70);
  if (!absolute.length) return -Infinity;
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
  const relative = lufs(mean(absolute)) - 10;
  const gated = absolute.filter((p) => lufs(p) > relative);
  return gated.length ? lufs(mean(gated)) : -Infinity;
}

export function samplePeak(channels: Float32Array[]) {
  let peak = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  return peak;
}

/** 4x oversampled peak (windowed-sinc interpolation), checked near the loud samples. */
export function truePeak(channels: Float32Array[]) {
  const taps = 12;
  const phases = [0.25, 0.5, 0.75].map((frac) => {
    const k: number[] = [];
    for (let j = -taps + 1; j <= taps; j++) {
      const t = j - frac;
      const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      const w = 0.5 + 0.5 * Math.cos((Math.PI * t) / (taps + 1));
      k.push(sinc * w);
    }
    return k;
  });
  const sp = samplePeak(channels);
  let peak = sp;
  const floor = sp * 0.5;
  for (const c of channels) {
    for (let i = 0; i + 1 < c.length; i++) {
      if (Math.abs(c[i]) < floor && Math.abs(c[i + 1]) < floor) continue;
      for (const k of phases) {
        let v = 0;
        for (let j = 0; j < k.length; j++) {
          const idx = i + j - taps + 1;
          if (idx >= 0 && idx < c.length) v += c[idx] * k[j];
        }
        peak = Math.max(peak, Math.abs(v));
      }
    }
  }
  return peak;
}

export type LoudnessReport = { lufs: number; peak: number; truePeak: number };
export const dbfs = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

export function analyse(channels: Float32Array[], rate: number): LoudnessReport {
  return { lufs: integratedLoudness(channels, rate), peak: samplePeak(channels), truePeak: truePeak(channels) };
}

export type Normalize = { mode: "off" } | { mode: "peak"; target: number } | { mode: "lufs"; target: number };

/** Gain (linear) that brings a mix to its target; LUFS targets never push true peak above -1 dBTP. */
export function normalizeGain(r: LoudnessReport, n: Normalize): number {
  if (n.mode === "off") return 1;
  if (n.mode === "peak") return r.peak > 0 ? 10 ** (n.target / 20) / r.peak : 1;
  if (!Number.isFinite(r.lufs)) return 1;
  const gain = 10 ** ((n.target - r.lufs) / 20);
  const ceiling = 10 ** (-1 / 20);
  return r.truePeak * gain > ceiling ? ceiling / r.truePeak : gain;
}

export function applyGain(channels: Float32Array[], gain: number) {
  if (gain === 1) return channels;
  return channels.map((c) => c.map((x) => x * gain));
}
