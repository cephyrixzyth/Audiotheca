/**
 * Set history: which tracks were heard in the mix and when, and the files a
 * set or a recorded mix can be exported as (tracklist, CSV, CUE sheet, M3U8).
 */
import type { SetEntry } from "./collection";
import { trackParts } from "./collection";

/** A track counts as played after this long in the mix without a break. */
export const PLAYED_AFTER_SECONDS = 10;
/** Below this gain (channel fader × crossfader × master) a deck is not counted as heard. */
export const AUDIBLE_GAIN = 0.1;

export type OnAir = {
  deck: string;
  trackKey: string;
  name: string;
  gain: number;
  playing: boolean;
  bpm: number | null;
  key: string | null;
  path?: string;
  duration?: number;
};

/**
 * Watches the decks and reports a track once it has been audible for
 * PLAYED_AFTER_SECONDS. Each load of a track on a deck is reported once.
 */
export class PlayTracker {
  private heard = new Map<string, { trackKey: string; since: number | null; reported: boolean }>();

  constructor(private readonly after = PLAYED_AFTER_SECONDS * 1000) {}

  /** `now` in epoch milliseconds. Returns the entries that just became plays, timed from when they were first heard. */
  tick(now: number, decks: readonly OnAir[]): SetEntry[] {
    const played: SetEntry[] = [];
    for (const deck of decks) {
      let state = this.heard.get(deck.deck);
      if (!state || state.trackKey !== deck.trackKey) {
        state = { trackKey: deck.trackKey, since: null, reported: false };
        this.heard.set(deck.deck, state);
      }
      if (state.reported) continue;
      const audible = deck.playing && deck.gain >= AUDIBLE_GAIN;
      if (!audible) {
        state.since = null;
        continue;
      }
      state.since ??= now;
      if (now - state.since >= this.after) {
        state.reported = true;
        played.push({
          trackKey: deck.trackKey, name: deck.name, deck: deck.deck, at: state.since, bpm: deck.bpm, key: deck.key,
          ...(deck.path ? { path: deck.path } : {}), ...(deck.duration ? { duration: deck.duration } : {}),
        });
      }
    }
    for (const id of [...this.heard.keys()]) if (!decks.some((deck) => deck.deck === id)) this.heard.delete(id);
    return played;
  }

  /** Forgets a deck, so a track loaded again counts again. */
  reset(deck?: string) {
    if (deck) this.heard.delete(deck);
    else this.heard.clear();
  }
}

/** Seconds into a recording for each entry. Tracks already playing when it started sit at 0. */
export function mixOffsets(entries: readonly SetEntry[], recordingStarted: number, recordingEnded = Infinity): TimedEntry[] {
  const timed = [...entries]
    .filter((entry) => entry.at < recordingEnded)
    .sort((a, b) => a.at - b.at)
    .map((entry) => ({ entry, offset: Math.max(0, (entry.at - recordingStarted) / 1000) }));
  // Of the tracks started before the recording, only the latest is still playing at its start.
  const lastBefore = timed.reduce((last, item, index) => item.offset === 0 ? index : last, -1);
  return timed.filter((item, index) => item.offset > 0 || index === lastBefore);
}

export type TimedEntry = { entry: SetEntry; offset: number };

/** Offsets from the first entry, for a set that was not recorded. */
export function setOffsets(entries: readonly SetEntry[]): TimedEntry[] {
  const first = entries[0]?.at ?? 0;
  return [...entries].sort((a, b) => a.at - b.at).map((entry) => ({ entry, offset: (entry.at - first) / 1000 }));
}

const pad = (value: number) => String(Math.floor(value)).padStart(2, "0");

/** 1:02:03 or 02:03. */
export function clockText(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(s / 3600);
  return hours ? `${hours}:${pad((s / 60) % 60)}:${pad(s % 60)}` : `${pad(s / 60)}:${pad(s % 60)}`;
}

const display = (entry: SetEntry) => {
  const { artist, title } = trackParts(entry.name);
  return artist ? `${artist} - ${title}` : title;
};

/** One line per track, "00:00 Artist - Title", as mix sites and tracklist databases take it. */
export function tracklistText(items: readonly TimedEntry[], heading?: string) {
  const lines = items.map(({ entry, offset }, index) => `${String(index + 1).padStart(2, "0")}. ${clockText(offset)} ${display(entry)}`);
  return (heading ? heading + "\n\n" : "") + lines.join("\n") + "\n";
}

const csvCell = (value: string | number | null | undefined) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(text) || /^[=+\-@\t\r]/.test(text) ? `"${(/^[=+\-@\t\r]/.test(text) ? "'" : "") + text.replace(/"/g, '""')}"` : text;
};

export function tracklistCsv(items: readonly TimedEntry[]) {
  const rows = [["#", "Start", "Played at", "Deck", "Artist", "Title", "BPM", "Key", "File"]];
  items.forEach(({ entry, offset }, index) => {
    const { artist, title } = trackParts(entry.name);
    rows.push([String(index + 1), clockText(offset), new Date(entry.at).toISOString(), entry.deck, artist, title,
      entry.bpm ? entry.bpm.toFixed(1) : "", entry.key ?? "", entry.path ?? entry.name]);
  });
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const cueQuote = (text: string) => `"${text.replace(/"/g, "'").replace(/[\r\n]+/g, " ")}"`;

/** A CUE sheet that splits a recorded mix into its tracks (INDEX in minutes:seconds:frames, 75 frames a second). */
export function cueSheet(items: readonly TimedEntry[], mixFile: string, title = "DJ mix", performer = "") {
  const fileType = /\.wav$/i.test(mixFile) ? "WAVE" : /\.mp3$/i.test(mixFile) ? "MP3" : "WAVE";
  const out = [
    ...(performer ? [`PERFORMER ${cueQuote(performer)}`] : []),
    `TITLE ${cueQuote(title)}`,
    `FILE ${cueQuote(mixFile)} ${fileType}`,
  ];
  items.forEach(({ entry, offset }, index) => {
    const { artist, title: name } = trackParts(entry.name);
    const frames = Math.round(offset * 75);
    const time = `${pad(frames / 4500)}:${pad((frames / 75) % 60)}:${pad(frames % 75)}`;
    out.push(`  TRACK ${String(index + 1).padStart(2, "0")} AUDIO`);
    out.push(`    TITLE ${cueQuote(name)}`);
    if (artist) out.push(`    PERFORMER ${cueQuote(artist)}`);
    out.push(`    INDEX 01 ${time}`);
  });
  return out.join("\r\n") + "\r\n";
}

/** An extended M3U playlist of the set, for playing it back or importing it elsewhere. */
export function setPlaylist(entries: readonly SetEntry[]) {
  const lines = ["#EXTM3U"];
  for (const entry of entries) {
    lines.push(`#EXTINF:${Math.round(entry.duration ?? -1)},${display(entry)}`);
    lines.push(entry.path ?? entry.name);
  }
  return lines.join("\n") + "\n";
}

/** Plays per track key within a set, for "played" marks in the library. */
export function playedKeys(entries: readonly SetEntry[]) {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.trackKey, (counts.get(entry.trackKey) ?? 0) + 1);
  return counts;
}
