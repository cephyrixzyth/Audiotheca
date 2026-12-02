import { describe, expect, it } from "vitest";
import { SOFT_CLIP_RANGE, crushCurve, foldCurve, softClipCurve } from "./dsp";
import { duplicateClips, insertTime, removeTime, splitClips, trimStart } from "./edit";
import { EFFECTS, EFFECT_TYPES, PRESETS, defaultEffect } from "./effects";
import { duplicateLinked, linkCount, propagateLinks, unlinkClips } from "./link";
import { editClip, emptySession, newClip, newTrack } from "./model";
import type { Session, Source } from "./model";
import { newMidiClip } from "./midi";
import { parseSession, remapSources } from "./validate";
import { instrumentFromPreset, clampInstrument } from "./instrument";
import { usedSources } from "./model";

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

import { chokeClips, chokeNotes, detectTransients, envelopeAt, toRoot, warpBack, warpForward, warpLength } from "./shape";
import { warpAudio } from "./stretch";
import { decodeControl } from "./midiInput";
import { ccToValue, learnMapping, mappingsFor } from "./midiMap";
import { actionFor, bindKey, comboOf, parseOverrides, resolveKeys } from "./keymap";
import { clipNotes } from "./midi";

describe("clip envelopes", () => {
  const pts = [
    { time: 0, value: 0 },
    { time: 1, value: 1, curve: "hold" as const },
    { time: 2, value: 0.5 },
  ];
  it("interpolates with each segment's curve", () => {
    expect(envelopeAt(pts, 0.5)).toBeCloseTo(0.5);
    expect(envelopeAt(pts, 1.5)).toBe(1);
    expect(envelopeAt(pts, 5)).toBe(0.5);
    expect(envelopeAt(undefined, 3)).toBe(1);
    expect(envelopeAt([{ time: 0, value: 0, curve: "in" }, { time: 1, value: 1 }], 0.5)).toBeCloseTo(0.25);
  });
  it("scales MIDI velocities by the envelope", () => {
    const c = { ...newMidiClip("m", 0, 2), notes: [{ pitch: 60, velocity: 1, time: 0.5, length: 0.1 }], envelope: pts };
    expect(clipNotes(c)[0].velocity).toBeCloseTo(0.5);
  });
  it("survives a save", () => {
    const s = editClip(session(), "c1", { envelope: pts });
    expect(parseSession(JSON.parse(JSON.stringify(s))).tracks[0].clips[0].envelope).toEqual([pts[0], pts[1], pts[2]]);
  });
});

describe("choke", () => {
  it("cuts each clip off where the next starts, with a fade", () => {
    const a = { ...newClip("a", src, 0), length: 4 };
    const b = { ...newClip("b", src, 1), length: 1 };
    const [ca, cb] = chokeClips([a, b], 0.05);
    expect(ca.length).toBe(1);
    expect(ca.fadeOut).toBeCloseTo(0.05);
    expect(cb).toBe(b);
  });
  it("makes notes monophonic but keeps chords", () => {
    const out = chokeNotes([
      { start: 0, length: 2 },
      { start: 0, length: 2 },
      { start: 1, length: 1 },
    ]);
    expect(out.map((n) => n.length)).toEqual([1, 1, 1]);
  });
});

describe("warp markers", () => {
  const w = { start: 1, end: 5, markers: [{ src: 2, at: 2 }] };
  it("maps original time to warped time and back", () => {
    expect(warpForward(w, 2)).toBeCloseTo(2);
    expect(warpForward(w, 1.5)).toBeCloseTo(1);
    expect(warpBack(w, 1)).toBeCloseTo(1.5);
    expect(warpLength(w)).toBeCloseTo(5);
    expect(toRoot({ id: "w", name: "w", duration: 5, origin: { from: "a", speed: 1, semitones: 0, warp: w } }, 4)).toBeCloseTo(4);
    expect(toRoot({ id: "s", name: "s", duration: 5, origin: { from: "a", speed: 2, semitones: 0 } }, 1)).toBe(2);
  });
  it("renders each segment to its new length", () => {
    const rate = 8000;
    const tone = new Float32Array(rate * 2).map((_, i) => Math.sin(i / 5) * 0.5);
    const out = warpAudio([tone], rate, [
      { src: 0, at: 0 },
      { src: 1, at: 1.5 },
      { src: 2, at: 2.5 },
    ]);
    expect(out[0].length).toBe(rate * 2.5);
    const rms = (a: Float32Array) => Math.sqrt(a.reduce((x, y) => x + y * y, 0) / a.length);
    expect(rms(out[0].subarray(rate * 1.4, rate * 1.6))).toBeGreaterThan(0.25);
  });
  it("finds the attacks of clicks", () => {
    const rate = 8000;
    const d = new Float32Array(rate * 2);
    for (const t of [0.5, 1.0, 1.5]) for (let i = 0; i < 200; i++) d[Math.round(t * rate) + i] = Math.sin(i) * (1 - i / 200);
    const found = detectTransients(d, rate);
    expect(found.map((x) => Math.round(x * 10) / 10)).toEqual([0.5, 1, 1.5]);
  });
});

describe("MIDI learn", () => {
  it("decodes control changes", () => {
    expect(decodeControl([0xb2, 7, 100])).toEqual({ channel: 2, cc: 7, value: 100 });
    expect(decodeControl([0x90, 60, 100])).toBeNull();
  });
  it("maps a knob to a control's range and replaces old bindings", () => {
    let s = session();
    s = learnMapping(s, { id: "m1", channel: 0, cc: 7, strip: "t", param: "volume" });
    s = learnMapping(s, { id: "m2", channel: 0, cc: 7, strip: "t", param: "pan" });
    expect(s.midiMap).toHaveLength(1);
    expect(mappingsFor(s, 0, 7)[0].param).toBe("pan");
    expect(ccToValue(s, s.midiMap![0], 127)).toBe(1);
    expect(ccToValue(s, s.midiMap![0], 0)).toBe(-1);
    expect(parseSession(JSON.parse(JSON.stringify(s))).midiMap).toEqual(s.midiMap);
    const vol = { id: "v", channel: -1, cc: 1, strip: "t", param: "volume" };
    expect(ccToValue(s, vol, 0)).toBe(0);
    expect(ccToValue(s, vol, 127)).toBeCloseTo(2);
    expect(20 * Math.log10(ccToValue(s, vol, 63.5)!)).toBeCloseTo(-26.99, 1);
  });
});

describe("shortcuts", () => {
  const ev = (key: string, mods: Partial<KeyboardEvent> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  it("names key combinations", () => {
    expect(comboOf(ev("d", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+D");
    expect(comboOf(ev("+", { shiftKey: true }))).toBe("+");
    expect(comboOf(ev(" "))).toBe("Space");
    expect(comboOf(ev("Shift", { shiftKey: true }))).toBe("");
  });
  it("rebinds a key and takes it from the old action", () => {
    const r = bindKey({}, "reverse", "S");
    expect(r.took).toBe("split");
    const keys = resolveKeys(r.overrides);
    expect(actionFor(keys, "S")).toBe("reverse");
    expect(keys.get("split")).toEqual([]);
    expect(parseOverrides(JSON.parse(JSON.stringify(r.overrides)))).toEqual(r.overrides);
    expect(() => parseOverrides([])).toThrow();
  });
});

import { barAt, barTime, beatGrid, formatBars, snapToGrid, tempoSections } from "./model";

describe("tempo map", () => {
  const s = { tempo: 120, meter: [4, 4] as [number, number], tempoMap: [{ bar: 2, tempo: 60, meter: [3, 4] as [number, number] }] };
  it("places sections and bars in time", () => {
    const list = tempoSections(s);
    expect(list.map((x) => x.time)).toEqual([0, 4]);
    expect(barTime(s, 3)).toBe(7);
    expect(barAt(s, 8).bar).toBe(3);
    expect(formatBars(s, 5)).toBe("3|2|000");
  });
  it("snaps to the grid of each section", () => {
    expect(snapToGrid(s, 1.3, "beat")).toBe(1.5);
    expect(snapToGrid(s, 4.6, "beat")).toBe(5);
    expect(snapToGrid(s, 3.9, "bar")).toBe(4);
    expect(snapToGrid(s, 9, "bar")).toBe(10);
  });
  it("lists beats with bar lines for the ruler and metronome", () => {
    const g = beatGrid(s, 3, 6);
    expect(g.map((x) => [x.time, x.beat])).toEqual([
      [3, 2],
      [3.5, 3],
      [4, 0],
      [5, 1],
    ]);
  });
  it("survives a save", () => {
    const doc = { ...session(), tempoMap: s.tempoMap };
    expect(parseSession(JSON.parse(JSON.stringify(doc))).tempoMap).toEqual(s.tempoMap);
  });
});

describe("sample instruments", () => {
  const withSampler = () => {
    const s = session();
    s.sources = [...s.sources, { id: "b", name: "b", duration: 3 }];
    s.tracks[1] = { ...s.tracks[1], instrument: { ...instrumentFromPreset("Granular cloud"), sample: "b" } };
    return s;
  };
  it("keeps the sample's source in the session", () => {
    expect(usedSources(withSampler()).has("b")).toBe(true);
  });
  it("saves the sample and drops one the session lacks", () => {
    const doc = JSON.parse(JSON.stringify(withSampler()));
    expect(parseSession(doc).tracks[1].instrument?.sample).toBe("b");
    doc.tracks[1].instrument.sample = "gone";
    expect(parseSession(doc).tracks[1].instrument?.sample).toBeUndefined();
  });
  it("follows a source to its new id", () => {
    const { session: s, map } = remapSources(withSampler(), id);
    expect(s.tracks[1].instrument?.sample).toBe(map.get("b"));
  });
  it("only keeps a sample on instruments that play one", () => {
    expect(clampInstrument({ type: "synth", preset: "", params: {}, sample: "b" }).sample).toBeUndefined();
    expect(clampInstrument({ type: "sampler", preset: "", params: { root: 400 }, sample: "b" })).toMatchObject({ sample: "b", params: { root: 127 } });
  });
});
