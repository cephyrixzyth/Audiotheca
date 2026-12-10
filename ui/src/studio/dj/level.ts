import { clamp, toDb } from "../model";

/** Loudness the auto trim aims for, as an RMS level in dBFS. */
export const AUTO_LEVEL_TARGET_DB = -12;

/**
 * A trim in dB that brings a track's RMS level to the target. Silent passages are
 * left out so intros and breaks do not pull the estimate down, and a boost never
 * lifts the track's peak above full scale.
 */
export function autoTrim(channels: readonly Float32Array[], target = AUTO_LEVEL_TARGET_DB): number {
  const length = channels[0]?.length ?? 0;
  const block = 1024;
  let energy = 0;
  let counted = 0;
  let peak = 0;
  for (let start = 0; start < length; start += block) {
    let sum = 0;
    let frames = 0;
    for (let i = start; i < Math.min(length, start + block); i += 2) {
      for (const channel of channels) {
        const sample = channel[i];
        sum += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
      frames += channels.length;
    }
    // Skip blocks quieter than -50 dBFS.
    if (frames && sum / frames > 1e-5) {
      energy += sum;
      counted += frames;
    }
  }
  if (!counted || peak <= 0) return 0;
  const gain = target - toDb(Math.sqrt(energy / counted));
  const headroom = -toDb(peak);
  return Math.round(clamp(Math.min(gain, Math.max(0, headroom)), -12, 9) * 10) / 10;
}
