/**
 * Tempo and first-beat detection for DJ decks. Works on an onset envelope:
 * the rectified rise in log energy of the differentiated signal.
 */

export type Beatgrid = { bpm: number; firstBeat: number };

const FPS = 100; // onset frames per second

export function onsetEnvelope(channels: readonly Float32Array[], sampleRate: number, maxSeconds = 120): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate / FPS));
  const total = Math.min(channels[0]?.length ?? 0, Math.round(maxSeconds * sampleRate));
  const frames = Math.floor(total / hop);
  const energy = new Float32Array(frames);
  let previous = 0;
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0;
    for (let i = frame * hop, end = i + hop; i < end; i++) {
      let x = 0;
      for (const channel of channels) x += channel[i];
      const delta = x - previous;
      previous = x;
      sum += delta * delta;
    }
    energy[frame] = Math.log(1e-9 + sum / hop);
  }
  const onset = new Float32Array(frames);
  for (let frame = 1; frame < frames; frame++) onset[frame] = Math.max(0, energy[frame] - energy[frame - 1]);
  // Remove the slow trend so loud sections do not dominate.
  let mean = 0;
  for (const value of onset) mean += value;
  mean /= Math.max(1, frames);
  for (let frame = 0; frame < frames; frame++) onset[frame] = Math.max(0, onset[frame] - mean);
  return onset;
}

function sampleAt(values: Float32Array, x: number) {
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= values.length) return 0;
  const t = x - i;
  return values[i] * (1 - t) + values[i + 1] * t;
}

function periodScore(onset: Float32Array, period: number) {
  let score = 0;
  for (let i = 0; i < onset.length; i++) {
    const value = onset[i];
    if (!value) continue;
    score += value * (sampleAt(onset, i + period) + 0.5 * sampleAt(onset, i + 2 * period) + 0.25 * sampleAt(onset, i + 4 * period));
  }
  return score;
}

/** Estimates the tempo (between `min` and `max` BPM) and the time of the first beat, or null without a steady pulse. */
export function detectBeatgrid(channels: readonly Float32Array[], sampleRate: number, min = 70, max = 180): Beatgrid | null {
  const onset = onsetEnvelope(channels, sampleRate);
  if (onset.length < FPS * 4) return null;
  let level = 0;
  for (const value of onset) level = Math.max(level, value);
  // Steady tones and pads only show rounding noise in the envelope. Real attacks rise far above it.
  if (level < 0.25) return null;
  let best = 0;
  let bestScore = -1;
  const score = (bpm: number) => {
    // A gentle preference for common dance tempos settles half and double ambiguity.
    const bias = Math.exp(-0.5 * (Math.log2(bpm / 125) / 0.6) ** 2);
    return periodScore(onset, (60 * FPS) / bpm) * (0.7 + 0.3 * bias);
  };
  for (let bpm = min; bpm <= max; bpm += 0.5) {
    const value = score(bpm);
    if (value > bestScore) [best, bestScore] = [bpm, value];
  }
  if (bestScore <= 0) return null;
  for (let bpm = best - 0.5; bpm <= best + 0.5; bpm += 0.02) {
    const value = score(bpm);
    if (value > bestScore) [best, bestScore] = [bpm, value];
  }
  // A strong pulse at half the period means the faster tempo.
  if (best * 2 <= max && periodScore(onset, (30 * FPS) / best) > 0.8 * periodScore(onset, (60 * FPS) / best)) best *= 2;
  let period = (60 * FPS) / best;
  let phase = 0;
  let phaseScore = -1;
  for (let p = 0; p < period; p += 0.25) {
    let value = 0;
    for (let x = p; x < onset.length; x += period) value += sampleAt(onset, x) + 0.5 * (sampleAt(onset, x - 1) + sampleAt(onset, x + 1));
    if (value > phaseScore) [phase, phaseScore] = [p, value];
  }
  // Refine with a straight-line fit through the onset peak nearest each predicted beat.
  const beats: number[] = [];
  const times: number[] = [];
  for (let k = 0; phase + k * period < onset.length; k++) {
    const centre = phase + k * period;
    let at = -1;
    let peak = level * 0.3;
    const from = Math.max(1, Math.round(centre - period / 4));
    const to = Math.min(onset.length - 2, Math.round(centre + period / 4));
    for (let i = from; i <= to; i++) {
      if (onset[i] > peak && onset[i] >= onset[i - 1] && onset[i] >= onset[i + 1]) [at, peak] = [i, onset[i]];
    }
    if (at >= 0) {
      beats.push(k);
      times.push(at);
    }
  }
  // Without at least eight clear beats there is no steady pulse to grid.
  if (beats.length < 8) return null;
  {
    const n = beats.length;
    const meanBeat = beats.reduce((a, b) => a + b, 0) / n;
    const meanTime = times.reduce((a, b) => a + b, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (beats[i] - meanBeat) * (times[i] - meanTime);
      den += (beats[i] - meanBeat) ** 2;
    }
    const fitted = num / den;
    if (Math.abs(fitted - period) < period * 0.02) {
      period = fitted;
      phase = meanTime - fitted * meanBeat;
    }
  }
  while (phase < 0) phase += period;
  while (phase >= period) phase -= period;
  const bpm = Math.round(((60 * FPS) / period) * 100) / 100;
  return { bpm, firstBeat: Math.max(0, phase / FPS - 0.5 / FPS) };
}
