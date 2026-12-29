/**
 * Transcripts of speech in clips: subtitles (SRT, WebVTT), plain text, search
 * across the session, and editing by text. Deleting words from a transcript
 * cuts the matching audio out of the clip and closes the gap; on several
 * tracks at once it cuts the same time from all of them (multitrack spoken
 * word, such as a podcast recorded on one mic per person). Pure.
 */
import type { IdFactory } from "./edit";
import { removeTime, sortClips } from "./edit";
import { clearRange } from "./comp";
import { shiftAutomation } from "./automation";
import type { Clip, Session, Source, Transcript, Word } from "./model";
import { MIN_CLIP, clipEnd, isMidi } from "./model";

/** Words that are usually hesitation, offered for removal in one go. */
export const FILLERS = ["um", "umm", "uh", "uhh", "er", "erm", "ah", "eh", "hmm", "mm", "mhm", "like", "you know", "i mean", "sort of", "kind of"];
const SOFT_FILLERS = new Set(["like", "you know", "i mean", "sort of", "kind of"]);

export const wordKey = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, "").trim();

/** A word placed on the timeline through a clip. */
export type TimelineWord = Word & { clipId: string; trackId: string; index: number; at: number; until: number };

/** Words of a clip's source that the clip plays, at their timeline times. Reversed clips have none. */
export function clipWords(s: Session, trackId: string, c: Clip): TimelineWord[] {
  if (isMidi(c) || c.reverse) return [];
  const words = transcriptOf(s, c.sourceId)?.words ?? [];
  const out: TimelineWord[] = [];
  words.forEach((w, index) => {
    if (w.end <= c.offset || w.start >= c.offset + c.length) return;
    const at = c.start + Math.max(0, w.start - c.offset);
    const until = c.start + Math.min(c.length, w.end - c.offset);
    out.push({ ...w, clipId: c.id, trackId, index, at, until });
  });
  return out;
}

/** A source's transcript, following renders (stretch excluded: its times differ) back to the audio that has one. */
export function transcriptOf(s: Pick<Session, "sources">, sourceId: string): Transcript | undefined {
  let src: Source | undefined = s.sources.find((x) => x.id === sourceId);
  for (let guard = 0; src && guard < 16; guard++) {
    if (src.transcript) return src.transcript;
    const from = src.repair?.from ?? src.plugins?.from ?? src.script?.from;
    src = from ? s.sources.find((x) => x.id === from) : undefined;
  }
  return undefined;
}

/** Every word on the listed tracks (all tracks when none are listed), in timeline order. */
export function sessionWords(s: Session, trackIds?: string[]): TimelineWord[] {
  return s.tracks
    .filter((t) => (!trackIds || trackIds.includes(t.id)) && t.kind === "audio")
    .flatMap((t) => t.clips.flatMap((c) => clipWords(s, t.id, c)))
    .sort((a, b) => a.at - b.at);
}

/** Words that match a search, as phrases: each hit is the run of words that matches. */
export function searchWords(words: TimelineWord[], query: string): TimelineWord[][] {
  const q = wordKey(query).split(/\s+/).filter(Boolean);
  if (!q.length) return [];
  const hits: TimelineWord[][] = [];
  for (let i = 0; i + q.length <= words.length; i++) {
    let ok = true;
    for (let j = 0; j < q.length && ok; j++) {
      const w = wordKey(words[i + j].text);
      ok = j === q.length - 1 ? w.startsWith(q[j]) : w === q[j];
    }
    if (ok) hits.push(words.slice(i, i + q.length));
  }
  return hits;
}

/** Indexes (into `words`) of filler words; soft fillers ("like", "you know") only when `soft` is on. */
export function fillerIndexes(words: Pick<Word, "text">[], soft = false): number[] {
  const out: number[] = [];
  for (let i = 0; i < words.length; i++) {
    const one = wordKey(words[i].text);
    const two = i + 1 < words.length ? one + " " + wordKey(words[i + 1].text) : "";
    if (two && FILLERS.includes(two) && (soft || !SOFT_FILLERS.has(two))) {
      out.push(i, i + 1);
      i++;
    } else if (FILLERS.includes(one) && (soft || !SOFT_FILLERS.has(one))) out.push(i);
  }
  return out;
}

/** Pauses between words longer than `longer` seconds, as [from, to) timeline spans trimmed to leave `keep` seconds. */
export function longPauses(words: TimelineWord[], longer: number, keep: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i],
      b = words[i + 1];
    if (a.trackId !== b.trackId && a.clipId !== b.clipId && b.at < a.until) continue;
    const gap = b.at - a.until;
    if (gap > longer) out.push([a.until + keep / 2, b.at - keep / 2]);
  }
  return mergeSpans(out);
}

/** Sorted, merged spans. */
export function mergeSpans(spans: [number, number][], join = 0.001): [number, number][] {
  const sorted = spans.filter(([a, b]) => b - a > 1e-6).map(([a, b]): [number, number] => [a, b]).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1] + join) last[1] = Math.max(last[1], s[1]);
    else out.push(s);
  }
  return out;
}

/** The timeline spans that removing these words takes out. Neighbouring removed words join into one cut. */
export function cutsForWords(picked: TimelineWord[], all: TimelineWord[], pad = 0.01): [number, number][] {
  const ordered = [...all].sort((a, b) => a.at - b.at);
  const chosen = new Set(picked.map((w) => w.clipId + ":" + w.index));
  const spans: [number, number][] = [];
  ordered.forEach((w, i) => {
    if (!chosen.has(w.clipId + ":" + w.index)) return;
    // Take the pause after the word too when the next word is also cut or there is no next word, so cuts join up.
    const next = ordered[i + 1];
    const prev = ordered[i - 1];
    const from = prev && !chosen.has(prev.clipId + ":" + prev.index) ? Math.max(prev.until, w.at - pad) : w.at - pad;
    const to = next ? (chosen.has(next.clipId + ":" + next.index) ? next.at : Math.min(next.at, w.until + pad)) : w.until + pad;
    spans.push([Math.max(0, from), Math.max(from, to)]);
  });
  return mergeSpans(spans);
}

/**
 * Cuts spans out of the timeline. With `everyTrack`, the time is removed from
 * the whole session (all tracks, automation and markers move up). Otherwise
 * only the listed tracks lose the audio, and their later clips close up.
 */
export function cutSpans(s: Session, spans: [number, number][], newId: IdFactory, everyTrack: boolean, trackIds: string[] = []): Session {
  const ordered = mergeSpans(spans).sort((a, b) => b[0] - a[0]);
  let out = s;
  for (const [a, b] of ordered) {
    if (b - a < MIN_CLIP / 2) continue;
    if (everyTrack) out = removeTime(out, a, b - a, newId);
    else
      out = {
        ...out,
        tracks: out.tracks.map((t) => {
          if (!trackIds.includes(t.id)) return t;
          const kept = clearRange(t.clips, a, b, newId).map((c) => (c.start >= b - 1e-9 ? { ...c, start: c.start - (b - a) } : c));
          // Short fades where the cut joins, so it does not click.
          const joined = kept.map((c) => {
            if (Math.abs(c.start - a) < 1e-6 && c.fadeIn < 0.005) return { ...c, fadeIn: Math.min(0.005, c.length / 2) };
            if (Math.abs(clipEnd(c) - a) < 1e-6 && c.fadeOut < 0.005) return { ...c, fadeOut: Math.min(0.005, c.length / 2) };
            return c;
          });
          return { ...t, clips: sortClips(joined), automation: shiftAutomation(t.automation, b, -(b - a)) };
        }),
      };
  }
  return out;
}

/* ---------------- Text formats ---------------- */

/** Groups words into subtitle cues of at most `chars` characters and `seconds` long, breaking at pauses. */
export function cues(words: Pick<Word, "start" | "end" | "text" | "speaker">[], chars = 42, seconds = 6, gap = 0.7) {
  const out: { start: number; end: number; text: string }[] = [];
  let cur: { start: number; end: number; text: string; speaker?: string } | null = null;
  for (const w of words) {
    const t = w.text.trim();
    if (!t) continue;
    const breakHere =
      !cur || w.start - cur.end > gap || cur.text.length + 1 + t.length > chars * 2 || w.end - cur.start > seconds || (w.speaker && w.speaker !== cur.speaker) || /[.?!]$/.test(cur.text) && cur.text.length > chars / 2;
    if (breakHere) {
      if (cur) out.push({ start: cur.start, end: cur.end, text: lineBreak(cur.text, chars) });
      cur = { start: w.start, end: w.end, text: (w.speaker ? w.speaker + ": " : "") + t, speaker: w.speaker };
    } else {
      cur!.text += " " + t;
      cur!.end = w.end;
    }
  }
  if (cur) out.push({ start: cur.start, end: cur.end, text: lineBreak(cur.text, chars) });
  return out;
}

function lineBreak(text: string, chars: number) {
  if (text.length <= chars) return text;
  const mid = text.lastIndexOf(" ", Math.min(text.length - 1, Math.ceil(text.length / 2) + 4));
  return mid > 0 ? text.slice(0, mid) + "\n" + text.slice(mid + 1) : text;
}

const stamp = (t: number, sep: string) => {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000),
    m = Math.floor(ms / 60000) % 60,
    s = Math.floor(ms / 1000) % 60;
  const p = (x: number, n = 2) => String(x).padStart(n, "0");
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(ms % 1000, 3)}`;
};

export function toSrt(words: Pick<Word, "start" | "end" | "text" | "speaker">[]) {
  return cues(words).map((c, i) => `${i + 1}\r\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\r\n${c.text.replace(/\n/g, "\r\n")}\r\n`).join("\r\n");
}

export function toVtt(words: Pick<Word, "start" | "end" | "text" | "speaker">[]) {
  return "WEBVTT\n\n" + cues(words).map((c) => `${stamp(c.start, ".")} --> ${stamp(c.end, ".")}\n${c.text.replace(/-->/g, "→")}\n`).join("\n");
}

/** Plain text with a timestamp per paragraph (a new paragraph after each long pause or speaker change). */
export function toText(words: Pick<Word, "start" | "end" | "text" | "speaker">[], gap = 1.5) {
  const paras: string[] = [];
  let line = "";
  let last: (typeof words)[number] | null = null;
  for (const w of words) {
    if (!last || w.start - last.end > gap || w.speaker !== last.speaker) {
      if (line) paras.push(line);
      line = `[${stamp(w.start, ".").slice(0, 8)}] ${w.speaker ? w.speaker + ": " : ""}${w.text.trim()}`;
    } else line += " " + w.text.trim();
    last = w;
  }
  if (line) paras.push(line);
  return paras.join("\n\n") + "\n";
}

/** Words placed on the timeline back to their own times (for subtitles of the whole session). */
export const timelineToWords = (words: TimelineWord[]): Word[] => words.map((w) => ({ start: w.at, end: w.until, text: w.text, ...(w.speaker ? { speaker: w.speaker } : {}) }));

/** Reads a transcript from SRT or WebVTT (one word span per cue line, spread evenly) or the API's JSON. */
export function parseSubtitles(text: string): Word[] {
  const out: Word[] = [];
  const time = (x: string) => {
    const m = x.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})$/);
    return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, "0")) / 1000 : NaN;
  };
  for (const block of text.replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim());
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const [a, b] = lines[at].split("-->").map((x) => time(x.split(" ").filter(Boolean)[0] ?? x));
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
    const said = lines.slice(at + 1).join(" ").replace(/<[^>]+>/g, "").split(/\s+/).filter(Boolean);
    said.forEach((w, i) => out.push({ start: a + ((b - a) * i) / said.length, end: a + ((b - a) * (i + 1)) / said.length, text: w }));
  }
  return out;
}
