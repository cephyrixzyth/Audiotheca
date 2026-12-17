import { encodeWav } from "../studio/encode";
import { stretchAudio } from "../studio/stretch";

/** Longest sound (after trimming) that is rendered for key matching or drag-out. */
export const MAX_RENDER_SECONDS = 60;

const CHROMATIC = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLATS: Record<string, string> = { DB: "C#", EB: "D#", GB: "F#", AB: "G#", BB: "A#" };

/** Pitch class 0–11 for a key such as "C", "F#m", "Bb minor"; null when unknown. */
export function pitchClass(key: string | undefined): number | null {
  const match = /^\s*([A-Ga-g])([#b♯♭]?)/.exec(key ?? "");
  if (!match) return null;
  const accidental = match[2] === "♯" ? "#" : match[2] === "♭" ? "b" : match[2];
  const name = (match[1] + accidental).toUpperCase();
  const index = CHROMATIC.indexOf(FLATS[name] ?? name);
  return index < 0 ? null : index;
}

/** Semitones (−6…+5) that move a sound from its key to the project key; 0 when either is unknown. */
export function semitonesToKey(assetKey: string | undefined, projectKey: string): number {
  const from = pitchClass(assetKey);
  const to = pitchClass(projectKey);
  if (from == null || to == null) return 0;
  let delta = (to - from + 12) % 12;
  if (delta > 5) delta -= 12;
  return delta;
}

export interface PreviewPlan {
  /** Playback speed: project tempo ÷ sound tempo when tempo sync is on. */
  speed: number;
  /** Pitch change in semitones, independent of speed. */
  semitones: number;
}

/** How a sound should be played to sit in the project: speed for tempo, semitones for key and manual shift. */
export function previewPlan(
  asset: { bpm?: number; key?: string },
  session: { projectBpm: number; projectKey: string; tempoSync: boolean; keySync?: boolean; pitchShiftSemitones: number },
): PreviewPlan {
  const speed =
    session.tempoSync && asset.bpm && asset.bpm > 0 && session.projectBpm > 0
      ? Math.max(0.25, Math.min(4, session.projectBpm / asset.bpm))
      : 1;
  const key = session.keySync ? semitonesToKey(asset.key, session.projectKey) : 0;
  return { speed, semitones: key + (session.pitchShiftSemitones || 0) };
}

/** True when the plan needs pitch moved apart from speed, which the browser's own playback cannot do. */
export const needsRender = (plan: PreviewPlan) => plan.semitones !== 0;

/** Frames [from, to) of each channel for a 0–1 trim range. */
export function trimChannels(channels: Float32Array[], start: number, end: number): Float32Array[] {
  const length = channels[0]?.length ?? 0;
  const from = Math.max(0, Math.min(length - 1, Math.floor(length * Math.max(0, start))));
  const to = Math.max(from + 1, Math.min(length, Math.ceil(length * Math.min(1, end))));
  return channels.map((c) => c.slice(from, to));
}

/** A short, readable file name for a rendered range, e.g. "kick (0.25–0.75s, 128 BPM, +2 st).wav". */
export function renderName(name: string, plan: PreviewPlan, range?: { start: number; end: number; seconds: number }): string {
  const base = name.replace(/\.[^.]+$/, "");
  const bits: string[] = [];
  if (range && (range.start > 0 || range.end < 1)) {
    bits.push(`${(range.start * range.seconds).toFixed(2)}–${(range.end * range.seconds).toFixed(2)}s`);
  }
  if (plan.speed !== 1) bits.push(`${Math.round(plan.speed * 100)}% speed`);
  if (plan.semitones) bits.push(`${plan.semitones > 0 ? "+" : ""}${plan.semitones} st`);
  return `${base}${bits.length ? ` (${bits.join(", ")})` : ""}.wav`.replace(/[\\/:*?"<>|]/g, "-");
}

/** Fetches and decodes the sound at `url`. */
export async function decodeAudio(url: string): Promise<AudioBuffer> {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) throw new Error(`Library returned HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  return new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes);
}

/**
 * Decodes the sound at `url`, keeps the trimmed range and applies the plan,
 * returning a WAV. Refuses sounds longer than MAX_RENDER_SECONDS after trimming.
 */
export async function renderPreview(
  url: string,
  range: { start: number; end: number },
  plan: PreviewPlan,
): Promise<{ blob: Blob; seconds: number; sourceSeconds: number }> {
  const decoded = await decodeAudio(url);
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
  const trimmed = trimChannels(channels, range.start, range.end);
  const seconds = trimmed[0].length / decoded.sampleRate;
  if (seconds > MAX_RENDER_SECONDS) {
    throw new Error(`Matching works on sounds up to ${MAX_RENDER_SECONDS} seconds; trim this one first.`);
  }
  const out = stretchAudio(trimmed, decoded.sampleRate, plan);
  return { blob: encodeWav(out, decoded.sampleRate, 16), seconds: out[0].length / decoded.sampleRate, sourceSeconds: decoded.duration };
}
