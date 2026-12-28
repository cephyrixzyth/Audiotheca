/**
 * More built-in instruments: a wavetable synth, a four-operator FM synth and
 * a noise instrument. Like the other instruments they are plain Web Audio
 * graphs, so they play the same live and in bounces, and every oscillator or
 * buffer source takes the track's shared pitch (and a note's MPE pitch bend)
 * through `mod`.
 */
import type { Instrument, InstrumentParam, Voice } from "./instrument";

/** Pitch modulation a voice follows: AudioNodes (in cents) connected to every source's detune. */
export type VoiceMod = { detune?: AudioNode[] };

/** Connects the voice's pitch modulation to a source and lets go when it ends. */
export function applyMod(mod: VoiceMod | undefined, src: OscillatorNode | AudioBufferSourceNode) {
  if (!mod?.detune?.length) return;
  for (const node of mod.detune) node.connect(src.detune);
  src.addEventListener("ended", () => {
    for (const node of mod.detune!) {
      try {
        node.disconnect(src.detune);
      } catch {
        /* already gone */
      }
    }
  });
}

const midiToHz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);
const isOffline = (ctx: BaseAudioContext) => typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;

/* ---------------- Wavetables ---------------- */

export const WAVETABLES = ["Classic (sine to square)", "Pulse width", "Hard sync", "Wavefold", "Formant", "Harmonic sweep", "Digital steps", "Organ drawbars", "Vocal vowels", "From the sample"];
const FRAMES = 16;
const HARMONICS = 64;
const CYCLE = 1024;

/** One cycle of table `table` at morph position f (0..1), as a time-domain function of phase 0..1. */
function shape(table: number, f: number, x: number): number {
  const sin = (k: number) => Math.sin(2 * Math.PI * k * x);
  switch (table) {
    case 0: {
      // sine -> triangle -> saw -> square
      const tri = 1 - 4 * Math.abs(((x + 0.25) % 1) - 0.5);
      const saw = 2 * ((x + 0.5) % 1) - 1;
      const sq = x < 0.5 ? 1 : -1;
      const s = f * 3;
      if (s < 1) return sin(1) * (1 - s) + tri * s;
      if (s < 2) return tri * (2 - s) + saw * (s - 1);
      return saw * (3 - s) + sq * (s - 2);
    }
    case 1: return x < 0.5 - f * 0.45 ? 1 : -1;
    case 2: return 2 * ((x * (1 + f * 7)) % 1) - 1;
    case 3: {
      let v = sin(1) * (1 + f * 7);
      for (let i = 0; i < 8 && Math.abs(v) > 1; i++) v = v > 1 ? 2 - v : v < -1 ? -2 - v : v;
      return v;
    }
    case 4: return Math.exp(-x * (3 + f * 6)) * Math.sin(2 * Math.PI * (2 + f * 10) * x);
    case 6: {
      const steps = Math.max(2, Math.round(16 - f * 14));
      return Math.round(sin(1) * steps) / steps;
    }
    default: return sin(1);
  }
}

/** Harmonic amplitudes for the tables that are easier to describe as spectra. */
function spectrum(table: number, f: number): Float32Array | null {
  const a = new Float32Array(HARMONICS);
  if (table === 5) {
    const centre = 1 + f * 40;
    a[1] = 0.6;
    for (let n = 1; n < HARMONICS; n++) a[n] += Math.exp(-((n - centre) ** 2) / 6);
    return a;
  }
  if (table === 7) {
    // Drawbar registrations, morphing from a flute stop to full organ.
    const bars = [[1, 0, 0.8, 0, 0, 0, 0, 0], [1, 0.8, 0.8, 0.4, 0, 0.2, 0, 0], [1, 1, 1, 0.8, 0.6, 0.6, 0.4, 0.4]];
    const harm = [1, 2, 3, 4, 6, 8, 10, 12];
    const s = f * 2, i = Math.min(1, Math.floor(s)), t = s - i;
    harm.forEach((h, k) => (a[h] += bars[i][k] * (1 - t) + bars[i + 1][k] * t));
    return a;
  }
  if (table === 8) {
    // Vowels a, e, i, o, u as two formants at a 110 Hz voice.
    const vowels = [[800, 1200], [400, 2300], [300, 2700], [500, 900], [350, 700]];
    const s = f * 4, i = Math.min(3, Math.floor(s)), t = s - i;
    const [f1, f2] = [0, 1].map((k) => vowels[i][k] * (1 - t) + vowels[i + 1][k] * t);
    for (let n = 1; n < HARMONICS; n++) {
      const hz = n * 110;
      a[n] = (Math.exp(-(((hz - f1) / 120) ** 2)) + 0.7 * Math.exp(-(((hz - f2) / 180) ** 2)) + 0.05) / Math.sqrt(n);
    }
    return a;
  }
  return null;
}

/** A single-cycle waveform -> Fourier coefficients. */
function fourier(cycle: Float32Array) {
  const real = new Float32Array(HARMONICS), imag = new Float32Array(HARMONICS);
  const n = cycle.length;
  for (let k = 1; k < HARMONICS; k++) {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      const w = (2 * Math.PI * k * i) / n;
      re += cycle[i] * Math.cos(w);
      im += cycle[i] * Math.sin(w);
    }
    real[k] = (2 * re) / n;
    imag[k] = (2 * im) / n;
  }
  return { real, imag };
}

const tableCache = new WeakMap<BaseAudioContext, Map<string, PeriodicWave[]>>();
const sampleTables = new WeakMap<AudioBuffer, { real: Float32Array; imag: Float32Array }[]>();

/** The coefficients for a sample: FRAMES windows spread through it, each read as one cycle. */
function sampleFrames(sample: AudioBuffer) {
  let frames = sampleTables.get(sample);
  if (frames) return frames;
  const d = sample.getChannelData(0);
  frames = [];
  for (let f = 0; f < FRAMES; f++) {
    const start = Math.floor((f / FRAMES) * Math.max(0, d.length - CYCLE));
    const cycle = new Float32Array(CYCLE);
    for (let i = 0; i < CYCLE; i++) cycle[i] = (d[start + i] ?? 0) * Math.sin((Math.PI * i) / CYCLE);
    frames.push(fourier(cycle));
  }
  sampleTables.set(sample, frames);
  return frames;
}

/** The frames of a wavetable as PeriodicWaves (built once per context). */
export function wavetableFrames(ctx: BaseAudioContext, table: number, sample?: AudioBuffer): PeriodicWave[] {
  if (table === 9) {
    if (!sample) return wavetableFrames(ctx, 0);
    return sampleFrames(sample).map((c) => ctx.createPeriodicWave(c.real, c.imag));
  }
  let bank = tableCache.get(ctx);
  if (!bank) tableCache.set(ctx, (bank = new Map()));
  const key = String(table);
  const hit = bank.get(key);
  if (hit) return hit;
  const frames: PeriodicWave[] = [];
  for (let k = 0; k < FRAMES; k++) {
    const f = k / (FRAMES - 1);
    const spec = spectrum(table, f);
    if (spec) frames.push(ctx.createPeriodicWave(new Float32Array(HARMONICS), spec));
    else {
      const cycle = new Float32Array(CYCLE);
      for (let i = 0; i < CYCLE; i++) cycle[i] = shape(table, f, i / CYCLE);
      const c = fourier(cycle);
      frames.push(ctx.createPeriodicWave(c.real, c.imag));
    }
  }
  bank.set(key, frames);
  return frames;
}

/** A filter + amp ADSR shared by the new instruments. */
function adsrVoice(ctx: BaseAudioContext, p: Record<string, number>, velocity: number, at: number, dest: AudioNode, levelScale = 1) {
  const filter = new BiquadFilterNode(ctx, { type: "lowpass", Q: p.resonance ?? 1 });
  const amp = ctx.createGain();
  const peak = (p.gain ?? 0.5) * (0.15 + 0.85 * velocity) * 0.5 * levelScale;
  const attack = Math.max(0.001, p.attack ?? 0.005);
  const decay = Math.max(0.01, p.decay ?? 0.3);
  const sustain = p.sustain ?? 0.6;
  const release = Math.max(0.01, p.release ?? 0.25);
  const cutoff = p.cutoff ?? 6000;
  const top = Math.min(ctx.sampleRate / 2 - 100, cutoff * (1 + (p.envelope ?? 0.3) * 6 * (0.5 + velocity / 2)));
  amp.gain.setValueAtTime(0, at);
  amp.gain.linearRampToValueAtTime(peak, at + attack);
  amp.gain.setTargetAtTime(peak * sustain, at + attack, decay / 3);
  filter.frequency.setValueAtTime(cutoff, at);
  filter.frequency.linearRampToValueAtTime(top, at + attack);
  filter.frequency.setTargetAtTime(cutoff + (top - cutoff) * sustain * 0.3, at + attack, decay / 3);
  filter.connect(amp).connect(dest);
  return {
    filter,
    amp,
    release,
    /** Starts the release at t and returns when the voice is silent. */
    stop(t: number) {
      amp.gain.cancelScheduledValues(t);
      filter.frequency.cancelScheduledValues(t);
      const held = t < at + attack ? peak * ((t - at) / attack) : peak * sustain + (peak - peak * sustain) * Math.exp((-3 * (t - at - attack)) / decay);
      amp.gain.setValueAtTime(held, t);
      amp.gain.setTargetAtTime(0, t, release / 4);
      return t + release * 1.6 + 0.02;
    },
  };
}

function finishVoice(sources: AudioScheduledSourceNode[], nodes: AudioNode[], stopAt: (t: number) => number, at: number, ends0 = Infinity): Voice {
  let ends = ends0;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const s of sources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
      s.disconnect();
    }
    nodes.forEach((n) => n.disconnect());
  };
  if (sources[0]) sources[0].onended = dispose;
  return {
    stop(when: number) {
      const t = Math.max(when, at + 0.002);
      ends = Math.min(ends, stopAt(t));
      for (const s of sources) s.stop(ends);
    },
    end: () => ends,
    dispose,
  };
}

export function wavetableVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode, sample?: AudioBuffer, mod?: VoiceMod): Voice {
  const p = inst.params;
  const frames = wavetableFrames(ctx, Math.round(p.table ?? 0), sample);
  const hz = midiToHz(pitch);
  const pos = Math.max(0, Math.min(1, p.position ?? 0));
  const target = Math.max(0, Math.min(1, pos + (p.sweep ?? 0)));
  const a = frames[Math.round(pos * (frames.length - 1))];
  const b = frames[Math.round(target * (frames.length - 1))];
  const unison = Math.max(1, Math.round(p.unison ?? 1));
  const env = adsrVoice(ctx, p, velocity, at, dest, 1 / Math.sqrt(unison));
  // mix = A + c (B - A), so c can move from 0 to 1 with the sweep and the LFO.
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [env.filter, env.amp];
  const morph = ctx.createGain();
  morph.gain.setValueAtTime(0, at);
  morph.gain.linearRampToValueAtTime(1, at + Math.max(0.005, p.sweepTime ?? 1));
  nodes.push(morph);
  if ((p.lfoDepth ?? 0) > 0) {
    const lfo = new OscillatorNode(ctx, { frequency: p.lfoRate ?? 2 });
    const depth = new GainNode(ctx, { gain: (p.lfoDepth ?? 0) * 0.5 });
    lfo.connect(depth).connect(morph.gain);
    lfo.start(at);
    sources.push(lfo);
    nodes.push(depth);
  }
  for (let u = 0; u < unison; u++) {
    const spread = unison > 1 ? (u / (unison - 1)) * 2 - 1 : 0;
    const detune = spread * (p.detune ?? 10);
    const pan = new StereoPannerNode(ctx, { pan: spread * (p.width ?? 0.5) });
    const oa = new OscillatorNode(ctx, { frequency: hz, detune });
    const ob = new OscillatorNode(ctx, { frequency: hz, detune });
    oa.setPeriodicWave(a);
    ob.setPeriodicWave(b);
    const invert = new GainNode(ctx, { gain: -1 });
    const diff = ctx.createGain();
    oa.connect(pan);
    oa.connect(invert).connect(diff);
    ob.connect(diff);
    diff.connect(morph);
    pan.connect(env.filter);
    for (const o of [oa, ob]) {
      applyMod(mod, o);
      o.start(at);
      sources.push(o);
    }
    nodes.push(pan, invert, diff);
  }
  morph.connect(env.filter);
  return finishVoice(sources, nodes, (t) => env.stop(t), at);
}

/* ---------------- FM ---------------- */

/** Which operators modulate which (op 0 is operator 1); carriers sound. */
export const FM_ALGORITHMS: { name: string; mods: [number, number][]; carriers: number[] }[] = [
  { name: "4→3→2→1 (stack)", mods: [[3, 2], [2, 1], [1, 0]], carriers: [0] },
  { name: "3→2→1 and 4→1", mods: [[2, 1], [1, 0], [3, 0]], carriers: [0] },
  { name: "(2+3+4)→1", mods: [[1, 0], [2, 0], [3, 0]], carriers: [0] },
  { name: "4→3→1 and 2→1", mods: [[3, 2], [2, 0], [1, 0]], carriers: [0] },
  { name: "2→1 and 4→3 (two pairs)", mods: [[1, 0], [3, 2]], carriers: [0, 2] },
  { name: "4→(1, 2, 3)", mods: [[3, 0], [3, 1], [3, 2]], carriers: [0, 1, 2] },
  { name: "4→3→2 and 1", mods: [[3, 2], [2, 1]], carriers: [0, 1] },
  { name: "All four sound (additive)", mods: [], carriers: [0, 1, 2, 3] },
];

export function fmVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode, mod?: VoiceMod): Voice {
  const p = inst.params;
  const algo = FM_ALGORITHMS[Math.round(p.algorithm ?? 0)] ?? FM_ALGORITHMS[0];
  const hz = midiToHz(pitch);
  const waves: OscillatorType[] = ["sine", "triangle", "sawtooth", "square"];
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];
  const out = ctx.createGain();
  const peak = (p.gain ?? 0.5) * (0.15 + 0.85 * velocity) * 0.5 / Math.sqrt(algo.carriers.length);
  const attack = Math.max(0.001, p.attack ?? 0.005);
  const release = Math.max(0.01, p.release ?? 0.4);
  out.gain.setValueAtTime(0, at);
  out.gain.linearRampToValueAtTime(peak, at + attack);
  out.connect(dest);
  nodes.push(out);
  const ops = [0, 1, 2, 3].map((i) => {
    const ratio = p[`ratio${i + 1}`] ?? 1;
    const osc = new OscillatorNode(ctx, { type: i === 3 ? waves[Math.round(p.wave4 ?? 0)] ?? "sine" : "sine", frequency: hz * ratio, detune: (p.detune ?? 0) * (i % 2 ? 1 : -1) });
    applyMod(mod, osc);
    const env = ctx.createGain();
    const carrier = algo.carriers.includes(i);
    // A modulator's level is its index: frequency deviation = index x its own frequency, scaled by velocity.
    const level = carrier ? (p[`level${i + 1}`] ?? 1) : (p[`level${i + 1}`] ?? 1) * hz * ratio * (1 - (p.velocity ?? 0.5) + (p.velocity ?? 0.5) * velocity);
    const sustain = p[`sustain${i + 1}`] ?? 0.5;
    const decay = Math.max(0.01, p[`decay${i + 1}`] ?? 0.5);
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(level, at + attack);
    env.gain.setTargetAtTime(level * sustain, at + attack, decay / 3);
    osc.connect(env);
    osc.start(at);
    sources.push(osc);
    nodes.push(env);
    return { osc, env, level, sustain, decay };
  });
  for (const [from, to] of algo.mods) ops[from].env.connect(ops[to].osc.frequency);
  for (const c of algo.carriers) ops[c].env.connect(out);
  return finishVoice(sources, nodes, (t) => {
    out.gain.cancelScheduledValues(t);
    const held = t < at + attack ? peak * ((t - at) / attack) : peak;
    out.gain.setValueAtTime(held, t);
    out.gain.setTargetAtTime(0, t, release / 4);
    return t + release * 1.6 + 0.02;
  }, at);
}

/* ---------------- Noise ---------------- */

export const NOISE_COLORS = ["White", "Pink", "Brown", "Blue", "Violet", "Velvet (sparse clicks)", "Crackle", "Digital (sample and hold)"];
const noiseBanks = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

export function noiseBuffer(ctx: BaseAudioContext, color: number, channel = 0): AudioBuffer {
  let bank = noiseBanks.get(ctx);
  if (!bank) noiseBanks.set(ctx, (bank = new Map()));
  const key = color + ":" + channel;
  const hit = bank.get(key);
  if (hit) return hit;
  const n = Math.ceil(ctx.sampleRate * 2);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let seed = 9001 + color * 131 + channel * 7919;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff - 1);
  let b0 = 0, b1 = 0, b2 = 0, last = 0, prev = 0, hold = 0;
  for (let i = 0; i < n; i++) {
    const w = rnd();
    let v = w;
    switch (color) {
      case 1: // pink (Paul Kellet's economy filter)
        b0 = 0.99765 * b0 + w * 0.099046;
        b1 = 0.963 * b1 + w * 0.2965164;
        b2 = 0.57 * b2 + w * 1.0526913;
        v = (b0 + b1 + b2 + w * 0.1848) * 0.2;
        break;
      case 2:
        last = (last + 0.02 * w) / 1.02;
        v = last * 3.5;
        break;
      case 3:
        v = (w - prev) * 0.5;
        prev = w;
        break;
      case 4:
        v = (w - 2 * prev + last) * 0.25;
        last = prev;
        prev = w;
        break;
      case 5:
        v = i % 64 === 0 ? (rnd() > 0 ? 1 : -1) * 0.9 : 0;
        break;
      case 6:
        v = Math.abs(w) > 0.997 ? w * 1.2 : w * 0.02;
        break;
      case 7:
        if (i % 24 === 0) hold = w;
        v = hold * 0.7;
        break;
    }
    d[i] = Math.max(-1, Math.min(1, v));
  }
  bank.set(key, buf);
  return buf;
}

export function noiseVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode, mod?: VoiceMod): Voice {
  const p = inst.params;
  const color = Math.round(p.color ?? 0);
  const width = p.width ?? 0;
  const types: BiquadFilterType[] = ["lowpass", "bandpass", "highpass", "notch", "peaking"];
  const keyTrack = p.keytrack ?? 0.5;
  const tracked = { ...p, cutoff: Math.min(ctx.sampleRate / 2 - 100, (p.cutoff ?? 2000) * 2 ** (((pitch - 60) / 12) * keyTrack)) };
  const env = adsrVoice(ctx, tracked, velocity, at, dest);
  env.filter.type = types[Math.round(p.filter ?? 0)] ?? "lowpass";
  if (env.filter.type === "peaking") env.filter.gain.value = 18;
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [env.filter, env.amp];
  const merger = ctx.createChannelMerger(2);
  nodes.push(merger);
  const left = new AudioBufferSourceNode(ctx, { buffer: noiseBuffer(ctx, color, 0), loop: true });
  const right = new AudioBufferSourceNode(ctx, { buffer: noiseBuffer(ctx, color, width > 0 ? 1 : 0), loop: true });
  const mixL = ctx.createGain(), mixR = ctx.createGain();
  const offset = ((pitch * 0.037) % 1.9) + (isOffline(ctx) ? 0 : 0);
  left.connect(mixL).connect(merger, 0, 0);
  right.connect(mixR).connect(merger, 0, 1);
  // Width blends each side toward its own noise: 0 is mono.
  const cross = ctx.createGain();
  cross.gain.value = 1 - width;
  left.connect(cross).connect(merger, 0, 1);
  mixR.gain.value = width;
  nodes.push(mixL, mixR, cross);
  let tail: AudioNode = merger;
  const resonance = p.resonator ?? 0;
  if (resonance > 0) {
    // A comb filter tuned to the note makes pitched, string-like noise.
    const delay = new DelayNode(ctx, { maxDelayTime: 0.05, delayTime: Math.max(128 / ctx.sampleRate, 1 / midiToHz(pitch)) });
    const feedback = new GainNode(ctx, { gain: Math.min(0.985, resonance) });
    const wet = ctx.createGain();
    merger.connect(delay);
    delay.connect(feedback).connect(delay);
    delay.connect(wet);
    wet.gain.value = 1 - resonance * 0.6;
    const dry = new GainNode(ctx, { gain: 1 - resonance });
    merger.connect(dry);
    const sum = ctx.createGain();
    wet.connect(sum);
    dry.connect(sum);
    nodes.push(delay, feedback, wet, dry, sum);
    tail = sum;
  }
  tail.connect(env.filter);
  for (const s of [left, right]) {
    applyMod(mod, s);
    s.start(at, offset);
    sources.push(s);
  }
  return finishVoice(sources, nodes, (t) => env.stop(t), at);
}


/* ---------------- Duo FM: two operators with cross-modulation and noise ---------------- */

const OSC_WAVES: OscillatorType[] = ["sine", "triangle", "square", "sawtooth"];

/**
 * Two oscillators. B modulates A exponentially (through A's detune, in
 * semitones of depth), A can feed back into B (cross-modulation, through a
 * one-block delay because Web Audio needs a delay in any loop), and noise is
 * mixed in or multiplies the output (amplitude modulation).
 */
export function duoFmVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode, mod?: VoiceMod): Voice {
  const p = inst.params;
  const hz = midiToHz(pitch);
  const env = adsrVoice(ctx, p, velocity, at, dest);
  const a = new OscillatorNode(ctx, { type: OSC_WAVES[Math.round(p.waveA ?? 0)] ?? "sine", frequency: hz });
  const b = new OscillatorNode(ctx, { type: OSC_WAVES[Math.round(p.waveB ?? 0)] ?? "sine", frequency: hz * (p.ratio ?? 2) });
  const sources: AudioScheduledSourceNode[] = [a, b];
  const nodes: AudioNode[] = [env.filter, env.amp];
  // B -> A, exponential: depth in cents, with its own decay.
  const index = ctx.createGain();
  const depth = (p.index ?? 12) * 100 * (0.4 + 0.6 * velocity);
  index.gain.setValueAtTime(depth, at);
  index.gain.setTargetAtTime(depth * (p.indexSustain ?? 0.3), at, Math.max(0.01, p.indexDecay ?? 0.4) / 3);
  b.connect(index).connect(a.detune);
  nodes.push(index);
  if ((p.cross ?? 0) > 0) {
    const delay = new DelayNode(ctx, { delayTime: 128 / ctx.sampleRate, maxDelayTime: 0.01 });
    const cross = new GainNode(ctx, { gain: (p.cross ?? 0) * 1200 });
    a.connect(delay).connect(cross).connect(b.detune);
    nodes.push(delay, cross);
  }
  const mix = ctx.createGain();
  const level = new GainNode(ctx, { gain: 1 - (p.mixB ?? 0) });
  const levelB = new GainNode(ctx, { gain: p.mixB ?? 0 });
  a.connect(level).connect(mix);
  b.connect(levelB).connect(mix);
  nodes.push(mix, level, levelB);
  const noiseAmount = p.noise ?? 0;
  if (noiseAmount > 0) {
    const n = new AudioBufferSourceNode(ctx, { buffer: noiseBuffer(ctx, Math.round(p.noiseColor ?? 0)), loop: true });
    const ng = ctx.createGain();
    n.connect(ng);
    if (Math.round(p.noiseMode ?? 0) === 1) {
      // AM: noise varies the oscillators' level.
      const am = ctx.createGain();
      am.gain.value = 1 - noiseAmount;
      ng.gain.value = noiseAmount;
      ng.connect(am.gain);
      mix.connect(am).connect(env.filter);
      nodes.push(am);
    } else {
      ng.gain.value = noiseAmount;
      ng.connect(env.filter);
      mix.connect(env.filter);
    }
    n.start(at, (pitch * 0.031) % 1.9);
    sources.push(n);
    nodes.push(ng);
  } else mix.connect(env.filter);
  const width = p.width ?? 0;
  if (width > 0) {
    // Width: the right side hears the voice a few milliseconds later, so it spreads without changing the tone in mono.
    const merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
    const haas = new DelayNode(ctx, { delayTime: width * 0.012, maxDelayTime: 0.02 });
    env.filter.disconnect();
    env.filter.connect(merge, 0, 0);
    env.filter.connect(haas).connect(merge, 0, 1);
    merge.connect(env.amp);
    nodes.push(merge, haas);
  }
  for (const o of [a, b]) {
    applyMod(mod, o);
    o.start(at);
  }
  return finishVoice(sources, nodes, (t) => env.stop(t), at);
}

/* ---------------- Vocal tract ---------------- */

/** Formant frequencies and bandwidths (Hz) for vowels, from an open to a closed tract. */
export const VOWELS: { name: string; f: [number, number, number, number]; bw: [number, number, number, number] }[] = [
  { name: "a (father)", f: [800, 1150, 2900, 3900], bw: [80, 90, 120, 130] },
  { name: "e (bed)", f: [530, 1840, 2480, 3500], bw: [60, 100, 120, 130] },
  { name: "i (see)", f: [270, 2290, 3010, 3500], bw: [50, 100, 120, 130] },
  { name: "o (law)", f: [570, 840, 2410, 3400], bw: [70, 80, 100, 130] },
  { name: "u (boot)", f: [300, 870, 2240, 3300], bw: [50, 80, 100, 120] },
  { name: "ə (sofa)", f: [500, 1500, 2500, 3500], bw: [70, 90, 120, 130] },
  { name: "æ (cat)", f: [660, 1720, 2410, 3500], bw: [80, 100, 120, 130] },
  { name: "ɯ (closed hum)", f: [300, 1200, 2300, 3300], bw: [60, 90, 110, 130] },
];

/**
 * A vocal tract model: a glottal pulse train with jitter and breath noise
 * goes through four formant resonators. The tract moves from one vowel to
 * another over the note; tract length shifts every formant (a smaller or
 * larger throat), and a consonant burst or a throat click can start the note.
 */
export function vocalTractVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode, mod?: VoiceMod): Voice {
  const p = inst.params;
  const hz = midiToHz(pitch);
  const env = adsrVoice(ctx, { ...p, cutoff: 12000, envelope: 0, resonance: 0.5 }, velocity, at, dest, 1.6);
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [env.filter, env.amp];
  // Glottis: a sawtooth softened toward a rounded pulse by "tenseness".
  const glottis = new OscillatorNode(ctx, { type: "sawtooth", frequency: hz });
  const soften = new BiquadFilterNode(ctx, { type: "lowpass", frequency: hz * (2 + (p.tenseness ?? 0.6) * 18), Q: 0.5 });
  const source = ctx.createGain();
  glottis.connect(soften).connect(source);
  sources.push(glottis);
  nodes.push(soften, source);
  // Vibrato and jitter keep it alive.
  const vib = new OscillatorNode(ctx, { frequency: p.vibratoRate ?? 5.5 });
  const vibDepth = ctx.createGain();
  vibDepth.gain.setValueAtTime(0, at);
  vibDepth.gain.linearRampToValueAtTime((p.vibrato ?? 0.3) * 40, at + 0.35);
  vib.connect(vibDepth).connect(glottis.detune);
  sources.push(vib);
  nodes.push(vibDepth);
  const breath = new AudioBufferSourceNode(ctx, { buffer: noiseBuffer(ctx, 1), loop: true });
  const breathLevel = new GainNode(ctx, { gain: (p.breath ?? 0.15) * 0.8 });
  breath.connect(breathLevel).connect(source);
  sources.push(breath);
  nodes.push(breathLevel);
  const jitter = new AudioBufferSourceNode(ctx, { buffer: noiseBuffer(ctx, 2), loop: true });
  const jitterDepth = new GainNode(ctx, { gain: (p.jitter ?? 0.2) * 60 });
  jitter.connect(jitterDepth).connect(glottis.detune);
  sources.push(jitter);
  nodes.push(jitterDepth);
  const from = VOWELS[Math.round(p.vowel ?? 0)] ?? VOWELS[0];
  const to = VOWELS[Math.round(p.vowelTo ?? p.vowel ?? 0)] ?? from;
  const scale = 1 / Math.max(0.6, p.tract ?? 1);
  // Tongue and lips bend the vowel by hand: a higher tongue lowers the first formant, a tongue further
  // forward raises the second, and rounded lips lower the second and third.
  const height = p.tongueHeight ?? 0, front = p.tongueFront ?? 0, lips = p.lips ?? 0;
  const shape = [2 ** (-height * 0.9), 2 ** (front * 0.8) * (1 - 0.18 * lips), 1 - 0.1 * lips, 1];
  const glide = Math.max(0.01, p.glide ?? 0.6);
  const out = ctx.createGain();
  for (let k = 0; k < 4; k++) {
    const f0 = from.f[k] * scale * shape[k], f1 = to.f[k] * scale * shape[k];
    const bp = new BiquadFilterNode(ctx, { type: "bandpass", frequency: f0, Q: from.f[k] / from.bw[k] });
    bp.frequency.setValueAtTime(f0, at);
    bp.frequency.setTargetAtTime(f1, at + 0.02, glide / 3);
    const g = new GainNode(ctx, { gain: [1, 0.7, 0.35, 0.2][k] * (1 + (p.brightness ?? 0.5) * k * 0.5) });
    source.connect(bp).connect(g).connect(out);
    nodes.push(bp, g);
  }
  out.connect(env.filter);
  nodes.push(out);
  const consonant = Math.round(p.consonant ?? 0);
  if (consonant > 0) {
    // 1 click (glottal stop), 2 "t" burst, 3 "s" hiss, 4 "p" puff.
    const burst = new AudioBufferSourceNode(ctx, { buffer: noiseBuffer(ctx, consonant === 1 ? 5 : 0) });
    const shape = new BiquadFilterNode(ctx, { type: consonant === 3 ? "highpass" : "bandpass", frequency: [0, 1500, 4000, 6000, 600][consonant], Q: consonant === 4 ? 0.7 : 1.2 });
    const bg = ctx.createGain();
    const len = [0, 0.015, 0.03, 0.12, 0.04][consonant];
    bg.gain.setValueAtTime(0.8 * velocity, at);
    bg.gain.exponentialRampToValueAtTime(0.001, at + len);
    burst.connect(shape).connect(bg).connect(dest);
    burst.start(at);
    burst.stop(at + len + 0.01);
    nodes.push(shape, bg);
    burst.onended = () => { burst.disconnect(); shape.disconnect(); bg.disconnect(); };
  }
  applyMod(mod, glottis);
  for (const s of sources) {
    if (s instanceof AudioBufferSourceNode) s.start(at, (pitch * 0.017) % 1.5);
    else s.start(at);
  }
  return finishVoice(sources, nodes, (t) => env.stop(t), at);
}

const ADSR = (attack: number, decay: number, sustain: number, release: number): InstrumentParam[] => [
  { key: "attack", label: "Attack", min: 0.001, max: 4, step: 0.001, value: attack, unit: "s", log: true },
  { key: "decay", label: "Decay", min: 0.01, max: 4, step: 0.01, value: decay, unit: "s", log: true },
  { key: "sustain", label: "Sustain", min: 0, max: 1, step: 0.01, value: sustain, unit: "%" },
  { key: "release", label: "Release", min: 0.01, max: 6, step: 0.01, value: release, unit: "s", log: true },
];
const FILTER = (cutoff: number): InstrumentParam[] => [
  { key: "cutoff", label: "Cutoff", min: 40, max: 18000, step: 1, value: cutoff, unit: "Hz", log: true },
  { key: "resonance", label: "Resonance", min: 0.1, max: 18, step: 0.1, value: 1, unit: "Q" },
  { key: "envelope", label: "Filter envelope", min: 0, max: 1, step: 0.01, value: 0.3, unit: "%" },
];

export const WAVETABLE_PARAMS: InstrumentParam[] = [
  { key: "table", label: "Wavetable", min: 0, max: WAVETABLES.length - 1, step: 1, value: 0, unit: "", options: WAVETABLES },
  { key: "position", label: "Position", min: 0, max: 1, step: 0.01, value: 0.3, unit: "%" },
  { key: "sweep", label: "Position sweep", min: -1, max: 1, step: 0.01, value: 0.4, unit: "" },
  { key: "sweepTime", label: "Sweep time", min: 0.005, max: 8, step: 0.005, value: 1.2, unit: "s", log: true },
  { key: "lfoRate", label: "Position LFO rate", min: 0.05, max: 20, step: 0.01, value: 2, unit: "Hz", log: true },
  { key: "lfoDepth", label: "Position LFO depth", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
  { key: "unison", label: "Unison voices", min: 1, max: 7, step: 1, value: 3, unit: "" },
  { key: "detune", label: "Unison detune", min: 0, max: 60, step: 1, value: 12, unit: "cents" },
  { key: "width", label: "Stereo width", min: 0, max: 1, step: 0.01, value: 0.6, unit: "%" },
  ...ADSR(0.005, 0.4, 0.7, 0.35),
  ...FILTER(9000),
  { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
];

export const FM_PARAMS: InstrumentParam[] = [
  { key: "algorithm", label: "Algorithm", min: 0, max: FM_ALGORITHMS.length - 1, step: 1, value: 0, unit: "", options: FM_ALGORITHMS.map((a) => a.name) },
  ...[1, 2, 3, 4].flatMap((i): InstrumentParam[] => [
    { key: `ratio${i}`, label: `Op ${i} ratio`, min: 0.5, max: 16, step: 0.01, value: [1, 2, 1, 3][i - 1], unit: "×" },
    { key: `level${i}`, label: `Op ${i} level`, min: 0, max: i === 1 ? 1 : 12, step: 0.01, value: [1, 2, 1, 0.5][i - 1], unit: i === 1 ? "%" : "" },
    { key: `decay${i}`, label: `Op ${i} decay`, min: 0.01, max: 6, step: 0.01, value: [1.2, 0.6, 0.4, 0.3][i - 1], unit: "s", log: true },
    { key: `sustain${i}`, label: `Op ${i} sustain`, min: 0, max: 1, step: 0.01, value: [0.6, 0.3, 0.2, 0.1][i - 1], unit: "%" },
  ]),
  { key: "wave4", label: "Op 4 wave", min: 0, max: 3, step: 1, value: 0, unit: "", options: ["Sine", "Triangle", "Saw", "Square"] },
  { key: "velocity", label: "Velocity to brightness", min: 0, max: 1, step: 0.01, value: 0.6, unit: "%" },
  { key: "detune", label: "Detune", min: 0, max: 30, step: 1, value: 2, unit: "cents" },
  { key: "attack", label: "Attack", min: 0.001, max: 4, step: 0.001, value: 0.003, unit: "s", log: true },
  { key: "release", label: "Release", min: 0.01, max: 6, step: 0.01, value: 0.5, unit: "s", log: true },
  { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
];

export const NOISE_PARAMS: InstrumentParam[] = [
  { key: "color", label: "Noise color", min: 0, max: NOISE_COLORS.length - 1, step: 1, value: 0, unit: "", options: NOISE_COLORS },
  { key: "filter", label: "Filter type", min: 0, max: 4, step: 1, value: 1, unit: "", options: ["Low-pass", "Band-pass", "High-pass", "Notch", "Peak"] },
  ...FILTER(1200),
  { key: "keytrack", label: "Key tracking", min: 0, max: 1, step: 0.01, value: 1, unit: "%" },
  { key: "resonator", label: "Resonator (pitched)", min: 0, max: 0.98, step: 0.01, value: 0, unit: "%" },
  { key: "width", label: "Stereo width", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
  ...ADSR(0.005, 0.3, 0.4, 0.3),
  { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
];

export const DUO_FM_PARAMS: InstrumentParam[] = [
  { key: "waveA", label: "Oscillator A wave", min: 0, max: 3, step: 1, value: 0, unit: "", options: ["Sine", "Triangle", "Square", "Saw"] },
  { key: "waveB", label: "Oscillator B wave", min: 0, max: 3, step: 1, value: 0, unit: "", options: ["Sine", "Triangle", "Square", "Saw"] },
  { key: "ratio", label: "B ratio", min: 0.25, max: 16, step: 0.01, value: 2, unit: "×" },
  { key: "index", label: "B → A depth", min: 0, max: 48, step: 0.1, value: 12, unit: "st" },
  { key: "indexDecay", label: "Depth decay", min: 0.01, max: 6, step: 0.01, value: 0.4, unit: "s", log: true },
  { key: "indexSustain", label: "Depth sustain", min: 0, max: 1, step: 0.01, value: 0.3, unit: "%" },
  { key: "cross", label: "A → B cross-mod", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
  { key: "mixB", label: "Hear B", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
  { key: "noise", label: "Noise", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
  { key: "noiseMode", label: "Noise mode", min: 0, max: 1, step: 1, value: 0, unit: "", options: ["Mix", "AM (ring the level)"] },
  { key: "noiseColor", label: "Noise color", min: 0, max: NOISE_COLORS.length - 1, step: 1, value: 0, unit: "", options: NOISE_COLORS },
  { key: "width", label: "Stereo width", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
  ...FILTER(8000),
  ...ADSR(0.003, 0.4, 0.6, 0.3),
  { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
];

export const VOCAL_PARAMS: InstrumentParam[] = [
  { key: "vowel", label: "Vowel", min: 0, max: VOWELS.length - 1, step: 1, value: 0, unit: "", options: VOWELS.map((v) => v.name) },
  { key: "vowelTo", label: "Moves to vowel", min: 0, max: VOWELS.length - 1, step: 1, value: 0, unit: "", options: VOWELS.map((v) => v.name) },
  { key: "glide", label: "Vowel glide", min: 0.01, max: 4, step: 0.01, value: 0.6, unit: "s", log: true },
  { key: "tract", label: "Tract length", min: 0.6, max: 1.6, step: 0.01, value: 1, unit: "×" },
  { key: "tongueHeight", label: "Tongue height", min: -1, max: 1, step: 0.01, value: 0, unit: "" },
  { key: "tongueFront", label: "Tongue front/back", min: -1, max: 1, step: 0.01, value: 0, unit: "" },
  { key: "lips", label: "Lip rounding", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
  { key: "tenseness", label: "Tenseness", min: 0, max: 1, step: 0.01, value: 0.6, unit: "%" },
  { key: "breath", label: "Breath", min: 0, max: 1, step: 0.01, value: 0.15, unit: "%" },
  { key: "brightness", label: "Brightness", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
  { key: "vibrato", label: "Vibrato", min: 0, max: 1, step: 0.01, value: 0.3, unit: "%" },
  { key: "vibratoRate", label: "Vibrato rate", min: 1, max: 9, step: 0.1, value: 5.5, unit: "Hz" },
  { key: "jitter", label: "Jitter", min: 0, max: 1, step: 0.01, value: 0.2, unit: "%" },
  { key: "consonant", label: "Note starts with", min: 0, max: 4, step: 1, value: 0, unit: "", options: ["Nothing", "Throat click", "“t” burst", "“s” hiss", "“p” puff"] },
  ...ADSR(0.04, 0.3, 0.9, 0.25),
  { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
];

type Preset = { name: string; type: "wavetable" | "fm" | "noise" | "duofm" | "vocal"; params: Record<string, number>; group?: string };

export const EXTRA_PRESETS: Preset[] = [
  { name: "Morph lead", type: "wavetable", params: { table: 0, position: 0.2, sweep: 0.6, sweepTime: 0.8, unison: 3, detune: 14 } },
  { name: "Supersaw", type: "wavetable", params: { table: 0, position: 0.67, sweep: 0, unison: 7, detune: 28, width: 1, attack: 0.01, cutoff: 7000 } },
  { name: "PWM strings", type: "wavetable", params: { table: 1, position: 0.2, sweep: 0, lfoRate: 0.4, lfoDepth: 0.8, unison: 5, detune: 10, attack: 0.4, release: 1.2, cutoff: 4000 } },
  { name: "Sync sweep", type: "wavetable", params: { table: 2, position: 0, sweep: 1, sweepTime: 1.5, unison: 2, detune: 8, cutoff: 12000, resonance: 2 } },
  { name: "Folded bass", type: "wavetable", params: { table: 3, position: 0.4, sweep: -0.4, sweepTime: 0.3, unison: 1, attack: 0.002, decay: 0.3, sustain: 0.6, release: 0.15, cutoff: 2500, gain: 0.6 } },
  { name: "Formant pad", type: "wavetable", params: { table: 8, position: 0, sweep: 1, sweepTime: 4, unison: 5, detune: 9, attack: 0.8, release: 2, cutoff: 6000 } },
  { name: "Harmonic shimmer", type: "wavetable", params: { table: 5, position: 0.1, sweep: 0.7, sweepTime: 3, lfoRate: 0.3, lfoDepth: 0.3, unison: 4, attack: 0.3, release: 1.6 } },
  { name: "Digital bell", type: "wavetable", params: { table: 6, position: 0.5, sweep: 0.5, sweepTime: 0.5, unison: 1, attack: 0.002, decay: 1, sustain: 0, release: 0.8 } },
  { name: "Drawbar organ", type: "wavetable", params: { table: 7, position: 1, sweep: 0, unison: 2, detune: 3, attack: 0.008, decay: 0.05, sustain: 1, release: 0.08, envelope: 0, cutoff: 12000 } },
  { name: "Sample wavetable", type: "wavetable", params: { table: 9, position: 0, sweep: 1, sweepTime: 2, unison: 3 } },
  { name: "FM electric piano", type: "fm", params: { algorithm: 4, ratio1: 1, level1: 1, decay1: 2, sustain1: 0.2, ratio2: 14, level2: 1.2, decay2: 0.25, sustain2: 0, ratio3: 1, level3: 0.8, decay3: 1.5, sustain3: 0.2, ratio4: 1, level4: 1.5, decay4: 0.8, sustain4: 0.1, release: 0.5 } },
  { name: "FM bell", type: "fm", params: { algorithm: 0, ratio1: 1, decay1: 3, sustain1: 0, ratio2: 3.5, level2: 3, decay2: 2, sustain2: 0.1, ratio3: 1.41, level3: 1, decay3: 1, ratio4: 7, level4: 0.5, release: 1.5 } },
  { name: "FM bass", type: "fm", params: { algorithm: 1, ratio1: 1, decay1: 0.6, sustain1: 0.7, ratio2: 1, level2: 4, decay2: 0.15, sustain2: 0.2, ratio3: 2, level3: 1, ratio4: 0.5, level4: 2, decay4: 0.1, sustain4: 0, release: 0.12, gain: 0.6 } },
  { name: "FM brass", type: "fm", params: { algorithm: 2, ratio1: 1, decay1: 1, sustain1: 0.8, ratio2: 1, level2: 2.5, decay2: 0.5, sustain2: 0.6, ratio3: 2, level3: 0.5, ratio4: 3, level4: 0.3, attack: 0.06, release: 0.3 } },
  { name: "FM marimba", type: "fm", params: { algorithm: 4, ratio1: 1, decay1: 0.5, sustain1: 0, ratio2: 10, level2: 2, decay2: 0.05, sustain2: 0, ratio3: 4, level3: 0.3, decay3: 0.3, sustain3: 0, ratio4: 1, level4: 0.5, decay4: 0.2, sustain4: 0, release: 0.3 } },
  { name: "FM organ", type: "fm", params: { algorithm: 7, ratio1: 1, level1: 1, sustain1: 1, ratio2: 2, level2: 0.6, sustain2: 1, ratio3: 3, level3: 0.4, sustain3: 1, ratio4: 4, level4: 0.3, sustain4: 1, attack: 0.01, release: 0.08 } },
  { name: "FM growl", type: "fm", params: { algorithm: 0, ratio1: 1, sustain1: 0.9, ratio2: 0.5, level2: 6, sustain2: 0.8, ratio3: 1, level3: 3, sustain3: 0.7, ratio4: 2, level4: 2, wave4: 2, sustain4: 0.5, release: 0.2 } },
  { name: "Duo FM bass", type: "duofm", params: { waveA: 0, waveB: 0, ratio: 1, index: 18, indexDecay: 0.2, indexSustain: 0.1, cutoff: 3000, attack: 0.002, decay: 0.3, sustain: 0.7, release: 0.12, gain: 0.6 } },
  { name: "Duo FM bell", type: "duofm", params: { ratio: 3.5, index: 24, indexDecay: 1.5, indexSustain: 0, attack: 0.002, decay: 1.5, sustain: 0, release: 1.2 } },
  { name: "Duo FM grit", type: "duofm", params: { waveA: 3, waveB: 2, ratio: 1.5, index: 30, cross: 0.6, mixB: 0.3, noise: 0.25, noiseMode: 1, noiseColor: 7, cutoff: 5000, resonance: 3 } },
  { name: "Duo FM breath lead", type: "duofm", params: { waveA: 1, ratio: 2, index: 8, noise: 0.3, noiseColor: 1, attack: 0.05, sustain: 0.8, cutoff: 4500 } },
  { name: "Choir aah", type: "vocal", params: { vowel: 0, vowelTo: 0, breath: 0.25, vibrato: 0.4, attack: 0.25, release: 0.8 } },
  { name: "Ooh to aah", type: "vocal", params: { vowel: 4, vowelTo: 0, glide: 1.2, vibrato: 0.35, attack: 0.15, release: 0.6 } },
  { name: "Robot talk", type: "vocal", params: { vowel: 1, vowelTo: 2, glide: 0.1, tenseness: 1, vibrato: 0, jitter: 0, consonant: 2, attack: 0.005, release: 0.1 } },
  { name: "Throat singer", type: "vocal", params: { vowel: 7, vowelTo: 3, glide: 2, tract: 1.4, tenseness: 0.9, brightness: 1, vibrato: 0.1 } },
  { name: "Small voice", type: "vocal", params: { vowel: 2, vowelTo: 6, tract: 0.7, breath: 0.35, vibrato: 0.5, consonant: 1 } },
  { name: "Whisper", type: "vocal", params: { vowel: 5, tenseness: 0, breath: 1, vibrato: 0, consonant: 3, attack: 0.08 } },
  { name: "Noise hat", type: "noise", params: { color: 0, filter: 2, cutoff: 7000, keytrack: 0, attack: 0.001, decay: 0.08, sustain: 0, release: 0.05 } },
  { name: "Noise snare", type: "noise", params: { color: 1, filter: 1, cutoff: 1800, resonance: 0.8, keytrack: 0.3, attack: 0.001, decay: 0.18, sustain: 0, release: 0.12 } },
  { name: "Wind", type: "noise", params: { color: 1, filter: 1, cutoff: 900, resonance: 6, keytrack: 1, attack: 1.2, decay: 1, sustain: 0.8, release: 2, width: 1 } },
  { name: "Ocean", type: "noise", params: { color: 2, filter: 0, cutoff: 600, keytrack: 0.5, attack: 2, decay: 2, sustain: 0.6, release: 3, width: 1 } },
  { name: "Noise riser", type: "noise", params: { color: 0, filter: 1, cutoff: 300, resonance: 4, envelope: 1, attack: 3, decay: 0.5, sustain: 1, release: 0.6 } },
  { name: "Plucked noise", type: "noise", params: { color: 0, filter: 0, cutoff: 6000, resonator: 0.95, keytrack: 1, attack: 0.001, decay: 0.05, sustain: 0, release: 1.5 } },
  { name: "Vinyl crackle", type: "noise", params: { color: 6, filter: 1, cutoff: 3000, keytrack: 0, attack: 0.01, sustain: 1, release: 0.3 } },
  { name: "Bit noise", type: "noise", params: { color: 7, filter: 0, cutoff: 9000, keytrack: 1, attack: 0.001, decay: 0.2, sustain: 0.5, release: 0.1 } },
];
