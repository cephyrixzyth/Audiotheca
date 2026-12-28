/**
 * Conform: when the picture is re-cut, move the sound to match. Two edit
 * decision lists (the cut the session was built against, and the new cut)
 * are compared by source material: each stretch of reel and source timecode
 * is found in both, and the audio under its old record time is moved to its
 * new record time on every track. The comparison is also a change list:
 * what moved, what was trimmed, what is new and what was taken out.
 */
import { edlChannels, timecodeSeconds } from "./import/edl";
import type { IdFactory } from "./edit";
import type { Session } from "./model";
import { MIN_CLIP } from "./model";
import { extract, lay } from "./sections";

export type CutEvent = { num: string; reel: string; name?: string; audio: boolean; srcIn: number; srcOut: number; recIn: number; recOut: number };

export type EdlCut = { title: string; fps: number; drop: boolean; events: CutEvent[] };

/** Reads the events of an EDL, with times in seconds. Picture events are preferred; audio-only lists use their audio events. */
export function readCut(text: string, fps = 0): EdlCut {
  let title = "";
  let drop = false;
  const raw: { num: string; reel: string; channels: number[]; video: boolean; f: string[]; name?: string }[] = [];
  for (const line0 of text.split(/\r?\n/)) {
    const line = line0.trim();
    if (line.startsWith("TITLE:")) title = line.slice(6).trim();
    if (/^FCM:\s*DROP FRAME/i.test(line)) drop = true;
    const m = /^(\d+)\s+(\S+)\s+(\S+)\s+(C|D|W\d*|K\S*)\s+(?:(\d+)\s+)?(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/.exec(line);
    if (m) {
      const field = m[3].toUpperCase();
      raw.push({ num: m[1], reel: m[2], channels: edlChannels(field), video: /V|^B$/.test(field), f: [m[6], m[7], m[8], m[9]] });
      continue;
    }
    const name = /^\*\s*(?:FROM CLIP NAME|SOURCE FILE):\s*(.+)$/i.exec(line);
    if (name && raw.length) raw[raw.length - 1].name ??= name[1].trim();
  }
  if (raw.some((e) => e.f.some((x) => x.includes(";")))) drop = true;
  const rate = fps || (drop ? 30000 / 1001 : guessRate(raw.flatMap((e) => e.f)));
  const sec = (tc: string) => timecodeSeconds(tc, rate, drop);
  const useVideo = raw.some((e) => e.video);
  const events = raw
    .filter((e) => (useVideo ? e.video : e.channels.length))
    .map((e) => ({ num: e.num, reel: e.reel, ...(e.name ? { name: e.name } : {}), audio: e.channels.length > 0, srcIn: sec(e.f[0]), srcOut: sec(e.f[1]), recIn: sec(e.f[2]), recOut: sec(e.f[3]) }))
    .filter((e) => [e.srcIn, e.srcOut, e.recIn, e.recOut].every(Number.isFinite) && e.recOut - e.recIn > 1e-6)
    .sort((a, b) => a.recIn - b.recIn);
  return { title, fps: rate, drop, events };
}

function guessRate(labels: string[]) {
  const max = Math.max(0, ...labels.map((l) => +(/[:;.,](\d+)$/.exec(l)?.[1] ?? 0)));
  return max >= 25 ? 30 : max === 24 ? 25 : 24;
}

/** One stretch of the new cut mapped back to the old one (or not found there). */
export type ConformPiece = { newIn: number; newOut: number; oldIn: number | null; reel: string; name?: string; event: string };

const sameSource = (a: CutEvent, b: CutEvent) => a.reel === b.reel && (!a.name || !b.name || a.name === b.name);

/** Maps every part of the new cut to where the same source material sat in the old cut. */
export function mapCuts(oldCut: EdlCut, newCut: EdlCut): ConformPiece[] {
  const pieces: ConformPiece[] = [];
  for (const e of newCut.events) {
    // Walk the new event's source range and cover it with matches from the old cut.
    const found: ConformPiece[] = [];
    for (const o of oldCut.events) {
      if (!sameSource(o, e)) continue;
      const s0 = Math.max(o.srcIn, e.srcIn),
        s1 = Math.min(o.srcOut, e.srcOut);
      if (s1 - s0 < MIN_CLIP) continue;
      found.push({ newIn: e.recIn + (s0 - e.srcIn), newOut: e.recIn + (s1 - e.srcIn), oldIn: o.recIn + (s0 - o.srcIn), reel: e.reel, ...(e.name ? { name: e.name } : {}), event: e.num });
    }
    found.sort((a, b) => a.newIn - b.newIn);
    // Keep the first match for overlapping source, and mark the uncovered parts as new material.
    let at = e.recIn;
    for (const f of found) {
      if (f.newOut <= at + 1e-6) continue;
      if (f.newIn > at + 1e-6) pieces.push({ newIn: at, newOut: f.newIn, oldIn: null, reel: e.reel, ...(e.name ? { name: e.name } : {}), event: e.num });
      const start = Math.max(f.newIn, at);
      pieces.push({ ...f, newIn: start, oldIn: f.oldIn! + (start - f.newIn) });
      at = f.newOut;
    }
    if (e.recOut > at + 1e-6) pieces.push({ newIn: at, newOut: e.recOut, oldIn: null, reel: e.reel, ...(e.name ? { name: e.name } : {}), event: e.num });
  }
  return pieces;
}

export type Change = { kind: "same" | "moved" | "trimmed" | "new" | "removed"; event: string; reel: string; name?: string; oldIn?: number; oldOut?: number; newIn?: number; newOut?: number; shift?: number };

/** A change list: per new event what happened to it, plus old events whose material is gone. */
export function changeList(oldCut: EdlCut, newCut: EdlCut): Change[] {
  const pieces = mapCuts(oldCut, newCut);
  const out: Change[] = [];
  for (const e of newCut.events) {
    const mine = pieces.filter((p) => p.event === e.num && p.newIn >= e.recIn - 1e-6 && p.newOut <= e.recOut + 1e-6);
    const mapped = mine.filter((p) => p.oldIn !== null);
    const base = { event: e.num, reel: e.reel, ...(e.name ? { name: e.name } : {}), newIn: e.recIn, newOut: e.recOut };
    if (!mapped.length) out.push({ kind: "new", ...base });
    else {
      const shift = mapped[0].oldIn! - mapped[0].newIn;
      const whole = mapped.length === 1 && Math.abs(mapped[0].newIn - e.recIn) < 1e-3 && Math.abs(mapped[0].newOut - e.recOut) < 1e-3;
      const oldEvent = oldCut.events.find((o) => sameSource(o, e) && mapped[0].oldIn! >= o.recIn - 1e-6 && mapped[0].oldIn! < o.recOut);
      const trimmed = !whole || !oldEvent || Math.abs(oldEvent.recOut - oldEvent.recIn - (e.recOut - e.recIn)) > 1e-3;
      out.push({ kind: trimmed ? "trimmed" : Math.abs(shift) < 1e-3 ? "same" : "moved", ...base, oldIn: mapped[0].oldIn!, oldOut: mapped[mapped.length - 1].oldIn! + (mapped[mapped.length - 1].newOut - mapped[mapped.length - 1].newIn), shift: -shift });
    }
  }
  // Old material nobody uses any more.
  for (const o of oldCut.events) {
    const used = pieces.filter((p) => p.oldIn !== null && p.oldIn < o.recOut - 1e-6 && p.oldIn + (p.newOut - p.newIn) > o.recIn + 1e-6).reduce((n, p) => n + Math.min(o.recOut, p.oldIn! + p.newOut - p.newIn) - Math.max(o.recIn, p.oldIn!), 0);
    if (used < (o.recOut - o.recIn) - 1e-3) out.push({ kind: "removed", event: o.num, reel: o.reel, ...(o.name ? { name: o.name } : {}), oldIn: o.recIn, oldOut: o.recOut });
  }
  return out;
}

/**
 * Rebuilds the session in the new cut's order. `oldZero` is the old cut's
 * record time at timeline zero, `newZero` the new cut's (usually the first
 * event of each, or the session's start timecode).
 */
export function conformSession(s: Session, pieces: ConformPiece[], oldZero: number, newZero: number, newId: IdFactory): Session {
  let out: Session = {
    ...s,
    tracks: s.tracks.map((t) => ({ ...t, clips: [], automation: t.automation.map((l) => ({ ...l, points: [] })), takes: undefined })),
    master: { ...s.master, automation: s.master.automation.map((l) => ({ ...l, points: [] })) },
    markers: [],
  };
  for (const p of pieces) {
    if (p.oldIn === null) continue;
    const from = p.oldIn - oldZero,
      len = p.newOut - p.newIn;
    if (from + len <= 0) continue;
    const a = Math.max(0, from);
    const content = extract(s, a, from + len, newId);
    out = lay(out, content, Math.max(0, p.newIn - newZero + (a - from)), newId);
  }
  // Marker for each new stretch of picture that has no sound yet.
  const gaps = pieces.filter((p) => p.oldIn === null && p.newOut - p.newIn > 0.04);
  out = { ...out, markers: [...out.markers, ...gaps.map((p) => ({ id: newId(), time: Math.max(0, p.newIn - newZero), name: `New picture: ${p.name ?? p.reel} (event ${p.event})`.slice(0, 100) }))].sort((x, y) => x.time - y.time) };
  return out;
}

const tcCell = (x: number | undefined) => (x === undefined ? "" : x.toFixed(3));

/** The change list as CSV. */
export function changeCsv(changes: Change[]): string {
  const rows = [["Change", "Event", "Reel", "Clip", "Old in (s)", "Old out (s)", "New in (s)", "New out (s)", "Moved by (s)"]];
  const label = { same: "Unchanged", moved: "Moved", trimmed: "Trimmed", new: "New", removed: "Removed" };
  for (const c of changes) rows.push([label[c.kind], c.event, c.reel, c.name ?? "", tcCell(c.oldIn), tcCell(c.oldOut), tcCell(c.newIn), tcCell(c.newOut), c.shift === undefined ? "" : c.shift.toFixed(3)]);
  return rows.map((r) => r.map((v) => (/[",\n]/.test(v) || /^[=+\-@]/.test(v) ? '"' + (/^[=+\-@]/.test(v) ? "'" : "") + v.replace(/"/g, '""') + '"' : v)).join(",")).join("\r\n") + "\r\n";
}
