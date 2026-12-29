/**
 * SMPTE timecode for working to picture: format and parse HH:MM:SS:FF at the
 * common film and broadcast rates (with drop-frame at 29.97 and 59.94), ADR
 * cue lists, and the exports a re-recording mixer or ADR stage expects.
 */
import type { AdrCue, Marker, Session, Timecode } from "./model";

export const TIMECODE_RATES = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60] as const;
export const DEFAULT_TIMECODE: Timecode = { fps: 25, drop: false, start: 0 };

const nominal = (fps: number) => Math.round(fps);
const canDrop = (fps: number) => Math.abs(fps - 29.97) < 0.01 || Math.abs(fps - 59.94) < 0.01;

/** Frame count (from 00:00:00:00) for a time in seconds. */
export function framesAt(seconds: number, fps: number) {
  return Math.floor(seconds * fps + 1e-6);
}

/** Formats a frame count as timecode. Drop-frame skips frame numbers 0 and 1 (2 and 3 at 59.94) each minute but every tenth. */
export function formatFrames(frames: number, fps: number, drop = false): string {
  const n = nominal(fps);
  let f = Math.max(0, Math.floor(frames));
  if (drop && canDrop(fps)) {
    const skip = n === 60 ? 4 : 2;
    const perTen = 10 * 60 * n - 9 * skip;
    const perMinute = 60 * n - skip;
    const tens = Math.floor(f / perTen);
    const rest = f % perTen;
    f += 9 * skip * tens + (rest > skip ? skip * Math.floor((rest - skip) / perMinute) : 0);
  }
  const ff = f % n;
  const total = Math.floor(f / n);
  const ss = total % 60,
    mm = Math.floor(total / 60) % 60,
    hh = Math.floor(total / 3600) % 24;
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(hh)}:${p(mm)}:${p(ss)}${drop && canDrop(fps) ? ";" : ":"}${p(ff)}`;
}

/** Timeline seconds as timecode, counting from the session's start timecode. */
export function formatTimecode(seconds: number, tc: Timecode = DEFAULT_TIMECODE): string {
  return formatFrames(framesAt(seconds + tc.start, tc.fps), tc.fps, tc.drop);
}

/** Parses HH:MM:SS:FF (or ;FF for drop-frame, or fewer fields from the right) to absolute seconds. */
export function parseTimecode(text: string, fps: number, drop = false): number | null {
  const m = text.trim().match(/^(?:(\d{1,2})[:;.])?(?:(\d{1,2})[:;.])?(\d{1,2})[:;.](\d{1,3})$/);
  if (!m) return null;
  const [hh, mm, ss, ff] = [m[1], m[2], m[3], m[4]].map((x) => Number(x ?? 0));
  const parts = [m[1], m[2]].filter((x) => x !== undefined).length;
  const hours = parts === 2 ? hh : 0,
    minutes = parts === 2 ? mm : parts === 1 ? hh : 0;
  const n = nominal(fps);
  if (ff >= n || ss >= 60 || minutes >= 60) return null;
  let frames = ((hours * 60 + minutes) * 60 + ss) * n + ff;
  if (drop && canDrop(fps)) {
    const skip = n === 60 ? 4 : 2;
    const totalMinutes = hours * 60 + minutes;
    frames -= skip * (totalMinutes - Math.floor(totalMinutes / 10));
  }
  return frames / fps;
}

/** Timeline seconds for a timecode, or null when it does not parse. */
export function timelineAt(text: string, tc: Timecode = DEFAULT_TIMECODE) {
  const abs = parseTimecode(text, tc.fps, tc.drop);
  return abs === null ? null : abs - tc.start;
}

/* ---------------- ADR ---------------- */

export const ADR_STATUS: { id: AdrCue["status"]; label: string }[] = [
  { id: "todo", label: "To record" },
  { id: "recorded", label: "Recorded" },
  { id: "approved", label: "Approved" },
];

const csvCell = (v: string) => (/[",\n\r]/.test(v) || /^[=+\-@\t\r]/.test(v) ? '"' + (/^[=+\-@\t\r]/.test(v) ? "'" : "") + v.replace(/"/g, '""') + '"' : v);

/** An ADR cue sheet as CSV: cue number, character, in and out timecode, duration, line, note, status. */
export function adrCsv(s: Pick<Session, "adr" | "timecode">): string {
  const tc = s.timecode ?? DEFAULT_TIMECODE;
  const rows = [["Cue", "Character", "In", "Out", "Duration", "Line", "Note", "Status"]];
  [...(s.adr ?? [])].sort((a, b) => a.start - b.start).forEach((c, i) => {
    rows.push([
      adrNumber(c, i),
      c.character,
      formatTimecode(c.start, tc),
      formatTimecode(c.end, tc),
      (c.end - c.start).toFixed(2),
      c.line,
      c.note ?? "",
      ADR_STATUS.find((x) => x.id === c.status)?.label ?? c.status,
    ]);
  });
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** Cue numbers like "JOHN 001": the character's initials or name and the running number. */
export function adrNumber(c: AdrCue, index: number) {
  const who = c.character.trim().toUpperCase().replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/)[0]?.slice(0, 8) || "ADR";
  return `${who} ${String(index + 1).padStart(3, "0")}`;
}

/** ADR cues as markers, so they show on the ruler and export with marker lists. */
export const adrMarkers = (cues: readonly AdrCue[]): Marker[] =>
  [...cues].sort((a, b) => a.start - b.start).map((c, i) => ({ id: "adr-" + c.id, time: c.start, name: `${adrNumber(c, i)} ${c.line}`.slice(0, 100) }));

/**
 * Markers as a CMX 3600 style EDL of locators, which picture editors and
 * other DAWs read as a marker list (one zero-length event per marker).
 */
export function markersEdl(title: string, markers: readonly Marker[], tc: Timecode = DEFAULT_TIMECODE): string {
  const lines = [`TITLE: ${title.replace(/[\r\n]/g, " ").slice(0, 70)}`, `FCM: ${tc.drop ? "DROP FRAME" : "NON-DROP FRAME"}`, ""];
  [...markers].sort((a, b) => a.time - b.time).forEach((m, i) => {
    const at = formatTimecode(m.time, tc);
    const out = formatFrames(framesAt(m.time + tc.start, tc.fps) + 1, tc.fps, tc.drop);
    lines.push(`${String(i + 1).padStart(3, "0")}  AX       V     C        ${at} ${out} ${at} ${out}`);
    lines.push(`* LOC: ${at} RED    ${m.name.replace(/[\r\n]/g, " ").slice(0, 60)}`);
    lines.push("");
  });
  return lines.join("\r\n");
}

/** Burn-in text for the video: timecode and, when the playhead is inside a cue, its line. */
export function burnIn(s: Pick<Session, "adr" | "timecode">, at: number) {
  const tc = formatTimecode(at, s.timecode ?? DEFAULT_TIMECODE);
  const cue = (s.adr ?? []).find((c) => at >= c.start && at < c.end);
  return { tc, cue: cue ? `${cue.character}: ${cue.line}` : "" };
}

/** Three beeps before a cue (one per second) and the streamer (a line wiping across picture) for the last 2 seconds. */
export function cueCountdown(cue: Pick<AdrCue, "start">, at: number) {
  const left = cue.start - at;
  return { beep: left > 0 && left <= 3 ? Math.ceil(left) : 0, streamer: left > 0 && left <= 2 ? 1 - left / 2 : -1 };
}
