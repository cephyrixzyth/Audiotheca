type Family = "Keys" | "Strings" | "Winds" | "Brass" | "Percussion" | "Synthesizers";
type Envelope = [attack: number, decay: number, sustain: number, release: number];

type Profile = {
  name: string;
  family: Family;
  partials: number[];
  envelope: Envelope;
  brightness: number;
  noise: number;
  vibrato: number;
};

function profile(
  name: string, family: Family, partials: number[], envelope: Envelope,
  brightness: number, noise = 0, vibrato = 0,
): Profile {
  return { name, family, partials, envelope, brightness, noise, vibrato };
}

/** Profile positions are stored as part of an instrument's parameters. Append new profiles at the end. */
export const INSTRUMENT_PROFILES = [
  profile("Concert grand", "Keys", [1, 0.64, 0.34, 0.33, 0.19, 0.16, 0.09], [0.004, 1.35, 0.14, 0.36], 7400),
  profile("Upright piano", "Keys", [1, 0.76, 0.27, 0.44, 0.18, 0.2, 0.08], [0.003, 0.84, 0.11, 0.22], 4600),
  profile("Tine electric piano", "Keys", [1, 0.08, 0.34, 0.04, 0.18, 0.03, 0.06], [0.005, 1.15, 0.12, 0.4], 3400),
  profile("Clavinet", "Keys", [1, 0.65, 0.46, 0.23, 0.32, 0.21, 0.17, 0.15], [0.002, 0.25, 0.16, 0.09], 4800),
  profile("Tonewheel organ", "Keys", [1, 0.41, 0.64, 0.14, 0.25, 0.15, 0.04, 0.11], [0.011, 0.12, 0.9, 0.08], 5800, 0, 4),
  profile("Harpsichord", "Keys", [1, 0.83, 0.65, 0.49, 0.36, 0.26, 0.23, 0.15], [0.002, 0.58, 0.025, 0.11], 6900),
  profile("Celesta", "Keys", [1, 0.025, 0.13, 0.035, 0.26, 0.05, 0.11], [0.005, 0.7, 0.045, 0.42], 6200),
  profile("Marimba", "Percussion", [1, 0.06, 0.13, 0.25, 0.02, 0.07], [0.004, 0.43, 0.015, 0.23], 3000),
  profile("Acoustic guitar", "Strings", [1, 0.42, 0.28, 0.2, 0.14, 0.16, 0.07], [0.001, 0.81, 0.06, 0.19], 5000, 0.013),
  profile("Electric guitar", "Strings", [1, 0.32, 0.59, 0.22, 0.34, 0.21, 0.18, 0.07], [0.002, 0.63, 0.17, 0.28], 3800),
  profile("Electric bass", "Strings", [1, 0.43, 0.21, 0.08, 0.09, 0.035, 0.04], [0.002, 0.72, 0.3, 0.15], 2000),
  profile("Upright bass", "Strings", [1, 0.66, 0.25, 0.13, 0.06, 0.052, 0.045], [0.006, 0.49, 0.22, 0.13], 1200),
  profile("Violin", "Strings", [1, 0.72, 0.53, 0.62, 0.35, 0.29, 0.31, 0.24], [0.083, 0.31, 0.78, 0.29], 7200, 0.02, 12),
  profile("Viola", "Strings", [1, 0.91, 0.54, 0.38, 0.35, 0.22, 0.19, 0.17], [0.1, 0.34, 0.78, 0.32], 5400, 0.024, 11),
  profile("Cello", "Strings", [1, 0.92, 0.79, 0.49, 0.3, 0.22, 0.16], [0.1, 0.52, 0.8, 0.39], 4100, 0.016, 9),
  profile("Concert harp", "Strings", [1, 0.34, 0.13, 0.093, 0.07, 0.015], [0.004, 1.6, 0.035, 0.56], 4400),
  profile("Flute", "Winds", [1, 0.23, 0.09, 0.04, 0.015], [0.08, 0.36, 0.79, 0.29], 4700, 0.08, 14),
  profile("Clarinet", "Winds", [1, 0.04, 0.46, 0.03, 0.21, 0.012, 0.09], [0.056, 0.33, 0.86, 0.18], 5300, 0.06, 5),
  profile("Alto saxophone", "Winds", [1, 0.59, 0.67, 0.37, 0.28, 0.24, 0.15, 0.2], [0.06, 0.37, 0.77, 0.24], 5500, 0.08, 8),
  profile("Trumpet", "Brass", [1, 0.82, 0.7, 0.61, 0.53, 0.38, 0.34, 0.29], [0.041, 0.23, 0.78, 0.17], 7700, 0.04, 8),
  profile("Trombone", "Brass", [1, 0.93, 0.55, 0.41, 0.35, 0.27, 0.24, 0.13], [0.062, 0.3, 0.8, 0.19], 6300, 0.035, 6),
  profile("French horn", "Brass", [1, 0.78, 0.44, 0.19, 0.17, 0.08, 0.03], [0.095, 0.32, 0.81, 0.26], 4200, 0.022, 5),
  profile("Acoustic tom", "Percussion", [1, 0.44, 0.1, 0.07, 0.03, 0.01], [0.001, 0.19, 0, 0.09], 1450, 0.16),
  profile("Electronic kick", "Percussion", [1, 0.12, 0.047, 0.015, 0.005], [0.001, 0.27, 0, 0.12], 1100, 0.04),
  profile("Conga", "Percussion", [1, 0.25, 0.81, 0.17, 0.12, 0.05], [0.001, 0.14, 0, 0.095], 2900, 0.19),
  profile("Claves", "Percussion", [1, 0.05, 0.08, 0.24, 0.19, 0.08], [0.001, 0.055, 0, 0.055], 6200, 0.15),
  profile("Shaker", "Percussion", [0.13, 0.19, 0.49, 0.43, 0.64, 0.57, 0.72, 0.67], [0.003, 0.11, 0.015, 0.09], 9000, 0.77),
  profile("Analog brass synth", "Synthesizers", [1, 0.57, 0.38, 0.24, 0.22, 0.14, 0.12, 0.08], [0.105, 0.39, 0.69, 0.35], 4100, 0, 5),
  profile("FM bell voice", "Synthesizers", [1, 0.02, 0.62, 0.14, 0.03, 0.41, 0.11, 0.21], [0.003, 0.79, 0.105, 0.51], 8100),
  profile("Additive pad", "Synthesizers", [1, 0.29, 0.14, 0.33, 0.14, 0.02, 0.23, 0.03], [0.32, 0.82, 0.66, 0.84], 5900, 0, 8),
];

export function instrumentProfile(index: number): Profile {
  return INSTRUMENT_PROFILES[Math.round(index)] ?? INSTRUMENT_PROFILES[0];
}

export function modeledPresets() {
  return INSTRUMENT_PROFILES.flatMap((voice, index) => {
    const [attack, decay, sustain, release] = voice.envelope;
    const articulation = voice.family === "Percussion" ? 0.24 : 0.36;
    const params = {
      profile: index, attack, decay, sustain, release, cutoff: voice.brightness, gain: articulation,
      detune: voice.family === "Synthesizers" ? 7 : 1,
    };
    return [
      { name: voice.name, type: "modeled" as const, group: voice.family, params },
      {
        name: voice.name + " · Live", type: "modeled" as const, group: voice.family,
        params: { ...params, attack: Math.max(0.001, attack * 0.8), cutoff: voice.brightness * 1.25, detune: params.detune + 3, release: release * 1.25 },
      },
    ];
  });
}

const waveBanks = new WeakMap<BaseAudioContext, Map<number, PeriodicWave>>();
export function instrumentWave(context: BaseAudioContext, index: number) {
  let bank = waveBanks.get(context);
  if (!bank) {
    bank = new Map();
    waveBanks.set(context, bank);
  }
  const number = Math.round(index);
  const existing = bank.get(number);
  if (existing) return existing;
  const harmonics = new Float32Array([0, ...instrumentProfile(number).partials]);
  const wave = context.createPeriodicWave(new Float32Array(harmonics.length), harmonics);
  bank.set(number, wave);
  return wave;
}
