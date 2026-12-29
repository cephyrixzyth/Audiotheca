/**
 * The neural voice model used by dialogue isolation and voice enhance: a
 * small recurrent noise suppressor compiled to WebAssembly. It is loaded on
 * first use only, inside the restoration worker.
 */
import type { VoiceModel } from "./restoreTools";

let loading: Promise<VoiceModel | undefined> | null = null;

type Rnn = { frameSize: number; createDenoiseState(): { processFrame(frame: Float32Array): number; destroy(): void } };

/** Runs `x` (48 kHz) through a fresh model state, unscaled and not yet lined up. */
function pass(rnn: Rnn, x: Float32Array) {
  const state = rnn.createDenoiseState();
  const size = rnn.frameSize;
  const out = new Float32Array(x.length + size * 4);
  const frame = new Float32Array(size);
  try {
    for (let i = 0; i < out.length; i += size) {
      for (let j = 0; j < size; j++) frame[j] = (x[i + j] ?? 0) * 32768;
      state.processFrame(frame);
      for (let j = 0; j < size && i + j < out.length; j++) out[i + j] = frame[j] / 32768;
    }
  } finally {
    state.destroy();
  }
  return out;
}

/** The model's delay in samples, measured once on a click train. */
function measureDelay(rnn: Rnn) {
  const n = 48000 * 2;
  const x = new Float32Array(n);
  let next = 0, seed = 7;
  for (let i = 0; i < n; i++) {
    if (i >= next) {
      x[i] = 0.8;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      next = i + 300 + (seed % 200);
    }
  }
  for (let i = n - 1; i > 0; i--) x[i] = 0.5 * (x[i] + x[i - 1]);
  const y = pass(rnn, x);
  let best = 0, top = -Infinity;
  for (let lag = 0; lag < 2400; lag++) {
    let c = 0;
    for (let i = 24000; i < 72000; i++) c += x[i] * y[i + lag];
    if (c > top) (top = c), (best = lag);
  }
  return best;
}

export function loadVoiceModel(): Promise<VoiceModel | undefined> {
  if (!loading)
    loading = (async () => {
      try {
        const { Rnnoise } = await import("@shiguredo/rnnoise-wasm");
        const rnn = (await Rnnoise.load()) as unknown as Rnn;
        const delay = measureDelay(rnn);
        return (x48: Float32Array) => {
          const y = pass(rnn, x48);
          return y.slice(delay, delay + x48.length);
        };
      } catch {
        return undefined;
      }
    })();
  return loading;
}
