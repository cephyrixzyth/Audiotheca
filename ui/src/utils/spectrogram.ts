/**
 * Short-time Fourier transform for drawing a spectrogram: Hann-windowed
 * frames, magnitudes in dB, mapped onto a log-frequency axis.
 */

/** In-place radix-2 FFT. `re` and `im` must have the same power-of-two length. */
export function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const step = (-2 * Math.PI) / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < size / 2; k++) {
        const angle = step * k;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        const a = start + k;
        const b = a + size / 2;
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

export interface Spectrogram {
  /** dB values, column-major: columns × rows, row 0 is the lowest frequency. */
  db: Float32Array;
  columns: number;
  rows: number;
  /** Frequency (Hz) at the centre of each row. */
  frequencies: number[];
  /** Seconds covered by the whole picture. */
  seconds: number;
  /** Floor and peak dB, for colouring and labels. */
  floor: number;
  peak: number;
}

/** Row centre frequencies spaced evenly on a log scale from `low` to the Nyquist frequency. */
export function logFrequencies(rows: number, sampleRate: number, low = 30): number[] {
  const high = sampleRate / 2;
  return Array.from({ length: rows }, (_, i) => low * (high / low) ** ((i + 0.5) / rows));
}

/** Mixes channels to mono. */
export function mono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const c of channels) for (let i = 0; i < out.length; i++) out[i] += c[i] / channels.length;
  return out;
}

export function computeSpectrogram(
  samples: Float32Array,
  sampleRate: number,
  options: { columns?: number; rows?: number; fftSize?: number; range?: number } = {},
): Spectrogram {
  const fftSize = options.fftSize ?? 2048;
  const columns = Math.max(1, options.columns ?? 400);
  const rows = Math.max(8, options.rows ?? 128);
  const range = options.range ?? 90;
  const window = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (fftSize - 1));
  const frequencies = logFrequencies(rows, sampleRate);
  const binHz = sampleRate / fftSize;
  // Each row averages the FFT bins between its edges (at least one bin).
  const edges = frequencies.map((f, i) => {
    const below = i === 0 ? f / Math.sqrt(frequencies[1] / f) : Math.sqrt(frequencies[i - 1] * f);
    const above = i === rows - 1 ? sampleRate / 2 : Math.sqrt(frequencies[i + 1] * f);
    const from = Math.max(1, Math.floor(below / binHz));
    return [from, Math.max(from + 1, Math.min(fftSize / 2, Math.ceil(above / binHz)))] as const;
  });
  const db = new Float32Array(columns * rows);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const hop = samples.length > fftSize ? (samples.length - fftSize) / Math.max(1, columns - 1) : 0;
  let peak = -Infinity;
  const scale = 2 / fftSize;
  for (let c = 0; c < columns; c++) {
    const start = Math.round(c * hop);
    for (let i = 0; i < fftSize; i++) {
      re[i] = (samples[start + i] ?? 0) * window[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let r = 0; r < rows; r++) {
      const [from, to] = edges[r];
      let power = 0;
      for (let b = from; b < to; b++) power += (re[b] * scale) ** 2 + (im[b] * scale) ** 2;
      const value = 10 * Math.log10(power / (to - from) + 1e-20);
      db[c * rows + r] = value;
      if (value > peak) peak = value;
    }
  }
  if (!Number.isFinite(peak)) peak = 0;
  return { db, columns, rows, frequencies, seconds: samples.length / sampleRate, floor: peak - range, peak };
}

/** Row and column with the most energy: where the sound "lives". */
export function loudestPoint(s: Spectrogram): { frequency: number; seconds: number } {
  let best = 0;
  for (let i = 1; i < s.db.length; i++) if (s.db[i] > s.db[best]) best = i;
  const column = Math.floor(best / s.rows);
  return { frequency: s.frequencies[best % s.rows], seconds: ((column + 0.5) / s.columns) * s.seconds };
}

export function formatHz(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)} kHz` : `${Math.round(hz)} Hz`;
}
