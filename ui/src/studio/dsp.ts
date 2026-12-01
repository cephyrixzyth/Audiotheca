/** Web Audio implementations of the built-in effects. */
import { DELAY_SYNC, EFFECTS } from "./effects";
import type { Effect } from "./effects";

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
  dispose: () => void;
};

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

export function delaySeconds(effect: Effect, tempo: number) {
  const sync = DELAY_SYNC[Math.round(effect.params.sync ?? 0)] ?? 0;
  return sync ? Math.min(4, (60 / tempo) * sync) : effect.params.time;
}

export function createEffect(ctx: BaseAudioContext, effect: Effect, tempo: number): FxNode {
  const input = ctx.createGain(),
    output = ctx.createGain(),
    dry = ctx.createGain(),
    wetSwitch = ctx.createGain();
  input.connect(dry).connect(output);
  wetSwitch.connect(output);
  const owned: AudioNode[] = [input, output, dry, wetSwitch];
  const scheduled: AudioScheduledSourceNode[] = [];
  const make = <N extends AudioNode>(n: N) => {
    owned.push(n);
    return n;
  };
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
      input.connect(rect).connect(smooth).connect(scale).connect(open).connect(vca.gain);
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
    apply: (e, bpm, skip) => {
      apply(e, bpm);
      setBypass(e.bypass);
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
    },
  };
  node.apply(effect, tempo);
  return node;
}
