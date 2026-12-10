/** Peak level per time bin in three frequency bands, for colouring deck waveforms. */
export type BandPeaks = { rate: number; low: Float32Array; mid: Float32Array; high: Float32Array };

/** Bins per second of audio. Enough detail for a zoomed deck waveform without holding every sample. */
export const BAND_RATE = 150;
const MAX_BINS = 600_000;
const LOW_HZ = 250;
const HIGH_HZ = 2500;

/**
 * Splits the mono sum of the channels with two one-pole filters (below 250 Hz, 250 Hz to 2.5 kHz,
 * above 2.5 kHz) and keeps the loudest absolute sample of each band in every bin.
 */
export function bandPeaks(channels: Float32Array[], sampleRate: number, rate = BAND_RATE): BandPeaks {
  const length = channels[0]?.length ?? 0;
  const bins = Math.max(1, Math.min(MAX_BINS, Math.ceil(length / sampleRate * rate)));
  const width = length / bins;
  const low = new Float32Array(bins);
  const mid = new Float32Array(bins);
  const high = new Float32Array(bins);
  const a1 = 1 - Math.exp(-2 * Math.PI * LOW_HZ / sampleRate);
  const a2 = 1 - Math.exp(-2 * Math.PI * HIGH_HZ / sampleRate);
  const scale = 1 / Math.max(1, channels.length);
  let lp1 = 0;
  let lp2 = 0;
  for (let bin = 0; bin < bins; bin++) {
    const end = Math.min(length, Math.floor((bin + 1) * width));
    let l = 0, m = 0, h = 0;
    for (let i = Math.floor(bin * width); i < end; i++) {
      let x = 0;
      for (const channel of channels) x += channel[i];
      x *= scale;
      lp1 += a1 * (x - lp1);
      lp2 += a2 * (x - lp2);
      const lo = Math.abs(lp1), mi = Math.abs(lp2 - lp1), hi = Math.abs(x - lp2);
      if (lo > l) l = lo;
      if (mi > m) m = mi;
      if (hi > h) h = hi;
    }
    low[bin] = l;
    mid[bin] = m;
    high[bin] = h;
  }
  return { rate: bins / (length / sampleRate || 1), low, mid, high };
}
