import { describe, expect, it } from "vitest";
import {
  addScene,
  copyToScene,
  declick,
  deleteScene,
  extractObjects,
  magnetSnap,
  parseColorPresets,
  regionSession,
  restartPoint,
  shiftFrom,
  stretchSpeed,
  switchScene,
} from "./editTools";
import { GatedCapture, retrigger, scrubMix, scrubPeriod } from "./capture";
import { emptySession, newClip, newTrack, usedSources } from "./model";
import type { Clip, Session, Source } from "./model";
import { parseSession, remapSources } from "./validate";

let n = 0;
const id = () => "e" + ++n;
const src = (sid: string, duration = 20): Source => ({ id: sid, name: sid, duration });
const clip = (cid: string, start: number, length: number, sourceId = "a"): Clip => ({ ...newClip(cid, src(sourceId), start), length });

function session(clips: Clip[], extra: Partial<Session> = {}): Session {
  const s = emptySession();
  s.sources = [src("a"), src("b")];
  const t = newTrack("t", "Drums", 0);
  t.clips = clips;
  s.tracks = [t];
  s.tempo = 120;
  return { ...s, ...extra };
}

describe("magnetic snapping", () => {
  const s = session([clip("c1", 1.03, 1)]);
  it("pulls to a nearby clip edge or grid line, and leaves far times alone", () => {
    expect(magnetSnap(s, 1.05, "beat", 0.6)).toBeCloseTo(1.03);
    expect(magnetSnap(s, 0.52, "beat", 0.6)).toBeCloseTo(0.5);
    expect(magnetSnap(s, 0.75, "beat", 0.2)).toBeCloseTo(0.75);
  });
  it("does not snap a dragged clip to itself", () => {
    expect(magnetSnap(s, 1.05, "beat", 0.6, ["c1"])).toBeCloseTo(1);
  });
});

describe("shift after the playhead", () => {
  const s = session([clip("c1", 0, 1), clip("c2", 2, 1), clip("c3", 4, 1)], { markers: [{ id: "m", time: 4, name: "Chorus" }] });
  it("moves everything from the cursor, with markers", () => {
    const out = shiftFrom(s, 2, 0.5);
    expect(out.tracks[0].clips.map((c) => c.start)).toEqual([0, 2.5, 4.5]);
    expect(out.markers[0].time).toBe(4.5);
  });
  it("stops pulling left where it would overlap the clip before", () => {
    const out = shiftFrom(s, 2, -5);
    expect(out.tracks[0].clips.map((c) => c.start)).toEqual([0, 1, 3]);
  });
  it("can move one track only", () => {
    const out = shiftFrom(s, 2, 1, ["t"]);
    expect(out.markers[0].time).toBe(4);
    expect(out.tracks[0].clips[1].start).toBe(3);
  });
});

describe("small helpers", () => {
  it("gives slices short fades", () => {
    const out = declick(session([clip("c1", 0, 1)]), ["c1"]);
    expect(out.tracks[0].clips[0].fadeIn).toBeGreaterThan(0);
    expect(out.tracks[0].clips[0].fadeOut).toBeGreaterThan(0);
  });
  it("works out the speed that fits a new length", () => {
    expect(stretchSpeed(1, 2, 1)).toBe(2);
    expect(stretchSpeed(1, 2, 4)).toBe(0.5);
    expect(stretchSpeed(1, 2, 100)).toBe(0.25);
  });
  it("keeps only valid colour presets", () => {
    expect(parseColorPresets(["#AABBCC", "red", "#aabbcc", 3, "#123456"])).toEqual(["#aabbcc", "#123456"]);
  });
});

describe("regions", () => {
  it("loops the start of a region to its end", () => {
    const s = session([clip("c1", 0, 4)], { regions: [{ id: "r", kind: "loop", start: 0, end: 4, span: 1 }] });
    const out = regionSession(s).tracks[0].clips;
    expect(out.map((c) => [c.start, c.offset, c.length])).toEqual([[0, 0, 1], [1, 0, 1], [2, 0, 1], [3, 0, 1]]);
  });
  it("keeps what is outside a loop region", () => {
    const s = session([clip("c1", 0, 6)], { regions: [{ id: "r", kind: "loop", start: 2, end: 4, span: 1 }] });
    const out = regionSession(s).tracks[0].clips;
    expect(out[0]).toMatchObject({ start: 0, length: 2 });
    expect(out.at(-1)).toMatchObject({ start: 4, offset: 4, length: 2 });
    expect(out.filter((c) => c.start >= 2 && c.start < 4).every((c) => c.offset === 2)).toBe(true);
  });
  it("chokes overlapping clips inside a choke region", () => {
    const s = session([clip("c1", 0, 3), clip("c2", 1, 3), clip("c3", 5, 3)], { regions: [{ id: "r", kind: "choke", start: 0, end: 2 }] });
    const out = regionSession(s).tracks[0].clips;
    expect(out.find((c) => c.id === "c1")!.length).toBe(1);
    expect(out.find((c) => c.id === "c2")!.length).toBe(3);
  });
  it("finds the restart point before the playhead", () => {
    const s = session([], { regions: [{ id: "a", kind: "start", start: 4, end: 4 }, { id: "b", kind: "start", start: 8, end: 8 }] });
    expect(restartPoint(s, 9)).toBe(8);
    expect(restartPoint(s, 5)).toBe(4);
    expect(restartPoint(s, 1)).toBe(0);
  });
  it("survive a save and load", () => {
    const s = session([clip("c1", 0, 1)], { regions: [{ id: "r", kind: "loop", start: 1, end: 3, span: 9 }, { id: "q", kind: "start", start: 2, end: 7 }] });
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.regions).toEqual([{ id: "r", kind: "loop", start: 1, end: 3, span: 2 }, { id: "q", kind: "start", start: 2, end: 2 }]);
  });
});

describe("scenes", () => {
  const base = session([clip("c1", 0, 1, "a")]);
  it("adds a scene, switches between them and keeps one pool of audio", () => {
    const two = addScene(base, "s1", "Verse idea", false);
    expect(two.scene).toBe("Verse idea");
    expect(two.tracks[0].clips).toEqual([]);
    expect(two.scenes).toHaveLength(1);
    const withClip = { ...two, tracks: [{ ...two.tracks[0], clips: [clip("c2", 0, 1, "b")] }] };
    const back = switchScene(withClip, "s1");
    expect(back.scene).toBe("Scene 1");
    expect(back.tracks[0].clips[0].id).toBe("c1");
    expect(back.scenes![0].name).toBe("Verse idea");
    expect(back.scenes![0].session.sources).toEqual([]);
    expect([...usedSources(back)].sort()).toEqual(["a", "b"]);
  });
  it("copies clips into another scene and deletes scenes", () => {
    const two = addScene(base, "s1", "B", true);
    const copied = copyToScene(two, "s1", ["c1"], id);
    expect(copied.scenes![0].session.tracks[0].clips).toHaveLength(2);
    const gone = deleteScene(copied, "s1");
    expect(gone.scenes).toBeUndefined();
    expect(gone.scene).toBeUndefined();
  });
  it("survive a save and load, with their sources remapped", () => {
    const two = switchScene({ ...addScene(base, "s1", "B", false), tracks: [{ ...base.tracks[0], clips: [clip("c2", 0, 1, "b")] }] }, "s1");
    const back = parseSession(JSON.parse(JSON.stringify(two)));
    expect(back.scenes![0].session.tracks[0].clips[0].sourceId).toBe("b");
    const fresh = remapSources(back, id).session;
    const newB = fresh.sources.find((x) => x.name === "b")!.id;
    expect(fresh.scenes![0].session.tracks[0].clips[0].sourceId).toBe(newB);
  });
});

describe("exporting single objects", () => {
  it("keeps only the chosen clips, moved to the start", () => {
    const s = session([clip("c1", 2, 1), clip("c2", 5, 1)]);
    const out = extractObjects(s, { clips: ["c2"] });
    expect(out.tracks[0].clips.map((c) => [c.id, c.start])).toEqual([["c2", 0]]);
    expect(out.markers).toEqual([]);
  });
});

describe("gated input buffer and scrub", () => {
  it("keeps only the loud pieces, each as its own piece", () => {
    const g = new GatedCapture(1, 100, 60, -20, 0.05);
    const loud = new Float32Array(10).fill(0.5);
    const quiet = new Float32Array(10);
    g.push([loud], 1);
    g.push([loud], 2);
    for (let i = 0; i < 3; i++) g.push([quiet], 3);
    g.push([loud], 4);
    expect(g.pieces).toHaveLength(2);
    expect(g.pieces[0].channels[0].length).toBeGreaterThanOrEqual(20);
  });
  it("drops the oldest pieces past the length kept", () => {
    const g = new GatedCapture(1, 10, 2, -20, 0);
    const loud = new Float32Array(10).fill(0.5);
    for (let i = 0; i < 5; i++) {
      g.push([loud]);
      g.push([new Float32Array(10)]);
    }
    expect(g.pieces.length).toBeLessThanOrEqual(3);
  });
  it("retriggers a short slice over and over", () => {
    const mix = [Float32Array.from({ length: 100 }, (_, i) => i / 100)];
    const out = retrigger(mix, 1000, 0.01, 0.05);
    expect(out[0].length).toBe(50);
    expect(out[0][15]).toBeCloseTo(out[0][25]);
    expect(scrubPeriod(0)).toBe(1);
    expect(scrubPeriod(1)).toBeCloseTo(0.0001);
  });
  it("mixes the clips under the scrub point", () => {
    const s = session([clip("c1", 1, 2)]);
    const data = Float32Array.from({ length: 20000 }, () => 0.25);
    const out = scrubMix(s, () => ({ channels: [data], rate: 1000 }), 1.5, 0.01, 1000);
    expect(out[0][0]).toBeCloseTo(0.25 * s.tracks[0].volume);
    expect(scrubMix(s, () => ({ channels: [data], rate: 1000 }), 5, 0.01, 1000)[0][0]).toBe(0);
  });
});
