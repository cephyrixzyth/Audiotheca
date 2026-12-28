/**
 * Sound designer: procedural sound effects (whooshes, impacts, risers, UI
 * sounds, weather, machines...) synthesised from a recipe, a few shared
 * controls and a seed. The same spec always renders the same audio, so a
 * generated clip can be opened again, tweaked and rendered again.
 */
import type { ParamSpec } from "./effects";
import { rng } from "./restoreDsp";

export type SfxRecipe =
  | "whoosh"
  | "riser"
  | "downlifter"
  | "impact"
  | "subdrop"
  | "explosion"
  | "laser"
  | "zap"
  | "blip"
  | "click"
  | "coin"
  | "powerup"
  | "alarm"
  | "wind"
  | "rain"
  | "thunder"
  | "ocean"
  | "fire"
  | "drone"
  | "heartbeat"
  | "footsteps"
  | "engine"
  | "glitch"
  | "chime"
  | "bubbles"
  | "door"
  | "static";

export type SfxSpec = { recipe: SfxRecipe; params: Record<string, number>; seed: number };

const p = (key: string, label: string, min: number, max: number, value: number, step: number, unit: string): ParamSpec => ({ key, label, min, max, value, step, unit, automatable: false });

/** Controls every recipe shares. */
export const SFX_PARAMS: ParamSpec[] = [
  p("length", "Length", 0.05, 30, 2, 0.01, "s"),
  p("pitch", "Pitch", -24, 24, 0, 0.1, "st"),
  p("tone", "Brightness", 0, 1, 0.5, 0.01, "%"),
  p("intensity", "Intensity", 0, 1, 0.6, 0.01, "%"),
  p("motion", "Motion", 0, 1, 0.5, 0.01, "%"),
  p("width", "Stereo width", 0, 1, 0.6, 0.01, "%"),
  p("space", "Space", 0, 1, 0.2, 0.01, "%"),
];

export const SFX_RECIPES: Record<SfxRecipe, { label: string; group: string; about: string; length: number }> = {
  whoosh: { label: "Whoosh", group: "Transitions", about: "Air rushing past: a pass-by or a fast camera move.", length: 1.4 },
  riser: { label: "Riser", group: "Transitions", about: "Builds tension up to a drop or a reveal.", length: 4 },
  downlifter: { label: "Downlifter", group: "Transitions", about: "Falls away after a hit or into a breakdown.", length: 3 },
  door: { label: "Sci-fi door", group: "Transitions", about: "A pneumatic slide with a seal at the end.", length: 1.2 },
  impact: { label: "Impact", group: "Hits", about: "A cinematic hit: body, crack and tail.", length: 2.5 },
  subdrop: { label: "Sub drop", group: "Hits", about: "A deep falling sine for drops and trailers.", length: 2.5 },
  explosion: { label: "Explosion", group: "Hits", about: "A blast with debris and a long rumble.", length: 4 },
  thunder: { label: "Thunder", group: "Weather and nature", about: "A crack and rolling rumble.", length: 6 },
  laser: { label: "Laser", group: "Sci-fi and games", about: "A falling, buzzing shot.", length: 0.5 },
  zap: { label: "Electric zap", group: "Sci-fi and games", about: "Crackling arcs of electricity.", length: 1 },
  blip: { label: "UI blip", group: "Interface", about: "A short, friendly confirmation tone.", length: 0.15 },
  click: { label: "UI click", group: "Interface", about: "A tight tick for buttons and toggles.", length: 0.06 },
  coin: { label: "Coin pickup", group: "Sci-fi and games", about: "Two quick rising notes.", length: 0.4 },
  powerup: { label: "Power-up", group: "Sci-fi and games", about: "A rising arpeggio.", length: 0.9 },
  glitch: { label: "Glitch", group: "Sci-fi and games", about: "Stuttering digital errors.", length: 1.5 },
  alarm: { label: "Alarm", group: "Machines", about: "A siren sweeping up and down.", length: 3 },
  engine: { label: "Engine", group: "Machines", about: "A motor idling, revving with Motion.", length: 5 },
  static: { label: "Radio static", group: "Machines", about: "Tuning between stations.", length: 3 },
  drone: { label: "Drone", group: "Atmospheres", about: "A slowly moving bed of detuned tones.", length: 12 },
  wind: { label: "Wind", group: "Weather and nature", about: "Gusting wind.", length: 10 },
  rain: { label: "Rain", group: "Weather and nature", about: "Drops on a bed of steady rain.", length: 10 },
  ocean: { label: "Ocean waves", group: "Weather and nature", about: "Waves rolling in and drawing back.", length: 14 },
  fire: { label: "Fire", group: "Weather and nature", about: "Crackling fire with a low roar.", length: 8 },
  bubbles: { label: "Bubbles", group: "Weather and nature", about: "Bubbles rising in water.", length: 3 },
  heartbeat: { label: "Heartbeat", group: "Foley", about: "Lub-dub; faster with Intensity.", length: 4 },
  footsteps: { label: "Footsteps", group: "Foley", about: "Steps on a hard floor; faster with Motion.", length: 4 },
  chime: { label: "Chime", group: "Interface", about: "A bell-like ping with inharmonic partials.", length: 2.5 },
};

export const SFX_KINDS = Object.keys(SFX_RECIPES) as SfxRecipe[];
export const MAX_SFX_SECONDS = 30;

export function defaultSfx(recipe: SfxRecipe, seed = 1): SfxSpec {
  const params: Record<string, number> = {};
  for (const spec of SFX_PARAMS) params[spec.key] = spec.value;
  params.length = SFX_RECIPES[recipe].length;
  return { recipe, params, seed };
}

export function clampSfx(spec: SfxSpec): SfxSpec {
  const params: Record<string, number> = {};
  for (const s of SFX_PARAMS) {
    const v = spec.params[s.key];
    params[s.key] = Number.isFinite(v) ? Math.max(s.min, Math.min(s.max, v)) : s.value;
  }
  return { recipe: SFX_RECIPES[spec.recipe] ? spec.recipe : "whoosh", params, seed: Math.abs(Math.round(spec.seed)) % 1_000_000_007 };
}

/** A new spec close to `spec`: a new seed and each control nudged by up to `amount`. */
export function vary(spec: SfxSpec, amount: number, seed: number): SfxSpec {
  const r = rng(seed * 7919 + 13);
  const params = { ...spec.params };
  for (const s of SFX_PARAMS) {
    if (s.key === "length" || s.key === "width") continue;
    const range = s.max - s.min;
    params[s.key] = Math.max(s.min, Math.min(s.max, params[s.key] + (r() * 2 - 1) * range * amount * (s.key === "pitch" ? 0.25 : 0.5)));
  }
  return { recipe: spec.recipe, params, seed };
}

/* ---------------- Building blocks ---------------- */

/** Topology-preserving state-variable filter with a cutoff that can change every sample. */
class Svf {
  private s1 = 0;
  private s2 = 0;
  constructor(private rate: number) {}
  run(x: number, cutoff: number, q: number): { lp: number; bp: number; hp: number } {
    const g = Math.tan((Math.PI * Math.min(cutoff, this.rate * 0.45)) / this.rate);
    const k = 1 / Math.max(0.05, q);
    const hp = (x - (k + g) * this.s1 - this.s2) / (1 + g * (k + g));
    const bp = g * hp + this.s1;
    const lp = g * bp + this.s2;
    this.s1 = g * hp + bp;
    this.s2 = g * bp + lp;
    return { lp, bp, hp };
  }
}

const TAU = Math.PI * 2;
const st = (semitones: number) => 2 ** (semitones / 12);
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smoothstep = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

type Ctx = {
  rate: number;
  n: number;
  len: number;
  pitch: number;
  tone: number;
  intensity: number;
  motion: number;
  rand: () => number;
};

/** Renders a mono voice; `pan` gives the stereo position (−1..1) at each sample. */
type Voice = { mono: Float32Array; pan?: (t: number) => number };

function noiseGen(rand: () => number) {
  return () => rand() * 2 - 1;
}

function whoosh(c: Ctx, rising?: "up" | "down"): Voice {
  const out = new Float32Array(c.n);
  const f1 = new Svf(c.rate), f2 = new Svf(c.rate);
  const noise = noiseGen(c.rand);
  const lo = 200 * st(c.pitch), hi = (1500 + 7000 * c.tone) * st(c.pitch);
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n;
    let env: number, sweep: number;
    if (rising === "up") (env = t ** (1.5 + c.motion)), (sweep = t ** 1.2);
    else if (rising === "down") (env = (1 - t) ** (1.5 + c.motion)), (sweep = 1 - t);
    else {
      // Peak a little after the middle, like a pass-by.
      const peak = 0.55 + 0.1 * (c.motion - 0.5);
      env = t < peak ? (t / peak) ** 2 : ((1 - t) / (1 - peak)) ** 1.6;
      sweep = env;
    }
    const f = lo * (hi / lo) ** sweep;
    const x = noise();
    const a = f1.run(x, f, 1.2 + 3 * c.intensity).bp;
    const b = f2.run(x, f * 1.9, 2).bp;
    out[i] = (a + 0.4 * b) * env * 0.9;
  }
  return { mono: out, pan: rising ? undefined : (t) => (t - 0.5) * 1.6 * (0.4 + c.motion) };
}

function riser(c: Ctx, down = false): Voice {
  const v = whoosh(c, down ? "down" : "up");
  const out = v.mono;
  const base = 110 * st(c.pitch);
  const phases = [0, 0, 0];
  const detune = [1, 1.007, 0.993];
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n;
    const k = down ? 1 - t : t;
    const f = base * 2 ** (k * (2 + 2 * c.intensity));
    let saw = 0;
    for (let j = 0; j < 3; j++) {
      phases[j] = (phases[j] + (f * detune[j]) / c.rate) % 1;
      saw += phases[j] * 2 - 1;
    }
    const env = down ? (1 - t) ** 1.5 : t ** 1.8;
    out[i] = out[i] * 0.7 + saw * 0.12 * env * (0.4 + c.tone);
  }
  return { mono: out };
}

function impact(c: Ctx, sub = 1, crack = 1): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate), m = new Svf(c.rate);
  let ph = 0;
  const base = 55 * st(c.pitch);
  const decay = c.len * 0.35;
  for (let i = 0; i < c.n; i++) {
    const s = i / c.rate;
    // Body: a sine falling from two octaves above to the base.
    const freq = base * (1 + 3 * Math.exp(-s * 18));
    ph += (TAU * freq) / c.rate;
    const body = Math.sin(ph) * Math.exp(-s / decay) * sub;
    const burst = noise() * Math.exp(-s * (30 - 20 * c.intensity)) * crack;
    const shaped = f.run(burst, 800 + 9000 * c.tone * Math.exp(-s * 6), 0.8).lp;
    const metal = m.run(burst, 2600 * st(c.pitch * 0.5), 12).bp * 0.5 * c.tone;
    const tail = noise() * 0.06 * Math.exp(-s / (decay * 1.4)) * c.intensity;
    out[i] = Math.tanh((body * 0.9 + shaped * 0.8 + metal + tail) * (1 + 2 * c.intensity));
  }
  return { mono: out };
}

function subdrop(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  let ph = 0;
  const top = 160 * st(c.pitch), bottom = 30 * st(c.pitch);
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n;
    const f = top * (bottom / top) ** (t ** (0.4 + c.motion));
    ph += (TAU * f) / c.rate;
    const env = Math.min(1, i / (c.rate * 0.005)) * (1 - t) ** 0.8;
    out[i] = Math.tanh(Math.sin(ph) * (1 + 2 * c.intensity) + 0.2 * c.tone * Math.sin(2 * ph)) * env * 0.8;
  }
  return { mono: out };
}

function explosion(c: Ctx): Voice {
  const hit = impact({ ...c, pitch: c.pitch - 10 }, 1.2, 1.5).mono;
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate);
  for (let i = 0; i < c.n; i++) {
    const s = i / c.rate, t = i / c.n;
    const cutoff = 200 + 5000 * c.tone * Math.exp(-s * 2.5);
    const rumble = f.run(noise(), cutoff, 0.7).lp * (1 - t) ** 1.2 * 1.4;
    // Debris: sparse crackles that thin out.
    const debris = c.rand() < 0.002 * (1 - t) * (0.5 + c.motion) ? (c.rand() * 2 - 1) * 0.8 : 0;
    hit[i] = Math.tanh(hit[i] * 0.8 + rumble + debris);
  }
  return { mono: hit, pan: () => 0 };
}

function thunder(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate), g = new Svf(c.rate);
  // A few rolling peaks after the first crack.
  const peaks = Array.from({ length: 3 + Math.floor(c.motion * 5) }, () => 0.1 + c.rand() * 0.7);
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n, s = i / c.rate;
    let env = Math.exp(-s * 6) * 1.2;
    for (const pk of peaks) env += 0.6 * Math.exp(-(((t - pk) / 0.06) ** 2));
    env *= (1 - t) ** 0.7;
    const x = noise();
    const low = f.run(x, 120 + 400 * c.tone, 0.8).lp * 2.5;
    const crack = g.run(x, 3000 + 4000 * c.tone, 0.7).bp * Math.exp(-s * 12) * c.intensity;
    out[i] = Math.tanh((low * env + crack) * (0.8 + c.intensity));
  }
  return { mono: out, pan: (t) => Math.sin(t * 5) * 0.4 * c.motion };
}

function laser(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  let ph = 0, mod = 0;
  const top = 2400 * st(c.pitch), bottom = 180 * st(c.pitch);
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n;
    const f = top * (bottom / top) ** (t ** (0.5 + 0.8 * (1 - c.motion)));
    mod += (TAU * f * 0.5) / c.rate;
    ph += (TAU * f * (1 + c.intensity * 0.8 * Math.sin(mod))) / c.rate;
    const sq = Math.sin(ph) > 0 ? 1 : -1;
    out[i] = (Math.sin(ph) * (1 - c.tone) + sq * c.tone * 0.6) * (1 - t) ** 1.5 * Math.min(1, i / 80) * 0.6;
  }
  return { mono: out };
}

function zap(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate);
  let ph = 0;
  let arc = 0;
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n;
    if (c.rand() < 0.0015 * (1 + 4 * c.motion)) arc = 1;
    arc *= 0.9993;
    ph += (TAU * 120 * st(c.pitch)) / c.rate;
    const buzz = Math.sign(Math.sin(ph)) * 0.3 + Math.sin(ph * 3) * 0.2;
    const crack = f.run(noise(), 2500 + 6000 * c.tone, 2).hp;
    out[i] = Math.tanh((buzz * 0.5 + crack * arc * 2) * (0.5 + c.intensity)) * (1 - t) ** 0.4 * 0.7;
  }
  return { mono: out, pan: (t) => Math.sin(t * 37) * 0.5 * c.motion };
}

function tones(c: Ctx, notes: { at: number; semis: number; dur: number }[], wave: "sine" | "square" | "tri", baseHz: number): Voice {
  const out = new Float32Array(c.n);
  for (const note of notes) {
    const start = Math.floor(note.at * c.rate), len = Math.floor(note.dur * c.rate);
    const f = baseHz * st(c.pitch + note.semis);
    let ph = 0;
    for (let i = 0; i < len && start + i < c.n; i++) {
      ph = (ph + f / c.rate) % 1;
      const s = i / c.rate;
      let v = wave === "sine" ? Math.sin(TAU * ph) : wave === "square" ? (ph < 0.5 ? 1 : -1) * 0.5 : 1 - 4 * Math.abs(ph - 0.5);
      v += c.tone * 0.3 * Math.sin(TAU * ph * 2);
      const env = Math.min(1, s / 0.002) * Math.exp(-s / Math.max(0.01, note.dur * (0.25 + 0.5 * c.motion)));
      out[start + i] += v * env * 0.5;
    }
  }
  return { mono: out };
}

function blip(c: Ctx): Voice {
  return tones(c, [{ at: 0, semis: 0, dur: c.len * 0.5 }, { at: c.len * 0.35, semis: 7 + Math.round(c.motion * 5), dur: c.len * 0.65 }], "sine", 880);
}

function click(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate);
  let ph = 0;
  for (let i = 0; i < c.n; i++) {
    const s = i / c.rate;
    ph += (TAU * 1800 * st(c.pitch)) / c.rate;
    out[i] = (Math.sin(ph) * 0.5 + f.run(noise(), 3000 + 8000 * c.tone, 1).bp) * Math.exp(-s * (200 - 120 * c.motion)) * (0.5 + c.intensity * 0.5);
  }
  return { mono: out };
}

function coin(c: Ctx): Voice {
  return tones(c, [{ at: 0, semis: 0, dur: 0.08 }, { at: 0.07, semis: 5, dur: Math.max(0.1, c.len - 0.07) }], "square", 988);
}

function powerup(c: Ctx): Voice {
  const steps = 6 + Math.round(c.motion * 6);
  const scale = [0, 4, 7, 12, 16, 19, 24, 28, 31, 36, 40, 43];
  const step = c.len / (steps + 2);
  return tones(c, Array.from({ length: steps }, (_, i) => ({ at: i * step, semis: scale[i % scale.length], dur: step * 2.5 })), c.tone > 0.5 ? "square" : "tri", 330);
}

function glitch(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  let i = 0;
  while (i < c.n) {
    const len = Math.floor(c.rate * (0.01 + c.rand() * 0.12 * (1.2 - c.motion)));
    const kind = c.rand();
    const f = 100 * st(c.pitch) * 2 ** (c.rand() * 5);
    const repeats = 1 + Math.floor(c.rand() * 4 * c.intensity);
    const grain = new Float32Array(len);
    let ph = 0;
    for (let j = 0; j < len; j++) {
      ph = (ph + f / c.rate) % 1;
      grain[j] = kind < 0.35 ? (ph < 0.5 ? 0.6 : -0.6) : kind < 0.7 ? Math.round((c.rand() * 2 - 1) * 4) / 4 : kind < 0.85 ? Math.sin(TAU * ph) * 0.7 : 0;
    }
    for (let r = 0; r < repeats && i < c.n; r++) for (let j = 0; j < len && i < c.n; j++, i++) out[i] = grain[j] * (c.tone > 0.5 ? 1 : 0.6);
  }
  return { mono: out, pan: (t) => Math.sin(t * 91) * c.motion };
}

function alarm(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  let ph = 0;
  const rate = 0.5 + c.motion * 3;
  for (let i = 0; i < c.n; i++) {
    const s = i / c.rate;
    const f = 600 * st(c.pitch) * (1 + 0.5 * (0.5 - 0.5 * Math.cos(TAU * rate * s)));
    ph += (TAU * f) / c.rate;
    const v = Math.sin(ph) * (1 - c.tone) + Math.sign(Math.sin(ph)) * c.tone * 0.5;
    out[i] = Math.tanh(v * (0.6 + c.intensity)) * 0.6 * Math.min(1, s / 0.02);
  }
  return { mono: out };
}

function engine(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate);
  let ph = 0;
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n;
    // Motion revs the engine up in the middle of the sound.
    const rev = 1 + c.motion * 2.5 * Math.sin(Math.PI * t) ** 2;
    const firing = 30 * st(c.pitch) * rev;
    ph = (ph + firing / c.rate) % 1;
    const pulse = Math.exp(-ph * 8) * 2 - 0.4;
    const body = f.run(pulse + noise() * 0.15 * c.intensity, 300 + 2500 * c.tone * rev * 0.5, 2).lp;
    out[i] = Math.tanh(body * (1 + c.intensity)) * 0.7 * Math.min(1, t * 20) * Math.min(1, (1 - t) * 20);
  }
  return { mono: out };
}

function staticTune(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate), g = new Svf(c.rate);
  let ph = 0;
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n, s = i / c.rate;
    const tune = 0.5 + 0.5 * Math.sin(TAU * (0.3 + c.motion) * s + Math.sin(TAU * 0.13 * s) * 3);
    ph += (TAU * (400 + 2000 * tune) * st(c.pitch)) / c.rate;
    const whistle = Math.sin(ph) * 0.15 * tune ** 4;
    const hiss = f.run(noise(), 1500 + 6000 * c.tone, 0.6).bp * 1.4;
    const crackle = c.rand() < 0.003 ? (c.rand() * 2 - 1) : 0;
    out[i] = g.run(hiss + whistle + crackle, 4000 + 4000 * c.tone, 0.7).lp * (0.4 + 0.6 * c.intensity) * Math.min(1, t * 30) * Math.min(1, (1 - t) * 30);
  }
  return { mono: out };
}

function drone(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const f = new Svf(c.rate);
  const base = 55 * st(c.pitch);
  const voices = [1, 1.5, 2, 2.997, 4.01].map((m, i) => ({ f: base * m * (1 + (c.rand() - 0.5) * 0.004), ph: c.rand(), lvl: 1 / (i + 1) }));
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n, s = i / c.rate;
    let v = 0;
    for (const o of voices) {
      o.ph = (o.ph + o.f / c.rate) % 1;
      v += (o.ph * 2 - 1) * o.lvl;
    }
    const cutoff = 200 + (400 + 3000 * c.tone) * (0.5 + 0.5 * Math.sin(TAU * s * (0.05 + 0.2 * c.motion)));
    out[i] = f.run(v * 0.4, cutoff, 1 + 4 * c.intensity).lp * smoothstep(t * 6) * smoothstep((1 - t) * 6);
  }
  return { mono: out, pan: (t) => Math.sin(TAU * t * 1.3) * 0.5 * c.motion };
}

function wind(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate), g = new Svf(c.rate);
  let gust = 0.5, target = 0.5;
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n;
    if (i % Math.floor(c.rate * 0.5) === 0) target = 0.2 + c.rand() * (0.5 + c.motion);
    gust += (target - gust) * (0.00003 + 0.0001 * c.motion);
    const x = noise();
    const body = f.run(x, (200 + 900 * gust + 1500 * c.tone * gust) * st(c.pitch), 0.8 + 2 * c.intensity * gust).bp;
    const whistle = g.run(x, 900 * st(c.pitch) * (1 + gust), 25).bp * 0.4 * c.tone;
    out[i] = (body * 1.6 + whistle) * gust * smoothstep(t * 8) * smoothstep((1 - t) * 8);
  }
  return { mono: out, pan: (t) => Math.sin(TAU * t * 0.7) * 0.6 * c.motion };
}

function rain(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate);
  const drops = Math.floor(c.len * (40 + 400 * c.intensity));
  for (let d = 0; d < drops; d++) {
    const at = Math.floor(c.rand() * c.n);
    const freq = (1500 + c.rand() * 4000 * (0.4 + c.tone)) * st(c.pitch);
    const len = Math.floor(c.rate * 0.012);
    const amp = 0.05 + c.rand() * 0.25;
    let ph = 0;
    for (let i = 0; i < len && at + i < c.n; i++) {
      ph += (TAU * freq * (1 + i / len)) / c.rate;
      out[at + i] += Math.sin(ph) * amp * Math.exp(-i / (len * 0.2));
    }
  }
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n;
    out[i] = (out[i] + f.run(noise(), 2500 + 5000 * c.tone, 0.5).lp * 0.25 * (0.3 + c.intensity)) * smoothstep(t * 10) * smoothstep((1 - t) * 10);
  }
  return { mono: out };
}

function ocean(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate);
  const period = 7 - 4 * c.motion;
  for (let i = 0; i < c.n; i++) {
    const s = i / c.rate, t = i / c.n;
    const phase = (s / period) % 1;
    const swell = phase < 0.35 ? smoothstep(phase / 0.35) : Math.exp(-(phase - 0.35) * 4);
    out[i] = f.run(noise(), (300 + 3500 * c.tone * swell) * st(c.pitch * 0.5), 0.6).lp * (0.15 + 0.85 * swell) * (0.6 + 0.6 * c.intensity) * smoothstep(t * 8) * smoothstep((1 - t) * 8);
  }
  return { mono: out, pan: (t) => Math.sin(TAU * t * 0.5) * 0.3 };
}

function fire(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const f = new Svf(c.rate), g = new Svf(c.rate);
  let pop = 0;
  for (let i = 0; i < c.n; i++) {
    const t = i / c.n;
    const roar = f.run(noise(), 180 * st(c.pitch) + 300 * c.intensity, 0.7).lp * 1.5;
    if (c.rand() < 0.0006 * (1 + 6 * c.motion)) pop = 0.5 + c.rand() * 0.5;
    pop *= 0.985;
    const crackle = g.run(noise() * pop, 2000 + 5000 * c.tone, 1.5).hp * 2.2;
    out[i] = (roar * (0.3 + 0.5 * c.intensity) + crackle) * smoothstep(t * 10) * smoothstep((1 - t) * 10);
  }
  return { mono: out };
}

function bubbles(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const count = Math.floor(c.len * (6 + 30 * c.intensity));
  for (let b = 0; b < count; b++) {
    const at = Math.floor(c.rand() * c.n * 0.95);
    const len = Math.floor(c.rate * (0.03 + c.rand() * 0.08));
    const f0 = (300 + c.rand() * 900 * (0.5 + c.tone)) * st(c.pitch);
    let ph = 0;
    for (let i = 0; i < len && at + i < c.n; i++) {
      const k = i / len;
      ph += (TAU * f0 * (1 + k * (1 + 2 * c.motion))) / c.rate;
      out[at + i] += Math.sin(ph) * Math.sin(Math.PI * k) * 0.25;
    }
  }
  return { mono: out };
}

function heartbeat(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const bpm = 55 + 80 * c.intensity;
  const beat = 60 / bpm;
  for (let start = 0; start < c.len; start += beat) {
    for (const [offset, level] of [[0, 1], [0.28 * beat, 0.7]] as const) {
      const at = Math.floor((start + offset) * c.rate);
      let ph = 0;
      for (let i = 0; i < c.rate * 0.18 && at + i < c.n; i++) {
        const s = i / c.rate;
        ph += (TAU * 45 * st(c.pitch) * (1 + 1.5 * Math.exp(-s * 30))) / c.rate;
        out[at + i] += Math.tanh(Math.sin(ph) * (1 + c.tone * 2)) * Math.exp(-s * 22) * level * 0.9;
      }
    }
  }
  return { mono: out, pan: () => 0 };
}

function footsteps(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const noise = noiseGen(c.rand);
  const interval = 0.65 - 0.35 * c.motion;
  let side = 1;
  for (let t = 0.05; t < c.len - 0.1; t += interval * (0.9 + c.rand() * 0.2)) {
    side = -side;
    for (const [offset, kind] of [[0, 0], [0.03, 1]] as const) {
      const at = Math.floor((t + offset) * c.rate);
      const f = new Svf(c.rate);
      let ph = 0;
      for (let i = 0; i < c.rate * 0.12 && at + i < c.n; i++) {
        const s = i / c.rate;
        ph += (TAU * 90 * st(c.pitch)) / c.rate;
        const thud = Math.sin(ph) * Math.exp(-s * 40) * (kind ? 0.3 : 0.8);
        const scuff = f.run(noise(), 1500 + 5000 * c.tone, 0.8).bp * Math.exp(-s * (kind ? 60 : 25)) * (0.4 + 0.6 * c.intensity);
        out[at + i] += (thud + scuff) * 0.8;
      }
    }
  }
  return { mono: out };
}

function chime(c: Ctx): Voice {
  const out = new Float32Array(c.n);
  const base = 660 * st(c.pitch);
  const partials = [1, 2.76, 5.4, 8.93, 13.34].map((m, i) => ({ f: base * m, a: 1 / (i + 1) ** (1.6 - c.tone), d: c.len * (0.5 / (i + 1) + 0.1) * (0.5 + c.motion) }));
  for (let i = 0; i < c.n; i++) {
    const s = i / c.rate;
    let v = 0;
    for (const p of partials) v += Math.sin(TAU * p.f * s) * p.a * Math.exp(-s / p.d);
    out[i] = v * 0.35 * Math.min(1, s / 0.001) * (0.5 + 0.5 * c.intensity);
  }
  return { mono: out };
}

function door(c: Ctx): Voice {
  const v = whoosh({ ...c, pitch: c.pitch - 5 }, "down").mono;
  const end = impact({ ...c, len: c.len, pitch: c.pitch + 10, intensity: c.intensity * 0.5 }, 0.4, 0.6).mono;
  const at = Math.floor(c.n * 0.75);
  for (let i = at; i < c.n; i++) v[i] += end[i - at] * 0.7;
  return { mono: v };
}

const RENDER: Record<SfxRecipe, (c: Ctx) => Voice> = {
  whoosh: (c) => whoosh(c),
  riser: (c) => riser(c),
  downlifter: (c) => riser(c, true),
  door,
  impact: (c) => impact(c),
  subdrop,
  explosion,
  thunder,
  laser,
  zap,
  blip,
  click,
  coin,
  powerup,
  glitch,
  alarm,
  engine,
  static: staticTune,
  drone,
  wind,
  rain,
  ocean,
  fire,
  bubbles,
  heartbeat,
  footsteps,
  chime,
};

/** A small stereo room: a few feedback combs and allpasses, different on each side. */
function space(ch: Float32Array[], rate: number, amount: number) {
  if (amount <= 0.001) return ch;
  const combs = [1116, 1188, 1277, 1356].map((d) => Math.round((d * rate) / 44100));
  const allpasses = [556, 441].map((d) => Math.round((d * rate) / 44100));
  return ch.map((x, side) => {
    const spread = side * Math.round((23 * rate) / 44100);
    const wet = new Float32Array(x.length);
    for (const d0 of combs) {
      const d = d0 + spread;
      const buf = new Float32Array(d);
      let k = 0, lp = 0;
      const fb = 0.72 + 0.2 * amount;
      for (let i = 0; i < x.length; i++) {
        const y = buf[k];
        lp = y * 0.7 + lp * 0.3;
        buf[k] = x[i] + lp * fb;
        wet[i] += y * 0.25;
        k = (k + 1) % d;
      }
    }
    for (const d0 of allpasses) {
      const d = d0 + spread;
      const buf = new Float32Array(d);
      let k = 0;
      for (let i = 0; i < wet.length; i++) {
        const b = buf[k];
        const y = -wet[i] + b;
        buf[k] = wet[i] + b * 0.5;
        wet[i] = y;
        k = (k + 1) % d;
      }
    }
    return x.map((s, i) => s * (1 - amount * 0.4) + wet[i] * amount * 0.6);
  });
}

/** Renders a sound effect at `rate` as two channels. */
export function renderSfx(input: SfxSpec, rate = 48000): Float32Array[] {
  const spec = clampSfx(input);
  const v = spec.params;
  // Space adds a tail after the sound itself.
  const tail = v.space > 0.001 ? Math.min(3, 0.4 + v.space * 2.5) : 0;
  const len = v.length;
  const n = Math.max(1, Math.round(len * rate));
  const rand = rng(spec.seed * 2654435761 + SFX_KINDS.indexOf(spec.recipe));
  const voice = RENDER[spec.recipe]({ rate, n, len, pitch: v.pitch, tone: v.tone, intensity: v.intensity, motion: v.motion, rand });
  const total = n + Math.round(tail * rate);
  const left = new Float32Array(total), right = new Float32Array(total);
  // Width: a short decorrelating delay on one side plus the voice's own movement.
  const delay = Math.round(rate * 0.0007 * v.width);
  for (let i = 0; i < n; i++) {
    const s = voice.mono[i] || 0;
    const pan = Math.max(-1, Math.min(1, (voice.pan?.(i / n) ?? 0) * v.width));
    const a = ((pan + 1) * Math.PI) / 4;
    left[i] += s * Math.cos(a) * Math.SQRT2;
    if (i + delay < total) right[i + delay] += s * Math.sin(a) * Math.SQRT2;
  }
  // Short fades so nothing clicks at the edges.
  const fade = Math.min(Math.round(rate * 0.003), Math.floor(n / 4));
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    left[n - 1 - i] *= g;
    right[Math.min(total - 1, n - 1 - i + delay)] *= g;
  }
  let out = space([left, right], rate, v.space);
  let peak = 0;
  for (const c of out) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  const target = 0.708; // -3 dBFS
  if (peak > 0) out = out.map((c) => c.map((s) => (s / peak) * target));
  return out;
}
