/**
 * Formant shifting one STFT frame at a time: the spectral envelope (a
 * cepstrally smoothed log magnitude) is stretched by `factor` while the fine
 * structure (the harmonics, so the pitch) stays where it is.
 */
import { fftInPlace, sqrtHann } from "./restoreDsp";

const LIFTER = 28;
let re = new Float64Array(0), im = new Float64Array(0), cr = new Float64Array(0), ci = new Float64Array(0), env = new Float64Array(0);
let out = new Float32Array(0);

/**
 * Takes `size` input samples (unwindowed) and returns the windowed,
 * shifted frame ready to overlap-add at 75% overlap (already scaled).
 */
export function formantFrame(frame: Float32Array, factor: number): Float32Array {
  const size = frame.length;
  if (re.length !== size) {
    re = new Float64Array(size);
    im = new Float64Array(size);
    cr = new Float64Array(size);
    ci = new Float64Array(size);
    env = new Float64Array(size / 2 + 1);
    out = new Float32Array(size);
  }
  const w = sqrtHann(size);
  for (let i = 0; i < size; i++) {
    re[i] = frame[i] * w[i];
    im[i] = 0;
  }
  fftInPlace(re, im);
  const half = size / 2;
  if (Math.abs(factor - 1) > 1e-4) {
    // Real cepstrum of the log magnitude, keep the low quefrencies, back to a smooth log envelope.
    for (let k = 0; k < size; k++) {
      cr[k] = Math.log(Math.hypot(re[k], im[k]) + 1e-9);
      ci[k] = 0;
    }
    fftInPlace(cr, ci, true);
    for (let k = 0; k < size; k++) {
      const keep = k <= LIFTER || k >= size - LIFTER;
      cr[k] = keep ? cr[k] / size : 0;
      ci[k] = 0;
    }
    fftInPlace(cr, ci);
    for (let k = 0; k <= half; k++) env[k] = cr[k];
    for (let k = 0; k <= half; k++) {
      // The new envelope at bin k is the old one at k / factor.
      const src = k / factor;
      const j = Math.floor(src), t = src - j;
      const target = j >= half ? env[half] - 6 : env[j] + (env[Math.min(half, j + 1)] - env[j]) * t;
      const g = Math.min(20, Math.max(0.02, Math.exp(target - env[k])));
      re[k] *= g;
      im[k] *= g;
    }
    for (let k = 1; k < half; k++) {
      re[size - k] = re[k];
      im[size - k] = -im[k];
    }
    im[0] = 0;
    im[half] = 0;
  }
  fftInPlace(re, im, true);
  // sqrt-Hann analysis and synthesis at 75% overlap sum to 2.
  for (let i = 0; i < size; i++) out[i] = ((re[i] / size) * w[i]) / 2;
  return out;
}
