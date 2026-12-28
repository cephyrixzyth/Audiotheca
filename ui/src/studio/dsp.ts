/** Web Audio implementations of the built-in effects. */
import { DELAY_SYNC, EFFECTS, SIDECHAIN_TYPES } from "./effects";
import { buildExtra, sidechainCompressor } from "./dspMore";
import type { FxEnv } from "./dspMore";
import type { Effect } from "./effects";
import { defaultGraph, targetEffect } from "./effectGraph";
import type { GraphMacroTarget, GraphTarget } from "./effectGraph";

const db = (v: number) => 10 ** (v / 20);

/** An AudioParam and the value a parameter maps to on it. */
export type Target = { param: AudioParam; value: number };

export type FxNode = {
  id: string;
  input: GainNode;
  output: GainNode;
  /** AudioParams that follow a parameter (for automation), with the mapped value. */
  targets: (key: string, value: number) => Target[];
  /**
   * Applies buffers, curves and tempo sync, then sets each parameter's static
   * value unless `skip` says automation drives it.
   */
  apply: (effect: Effect, tempo: number, skip?: (key: string) => boolean) => void;
  setBypass: (bypass: boolean) => void;
  /** The dry and wet switches, for effects that only run in timeline regions. */
  switches: [AudioParam, AudioParam];
  /** Sidechain input; the mix graph connects the key track here. */
  key: GainNode | null;
  dispose: () => void;
};
export type { FxEnv };

/** Deterministic noise so two renders of the same session are identical. */
function noise(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x80000000 - 1;
  };
}
function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function impulse(ctx: BaseAudioContext, decay: number, seed: string) {
  const rate = ctx.sampleRate;
  const length = Math.max(1, Math.round(rate * Math.min(10, decay * 1.1)));
  const buffer = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const rand = noise(hash(seed + ch));
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      data[i] = rand() * Math.exp((-6.9 * t) / decay) * Math.min(1, t * 400);
    }
  }
  return buffer;
}

export function tanhCurve(driveDb: number, points = 2049) {
  const k = db(driveDb);
  const curve = new Float32Array(points);
  const norm = Math.tanh(k);
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

/** Input range the soft clipper's curve covers, as a multiple of full scale (+12 dB). */
export const SOFT_CLIP_RANGE = 4;
/**
 * Master soft clipper: unity below the knee (about -3 dBFS), then a tanh
 * shoulder that approaches a ceiling just under full scale (-0.1 dBFS). The curve spans
 * ±SOFT_CLIP_RANGE, so the input is scaled down by that much first.
 */
export function softClipCurve(knee = 0.7, ceiling = 0.989, points = 8193) {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const u = ((i / (points - 1)) * 2 - 1) * SOFT_CLIP_RANGE;
    const a = Math.abs(u);
    curve[i] = Math.sign(u) * (a <= knee ? a : knee + (ceiling - knee) * Math.tanh((a - knee) / (ceiling - knee)));
  }
  return curve;
}
let softCurve: Float32Array | null = null;
export const SOFT_CLIP = () => (softCurve ??= softClipCurve());

function clipCurve(ceilingDb: number, points = 4097) {
  const c = db(ceilingDb);
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1;
    curve[i] = Math.max(-c, Math.min(c, x));
  }
  return curve;
}

const ABS = (() => {
  const curve = new Float32Array(4097);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.abs((i / (curve.length - 1)) * 2 - 1);
  return curve;
})();

/** Gate opening: envelope scaled so the threshold sits at 0.5. */
function gateCurve(rangeDb: number, points = 1025) {
  const floor = db(rangeDb);
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = Math.abs((i / (points - 1)) * 2 - 1);
    curve[i] = x >= 0.5 ? 1 : x <= 0.35 ? floor : floor + ((1 - floor) * (x - 0.35)) / 0.15;
  }
  return curve;
}

/** De-esser: shelf cut in dB from the envelope (1/8 of the range is the threshold), 3:4 over it. */
function deessCurve(rangeDb: number, points = 2049) {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const r = Math.abs((i / (points - 1)) * 2 - 1) * 8;
    const over = r > 1 ? 20 * Math.log10(r) : 0;
    curve[i] = -Math.min(rangeDb, over * 0.75);
  }
  return curve;
}

/** Rounds each sample to the given bit depth. */
export function crushCurve(bits: number, points = 8193) {
  const steps = 2 ** (Math.round(bits) - 1);
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  return curve;
}

/** Folds peaks back on themselves; `fold` is how far past full scale the input is pushed. */
export function foldCurve(fold: number, points = 4097) {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = ((i / (points - 1)) * 2 - 1) * fold;
    curve[i] = Math.sin((x * Math.PI) / 2);
  }
  return curve;
}

/** Harmonics a resonator rings at, with their levels. */
const PARTIALS: [number, number][] = [
  [1, 1],
  [2, 0.5],
  [3, 0.33],
  [4, 0.25],
  [5, 0.2],
];

export function delaySeconds(effect: Effect, tempo: number) {
  const sync = DELAY_SYNC[Math.round(effect.params.sync ?? 0)] ?? 0;
  return sync ? Math.min(4, (60 / tempo) * sync) : effect.params.time;
}

export function createEffect(ctx: BaseAudioContext, effect: Effect, tempo: number, env: FxEnv = {}): FxNode {
  const input = ctx.createGain(),
    output = ctx.createGain(),
    dry = ctx.createGain(),
    wetSwitch = ctx.createGain();
  input.connect(dry).connect(output);
  wetSwitch.connect(output);
  const owned: AudioNode[] = [input, output, dry, wetSwitch];
  const scheduled: AudioScheduledSourceNode[] = [];
  /** Inserts inside an effect-builder graph, disposed with it. */
  const children: FxNode[] = [];
  const make = <N extends AudioNode>(n: N) => {
    owned.push(n);
    return n;
  };
  const key = effect.sidechain && SIDECHAIN_TYPES.has(effect.type) ? make(ctx.createGain()) : null;
  let targets: FxNode["targets"] = () => [];
  let apply: (e: Effect, tempo: number) => void = () => undefined;

  /** Internal dry/wet for effects with a Mix control. */
  const mixer = () => {
    const direct = make(ctx.createGain()),
      wet = make(ctx.createGain());
    input.connect(direct).connect(wetSwitch);
    wet.connect(wetSwitch);
    return { direct, wet };
  };

  switch (effect.type) {
    case "eq": {
      const hp = make(new BiquadFilterNode(ctx, { type: "highpass", Q: Math.SQRT1_2 }));
      const low = make(new BiquadFilterNode(ctx, { type: "lowshelf" }));
      const mid = make(new BiquadFilterNode(ctx, { type: "peaking" }));
      const high = make(new BiquadFilterNode(ctx, { type: "highshelf" }));
      input.connect(hp).connect(low).connect(mid).connect(high).connect(wetSwitch);
      const map: Record<string, AudioParam> = {
        hpf: hp.frequency,
        lowFreq: low.frequency,
        lowGain: low.gain,
        midFreq: mid.frequency,
        midGain: mid.gain,
        midQ: mid.Q,
        highFreq: high.frequency,
        highGain: high.gain,
      };
      targets = (key, value) => (map[key] ? [{ param: map[key], value }] : []);
      break;
    }
    case "compressor": {
      if (key) {
        const built = sidechainCompressor({ ctx, input, wet: wetSwitch, key, env, make, mixer, start: (n) => { n.start(0); scheduled.push(n); } }, key);
        targets = built.targets;
        apply = built.apply!;
        break;
      }
      const comp = make(new DynamicsCompressorNode(ctx));
      const makeup = make(ctx.createGain());
      input.connect(comp).connect(makeup).connect(wetSwitch);
      targets = (key, value) => {
        if (key === "makeup") return [{ param: makeup.gain, value: db(value) }];
        const param = (comp as unknown as Record<string, AudioParam>)[key];
        return param instanceof AudioParam ? [{ param, value }] : [];
      };
      break;
    }
    case "gate": {
      const vca = make(ctx.createGain());
      vca.gain.value = 0;
      const rect = make(new WaveShaperNode(ctx, { curve: ABS }));
      const smooth = make(new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.5 }));
      const scale = make(ctx.createGain());
      const open = make(new WaveShaperNode(ctx));
      input.connect(vca).connect(wetSwitch);
      (key ?? input).connect(rect).connect(smooth).connect(scale).connect(open).connect(vca.gain);
      targets = (key, value) =>
        key === "threshold" ? [{ param: scale.gain, value: 0.5 / db(value) }] : [];
      apply = (e) => {
        smooth.frequency.value = 1 / (2 * Math.PI * Math.max(0.002, e.params.release));
        open.curve = gateCurve(e.params.range);
      };
      break;
    }
    case "limiter": {
      const pre = make(ctx.createGain());
      const comp = make(new DynamicsCompressorNode(ctx, { ratio: 20, knee: 0, attack: 0.001 }));
      const trim = make(ctx.createGain());
      const clip = make(new WaveShaperNode(ctx));
      input.connect(pre).connect(comp).connect(trim).connect(clip).connect(wetSwitch);
      targets = (key, value) => {
        if (key === "input") return [{ param: pre.gain, value: db(value) }];
        if (key === "ceiling") return [{ param: comp.threshold, value: value - 2 }];
        if (key === "release") return [{ param: comp.release, value }];
        return [];
      };
      apply = (e) => {
        // The compressor's automatic makeup gain is taken back before the hard ceiling.
        trim.gain.value = db(e.params.ceiling - 2) ** 0.6;
        clip.curve = clipCurve(e.params.ceiling);
      };
      break;
    }
    case "reverb": {
      const { direct, wet } = mixer();
      const pre = make(new DelayNode(ctx, { maxDelayTime: 1 }));
      const conv = make(new ConvolverNode(ctx, { disableNormalization: false }));
      const tone = make(new BiquadFilterNode(ctx, { type: "lowpass" }));
      input.connect(pre).connect(conv).connect(tone).connect(wet);
      let decay = -1;
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "predelay") return [{ param: pre.delayTime, value }];
        if (key === "tone") return [{ param: tone.frequency, value }];
        return [];
      };
      apply = (e) => {
        if (e.params.decay !== decay) {
          decay = e.params.decay;
          conv.buffer = impulse(ctx, decay, e.id);
        }
      };
      break;
    }
    case "delay": {
      const { direct, wet } = mixer();
      const line = make(new DelayNode(ctx, { maxDelayTime: 4 }));
      const tone = make(new BiquadFilterNode(ctx, { type: "lowpass" }));
      const fb = make(ctx.createGain());
      input.connect(line).connect(tone).connect(wet);
      tone.connect(fb).connect(line);
      let synced = false;
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "feedback") return [{ param: fb.gain, value }];
        if (key === "tone") return [{ param: tone.frequency, value }];
        if (key === "time" && !synced) return [{ param: line.delayTime, value }];
        return [];
      };
      apply = (e, bpm) => {
        synced = !!DELAY_SYNC[Math.round(e.params.sync ?? 0)];
        line.delayTime.value = delaySeconds(e, bpm);
      };
      break;
    }
    case "chorus": {
      const { direct, wet } = mixer();
      const line = make(new DelayNode(ctx, { maxDelayTime: 0.1 }));
      const lfo = make(new OscillatorNode(ctx, { type: "sine" }));
      const depth = make(ctx.createGain());
      lfo.connect(depth).connect(line.delayTime);
      input.connect(line).connect(wet);
      lfo.start(0);
      scheduled.push(lfo);
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "rate") return [{ param: lfo.frequency, value }];
        if (key === "depth") return [{ param: depth.gain, value }];
        if (key === "delay") return [{ param: line.delayTime, value }];
        return [];
      };
      break;
    }
    case "saturation": {
      const { direct, wet } = mixer();
      const shaper = make(new WaveShaperNode(ctx, { oversample: "4x" }));
      const out = make(ctx.createGain());
      input.connect(shaper).connect(out).connect(wet);
      let drive = NaN;
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "output") return [{ param: out.gain, value: db(value) }];
        return [];
      };
      apply = (e) => {
        if (e.params.drive !== drive) {
          drive = e.params.drive;
          shaper.curve = tanhCurve(drive);
        }
      };
      break;
    }
    case "gain": {
      const g = make(ctx.createGain());
      input.connect(g).connect(wetSwitch);
      targets = (key, value) => (key === "gain" ? [{ param: g.gain, value: db(value) }] : []);
      break;
    }
    case "filter": {
      const f = make(new BiquadFilterNode(ctx));
      const lfo = make(new OscillatorNode(ctx, { type: "sine" }));
      const depth = make(ctx.createGain());
      lfo.connect(depth).connect(f.detune);
      lfo.start(0);
      scheduled.push(lfo);
      input.connect(f).connect(wetSwitch);
      targets = (key, value) => {
        if (key === "cutoff") return [{ param: f.frequency, value }];
        if (key === "resonance") return [{ param: f.Q, value }];
        if (key === "lfoRate") return [{ param: lfo.frequency, value }];
        if (key === "lfoDepth") return [{ param: depth.gain, value: value * 1200 }];
        return [];
      };
      apply = (e) => {
        f.type = (["lowpass", "highpass", "bandpass"] as const)[Math.round(e.params.mode ?? 0)] ?? "lowpass";
      };
      break;
    }
    case "lofi": {
      const { direct, wet } = mixer();
      const crush = make(new WaveShaperNode(ctx));
      const tone = make(new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.7 }));
      const out = make(ctx.createGain());
      input.connect(crush).connect(tone).connect(out).connect(wet);
      let bits = NaN;
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "tone") return [{ param: tone.frequency, value }];
        if (key === "output") return [{ param: out.gain, value: db(value) }];
        return [];
      };
      apply = (e) => {
        if (e.params.bits !== bits) {
          bits = e.params.bits;
          crush.curve = crushCurve(bits);
        }
      };
      break;
    }
    case "ringmod": {
      const { direct, wet } = mixer();
      const vca = make(ctx.createGain());
      vca.gain.value = 0;
      const carrier = make(new OscillatorNode(ctx, { type: "sine" }));
      carrier.connect(vca.gain);
      carrier.start(0);
      scheduled.push(carrier);
      input.connect(vca).connect(wet);
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "frequency") return [{ param: carrier.frequency, value }];
        return [];
      };
      break;
    }
    case "resonator": {
      const { direct, wet } = mixer();
      const out = make(ctx.createGain());
      out.connect(wet);
      const bands = PARTIALS.map(([n, level]) => {
        const f = make(new BiquadFilterNode(ctx, { type: "bandpass" }));
        const g = make(ctx.createGain());
        input.connect(f).connect(g).connect(out);
        return { f, g, n, level };
      });
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "pitch") return bands.map((b) => ({ param: b.f.frequency, value: Math.min(ctx.sampleRate / 2.2, value * b.n) }));
        // A narrow band passes less energy, so its level rises with Q.
        if (key === "resonance") return bands.flatMap((b) => [{ param: b.f.Q, value }, { param: b.g.gain, value: b.level * Math.sqrt(value) * 0.5 }]);
        if (key === "output") return [{ param: out.gain, value: db(value) }];
        return [];
      };
      break;
    }
    case "wavefold": {
      const { direct, wet } = mixer();
      const shaper = make(new WaveShaperNode(ctx, { oversample: "4x" }));
      const out = make(ctx.createGain());
      input.connect(shaper).connect(out).connect(wet);
      let fold = NaN;
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "output") return [{ param: out.gain, value: db(value) }];
        return [];
      };
      apply = (e) => {
        if (e.params.fold !== fold) {
          fold = e.params.fold;
          shaper.curve = foldCurve(fold);
        }
      };
      break;
    }
    case "deesser": {
      // A high shelf whose gain follows the sibilant band's level.
      const shelf = make(new BiquadFilterNode(ctx, { type: "highshelf", gain: 0 }));
      const band = make(new BiquadFilterNode(ctx, { type: "highpass", Q: Math.SQRT1_2 }));
      const rect = make(new WaveShaperNode(ctx, { curve: ABS }));
      const smooth = make(new BiquadFilterNode(ctx, { type: "lowpass", frequency: 40, Q: 0.5 }));
      const scale = make(ctx.createGain());
      const amount = make(new WaveShaperNode(ctx));
      input.connect(shelf).connect(wetSwitch);
      input.connect(band).connect(rect).connect(smooth).connect(scale).connect(amount).connect(shelf.gain);
      targets = (key, value) => {
        if (key === "frequency") return [{ param: band.frequency, value }, { param: shelf.frequency, value: value * 0.8 }];
        // The envelope reaches 1/8 of the shaper's range at the threshold.
        if (key === "threshold") return [{ param: scale.gain, value: 0.125 / db(value) }];
        return [];
      };
      let range = NaN;
      apply = (e) => {
        if (e.params.range === range) return;
        range = e.params.range;
        amount.curve = deessCurve(range);
      };
      break;
    }
    case "humfilter": {
      const notches = Array.from({ length: 8 }, () => make(new BiquadFilterNode(ctx, { type: "notch" })));
      let at: AudioNode = input;
      for (const n of notches) at = at.connect(n);
      at.connect(wetSwitch);
      targets = (key, value) => {
        if (key === "frequency") return notches.map((n, i) => ({ param: n.frequency, value: Math.min(ctx.sampleRate * 0.45, value * (i + 1)) }));
        if (key === "q") return notches.map((n) => ({ param: n.Q, value }));
        return [];
      };
      apply = (e) => {
        const count = Math.round(e.params.harmonics ?? 5);
        // Harmonics past the count pass everything (a flat bell).
        notches.forEach((n, i) => {
          n.type = i < count ? "notch" : "peaking";
          if (i >= count) n.gain.value = 0;
        });
      };
      break;
    }
    case "multiband": {
      const lr = (type: BiquadFilterType) => [make(new BiquadFilterNode(ctx, { type, Q: Math.SQRT1_2 })), make(new BiquadFilterNode(ctx, { type, Q: Math.SQRT1_2 }))];
      const lowLp = lr("lowpass"), midHp = lr("highpass"), midLp = lr("lowpass"), highHp = lr("highpass");
      const comps = [0, 1, 2].map(() => make(new DynamicsCompressorNode(ctx, { knee: 6 })));
      const gains = [0, 1, 2].map(() => make(ctx.createGain()));
      const chain = (filters: BiquadFilterNode[], i: number) => {
        let at: AudioNode = input;
        for (const f of filters) at = at.connect(f);
        at.connect(comps[i]).connect(gains[i]).connect(wetSwitch);
      };
      chain(lowLp, 0);
      chain([...midHp, ...midLp], 1);
      chain(highHp, 2);
      targets = (key, value) => {
        if (key === "lowCross") return [...lowLp, ...midHp].map((f) => ({ param: f.frequency, value }));
        if (key === "highCross") return [...midLp, ...highHp].map((f) => ({ param: f.frequency, value }));
        const band = ["low", "mid", "high"].findIndex((b) => key.startsWith(b));
        if (band >= 0 && key.endsWith("Threshold")) return [{ param: comps[band].threshold, value }];
        if (band >= 0 && key.endsWith("Gain")) return [{ param: gains[band].gain, value: db(value) }];
        if (key === "ratio" || key === "attack" || key === "release") return comps.map((c) => ({ param: c[key], value }));
        return [];
      };
      break;
    }
    case "phaser": {
      const { direct, wet } = mixer();
      const stages = Array.from({ length: 6 }, () => make(new BiquadFilterNode(ctx, { type: "allpass" })));
      const lfo = make(new OscillatorNode(ctx, { type: "sine" }));
      const depth = make(ctx.createGain());
      lfo.connect(depth);
      let at: AudioNode = input;
      for (const st of stages) {
        depth.connect(st.detune);
        at = at.connect(st);
      }
      at.connect(wet);
      lfo.start(0);
      scheduled.push(lfo);
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "rate") return [{ param: lfo.frequency, value }];
        if (key === "depth") return [{ param: depth.gain, value: value * 600 }];
        if (key === "frequency") return stages.map((st, i) => ({ param: st.frequency, value: value * 1.35 ** (i - 2.5) }));
        if (key === "resonance") return stages.map((st) => ({ param: st.Q, value }));
        return [];
      };
      break;
    }
    case "flanger": {
      const { direct, wet } = mixer();
      const line = make(new DelayNode(ctx, { maxDelayTime: 0.05 }));
      const fb = make(ctx.createGain());
      const lfo = make(new OscillatorNode(ctx, { type: "triangle" }));
      const depth = make(ctx.createGain());
      lfo.connect(depth).connect(line.delayTime);
      input.connect(line).connect(wet);
      line.connect(fb).connect(line);
      lfo.start(0);
      scheduled.push(lfo);
      targets = (key, value) => {
        if (key === "mix") return [{ param: wet.gain, value }, { param: direct.gain, value: 1 - value }];
        if (key === "rate") return [{ param: lfo.frequency, value }];
        if (key === "depth") return [{ param: depth.gain, value }];
        if (key === "delay") return [{ param: line.delayTime, value }];
        if (key === "feedback") return [{ param: fb.gain, value }];
        return [];
      };
      break;
    }
    case "tremolo": {
      const vca = make(ctx.createGain());
      const pan = make(new StereoPannerNode(ctx));
      const lfo = make(new OscillatorNode(ctx, { type: "sine" }));
      const toGain = make(ctx.createGain()), toPan = make(ctx.createGain());
      lfo.connect(toGain).connect(vca.gain);
      lfo.connect(toPan).connect(pan.pan);
      input.connect(vca).connect(pan).connect(wetSwitch);
      lfo.start(0);
      scheduled.push(lfo);
      let mode = 0;
      targets = (key, value) => {
        if (key === "rate") return [{ param: lfo.frequency, value }];
        // Tremolo swings the level between 1 and 1 - depth; auto-pan swings left and right.
        if (key === "depth")
          return mode === 0
            ? [{ param: toGain.gain, value: value / 2 }, { param: vca.gain, value: 1 - value / 2 }, { param: toPan.gain, value: 0 }]
            : [{ param: toPan.gain, value }, { param: toGain.gain, value: 0 }, { param: vca.gain, value: 1 }];
        return [];
      };
      apply = (e) => {
        mode = Math.round(e.params.mode ?? 0);
        lfo.type = (["sine", "square", "sawtooth"] as const)[Math.round(e.params.shape ?? 0)] ?? "sine";
      };
      break;
    }
    case "exciter": {
      const { direct, wet } = mixer();
      direct.gain.value = 1;
      const hp = make(new BiquadFilterNode(ctx, { type: "highpass", Q: Math.SQRT1_2 }));
      const shaper = make(new WaveShaperNode(ctx, { oversample: "4x" }));
      const clean = make(new BiquadFilterNode(ctx, { type: "highpass", Q: Math.SQRT1_2 }));
      input.connect(hp).connect(shaper).connect(clean).connect(wet);
      let drive = NaN;
      targets = (key, value) => {
        if (key === "frequency") return [{ param: hp.frequency, value }, { param: clean.frequency, value }];
        if (key === "amount") return [{ param: wet.gain, value }];
        return [];
      };
      apply = (e) => {
        if (e.params.drive !== drive) {
          drive = e.params.drive;
          shaper.curve = tanhCurve(drive);
        }
      };
      break;
    }
    case "width": {
      const split = make(ctx.createChannelSplitter(2));
      const merge = make(ctx.createChannelMerger(2));
      const mid = make(ctx.createGain()), side = make(ctx.createGain()), sideInv = make(ctx.createGain());
      const lIn = make(ctx.createGain()), rIn = make(ctx.createGain()), rNeg = make(ctx.createGain());
      const out = make(ctx.createGain());
      input.connect(split);
      // Mid = (L + R) / 2, side = (L - R) / 2, then L = M + wS, R = M - wS.
      split.connect(lIn, 0);
      split.connect(rIn, 1);
      lIn.gain.value = 0.5;
      rIn.gain.value = 0.5;
      rNeg.gain.value = -1;
      lIn.connect(mid);
      rIn.connect(mid);
      lIn.connect(side);
      rIn.connect(rNeg).connect(side);
      sideInv.gain.value = -1;
      mid.connect(merge, 0, 0);
      mid.connect(merge, 0, 1);
      side.connect(merge, 0, 0);
      side.connect(sideInv).connect(merge, 0, 1);
      merge.connect(out).connect(wetSwitch);
      targets = (key, value) => {
        if (key === "width") return [{ param: side.gain, value }];
        if (key === "output") return [{ param: out.gain, value: db(value) }];
        return [];
      };
      break;
    }
    case "graph": {
      const graph = effect.graph ?? defaultGraph();
      const { direct, wet } = mixer();
      const out = make(ctx.createGain());
      out.connect(wet);
      // Each lane is a chain of ordinary inserts, summed after its own level and pan.
      const lanes = graph.lanes.map((lane) => {
        let tail: AudioNode = input;
        const nodes = lane.effects
          .filter((e) => e.type !== "graph")
          .map((e) => {
            const node = createEffect(ctx, e, tempo, env);
            children.push(node);
            tail.connect(node.input);
            tail = node.output;
            return node;
          });
        const level = make(ctx.createGain());
        level.gain.value = lane.mute ? 0 : db(lane.level);
        const pan = make(new StereoPannerNode(ctx, { pan: lane.pan }));
        tail.connect(level).connect(pan).connect(out);
        return nodes;
      });
      const nodeAt = (t: GraphTarget) => {
        const e = targetEffect(graph, t);
        const node = lanes[t.lane]?.[t.slot];
        return e && node ? { e, node } : null;
      };
      // LFOs add a swing around each control's set value.
      graph.mods.forEach((m, i) => {
        const hit = nodeAt(m);
        const spec = hit && EFFECTS[hit.e.type].params.find((x) => x.key === m.param && x.automatable !== false);
        if (!hit || !spec) return;
        const base = hit.e.params[m.param] ?? spec.value;
        const span = ((spec.max - spec.min) / 2) * m.depth;
        const lo = hit.node.targets(m.param, Math.max(spec.min, base - span));
        const hi = hit.node.targets(m.param, Math.min(spec.max, base + span));
        let lfo: AudioScheduledSourceNode;
        if (m.shape === 4) {
          // Random steps: a looped buffer of held random values.
          const steps = 32, rnd = noise(977 + i * 131);
          const len = Math.max(steps, Math.round((ctx.sampleRate * steps) / m.rate));
          const buf = ctx.createBuffer(1, len, ctx.sampleRate);
          const data = buf.getChannelData(0);
          let v = 0;
          for (let k = 0; k < len; k++) {
            if (k % Math.floor(len / steps) === 0) v = rnd();
            data[k] = v;
          }
          const src = new AudioBufferSourceNode(ctx, { buffer: buf, loop: true });
          lfo = src;
        } else lfo = new OscillatorNode(ctx, { type: (["sine", "triangle", "square", "sawtooth"] as const)[m.shape] ?? "sine", frequency: m.rate });
        make(lfo);
        lo.forEach((t, k) => {
          const amp = make(ctx.createGain());
          amp.gain.value = ((hi[k]?.value ?? t.value) - t.value) / 2;
          lfo.connect(amp).connect(t.param);
        });
        lfo.start();
        scheduled.push(lfo);
      });
      const macroValue = (t: GraphMacroTarget, v: number) => t.min + (t.max - t.min) * v;
      targets = (key, value) => {
        if (key === "mix") return [{ param: direct.gain, value: 1 - value }, { param: wet.gain, value }];
        if (key === "output") return [{ param: out.gain, value: db(value) }];
        const macro = /^m(\d)$/.exec(key);
        if (!macro) return [];
        const list: Target[] = [];
        for (const t of graph.macros[Number(macro[1]) - 1]?.targets ?? []) {
          const hit = nodeAt(t);
          if (hit) list.push(...hit.node.targets(t.param, macroValue(t, value)));
        }
        return list;
      };
      // Controls that rebuild a curve or buffer follow a macro when it is set, not sample by sample.
      apply = (e) => {
        const g = e.graph ?? graph;
        g.macros.forEach((m, i) => {
          for (const t of m.targets) {
            const hit = nodeAt(t);
            const spec = hit && EFFECTS[hit.e.type].params.find((x) => x.key === t.param);
            if (!hit || !spec || spec.automatable !== false) continue;
            hit.node.apply({ ...hit.e, params: { ...hit.e.params, [t.param]: macroValue(t, e.params[`m${i + 1}`] ?? 0.5) } }, tempo);
          }
        });
      };
      break;
    }
    default: {
      const built = buildExtra({ ctx, input, wet: wetSwitch, key, env, make, mixer, start: (n) => { n.start(0); scheduled.push(n); } }, effect);
      if (built) {
        targets = built.targets;
        if (built.apply) apply = built.apply;
      } else input.connect(wetSwitch);
    }
  }

  const setBypass = (bypass: boolean) => {
    dry.gain.value = bypass ? 1 : 0;
    wetSwitch.gain.value = bypass ? 0 : 1;
  };
  const node: FxNode = {
    id: effect.id,
    input,
    output,
    targets,
    switches: [dry.gain, wetSwitch.gain],
    key,
    apply: (e, bpm, skip) => {
      apply(e, bpm);
      // Region effects get their switches from the timeline schedule.
      if (!e.regions?.length) setBypass(e.bypass);
      for (const spec of EFFECTS[e.type].params)
        if (!skip?.(spec.key))
          for (const t of targets(spec.key, e.params[spec.key] ?? spec.value)) t.param.value = t.value;
    },
    setBypass,
    dispose: () => {
      for (const s of scheduled) {
        try {
          s.stop();
        } catch {
          /* already stopped */
        }
      }
      for (const n of owned) n.disconnect();
      for (const c of children) c.dispose();
    },
  };
  node.apply(effect, tempo);
  return node;
}
