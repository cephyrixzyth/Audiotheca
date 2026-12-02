import { describe, expect, it } from "vitest";
import { SOFT_CLIP_RANGE, crushCurve, foldCurve, softClipCurve } from "./dsp";
import { duplicateClips, insertTime, removeTime, splitClips, trimStart } from "./edit";
import { EFFECTS, EFFECT_TYPES, PRESETS, defaultEffect } from "./effects";
import { duplicateLinked, linkCount, propagateLinks, unlinkClips } from "./link";
import { editClip, emptySession, newClip, newTrack } from "./model";
import type { Session, Source } from "./model";
import { newMidiClip } from "./midi";
import { parseSession } from "./validate";

let n = 0;
const id = () => "x" + ++n;
const src: Source = { id: "a", name: "a", duration: 10 };

function session(): Session {
  const s = emptySession();
  s.sources = [src];
  const t = newTrack("t", "Drums", 0);
  t.clips = [{ ...newClip("c1", src, 0), length: 2 }];
  const m = newTrack("m", "Keys", 1, "midi");
  m.clips = [{ ...newMidiClip("n1", 0, 2), notes: [{ pitch: 60, velocity: 0.8, time: 0, length: 0.5 }] }];
  s.tracks = [t, m];
  return s;
}

describe("linked clips", () => {
  it("makes linked copies after the selection", () => {
    const { session: s, created } = duplicateLinked(session(), ["c1"], id);
    const clips = s.tracks[0].clips;
    expect(created).toHaveLength(1);
    expect(clips[1].start).toBe(2);
    expect(clips[0].link).toBeTruthy();
    expect(clips[1].link).toBe(clips[0].link);
    expect(linkCount(s, clips[0])).toBe(2);
  });

  it("copies content edits to every linked clip but not moves", () => {
    const { session: s } = duplicateLinked(session(), ["c1"], id);
    const copy = s.tracks[0].clips[1];
    const gained = propagateLinks(s, editClip(s, "c1", { gain: 0.5, reverse: true }));
    expect(gained.tracks[0].clips[1].gain).toBe(0.5);
    expect(gained.tracks[0].clips[1].reverse).toBe(true);
    const moved = propagateLinks(gained, editClip(gained, "c1", { start: 7 }));
    expect(moved.tracks[0].clips.find((c) => c.id === copy.id)!.start).toBe(2);
  });

  it("shares MIDI notes between linked clips", () => {
    const { session: s } = duplicateLinked(session(), ["n1"], id);
    const notes = [{ pitch: 64, velocity: 1, time: 0.25, length: 0.25 }];
    const next = propagateLinks(s, editClip(s, "n1", { notes }));
    expect(next.tracks[1].clips[1].notes).toEqual(notes);
  });

  it("moves a linked clip's start with a trim so its audio stays put", () => {
    const { session: s } = duplicateLinked(session(), ["c1"], id);
    const next = propagateLinks(s, trimStart(s, "c1", 0.5));
    const copy = next.tracks[0].clips[1];
    expect(copy.offset).toBeCloseTo(0.5);
    expect(copy.start).toBeCloseTo(2.5);
    expect(copy.length).toBeCloseTo(1.5);
  });

  it("unlinks clips and drops a link left with one clip", () => {
    const { session: s } = duplicateLinked(session(), ["c1"], id);
    const next = unlinkClips(s, ["c1"]);
    expect(next.tracks[0].clips.every((c) => !c.link)).toBe(true);
    const edited = propagateLinks(next, editClip(next, "c1", { gain: 0.25 }));
    expect(edited.tracks[0].clips[1].gain).toBe(1);
  });

  it("keeps links, reverse and the soft clipper through a save", () => {
    const { session: s } = duplicateLinked(session(), ["c1"], id);
    const r = editClip(s, "c1", { reverse: true });
    const back = parseSession(JSON.parse(JSON.stringify(r)));
    expect(back.tracks[0].clips[0].reverse).toBe(true);
    expect(back.tracks[0].clips[1].link).toBe(r.tracks[0].clips[1].link);
    expect(back.master.softClip).toBe(true);
    const old = parseSession({ ...JSON.parse(JSON.stringify(r)), master: { volume: 1, inserts: [], automation: [], automationMode: "read" } });
    expect(old.master.softClip).toBeUndefined();
  });
});

describe("master soft clipper", () => {
  const curve = softClipCurve();
  const at = (u: number) => curve[Math.round(((u / SOFT_CLIP_RANGE + 1) / 2) * (curve.length - 1))];
  it("passes quiet signals unchanged", () => {
    expect(at(0.5)).toBeCloseTo(0.5, 3);
    expect(at(-0.3)).toBeCloseTo(-0.3, 3);
  });
  it("never reaches full scale, even 12 dB over", () => {
    expect(at(1)).toBeLessThan(1);
    expect(at(1)).toBeGreaterThan(0.85);
    expect(Math.max(...curve)).toBeLessThan(1);
    expect(at(4)).toBeGreaterThan(at(2));
  });
});

describe("new effects", () => {
  it("has a catalog entry, presets and valid defaults for every effect", () => {
    for (const type of EFFECT_TYPES) {
      expect(PRESETS[type].length).toBeGreaterThan(0);
      const e = defaultEffect(type, "fx");
      for (const spec of EFFECTS[type].params) expect(e.params[spec.key]).toBe(spec.value);
      for (const preset of PRESETS[type])
        for (const [k, v] of Object.entries(preset.params)) {
          const spec = EFFECTS[type].params.find((p) => p.key === k)!;
          expect(spec, type + "." + k).toBeTruthy();
          expect(v).toBeGreaterThanOrEqual(spec.min);
          expect(v).toBeLessThanOrEqual(spec.max);
        }
    }
  });
  it("crushes to the chosen bit depth", () => {
    const c = crushCurve(3);
    expect(new Set(Array.from(c)).size).toBeLessThanOrEqual(9);
  });
  it("folds peaks back below full scale", () => {
    const c = foldCurve(3);
    expect(Math.max(...Array.from(c).map(Math.abs))).toBeLessThanOrEqual(1);
    expect(c[c.length - 1]).toBeCloseTo(Math.sin((3 * Math.PI) / 2));
  });
});

describe("time editing", () => {
  it("splits and drops the link when a linked clip is cut or plainly duplicated", () => {
    const { session: s } = duplicateLinked(session(), ["c1"], id);
    const split = splitClips(s, ["c1"], 1, id).session;
    const after = propagateLinks(s, split);
    expect(after.tracks[0].clips.filter((c) => c.link)).toHaveLength(1);
    expect(after.tracks[0].clips.find((c) => c.link)!.length).toBe(2);
    const dup = duplicateClips(s, ["c1"], id);
    expect(dup.session.tracks[0].clips.find((c) => c.id === dup.created[0])!.link).toBeUndefined();
  });

  it("inserts a gap on every track, moving markers and automation", () => {
    const s = session();
    s.markers = [{ id: "mk", time: 1.5, name: "Verse" }];
    s.tracks[0].automation = [{ id: "l", param: "volume", show: false, points: [{ time: 0.5, value: 1 }, { time: 1.5, value: 0.5 }] }];
    const next = insertTime(s, 1, 4, id);
    const audio = next.tracks[0].clips;
    expect(audio.map((c) => [c.start, c.length])).toEqual([
      [0, 1],
      [5, 1],
    ]);
    expect(next.tracks[1].clips.map((c) => c.start)).toEqual([0, 5]);
    expect(next.markers[0].time).toBe(5.5);
    expect(next.tracks[0].automation[0].points.map((p) => p.time)).toEqual([0.5, 5.5]);
  });

  it("removes a span and closes the gap", () => {
    const s = session();
    s.tracks[0].clips.push({ ...newClip("c2", src, 3), length: 2 });
    s.markers = [{ id: "a", time: 1.2, name: "gone" }, { id: "b", time: 4, name: "kept" }];
    const next = removeTime(s, 0.5, 1, id);
    expect(next.tracks[0].clips.map((c) => [c.start, c.offset, c.length])).toEqual([
      [0, 0, 0.5],
      [0.5, 1.5, 0.5],
      [2, 0, 2],
    ]);
    expect(next.markers).toEqual([{ id: "b", time: 3, name: "kept" }]);
  });
});
