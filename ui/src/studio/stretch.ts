/**
 * Time-stretching and pitch-shifting for audio clips.
 *
 * Stretching uses WSOLA (waveform-similarity overlap-add): Hann-windowed
 * frames are laid down at a fixed output hop, and each frame is taken from
 * near its nominal input position at the offset that best continues the
 * previous frame, which keeps pitch and avoids phasing. Pitch-shifting
 * stretches by the pitch ratio and then resamples back to length.
 * All channels share one alignment so the stereo image stays intact.
 */

export type StretchOptions = {
  /** Playback speed: 2 plays twice as fast (half the length). */
  speed: number;
  /** Pitch change in semitones, independent of speed. */
  semitones: number;
};

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;

/** Output length in seconds for a stretch. */
export const stretchedLength = (seconds: number, speed: number) => seconds / speed;

/** Changes length by `factor` (output length = input length × factor) without changing pitch. */
export function wsola(channels: Float32Array[], sampleRate: number, factor: number): Float32Array[] {
  const input = channels[0];
  const inLength = input.length;
  const outLength = Math.max(1, Math.round(inLength * factor));
  if (Math.abs(factor - 1) < 1e-6) return channels.map((c) => c.slice());
  const frame = Math.max(256, 2 * Math.round((sampleRate * 0.046) / 2));
  const hop = frame / 2;
  const tolerance = Math.round(frame / 4);
  const window = new Float32Array(frame);
  for (let i = 0; i < frame; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frame);
  // A mono guide signal for the similarity search.
  const guide = new Float32Array(inLength);
  for (const c of channels) for (let i = 0; i < inLength; i++) guide[i] += c[i] / channels.length;
  const out = channels.map(() => new Float32Array(outLength + frame));
  const norm = new Float32Array(outLength + frame);
  const step = 4;
  let prevStart = 0;
  for (let outPos = 0, k = 0; outPos < outLength; outPos += hop, k++) {
    const nominal = Math.round(outPos / factor);
    let best = nominal;
    if (k > 0) {
      // The natural continuation of the previous frame, shifted by one hop.
      const natural = prevStart + hop;
      let bestScore = -Infinity;
      const lo = Math.max(0, nominal - tolerance),
        hi = Math.min(inLength - frame, nominal + tolerance);
      for (let cand = lo; cand <= hi; cand += step) {
        let score = 0;
        for (let i = 0; i < frame; i += step * 2) {
          const a = natural + i < inLength ? guide[natural + i] : 0;
          score += a * guide[cand + i];
        }
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      // Refine around the coarse best.
      const fine = best;
      for (let cand = Math.max(lo, fine - step + 1); cand <= Math.min(hi, fine + step - 1); cand++) {
        let score = 0;
        for (let i = 0; i < frame; i += 2) {
          const a = natural + i < inLength ? guide[natural + i] : 0;
          score += a * guide[cand + i];
        }
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
    }
    best = Math.max(0, Math.min(best, Math.max(0, inLength - 1)));
    for (let ch = 0; ch < channels.length; ch++) {
      const src = channels[ch],
        dst = out[ch];
      for (let i = 0; i < frame; i++) {
        const j = best + i;
        if (j >= inLength) break;
        dst[outPos + i] += src[j] * window[i];
      }
    }
    for (let i = 0; i < frame; i++) norm[outPos + i] += window[i];
    prevStart = best;
  }
  return out.map((c) => {
    const r = new Float32Array(outLength);
    for (let i = 0; i < outLength; i++) r[i] = norm[i] > 1e-3 ? c[i] / norm[i] : c[i];
    return r;
  });
}

/** Resamples to a new length with cubic (Catmull-Rom) interpolation. */
export function resample(data: Float32Array, length: number): Float32Array {
  const out = new Float32Array(Math.max(1, length));
  const n = data.length;
  if (!n) return out;
  const ratio = n / out.length;
  const at = (i: number) => data[Math.min(n - 1, Math.max(0, i))];
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio;
    const j = Math.floor(x),
      t = x - j;
    const p0 = at(j - 1),
      p1 = at(j),
      p2 = at(j + 1),
      p3 = at(j + 2);
    out[i] = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  }
  return out;
}

/** Applies speed and pitch to audio channels. */
export function stretchAudio(channels: Float32Array[], sampleRate: number, o: StretchOptions): Float32Array[] {
  const speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, o.speed));
  const ratio = 2 ** (Math.max(-24, Math.min(24, o.semitones)) / 12);
  const outLength = Math.max(1, Math.round(channels[0].length / speed));
  if (Math.abs(speed - 1) < 1e-6 && Math.abs(ratio - 1) < 1e-6) return channels.map((c) => c.slice());
  // Stretch to outLength × ratio, then resampling by 1/ratio raises the pitch by ratio.
  const stretched = wsola(channels, sampleRate, (outLength * ratio) / channels[0].length);
  return Math.abs(ratio - 1) < 1e-6 ? stretched.map((c) => (c.length === outLength ? c : resample(c, outLength))) : stretched.map((c) => resample(c, outLength));
}
