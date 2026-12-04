const LEVEL = 0.032;
const LEAD_SECONDS = 0.18;
const SIGNAL_SECONDS = 0.09;
const SEARCH_SECONDS = 4;

export type LoopbackMeasurement = {
  offsetSamples: number;
  offsetMs: number;
  gainDb: number;
  correlation: number;
  polarity: "normal" | "inverted";
  clippedSamples: number;
};

function reference(rate: number) {
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) {
    throw new RangeError("Choose a sample rate from 8 to 192 kHz.");
  }
  const start = Math.round(LEAD_SECONDS * rate);
  const frames = Math.round(SIGNAL_SECONDS * rate);
  const sweepRate = (3000 - 170) / SIGNAL_SECONDS;
  const signal = Float32Array.from({ length: frames }, (_, i) => {
    const fraction = i / frames;
    const t = i / rate;
    const phase = 2 * Math.PI * (170 * t + 0.5 * sweepRate * t * t);
    return Math.sin(phase) * Math.sin(Math.PI * fraction) ** 2 * LEVEL;
  });
  return { start, signal };
}

export function makeLoopbackProbe(sampleRate: number) {
  const { start, signal } = reference(sampleRate);
  const samples = new Float32Array(Math.ceil(sampleRate * 0.65));
  samples.set(signal, start);
  return samples;
}

/** Locate the line-test signal inside the first seconds of a captured channel. */
export function measureLoopback(capture: Float32Array, sampleRate: number): LoopbackMeasurement | null {
  const { start, signal } = reference(sampleRate);
  const searchEnd = Math.min(Math.floor(SEARCH_SECONDS * sampleRate), capture.length) - signal.length;
  if (searchEnd < 0) return null;

  function compare(offset: number, stride: number) {
    let signalPower = 0;
    let capturePower = 0;
    let dot = 0;
    for (let i = 0; i < signal.length; i += stride) {
      const a = signal[i];
      const b = capture[offset + i];
      signalPower += a * a;
      capturePower += b * b;
      dot += a * b;
    }
    const denominator = Math.sqrt(signalPower * capturePower);
    return {
      correlation: denominator > 1e-12 ? dot / denominator : 0,
      gain: dot / signalPower,
      rms: Math.sqrt(capturePower / Math.ceil(signal.length / stride)),
    };
  }

  let bestOffset = 0;
  let best = { correlation: 0, gain: 0, rms: 0 };
  const step = Math.max(1, Math.floor(sampleRate / 12000));
  for (let offset = 0; offset <= searchEnd; offset += step) {
    const candidate = compare(offset, step);
    if (Math.abs(candidate.correlation) > Math.abs(best.correlation)) {
      best = candidate;
      bestOffset = offset;
    }
  }
  const begin = Math.max(0, bestOffset - step);
  const end = Math.min(searchEnd, bestOffset + step);
  best = { correlation: 0, gain: 0, rms: 0 };
  for (let offset = begin; offset <= end; offset++) {
    const candidate = compare(offset, 1);
    if (Math.abs(candidate.correlation) > Math.abs(best.correlation)) {
      best = candidate;
      bestOffset = offset;
    }
  }
  if (Math.abs(best.correlation) < 0.72 || best.rms < 0.0001) return null;

  let clippedSamples = 0;
  for (let i = bestOffset; i < bestOffset + signal.length; i++) {
    if (Math.abs(capture[i]) >= 0.999) clippedSamples++;
  }
  const offsetSamples = bestOffset - start;
  return {
    offsetSamples,
    offsetMs: offsetSamples / sampleRate * 1000,
    gainDb: 20 * Math.log10(Math.abs(best.gain)),
    correlation: Math.abs(best.correlation),
    polarity: best.gain < 0 ? "inverted" : "normal",
    clippedSamples,
  };
}
