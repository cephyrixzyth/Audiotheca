/** Pure helpers for the Listen player: EQ, ReplayGain, queue order, lyrics timing. */

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export type EqGains = number[]; // dB per band, same order as EQ_FREQUENCIES

export const EQ_PRESETS: Record<string, EqGains> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  "Bass boost": [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  "Bass cut": [-6, -5, -3, -1, 0, 0, 0, 0, 0, 0],
  "Treble boost": [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  Vocal: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  Loudness: [5, 4, 2, 0, -1, 0, 1, 2, 4, 5],
  "Late night": [-3, -2, -1, 0, 1, 2, 2, 1, 0, -2],
  Electronic: [5, 4, 1, 0, -2, 1, 1, 2, 4, 5],
  Rock: [4, 3, 2, 1, -1, -1, 1, 2, 3, 4],
  Classical: [3, 2, 1, 0, 0, 0, -1, -1, 1, 2],
  Jazz: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
  "Spoken word": [-4, -3, -1, 1, 3, 4, 4, 2, 0, -3],
};

export function clampGain(db: number, limit = 12): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(-limit, Math.min(limit, Math.round(db * 10) / 10));
}

export type ReplayGainMode = "off" | "track" | "album" | "auto";

export interface GainTags {
  rg_track_gain: number | null;
  rg_album_gain: number | null;
  rg_track_peak: number | null;
  rg_album_peak: number | null;
}

/**
 * Linear volume for a track's ReplayGain tags. "auto" uses album gain when the
 * next or previous song is from the same album (so an album keeps its own
 * dynamics), track gain otherwise. Untagged songs get `fallbackDb`.
 */
export function replayGainLinear(
  tags: GainTags,
  mode: ReplayGainMode,
  options: { preampDb?: number; fallbackDb?: number; preventClipping?: boolean; sameAlbumAsNeighbour?: boolean } = {},
): number {
  if (mode === "off") return 1;
  const preamp = options.preampDb ?? 0;
  const useAlbum = mode === "album" || (mode === "auto" && options.sameAlbumAsNeighbour);
  const gain = useAlbum ? (tags.rg_album_gain ?? tags.rg_track_gain) : (tags.rg_track_gain ?? tags.rg_album_gain);
  const peak = useAlbum ? (tags.rg_album_peak ?? tags.rg_track_peak) : (tags.rg_track_peak ?? tags.rg_album_peak);
  const db = (gain ?? options.fallbackDb ?? 0) + preamp;
  let linear = Math.pow(10, db / 20);
  if (options.preventClipping !== false && peak && peak > 0 && linear * peak > 1) linear = 1 / peak;
  return Math.max(0.01, Math.min(linear, 8));
}

export type RepeatMode = "off" | "all" | "one";

/** The index to play after `index`, or -1 when the queue is done. */
export function nextIndex(index: number, length: number, repeat: RepeatMode): number {
  if (length <= 0) return -1;
  if (repeat === "one") return index;
  if (index + 1 < length) return index + 1;
  return repeat === "all" ? 0 : -1;
}

export function previousIndex(index: number, length: number, repeat: RepeatMode): number {
  if (length <= 0) return -1;
  if (index > 0) return index - 1;
  return repeat === "all" ? length - 1 : 0;
}

/** Shuffle a queue, keeping the song at `keepFirst` (if any) at the front. */
export function shuffled<T>(items: T[], keepFirst = -1, random: () => number = Math.random): T[] {
  const rest = items.filter((_, i) => i !== keepFirst);
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return keepFirst >= 0 && keepFirst < items.length ? [items[keepFirst], ...rest] : rest;
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= items.length) return items.slice();
  const out = items.slice();
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, item);
  return out;
}

/** Where the current song ends up after moving one row (so playback keeps its place). */
export function indexAfterMove(current: number, from: number, to: number): number {
  if (current === from) return to;
  if (from < current && to >= current) return current - 1;
  if (from > current && to <= current) return current + 1;
  return current;
}

/** The lyric line to highlight at `ms` (lines sorted by start), or -1 before the first. */
export function lyricIndexAt(lines: Array<{ start?: number }>, ms: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = lines[mid].start ?? 0;
    if (start <= ms) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** The chapter playing at `seconds`, or -1. */
export function chapterAt(chapters: Array<{ start: number }>, seconds: number): number {
  return lyricIndexAt(chapters.map((c) => ({ start: c.start * 1000 })), seconds * 1000);
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

/** Equal-power crossfade gains for progress 0..1 (outgoing, incoming). */
export function crossfadeGains(progress: number): [number, number] {
  const p = Math.max(0, Math.min(1, progress));
  return [Math.cos((p * Math.PI) / 2), Math.sin((p * Math.PI) / 2)];
}

/** Browsers play these natively; anything else is asked for as Opus (or MP3 on Safari). */
const NATIVE = new Set(["mp3", "flac", "ogg", "oga", "opus", "m4a", "m4b", "mp4", "aac", "wav", "wave"]);
export function playbackFormat(suffix: string, safari = false): string | undefined {
  if (NATIVE.has(suffix.toLowerCase())) {
    if (safari && (suffix === "ogg" || suffix === "opus" || suffix === "oga")) return "mp3";
    return undefined;
  }
  return safari ? "mp3" : "opus";
}

/** Seconds of a track left before a gapless hand-over should start the next one. */
export const GAPLESS_LEAD_S = 0.12;
