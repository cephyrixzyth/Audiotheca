/**
 * Built-in instruments for MIDI tracks, made from Web Audio nodes so they play
 * the same in realtime and in offline bounces. "synth" is a two-oscillator
 * subtractive synth; "drums" is a synthesized kit mapped to General MIDI drum
 * notes (36 kick, 38 snare, 42 closed hat and so on).
 */

export type InstrumentType = "synth" | "drums";
export type Instrument = { type: InstrumentType; preset: string; params: Record<string, number> };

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

export const INSTRUMENT_PARAMS: Record<InstrumentType, InstrumentParam[]> = {
  synth: [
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
  ],
  drums: [
    { key: "tone", label: "Tone", min: 0, max: 1, step: 0.01, value: 0.5, unit: "%" },
    { key: "decay", label: "Decay", min: 0.25, max: 2, step: 0.01, value: 1, unit: "×" },
    { key: "gain", label: "Level", min: 0, max: 1, step: 0.01, value: 0.7, unit: "%" },
  ],
};

type Preset = { name: string; type: InstrumentType; params: Record<string, number> };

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
];

export function instrumentFromPreset(name: string): Instrument {
  const p = INSTRUMENT_PRESETS.find((x) => x.name === name) ?? INSTRUMENT_PRESETS[0];
  const params: Record<string, number> = {};
  for (const spec of INSTRUMENT_PARAMS[p.type]) params[spec.key] = p.params[spec.key] ?? spec.value;
  return { type: p.type, preset: p.name, params };
}

export const defaultInstrument = () => instrumentFromPreset("Soft keys");

export function clampInstrument(raw: Partial<Instrument> | undefined): Instrument {
  const type: InstrumentType = raw?.type === "drums" ? "drums" : "synth";
  const params: Record<string, number> = {};
  for (const spec of INSTRUMENT_PARAMS[type]) {
    const v = raw?.params?.[spec.key];
    params[spec.key] = typeof v === "number" && Number.isFinite(v) ? Math.min(spec.max, Math.max(spec.min, v)) : spec.value;
  }
  const preset = typeof raw?.preset === "string" ? raw.preset.slice(0, 80) : "";
  return { type, preset, params };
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

/** Starts a note at context time `at`. Call stop() for the note-off. */
export function startVoice(
  ctx: BaseAudioContext,
  inst: Instrument,
  pitch: number,
  velocity: number,
  at: number,
  dest: AudioNode,
): Voice {
  return inst.type === "drums" ? drumVoice(ctx, inst, pitch, velocity, at, dest) : synthVoice(ctx, inst, pitch, velocity, at, dest);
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
): Voice {
  const v = startVoice(ctx, inst, pitch, velocity, at, dest);
  v.stop(at + Math.max(0.005, length));
  return v;
}

/** Seconds a note keeps sounding after its note-off. */
export function releaseTime(inst: Instrument) {
  return inst.type === "drums" ? 1.6 * (inst.params.decay ?? 1) : (inst.params.release ?? 0.25);
}

function synthVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode): Voice {
  const p = inst.params;
  const hz = midiToHz(pitch);
  const wave = WAVES[Math.round(p.wave ?? 2)] ?? "sawtooth";
  const oscs = [-1, 1].map((sign) => new OscillatorNode(ctx, { type: wave, frequency: hz, detune: sign * (p.detune ?? 0) }));
  const filter = new BiquadFilterNode(ctx, { type: "lowpass", Q: p.resonance ?? 1 });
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
    o.connect(filter);
    o.start(at);
  }
  filter.connect(amp).connect(dest);
  let ends = Infinity;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const o of oscs) {
      try {
        o.stop();
      } catch {
        /* already stopped */
      }
      o.disconnect();
    }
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
      for (const o of oscs) o.stop(ends);
    },
    end: () => ends,
    dispose,
  };
}

function drumVoice(ctx: BaseAudioContext, inst: Instrument, pitch: number, velocity: number, at: number, dest: AudioNode): Voice {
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
