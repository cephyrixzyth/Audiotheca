/**
 * Restoration and clean-up for clips: a chain of repair modules that render
 * offline (in a worker) from the original audio, plus an audio health check
 * that finds problems and suggests the modules that fix them.
 *
 * The chain lives on the rendered source (`Source.repair`), so it can be
 * changed and rendered again from the original at any time.
 */
import type { ParamSpec } from "./effects";
import { renderShifts } from "./pitchEdit";
import type { PitchShift } from "./pitchEdit";
import { integratedLoudness, samplePeak } from "./loudness";
import {
  biquad,
  dbToGain,
  envelope,
  gainToDb,
  interpolateGap,
  median,
  powerFrames,
  quantile,
  residual,
  sqrtHann,
  fftInPlace,
  frameAt,
  frameStart,
  stftProcess,
  stftSize,
  zeroPhase,
} from "./restoreDsp";
import {
  SPEED_FIXES,
  addRoom,
  bandwidthExtend,
  dehumTracking,
  deplosive,
  derustle,
  detectCutoff,
  detectTuning,
  dewind,
  estimateDecay,
  fillAmbience,
  noiseDensity,
  resample,
  roomTone,
  spectralVoice,
  stftFrames,
  timeShift,
  voiceWith,
  widenMono,
  wowFlutter,
  type VoiceModel,
} from "./restoreTools";

export type RepairKind =
  | "dc"
  | "dehum"
  | "declick"
  | "decrackle"
  | "declip"
  | "dethump"
  | "denoise"
  | "dehiss"
  | "dereverb"
  | "deess"
  | "gate"
  | "leveler"
  | "stereo"
  | "breath"
  | "match"
  | "spectral"
  | "normalize"
  | "speed"
  | "wow"
  | "dewind"
  | "derustle"
  | "deplosive"
  | "mouth"
  | "bandwidth"
  | "ambience"
  | "align"
  | "dialogue"
  | "enhance"
  | "redraw"
  | "pitch";

/** A time and frequency rectangle in the original audio, in seconds and Hz. */
export type SpectralRegion = { start: number; end: number; low: number; high: number };

export type RepairStep = {
  id: string;
  kind: RepairKind;
  /** False skips the module without removing it. */
  on: boolean;
  params: Record<string, number>;
  /** Spectral edits: the area to work on. */
  region?: SpectralRegion;
  /** Noise reduction: learn the noise from this stretch of the original, in seconds. */
  learn?: [number, number];
  /** Tone match: the reference's level in each of MATCH_BANDS bands, in dB, and its name. */
  curve?: number[];
  reference?: string;
  /** Tone match: the reference's reverb time in seconds. */
  t60?: number;
  /** Room tone: another clip's noise floor in each of MATCH_BANDS bands, in dB. */
  noise?: number[];
  /** Waveform pencil: the drawn samples from region.start, at the clip's rate. */
  points?: number[];
  /** Pitch correction: the notes moved, in the original's seconds. */
  shifts?: PitchShift[];
};

/** Longest stretch the waveform pencil can redraw, in samples. */
export const MAX_REDRAW_POINTS = 9600;

/** Models the chain can use when they are loaded (the voice model runs in the worker). */
export type RepairModels = { voice?: VoiceModel };

export type RepairChain = { from: string; steps: RepairStep[] };

const p = (key: string, label: string, min: number, max: number, value: number, step: number, unit: string, extra: Partial<ParamSpec> = {}): ParamSpec => ({
  key, label, min, max, value, step, unit, automatable: false, ...extra,
});
const onOff = (key: string, label: string, value: number) => p(key, label, 0, 1, value, 1, "", { choices: ["Off", "On"] });

export type RepairGroup = "One-click" | "Clicks and clipping" | "Noise" | "Voice" | "Tone and room" | "Speed and pitch" | "Level and channels" | "Spectral";
export const REPAIR_GROUPS: RepairGroup[] = ["One-click", "Clicks and clipping", "Noise", "Voice", "Tone and room", "Speed and pitch", "Level and channels", "Spectral"];

export const REPAIRS: Record<RepairKind, { label: string; group: RepairGroup; about: string; params: ParamSpec[] }> = {
  dc: {
    label: "DC offset and rumble",
    group: "Tone and room",
    about: "Centres the waveform and filters out sub-sonic rumble, turntable and handling noise.",
    params: [p("rumble", "Rumble filter", 0, 200, 30, 1, "Hz"), onOff("dc", "Remove DC offset", 1)],
  },
  dehum: {
    label: "De-hum",
    group: "Noise",
    about: "Removes mains hum and buzz at 50 or 60 Hz (or any frequency) and up to 40 harmonics. It can follow a hum that drifts, or use fixed narrow notches.",
    params: [
      p("base", "Hum frequency", 0, 3, 0, 1, "", { choices: ["Detect", "50 Hz", "60 Hz", "Custom"] }),
      p("custom", "Custom frequency", 20, 500, 120, 0.1, "Hz", { log: true }),
      p("harmonics", "Harmonics", 1, 40, 8, 1, ""),
      p("method", "Method", 0, 1, 1, 1, "", { choices: ["Notch filters", "Follow the drift and subtract"] }),
      p("width", "Notch width", 0.5, 8, 2, 0.1, "Hz"),
      onOff("odd", "Odd harmonics only", 0),
    ],
  },
  declick: {
    label: "De-click",
    group: "Clicks and clipping",
    about: "Finds clicks, pops and digital ticks and rebuilds the damaged samples from the audio on either side.",
    params: [
      p("sensitivity", "Sensitivity", 0, 100, 50, 1, ""),
      p("width", "Longest click", 0.2, 10, 2, 0.1, "ms"),
      onOff("protect", "Protect attacks", 1),
    ],
  },
  decrackle: {
    label: "De-crackle",
    group: "Clicks and clipping",
    about: "Removes the dense, tiny clicks of worn records, shellac and cylinders.",
    params: [p("amount", "Amount", 0, 100, 50, 1, ""), p("width", "Longest crackle", 0.05, 2, 0.5, 0.05, "ms")],
  },
  declip: {
    label: "De-clip",
    group: "Clicks and clipping",
    about: "Redraws the tops of clipped waveforms so distorted peaks sound round again.",
    params: [
      p("threshold", "Clip level", -12, 0, 0, 0.1, "dB"),
      onOff("auto", "Find clip level", 1),
      onOff("room", "Make room for peaks", 1),
    ],
  },
  dethump: {
    label: "De-thump",
    group: "Clicks and clipping",
    about: "Takes out low thumps: mic bumps, plosives, footsteps on the stand and record scratches' low pops.",
    params: [p("sensitivity", "Sensitivity", 0, 100, 50, 1, ""), p("below", "Below", 40, 300, 120, 1, "Hz", { log: true }), p("depth", "Reduction", 0, 40, 24, 1, "dB")],
  },
  denoise: {
    label: "Noise reduction",
    group: "Noise",
    about: "Lowers steady background noise (hiss, air conditioning, fans, room tone) by learning its spectrum.",
    params: [
      p("reduction", "Reduction", 0, 40, 12, 0.5, "dB"),
      p("sensitivity", "Sensitivity", -12, 12, 0, 0.5, "dB"),
      p("smoothing", "Smoothing", 0, 1, 0.5, 0.01, "%"),
      p("profile", "Noise profile", 0, 2, 0, 1, "", { choices: ["Automatic", "Learned", "Adaptive (follows changing noise)"] }),
    ],
  },
  dehiss: {
    label: "De-hiss",
    group: "Noise",
    about: "Lowers tape and preamp hiss in the high frequencies only, leaving the body of the sound alone.",
    params: [p("reduction", "Reduction", 0, 30, 10, 0.5, "dB"), p("above", "Above", 1000, 12000, 3000, 10, "Hz", { log: true }), p("sensitivity", "Sensitivity", -12, 12, 0, 0.5, "dB")],
  },
  dereverb: {
    label: "De-reverb",
    group: "Tone and room",
    about: "Reduces the room's reverb tail on voices and instruments recorded in echoey spaces.",
    params: [
      p("amount", "Late reverb", 0, 1, 0.5, 0.01, "%"),
      p("early", "Early reflections", 0, 1, 0, 0.01, "%"),
      p("time", "Room decay", 0.2, 5, 1, 0.05, "s"),
      p("floor", "Most reduction", 0, 30, 15, 0.5, "dB"),
    ],
  },
  deess: {
    label: "De-ess",
    group: "Tone and room",
    about: "Softens harsh s, sh and t sounds in vocals without dulling the rest.",
    params: [p("frequency", "Frequency", 3000, 12000, 6000, 10, "Hz", { log: true }), p("threshold", "Threshold", -60, 0, -30, 0.5, "dB"), p("reduction", "Most reduction", 0, 24, 8, 0.5, "dB")],
  },
  gate: {
    label: "Noise gate",
    group: "Level and channels",
    about: "Turns the gaps between phrases down so room noise and spill stop between words.",
    params: [p("threshold", "Threshold", -90, -10, -55, 0.5, "dB"), p("reduction", "Reduction", 0, 60, 15, 0.5, "dB"), p("release", "Release", 0.02, 1, 0.15, 0.01, "s")],
  },
  leveler: {
    label: "Leveler",
    group: "Level and channels",
    about: "Rides the level so quiet and loud passages (or near and far speakers) even out.",
    params: [
      p("target", "Target level", -40, -6, -20, 0.5, "dB"),
      p("boost", "Most boost", 0, 24, 9, 0.5, "dB"),
      p("cut", "Most cut", 0, 24, 9, 0.5, "dB"),
      p("speed", "Speed", 0.2, 5, 1, 0.05, "s"),
    ],
  },
  stereo: {
    label: "Stereo repair",
    group: "Level and channels",
    about: "Lines up channels that arrive at different times (tape azimuth, two mics), fixes a reversed channel, keeps one channel, or widens mono into stereo that still folds back to mono.",
    params: [
      onOff("align", "Align channels", 1),
      onOff("polarity", "Fix reversed polarity", 1),
      p("output", "Output", 0, 5, 0, 1, "", { choices: ["Stereo", "Mono (both)", "Left only", "Right only", "Swap left and right", "Widen mono to stereo"] }),
      p("width", "Widening", 0, 1, 0.5, 0.01, "%"),
    ],
  },
  breath: {
    label: "Breath control",
    group: "Tone and room",
    about: "Turns breaths between phrases down without cutting them, so voices sound close but not gasping.",
    params: [p("reduction", "Reduction", 0, 30, 10, 0.5, "dB"), p("sensitivity", "Sensitivity", 0, 100, 50, 1, "")],
  },
  match: {
    label: "Tone match",
    group: "Tone and room",
    about: "Gives this clip the tonal balance, and if you like the room, of another clip, for dialogue recorded on different mics or days.",
    params: [p("amount", "Amount", 0, 1, 0.7, 0.01, "%"), p("limit", "Most change", 1, 18, 9, 0.5, "dB"), p("room", "Match the room", 0, 1, 0, 0.01, "%")],
  },
  spectral: {
    label: "Spectral edit",
    group: "Spectral",
    about: "Works on one area of the spectrogram: a cough, a phone ring, a chair squeak, a bird, a whistle.",
    params: [
      p("mode", "Action", 0, 5, 1, 1, "", { choices: ["Turn down", "Repair from surroundings", "Remove", "Keep only this", "Patch from just before", "Rebuild the waveform"] }),
      p("amount", "Turn down by", 0, 60, 24, 0.5, "dB"),
      p("harmonics", "Harmonics too", 1, 16, 1, 1, ""),
    ],
  },
  normalize: {
    label: "Normalize",
    group: "Level and channels",
    about: "Sets the finished level, by peak or by loudness.",
    params: [p("mode", "By", 0, 1, 0, 1, "", { choices: ["Peak", "Loudness"] }), p("peak", "Peak", -24, 0, -1, 0.1, "dB"), p("lufs", "Loudness", -36, -6, -16, 0.5, "LUFS")],
  },
  speed: {
    label: "Speed and pitch fix",
    group: "Speed and pitch",
    about: "Fixes recordings transferred at the wrong speed or sample rate, by a known mistake, by cents, or by tuning the music to A = 440 Hz.",
    params: [
      p("fix", "Transfer mistake", 0, SPEED_FIXES.length - 1, 0, 1, "", { choices: SPEED_FIXES.map((f) => f.label) }),
      p("cents", "Fine pitch", -1200, 1200, 0, 1, "cents"),
      onOff("tune", "Tune to A = 440 Hz", 0),
    ],
  },
  wow: {
    label: "Wow and flutter",
    group: "Speed and pitch",
    about: "Takes out the wobbling pitch of worn tape, off-centre records and stretched belts, by following a steady tone (a pilot or bias tone, hum, a held note) or the music.",
    params: [
      p("method", "Follow", 0, 1, 1, 1, "", { choices: ["A steady tone", "The music"] }),
      p("tone", "Tone (0 finds it)", 0, 20000, 0, 0.1, "Hz"),
      p("amount", "Correction", 0, 1, 1, 0.01, "%"),
      onOff("drift", "Also correct slow speed drift", 0),
    ],
  },
  dewind: {
    label: "De-wind",
    group: "Noise",
    about: "Turns down wind rumble on outdoor mics. With two mics it also removes the low sound only one of them picked up.",
    params: [p("amount", "Amount", 0, 1, 0.8, 0.01, "%"), p("cutoff", "Up to", 100, 1000, 400, 1, "Hz", { log: true }), p("sensitivity", "Sensitivity", 0, 100, 50, 1, "")],
  },
  derustle: {
    label: "De-rustle",
    group: "Voice",
    about: "Turns down clothing rustle and cable noise on lavalier mics without dulling the voice.",
    params: [p("amount", "Amount", 0, 1, 0.8, 0.01, "%"), p("sensitivity", "Sensitivity", 0, 100, 50, 1, "")],
  },
  deplosive: {
    label: "De-plosive",
    group: "Voice",
    about: "Softens p and b pops: the low bursts of air that hit a close mic.",
    params: [p("sensitivity", "Sensitivity", 0, 100, 50, 1, ""), p("below", "Below", 60, 300, 150, 1, "Hz", { log: true }), p("amount", "Amount", 0, 1, 0.85, 0.01, "%")],
  },
  mouth: {
    label: "Mouth de-click",
    group: "Voice",
    about: "Removes lip smacks, tongue clicks and saliva crackle from close-miked voices.",
    params: [p("sensitivity", "Sensitivity", 0, 100, 50, 1, ""), p("width", "Longest click", 0.05, 2, 0.6, 0.05, "ms"), p("above", "Look above", 1000, 8000, 2500, 10, "Hz", { log: true })],
  },
  bandwidth: {
    label: "Restore lost highs",
    group: "Tone and room",
    about: "Rebuilds the top end that MP3s, phone lines, AM radio and old tape cut off, and can fill the holes lossy codecs leave.",
    params: [
      p("cutoff", "Cut-off (0 finds it)", 0, 20000, 0, 10, "Hz"),
      p("amount", "Amount", 0, 1, 0.7, 0.01, "%"),
      p("rolloff", "Fall-off", 0, 24, 6, 0.5, "dB/oct"),
      onOff("codec", "Smooth codec artefacts", 0),
    ],
  },
  ambience: {
    label: "Room tone fill",
    group: "Tone and room",
    about: "Fills dead silences and gated gaps with matching room tone, or lays another clip's room tone under this one so edits and takes match.",
    params: [
      p("mode", "Where", 0, 1, 0, 1, "", { choices: ["Gaps and silences", "Under everything"] }),
      p("from", "Room tone from", 0, 2, 0, 1, "", { choices: ["This clip's quietest parts", "The learned range", "Another clip"] }),
      p("level", "Level", -24, 12, 0, 0.5, "dB"),
    ],
  },
  align: {
    label: "Time align",
    group: "Level and channels",
    about: "Moves the clip by a fraction of a millisecond or more, and flips its polarity, so two mics on one source stop cancelling each other.",
    params: [p("shift", "Move by", -50, 50, 0, 0.001, "ms"), onOff("invert", "Flip polarity", 0)],
  },
  dialogue: {
    label: "Dialogue isolate",
    group: "Voice",
    about: "Splits the voice from what is around it, with separate levels for the voice, its room reverb and the background.",
    params: [
      p("voice", "Voice", -60, 12, 0, 0.5, "dB"),
      p("reverb", "Voice reverb", -60, 12, 0, 0.5, "dB"),
      p("background", "Background", -60, 12, -60, 0.5, "dB"),
      p("engine", "Engine", 0, 1, 0, 1, "", { choices: ["Voice model (neural)", "Spectral"] }),
    ],
  },
  enhance: {
    label: "Voice enhance",
    group: "One-click",
    about: "One control for spoken word: takes out rumble, background, room, harshness and level swings, adds presence, and sets the loudness.",
    params: [
      p("amount", "Amount", 0, 100, 70, 1, ""),
      p("target", "Loudness for", 0, 3, 0, 1, "", { choices: ["Podcast (-16 LUFS)", "Audiobook (-19 LUFS)", "Broadcast (-23 LUFS)", "Video and streaming (-14 LUFS)"] }),
      onOff("music", "Keep music under the voice", 0),
    ],
  },
  pitch: {
    label: "Pitch correction",
    group: "Speed and pitch",
    about: "Moves sung or played notes up or down, or pulls them to a key, without changing timing. Made in the pitch editor.",
    params: [],
  },
  redraw: {
    label: "Waveform pencil",
    group: "Spectral",
    about: "Replaces a few milliseconds of waveform with a line you drew, for a click or dropout the automatic tools miss.",
    params: [p("channel", "Channels", 0, 2, 0, 1, "", { choices: ["All", "Left", "Right"] })],
  },
};

export const REPAIR_KINDS = Object.keys(REPAIRS) as RepairKind[];
export const MAX_REPAIR_STEPS = 32;

export function defaultRepair(kind: RepairKind, id: string, extra: Partial<RepairStep> = {}): RepairStep {
  const params: Record<string, number> = {};
  for (const spec of REPAIRS[kind].params) params[spec.key] = spec.value;
  return { id, kind, on: true, params, ...extra, ...(extra.params ? { params: { ...params, ...extra.params } } : {}) };
}

export function clampRepairParam(kind: RepairKind, key: string, value: number) {
  const spec = REPAIRS[kind]?.params.find((x) => x.key === key);
  if (!spec || !Number.isFinite(value)) return spec?.value ?? 0;
  return Math.max(spec.min, Math.min(spec.max, value));
}

/** Ready-made chains for common jobs. */
export const REPAIR_PRESETS: { name: string; about: string; steps: { kind: RepairKind; params?: Record<string, number> }[] }[] = [
  {
    name: "Vinyl record",
    about: "Clicks, crackle, rumble and a little surface noise.",
    steps: [{ kind: "dc", params: { rumble: 25 } }, { kind: "declick", params: { sensitivity: 55 } }, { kind: "decrackle", params: { amount: 45 } }, { kind: "dehiss", params: { reduction: 6 } }],
  },
  {
    name: "78 rpm and shellac",
    about: "Heavy crackle, clicks and hiss on very old discs.",
    steps: [
      { kind: "dc", params: { rumble: 60 } },
      { kind: "declick", params: { sensitivity: 70, width: 4 } },
      { kind: "decrackle", params: { amount: 75, width: 0.8 } },
      { kind: "dehiss", params: { reduction: 14, above: 2500 } },
      { kind: "stereo", params: { output: 1 } },
    ],
  },
  { name: "Cassette and tape", about: "Hiss and channel timing from a worn head.", steps: [{ kind: "stereo", params: { output: 0 } }, { kind: "dehiss", params: { reduction: 12, above: 2500 } }, { kind: "dc", params: { rumble: 20 } }] },
  {
    name: "Dialogue clean-up",
    about: "Hum, room noise, harsh esses, an echoey room and uneven level.",
    steps: [
      { kind: "dc", params: { rumble: 80 } },
      { kind: "dehum" },
      { kind: "denoise", params: { reduction: 14 } },
      { kind: "dereverb", params: { amount: 0.35 } },
      { kind: "deess" },
      { kind: "leveler" },
      { kind: "normalize", params: { mode: 1, lufs: -16 } },
    ],
  },
  {
    name: "Podcast or video call",
    about: "Laptop mics and calls: noise, mouth clicks, gaps and level.",
    steps: [{ kind: "dc", params: { rumble: 70 } }, { kind: "declick", params: { sensitivity: 40, width: 1 } }, { kind: "denoise", params: { reduction: 16 } }, { kind: "gate", params: { threshold: -50, reduction: 10 } }, { kind: "leveler" }, { kind: "normalize", params: { mode: 1, lufs: -16 } }],
  },
  {
    name: "Voice enhance",
    about: "One pass for spoken word: rumble, noise, room, breaths, esses and level.",
    steps: [
      { kind: "dc", params: { rumble: 75 } },
      { kind: "declick", params: { sensitivity: 35, width: 1 } },
      { kind: "denoise", params: { reduction: 12, smoothing: 0.6 } },
      { kind: "dereverb", params: { amount: 0.3 } },
      { kind: "breath", params: { reduction: 8 } },
      { kind: "deess", params: { reduction: 6 } },
      { kind: "leveler", params: { target: -18 } },
      { kind: "normalize", params: { mode: 1, lufs: -16 } },
    ],
  },
  { name: "Mains hum", about: "Hum and buzz from earth loops and lighting.", steps: [{ kind: "dehum", params: { harmonics: 12 } }, { kind: "dc", params: { rumble: 20 } }] },
  { name: "Buzz (lights, dimmers, guitar amps)", about: "A bright buzz with many harmonics that drifts a little.", steps: [{ kind: "dehum", params: { harmonics: 40, method: 1 } }, { kind: "dc", params: { rumble: 20 } }] },
  {
    name: "Worn tape transfer",
    about: "Wobbling pitch, hiss, drop-outs and a dull top end.",
    steps: [{ kind: "wow", params: { method: 1 } }, { kind: "stereo", params: { output: 0 } }, { kind: "dehiss", params: { reduction: 12, above: 2500 } }, { kind: "declick", params: { sensitivity: 40 } }, { kind: "bandwidth", params: { amount: 0.5 } }],
  },
  { name: "Wrong-speed record", about: "A 45 played at 33⅓, then tuned to A = 440 Hz.", steps: [{ kind: "speed", params: { fix: 1, tune: 1 } }, { kind: "declick" }, { kind: "decrackle" }] },
  { name: "MP3 or phone call", about: "Lost highs and codec swirl.", steps: [{ kind: "bandwidth", params: { codec: 1 } }, { kind: "denoise", params: { reduction: 8, profile: 2 } }, { kind: "normalize", params: { mode: 1, lufs: -16 } }] },
  {
    name: "Outdoor interview",
    about: "Wind, traffic and a lavalier mic under clothing.",
    steps: [{ kind: "dewind" }, { kind: "derustle" }, { kind: "dc", params: { rumble: 90 } }, { kind: "denoise", params: { reduction: 12, profile: 2 } }, { kind: "deplosive" }, { kind: "leveler" }, { kind: "normalize", params: { mode: 1, lufs: -16 } }],
  },
  { name: "Isolate the voice", about: "Keeps the voice and removes everything behind it.", steps: [{ kind: "dialogue", params: { background: -60 } }, { kind: "mouth" }, { kind: "normalize", params: { mode: 1, lufs: -16 } }] },
  { name: "Mono to stereo", about: "Old mono transfers widened, still mono-safe.", steps: [{ kind: "stereo", params: { output: 5, width: 0.5 } }] },
  { name: "Clipped recording", about: "A recording made too hot.", steps: [{ kind: "declip" }, { kind: "normalize", params: { peak: -1 } }] },
  { name: "Live gig from the crowd", about: "Boomy, roomy phone or handheld recordings.", steps: [{ kind: "declip" }, { kind: "dc", params: { rumble: 45 } }, { kind: "dethump" }, { kind: "dereverb", params: { amount: 0.3, time: 1.8 } }, { kind: "normalize", params: { mode: 1, lufs: -14 } }] },
];

/** Where each module goes in a suggested chain: fix the damage first, set the level last. */
export const CHAIN_ORDER: RepairKind[] = [
  "speed", "wow", "declip", "dc", "declick", "decrackle", "mouth", "dethump", "deplosive", "dehum", "stereo", "align",
  "dewind", "derustle", "denoise", "dehiss", "dialogue", "dereverb", "bandwidth", "breath", "deess", "match",
  "spectral", "redraw", "pitch", "ambience", "enhance", "gate", "leveler", "normalize",
];

/** What the clip is, for the one-click fix. */
export const FIX_INTENTS = ["Music", "Speech", "Old record or tape"] as const;

/**
 * The chain the one-click fix builds: every suggested fix from the health
 * check, plus what suits the kind of recording, in a sensible order.
 */
export function planFixes(findings: Finding[], have: RepairStep[], intent: number, id: () => string): RepairStep[] {
  const kinds = new Set(have.map((s) => s.kind));
  const next = [...have];
  const push = (kind: RepairKind, params?: Record<string, number>) => {
    if (kinds.has(kind)) return;
    kinds.add(kind);
    next.push(defaultRepair(kind, id(), params ? { params } : {}));
  };
  for (const f of findings) for (const fix of f.fix ?? []) push(fix.kind, fix.params);
  if (intent === 1) {
    // Voice enhance does the noise, room, esses, level and loudness in one.
    for (const k of ["denoise", "dehiss", "leveler", "normalize"] as RepairKind[]) {
      const at = next.findIndex((s) => s.kind === k && !have.includes(s));
      if (at >= 0) next.splice(at, 1);
      kinds.delete(k);
    }
    push("mouth", { sensitivity: 40 });
    push("deplosive");
    push("enhance", { amount: 60 });
  } else if (intent === 2) {
    push("declick", { sensitivity: 55 });
    push("decrackle", { amount: 45 });
    push("dc", { rumble: 25 });
  }
  return next.sort((a, b) => CHAIN_ORDER.indexOf(a.kind) - CHAIN_ORDER.indexOf(b.kind)).slice(0, MAX_REPAIR_STEPS);
}

/**
 * The chain as it can run over other files: modules tied to this clip's
 * timeline (spectral edits, the pencil) are left out, and learned noise
 * samples fall back to automatic.
 */
export function batchSteps(steps: RepairStep[]): RepairStep[] {
  return steps
    .filter((s) => s.on && s.kind !== "spectral" && s.kind !== "redraw" && s.kind !== "pitch")
    .map((s) => {
      if (s.kind === "denoise" && Math.round(s.params.profile) === 1) return { ...s, learn: undefined, params: { ...s.params, profile: 0 } };
      if (s.kind === "ambience" && Math.round(s.params.from) === 1) return { ...s, learn: undefined, params: { ...s.params, from: 0 } };
      return s;
    });
}

/* ---------------- Running a chain ---------------- */

export type RepairReport = { step: string; text: string }[];
export type RepairProgress = (done: number, label: string) => void;

/** Renders `steps` over copies of `channels`. The input is never changed. */
export function runRepairs(channels: Float32Array[], rate: number, steps: RepairStep[], progress?: RepairProgress, models: RepairModels = {}): { channels: Float32Array[]; report: RepairReport } {
  let out: Float32Array[] = channels.map((c) => Float32Array.from(c));
  const report: RepairReport = [];
  const live = steps.filter((s) => s.on && REPAIRS[s.kind]);
  live.forEach((step, i) => {
    progress?.(i / Math.max(1, live.length), REPAIRS[step.kind].label);
    const r = runStep(out, rate, step, models);
    out = r.channels;
    if (r.text) report.push({ step: REPAIRS[step.kind].label, text: r.text });
  });
  progress?.(1, "Done");
  return { channels: out, report };
}

/** True when a chain needs the voice model loaded first. */
export const needsVoiceModel = (steps: RepairStep[]) =>
  steps.some((s) => s.on && ((s.kind === "dialogue" && Math.round(s.params.engine ?? 0) === 0) || s.kind === "enhance"));

const ENHANCE_TARGETS = [-16, -19, -23, -14];

function runStep(ch: Float32Array[], rate: number, step: RepairStep, models: RepairModels): { channels: Float32Array[]; text?: string } {
  const v = (key: string) => clampRepairParam(step.kind, key, step.params[key] ?? NaN);
  switch (step.kind) {
    case "dc":
      return { channels: ch.map((x) => removeDc(x, rate, v("rumble"), v("dc") > 0.5)) };
    case "dehum": {
      const choice = Math.round(v("base"));
      const base = choice === 1 ? 50 : choice === 2 ? 60 : choice === 3 ? v("custom") : detectHum(ch, rate).frequency || 50;
      const harmonics = Math.round(v("harmonics"));
      const odd = v("odd") > 0.5;
      if (Math.round(v("method")) === 1) {
        let low = base, high = base;
        const out = ch.map((x) => {
          const r = dehumTracking(x, rate, base, harmonics, odd);
          low = Math.min(low, r.low);
          high = Math.max(high, r.high);
          return r.audio;
        });
        const drift = high - low > 0.05 ? ` It drifted between ${low.toFixed(2)} and ${high.toFixed(2)} Hz.` : "";
        return { channels: out, text: `Followed and removed ${base.toFixed(1)} Hz and its harmonics.${drift}` };
      }
      return { channels: ch.map((x) => dehum(x, rate, base, harmonics, v("width"), odd)), text: `Notched ${base.toFixed(1)} Hz and ${harmonics - 1} harmonics.` };
    }
    case "declick":
    case "decrackle": {
      const crackle = step.kind === "decrackle";
      const amount = crackle ? v("amount") : v("sensitivity");
      let total = 0;
      const out = ch.map((x) => {
        const r = declick(x, rate, { sensitivity: amount, widthMs: v("width"), protect: crackle ? false : v("protect") > 0.5, crackle });
        total += r.count;
        return r.audio;
      });
      return { channels: out, text: `Repaired ${total} ${crackle ? "crackles" : "clicks"}.` };
    }
    case "declip": {
      const r = declip(ch, v("auto") > 0.5 ? null : dbToGain(v("threshold")), v("room") > 0.5);
      return { channels: r.channels, text: `Rebuilt ${r.count} clipped ${r.count === 1 ? "peak" : "peaks"}.` };
    }
    case "dethump":
      return { channels: ch.map((x) => dethump(x, rate, v("sensitivity"), v("below"), v("depth"))) };
    case "denoise":
    case "dehiss": {
      const hiss = step.kind === "dehiss";
      const profile = hiss ? 0 : Math.round(v("profile"));
      const learn = profile === 1 && step.learn ? step.learn : null;
      return {
        channels: ch.map((x) =>
          spectralDenoise(x, rate, {
            reduction: v("reduction"),
            sensitivity: v("sensitivity"),
            smoothing: hiss ? 0.6 : v("smoothing"),
            above: hiss ? v("above") : 0,
            learn,
            adaptive: profile === 2,
          }),
        ),
        ...(learn ? { text: `Noise learned from ${learn[0].toFixed(2)}–${learn[1].toFixed(2)} s.` } : {}),
      };
    }
    case "dereverb":
      return { channels: ch.map((x) => dereverb(x, rate, v("amount"), v("time"), v("floor"), v("early"))) };
    case "deess":
      return { channels: deess(ch, rate, v("frequency"), v("threshold"), v("reduction")) };
    case "gate":
      return { channels: gate(ch, rate, v("threshold"), v("reduction"), v("release")) };
    case "leveler":
      return { channels: leveler(ch, rate, v("target"), v("boost"), v("cut"), v("speed")) };
    case "stereo": {
      const r = stereoRepair(ch, rate, v("align") > 0.5, v("polarity") > 0.5, Math.round(v("output")), v("width"));
      return { channels: r.channels, text: r.text };
    }
    case "breath": {
      const r = breathControl(ch, rate, v("reduction"), v("sensitivity"));
      return { channels: r.channels, text: `Turned down ${r.count} ${r.count === 1 ? "breath" : "breaths"}.` };
    }
    case "match": {
      if (!step.curve) return { channels: ch, text: "Pick a clip to match first." };
      let out = ch.map((x) => matchTone(x, rate, step.curve!, v("amount"), v("limit")));
      let room = "";
      if (v("room") > 0 && step.t60) {
        const own = estimateDecay(ch, rate);
        if (step.t60 > own + 0.05) {
          out = addRoom(out, rate, step.t60, v("room") * 0.5);
          room = ` Added a ${step.t60.toFixed(2)} s room.`;
        } else room = " The rooms already match.";
      }
      return { channels: out, text: (step.reference ? `Matched to ${step.reference}.` : "Matched.") + room };
    }
    case "spectral": {
      if (!step.region) return { channels: ch };
      const mode = Math.round(v("mode"));
      if (mode === 5) {
        const a = Math.max(0, Math.round(step.region.start * rate));
        const len = Math.min(Math.round(rate * 0.25), Math.round((step.region.end - step.region.start) * rate));
        if (len < 1) return { channels: ch };
        return {
          channels: ch.map((x) => {
            const y = Float32Array.from(x);
            interpolateGap(y, a, Math.min(len, y.length - a), 32, Math.max(1024, len * 3));
            return y;
          }),
          text: `Rebuilt ${((len / rate) * 1000).toFixed(1)} ms of waveform from the audio around it.`,
        };
      }
      return { channels: ch.map((x) => spectralEdit(x, rate, step.region!, mode, v("amount"), Math.round(v("harmonics")))) };
    }
    case "normalize": {
      const peak = samplePeak(ch);
      let gain = 1;
      if (v("mode") > 0.5) {
        const lufs = integratedLoudness(ch, rate);
        if (Number.isFinite(lufs)) gain = dbToGain(v("lufs") - lufs);
        // Never push peaks over -0.5 dBFS.
        if (peak * gain > dbToGain(-0.5)) gain = dbToGain(-0.5) / Math.max(1e-9, peak);
      } else if (peak > 0) gain = dbToGain(v("peak")) / peak;
      return { channels: ch.map((x) => x.map((s) => s * gain)), text: `Gain ${gainToDb(gain) >= 0 ? "+" : ""}${gainToDb(gain).toFixed(1)} dB.` };
    }
    case "speed": {
      const fix = SPEED_FIXES[Math.round(v("fix"))] ?? SPEED_FIXES[0];
      let speed = fix.speed * 2 ** (v("cents") / 1200);
      const notes: string[] = [];
      if (v("tune") > 0.5) {
        const t = detectTuning(ch, rate);
        if (t.confidence > 0.2) {
          // Where the tuning lands after the speed change, folded into ±50 cents.
          let after = t.cents + 1200 * Math.log2(speed);
          after = ((((after + 50) % 100) + 100) % 100) - 50;
          speed *= 2 ** (-after / 1200);
          notes.push(`Tuned ${after > 0 ? "down" : "up"} ${Math.abs(after).toFixed(1)} cents to A = 440 Hz.`);
        } else notes.push("Could not hear a clear tuning; left the pitch alone.");
      }
      if (Math.abs(speed - 1) < 1e-6) return { channels: ch, text: notes.join(" ") || "No change." };
      const out = ch.map((x) => resample(x, speed));
      return { channels: out, text: `Played back at ${(speed * 100).toFixed(2)}% speed. ${notes.join(" ")}`.trim() };
    }
    case "wow":
      return wowFlutter(ch, rate, { method: Math.round(v("method")), tone: v("tone"), amount: v("amount"), drift: v("drift") > 0.5 });
    case "dewind":
      return dewind(ch, rate, v("amount"), v("cutoff"), v("sensitivity"));
    case "derustle":
      return derustle(ch, rate, v("amount"), v("sensitivity"));
    case "deplosive": {
      const r = deplosive(ch, rate, v("sensitivity"), v("below"), v("amount"));
      return { channels: r.channels, text: `Softened ${r.count} ${r.count === 1 ? "pop" : "pops"}.` };
    }
    case "mouth": {
      let total = 0;
      const out = ch.map((x) => {
        const r = declick(x, rate, { sensitivity: v("sensitivity"), widthMs: v("width"), protect: false, crackle: true, detectAbove: v("above") });
        total += r.count;
        return r.audio;
      });
      return { channels: out, text: `Removed ${total} mouth ${total === 1 ? "click" : "clicks"}.` };
    }
    case "bandwidth": {
      const cutoff = v("cutoff") > 0 ? v("cutoff") : detectCutoff(ch, rate);
      if (!cutoff || cutoff > rate * 0.45) return { channels: ch, text: "The clip already reaches the top of the range." };
      return { channels: ch.map((x) => bandwidthExtend(x, rate, cutoff, v("amount"), v("rolloff"), v("codec") > 0.5)), text: `Rebuilt the highs above ${formatKhz(cutoff)}.` };
    }
    case "ambience":
      return roomToneStep(ch, rate, step, v);
    case "align":
      return { channels: timeShift(ch, rate, v("shift"), v("invert") > 0.5), text: `Moved ${v("shift").toFixed(3)} ms${v("invert") > 0.5 ? " and flipped polarity" : ""}.` };
    case "dialogue": {
      const neural = Math.round(v("engine")) === 0 && !!models.voice;
      const gv = fader(v("voice")), gr = fader(v("reverb")), gb = fader(v("background"));
      const out = ch.map((x) => {
        const voice = neural ? voiceWith(models.voice, x, rate) : spectralVoice(x, rate);
        const y = new Float32Array(x.length);
        if (Math.abs(gv - gr) > 1e-6) {
          const dry = dereverb(voice, rate, 1, 0.8, 30, 0.5);
          for (let i = 0; i < x.length; i++) y[i] = dry[i] * gv + (voice[i] - dry[i]) * gr + (x[i] - voice[i]) * gb;
        } else for (let i = 0; i < x.length; i++) y[i] = voice[i] * gv + (x[i] - voice[i]) * gb;
        return y;
      });
      const used = neural ? "Used the voice model." : Math.round(v("engine")) === 0 ? "The voice model could not load here; used the spectral split." : "Used the spectral split.";
      return { channels: out, text: used };
    }
    case "enhance":
      return enhanceVoice(ch, rate, v("amount") / 100, ENHANCE_TARGETS[Math.round(v("target"))] ?? -16, v("music") > 0.5, models);
    case "pitch":
      return step.shifts?.length
        ? { channels: renderShifts(ch, rate, step.shifts), text: `Moved ${step.shifts.length} ${step.shifts.length === 1 ? "note" : "notes"}.` }
        : { channels: ch, text: "Move notes in the pitch editor first." };
    case "redraw": {
      const pts = step.points;
      if (!step.region || !pts?.length) return { channels: ch, text: "Draw a line first." };
      const a = Math.max(0, Math.round(step.region.start * rate));
      const which = Math.round(v("channel"));
      const out = ch.map((x, c) => {
        if ((which === 1 && c !== 0) || (which === 2 && c !== 1)) return x;
        const y = Float32Array.from(x);
        for (let i = 0; i < pts.length && a + i < y.length; i++) y[a + i] = pts[i];
        return y;
      });
      return { channels: out, text: `Redrew ${((pts.length / rate) * 1000).toFixed(1)} ms.` };
    }
  }
}

/** A fader in dB where the bottom of its travel is silence. */
const fader = (db: number) => (db <= -59.5 ? 0 : dbToGain(db));
const formatKhz = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(1)} kHz` : `${Math.round(hz)} Hz`);

function roomToneStep(ch: Float32Array[], rate: number, step: RepairStep, v: (key: string) => number) {
  const size = stftSize(rate), hop = size / 4;
  const from = Math.round(v("from"));
  const level = dbToGain(v("level")) ** 2;
  let densityAt: (hz: number) => number;
  if (from === 2) {
    if (!step.noise || step.noise.length !== MATCH_BANDS) return { channels: ch, text: "Pick a clip to take the room tone from first." };
    densityAt = bandLookup(step.noise, rate);
  } else {
    const learn = from === 1 && step.learn ? step.learn : null;
    const powers = ch.map((x) => noiseProfile(x, rate, size, hop, learn));
    const mean = new Float64Array(size / 2 + 1);
    for (const pw of powers) for (let k = 0; k < mean.length; k++) mean[k] += pw[k] / powers.length;
    const density = noiseDensity(mean, size);
    densityAt = (hz) => density[Math.min(density.length - 1, Math.round((hz * size) / rate))];
  }
  const n = ch[0]?.length ?? 0;
  const tones = ch.map((_, c) => roomTone(n, rate, (hz) => densityAt(hz) * level, 101 + c * 7919));
  const everywhere = Math.round(v("mode")) === 1;
  const r = fillAmbience(ch, rate, tones, everywhere);
  if (Array.isArray(r)) return { channels: r, text: step.reference && from === 2 ? `Laid ${step.reference}'s room tone under the clip.` : "Laid room tone under the clip." };
  return { channels: r.channels, text: `Filled ${r.seconds.toFixed(1)} s of gaps with room tone${step.reference && from === 2 ? ` from ${step.reference}` : ""}.` };
}

/** Looks up a MATCH_BANDS noise curve (dB) at any frequency, as power per bin. */
function bandLookup(curve: number[], rate: number) {
  const edges = matchEdges(rate);
  const centres = edges.slice(0, -1).map((e, i) => Math.sqrt(e * edges[i + 1]));
  return (hz: number) => {
    const f = Math.max(centres[0], Math.min(centres[centres.length - 1], hz));
    let b = 0;
    while (b < centres.length - 2 && centres[b + 1] < f) b++;
    const t = Math.log(f / centres[b]) / Math.log(centres[b + 1] / centres[b]);
    return 10 ** ((curve[b] * (1 - t) + curve[b + 1] * t) / 10);
  };
}

/** Another clip's noise floor as MATCH_BANDS levels in dB, for room tone matching. */
export function noiseCurve(ch: Float32Array[], rate: number): number[] {
  const size = stftSize(rate), hop = size / 4, bins = size / 2 + 1;
  const mean = new Float64Array(bins);
  for (const x of ch) {
    const pw = noiseProfile(x.subarray(0, Math.min(x.length, rate * 300)), rate, size, hop, null);
    for (let k = 0; k < bins; k++) mean[k] += pw[k] / ch.length;
  }
  const density = noiseDensity(mean, size);
  const edges = matchEdges(rate);
  const curve: number[] = [];
  for (let b = 0; b < MATCH_BANDS; b++) {
    const k0 = Math.max(1, Math.floor((edges[b] * size) / rate)), k1 = Math.max(k0 + 1, Math.ceil((edges[b + 1] * size) / rate));
    let s = 0;
    for (let k = k0; k < k1 && k < bins; k++) s += density[k];
    curve.push(Math.round(10 * Math.log10(s / (k1 - k0) + 1e-30) * 100) / 100);
  }
  return curve;
}

/** The one-control voice clean-up, built from the other modules. */
function enhanceVoice(ch: Float32Array[], rate: number, amount: number, lufs: number, music: boolean, models: RepairModels) {
  let out = ch.map((x) => removeDc(x, rate, 60 + 30 * amount, true));
  const bg = music ? dbToGain(-12 * amount) : dbToGain(-40 * amount);
  out = out.map((x) => {
    const voice = voiceWith(models.voice, x, rate);
    return x.map((s, i) => voice[i] + (s - voice[i]) * bg);
  });
  out = out.map((x) => dereverb(x, rate, 0.45 * amount, 0.8, 12, 0.2 * amount));
  out = deess(out, rate, 6000, -32, 7 * amount);
  out = breathControl(out, rate, 8 * amount, 50).channels;
  out = out.map((x) =>
    zeroPhase(x, [biquad("peak", 280, rate, 1, -2 * amount), biquad("peak", 3800, rate, 0.9, 3 * amount), biquad("highshelf", 10000, rate, Math.SQRT1_2, 1.5 * amount)]),
  );
  out = leveler(out, rate, -18, 3 + 9 * amount, 3 + 9 * amount, 1);
  const loud = integratedLoudness(out, rate);
  let gain = Number.isFinite(loud) ? dbToGain(lufs - loud) : 1;
  const peak = samplePeak(out);
  if (peak * gain > dbToGain(-1)) gain = dbToGain(-1) / Math.max(1e-9, peak);
  return { channels: out.map((x) => x.map((s) => s * gain)), text: `${models.voice ? "Used the voice model. " : ""}Enhanced at ${Math.round(amount * 100)}% and set to ${lufs} LUFS.` };
}

/* ---------------- Modules ---------------- */

export function removeDc(x: Float32Array, rate: number, rumble: number, dc: boolean) {
  let y = x;
  if (dc) {
    let mean = 0;
    for (let i = 0; i < x.length; i++) mean += x[i];
    mean /= Math.max(1, x.length);
    y = x.map((s) => s - mean);
  }
  if (rumble >= 5) y = zeroPhase(y, [biquad("highpass", rumble, rate, 0.54), biquad("highpass", rumble, rate, 1.31)]);
  return y;
}

/** Mains hum: the stronger of 50 and 60 Hz families, refined to 0.1 Hz. */
export function detectHum(ch: Float32Array[], rate: number): { frequency: number; strength: number } {
  const x = ch[0];
  const len = Math.min(x.length, Math.round(rate * 20));
  if (len < rate) return { frequency: 0, strength: 0 };
  // Goertzel power at a frequency over the first stretch of audio.
  const power = (f: number) => {
    const w = (2 * Math.PI * f) / rate, c = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < len; i++) {
      const s = x[i] + c * s1 - s2;
      s2 = s1;
      s1 = s;
    }
    return (s1 * s1 + s2 * s2 - c * s1 * s2) / len;
  };
  let best = { frequency: 0, strength: 0 };
  for (const base of [50, 60]) {
    for (let f = base - 1; f <= base + 1.001; f += 0.1) {
      let hum = 0, around = 0;
      for (let h = 1; h <= 4; h++) {
        hum += power(f * h);
        around += (power(f * h - 6) + power(f * h + 6)) / 2;
      }
      const strength = 10 * Math.log10((hum + 1e-15) / (around + 1e-15));
      if (strength > best.strength) best = { frequency: Math.round(f * 10) / 10, strength };
    }
  }
  return best;
}

export function dehum(x: Float32Array, rate: number, base: number, harmonics: number, widthHz: number, oddOnly = false) {
  const filters = [];
  for (let h = 1; h <= harmonics; h++) {
    if (oddOnly && h % 2 === 0) continue;
    const f = base * h;
    if (f > rate * 0.45) break;
    // Higher harmonics are usually weaker and wider: open the notch a little with each.
    const width = widthHz * (1 + (h - 1) * 0.15);
    filters.push(biquad("notch", f, rate, f / width));
  }
  return zeroPhase(x, filters);
}

/**
 * Detects impulses in the AR prediction error and rebuilds them by
 * least-squares AR interpolation.
 */
export function declick(x: Float32Array, rate: number, o: { sensitivity: number; widthMs: number; protect: boolean; crackle?: boolean; detectAbove?: number }) {
  const order = o.crackle ? 16 : 24;
  const y = Float32Array.from(x);
  // Mouth clicks hide under the voice: look for them in the highs only.
  const look = o.detectAbove ? zeroPhase(x, [biquad("highpass", o.detectAbove, rate, 0.54), biquad("highpass", o.detectAbove, rate, 1.31)]) : x;
  const e = residual(look, order, 4096);
  const n = x.length;
  const k = o.crackle ? 9 - 0.065 * o.sensitivity : 14 - 0.11 * o.sensitivity;
  const maxWidth = Math.max(2, Math.round((o.widthMs / 1000) * rate));
  const block = 2048;
  const flags: [number, number][] = [];
  for (let b0 = 0; b0 < n; b0 += block) {
    const b1 = Math.min(n, b0 + block);
    const abs = new Float32Array(b1 - b0);
    for (let i = b0; i < b1; i++) abs[i - b0] = Math.abs(e[i]);
    const thr = k * 1.4826 * median(abs, 1024) + 1e-5;
    for (let i = b0; i < b1; i++) {
      if (Math.abs(e[i]) <= thr) continue;
      const last = flags[flags.length - 1];
      if (last && i - last[1] <= order / 2) last[1] = i + 1;
      else flags.push([i, i + 1]);
    }
  }
  const rms = (a: number, b: number) => {
    a = Math.max(0, a);
    b = Math.min(n, b);
    let s = 0;
    for (let i = a; i < b; i++) s += x[i] * x[i];
    return Math.sqrt(s / Math.max(1, b - a));
  };
  const window = Math.round(0.003 * rate);
  let count = 0;
  for (const [a0, b0] of flags) {
    const a = Math.max(0, a0 - 2), b = Math.min(n, b0 + 4);
    if (b - a > maxWidth) continue;
    if (o.protect) {
      const before = rms(a - window, a), after = rms(b, b + window);
      // A note starting here, not a click: the level stays up afterwards.
      if (after > 3 * before && after > 0.01) continue;
    }
    interpolateGap(y, a, b - a, o.crackle ? 20 : 32);
    count++;
  }
  return { audio: y, count };
}

/** Rebuilds clipped peaks. `level` is the clip level (linear), or null to find it. */
export function declip(ch: Float32Array[], level: number | null, makeRoom: boolean) {
  const peak = samplePeak(ch);
  const clip = level ?? peak * 0.998;
  let count = 0;
  const out = ch.map((x) => {
    const y = Float32Array.from(x);
    const n = x.length;
    let i = 0;
    while (i < n) {
      if (Math.abs(x[i]) < clip) {
        i++;
        continue;
      }
      const sign = Math.sign(x[i]);
      let j = i;
      while (j < n && Math.abs(x[j]) >= clip && Math.sign(x[j]) === sign) j++;
      const len = j - i;
      if (len >= (level === null ? 2 : 1) && len <= 2000) {
        interpolateGap(y, i, len, 24, Math.max(400, len * 4));
        for (let t = i; t < j; t++) y[t] = sign * Math.max(Math.abs(y[t]), clip);
        count++;
      }
      i = j;
    }
    return y;
  });
  if (makeRoom) {
    const after = samplePeak(out);
    if (after > 0.989) {
      const g = 0.989 / after;
      for (const y of out) for (let t = 0; t < y.length; t++) y[t] *= g;
    }
  }
  return { channels: out, count };
}

export function dethump(x: Float32Array, rate: number, sensitivity: number, below: number, depthDb: number) {
  const low = zeroPhase(x, [biquad("lowpass", below, rate, Math.SQRT1_2)]);
  const fast = envelope(low, rate, 0.002, 0.04);
  const slow = envelope(low, rate, 0.4, 1.2);
  const ratio = 2 + (100 - sensitivity) * 0.08;
  const depth = 1 - dbToGain(-depthDb);
  const y = Float32Array.from(x);
  const a = Math.exp(-1 / (0.003 * rate)), r = Math.exp(-1 / (0.06 * rate));
  let m = 0;
  for (let i = 0; i < x.length; i++) {
    const target = fast[i] > ratio * slow[i] + 1e-4 ? depth : 0;
    m = target > m ? a * m + (1 - a) * target : r * m + (1 - r) * target;
    y[i] = x[i] - low[i] * m;
  }
  return y;
}

/**
 * Spectral noise reduction with a decision-directed Wiener gain. The noise
 * spectrum comes from the quietest frames, or from `learn` (seconds).
 */
export function spectralDenoise(
  x: Float32Array,
  rate: number,
  o: { reduction: number; sensitivity: number; smoothing: number; above: number; learn: [number, number] | null; adaptive?: boolean },
) {
  const size = stftSize(rate), hop = size / 4, bins = size / 2 + 1;
  const noise = noiseProfile(x, rate, size, hop, o.learn);
  // Adaptive: the floor follows the noise as it changes, by tracking each bin's minimum.
  const track = Float64Array.from(noise);
  const smoothP = Float64Array.from(noise);
  const rise = 10 ** ((4 * hop) / rate / 10);
  const scale = 10 ** (o.sensitivity / 10);
  const floor = dbToGain(-o.reduction);
  const alpha = 0.9 + 0.09 * o.smoothing;
  const prev = new Float64Array(bins);
  const g = new Float64Array(bins), gs = new Float64Array(bins);
  const weight = new Float64Array(bins).fill(1);
  if (o.above > 0) {
    for (let k = 0; k < bins; k++) {
      const f = (k * rate) / size;
      const t = Math.log2(Math.max(1, f) / o.above) + 0.5;
      weight[k] = Math.min(1, Math.max(0, t));
    }
  }
  return stftProcess(x, size, hop, (_f, re, im) => {
    if (o.adaptive)
      for (let k = 0; k < bins; k++) {
        smoothP[k] = 0.8 * smoothP[k] + 0.2 * (re[k] * re[k] + im[k] * im[k]);
        track[k] = smoothP[k] < track[k] ? smoothP[k] : track[k] * rise;
      }
    for (let k = 0; k < bins; k++) {
      const P = re[k] * re[k] + im[k] * im[k];
      const N = (o.adaptive ? track[k] * 2 : noise[k]) * scale + 1e-20;
      const xi = (alpha * prev[k]) / N + (1 - alpha) * Math.max(P / N - 1, 0);
      g[k] = xi / (1 + xi);
      prev[k] = g[k] * g[k] * P;
    }
    // A little smoothing across frequency keeps "musical noise" down.
    for (let k = 0; k < bins; k++) gs[k] = (g[Math.max(0, k - 1)] + 2 * g[k] + g[Math.min(bins - 1, k + 1)]) / 4;
    for (let k = 0; k < bins; k++) {
      const gain = floor + (1 - floor) * gs[k];
      const w = weight[k];
      const final = 1 - w * (1 - gain);
      re[k] *= final;
      im[k] *= final;
    }
  });
}

/** Mean noise power per bin: the learned stretch, or the quietest tenth of the frames. */
export function noiseProfile(x: Float32Array, rate: number, size: number, hop: number, learn: [number, number] | null) {
  const bins = size / 2 + 1;
  const { power, frames } = powerFrames(x, size, hop);
  let pick: number[];
  if (learn) {
    const a = Math.max(0, frameAt(learn[0] * rate, size, hop)), b = Math.min(frames, frameAt(learn[1] * rate, size, hop) + 1);
    pick = Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);
  } else pick = [];
  if (!pick.length) {
    const totals = Array.from({ length: frames }, (_, f) => {
      let s = 0;
      for (let k = 1; k < bins; k++) s += power[f * bins + k];
      return { f, s };
    }).filter((t) => t.s > 0);
    totals.sort((a, b) => a.s - b.s);
    pick = totals.slice(0, Math.max(4, Math.ceil(totals.length * 0.1))).map((t) => t.f);
  }
  const mean = new Float64Array(bins);
  for (const f of pick) for (let k = 0; k < bins; k++) mean[k] += power[f * bins + k];
  for (let k = 0; k < bins; k++) mean[k] /= Math.max(1, pick.length);
  const smooth = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    let s = 0, c = 0;
    for (let d = -2; d <= 2; d++) {
      const j = k + d;
      if (j >= 0 && j < bins) (s += mean[j]), c++;
    }
    smooth[k] = s / c;
  }
  return smooth;
}

/** Late-reverb suppression: predicts the tail from the decayed past spectrum and subtracts it. */
export function dereverb(x: Float32Array, rate: number, amount: number, t60: number, floorDb: number, early = 0) {
  const size = stftSize(rate, 0.032), hop = size / 4, bins = size / 2 + 1;
  const delay = Math.max(1, Math.round((0.05 * rate) / hop));
  const decay = Math.exp((-13.8 * delay * hop) / (rate * t60));
  const history: Float64Array[] = Array.from({ length: delay + 1 }, () => new Float64Array(bins));
  const floor = dbToGain(-floorDb);
  const smooth = new Float64Array(bins);
  const g = new Float64Array(bins);
  const earlyWeights = Array.from({ length: delay }, (_, d) => (d ? 0.5 * Math.exp((-6.9 * d * hop) / (rate * 0.06)) : 0));
  let at = 0;
  return stftProcess(x, size, hop, (_f, re, im) => {
    const past = history[(at + 1) % history.length];
    for (let k = 0; k < bins; k++) {
      const P = re[k] * re[k] + im[k] * im[k];
      smooth[k] = 0.6 * smooth[k] + 0.4 * P;
      const late = decay * past[k];
      // Early reflections: the last few frames, dying away quickly.
      let near = 0;
      if (early > 0)
        for (let d = 1; d < delay; d++) near += earlyWeights[d] * history[(at - d + 1 + history.length) % history.length][k];
      g[k] = Math.max(floor, Math.sqrt(Math.max(0, 1 - (amount * 1.5 * late + early * near) / (P + 1e-20))));
    }
    for (let k = 0; k < bins; k++) {
      const gain = (g[Math.max(0, k - 1)] + 2 * g[k] + g[Math.min(bins - 1, k + 1)]) / 4;
      re[k] *= gain;
      im[k] *= gain;
    }
    at = (at + 1) % history.length;
    history[at].set(smooth);
  });
}

export function deess(ch: Float32Array[], rate: number, freq: number, thresholdDb: number, maxDb: number) {
  const highs = ch.map((x) => zeroPhase(x, [biquad("highpass", freq, rate, Math.SQRT1_2)]));
  const envs = highs.map((h) => envelope(h, rate, 0.0008, 0.04));
  const fulls = ch.map((x) => envelope(x, rate, 0.0008, 0.04));
  const n = ch[0]?.length ?? 0;
  const gains = new Float32Array(n);
  const a = Math.exp(-1 / (0.001 * rate)), r = Math.exp(-1 / (0.03 * rate));
  let g = 1;
  for (let i = 0; i < n; i++) {
    let level = 0, full = 0;
    for (let c = 0; c < ch.length; c++) (level = Math.max(level, envs[c][i])), (full = Math.max(full, fulls[c][i]));
    const db = gainToDb(level);
    // Sibilance is loud in the high band and makes up much of the sound.
    const over = db - thresholdDb;
    const target = over > 0 && level > 0.3 * full ? dbToGain(-Math.min(maxDb, over * 0.75)) : 1;
    g = target < g ? a * g + (1 - a) * target : r * g + (1 - r) * target;
    gains[i] = g;
  }
  return ch.map((x, c) => {
    const h = highs[c];
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) y[i] = x[i] - h[i] + h[i] * gains[i];
    return y;
  });
}

export function gate(ch: Float32Array[], rate: number, thresholdDb: number, reductionDb: number, release: number) {
  const n = ch[0]?.length ?? 0;
  const envs = ch.map((x) => envelope(x, rate, 0.001, 0.05));
  const thr = dbToGain(thresholdDb), low = dbToGain(-reductionDb);
  const open = Math.exp(-1 / (0.002 * rate)), close = Math.exp(-1 / (release * rate));
  const hold = Math.round(0.05 * rate);
  let g = 1, held = 0;
  const gains = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let level = 0;
    for (const e of envs) level = Math.max(level, e[i]);
    if (level >= thr) held = hold;
    else if (held > 0) held--;
    const target = held > 0 ? 1 : low;
    g = target > g ? open * g + (1 - open) * target : close * g + (1 - close) * target;
    gains[i] = g;
  }
  return ch.map((x) => x.map((s, i) => s * gains[i]));
}

export function leveler(ch: Float32Array[], rate: number, targetDb: number, boostDb: number, cutDb: number, speed: number) {
  const n = ch[0]?.length ?? 0;
  const k = Math.exp(-1 / (0.4 * rate));
  const sk = Math.exp(-1 / (speed * rate));
  let ms = 0, gDb = 0;
  const gains = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const x of ch) s += x[i] * x[i];
    ms = k * ms + (1 - k) * (s / ch.length);
    const level = 10 * Math.log10(ms + 1e-20);
    // Silence and room tone are left where they are.
    if (level > -60) {
      const want = Math.max(-cutDb, Math.min(boostDb, targetDb - level));
      gDb = sk * gDb + (1 - sk) * want;
    }
    gains[i] = dbToGain(gDb);
  }
  return ch.map((x) => x.map((s, i) => s * gains[i]));
}

/**
 * Breaths: quiet, noisy stretches (many zero crossings) well under the voice
 * around them. They are turned down smoothly rather than cut.
 */
export function breathControl(ch: Float32Array[], rate: number, reductionDb: number, sensitivity: number) {
  const n = ch[0]?.length ?? 0;
  const hop = Math.max(1, Math.round(rate * 0.02));
  const frames = Math.ceil(n / hop);
  const level = new Float64Array(frames), zcr = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0, z = 0;
    const a = f * hop, b = Math.min(n, a + hop);
    for (const x of ch)
      for (let i = a; i < b; i++) {
        s += x[i] * x[i];
        if (i > a && (x[i] >= 0) !== (x[i - 1] >= 0)) z++;
      }
    level[f] = 10 * Math.log10(s / Math.max(1, (b - a) * ch.length) + 1e-20);
    // Crossings per sample at 48 kHz, whatever the rate.
    zcr[f] = (z / Math.max(1, (b - a) * ch.length)) * (rate / 48000);
  }
  // The voice level: a slow peak follower on the frame levels.
  const voice = new Float64Array(frames);
  let v = -120;
  for (let f = 0; f < frames; f++) {
    v = level[f] > v ? level[f] : v - 0.15;
    voice[f] = v;
  }
  const below = 10 + (100 - sensitivity) * 0.12;
  const flag = new Uint8Array(frames);
  for (let f = 0; f < frames; f++) flag[f] = level[f] < voice[f] - below && level[f] > voice[f] - 45 && zcr[f] > 0.08 ? 1 : 0;
  // Breaths last at least 100 ms.
  let count = 0;
  for (let f = 0; f < frames; ) {
    if (!flag[f]) {
      f++;
      continue;
    }
    let g = f;
    while (g < frames && flag[g]) g++;
    if (g - f < 5) flag.fill(0, f, g);
    else count++;
    f = g;
  }
  const low = dbToGain(-reductionDb);
  const k = Math.exp(-1 / (0.015 * rate));
  let gain = 1;
  const gains = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const target = flag[Math.floor(i / hop)] ? low : 1;
    gain = k * gain + (1 - k) * target;
    gains[i] = gain;
  }
  return { channels: ch.map((x) => x.map((s, i) => s * gains[i])), count };
}

export const MATCH_BANDS = 48;
const matchEdges = (rate: number) => Array.from({ length: MATCH_BANDS + 1 }, (_, i) => 40 * (Math.min(20000, rate / 2) / 40) ** (i / MATCH_BANDS));

/** Long-term level of `x` in MATCH_BANDS log-spaced bands, in dB (for tone matching). */
export function toneCurve(ch: Float32Array[], rate: number): number[] {
  const size = stftSize(rate), hop = size / 2, bins = size / 2 + 1;
  const sum = new Float64Array(bins);
  for (const x of ch) {
    const { power, frames } = powerFrames(x.subarray(0, Math.min(x.length, rate * 300)), size, hop);
    // Leave out silence so gaps do not pull the curve down.
    const totals = Array.from({ length: frames }, (_, f) => {
      let s = 0;
      for (let k = 1; k < bins; k++) s += power[f * bins + k];
      return s;
    });
    const gate = quantile(totals, 0.3);
    for (let f = 0; f < frames; f++) if (totals[f] >= gate) for (let k = 0; k < bins; k++) sum[k] += power[f * bins + k];
  }
  const edges = matchEdges(rate);
  const curve: number[] = [];
  for (let b = 0; b < MATCH_BANDS; b++) {
    const k0 = Math.max(1, Math.floor((edges[b] * size) / rate)), k1 = Math.max(k0 + 1, Math.ceil((edges[b + 1] * size) / rate));
    let s = 0;
    for (let k = k0; k < k1 && k < bins; k++) s += sum[k];
    curve.push(10 * Math.log10(s / (k1 - k0) + 1e-30));
  }
  // Relative to the mean, so only the balance is matched, not the level.
  const mean = curve.reduce((a, b) => a + b, 0) / curve.length;
  return curve.map((c) => Math.round((c - mean) * 100) / 100);
}

export function matchTone(x: Float32Array, rate: number, target: number[], amount: number, limitDb: number) {
  if (target.length !== MATCH_BANDS) return x;
  const own = toneCurve([x], rate);
  const size = stftSize(rate), hop = size / 4, bins = size / 2 + 1;
  const edges = matchEdges(rate);
  const centres = edges.slice(0, -1).map((e, i) => Math.sqrt(e * edges[i + 1]));
  // Smooth the difference over neighbouring bands, then spread it over the bins.
  const raw = target.map((t, i) => t - own[i]);
  const smooth = raw.map((_, i) => {
    let s = 0, c = 0;
    for (let d = -2; d <= 2; d++) if (raw[i + d] !== undefined) (s += raw[i + d]), c++;
    return Math.max(-limitDb, Math.min(limitDb, (s / c) * amount));
  });
  const gain = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    const f = Math.max(centres[0], Math.min(centres[centres.length - 1], (k * rate) / size));
    let b = 0;
    while (b < centres.length - 2 && centres[b + 1] < f) b++;
    const t = Math.log(f / centres[b]) / Math.log(centres[b + 1] / centres[b]);
    gain[k] = dbToGain(smooth[b] * (1 - t) + smooth[b + 1] * t);
  }
  return stftProcess(x, size, hop, (_f, re, im) => {
    for (let k = 0; k < bins; k++) {
      re[k] *= gain[k];
      im[k] *= gain[k];
    }
  });
}

/** Correlation of left and right at lags up to ±`max` samples, over the first stretch of audio. */
export function channelOffset(l: Float32Array, r: Float32Array, rate: number, max = Math.round(rate * 0.002)) {
  const len = Math.min(l.length, r.length, Math.round(rate * 8));
  const step = len > rate * 2 ? 2 : 1;
  let el = 0, er = 0;
  for (let i = 0; i < len; i += step) (el += l[i] * l[i]), (er += r[i] * r[i]);
  const norm = Math.sqrt(el * er) || 1;
  let best = { lag: 0, corr: 0 };
  let zero = 0;
  for (let lag = -max; lag <= max; lag++) {
    let s = 0;
    for (let i = Math.max(0, -lag); i < len && i + lag < len; i += step) s += l[i] * r[i + lag];
    const c = s / norm;
    if (lag === 0) zero = c;
    if (Math.abs(c) > Math.abs(best.corr)) best = { lag, corr: c };
  }
  return { lag: best.lag, corr: best.corr, zero };
}

export function stereoRepair(ch: Float32Array[], rate: number, align: boolean, polarity: boolean, output: number, width = 0.5) {
  if (output === 5) {
    const mono = ch.length < 2 || channelOffset(ch[0], ch[1], rate, 0).corr > 0.98;
    return { channels: widenMono(ch, rate, width), text: mono ? "Widened the mono into stereo." : "Folded to mono and widened into stereo." };
  }
  if (ch.length < 2) return { channels: ch, text: "Mono audio: nothing to line up." };
  let [l, r] = [ch[0], ch[1]];
  const notes: string[] = [];
  if (align || polarity) {
    const found = channelOffset(l, r, rate);
    if (align && found.lag !== 0 && Math.abs(found.corr) > Math.abs(found.zero) * 1.05) {
      const lag = found.lag;
      const shifted = new Float32Array(r.length);
      for (let i = 0; i < r.length; i++) {
        const j = i + lag;
        shifted[i] = j >= 0 && j < r.length ? r[j] : 0;
      }
      r = shifted;
      notes.push(`Moved the right channel ${Math.abs(lag)} samples ${lag > 0 ? "earlier" : "later"}.`);
    }
    if (polarity && found.corr < -0.3) {
      r = r.map((s) => -s);
      notes.push("Flipped the right channel's polarity.");
    }
  }
  let out: Float32Array[];
  switch (output) {
    case 1: {
      const m = l.map((s, i) => (s + r[i]) / 2);
      out = [m, Float32Array.from(m)];
      break;
    }
    case 2:
      out = [l, Float32Array.from(l)];
      break;
    case 3:
      out = [Float32Array.from(r), r];
      break;
    case 4:
      out = [r, l];
      break;
    default:
      out = [l, r];
  }
  return { channels: [...out, ...ch.slice(2)], text: notes.join(" ") || "Channels already line up." };
}

/** Magnitudes of one STFT frame (for the edges of a spectral repair). */
function frameMagnitudes(x: Float32Array, frame: number, size: number, hop: number) {
  const w = sqrtHann(size);
  const re = new Float64Array(size), im = new Float64Array(size);
  const start = frameStart(frame, size, hop);
  for (let i = 0; i < size; i++) {
    const j = start + i;
    re[i] = j >= 0 && j < x.length ? x[j] * w[i] : 0;
  }
  fftInPlace(re, im);
  const m = new Float64Array(size / 2 + 1);
  for (let k = 0; k <= size / 2; k++) m[k] = Math.hypot(re[k], im[k]);
  return m;
}

/**
 * Edits one rectangle of the spectrogram. Modes: 0 turn down, 1 repair (fill
 * in from the audio just before and after, never louder than it was), 2
 * remove, 3 keep only this band during that time, 4 patch with the same
 * stretch from just before. `harmonics` above 1 also edits the same band at
 * 2x, 3x... its frequencies (a whistle or a note with its overtones).
 */
export function spectralEdit(x: Float32Array, rate: number, region: SpectralRegion, mode: number, amountDb: number, harmonics = 1) {
  const size = stftSize(rate), hop = size / 4, bins = size / 2 + 1;
  const n = x.length;
  const span = Math.max(0, region.end - region.start);
  // Work on a stretch around the region only; frames outside it pass through untouched.
  const margin = size * 2;
  const before = mode === 4 ? Math.ceil(span * rate) + size : 0;
  const s0 = Math.max(0, Math.floor(region.start * rate) - margin - before);
  const s1 = Math.min(n, Math.ceil(region.end * rate) + margin);
  if (s1 - s0 < size) return x;
  const seg = x.subarray(s0, s1);
  const f0 = Math.max(0, frameAt(region.start * rate - s0, size, hop));
  const f1 = frameAt(region.end * rate - s0, size, hop);
  const lowK = Math.max(0, Math.floor((Math.min(region.low, region.high) * size) / rate));
  const highK = Math.ceil((Math.max(region.low, region.high) * size) / rate);
  const ranges: [number, number][] = [];
  for (let h = 1; h <= Math.max(1, harmonics); h++) {
    const a = lowK * h, b = Math.min(bins - 1, highK * h);
    if (a >= bins - 1) break;
    ranges.push([a, b]);
  }
  const beforeMag = frameMagnitudes(seg, Math.max(0, f0 - 2), size, hop);
  const afterMag = frameMagnitudes(seg, f1 + 2, size, hop);
  // Patching copies whole frames from just before, so the copy is the real earlier audio.
  const shift = f1 - f0 + 3;
  const source = mode === 4 ? stftFrames(seg, size, hop) : null;
  const down = mode === 2 ? 0 : dbToGain(-amountDb);
  const edge = (k: number) => {
    // Soft edges over two bins, so the edit leaves no hard line.
    let best = 0;
    for (const [k0, k1] of ranges) {
      const d = Math.min(k - k0, k1 - k);
      best = Math.max(best, d >= 2 ? 1 : d < 0 ? 0 : (d + 1) / 3);
    }
    return best;
  };
  const inside = (k: number) => ranges.some(([k0, k1]) => k >= k0 && k <= k1);
  const processed = stftProcess(seg, size, hop, (f, re, im) => {
    if (f < f0 || f > f1) return;
    const t = f1 > f0 ? (f - f0) / (f1 - f0) : 0.5;
    const timeEdge = f === f0 || f === f1 ? 0.5 : 1;
    if (source) {
      const g = f - shift >= 0 ? f - shift : Math.min(source.frames - 1, f + shift);
      for (let k = 0; k < bins; k++) {
        const w = edge(k) * timeEdge;
        if (!w) continue;
        re[k] = (1 - w) * re[k] + w * source.re[g * bins + k];
        im[k] = (1 - w) * im[k] + w * source.im[g * bins + k];
      }
      return;
    }
    for (let k = 0; k < bins; k++) {
      const isIn = inside(k);
      let gain = 1;
      if (mode === 3) gain = isIn ? 1 : dbToGain(-60);
      else if (!isIn) continue;
      else if (mode === 1) {
        const target = beforeMag[k] * (1 - t) + afterMag[k] * t;
        const mag = Math.hypot(re[k], im[k]);
        gain = mag > target ? target / (mag + 1e-20) : 1;
      } else gain = down;
      const w = (mode === 3 ? 1 : edge(k)) * timeEdge;
      const final = 1 - w * (1 - gain);
      re[k] *= final;
      im[k] *= final;
    }
  });
  const y = Float32Array.from(x);
  // Paste back the middle, where the overlap-add is complete.
  const keepFrom = s0 === 0 ? 0 : size, keepTo = s1 === n ? s1 - s0 : s1 - s0 - size;
  for (let i = keepFrom; i < keepTo; i++) y[s0 + i] = processed[i];
  return y;
}

/* ---------------- Health check ---------------- */

export type Finding = {
  id: string;
  level: "ok" | "info" | "warn" | "bad";
  title: string;
  detail: string;
  /** Modules that fix it, with settings to start from. */
  fix?: { kind: RepairKind; params?: Record<string, number> }[];
};

export type HealthReport = {
  findings: Finding[];
  stats: { peak: number; rms: number; lufs: number; noiseFloor: number; dc: number; seconds: number; channels: number };
};

/** Listens to a clip's audio and reports what needs fixing. */
export function analyzeAudio(ch: Float32Array[], rate: number): HealthReport {
  const n = ch[0]?.length ?? 0;
  const findings: Finding[] = [];
  const peak = samplePeak(ch);
  let sum = 0, dcMax = 0;
  for (const x of ch) {
    let s = 0, m = 0;
    for (let i = 0; i < n; i++) (s += x[i] * x[i]), (m += x[i]);
    sum += s;
    dcMax = Math.max(dcMax, Math.abs(m / Math.max(1, n)));
  }
  const rms = Math.sqrt(sum / Math.max(1, n * ch.length));
  const lufs = integratedLoudness(ch, rate);
  // Noise floor: the quietest 50 ms windows.
  const win = Math.max(1, Math.round(rate * 0.05));
  const levels: number[] = [];
  for (let i = 0; i + win <= n; i += win) {
    let s = 0;
    for (const x of ch) for (let j = i; j < i + win; j++) s += x[j] * x[j];
    levels.push(10 * Math.log10(s / (win * ch.length) + 1e-20));
  }
  const noiseFloor = levels.length ? quantile(levels, 0.1) : -120;
  const seconds = n / rate;

  if (peak <= 1e-6) {
    findings.push({ id: "silent", level: "bad", title: "Silent", detail: "The clip has no sound to work on." });
    return { findings, stats: { peak: -Infinity, rms: -Infinity, lufs, noiseFloor, dc: 0, seconds, channels: ch.length } };
  }

  // Clipping: runs of samples stuck at the peak, or flat tops at a lower level.
  let clipRuns = 0;
  const clip = peak * 0.998;
  for (const x of ch) {
    let run = 0;
    for (let i = 0; i < n; i++) {
      if (Math.abs(x[i]) >= clip) run++;
      else {
        if (run >= 3) clipRuns++;
        run = 0;
      }
    }
  }
  if (clipRuns > 0 && (peak > 0.89 || clipRuns > 20)) {
    findings.push({ id: "clip", level: clipRuns > 50 ? "bad" : "warn", title: "Clipping", detail: `${clipRuns} clipped ${clipRuns === 1 ? "peak" : "peaks"} at ${gainToDb(peak).toFixed(1)} dBFS.`, fix: [{ kind: "declip" }] });
  }

  // Clicks, counted on the first minutes of the first channel.
  const probe = ch[0].subarray(0, Math.min(n, Math.round(rate * 180)));
  const clicks = declick(probe, rate, { sensitivity: 50, widthMs: 2, protect: true }).count;
  const crackles = declick(probe, rate, { sensitivity: 50, widthMs: 0.5, protect: false, crackle: true }).count;
  const probeMinutes = probe.length / rate / 60;
  const clickRate = clicks / Math.max(1 / 60, probeMinutes);
  const crackleRate = crackles / Math.max(1 / 60, probeMinutes);
  if (crackleRate > 600) findings.push({ id: "crackle", level: "warn", title: "Crackle", detail: `About ${Math.round(crackleRate)} tiny clicks a minute, like a worn record.`, fix: [{ kind: "decrackle" }] });
  if (clickRate > 6) findings.push({ id: "clicks", level: clickRate > 60 ? "bad" : "warn", title: "Clicks and pops", detail: `About ${Math.round(clickRate)} clicks a minute.`, fix: [{ kind: "declick" }] });

  const hum = detectHum(ch, rate);
  if (hum.strength > 10) findings.push({ id: "hum", level: hum.strength > 20 ? "bad" : "warn", title: "Hum", detail: `Mains hum at ${hum.frequency.toFixed(1)} Hz, ${hum.strength.toFixed(0)} dB above its surroundings.`, fix: [{ kind: "dehum", params: { base: Math.abs(hum.frequency - 60) < 2 ? 2 : 1 } }] });

  if (dcMax > 0.005) findings.push({ id: "dc", level: "warn", title: "DC offset", detail: `The waveform sits ${(dcMax * 100).toFixed(1)}% off centre.`, fix: [{ kind: "dc", params: { rumble: 20 } }] });

  // Rumble and hiss: the share of energy below 40 Hz, and above 6 kHz in the quietest frames.
  const size = stftSize(rate), hop = size / 4;
  const { power, frames, bins } = powerFrames(ch[0].subarray(0, Math.min(n, Math.round(rate * 60))), size, hop);
  let lowE = 0, allE = 0;
  const totals: { f: number; s: number }[] = [];
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let k = 1; k < bins; k++) {
      const e = power[f * bins + k];
      s += e;
      if ((k * rate) / size < 40) lowE += e;
    }
    allE += s;
    totals.push({ f, s });
  }
  if (allE > 0 && lowE / allE > 0.25) findings.push({ id: "rumble", level: "warn", title: "Rumble", detail: `${Math.round((lowE / allE) * 100)}% of the energy is below 40 Hz.`, fix: [{ kind: "dc", params: { rumble: 40 } }] });
  totals.sort((a, b) => a.s - b.s);
  const quiet = totals.slice(0, Math.max(1, Math.ceil(totals.length * 0.1)));
  let hiss = 0, quietAll = 0;
  for (const { f } of quiet)
    for (let k = 1; k < bins; k++) {
      const e = power[f * bins + k];
      quietAll += e;
      if ((k * rate) / size > 6000) hiss += e;
    }
  // Noise is spread across the spectrum; quiet music is a few strong partials.
  const meanQuiet = new Float64Array(bins);
  for (const { f } of quiet) for (let k = 1; k < bins; k++) meanQuiet[k] += power[f * bins + k];
  let logSum = 0, linSum = 0, used = 0;
  for (let k = 2; k < bins && (k * rate) / size < 16000; k++) {
    logSum += Math.log(meanQuiet[k] + 1e-30);
    linSum += meanQuiet[k];
    used++;
  }
  const flatness = used && linSum > 0 ? Math.exp(logSum / used) / (linSum / used) : 0;
  const peakDb = gainToDb(peak);
  if (noiseFloor > -60 && peakDb - noiseFloor < 45 && flatness > 0.05) {
    const hissy = quietAll > 0 && hiss / quietAll > 0.35;
    findings.push({
      id: "noise",
      level: noiseFloor > -45 ? "bad" : "warn",
      title: hissy ? "Hiss" : "Background noise",
      detail: `The noise floor is ${noiseFloor.toFixed(0)} dBFS, ${(peakDb - noiseFloor).toFixed(0)} dB under the peaks.`,
      fix: hissy ? [{ kind: "dehiss", params: { reduction: Math.min(20, Math.round(50 - (peakDb - noiseFloor) / 2)) } }] : [{ kind: "denoise", params: { reduction: Math.min(24, Math.max(8, Math.round(60 - (peakDb - noiseFloor)))) } }],
    });
  }

  if (ch.length >= 2) {
    const off = channelOffset(ch[0], ch[1], rate);
    if (off.corr > 0.98 && Math.abs(off.lag) === 0) findings.push({ id: "mono", level: "info", title: "Mono in stereo", detail: "Left and right are the same. Keep one channel to save space, or leave it." });
    else {
      if (off.lag !== 0 && Math.abs(off.corr) > 0.5 && Math.abs(off.corr) > Math.abs(off.zero) * 1.1)
        findings.push({ id: "offset", level: "warn", title: "Channels out of time", detail: `The right channel is ${Math.abs(off.lag)} samples ${off.lag > 0 ? "late" : "early"}; mono playback will sound thin.`, fix: [{ kind: "stereo", params: { align: 1, polarity: 1, output: 0 } }] });
      if (off.corr < -0.3) findings.push({ id: "polarity", level: "bad", title: "Reversed polarity", detail: "One channel is upside down; the two cancel in mono.", fix: [{ kind: "stereo", params: { align: 1, polarity: 1, output: 0 } }] });
    }
  }

  if (Number.isFinite(lufs) && lufs < -30) findings.push({ id: "quiet", level: "info", title: "Quiet", detail: `Integrated loudness is ${lufs.toFixed(1)} LUFS.`, fix: [{ kind: "normalize", params: { mode: 1, lufs: -16 } }] });

  // Uneven level: the spread of loud passages.
  const loud = levels.filter((l) => l > noiseFloor + 15);
  if (loud.length > 40) {
    const spread = quantile(loud, 0.9) - quantile(loud, 0.1);
    if (spread > 24) findings.push({ id: "uneven", level: "info", title: "Uneven level", detail: `Loud passages vary by ${spread.toFixed(0)} dB.`, fix: [{ kind: "leveler" }] });
  }

  const cutoff = detectCutoff(ch, rate);
  if (cutoff)
    findings.push({
      id: "bandwidth",
      level: cutoff < 8000 ? "warn" : "info",
      title: "Lost highs",
      detail: `Almost nothing above ${formatKhz(cutoff)}: an MP3, a phone line, AM radio or tape cut it off.`,
      fix: [{ kind: "bandwidth", params: { cutoff: 0, codec: cutoff < 16000 ? 1 : 0 } }],
    });

  if (seconds >= 10) {
    const tuning = detectTuning(ch, rate);
    if (tuning.confidence > 0.5 && Math.abs(tuning.cents) > 20)
      findings.push({
        id: "tuning",
        level: "info",
        title: "Off concert pitch",
        detail: `The music sits ${Math.abs(tuning.cents).toFixed(0)} cents ${tuning.cents > 0 ? "sharp" : "flat"} of A = 440 Hz. If it was transferred at the wrong speed, tune it back.`,
        fix: [{ kind: "speed", params: { tune: 1 } }],
      });
  }

  if (!findings.length) findings.push({ id: "ok", level: "ok", title: "Sounds clean", detail: "No clipping, clicks, hum or strong noise found." });
  return { findings, stats: { peak: peakDb, rms: gainToDb(rms), lufs, noiseFloor, dc: dcMax, seconds, channels: ch.length } };
}

/* ---------------- Spectrogram for the editor ---------------- */

export type SpectrogramImage = { columns: number; rows: number; db: Float32Array; low: number; high: number; start: number; end: number; floor: number; peak: number };

/** Log-frequency spectrogram of `[start, end)` seconds, max-pooled to `columns × rows`. */
export function spectrogramImage(ch: Float32Array[], rate: number, start: number, end: number, columns: number, rows: number, low = 30): SpectrogramImage {
  const n = ch[0]?.length ?? 0;
  const a = Math.max(0, Math.floor(start * rate)), b = Math.min(n, Math.ceil(end * rate));
  const len = Math.max(1, b - a);
  const mono = new Float32Array(len);
  for (const x of ch) for (let i = 0; i < len; i++) mono[i] += x[a + i] / ch.length;
  const size = stftSize(rate, 0.043);
  const hop = Math.max(size / 8, Math.floor(len / columns));
  const { power, frames, bins } = powerFrames(mono, size, hop);
  const high = rate / 2;
  const db = new Float32Array(columns * rows).fill(-140);
  const rowBins = Array.from({ length: rows + 1 }, (_, r) => Math.min(bins - 1, Math.max(1, Math.round(((low * (high / low) ** (r / rows)) * size) / rate))));
  let peak = -140;
  for (let c = 0; c < columns; c++) {
    const fa = Math.floor((c * frames) / columns), fb = Math.max(fa + 1, Math.floor(((c + 1) * frames) / columns));
    for (let r = 0; r < rows; r++) {
      const ka = rowBins[r], kb = Math.max(ka + 1, rowBins[r + 1]);
      let m = 0;
      for (let f = fa; f < fb && f < frames; f++) for (let k = ka; k < kb && k < bins; k++) m = Math.max(m, power[f * bins + k]);
      const v = 10 * Math.log10(m / (size * size * 0.25) + 1e-20);
      db[c * rows + r] = v;
      if (v > peak) peak = v;
    }
  }
  return { columns, rows, db, low, high, start: a / rate, end: b / rate, floor: peak - 90, peak };
}

/** Row (0 = bottom) to frequency on the image's log axis, and back. */
export const rowToHz = (img: Pick<SpectrogramImage, "low" | "high">, y: number) => img.low * (img.high / img.low) ** y;
export const hzToRow = (img: Pick<SpectrogramImage, "low" | "high">, hz: number) => Math.log(Math.max(img.low, hz) / img.low) / Math.log(img.high / img.low);
