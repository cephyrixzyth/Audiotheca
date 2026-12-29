/**
 * Web Audio builds for the newer inserts: dynamic EQ, spectral ducking,
 * convolution with impulse responses, guitar amp, cabinet and pedals, wah,
 * tape, vocoder, and the worklet-based pitch, harmonizer, widener, formant
 * and reverse effects. `createEffect` in dsp.ts hands each one its kit.
 */
import type { Effect } from "./effects";
import type { Target } from "./dsp";
import { ampModelWeights, levelMatchGain } from "./nam";
import type { AmpModel } from "./nam";

const db = (v: number) => 10 ** (v / 20);

export type FxEnv = {
  /** Decoded audio for a session source (impulse responses). */
  buffer?: (id: string) => AudioBuffer | undefined;
  /** The Studio worklets are loaded on this context. */
  worklets?: boolean;
  /** A neural amp model kept in the session. */
  model?: (id: string) => AmpModel | undefined;
};

export type Kit = {
  ctx: BaseAudioContext;
  input: GainNode;
  wet: GainNode;
  key: GainNode | null;
  env: FxEnv;
  make: <N extends AudioNode>(n: N) => N;
  mixer: () => { direct: GainNode; wet: GainNode };
  start: (n: AudioScheduledSourceNode) => void;
};

export type Built = {
  targets: (key: string, value: number) => Target[];
  apply?: (e: Effect, tempo: number) => void;
};

export const PITCH_PROCESSOR = "audiotheca-studio-pitch";
export const FORMANT_PROCESSOR = "audiotheca-studio-formant";
export const REVERSE_PROCESSOR = "audiotheca-studio-reverse";
export const FREEZE_PROCESSOR = "audiotheca-studio-freeze";
export const CYCLE_PROCESSOR = "audiotheca-studio-cycles";
export const NAM_PROCESSOR = "audiotheca-studio-nam";

/** Formant frequencies (Hz), gains (dB) and widths for a, e, i, o, u (adult voice). */
export const VOWELS: [number, number, number][][] = [
  [[800, 0, 80], [1150, -4, 90], [2900, -20, 120], [3900, -36, 130], [4950, -60, 140]],
  [[400, 0, 60], [1600, -24, 80], [2700, -30, 120], [3300, -35, 150], [4950, -60, 200]],
  [[250, 0, 60], [1750, -30, 90], [2600, -16, 100], [3050, -22, 120], [3340, -28, 120]],
  [[450, 0, 70], [800, -9, 80], [2830, -16, 100], [3500, -28, 130], [4950, -55, 135]],
  [[325, 0, 50], [700, -12, 60], [2530, -30, 170], [3500, -40, 180], [4950, -64, 200]],
];

/** The formants of a vowel position between 0 (a) and 4 (u), interpolated. */
export function vowelFormants(vowel: number): [number, number, number][] {
  const v = Math.max(0, Math.min(4, vowel));
  const i = Math.min(3, Math.floor(v));
  const f = v - i;
  return VOWELS[i].map(([fa, ga, wa], j) => {
    const [fb, gb, wb] = VOWELS[i + 1][j];
    return [fa * (fb / fa) ** f, ga + (gb - ga) * f, wa + (wb - wa) * f];
  });
}

export const MAX_DISPERSER_STAGES = 64;

/** Allpass frequencies for a spring: spread around the chirp so the echo smears into a rising zip. */
export function springAllpasses(chirp: number, count = 12) {
  return Array.from({ length: count }, (_, i) => chirp * (0.55 + (0.9 * i) / Math.max(1, count - 1)));
}

const ABS = (() => {
  const curve = new Float32Array(4097);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.abs((i / (curve.length - 1)) * 2 - 1);
  return curve;
})();

/** Gain change in dB from a detector envelope scaled so 1/8 of the range is the threshold; signed range. */
export function dynamicCurve(rangeDb: number, points = 2049) {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const r = Math.abs((i / (points - 1)) * 2 - 1) * 8;
    const over = r > 1 ? 20 * Math.log10(r) : 0;
    curve[i] = Math.sign(rangeDb) * Math.min(Math.abs(rangeDb), over * 0.75);
  }
  return curve;
}

/** Linear gain of a compressor (soft knee) from the same scaled envelope. */
export function compressionCurve(ratio: number, kneeDb: number, points = 4097) {
  const curve = new Float32Array(points);
  const slope = 1 / Math.max(1, ratio) - 1;
  for (let i = 0; i < points; i++) {
    const r = Math.abs((i / (points - 1)) * 2 - 1) * 8;
    const over = r > 0 ? 20 * Math.log10(r) : -120;
    let gr = 0;
    if (kneeDb > 0 && Math.abs(over) <= kneeDb / 2) gr = (slope * (over + kneeDb / 2) ** 2) / (2 * kneeDb);
    else if (over > 0) gr = slope * over;
    curve[i] = 10 ** (gr / 20);
  }
  return curve;
}

/** Envelope detector: rectify, smooth, scale so the threshold lands at 1/8 of the shaper's range. */
function detector(k: Kit, from: AudioNode, filter?: BiquadFilterNode) {
  const rect = k.make(new WaveShaperNode(k.ctx, { curve: ABS }));
  const smooth = k.make(new BiquadFilterNode(k.ctx, { type: "lowpass", Q: 0.5, frequency: 20 }));
  const scale = k.make(k.ctx.createGain());
  (filter ? from.connect(filter) : from).connect(rect).connect(smooth).connect(scale);
  return { smooth, scale };
}
const speedHz = (s: number) => 1 / (2 * Math.PI * Math.max(0.002, s));

/** Sidechain compressor: the key's level sets the gain on this track's signal. */
export function sidechainCompressor(k: Kit, key: AudioNode): Built {
  const vca = k.make(k.ctx.createGain());
  vca.gain.value = 0;
  const makeup = k.make(k.ctx.createGain());
  k.input.connect(vca).connect(makeup).connect(k.wet);
  const d = detector(k, key);
  const shaper = k.make(new WaveShaperNode(k.ctx));
  d.scale.connect(shaper).connect(vca.gain);
  let shape = "";
  return {
    targets: (name, value) => {
      if (name === "threshold") return [{ param: d.scale.gain, value: 0.125 / db(value) }];
      if (name === "makeup") return [{ param: makeup.gain, value: db(value) }];
      return [];
    },
    apply: (e) => {
      d.smooth.frequency.value = speedHz(Math.max(e.params.attack ?? 0.01, (e.params.release ?? 0.2) * 0.5));
      const next = e.params.ratio + ":" + e.params.knee;
      if (next !== shape) {
        shape = next;
        shaper.curve = compressionCurve(e.params.ratio, e.params.knee);
      }
    },
  };
}

/* ---------------- Synthetic impulse responses ---------------- */

function rand(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x80000000 - 1;
  };
}

/** Decay (s), brightness at the start and end (one-pole coefficient), build-up (s), per space. */
const SPACES = [
  null,
  { decay: 0.6, bright: 0.85, dark: 0.35, build: 0.002, early: 6 },
  { decay: 2.4, bright: 0.7, dark: 0.15, build: 0.03, early: 4 },
  { decay: 1.8, bright: 0.95, dark: 0.6, build: 0.001, early: 0 },
  { decay: 2.2, bright: 0.8, dark: 0.4, build: 0.004, early: 0 },
  { decay: 1.3, bright: 0.75, dark: 0.3, build: 0.01, early: 5 },
  { decay: 5.5, bright: 0.55, dark: 0.08, build: 0.06, early: 3 },
];

/** A stereo impulse response for one of the built-in spaces. */
export function spaceImpulse(ctx: BaseAudioContext, space: number, size: number, seed = 7) {
  const spec = SPACES[space] ?? SPACES[1]!;
  const rate = ctx.sampleRate;
  const decay = spec.decay * size;
  const length = Math.max(1, Math.round(rate * Math.min(12, decay * 1.2)));
  const buffer = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const r = rand(seed * 31 + ch * 977 + space);
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      const a = spec.bright + (spec.dark - spec.bright) * Math.min(1, t / decay);
      lp += a * (r() - lp);
      data[i] = lp * Math.exp((-6.9 * t) / decay) * Math.min(1, t / Math.max(1e-4, spec.build));
    }
    // Early reflections: a few distinct taps in the first 40 ms.
    for (let e = 0; e < spec.early; e++) {
      const at = Math.round(rate * (0.004 + 0.035 * Math.abs(r())) * size);
      if (at < length) data[at] += 0.6 * r();
    }
    if (space === 4) {
      // Spring: dispersive "boing" chirps that repeat as the wave travels the spring.
      for (let i = 0; i < length; i++) {
        const t = i / rate;
        data[i] += 0.25 * Math.sin(2 * Math.PI * (300 + 2400 * ((t * 12) % 1)) * t) * Math.exp((-6.9 * t) / decay);
      }
    }
  }
  return buffer;
}

/** Applies IR start trim, stretch and reverse to a buffer. */
export function shapeImpulse(ctx: BaseAudioContext, src: AudioBuffer, start: number, size: number, reverse: boolean) {
  const rate = ctx.sampleRate;
  const from = Math.min(src.length - 1, Math.round(start * src.sampleRate));
  const ratio = (src.sampleRate / rate) / size;
  const length = Math.max(1, Math.min(rate * 15, Math.floor((src.length - from) / ratio)));
  const channels = Math.min(2, src.numberOfChannels);
  const out = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = src.getChannelData(Math.min(ch, channels - 1));
    const o = out.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const x = from + i * ratio;
      const j = Math.floor(x), t = x - j;
      o[i] = (data[j] ?? 0) + ((data[j + 1] ?? 0) - (data[j] ?? 0)) * t;
    }
    if (reverse) o.reverse();
  }
  return out;
}

/* ---------------- Amp and pedal curves ---------------- */

/** Amp model transfer curves; `drive` in dB pushes the input into them. */
export function ampCurve(model: number, driveDb: number, points = 4097) {
  const k = db(driveDb);
  const curve = new Float32Array(points);
  const f = (x: number) => {
    const v = x * k;
    switch (model) {
      case 0: return Math.tanh(v * 0.5) * 1.6;
      case 1: return v > 0 ? Math.tanh(v) : Math.tanh(v * 0.7) * 1.1;
      case 2: return Math.tanh(Math.tanh(v) * 2.2);
      case 3: return (2 / Math.PI) * Math.atan(Math.tanh(v * 1.5) * 6);
      case 4: return 0.5 * Math.tanh(v) + 0.5 * Math.max(-1, Math.min(1, v * 0.3));
      default: {
        const c = Math.max(-1.5, Math.min(1.5, v));
        return c - (c * c * c) / 6.75 + 0.05 * c * c;
      }
    }
  };
  let peak = 1e-9;
  for (let i = 0; i < points; i++) {
    curve[i] = f((i / (points - 1)) * 2 - 1);
    peak = Math.max(peak, Math.abs(curve[i]));
  }
  for (let i = 0; i < points; i++) curve[i] /= peak;
  return curve;
}

export function pedalCurve(kind: number, driveDb: number, points = 4097) {
  const k = db(driveDb);
  const curve = new Float32Array(points);
  let peak = 1e-9;
  for (let i = 0; i < points; i++) {
    const x = ((i / (points - 1)) * 2 - 1) * k;
    let y: number;
    if (kind === 0) y = Math.tanh(x + 0.1 * x * x) ;
    else if (kind === 1) y = Math.max(-1, Math.min(1, Math.tanh(x * 2) * 1.2));
    else if (kind === 2) y = x > 0 ? 1 - Math.exp(-x * 2) : -(1 - Math.exp(x * 1.2));
    else if (kind === 3) y = Math.tanh(Math.abs(x) * 2) * 2 - 1;
    else y = Math.round(Math.tanh(x) * 8) / 8;
    curve[i] = y;
    peak = Math.max(peak, Math.abs(y));
  }
  for (let i = 0; i < points; i++) curve[i] /= peak;
  return curve;
}

type CabFilter = [BiquadFilterType, number, number, number];
/** Each cabinet as filters: [type, frequency, Q, gain]. Highs and lows are cut twice for a steep slope. */
export const CABINETS: CabFilter[][] = [
  [["highpass", 90, 0.7, 0], ["lowpass", 5500, 0.7, 0], ["lowpass", 7000, 0.7, 0], ["peaking", 2500, 1, 4], ["peaking", 120, 1, 2]],
  [["highpass", 80, 0.7, 0], ["lowpass", 5000, 0.7, 0], ["lowpass", 6500, 0.7, 0], ["peaking", 2200, 1, 3], ["peaking", 400, 1, -2]],
  [["highpass", 70, 0.8, 0], ["lowpass", 4800, 0.8, 0], ["lowpass", 6000, 0.7, 0], ["peaking", 110, 1.2, 4], ["peaking", 2000, 1, 4], ["peaking", 600, 1, -3]],
  [["highpass", 40, 0.7, 0], ["lowpass", 3500, 0.7, 0], ["lowpass", 4500, 0.7, 0], ["peaking", 80, 1, 3]],
  [["highpass", 45, 0.7, 0], ["lowpass", 5000, 0.7, 0], ["lowpass", 6500, 0.7, 0], ["peaking", 120, 1, 3], ["peaking", 2500, 1, 2]],
  [["highpass", 300, 0.9, 0], ["highpass", 250, 0.7, 0], ["lowpass", 3500, 0.9, 0], ["lowpass", 4000, 0.7, 0], ["peaking", 1200, 1.5, 5]],
  [["highpass", 400, 0.9, 0], ["highpass", 350, 0.7, 0], ["lowpass", 3200, 0.9, 0], ["lowpass", 3400, 0.7, 0], ["peaking", 1800, 1.2, 4]],
  [["highpass", 600, 0.9, 0], ["highpass", 500, 0.7, 0], ["lowpass", 4000, 1, 0], ["peaking", 1500, 2, 8]],
  [["highpass", 500, 0.8, 0], ["highpass", 400, 0.7, 0], ["lowpass", 9000, 0.7, 0], ["peaking", 4000, 1, 3]],
  [["highpass", 180, 0.8, 0], ["lowpass", 7000, 0.7, 0], ["peaking", 2500, 1, 3]],
];

const CHORDS = [[1], [1, 1.5], [1, 2], [1, 1.26, 1.5], [1, 1.189, 1.5]];
export const VOCODER_BANDS = 16;

function noiseBuffer(ctx: BaseAudioContext, seconds = 2) {
  const b = ctx.createBuffer(1, Math.round(ctx.sampleRate * seconds), ctx.sampleRate);
  const r = rand(99);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = r();
  return b;
}

function worklet(k: Kit, name: string): AudioWorkletNode | null {
  if (!k.env.worklets || typeof AudioWorkletNode === "undefined") return null;
  try {
    return k.make(new AudioWorkletNode(k.ctx, name, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit" }));
  } catch {
    return null;
  }
}
const ratioParam = (n: AudioWorkletNode | null) => n?.parameters.get("ratio");

export function buildExtra(k: Kit, effect: Effect): Built | null {
  const { ctx, input, make } = k;
  const mixTargets = (m: { direct: GainNode; wet: GainNode }, key: string, value: number): Target[] | null =>
    key === "mix" ? [{ param: m.wet.gain, value }, { param: m.direct.gain, value: 1 - value }] : null;
  switch (effect.type) {
    case "dyneq": {
      const from = k.key ?? input;
      let at: AudioNode = input;
      const bands = [1, 2, 3].map(() => {
        const peak = make(new BiquadFilterNode(ctx, { type: "peaking" }));
        at = at.connect(peak);
        const bp = make(new BiquadFilterNode(ctx, { type: "bandpass" }));
        const d = detector(k, from, bp);
        const shaper = make(new WaveShaperNode(ctx));
        d.scale.connect(shaper).connect(peak.gain);
        return { peak, bp, d, shaper, range: NaN };
      });
      at.connect(k.wet);
      return {
        targets: (key, value) => {
          const m = /^b([123])(Freq|Q|Gain|Threshold)$/.exec(key);
          if (!m) return [];
          const b = bands[Number(m[1]) - 1];
          if (m[2] === "Freq") return [{ param: b.peak.frequency, value }, { param: b.bp.frequency, value }];
          if (m[2] === "Q") return [{ param: b.peak.Q, value }, { param: b.bp.Q, value }];
          if (m[2] === "Gain") return [{ param: b.peak.gain, value }];
          return [{ param: b.d.scale.gain, value: 0.125 / db(value) }];
        },
        apply: (e) => {
          bands.forEach((b, i) => {
            b.d.smooth.frequency.value = speedHz(e.params.speed);
            const range = e.params[`b${i + 1}Range`] ?? 0;
            if (range !== b.range) {
              b.range = range;
              b.shaper.curve = dynamicCurve(range);
            }
          });
        },
      };
    }
    case "ducker": {
      let at: AudioNode = input;
      const bands = Array.from({ length: 8 }, () => {
        const peak = make(new BiquadFilterNode(ctx, { type: "peaking", Q: 1.4 }));
        at = at.connect(peak);
        if (!k.key) return { peak, bp: null, d: null, shaper: null };
        const bp = make(new BiquadFilterNode(ctx, { type: "bandpass", Q: 1.4 }));
        const d = detector(k, k.key, bp);
        const shaper = make(new WaveShaperNode(ctx));
        d.scale.connect(shaper).connect(peak.gain);
        return { peak, bp, d, shaper };
      });
      at.connect(k.wet);
      let amount = NaN;
      return {
        targets: (key, value) => (key === "threshold" ? bands.flatMap((b) => (b.d ? [{ param: b.d.scale.gain, value: 0.125 / db(value) }] : [])) : []),
        apply: (e) => {
          const lo = e.params.low, hi = Math.max(lo * 2, e.params.high);
          bands.forEach((b, i) => {
            const f = lo * (hi / lo) ** (i / (bands.length - 1));
            b.peak.frequency.value = f;
            if (b.bp) b.bp.frequency.value = f;
            if (b.d) b.d.smooth.frequency.value = speedHz(e.params.speed);
          });
          if (e.params.amount !== amount) {
            amount = e.params.amount;
            const curve = dynamicCurve(-amount);
            for (const b of bands) if (b.shaper) b.shaper.curve = curve;
          }
        },
      };
    }
    case "convolver": {
      const m = k.mixer();
      const pre = make(new DelayNode(ctx, { maxDelayTime: 1 }));
      const conv = make(new ConvolverNode(ctx, { disableNormalization: false }));
      const lo = make(new BiquadFilterNode(ctx, { type: "highpass", Q: Math.SQRT1_2 }));
      const hi = make(new BiquadFilterNode(ctx, { type: "lowpass", Q: Math.SQRT1_2 }));
      input.connect(pre).connect(conv).connect(lo).connect(hi).connect(m.wet);
      let built = "";
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "predelay") return [{ param: pre.delayTime, value }];
          if (key === "lowCut") return [{ param: lo.frequency, value }];
          if (key === "highCut") return [{ param: hi.frequency, value }];
          return [];
        },
        apply: (e) => {
          const user = Math.round(e.params.space) === 0 && e.ir ? k.env.buffer?.(e.ir) : undefined;
          const next = [e.params.space, e.params.size, e.params.start, e.params.reverse, user ? e.ir : ""].join(":");
          if (next === built) return;
          built = next;
          const base = user ?? spaceImpulse(ctx, Math.max(1, Math.round(e.params.space)), 1, 7);
          conv.buffer = shapeImpulse(ctx, base, user ? e.params.start : 0, user ? e.params.size : e.params.size, e.params.reverse >= 0.5);
        },
      };
    }
    case "amp": {
      const pre = make(ctx.createGain());
      const tight = make(new BiquadFilterNode(ctx, { type: "highpass", Q: 0.7 }));
      const shaper = make(new WaveShaperNode(ctx, { oversample: "4x" }));
      const bass = make(new BiquadFilterNode(ctx, { type: "lowshelf", frequency: 120 }));
      const mid = make(new BiquadFilterNode(ctx, { type: "peaking", frequency: 650, Q: 0.7 }));
      const treble = make(new BiquadFilterNode(ctx, { type: "highshelf", frequency: 3200 }));
      const presence = make(new BiquadFilterNode(ctx, { type: "highshelf", frequency: 6500 }));
      const fizz = make(new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.7 }));
      const master = make(ctx.createGain());
      input.connect(pre).connect(tight).connect(shaper).connect(bass).connect(mid).connect(treble).connect(presence).connect(fizz).connect(master).connect(k.wet);
      let shape = "";
      return {
        targets: (key, value) => {
          if (key === "bass") return [{ param: bass.gain, value }];
          if (key === "mid") return [{ param: mid.gain, value }];
          if (key === "treble") return [{ param: treble.gain, value }];
          if (key === "presence") return [{ param: presence.gain, value }];
          if (key === "master") return [{ param: master.gain, value: db(value) }];
          return [];
        },
        apply: (e) => {
          const model = Math.round(e.params.model);
          tight.frequency.value = [60, 80, 100, 120, 30, 70][model] ?? 80;
          fizz.frequency.value = [12000, 9000, 8000, 7000, 5000, 7500][model] ?? 9000;
          const next = model + ":" + e.params.gain;
          if (next !== shape) {
            shape = next;
            shaper.curve = ampCurve(model, e.params.gain);
          }
        },
      };
    }
    case "cabinet": {
      const filters = Array.from({ length: 6 }, () => make(new BiquadFilterNode(ctx, { type: "allpass" })));
      const micLp = make(new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.7 }));
      const filtered = make(ctx.createGain());
      let at: AudioNode = input;
      for (const f of filters) at = at.connect(f);
      at.connect(micLp).connect(filtered);
      const conv = make(new ConvolverNode(ctx, { disableNormalization: false }));
      const convGain = make(ctx.createGain());
      input.connect(conv).connect(convGain);
      const room = make(new DelayNode(ctx, { maxDelayTime: 0.05 }));
      const roomGain = make(ctx.createGain());
      const out = make(ctx.createGain());
      filtered.connect(out);
      convGain.connect(out);
      out.connect(room).connect(roomGain).connect(out);
      const post = make(ctx.createGain());
      out.connect(post).connect(k.wet);
      let ir = "";
      return {
        targets: (key, value) => {
          if (key === "mic") return [{ param: micLp.frequency, value: 16000 * (1 - 0.65 * value) }];
          if (key === "distance") return [{ param: room.delayTime, value: 0.001 + value * 0.012 }, { param: roomGain.gain, value: value * 0.35 }];
          if (key === "output") return [{ param: post.gain, value: db(value) }];
          return [];
        },
        apply: (e) => {
          const model = Math.round(e.params.model);
          const user = model === 10 && e.ir ? k.env.buffer?.(e.ir) : undefined;
          filtered.gain.value = user ? 0 : 1;
          convGain.gain.value = user ? 1 : 0;
          if (user && ir !== e.ir) {
            ir = e.ir!;
            conv.buffer = shapeImpulse(ctx, user, 0, 1, false);
          }
          const spec = CABINETS[Math.min(model, CABINETS.length - 1)];
          filters.forEach((f, i) => {
            const s = spec[i];
            f.type = s ? s[0] : "allpass";
            f.frequency.value = s ? s[1] : 1000;
            f.Q.value = s ? s[2] : 0.7;
            f.gain.value = s ? s[3] : 0;
          });
        },
      };
    }
    case "pedal": {
      const m = k.mixer();
      const hump = make(new BiquadFilterNode(ctx, { type: "peaking", frequency: 720, Q: 0.8 }));
      const shaper = make(new WaveShaperNode(ctx, { oversample: "4x" }));
      const dc = make(new BiquadFilterNode(ctx, { type: "highpass", frequency: 30, Q: 0.7 }));
      const tone = make(new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.7 }));
      const level = make(ctx.createGain());
      input.connect(hump).connect(shaper).connect(dc).connect(tone).connect(level).connect(m.wet);
      let shape = "";
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "tone") return [{ param: tone.frequency, value }];
          if (key === "level") return [{ param: level.gain, value: db(value) }];
          return [];
        },
        apply: (e) => {
          const kind = Math.round(e.params.kind);
          hump.gain.value = [6, 3, 0, 2, 0][kind] ?? 0;
          const next = kind + ":" + e.params.drive;
          if (next !== shape) {
            shape = next;
            shaper.curve = pedalCurve(kind, e.params.drive);
          }
        },
      };
    }
    case "wah": {
      const m = k.mixer();
      const bp = make(new BiquadFilterNode(ctx, { type: "bandpass" }));
      const body = make(ctx.createGain());
      body.gain.value = 0.15;
      input.connect(bp).connect(m.wet);
      input.connect(body).connect(m.wet);
      const d = detector(k, input);
      d.smooth.frequency.value = 12;
      const envAmount = make(ctx.createGain());
      d.scale.connect(envAmount).connect(bp.frequency);
      const lfo = make(new OscillatorNode(ctx, { type: "sine" }));
      const lfoAmount = make(ctx.createGain());
      lfo.connect(lfoAmount).connect(bp.frequency);
      k.start(lfo);
      let mode = 0;
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "position") return mode === 0 ? [{ param: bp.frequency, value: 350 * 6.29 ** value }] : [];
          if (key === "sensitivity") return [{ param: envAmount.gain, value: mode === 1 ? value * 6000 : 0 }];
          if (key === "rate") return [{ param: lfo.frequency, value }];
          if (key === "resonance") return [{ param: bp.Q, value }];
          return [];
        },
        apply: (e) => {
          mode = Math.round(e.params.mode);
          d.scale.gain.value = 1;
          lfoAmount.gain.value = mode === 2 ? 800 : 0;
          if (mode !== 0) bp.frequency.value = mode === 2 ? 1100 : 380;
        },
      };
    }
    case "tape": {
      const m = k.mixer();
      const drive = make(new WaveShaperNode(ctx, { oversample: "2x" }));
      const bump = make(new BiquadFilterNode(ctx, { type: "peaking", frequency: 80, Q: 1 }));
      const tone = make(new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.6 }));
      const line = make(new DelayNode(ctx, { maxDelayTime: 0.05, delayTime: 0.008 }));
      const wow = make(new OscillatorNode(ctx, { type: "sine", frequency: 0.55 }));
      const flutter = make(new OscillatorNode(ctx, { type: "sine", frequency: 9 }));
      const wowDepth = make(ctx.createGain()), flutterDepth = make(ctx.createGain());
      wow.connect(wowDepth).connect(line.delayTime);
      flutter.connect(flutterDepth).connect(line.delayTime);
      k.start(wow);
      k.start(flutter);
      input.connect(drive).connect(bump).connect(tone).connect(line).connect(m.wet);
      const hiss = make(new AudioBufferSourceNode(ctx, { buffer: noiseBuffer(ctx), loop: true }));
      const hissHp = make(new BiquadFilterNode(ctx, { type: "highpass", frequency: 2500 }));
      const hissGain = make(ctx.createGain());
      hiss.connect(hissHp).connect(hissGain).connect(m.wet);
      k.start(hiss);
      let shape = NaN;
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "wow") return [{ param: wowDepth.gain, value: value * 0.0025 }];
          if (key === "flutter") return [{ param: flutterDepth.gain, value: value * 0.0003 }];
          if (key === "bump") return [{ param: bump.gain, value }];
          if (key === "tone") return [{ param: tone.frequency, value }];
          if (key === "hiss") return [{ param: hissGain.gain, value: value * 0.012 }];
          return [];
        },
        apply: (e) => {
          if (e.params.drive === shape) return;
          shape = e.params.drive;
          const kd = db(shape);
          const c = new Float32Array(2049);
          for (let i = 0; i < c.length; i++) {
            const x = (i / (c.length - 1)) * 2 - 1;
            c[i] = Math.tanh(kd * x) / Math.tanh(kd);
          }
          drive.curve = c;
        },
      };
    }
    case "vocoder": {
      const m = k.mixer();
      const carrier = make(ctx.createGain());
      const synth = make(ctx.createGain()), noise = make(ctx.createGain()), side = make(ctx.createGain());
      synth.connect(carrier);
      noise.connect(carrier);
      side.connect(carrier);
      k.key?.connect(side);
      const oscs = [0, 1, 2].map(() => {
        const o = make(new OscillatorNode(ctx, { type: "sawtooth" }));
        const g = make(ctx.createGain());
        o.connect(g).connect(synth);
        k.start(o);
        return { o, g };
      });
      const hiss = make(new AudioBufferSourceNode(ctx, { buffer: noiseBuffer(ctx), loop: true }));
      hiss.connect(noise);
      k.start(hiss);
      const out = make(ctx.createGain());
      out.connect(m.wet);
      const bands = Array.from({ length: VOCODER_BANDS }, (_, i) => {
        const f = 100 * 80 ** (i / (VOCODER_BANDS - 1));
        const mod = make(new BiquadFilterNode(ctx, { type: "bandpass", frequency: f, Q: 7 }));
        const d = detector(k, input, mod);
        d.scale.gain.value = 6;
        const vca = make(ctx.createGain());
        vca.gain.value = 0;
        d.scale.connect(vca.gain);
        const car = make(new BiquadFilterNode(ctx, { type: "bandpass", frequency: f, Q: 7 }));
        carrier.connect(car).connect(vca).connect(out);
        return { f, d, car };
      });
      let pitch = 110;
      let chord = 0;
      const tune = () => oscs.map((x, i) => ({ param: x.o.frequency, value: pitch * (CHORDS[chord][i] ?? 1) }));
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "output") return [{ param: out.gain, value: db(value) * 2 }];
          if (key === "pitch") {
            pitch = value;
            return tune();
          }
          return [];
        },
        apply: (e) => {
          // With no sidechain track chosen, a sidechain carrier falls back to the built-in synth.
          const c = Math.round(e.params.carrier) === 2 && !k.key ? 0 : Math.round(e.params.carrier);
          chord = Math.round(e.params.chord);
          pitch = e.params.pitch;
          synth.gain.value = c === 0 ? 1 : 0;
          noise.gain.value = c === 1 ? 1.5 : 0;
          side.gain.value = c === 2 ? 1 : 0;
          oscs.forEach((x, i) => (x.g.gain.value = i < CHORDS[chord].length ? 0.35 : 0));
          for (const b of bands) {
            b.d.smooth.frequency.value = speedHz(e.params.release);
            b.car.frequency.value = Math.min(ctx.sampleRate * 0.45, b.f * e.params.shift);
          }
        },
      };
    }
    case "pitch": {
      const m = k.mixer();
      const node = worklet(k, PITCH_PROCESSOR);
      if (node) input.connect(node).connect(m.wet);
      const params = { semitones: effect.params.semitones, cents: effect.params.cents };
      const ratio = () => Math.max(0.5, Math.min(2, 2 ** ((params.semitones + params.cents / 100) / 12)));
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "semitones" || key === "cents") {
            params[key] = value;
            const p = ratioParam(node);
            return p ? [{ param: p, value: ratio() }] : [];
          }
          return [];
        },
      };
    }
    case "harmonizer": {
      const m = k.mixer();
      const voices = [1, 2].map(() => {
        const node = worklet(k, PITCH_PROCESSOR);
        const level = make(ctx.createGain());
        const pan = make(new StereoPannerNode(ctx));
        if (node) input.connect(node).connect(level).connect(pan).connect(m.wet);
        return { node, level, pan };
      });
      const ratio = (st: number) => Math.max(0.5, Math.min(2, 2 ** (st / 12)));
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          const v = /^(voice|level)([12])$/.exec(key);
          if (v) {
            const voice = voices[Number(v[2]) - 1];
            if (v[1] === "level") return [{ param: voice.level.gain, value: db(value) }];
            const p = ratioParam(voice.node);
            return p ? [{ param: p, value: ratio(value) }] : [];
          }
          if (key === "spread") return voices.map((x, i) => ({ param: x.pan.pan, value: (i ? 1 : -1) * value }));
          return [];
        },
      };
    }
    case "widener": {
      const m = k.mixer();
      const split = make(ctx.createChannelSplitter(2));
      const merge = make(ctx.createChannelMerger(2));
      const delay = make(new DelayNode(ctx, { maxDelayTime: 0.05 }));
      const up = worklet(k, PITCH_PROCESSOR), down = worklet(k, PITCH_PROCESSOR);
      input.connect(split);
      if (up && down) {
        const lMono = make(ctx.createGain()), rMono = make(ctx.createGain());
        split.connect(lMono, 0);
        split.connect(rMono, 1);
        lMono.connect(up);
        rMono.connect(delay).connect(down);
        const upL = make(ctx.createChannelSplitter(2)), downR = make(ctx.createChannelSplitter(2));
        up.connect(upL);
        down.connect(downR);
        upL.connect(merge, 0, 0);
        downR.connect(merge, 0, 1);
        merge.connect(m.wet);
      }
      const cents = (c: number) => 2 ** (c / 1200);
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "delay") return [{ param: delay.delayTime, value }];
          if (key === "detune") {
            const a = ratioParam(up), b = ratioParam(down);
            return a && b ? [{ param: a, value: cents(value) }, { param: b, value: cents(-value) }] : [];
          }
          return [];
        },
      };
    }
    case "formant": {
      const m = k.mixer();
      const shifter = worklet(k, PITCH_PROCESSOR);
      const warp = worklet(k, FORMANT_PROCESSOR);
      if (shifter && warp) input.connect(shifter).connect(warp).connect(m.wet);
      const params = { shift: effect.params.shift, semitones: effect.params.semitones };
      const push = (): Target[] => {
        const r = ratioParam(shifter), s = warp?.parameters.get("shift");
        // Pitch shifting moves the formants too; the warp takes that back out before adding the shift.
        return r && s ? [{ param: r, value: Math.max(0.5, Math.min(2, 2 ** (params.semitones / 12))) }, { param: s, value: params.shift - params.semitones }] : [];
      };
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "shift" || key === "semitones") {
            params[key] = value;
            return push();
          }
          return [];
        },
      };
    }
    case "reverser": {
      const m = k.mixer();
      const node = worklet(k, REVERSE_PROCESSOR);
      if (node) input.connect(node).connect(m.wet);
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "feedback") {
            const p = node?.parameters.get("feedback");
            return p ? [{ param: p, value }] : [];
          }
          return [];
        },
        apply: (e) => {
          const p = node?.parameters.get("length");
          if (p) p.value = e.params.length;
        },
      };
    }
    case "grainhold": {
      const m = k.mixer();
      const node = worklet(k, FREEZE_PROCESSOR);
      if (node) input.connect(node).connect(m.wet);
      const param = (name: string) => node?.parameters.get(name);
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          const p = key === "hold" ? param("hold") : key === "pitch" ? param("ratio") : key === "drift" ? param("drift") : undefined;
          if (!p) return [];
          return [{ param: p, value: key === "pitch" ? 2 ** (value / 12) : value }];
        },
        apply: (e) => {
          const g = param("grain");
          if (g) g.value = e.params.grain;
        },
      };
    }
    case "vowel": {
      const m = k.mixer();
      const out = make(ctx.createGain());
      const pre = make(ctx.createGain());
      pre.gain.value = 0.5;
      input.connect(pre);
      const bands = VOWELS[0].map(() => {
        const f = make(new BiquadFilterNode(ctx, { type: "bandpass" }));
        const g = make(ctx.createGain());
        pre.connect(f).connect(g).connect(out);
        return { f, g };
      });
      out.connect(m.wet);
      const st = { vowel: effect.params.vowel, size: effect.params.size, resonance: effect.params.resonance };
      const shape = (): Target[] => vowelFormants(st.vowel).flatMap(([freq, gain, width], i) => {
        const hz = Math.min(ctx.sampleRate * 0.45, freq * st.size);
        // Narrow bands lose level, so each band is made up by its Q.
        const q = Math.max(0.5, (hz / width) * (st.resonance / 8));
        return [
          { param: bands[i].f.frequency, value: hz },
          { param: bands[i].f.Q, value: q },
          { param: bands[i].g.gain, value: db(gain) * Math.sqrt(q) },
        ];
      });
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "gain") return [{ param: out.gain, value: db(value) }];
          if (key === "vowel" || key === "size" || key === "resonance") {
            st[key] = value;
            return shape();
          }
          return [];
        },
      };
    }
    case "disperser": {
      const m = k.mixer();
      const stages = Array.from({ length: MAX_DISPERSER_STAGES }, () => make(new BiquadFilterNode(ctx, { type: "allpass" })));
      const head = make(ctx.createGain());
      input.connect(head);
      let used = -1;
      const wire = (n: number) => {
        n = Math.max(1, Math.min(MAX_DISPERSER_STAGES, Math.round(n)));
        if (n === used) return;
        head.disconnect();
        stages.forEach((x) => x.disconnect());
        let tail: AudioNode = head;
        for (let i = 0; i < n; i++) tail = tail.connect(stages[i]);
        tail.connect(m.wet);
        used = n;
      };
      wire(effect.params.stages);
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "frequency") return stages.map((x) => ({ param: x.frequency, value }));
          if (key === "spread") return stages.map((x) => ({ param: x.Q, value }));
          return [];
        },
        apply: (e) => wire(e.params.stages),
      };
    }
    case "cyclebend": {
      const m = k.mixer();
      const node = worklet(k, CYCLE_PROCESSOR);
      if (node) input.connect(node).connect(m.wet);
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          const p = node?.parameters.get(key === "pitch" ? "ratio" : key);
          if (!p) return [];
          return [{ param: p, value: key === "pitch" ? 2 ** (value / 12) : value }];
        },
      };
    }
    case "ampmodel": {
      const m = k.mixer();
      const model = effect.model ? k.env.model?.(effect.model) : undefined;
      const drive = make(ctx.createGain());
      const bass = make(new BiquadFilterNode(ctx, { type: "lowshelf", frequency: 120 }));
      const middle = make(new BiquadFilterNode(ctx, { type: "peaking", frequency: 750, Q: 0.7 }));
      const treble = make(new BiquadFilterNode(ctx, { type: "highshelf", frequency: 3200 }));
      const out = make(ctx.createGain());
      let node: AudioWorkletNode | null = null;
      if (model && k.env.worklets && typeof AudioWorkletNode !== "undefined") {
        try {
          node = make(
            new AudioWorkletNode(ctx, NAM_PROCESSOR, {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              outputChannelCount: [2],
              channelCount: 2,
              channelCountMode: "explicit",
              processorOptions: { architecture: model.architecture, config: model.config, weights: ampModelWeights(model) },
            }),
          );
        } catch {
          node = null;
        }
      }
      // With no model loaded (or no worklets) the tone stack still works on the dry signal.
      input.connect(drive);
      if (node) drive.connect(node).connect(bass);
      else drive.connect(bass);
      bass.connect(middle).connect(treble).connect(out).connect(m.wet);
      const match = model ? levelMatchGain(model) : 1;
      let level = effect.params.level ? match : 1;
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "input") return [{ param: drive.gain, value: db(value) }];
          if (key === "bass") return [{ param: bass.gain, value }];
          if (key === "middle") return [{ param: middle.gain, value }];
          if (key === "treble") return [{ param: treble.gain, value }];
          if (key === "output") return [{ param: out.gain, value: db(value) * level }];
          return [];
        },
        // Runs before the targets are set, so the output target picks up the new level match.
        apply: (e) => {
          level = e.params.level ? match : 1;
        },
      };
    }
    case "spring": {
      const m = k.mixer();
      const send = make(ctx.createGain());
      const out = make(ctx.createGain());
      input.connect(send);
      const springs: { allpasses: BiquadFilterNode[]; delay: DelayNode; loop: GainNode; tone: BiquadFilterNode; pan: StereoPannerNode; gate: GainNode }[] = [];
      for (let i = 0; i < 3; i++) {
        const allpasses = Array.from({ length: 12 }, () => make(new BiquadFilterNode(ctx, { type: "allpass", Q: 0.6 })));
        const delay = make(ctx.createDelay(0.2));
        const loop = make(ctx.createGain());
        const tone = make(new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.5 }));
        const hp = make(new BiquadFilterNode(ctx, { type: "highpass", frequency: 120 }));
        const pan = make(new StereoPannerNode(ctx, { pan: [-0.5, 0.5, 0][i] }));
        const sum = make(ctx.createGain());
        const gate = make(ctx.createGain());
        send.connect(gate).connect(sum);
        let tail: AudioNode = sum;
        for (const a of allpasses) tail = tail.connect(a);
        tail.connect(tone).connect(hp);
        hp.connect(pan).connect(out);
        // The loop goes through a delay, so it is a legal cycle.
        hp.connect(delay).connect(loop).connect(sum);
        springs.push({ allpasses, delay, loop, tone, pan, gate });
      }
      out.connect(m.wet);
      return {
        targets: (key, value) => {
          const mix = mixTargets(m, key, value);
          if (mix) return mix;
          if (key === "decay") return springs.map((x) => ({ param: x.loop.gain, value: -value }));
          if (key === "tone") return springs.map((x) => ({ param: x.tone.frequency, value }));
          if (key === "chirp") {
            return springs.flatMap((x, i) => springAllpasses(value * (1 + i * 0.13)).map((hz, j) => ({ param: x.allpasses[j].frequency, value: Math.min(ctx.sampleRate * 0.45, hz) })));
          }
          return [];
        },
        apply: (e) => {
          const n = Math.round(e.params.springs);
          springs.forEach((x, i) => {
            // Each spring is a little longer than the last, so their echoes do not line up.
            x.delay.delayTime.value = (e.params.tension / 1000) * (1 + i * 0.17);
            x.pan.pan.value = n === 1 ? 0 : [-0.5, 0.5, 0][i];
            x.gate.gain.value = i < n ? 1 / Math.sqrt(n) : 0;
          });
        },
      };
    }
    default:
      return null;
  }
}
