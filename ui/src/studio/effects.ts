/** Built-in insert effects: parameter catalog and presets (pure data, no Web Audio). */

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
  | "wavefold";

export type Effect = {
  id: string;
  type: EffectType;
  bypass: boolean;
  params: Record<string, number>;
};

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
};

export const EFFECT_TYPES = Object.keys(EFFECTS) as EffectType[];

/** Note values for tempo-synced delay, in beats. Index 0 means free time. */
export const DELAY_SYNC = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8];
export const DELAY_SYNC_LABELS = ["Off", "1/16", "1/8", "1/8 dotted", "1/4", "1/4 dotted", "1/2", "1 bar", "2 bars"];

export function defaultEffect(type: EffectType, id: string): Effect {
  const params: Record<string, number> = {};
  for (const spec of EFFECTS[type].params) params[spec.key] = spec.value;
  return { id, type, bypass: false, params };
}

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
};

export const USER_PRESET_KEY = "audiotheca.studio.presets";
export type UserPreset = { type: EffectType; name: string; params: Record<string, number> };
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
