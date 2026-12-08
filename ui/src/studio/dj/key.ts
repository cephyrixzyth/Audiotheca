/**
 * Musical key estimation for DJ decks: a chromagram from short-time spectra,
 * matched against major and minor key profiles. Pure functions on sample arrays.
 */

export type MusicalKey = { tonic: number; mode: "major" | "minor" };
export type KeyEstimate = MusicalKey & { confidence: number };

const NAMES = ["C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
// Krumhansl-Kessler probe-tone profiles, tonic first.
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const FRAME = 8192;
const TARGET_RATE = 11025;

function fft(re: Float64Array, im: Float64Array) {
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
        const cos = Math.cos(step * k);
        const sin = Math.sin(step * k);
        const a = start + k;
        const b = a + size / 2;
        const tr = re[b] * cos - im[b] * sin;
        const ti = re[b] * sin + im[b] * cos;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

function correlation(a: readonly number[], b: readonly number[]) {
  const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const ma = mean(a);
  const mb = mean(b);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Pitch-class energy, C first, from up to `maxSeconds` of audio starting a little into the track. */
export function chroma(channels: readonly Float32Array[], sampleRate: number, maxSeconds = 120): number[] {
  const factor = Math.max(1, Math.floor(sampleRate / TARGET_RATE));
  const rate = sampleRate / factor;
  const length = channels[0]?.length ?? 0;
  const skip = Math.min(Math.floor(length * 0.1), Math.floor(30 * sampleRate));
  const usable = Math.min(length - skip, Math.floor(maxSeconds * sampleRate));
  const count = Math.floor(usable / factor);
  const mono = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    for (let j = 0; j < factor; j++) for (const channel of channels) sum += channel[skip + i * factor + j];
    mono[i] = sum / (factor * channels.length);
  }
  const bins = new Int8Array(FRAME / 2).fill(-1);
  const weights = new Float32Array(FRAME / 2);
  for (let bin = 1; bin < FRAME / 2; bin++) {
    const frequency = (bin * rate) / FRAME;
    if (frequency < 55 || frequency > 2000) continue;
    const midi = 69 + 12 * Math.log2(frequency / 440);
    const nearest = Math.round(midi);
    // Favour bins close to a semitone centre.
    weights[bin] = Math.cos(Math.min(1, Math.abs(midi - nearest) * 2) * Math.PI / 2) ** 2;
    bins[bin] = ((nearest % 12) + 12) % 12;
  }
  const window = Float64Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));
  const result = new Array<number>(12).fill(0);
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  for (let start = 0; start + FRAME <= mono.length; start += FRAME) {
    for (let i = 0; i < FRAME; i++) {
      re[i] = mono[start + i] * window[i];
      im[i] = 0;
    }
    fft(re, im);
    const frame = new Array<number>(12).fill(0);
    let total = 0;
    for (let bin = 1; bin < FRAME / 2; bin++) {
      if (bins[bin] < 0) continue;
      const magnitude = Math.sqrt(Math.hypot(re[bin], im[bin])) * weights[bin];
      frame[bins[bin]] += magnitude;
      total += magnitude;
    }
    // Normalise each frame so quiet passages count as much as loud ones.
    if (total > 1e-6) for (let pc = 0; pc < 12; pc++) result[pc] += frame[pc] / total;
  }
  return result;
}

/** The most likely key, or null when the audio has no clear tonal centre. */
export function detectKey(channels: readonly Float32Array[], sampleRate: number): KeyEstimate | null {
  const profile = chroma(channels, sampleRate);
  if (profile.reduce((sum, value) => sum + value, 0) <= 0) return null;
  const scores: KeyEstimate[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = profile.map((_, pc) => profile[(pc + tonic) % 12]);
    scores.push({ tonic, mode: "major", confidence: correlation(rotated, MAJOR) });
    scores.push({ tonic, mode: "minor", confidence: correlation(rotated, MINOR) });
  }
  scores.sort((a, b) => b.confidence - a.confidence);
  return scores[0].confidence >= 0.5 ? scores[0] : null;
}

/** The key heard after a playback rate change without key lock. */
export function shiftKey(key: MusicalKey, rate: number): MusicalKey {
  const semitones = Math.round(12 * Math.log2(rate));
  return { tonic: (((key.tonic + semitones) % 12) + 12) % 12, mode: key.mode };
}

export function keyName(key: MusicalKey) {
  return NAMES[key.tonic] + (key.mode === "minor" ? "m" : "");
}

/** Camelot wheel position, for example 8B for C major and 8A for A minor. */
export function camelot(key: MusicalKey): { number: number; letter: "A" | "B" } {
  const major = key.mode === "major" ? key.tonic : (key.tonic + 3) % 12;
  return { number: (((major * 7) % 12) + 7) % 12 + 1, letter: key.mode === "major" ? "B" : "A" };
}

export function camelotName(key: MusicalKey) {
  const code = camelot(key);
  return `${code.number}${code.letter}`;
}

/** Same key, a neighbour on the wheel, or its relative major or minor. */
export function harmonicMatch(a: MusicalKey, b: MusicalKey): boolean {
  const x = camelot(a);
  const y = camelot(b);
  if (x.number === y.number) return true;
  const distance = Math.min((x.number - y.number + 12) % 12, (y.number - x.number + 12) % 12);
  return x.letter === y.letter && distance === 1;
}
