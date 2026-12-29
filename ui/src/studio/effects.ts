/** Built-in insert effects: parameter catalog and presets (pure data, no Web Audio). */
import { cleanGraph, defaultGraph } from "./effectGraph";
import type { EffectGraph } from "./effectGraph";

export type EffectType =
  | "eq"
  | "compressor"
  | "gate"
  | "limiter"
  | "reverb"
  | "delay"
  | "chorus"
  | "saturation"
  | "gain"
  | "filter"
  | "lofi"
  | "ringmod"
  | "resonator"
  | "wavefold"
  | "deesser"
  | "humfilter"
  | "multiband"
  | "phaser"
  | "flanger"
  | "tremolo"
  | "exciter"
  | "width"
  | "dyneq"
  | "ducker"
  | "convolver"
  | "amp"
  | "cabinet"
  | "pedal"
  | "wah"
  | "tape"
  | "vocoder"
  | "pitch"
  | "harmonizer"
  | "widener"
  | "formant"
  | "reverser"
  | "grainhold"
  | "vowel"
  | "disperser"
  | "cyclebend"
  | "spring"
  | "ampmodel"
  | "graph";

export type Effect = {
  id: string;
  type: EffectType;
  bypass: boolean;
  params: Record<string, number>;
  /** Sidechain key: the track (or bus) whose signal drives the detector, or the vocoder's carrier. */
  sidechain?: string;
  /** Impulse response: a session source the convolver or cabinet loads. */
  ir?: string;
  /** Timeline spans the effect runs in (seconds); outside them it is bypassed. Unset runs everywhere. */
  regions?: { start: number; end: number }[];
  /** The effect builder's lanes, modulators and macros (type "graph" only). */
  graph?: EffectGraph;
  /** Neural amp model: the id of a model in the session's amp models (type "ampmodel" only). */
  model?: string;
};

/** Effects that can listen to another track. */
export const SIDECHAIN_TYPES: ReadonlySet<EffectType> = new Set(["compressor", "gate", "ducker", "vocoder", "dyneq"]);
/** Effects that can load an impulse response. */
export const IR_TYPES: ReadonlySet<EffectType> = new Set(["convolver", "cabinet"]);
/** Effects that run in an audio worklet (pitch and spectral processing). */
export const WORKLET_TYPES: ReadonlySet<EffectType> = new Set(["pitch", "harmonizer", "widener", "formant", "reverser", "grainhold", "cyclebend", "ampmodel"]);

export type ParamSpec = {
  key: string;
  label: string;
  min: number;
  max: number;
  value: number;
  step: number;
  unit: string;
  /** Log-scaled slider (frequencies, times). */
  log?: boolean;
  /** False when changing it rebuilds a buffer, so it cannot follow automation. */
  automatable?: boolean;
  /** Names for a stepped choice, indexed by value. */
  choices?: string[];
};

const p = (
  key: string,
  label: string,
  min: number,
  max: number,
  value: number,
  step: number,
  unit: string,
  extra: Partial<ParamSpec> = {},
): ParamSpec => ({ key, label, min, max, value, step, unit, automatable: true, ...extra });

const mix = p("mix", "Mix", 0, 1, 0.3, 0.01, "%");

export const EFFECTS: Record<EffectType, { label: string; params: ParamSpec[] }> = {
  eq: {
    label: "EQ (5-band)",
    params: [
      p("hpf", "High-pass", 20, 1000, 20, 1, "Hz", { log: true }),
      p("lowFreq", "Low shelf", 30, 600, 100, 1, "Hz", { log: true }),
      p("lowGain", "Low gain", -18, 18, 0, 0.1, "dB"),
      p("midFreq", "Mid freq", 150, 8000, 1000, 1, "Hz", { log: true }),
      p("midGain", "Mid gain", -18, 18, 0, 0.1, "dB"),
      p("midQ", "Mid Q", 0.2, 10, 1, 0.01, ""),
      p("highFreq", "High shelf", 1500, 18000, 8000, 1, "Hz", { log: true }),
      p("highGain", "High gain", -18, 18, 0, 0.1, "dB"),
    ],
  },
  compressor: {
    label: "Compressor",
    params: [
      p("threshold", "Threshold", -60, 0, -18, 0.1, "dB"),
      p("ratio", "Ratio", 1, 20, 4, 0.1, ":1"),
      p("attack", "Attack", 0.001, 0.2, 0.01, 0.001, "s", { log: true }),
      p("release", "Release", 0.02, 1, 0.2, 0.001, "s", { log: true }),
      p("knee", "Knee", 0, 30, 6, 0.1, "dB"),
      p("makeup", "Makeup", 0, 24, 0, 0.1, "dB"),
    ],
  },
  gate: {
    label: "Gate",
    params: [
      p("threshold", "Threshold", -80, 0, -45, 0.1, "dB"),
      p("range", "Range", -80, 0, -60, 0.1, "dB"),
      p("release", "Release", 0.005, 0.5, 0.08, 0.001, "s", { log: true, automatable: false }),
    ],
  },
  limiter: {
    label: "Limiter",
    params: [
      p("input", "Input gain", 0, 24, 0, 0.1, "dB"),
      p("ceiling", "Ceiling", -12, 0, -1, 0.1, "dB"),
      p("release", "Release", 0.01, 1, 0.1, 0.001, "s", { log: true }),
    ],
  },
  reverb: {
    label: "Reverb",
    params: [
      p("decay", "Decay", 0.2, 8, 1.8, 0.01, "s", { automatable: false }),
      p("predelay", "Pre-delay", 0, 0.2, 0.02, 0.001, "s"),
      p("tone", "Tone", 1000, 18000, 7000, 1, "Hz", { log: true }),
      mix,
    ],
  },
  delay: {
    label: "Delay",
    params: [
      p("time", "Time", 0.01, 2, 0.375, 0.001, "s"),
      p("sync", "Tempo sync", 0, 8, 0, 1, " (off / 1/16 … 2 bars)", { automatable: false }),
      p("feedback", "Feedback", 0, 0.95, 0.35, 0.01, "%"),
      p("tone", "Tone", 500, 18000, 6000, 1, "Hz", { log: true }),
      mix,
    ],
  },
  chorus: {
    label: "Chorus",
    params: [
      p("rate", "Rate", 0.05, 8, 0.8, 0.01, "Hz", { log: true }),
      p("depth", "Depth", 0, 0.01, 0.003, 0.0001, "s"),
      p("delay", "Delay", 0.002, 0.04, 0.012, 0.0001, "s"),
      { ...mix, value: 0.5 },
    ],
  },
  saturation: {
    label: "Saturation",
    params: [
      p("drive", "Drive", 0, 36, 6, 0.1, "dB", { automatable: false }),
      p("output", "Output", -24, 6, -3, 0.1, "dB"),
      { ...mix, value: 1 },
    ],
  },
  gain: {
    label: "Gain / utility",
    params: [p("gain", "Gain", -36, 24, 0, 0.1, "dB")],
  },
  filter: {
    label: "Filter (sweepable)",
    params: [
      p("mode", "Mode", 0, 2, 0, 1, "", { automatable: false, choices: ["Low-pass", "High-pass", "Band-pass"] }),
      p("cutoff", "Cutoff", 20, 20000, 2000, 1, "Hz", { log: true }),
      p("resonance", "Resonance", 0.1, 20, 1, 0.01, ""),
      p("lfoRate", "LFO rate", 0.05, 12, 1, 0.01, "Hz", { log: true }),
      p("lfoDepth", "LFO depth", 0, 4, 0, 0.01, "oct"),
    ],
  },
  lofi: {
    label: "Lo-fi (bit crusher)",
    params: [
      p("bits", "Bits", 2, 16, 8, 1, "bit", { automatable: false }),
      p("tone", "Tone", 300, 20000, 6000, 1, "Hz", { log: true }),
      p("output", "Output", -24, 6, 0, 0.1, "dB"),
      { ...mix, value: 1 },
    ],
  },
  ringmod: {
    label: "Ring modulator",
    params: [p("frequency", "Frequency", 1, 4000, 220, 0.1, "Hz", { log: true }), { ...mix, value: 0.5 }],
  },
  resonator: {
    label: "Resonator",
    params: [
      p("pitch", "Pitch", 40, 2000, 220, 0.1, "Hz", { log: true }),
      p("resonance", "Resonance", 2, 120, 30, 0.1, ""),
      p("output", "Output", -24, 24, 0, 0.1, "dB"),
      { ...mix, value: 0.5 },
    ],
  },
  wavefold: {
    label: "Wavefolder",
    params: [
      p("fold", "Fold", 1, 8, 2, 0.01, "×", { automatable: false }),
      p("output", "Output", -24, 6, -3, 0.1, "dB"),
      { ...mix, value: 1 },
    ],
  },
  deesser: {
    label: "De-esser",
    params: [
      p("frequency", "Frequency", 3000, 12000, 6500, 1, "Hz", { log: true }),
      p("threshold", "Threshold", -60, 0, -30, 0.1, "dB"),
      p("range", "Most reduction", 0, 24, 10, 0.1, "dB", { automatable: false }),
    ],
  },
  humfilter: {
    label: "Hum filter",
    params: [
      p("frequency", "Hum frequency", 40, 70, 50, 0.1, "Hz"),
      p("harmonics", "Harmonics", 1, 8, 5, 1, "", { automatable: false }),
      p("q", "Narrowness", 2, 60, 20, 0.1, ""),
    ],
  },
  multiband: {
    label: "Multiband compressor",
    params: [
      p("lowCross", "Low / mid", 60, 1000, 200, 1, "Hz", { log: true }),
      p("highCross", "Mid / high", 1000, 12000, 3000, 1, "Hz", { log: true }),
      p("lowThreshold", "Low threshold", -60, 0, -24, 0.1, "dB"),
      p("midThreshold", "Mid threshold", -60, 0, -24, 0.1, "dB"),
      p("highThreshold", "High threshold", -60, 0, -24, 0.1, "dB"),
      p("ratio", "Ratio", 1, 20, 3, 0.1, ":1"),
      p("attack", "Attack", 0.001, 0.2, 0.01, 0.001, "s", { log: true }),
      p("release", "Release", 0.02, 1, 0.2, 0.001, "s", { log: true }),
      p("lowGain", "Low gain", -12, 12, 0, 0.1, "dB"),
      p("midGain", "Mid gain", -12, 12, 0, 0.1, "dB"),
      p("highGain", "High gain", -12, 12, 0, 0.1, "dB"),
    ],
  },
  phaser: {
    label: "Phaser",
    params: [
      p("rate", "Rate", 0.02, 8, 0.4, 0.01, "Hz", { log: true }),
      p("depth", "Depth", 0, 4, 2, 0.01, "oct"),
      p("frequency", "Centre", 100, 5000, 700, 1, "Hz", { log: true }),
      p("resonance", "Resonance", 0.3, 10, 1, 0.01, ""),
      { ...mix, value: 0.5 },
    ],
  },
  flanger: {
    label: "Flanger",
    params: [
      p("rate", "Rate", 0.02, 5, 0.25, 0.01, "Hz", { log: true }),
      p("depth", "Depth", 0, 0.005, 0.002, 0.0001, "s"),
      p("delay", "Delay", 0.0005, 0.01, 0.003, 0.0001, "s"),
      p("feedback", "Feedback", -0.95, 0.95, 0.5, 0.01, "%"),
      { ...mix, value: 0.5 },
    ],
  },
  tremolo: {
    label: "Tremolo / auto-pan",
    params: [
      p("mode", "Mode", 0, 1, 0, 1, "", { automatable: false, choices: ["Tremolo", "Auto-pan"] }),
      p("shape", "Shape", 0, 2, 0, 1, "", { automatable: false, choices: ["Smooth", "Square", "Ramp"] }),
      p("rate", "Rate", 0.05, 20, 4, 0.01, "Hz", { log: true }),
      p("depth", "Depth", 0, 1, 0.5, 0.01, "%"),
    ],
  },
  exciter: {
    label: "Exciter",
    params: [
      p("frequency", "Above", 1000, 12000, 3500, 1, "Hz", { log: true }),
      p("drive", "Drive", 0, 36, 12, 0.1, "dB", { automatable: false }),
      p("amount", "Amount", 0, 1, 0.25, 0.01, "%"),
    ],
  },
  width: {
    label: "Stereo width",
    params: [
      p("width", "Width", 0, 2, 1, 0.01, "%"),
      p("output", "Output", -12, 6, 0, 0.1, "dB"),
    ],
  },
  dyneq: {
    label: "Dynamic EQ",
    params: [
      p("b1Freq", "Band 1 freq", 30, 16000, 200, 1, "Hz", { log: true }),
      p("b1Q", "Band 1 Q", 0.3, 12, 1.4, 0.01, ""),
      p("b1Gain", "Band 1 gain", -18, 18, 0, 0.1, "dB"),
      p("b1Threshold", "Band 1 threshold", -60, 0, -24, 0.1, "dB"),
      p("b1Range", "Band 1 dynamic", -18, 18, 0, 0.1, "dB", { automatable: false }),
      p("b2Freq", "Band 2 freq", 30, 16000, 1200, 1, "Hz", { log: true }),
      p("b2Q", "Band 2 Q", 0.3, 12, 1.4, 0.01, ""),
      p("b2Gain", "Band 2 gain", -18, 18, 0, 0.1, "dB"),
      p("b2Threshold", "Band 2 threshold", -60, 0, -24, 0.1, "dB"),
      p("b2Range", "Band 2 dynamic", -18, 18, 0, 0.1, "dB", { automatable: false }),
      p("b3Freq", "Band 3 freq", 30, 16000, 5000, 1, "Hz", { log: true }),
      p("b3Q", "Band 3 Q", 0.3, 12, 1.4, 0.01, ""),
      p("b3Gain", "Band 3 gain", -18, 18, 0, 0.1, "dB"),
      p("b3Threshold", "Band 3 threshold", -60, 0, -24, 0.1, "dB"),
      p("b3Range", "Band 3 dynamic", -18, 18, 0, 0.1, "dB", { automatable: false }),
      p("speed", "Speed", 0.005, 0.5, 0.06, 0.001, "s", { log: true, automatable: false }),
    ],
  },
  ducker: {
    label: "Spectral ducker (sidechain)",
    params: [
      p("amount", "Most ducking", 0, 24, 9, 0.1, "dB", { automatable: false }),
      p("threshold", "Threshold", -60, 0, -36, 0.1, "dB"),
      p("low", "Lowest band", 40, 1000, 120, 1, "Hz", { log: true, automatable: false }),
      p("high", "Highest band", 200, 16000, 8000, 1, "Hz", { log: true, automatable: false }),
      p("speed", "Speed", 0.005, 0.5, 0.05, 0.001, "s", { log: true, automatable: false }),
    ],
  },
  convolver: {
    label: "Convolution reverb",
    params: [
      p("space", "Space", 0, 6, 1, 1, "", { automatable: false, choices: ["Your impulse response", "Room", "Hall", "Plate", "Spring", "Chamber", "Cathedral"] }),
      p("size", "Size / stretch", 0.25, 3, 1, 0.01, "×", { automatable: false }),
      p("start", "IR start", 0, 0.5, 0, 0.001, "s", { automatable: false }),
      p("reverse", "Reverse IR", 0, 1, 0, 1, "", { automatable: false, choices: ["Off", "On"] }),
      p("predelay", "Pre-delay", 0, 0.25, 0.01, 0.001, "s"),
      p("lowCut", "Low cut", 20, 2000, 80, 1, "Hz", { log: true }),
      p("highCut", "High cut", 1000, 20000, 12000, 1, "Hz", { log: true }),
      { ...mix, value: 0.3 },
    ],
  },
  amp: {
    label: "Amp simulator",
    params: [
      p("model", "Amp", 0, 5, 1, 1, "", { automatable: false, choices: ["Clean", "Crunch", "Lead", "High gain", "Bass", "Vintage combo"] }),
      p("gain", "Gain", 0, 48, 18, 0.1, "dB", { automatable: false }),
      p("bass", "Bass", -12, 12, 0, 0.1, "dB"),
      p("mid", "Middle", -12, 12, 0, 0.1, "dB"),
      p("treble", "Treble", -12, 12, 0, 0.1, "dB"),
      p("presence", "Presence", -12, 12, 0, 0.1, "dB"),
      p("master", "Master", -36, 6, -12, 0.1, "dB"),
    ],
  },
  cabinet: {
    label: "Speaker cabinet",
    params: [
      p("model", "Cabinet", 0, 10, 2, 1, "", { automatable: false, choices: ["1x12 open back", "2x12 combo", "4x12 closed", "1x15 bass", "8x10 bass", "Small radio", "Telephone", "Megaphone", "Laptop speaker", "TV speaker", "Your impulse response"] }),
      p("mic", "Mic position", 0, 1, 0.3, 0.01, "%"),
      p("distance", "Mic distance", 0, 1, 0.2, 0.01, "%"),
      p("output", "Output", -24, 12, 0, 0.1, "dB"),
    ],
  },
  pedal: {
    label: "Drive pedal",
    params: [
      p("kind", "Pedal", 0, 4, 0, 1, "", { automatable: false, choices: ["Overdrive", "Distortion", "Fuzz", "Octave fuzz", "Bit fuzz"] }),
      p("drive", "Drive", 0, 48, 18, 0.1, "dB", { automatable: false }),
      p("tone", "Tone", 400, 12000, 3000, 1, "Hz", { log: true }),
      p("level", "Level", -36, 6, -10, 0.1, "dB"),
      { ...mix, value: 1 },
    ],
  },
  wah: {
    label: "Wah / auto-wah",
    params: [
      p("mode", "Mode", 0, 2, 0, 1, "", { automatable: false, choices: ["Pedal", "Auto (follows playing)", "LFO"] }),
      p("position", "Pedal", 0, 1, 0.5, 0.01, "%"),
      p("sensitivity", "Sensitivity", 0, 1, 0.6, 0.01, "%"),
      p("rate", "LFO rate", 0.05, 10, 1.5, 0.01, "Hz", { log: true }),
      p("resonance", "Resonance", 1, 20, 6, 0.1, ""),
      { ...mix, value: 1 },
    ],
  },
  tape: {
    label: "Tape machine",
    params: [
      p("drive", "Drive", 0, 30, 6, 0.1, "dB", { automatable: false }),
      p("wow", "Wow", 0, 1, 0.2, 0.01, "%"),
      p("flutter", "Flutter", 0, 1, 0.15, 0.01, "%"),
      p("bump", "Head bump", 0, 6, 2, 0.1, "dB"),
      p("tone", "High loss", 3000, 20000, 14000, 1, "Hz", { log: true }),
      p("hiss", "Hiss", 0, 1, 0.1, 0.01, "%"),
      { ...mix, value: 1 },
    ],
  },
  vocoder: {
    label: "Vocoder",
    params: [
      p("carrier", "Carrier", 0, 2, 0, 1, "", { automatable: false, choices: ["Built-in synth", "Noise (whisper)", "Sidechain track"] }),
      p("pitch", "Synth pitch", 40, 1000, 110, 0.1, "Hz", { log: true }),
      p("chord", "Synth chord", 0, 4, 0, 1, "", { automatable: false, choices: ["Single", "Fifth", "Octave", "Major", "Minor"] }),
      p("shift", "Formant shift", 0.5, 2, 1, 0.01, "×", { automatable: false }),
      p("release", "Release", 0.005, 0.3, 0.03, 0.001, "s", { log: true, automatable: false }),
      p("output", "Output", -24, 24, 6, 0.1, "dB"),
      { ...mix, value: 1 },
    ],
  },
  pitch: {
    label: "Pitch shifter / octaver",
    params: [
      p("semitones", "Pitch", -12, 12, -12, 1, "st"),
      p("cents", "Fine", -100, 100, 0, 1, "ct"),
      { ...mix, value: 0.5 },
    ],
  },
  harmonizer: {
    label: "Harmonizer",
    params: [
      p("voice1", "Voice 1", -12, 12, 4, 1, "st"),
      p("voice2", "Voice 2", -12, 12, 7, 1, "st"),
      p("level1", "Voice 1 level", -36, 6, -4, 0.1, "dB"),
      p("level2", "Voice 2 level", -36, 6, -6, 0.1, "dB"),
      p("spread", "Spread", 0, 1, 0.6, 0.01, "%"),
      { ...mix, value: 0.5 },
    ],
  },
  widener: {
    label: "Pitch widener",
    params: [
      p("detune", "Detune", 0, 30, 9, 0.1, "ct"),
      p("delay", "Delay", 0, 0.03, 0.012, 0.0001, "s"),
      { ...mix, value: 0.4 },
    ],
  },
  formant: {
    label: "Formant shifter",
    params: [
      p("shift", "Formant", -12, 12, 3, 0.1, "st"),
      p("semitones", "Pitch", -12, 12, 0, 1, "st"),
      { ...mix, value: 1 },
    ],
  },
  reverser: {
    label: "Reverse echo",
    params: [
      p("length", "Window", 0.05, 2, 0.4, 0.001, "s", { automatable: false }),
      p("feedback", "Repeats", 0, 0.9, 0.3, 0.01, "%"),
      { ...mix, value: 0.5 },
    ],
  },
  grainhold: {
    label: "Grain freeze",
    params: [
      p("hold", "Hold", 0, 1, 1, 1, "", { choices: ["Pass through", "Hold"] }),
      p("grain", "Grain", 0.01, 1, 0.12, 0.001, "s", { log: true, automatable: false }),
      p("pitch", "Pitch", -24, 24, 0, 0.01, "st"),
      p("drift", "Drift", 0, 1, 0.2, 0.01, "%"),
      { ...mix, value: 1 },
    ],
  },
  vowel: {
    label: "Vowel tract",
    params: [
      p("vowel", "Vowel (a e i o u)", 0, 4, 0, 0.01, ""),
      p("size", "Throat size", 0.6, 1.6, 1, 0.01, "×"),
      p("resonance", "Resonance", 1, 30, 8, 0.1, "Q", { log: true }),
      p("gain", "Output", -24, 24, 0, 0.1, "dB"),
      { ...mix, value: 1 },
    ],
  },
  disperser: {
    label: "Phase disperser",
    params: [
      p("frequency", "Frequency", 40, 8000, 400, 1, "Hz", { log: true }),
      p("stages", "Stages", 1, 64, 24, 1, "", { automatable: false }),
      p("spread", "Pinch", 0.1, 4, 0.7, 0.01, "Q", { log: true }),
      { ...mix, value: 1 },
    ],
  },
  cyclebend: {
    label: "Wavecycle bender",
    params: [
      p("pitch", "Pitch", -24, 24, 0, 0.01, "st"),
      p("tilt", "Tilt", -1, 1, 0, 0.01, ""),
      p("smooth", "Crossfade", 0, 1, 0.5, 0.01, "%"),
      { ...mix, value: 1 },
    ],
  },
  spring: {
    label: "Spring reverb",
    params: [
      p("tension", "Tension", 15, 90, 38, 0.1, "ms", { automatable: false }),
      p("decay", "Decay", 0, 0.95, 0.7, 0.01, "%"),
      p("chirp", "Chirp", 500, 6000, 2200, 1, "Hz", { log: true }),
      p("tone", "Tone", 1000, 12000, 4500, 1, "Hz", { log: true }),
      p("springs", "Springs", 1, 3, 2, 1, "", { automatable: false }),
      { ...mix, value: 0.3 },
    ],
  },
  ampmodel: {
    label: "Neural amp model",
    params: [
      p("input", "Input", -24, 24, 0, 0.1, "dB"),
      p("bass", "Bass", -12, 12, 0, 0.1, "dB"),
      p("middle", "Middle", -12, 12, 0, 0.1, "dB"),
      p("treble", "Treble", -12, 12, 0, 0.1, "dB"),
      p("output", "Output", -24, 24, 0, 0.1, "dB"),
      p("level", "Level match", 0, 1, 1, 1, "", { automatable: false, choices: ["Off", "On"] }),
      { ...mix, value: 1 },
    ],
  },
  graph: {
    label: "Effect builder",
    params: [
      p("m1", "Macro 1", 0, 1, 0.5, 0.01, "%"),
      p("m2", "Macro 2", 0, 1, 0.5, 0.01, "%"),
      p("m3", "Macro 3", 0, 1, 0.5, 0.01, "%"),
      p("m4", "Macro 4", 0, 1, 0.5, 0.01, "%"),
      p("mix", "Mix", 0, 1, 1, 0.01, "%"),
      p("output", "Output", -24, 12, 0, 0.1, "dB"),
    ],
  },
};

export const EFFECT_TYPES = Object.keys(EFFECTS) as EffectType[];

/** Note values for tempo-synced delay, in beats. Index 0 means free time. */
export const DELAY_SYNC = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8];
export const DELAY_SYNC_LABELS = ["Off", "1/16", "1/8", "1/8 dotted", "1/4", "1/4 dotted", "1/2", "1 bar", "2 bars"];

export function defaultEffect(type: EffectType, id: string): Effect {
  const params: Record<string, number> = {};
  for (const spec of EFFECTS[type].params) params[spec.key] = spec.value;
  return { id, type, bypass: false, params, ...(type === "graph" ? { graph: defaultGraph() } : {}) };
}

/** A fresh id for an effect inside a builder graph. */
export const graphEffectId = () => "g" + Math.random().toString(36).slice(2, 10);

export function paramSpec(type: EffectType, key: string) {
  return EFFECTS[type].params.find((x) => x.key === key);
}

export function clampParam(type: EffectType, key: string, value: number) {
  const spec = paramSpec(type, key);
  if (!spec || !Number.isFinite(value)) return spec?.value ?? 0;
  return Math.max(spec.min, Math.min(spec.max, value));
}

export const PRESETS: Record<EffectType, { name: string; params: Record<string, number> }[]> = {
  eq: [
    { name: "Vocal presence", params: { hpf: 90, lowGain: -2, midFreq: 3000, midGain: 3, midQ: 0.9, highGain: 2 } },
    { name: "Warm low end", params: { hpf: 25, lowFreq: 120, lowGain: 3, midFreq: 400, midGain: -2, midQ: 1.2 } },
    { name: "Telephone", params: { hpf: 400, midFreq: 1500, midGain: 6, midQ: 1.5, highFreq: 3500, highGain: -18 } },
  ],
  compressor: [
    { name: "Gentle glue", params: { threshold: -14, ratio: 2, attack: 0.03, release: 0.25, knee: 10, makeup: 2 } },
    { name: "Vocal", params: { threshold: -20, ratio: 4, attack: 0.005, release: 0.12, knee: 6, makeup: 5 } },
    { name: "Drum smash", params: { threshold: -30, ratio: 10, attack: 0.001, release: 0.08, knee: 0, makeup: 10 } },
  ],
  gate: [
    { name: "Tight drums", params: { threshold: -35, range: -80, release: 0.04 } },
    { name: "Noise floor", params: { threshold: -55, range: -20, release: 0.15 } },
  ],
  limiter: [
    { name: "Master safety", params: { input: 0, ceiling: -1, release: 0.1 } },
    { name: "Loud", params: { input: 8, ceiling: -0.3, release: 0.06 } },
  ],
  reverb: [
    { name: "Small room", params: { decay: 0.6, predelay: 0.005, tone: 8000, mix: 0.2 } },
    { name: "Hall", params: { decay: 3.2, predelay: 0.03, tone: 6000, mix: 0.3 } },
    { name: "Dark plate", params: { decay: 2, predelay: 0.01, tone: 3500, mix: 0.25 } },
  ],
  delay: [
    { name: "Slapback", params: { time: 0.11, sync: 0, feedback: 0.1, tone: 5000, mix: 0.25 } },
    { name: "Quarter note", params: { sync: 4, feedback: 0.35, tone: 6000, mix: 0.25 } },
    { name: "Dotted eighth", params: { sync: 3, feedback: 0.45, tone: 4500, mix: 0.3 } },
  ],
  chorus: [
    { name: "Subtle", params: { rate: 0.5, depth: 0.002, delay: 0.015, mix: 0.4 } },
    { name: "Wide", params: { rate: 1.2, depth: 0.005, delay: 0.02, mix: 0.6 } },
  ],
  saturation: [
    { name: "Tape warmth", params: { drive: 6, output: -3, mix: 1 } },
    { name: "Crunch", params: { drive: 20, output: -10, mix: 0.8 } },
  ],
  gain: [
    { name: "Unity", params: { gain: 0 } },
    { name: "-6 dB pad", params: { gain: -6 } },
  ],
  filter: [
    { name: "Slow sweep", params: { mode: 0, cutoff: 900, resonance: 6, lfoRate: 0.25, lfoDepth: 2 } },
    { name: "Wobble", params: { mode: 0, cutoff: 600, resonance: 10, lfoRate: 4, lfoDepth: 1.5 } },
    { name: "Thin out", params: { mode: 1, cutoff: 600, resonance: 0.8, lfoDepth: 0 } },
  ],
  lofi: [
    { name: "Sampler grit", params: { bits: 12, tone: 9000, output: 0, mix: 1 } },
    { name: "Crushed", params: { bits: 4, tone: 4000, output: -6, mix: 0.8 } },
  ],
  ringmod: [
    { name: "Robot", params: { frequency: 60, mix: 0.7 } },
    { name: "Bell", params: { frequency: 880, mix: 0.4 } },
  ],
  resonator: [
    { name: "String body", params: { pitch: 110, resonance: 60, output: 6, mix: 0.4 } },
    { name: "Metal", params: { pitch: 523, resonance: 100, output: 0, mix: 0.5 } },
  ],
  wavefold: [
    { name: "Soft fold", params: { fold: 1.6, output: -3, mix: 0.6 } },
    { name: "Buzz", params: { fold: 5, output: -9, mix: 1 } },
  ],
  deesser: [
    { name: "Female vocal", params: { frequency: 7500, threshold: -32, range: 8 } },
    { name: "Male vocal", params: { frequency: 5500, threshold: -30, range: 8 } },
    { name: "Strong", params: { frequency: 6500, threshold: -40, range: 16 } },
  ],
  humfilter: [
    { name: "50 Hz mains", params: { frequency: 50, harmonics: 6, q: 20 } },
    { name: "60 Hz mains", params: { frequency: 60, harmonics: 6, q: 20 } },
    { name: "Gentle", params: { frequency: 50, harmonics: 3, q: 40 } },
  ],
  multiband: [
    { name: "Master glue", params: { lowThreshold: -18, midThreshold: -16, highThreshold: -18, ratio: 2, attack: 0.02, release: 0.25 } },
    { name: "Tame the low end", params: { lowCross: 150, lowThreshold: -30, midThreshold: 0, highThreshold: 0, ratio: 4 } },
    { name: "Voice smoother", params: { lowCross: 250, highCross: 4500, lowThreshold: -28, midThreshold: -22, highThreshold: -30, ratio: 3, attack: 0.005, release: 0.12 } },
  ],
  phaser: [
    { name: "Slow swirl", params: { rate: 0.2, depth: 2.5, frequency: 600, resonance: 1.5, mix: 0.5 } },
    { name: "Fast jet", params: { rate: 3, depth: 1.5, frequency: 1200, resonance: 4, mix: 0.5 } },
  ],
  flanger: [
    { name: "Classic sweep", params: { rate: 0.2, depth: 0.002, delay: 0.003, feedback: 0.6, mix: 0.5 } },
    { name: "Metallic", params: { rate: 0.6, depth: 0.001, delay: 0.001, feedback: 0.9, mix: 0.5 } },
  ],
  tremolo: [
    { name: "Vintage amp", params: { mode: 0, shape: 0, rate: 5, depth: 0.5 } },
    { name: "Chop", params: { mode: 0, shape: 1, rate: 8, depth: 1 } },
    { name: "Slow auto-pan", params: { mode: 1, shape: 0, rate: 0.3, depth: 0.8 } },
  ],
  exciter: [
    { name: "Air", params: { frequency: 8000, drive: 12, amount: 0.2 } },
    { name: "Presence", params: { frequency: 3000, drive: 18, amount: 0.3 } },
  ],
  width: [
    { name: "Mono", params: { width: 0 } },
    { name: "Wider", params: { width: 1.5 } },
  ],
  dyneq: [
    { name: "Tame harsh vocal", params: { b2Freq: 3200, b2Q: 2, b2Threshold: -30, b2Range: -6, b3Freq: 7000, b3Threshold: -34, b3Range: -5 } },
    { name: "Boxy guitar", params: { b1Freq: 350, b1Q: 1.5, b1Threshold: -28, b1Range: -5 } },
    { name: "Kick and bass", params: { b1Freq: 60, b1Q: 1.2, b1Threshold: -20, b1Range: -6 } },
    { name: "Lift quiet presence", params: { b2Freq: 2500, b2Q: 1, b2Threshold: -40, b2Range: 4 } },
  ],
  ducker: [
    { name: "Music under voice", params: { amount: 9, threshold: -40, low: 200, high: 6000 } },
    { name: "Bass under kick", params: { amount: 12, threshold: -30, low: 40, high: 300, speed: 0.02 } },
  ],
  convolver: [
    { name: "Studio room", params: { space: 1, size: 0.7, predelay: 0.005, mix: 0.2 } },
    { name: "Concert hall", params: { space: 2, size: 1.4, predelay: 0.025, mix: 0.3 } },
    { name: "Plate", params: { space: 3, size: 1, predelay: 0.01, lowCut: 150, mix: 0.25 } },
    { name: "Spring tank", params: { space: 4, size: 1, mix: 0.3 } },
    { name: "Reverse swell", params: { space: 2, size: 1.2, reverse: 1, mix: 0.4 } },
    { name: "Cathedral", params: { space: 6, size: 2, predelay: 0.04, mix: 0.35 } },
  ],
  amp: [
    { name: "Glassy clean", params: { model: 0, gain: 6, bass: 2, treble: 3, master: -6 } },
    { name: "British crunch", params: { model: 1, gain: 20, mid: 3, master: -12 } },
    { name: "Singing lead", params: { model: 2, gain: 30, mid: 4, presence: 2, master: -16 } },
    { name: "Modern metal", params: { model: 3, gain: 40, bass: 3, mid: -4, treble: 3, master: -20 } },
    { name: "Warm bass", params: { model: 4, gain: 12, bass: 4, mid: 1, treble: -3, master: -8 } },
  ],
  cabinet: [
    { name: "Classic 4x12", params: { model: 2, mic: 0.3, distance: 0.15 } },
    { name: "Open combo", params: { model: 0, mic: 0.5, distance: 0.3 } },
    { name: "Bass fridge", params: { model: 4, mic: 0.2, distance: 0.1 } },
    { name: "Phone call", params: { model: 6, mic: 0, distance: 0 } },
    { name: "Old radio", params: { model: 5, mic: 0.2, distance: 0.1 } },
    { name: "Megaphone", params: { model: 7, mic: 0, distance: 0 } },
  ],
  pedal: [
    { name: "Mild overdrive", params: { kind: 0, drive: 12, tone: 3500, level: -6 } },
    { name: "Hot distortion", params: { kind: 1, drive: 30, tone: 2800, level: -16 } },
    { name: "Vintage fuzz", params: { kind: 2, drive: 36, tone: 2000, level: -18 } },
    { name: "Octave up", params: { kind: 3, drive: 24, tone: 4000, level: -12 } },
  ],
  wah: [
    { name: "Funk auto-wah", params: { mode: 1, sensitivity: 0.7, resonance: 8 } },
    { name: "Slow sweep", params: { mode: 2, rate: 0.5, resonance: 6 } },
    { name: "Half-cocked", params: { mode: 0, position: 0.65, resonance: 7 } },
  ],
  tape: [
    { name: "Studio deck", params: { drive: 4, wow: 0.05, flutter: 0.05, bump: 2, tone: 16000, hiss: 0.03 } },
    { name: "Worn cassette", params: { drive: 10, wow: 0.5, flutter: 0.4, bump: 1, tone: 7000, hiss: 0.3 } },
    { name: "VHS", params: { drive: 8, wow: 0.7, flutter: 0.6, bump: 0, tone: 5000, hiss: 0.4 } },
  ],
  vocoder: [
    { name: "Robot voice", params: { carrier: 0, pitch: 110, chord: 0, mix: 1 } },
    { name: "Choir pad", params: { carrier: 0, pitch: 130.8, chord: 3, release: 0.08, mix: 1 } },
    { name: "Whisper", params: { carrier: 1, mix: 1 } },
    { name: "Talk box (sidechain synth)", params: { carrier: 2, mix: 1 } },
  ],
  pitch: [
    { name: "Octave down", params: { semitones: -12, cents: 0, mix: 0.5 } },
    { name: "Octave up", params: { semitones: 12, cents: 0, mix: 0.4 } },
    { name: "Monster voice", params: { semitones: -5, cents: 0, mix: 1 } },
    { name: "Chipmunk", params: { semitones: 7, cents: 0, mix: 1 } },
  ],
  harmonizer: [
    { name: "Major third and fifth", params: { voice1: 4, voice2: 7 } },
    { name: "Minor third and fifth", params: { voice1: 3, voice2: 7 } },
    { name: "Octaves", params: { voice1: -12, voice2: 12, level1: -8, level2: -10 } },
    { name: "Power chord", params: { voice1: 7, voice2: -5 } },
  ],
  widener: [
    { name: "Vocal double", params: { detune: 8, delay: 0.014, mix: 0.4 } },
    { name: "Huge", params: { detune: 18, delay: 0.022, mix: 0.6 } },
  ],
  formant: [
    { name: "Smaller voice", params: { shift: 4, semitones: 0 } },
    { name: "Bigger voice", params: { shift: -4, semitones: 0 } },
    { name: "Gender swap up", params: { shift: 3, semitones: 5 } },
    { name: "Gender swap down", params: { shift: -3, semitones: -5 } },
  ],
  reverser: [
    { name: "Backwards swell", params: { length: 0.5, feedback: 0.2, mix: 0.5 } },
    { name: "Reverse slap", params: { length: 0.12, feedback: 0, mix: 0.35 } },
  ],
  grainhold: [
    { name: "Frozen pad", params: { hold: 1, grain: 0.25, pitch: 0, drift: 0.3, mix: 1 } },
    { name: "Stutter freeze", params: { hold: 1, grain: 0.04, pitch: 0, drift: 0, mix: 1 } },
    { name: "Octave-up shimmer hold", params: { hold: 1, grain: 0.15, pitch: 12, drift: 0.4, mix: 0.6 } },
  ],
  vowel: [
    { name: "Talking ah", params: { vowel: 0, size: 1, resonance: 8, gain: 0, mix: 1 } },
    { name: "Ee to oo sweep start", params: { vowel: 2, size: 1, resonance: 10, gain: 0, mix: 1 } },
    { name: "Giant throat", params: { vowel: 3, size: 0.7, resonance: 6, gain: 3, mix: 0.8 } },
    { name: "Tiny voice", params: { vowel: 1, size: 1.5, resonance: 12, gain: 0, mix: 1 } },
  ],
  disperser: [
    { name: "Pluck", params: { frequency: 900, stages: 16, spread: 0.7, mix: 1 } },
    { name: "Squelch", params: { frequency: 220, stages: 48, spread: 0.4, mix: 1 } },
    { name: "Laser zap", params: { frequency: 2500, stages: 64, spread: 1.5, mix: 1 } },
    { name: "Subtle smear", params: { frequency: 600, stages: 6, spread: 0.7, mix: 0.5 } },
  ],
  cyclebend: [
    { name: "Octave down cycles", params: { pitch: -12, tilt: 0, smooth: 0.5, mix: 1 } },
    { name: "Bent bright", params: { pitch: 0, tilt: 0.6, smooth: 0.3, mix: 1 } },
    { name: "Hollow tilt", params: { pitch: 7, tilt: -0.5, smooth: 0.7, mix: 0.8 } },
  ],
  spring: [
    { name: "Guitar amp spring", params: { tension: 38, decay: 0.7, chirp: 2200, tone: 4500, springs: 2, mix: 0.3 } },
    { name: "Dub splash", params: { tension: 55, decay: 0.88, chirp: 1500, tone: 3500, springs: 3, mix: 0.45 } },
    { name: "Short tight tank", params: { tension: 22, decay: 0.5, chirp: 3200, tone: 6000, springs: 1, mix: 0.25 } },
  ],
  ampmodel: [
    { name: "Straight in", params: { input: 0, bass: 0, middle: 0, treble: 0, output: 0, level: 1, mix: 1 } },
    { name: "Pushed", params: { input: 9, bass: 1, middle: 2, treble: 1, output: -6, level: 1, mix: 1 } },
    { name: "Dark and smooth", params: { input: 0, bass: 3, middle: -1, treble: -6, output: 0, level: 1, mix: 1 } },
    { name: "Scooped", params: { input: 3, bass: 4, middle: -6, treble: 3, output: 0, level: 1, mix: 1 } },
    { name: "Parallel grit", params: { input: 12, bass: 0, middle: 3, treble: 0, output: -9, level: 1, mix: 0.4 } },
  ],
  // Whole starting graphs are in graphPresets(); these only set the knobs.
  graph: [
    { name: "Macros centered", params: { m1: 0.5, m2: 0.5, m3: 0.5, m4: 0.5, mix: 1, output: 0 } },
    { name: "Half wet", params: { mix: 0.5 } },
  ],
};

export const USER_PRESET_KEY = "audiotheca.studio.presets";
export type UserPreset = { type: EffectType; name: string; params: Record<string, number>; graph?: EffectGraph };
export function readUserPresets(): UserPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(USER_PRESET_KEY) || "[]");
    return Array.isArray(raw)
      ? raw.filter(
          (x): x is UserPreset =>
            x && typeof x.name === "string" && x.type in EFFECTS && typeof x.params === "object",
        )
      : [];
  } catch {
    return [];
  }
}
export function writeUserPresets(presets: UserPreset[]) {
  try {
    localStorage.setItem(USER_PRESET_KEY, JSON.stringify(presets));
  } catch {
    /* storage can be unavailable */
  }
}

/** A named insert chain saved in this browser, to drop onto any strip in one go. */
export type EffectRack = { name: string; effects: { type: EffectType; bypass: boolean; params: Record<string, number>; graph?: EffectGraph }[] };
export const RACK_KEY = "audiotheca.studio.racks";
export const MAX_RACK_EFFECTS = 10;

export function cleanRack(raw: unknown): EffectRack | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { name?: unknown; effects?: unknown };
  if (typeof r.name !== "string" || !r.name.trim() || !Array.isArray(r.effects)) return null;
  const effects = r.effects
    .filter((e): e is { type: EffectType; bypass?: unknown; params?: Record<string, unknown>; graph?: unknown } => !!e && typeof e === "object" && (e as { type?: string }).type! in EFFECTS)
    .slice(0, MAX_RACK_EFFECTS)
    .map((e) => {
      const params: Record<string, number> = {};
      for (const spec of EFFECTS[e.type].params) params[spec.key] = clampParam(e.type, spec.key, Number(e.params?.[spec.key] ?? spec.value));
      return { type: e.type, bypass: e.bypass === true, params, ...(e.type === "graph" ? { graph: cleanGraph(e.graph, graphEffectId) } : {}) };
    });
  return effects.length ? { name: r.name.trim().slice(0, 60), effects } : null;
}

export function readRacks(): EffectRack[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RACK_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.map(cleanRack).filter((r): r is EffectRack => !!r) : [];
  } catch {
    return [];
  }
}

export function writeRacks(racks: EffectRack[]) {
  try {
    localStorage.setItem(RACK_KEY, JSON.stringify(racks));
  } catch {
    /* storage full or blocked */
  }
}

/** Built-in racks: starting points that show how effects combine. */
export const BUILTIN_RACKS: EffectRack[] = [
  { name: "Vocal chain", effects: [
    { type: "eq", bypass: false, params: { ...defaultParams("eq"), hpf: 90, midFreq: 3000, midGain: 2, highGain: 2 } },
    { type: "deesser", bypass: false, params: defaultParams("deesser") },
    { type: "compressor", bypass: false, params: { ...defaultParams("compressor"), threshold: -20, ratio: 3, makeup: 4 } },
    { type: "reverb", bypass: false, params: { ...defaultParams("reverb"), decay: 1.2, mix: 0.15 } },
  ] },
  { name: "Podcast voice", effects: [
    { type: "humfilter", bypass: false, params: defaultParams("humfilter") },
    { type: "eq", bypass: false, params: { ...defaultParams("eq"), hpf: 80, lowGain: -2, midFreq: 3500, midGain: 2 } },
    { type: "gate", bypass: false, params: { ...defaultParams("gate"), threshold: -50, range: -18 } },
    { type: "deesser", bypass: false, params: defaultParams("deesser") },
    { type: "multiband", bypass: false, params: { ...defaultParams("multiband"), lowThreshold: -28, midThreshold: -22, highThreshold: -30 } },
    { type: "limiter", bypass: false, params: { ...defaultParams("limiter"), input: 4, ceiling: -1 } },
  ] },
  { name: "Lo-fi tape", effects: [
    { type: "saturation", bypass: false, params: { ...defaultParams("saturation"), drive: 10, mix: 1 } },
    { type: "lofi", bypass: false, params: { ...defaultParams("lofi"), bits: 12, tone: 7000 } },
    { type: "chorus", bypass: false, params: { ...defaultParams("chorus"), rate: 0.3, depth: 0.0015, mix: 0.35 } },
    { type: "filter", bypass: false, params: { ...defaultParams("filter"), cutoff: 6000, resonance: 0.7 } },
  ] },
  { name: "Space echo", effects: [
    { type: "delay", bypass: false, params: { ...defaultParams("delay"), sync: 3, feedback: 0.55, tone: 3500, mix: 0.35 } },
    { type: "reverb", bypass: false, params: { ...defaultParams("reverb"), decay: 3.5, mix: 0.3 } },
    { type: "width", bypass: false, params: { ...defaultParams("width"), width: 1.4 } },
  ] },
  { name: "Master bus", effects: [
    { type: "eq", bypass: false, params: { ...defaultParams("eq"), hpf: 25 } },
    { type: "multiband", bypass: false, params: { ...defaultParams("multiband"), lowThreshold: -18, midThreshold: -16, highThreshold: -18, ratio: 2 } },
    { type: "exciter", bypass: false, params: { ...defaultParams("exciter"), frequency: 8000, amount: 0.12 } },
    { type: "limiter", bypass: false, params: { ...defaultParams("limiter"), input: 3, ceiling: -1 } },
  ] },
  { name: "Psychedelic guitar", effects: [
    { type: "phaser", bypass: false, params: defaultParams("phaser") },
    { type: "flanger", bypass: false, params: { ...defaultParams("flanger"), mix: 0.3 } },
    { type: "tremolo", bypass: false, params: { ...defaultParams("tremolo"), mode: 1, rate: 0.5, depth: 0.7 } },
    { type: "delay", bypass: false, params: { ...defaultParams("delay"), sync: 4, mix: 0.25 } },
  ] },
];

function defaultParams(type: EffectType) {
  return defaultEffect(type, "").params;
}
