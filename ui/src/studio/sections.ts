/**
 * Arrangement sections: the markers cut the song into parts (intro, verse,
 * chorus …), and a whole part can be moved, copied or removed on every track
 * at once, with its automation and the markers inside it. Pure.
 */
import { copyRange } from "./comp";
import type { IdFactory } from "./edit";
import { insertTime, removeTime, sortClips } from "./edit";
import type { AutomationLane, Clip, Marker, Session } from "./model";
import { MIN_CLIP, sessionLength } from "./model";

export type Section = {
  /** Index in the section list. */
  index: number;
  /** The marker that starts it; empty for the stretch before the first marker. */
  markerId: string;
  name: string;
  start: number;
  end: number;
};

/** Sections from the markers: each runs from its marker to the next (the last to the end of the song). */
export function sections(s: Session): Section[] {
  const markers = [...s.markers].sort((a, b) => a.time - b.time);
  const end = Math.max(sessionLength(s), (markers[markers.length - 1]?.time ?? 0) + 0.001);
  const out: Section[] = [];
  if (markers.length && markers[0].time > MIN_CLIP) out.push({ index: 0, markerId: "", name: "Start", start: 0, end: markers[0].time });
  markers.forEach((m, i) => {
    const stop = markers[i + 1]?.time ?? end;
    if (stop - m.time > MIN_CLIP) out.push({ index: out.length, markerId: m.id, name: m.name || "Section " + (out.length + 1), start: m.time, end: stop });
  });
  return out;
}

export type Content = {
  clips: Map<string, Clip[]>;
  lanes: Map<string, AutomationLane[]>;
  master: AutomationLane[];
  markers: Marker[];
  length: number;
};

const laneSlice = (lanes: AutomationLane[], a: number, b: number): AutomationLane[] =>
  lanes.map((l) => ({ ...l, points: l.points.filter((p) => p.time >= a && p.time < b).map((p) => ({ ...p, time: p.time - a })) }));

/** Everything inside [a, b) on every track, with times measured from a. */
export function extract(s: Session, a: number, b: number, newId: IdFactory): Content {
  const clips = new Map<string, Clip[]>();
  const lanes = new Map<string, AutomationLane[]>();
  for (const t of s.tracks) {
    clips.set(t.id, copyRange(t.clips, a, b, newId).map((c) => ({ ...c, start: c.start - a })));
    lanes.set(t.id, laneSlice(t.automation, a, b));
  }
  return {
    clips,
    lanes,
    master: laneSlice(s.master.automation, a, b),
    markers: s.markers.filter((m) => m.time >= a && m.time < b).map((m) => ({ ...m, time: m.time - a })),
    length: b - a,
  };
}

const mergeLanes = (into: AutomationLane[], add: AutomationLane[], at: number) =>
  into.map((l) => {
    const extra = add.find((x) => x.param === l.param);
    return extra?.points.length ? { ...l, points: [...l.points, ...extra.points.map((p) => ({ ...p, time: p.time + at }))].sort((x, y) => x.time - y.time) } : l;
  });

/** Lays content at `at` over what is there (no gap is opened). */
export function lay(s: Session, c: Content, at: number, newId: IdFactory): Session {
  return {
    ...s,
    tracks: s.tracks.map((t) => {
      const add = (c.clips.get(t.id) ?? []).map((x) => ({ ...x, id: newId(), start: x.start + at }));
      return add.length || c.lanes.get(t.id)?.some((l) => l.points.length)
        ? { ...t, clips: sortClips([...t.clips, ...add]), automation: mergeLanes(t.automation, c.lanes.get(t.id) ?? [], at) }
        : t;
    }),
    master: { ...s.master, automation: mergeLanes(s.master.automation, c.master, at) },
    markers: [...s.markers, ...c.markers.map((m) => ({ ...m, id: newId(), time: m.time + at }))].sort((x, y) => x.time - y.time),
  };
}

/** Opens a gap at `at` and lays the content into it. Markers get fresh ids when copied. */
function place(s: Session, c: Content, at: number, newId: IdFactory, freshMarkers: boolean): Session {
  const opened = insertTime(s, at, c.length, newId);
  return {
    ...opened,
    tracks: opened.tracks.map((t) => {
      const add = (c.clips.get(t.id) ?? []).map((x) => ({ ...x, id: newId(), start: x.start + at }));
      return add.length || c.lanes.get(t.id)?.some((l) => l.points.length)
        ? { ...t, clips: sortClips([...t.clips, ...add]), automation: mergeLanes(t.automation, c.lanes.get(t.id) ?? [], at) }
        : t;
    }),
    master: { ...opened.master, automation: mergeLanes(opened.master.automation, c.master, at) },
    markers: [...opened.markers, ...c.markers.map((m) => ({ ...m, id: freshMarkers ? newId() : m.id, time: m.time + at }))].sort((x, y) => x.time - y.time),
  };
}

/** A part moved away from its spot keeps a marker at its head, so it stays a section of its own. */
function withHeadMarker(c: Content, sec: Section, newId: IdFactory): Content {
  return c.markers.some((m) => m.time < 1e-6) ? c : { ...c, markers: [{ id: newId(), time: 0, name: sec.name }, ...c.markers] };
}

/** Removes a section from every track and closes the gap. */
export function deleteSection(s: Session, index: number, newId: IdFactory): Session {
  const sec = sections(s)[index];
  if (!sec) return s;
  return removeTime(s, sec.start, sec.end - sec.start, newId);
}

/** Copies a section and inserts the copy straight after it (or at a section boundary when `toIndex` is given). */
export function duplicateSection(s: Session, index: number, newId: IdFactory, toIndex?: number): Session {
  const list = sections(s);
  const sec = list[index];
  if (!sec) return s;
  const content = withHeadMarker(extract(s, sec.start, sec.end, newId), sec, newId);
  const at = toIndex === undefined ? sec.end : toIndex >= list.length ? list[list.length - 1].end : list[Math.max(0, toIndex)].start;
  return place(s, content, at, newId, true);
}

/**
 * Moves a section so it starts where section `toIndex` starts now (toIndex
 * equal to the number of sections puts it last). Everything in between closes
 * up or makes room.
 */
export function moveSection(s: Session, index: number, toIndex: number, newId: IdFactory): Session {
  const list = sections(s);
  const sec = list[index];
  if (!sec || toIndex === index || toIndex === index + 1) return s;
  const content = withHeadMarker(extract(s, sec.start, sec.end, newId), sec, newId);
  const len = sec.end - sec.start;
  const target = toIndex >= list.length ? list[list.length - 1].end : list[Math.max(0, toIndex)].start;
  const removed = removeTime(s, sec.start, len, newId);
  const at = target > sec.start ? target - len : target;
  return place(removed, content, at, newId, false);
}
