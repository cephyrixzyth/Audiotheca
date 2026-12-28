/**
 * Built-in instruments for MIDI tracks, made from Web Audio nodes so they play
 * the same in realtime and in offline bounces. "synth" is a two-oscillator
 * subtractive synth; "drums" is a synthesized kit mapped to General MIDI drum
 * notes (36 kick, 38 snare, 42 closed hat and so on). "sampler" plays an
 * audio source from the session at the note's pitch, and "granular" builds a
 * cloud of short grains from it. Modeled voices use a bank of harmonic,
 * envelope and articulation profiles in the same playback graph.
 */

import { instrumentProfile, instrumentWave, INSTRUMENT_PROFILES, modeledPresets } from "./instrumentCatalog";
import {
  DUO_FM_PARAMS, EXTRA_PRESETS, FM_PARAMS, NOISE_PARAMS, VOCAL_PARAMS, WAVETABLE_PARAMS, duoFmVoice, fmVoice, noiseVoice, applyMod, vocalTractVoice, wavetableVoice,
} from "./synthVoices";
import type { VoiceMod } from "./synthVoices";
export type { VoiceMod };

export type InstrumentType = "synth" | "drums" | "sampler" | "granular" | "modeled" | "wavetable" | "fm" | "duofm" | "noise" | "vocal";
export type Instrument = {
  type: InstrumentType;
  preset: string;
  params: Record<string, number>;
  /** Sampler and granular: the session source they play. */
  sample?: string;
  /**
   * Sampler: slice starts as fractions of the sample. With slices, each key
   * from the root note up plays the next slice at its own pitch.
   */
  slices?: number[];
};
export const SAMPLE_INSTRUMENTS: InstrumentType[] = ["sampler", "granular"];
export const usesSample = (inst?: Pick<Instrument, "type">) => !!inst && SAMPLE_INSTRUMENTS.includes(inst.type);
/** Instruments that can use a sample but play without one (the wavetable reads its frames from it). */
export const takesSample = (inst?: Pick<Instrument, "type" | "params">) => usesSample(inst) || (inst?.type === "wavetable" && Math.round(inst.params?.table ?? 0) === 9);

export type InstrumentParam = {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit: string;
  log?: boolean;
  options?: string[];
};

const WAVES: OscillatorType[] = ["sine", "triangle", "sawtooth", "square"];

const SYNTH_PARAMETERS: InstrumentParam[] = [
    { key: "wave", label: "Wave", min: 0, max: 3, step: 1, value: 2, unit: "", options: ["Sine", "Triangle", "Saw", "Square"] },
    { key: "detune", label: "Detune", min: 0, max: 50, step: 1, value: 8, unit: "cents" },
    { key: "attack", label: "Attack", min: 0.001, max: 4, step: 0.001, value: 0.005, unit: "s", log: true },
    { key: "decay", label: "Decay", min: 0.01, max: 4, step: 0.01, value: 0.3, unit: "s", log: true },
    { key: "sustain", label: "Sustain", min: 0, max: 1, step: 0.01, value: 0.6, unit: "%" },
    { key: "release", label: "Release", min: 0.01, max: 6, step: 0.01, value: 0.25, unit: "s", log: true },
    { key: "cutoff", label: "Cutoff", min: 60, max: 18000, step: 1, value: 4000, unit: "Hz", log: true },
    { key: "resonance", label: "Resonance", min: 0.1, max: 18, step: 0.1, value: 1, unit: "Q" },
    { key: "envelope", label: "Filter envelope", min: 0, max: 1, step: 0.01, value: 0.3, unit: "%" },
    { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
];

/**
 * Parameters every instrument has, under the same names, so one automation
 * lane (on the track, or the session's shared lane on the master) can move
 * the pitch or tone of a synth and a sampler together.
 */
export const SHARED_PARAMS: InstrumentParam[] = [
  { key: "pitch", label: "Pitch", min: -24, max: 24, step: 0.01, value: 0, unit: "st" },
  { key: "tone", label: "Tone", min: -1, max: 1, step: 0.01, value: 0, unit: "" },
];
export const SHARED_KEYS = SHARED_PARAMS.map((p) => p.key);

const OWN_PARAMS: Record<InstrumentType, InstrumentParam[]> = {
  synth: SYNTH_PARAMETERS,
  modeled: [
    { key: "profile", label: "Voice", min: 0, max: INSTRUMENT_PROFILES.length - 1, step: 1, value: 0, unit: "",
      options: INSTRUMENT_PROFILES.map((voice) => voice.name) },
    ...SYNTH_PARAMETERS.filter((param) => param.key !== "wave"),
  ],
  drums: [
    { key: "tone", label: "Tone", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
    { key: "decay", label: "Decay", min: 0.25, max: 2, step: 0.01, value: 1, unit: "×" },
    { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.7, unit: "%" },
  ],
  sampler: [
    { key: "root", label: "Root note", min: 0, max: 127, step: 1, value: 60, unit: "" },
    { key: "start", label: "Start", min: 0, max: 0.99, step: 0.001, value: 0, unit: "%" },
    { key: "end", label: "End", min: 0.01, max: 1, step: 0.001, value: 1, unit: "%" },
    { key: "loop", label: "Loop", min: 0, max: 1, step: 1, value: 0, unit: "", options: ["Off", "On"] },
    { key: "attack", label: "Attack", min: 0.001, max: 4, step: 0.001, value: 0.002, unit: "s", log: true },
    { key: "release", label: "Release", min: 0.01, max: 6, step: 0.01, value: 0.15, unit: "s", log: true },
    { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.7, unit: "%" },
  ],
  granular: [
    { key: "root", label: "Root note", min: 0, max: 127, step: 1, value: 60, unit: "" },
    { key: "position", label: "Position", min: 0, max: 1, step: 0.001, value: 0.3, unit: "%" },
    { key: "spray", label: "Spray", min: 0, max: 1, step: 0.01, value: 0.1, unit: "%" },
    { key: "grain", label: "Grain size", min: 0.01, max: 0.5, step: 0.001, value: 0.08, unit: "s", log: true },
    { key: "density", label: "Density", min: 2, max: 80, step: 0.1, value: 20, unit: "/s", log: true },
    { key: "speed", label: "Scan speed", min: -2, max: 2, step: 0.01, value: 0, unit: "×" },
    { key: "transpose", label: "Transpose", min: -24, max: 24, step: 0.01, value: 0, unit: "st" },
    { key: "jitter", label: "Pitch jitter", min: 0, max: 100, step: 1, value: 8, unit: "cents" },
    { key: "smooth", label: "Grain smoothness", min: 0, max: 1, step: 0.01, value: 1, unit: "%" },
    { key: "regularity", label: "Grain regularity", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
    { key: "width", label: "Stereo width", min: 0, max: 1, step: 0.01, value: 0.6, unit: "%" },
    { key: "attack", label: "Attack", min: 0.001, max: 4, step: 0.001, value: 0.1, unit: "s", log: true },
    { key: "release", label: "Release", min: 0.01, max: 6, step: 0.01, value: 0.8, unit: "s", log: true },
    { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.6, unit: "%" },
  ],
  wavetable: WAVETABLE_PARAMS,
  fm: FM_PARAMS,
  duofm: DUO_FM_PARAMS,
  noise: NOISE_PARAMS,
  vocal: VOCAL_PARAMS,
};

export const INSTRUMENT_PARAMS = Object.fromEntries(
  Object.entries(OWN_PARAMS).map(([type, list]) => [type, [...list, ...SHARED_PARAMS]]),
) as Record<InstrumentType, InstrumentParam[]>;

type Preset = { name: string; type: InstrumentType; params: Record<string, number>; group?: string };

export const INSTRUMENT_PRESETS: Preset[] = [
  { name: "Soft keys", type: "synth", params: { wave: 1, detune: 6, attack: 0.004, decay: 0.8, sustain: 0.35, release: 0.45, cutoff: 3200, resonance: 0.8, envelope: 0.35, gain: 0.55 } },
  { name: "Warm pad", type: "synth", params: { wave: 2, detune: 18, attack: 0.6, decay: 1.2, sustain: 0.8, release: 1.6, cutoff: 1400, resonance: 1.2, envelope: 0.15, gain: 0.35 } },
  { name: "Sub bass", type: "synth", params: { wave: 0, detune: 0, attack: 0.003, decay: 0.2, sustain: 0.9, release: 0.12, cutoff: 900, resonance: 0.7, envelope: 0.1, gain: 0.7 } },
  { name: "Saw bass", type: "synth", params: { wave: 2, detune: 4, attack: 0.002, decay: 0.25, sustain: 0.5, release: 0.1, cutoff: 700, resonance: 6, envelope: 0.6, gain: 0.45 } },
  { name: "Pluck", type: "synth", params: { wave: 2, detune: 10, attack: 0.001, decay: 0.22, sustain: 0, release: 0.2, cutoff: 2400, resonance: 3, envelope: 0.8, gain: 0.5 } },
  { name: "Square lead", type: "synth", params: { wave: 3, detune: 12, attack: 0.01, decay: 0.2, sustain: 0.75, release: 0.2, cutoff: 5200, resonance: 2, envelope: 0.25, gain: 0.35 } },
  { name: "Organ", type: "synth", params: { wave: 0, detune: 2, attack: 0.008, decay: 0.05, sustain: 1, release: 0.08, cutoff: 9000, resonance: 0.5, envelope: 0, gain: 0.5 } },
  { name: "Drum kit", type: "drums", params: { tone: 0.5, decay: 1, gain: 0.7 } },
  { name: "Tight kit", type: "drums", params: { tone: 0.7, decay: 0.6, gain: 0.7 } },
  { name: "Sampler", type: "sampler", params: {} },
  { name: "Sampler (looped)", type: "sampler", params: { loop: 1, attack: 0.02, release: 0.4 } },
  { name: "Granular cloud", type: "granular", params: {} },
  { name: "Granular shimmer", type: "granular", params: { spray: 0.4, grain: 0.18, density: 40, jitter: 30, width: 1, attack: 0.6, release: 2.5, gain: 0.5 } },
  { name: "Granular stutter", type: "granular", params: { spray: 0, grain: 0.03, density: 12, jitter: 0, width: 0.2, attack: 0.002, release: 0.1, gain: 0.7 } },
  ...modeledPresets(),
  ...EXTRA_PRESETS,
];

export function instrumentFromPreset(name: string): Instrument {
  const p = INSTRUMENT_PRESETS.find((x) => x.name === name) ?? INSTRUMENT_PRESETS[0];
  const params: Record<string, number> = {};
  for (const spec of INSTRUMENT_PARAMS[p.type]) params[spec.key] = p.params[spec.key] ?? spec.value;
  return { type: p.type, preset: p.name, params };
}

export const defaultInstrument = () => instrumentFromPreset("Soft keys");

export function clampInstrument(raw: Partial<Instrument> | undefined): Instrument {
  const type: InstrumentType = raw?.type && raw.type in INSTRUMENT_PARAMS ? raw.type : "synth";
  const params: Record<string, number> = {};
  for (const spec of INSTRUMENT_PARAMS[type]) {
    const v = raw?.params?.[spec.key];
    params[spec.key] = typeof v === "number" && Number.isFinite(v) ? Math.min(spec.max, Math.max(spec.min, v)) : spec.value;
  }
  const preset = typeof raw?.preset === "string" ? raw.preset.slice(0, 80) : "";
  const sample = (usesSample({ type }) || type === "wavetable") && typeof raw?.sample === "string" && raw.sample ? { sample: raw.sample.slice(0, 80) } : {};
  const slices = type === "sampler" && Array.isArray(raw?.slices)
    ? [...new Set(raw.slices.filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x < 1))].sort((a, b) => a - b).slice(0, 128)
    : [];
  return { type, preset, params, ...sample, ...(slices.length ? { slices } : {}) };
}

export const midiToHz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);
const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
export const noteName = (pitch: number) => NAMES[((pitch % 12) + 12) % 12] + (Math.floor(pitch / 12) - 1);
export const isBlackKey = (pitch: number) => [1, 3, 6, 8, 10].includes(((pitch % 12) + 12) % 12);

export const DRUM_NAMES: Record<number, string> = {
  35: "Kick 2",
  36: "Kick",
  37: "Side stick",
  38: "Snare",
  39: "Clap",
  40: "Snare 2",
  41: "Low tom",
  42: "Closed hat",
  43: "Low tom 2",
  44: "Pedal hat",
  45: "Mid tom",
  46: "Open hat",
  47: "Mid tom 2",
  48: "High tom",
  49: "Crash",
  50: "High tom 2",
  51: "Ride",
  56: "Cowbell",
};

/** A sounding note. stop() starts the release at a context time. */
export type Voice = { stop: (at: number) => void; end: () => number; dispose: () => void };

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
function noise(ctx: BaseAudioContext) {
  let b = noiseCache.get(ctx);
  if (b) return b;
  b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 1.5), ctx.sampleRate);
  const d = b.getChannelData(0);
  let seed = 22222;
  for (let i = 0; i < d.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    d[i] = (seed / 0x3fffffff - 1) * 0.9;
  }
  noiseCache.set(ctx, b);
  return b;
}

/** Starts a note at context time `at`. Call stop() for the note-off. `mod` carries the track's shared pitch and a note's pitch bend. */
export function startVoice(
  ctx: BaseAudioContext,
  inst: Instrument,
  pitch: number,
  velocity: number,
  at: number,
  dest: AudioNode,
  sample?: AudioBuffer,
  mod?: VoiceMod,
): Voice {
  switch (inst.type) {
    case "drums": return drumVoice(ctx, inst, pitch, velocity, at, dest, mod);
    case "sampler": return samplerVoice(ctx, inst, pitch, velocity, at, dest, sample, mod);
    case "granular": return granularVoice(ctx, inst, pitch, velocity, at, dest, sample, mod);
    case "wavetable": return wavetableVoice(ctx, inst, pitch, velocity, at, dest, sample, mod);
    case "fm": return fmVoice(ctx, inst, pitch, velocity, at, dest, mod);
    case "duofm": return duoFmVoice(ctx, inst, pitch, velocity, at, dest, mod);
    case "noise": return noiseVoice(ctx, inst, pitch, velocity, at, dest, mod);
    case "vocal": return vocalTractVoice(ctx, inst, pitch, velocity, at, dest, mod);
    default: return synthVoice(ctx, inst, pitch, velocity, at, dest, mod);
  }
}

/** Plays a note of known length (scheduled playback and bounces). */
export function playNote(
  ctx: BaseAudioContext,
  inst: Instrument,
  pitch: number,
  velocity: number,
  at: number,
  length: number,
  dest: AudioNode,
  sample?: AudioBuffer,
  mod?: VoiceMod,
): Voice {
  const v = startVoice(ctx, inst, pitch, velocity, at, dest, sample, mod);
  v.stop(at + Math.max(0.005, length));
  return v;
}

/** Seconds a note keeps sounding after its note-off. */
export function releaseTime(inst: Instrument) {
  if (inst.type === "drums") return 1.6 * (inst.params.decay ?? 1);
  // A grain that starts during the release still plays out its length.
  if (inst.type === "granular") return (inst.params.release ?? 0.8) + (inst.params.grain ?? 0.08);
  if (inst.type === "noise" && (inst.params.resonator ?? 0) > 0) return (inst.params.release ?? 0.3) + 2;
  return (inst.params.release ?? 0.25) * 1.6;
}

function synthVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode, mod?: VoiceMod): Voice {
  const p = inst.params;
  const hz = midiToHz(pitch);
  const wave = WAVES[Math.round(p.wave ?? 2)] ?? "sawtooth";
  const oscs = [-1, 1].map((sign) => new OscillatorNode(ctx, { type: wave, frequency: hz, detune: sign * (p.detune ?? 0) }));
  const modeled = inst.type === "modeled" ? instrumentProfile(p.profile ?? 0) : null;
  if (modeled) {
    const periodic = instrumentWave(ctx, p.profile ?? 0);
    for (const oscillator of oscs) oscillator.setPeriodicWave(periodic);
  }
  const filter = new BiquadFilterNode(ctx, { type: "lowpass", Q: p.resonance ?? 1 });
  const sources: AudioScheduledSourceNode[] = [...oscs];
  const modulation: AudioNode[] = [];
  if (modeled?.noise) {
    const breath = ctx.createBufferSource();
    breath.buffer = noise(ctx);
    breath.loop = true;
    const level = ctx.createGain();
    level.gain.value = modeled.noise;
    breath.connect(level).connect(filter);
    breath.start(at, (pitch % 19) * 0.05);
    sources.push(breath);
    modulation.push(level);
  }
  if (modeled?.vibrato) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 4.7 + velocity;
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(0, at);
    depth.gain.linearRampToValueAtTime(modeled.vibrato, at + 0.17);
    lfo.connect(depth);
    for (const oscillator of oscs) depth.connect(oscillator.detune);
    lfo.start(at);
    sources.push(lfo);
    modulation.push(depth);
  }
  const amp = ctx.createGain();
  const peak = (p.gain ?? 0.5) * (0.15 + 0.85 * velocity) * 0.5;
  const attack = Math.max(0.001, p.attack ?? 0.005);
  const decay = Math.max(0.01, p.decay ?? 0.3);
  const sustain = p.sustain ?? 0.6;
  const release = Math.max(0.01, p.release ?? 0.25);
  const cutoff = p.cutoff ?? 4000;
  const envAmount = p.envelope ?? 0.3;
  const top = Math.min(ctx.sampleRate / 2 - 100, cutoff * (1 + envAmount * 6 * (0.5 + velocity / 2)));
  amp.gain.setValueAtTime(0, at);
  amp.gain.linearRampToValueAtTime(peak, at + attack);
  amp.gain.setTargetAtTime(peak * sustain, at + attack, decay / 3);
  filter.frequency.setValueAtTime(cutoff, at);
  filter.frequency.linearRampToValueAtTime(top, at + attack);
  filter.frequency.setTargetAtTime(cutoff + (top - cutoff) * sustain * 0.3, at + attack, decay / 3);
  for (const o of oscs) {
    applyMod(mod, o);
    o.connect(filter);
    o.start(at);
  }
  filter.connect(amp).connect(dest);
  let ends = Infinity;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const o of sources) {
      try {
        o.stop();
      } catch {
        /* already stopped */
      }
      o.disconnect();
    }
    modulation.forEach((node) => node.disconnect());
    filter.disconnect();
    amp.disconnect();
  };
  oscs[0].onended = dispose;
  return {
    stop(when: number) {
      const t = Math.max(when, at + 0.002);
      amp.gain.cancelScheduledValues(t);
      filter.frequency.cancelScheduledValues(t);
      // Hold the value the envelope reached, then release from there.
      const held = t < at + attack ? peak * ((t - at) / attack) : peak * sustain + (peak - peak * sustain) * Math.exp((-3 * (t - at - attack)) / decay);
      amp.gain.setValueAtTime(held, t);
      amp.gain.setTargetAtTime(0, t, release / 4);
      ends = t + release * 1.6 + 0.02;
      for (const o of sources) o.stop(ends);
    },
    end: () => ends,
    dispose,
  };
}

function drumVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode, mod?: VoiceMod): Voice {
  const tone = inst.params.tone ?? 0.5;
  const decayScale = inst.params.decay ?? 1;
  const level = (inst.params.gain ?? 0.7) * (0.2 + 0.8 * velocity);
  const out = ctx.createGain();
  out.gain.value = level;
  out.connect(dest);
  const nodes: AudioNode[] = [out];
  const sources: AudioScheduledSourceNode[] = [];
  let length = 0.2;
  const env = (peak: number, time: number, node: AudioNode) => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0005, at + time);
    node.connect(g).connect(out);
    nodes.push(g, node);
    length = Math.max(length, time);
    return g;
  };
  const osc = (type: OscillatorType, from: number, to: number, sweep: number) => {
    const o = new OscillatorNode(ctx, { type, frequency: from });
    o.frequency.setValueAtTime(from, at);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, to), at + sweep);
    applyMod(mod, o);
    sources.push(o);
    return o;
  };
  const hiss = (type: BiquadFilterType, freq: number, q = 0.8) => {
    const n = new AudioBufferSourceNode(ctx, { buffer: noise(ctx) });
    const f = new BiquadFilterNode(ctx, { type, frequency: freq, Q: q });
    n.connect(f);
    sources.push(n);
    nodes.push(n);
    return f;
  };
  const d = decayScale;
  const kind = drumKind(pitch);
  if (kind === "kick") {
    env(1, 0.45 * d, osc("sine", 140 + tone * 60, 42, 0.12));
    env(0.25, 0.02, hiss("highpass", 3000));
  } else if (kind === "snare") {
    env(0.5, 0.16 * d, osc("triangle", 260 + tone * 80, 160, 0.06));
    env(0.8, 0.22 * d, hiss("highpass", 1200 + tone * 1500));
  } else if (kind === "clap") {
    const f = hiss("bandpass", 1100 + tone * 800, 1.5);
    const g = ctx.createGain();
    for (let i = 0; i < 4; i++) {
      const t = at + i * 0.011;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(i === 3 ? 0.9 : 0.6, t + 0.001);
      g.gain.exponentialRampToValueAtTime(0.001, t + (i === 3 ? 0.2 * d : 0.01));
    }
    f.connect(g).connect(out);
    nodes.push(f, g);
    length = 0.25 * d;
  } else if (kind === "hat" || kind === "open") {
    env(0.45, (kind === "open" ? 0.5 : 0.06) * d, hiss("highpass", 7000 + tone * 3000, 0.7));
  } else if (kind === "cymbal") {
    env(0.4, 1.4 * d, hiss("highpass", 5000 + tone * 3000, 0.5));
    env(0.15, 1.2 * d, hiss("bandpass", 9000, 2));
  } else if (kind === "tom") {
    const base = 80 + (pitch - 41) * 18 + tone * 40;
    env(0.9, 0.35 * d, osc("sine", base * 1.6, base, 0.2));
  } else if (kind === "cowbell") {
    env(0.35, 0.3 * d, osc("square", 540, 540, 0.01));
    env(0.35, 0.3 * d, osc("square", 800, 800, 0.01));
  } else {
    env(0.6, 0.12 * d, osc("triangle", midiToHz(pitch), midiToHz(pitch), 0.01));
  }
  const ends = at + length + 0.05;
  for (const s of sources) {
    s.start(at);
    s.stop(ends);
  }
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
    }
    for (const n of nodes) n.disconnect();
  };
  if (sources[0]) sources[0].onended = dispose;
  // Drums are one-shots: note-off does not cut them, except an open hat choked by a closed one.
  return { stop: () => undefined, end: () => ends, dispose };
}

function drumKind(pitch: number) {
  if (pitch === 35 || pitch === 36) return "kick";
  if (pitch === 38 || pitch === 40 || pitch === 37) return "snare";
  if (pitch === 39) return "clap";
  if (pitch === 42 || pitch === 44) return "hat";
  if (pitch === 46) return "open";
  if (pitch === 49 || pitch === 51 || pitch === 52 || pitch === 55 || pitch === 57 || pitch === 59) return "cymbal";
  if (pitch >= 41 && pitch <= 50) return "tom";
  if (pitch === 56) return "cowbell";
  return "other";
}

const silent: Voice = { stop: () => undefined, end: () => 0, dispose: () => undefined };

/** An attack and release envelope shared by the sample instruments. */
function ampEnvelope(ctx: BaseAudioContext, peak: number, attack: number, at: number) {
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, at);
  amp.gain.linearRampToValueAtTime(peak, at + attack);
  const release = (t: number, length: number) => {
    const held = t < at + attack ? peak * Math.max(0, (t - at) / attack) : peak;
    amp.gain.cancelScheduledValues(t);
    amp.gain.setValueAtTime(held, t);
    amp.gain.setTargetAtTime(0, t, length / 4);
  };
  return { amp, release };
}

function samplerVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode, sample?: AudioBuffer, mod?: VoiceMod): Voice {
  if (!sample) return silent;
  const p = inst.params;
  const attack = Math.max(0.001, p.attack ?? 0.002);
  const releaseLength = Math.max(0.01, p.release ?? 0.15);
  // A sliced sampler plays one slice per key, from the root note up, at the slice's own pitch.
  const slice = inst.slices?.length ? pitch - Math.round(p.root ?? 60) : -1;
  if (inst.slices?.length && (slice < 0 || slice >= inst.slices.length)) return silent;
  const src = new AudioBufferSourceNode(ctx, { buffer: sample, playbackRate: slice >= 0 ? 1 : 2 ** ((pitch - (p.root ?? 60)) / 12) });
  const offset = Math.min(sample.duration - 0.001, (slice >= 0 ? inst.slices![slice] : (p.start ?? 0)) * sample.duration);
  // The part of the sample that plays: start to end (the loop, when looping).
  const endAt = slice >= 0 ? (inst.slices![slice + 1] ?? Math.min(1, p.end ?? 1)) : Math.min(1, p.end ?? 1);
  const stop = Math.max(offset + 0.001, endAt * sample.duration);
  if (p.loop) {
    src.loop = true;
    src.loopStart = offset;
    src.loopEnd = stop;
  }
  const { amp, release } = ampEnvelope(ctx, (p.gain ?? 0.7) * (0.2 + 0.8 * velocity), attack, at);
  src.connect(amp).connect(dest);
  applyMod(mod, src);
  if (p.loop) src.start(at, offset);
  else src.start(at, offset, stop - offset);
  let ends = p.loop ? Infinity : at + (stop - offset) / src.playbackRate.value + 0.01;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    try {
      src.stop();
    } catch {
      /* already stopped */
    }
    src.disconnect();
    amp.disconnect();
  };
  src.onended = dispose;
  return {
    stop(when: number) {
      const t = Math.max(when, at + 0.002);
      release(t, releaseLength);
      ends = Math.min(ends, t + releaseLength * 1.6 + 0.02);
      src.stop(ends);
    },
    end: () => ends,
    dispose,
  };
}

/** A small seeded random generator, so a bounce renders the same grains every time. */
function seeded(seed: number) {
  let x = (seed * 2654435761) >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

/** Hann window for one grain. */
/**
 * Grain envelopes by smoothness: 1 is a full raised-cosine (Hann) window,
 * 0 is nearly square with only short fades at the edges (a Tukey window).
 */
const WINDOWS = new Map<number, Float32Array>();
function grainWindow(smooth: number): Float32Array {
  const key = Math.round(Math.min(1, Math.max(0, smooth)) * 20);
  let w = WINDOWS.get(key);
  if (w) return w;
  w = new Float32Array(64);
  const taper = Math.max(0.06, key / 20); // fraction of the grain spent fading in and out
  for (let i = 0; i < w.length; i++) {
    const x = i / (w.length - 1);
    const edge = Math.min(x, 1 - x) / (taper / 2);
    w[i] = edge >= 1 ? 1 : Math.sin((Math.PI / 2) * edge) ** 2;
  }
  WINDOWS.set(key, w);
  return w;
}

function granularVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode, sample?: AudioBuffer, mod?: VoiceMod): Voice {
  if (!sample) return silent;
  const p = inst.params;
  const rand = seeded(Math.round(at * 1000) * 131 + pitch);
  const grain = Math.min(0.5, Math.max(0.01, p.grain ?? 0.08));
  const every = 1 / Math.max(2, p.density ?? 20);
  const rate = 2 ** ((pitch - (p.root ?? 60) + (p.transpose ?? 0)) / 12);
  const span = sample.duration;
  const start = (p.position ?? 0.3) * span;
  // Scan speed moves the read position through the sample while the note holds (1 = real time, negative = backwards).
  const speed = p.speed ?? 0;
  const centreAt = (t: number) => {
    const c = start + (t - at) * speed;
    return ((c % span) + span) % span;
  };
  const window = grainWindow(p.smooth ?? 1);
  const regular = Math.min(1, Math.max(0, p.regularity ?? 0));
  const spray = (p.spray ?? 0.1) * span * 0.5;
  const attack = Math.max(0.001, p.attack ?? 0.1);
  const releaseLength = Math.max(0.01, p.release ?? 0.8);
  // Overlapping grains add up, so their level falls as density × size rises.
  const overlap = Math.max(1, grain / every);
  const { amp, release } = ampEnvelope(ctx, ((p.gain ?? 0.6) * (0.2 + 0.8 * velocity)) / Math.sqrt(overlap), attack, at);
  amp.connect(dest);
  const live = new Set<AudioBufferSourceNode>();
  let next = at;
  let until = Infinity;
  const pump = (to: number) => {
    const limit = Math.min(to, until);
    while (next < limit) {
      const g = ctx.createGain();
      const pan = new StereoPannerNode(ctx, { pan: (rand() * 2 - 1) * (p.width ?? 0.6) });
      const src = new AudioBufferSourceNode(ctx, { buffer: sample, playbackRate: rate * 2 ** (((rand() * 2 - 1) * (p.jitter ?? 0)) / 1200) });
      const pos = Math.min(span - 0.001, Math.max(0, centreAt(next) + (rand() * 2 - 1) * spray));
      src.connect(g).connect(pan).connect(amp);
      applyMod(mod, src);
      g.gain.setValueCurveAtTime(window, next, grain);
      src.start(next, pos, grain * src.playbackRate.value);
      src.stop(next + grain + 0.005);
      src.onended = () => {
        live.delete(src);
        src.disconnect();
        g.disconnect();
        pan.disconnect();
      };
      live.add(src);
      next += every * (1 + (rand() - 0.5) * 0.5 * (1 - regular));
    }
  };
  // Realtime voices keep a little scheduled ahead; offline renders schedule when the note ends.
  let timer: ReturnType<typeof setInterval> | undefined;
  if (!(typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext)) {
    pump(ctx.currentTime + 0.3);
    timer = setInterval(() => pump(ctx.currentTime + 0.3), 100);
  }
  let ends = Infinity;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (timer) clearInterval(timer);
    for (const n of live) {
      try {
        n.stop();
      } catch {
        /* already stopped */
      }
    }
    amp.disconnect();
  };
  return {
    stop(when: number) {
      const t = Math.max(when, at + 0.002);
      release(t, releaseLength);
      ends = t + releaseLength * 1.6 + grain;
      until = t + releaseLength * 1.6;
      pump(until);
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    end: () => ends,
    dispose,
  };
}
