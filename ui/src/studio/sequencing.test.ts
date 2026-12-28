import { describe, expect, it } from "vitest";
import { barAt, barTime, beatGrid, emptySession, quartersAt, snapToGrid, tempoAt, tempoSections, timeAtQuarters } from "./model";
import type { Session } from "./model";
import { applyPreset, cleanPattern, euclid, fillEuclid, newPattern, patternFromNotes, patternNotes, shiftRow } from "./sequencer";
import {
  BUILTIN_GROOVES, applyGroove, chordAt, chordTrackNotes, chordsFromNotes, extractGroove, liveArpStep, newMidiFx, playedClipNotes, progressionChords, runMidiFx,
} from "./midiFx";
import type { TimedNote } from "./midiFx";
import { detectChord, diatonicChord, fitPitch, scaleClasses, whiteKeyToScale } from "./theory";
import { newMidiClip, clipNotes } from "./midi";
import { parseSession } from "./validate";

const at120 = { tempo: 120, meter: [4, 4] as [number, number] };

describe("tempo ramps", () => {
  const ramp: Session = { ...emptySession(), tempo: 120, tempoMap: [{ bar: 4, tempo: 60, meter: [4, 4], ramp: true }] };
  it("glides the tempo over the bars before the change", () => {
    const sections = tempoSections(ramp);
    expect(sections[0].endTempo).toBe(60);
    // 16 beats from 120 to 60 BPM: t = 0.5 * 16 / (60 - 120) * ln(60 / 120) * 120 ... = 8 ln 2 * 2
    const expected = ((60 * 16) / (60 - 120)) * Math.log(60 / 120);
    expect(sections[1].time).toBeCloseTo(expected, 6);
    expect(barTime(ramp, 4)).toBeCloseTo(expected, 6);
    expect(tempoAt(ramp, 0)).toBeCloseTo(120);
    expect(tempoAt(ramp, expected - 1e-6)).toBeCloseTo(60, 2);
    expect(tempoAt(ramp, expected + 1)).toBe(60);
  });
  it("keeps bars, beats, quarters and snapping consistent inside a ramp", () => {
    for (const bar of [0, 1, 2, 3, 4, 5]) expect(barAt(ramp, barTime(ramp, bar) + 1e-7).bar).toBe(bar);
    for (const q of [0, 1, 3.5, 10, 16, 20]) expect(quartersAt(ramp, timeAtQuarters(ramp, q))).toBeCloseTo(q, 6);
    const grid = beatGrid(ramp, 0, barTime(ramp, 4));
    expect(grid).toHaveLength(16);
    // Beats get longer as the tempo falls.
    expect(grid[15].time - grid[14].time).toBeGreaterThan(grid[1].time - grid[0].time);
    expect(snapToGrid(ramp, grid[7].time + 0.01, "beat")).toBeCloseTo(grid[7].time, 6);
    expect(snapToGrid(ramp, barTime(ramp, 2) - 0.02, "bar")).toBeCloseTo(barTime(ramp, 2), 6);
  });
  it("keeps steady sections exactly as before", () => {
    const steady: Session = { ...emptySession(), tempoMap: [{ bar: 2, tempo: 90, meter: [3, 4] }] };
    expect(barTime(steady, 2)).toBeCloseTo(4);
    expect(barTime(steady, 3)).toBeCloseTo(4 + 2);
    expect(parseSession(JSON.parse(JSON.stringify(ramp))).tempoMap?.[0].ramp).toBe(true);
  });
});

describe("step sequencer", () => {
  it("plays steps on the grid and loops the pattern over the clip", () => {
    const p = newPattern("drums");
    p.rows[0].steps[0] = { v: 1 };
    p.rows[0].steps[4] = { v: 0.5 };
    const notes = patternNotes(p, { start: 0, offset: 0, length: 4 }, at120);
    // 16 sixteenths at 120 BPM = 2 s per pass, so two passes in 4 s.
    expect(notes.map((n) => Math.round(n.time * 1000))).toEqual([0, 500, 2000, 2500]);
    expect(notes[0].pitch).toBe(36);
  });
  it("swings, nudges, ratchets and ties", () => {
    const p = newPattern("melodic");
    p.swing = 0.5;
    p.rows[0].steps[1] = { v: 1 };
    p.rows[0].steps[2] = { v: 1, n: 0.25 };
    p.rows[0].steps[6] = { v: 1, r: 4 };
    p.rows[0].steps[4] = { v: 1, g: 4 };
    const n = patternNotes(p, { start: 0, offset: 0, length: 2 }, at120);
    expect(n[0].time).toBeCloseTo(0.125 + 0.0625);
    expect(n[1].time).toBeCloseTo(0.25 + 0.03125);
    const ratchets = n.filter((x) => x.time >= 0.75 - 1e-9 && x.time < 0.875);
    expect(ratchets).toHaveLength(4);
    expect(n.find((x) => Math.abs(x.time - 0.5) < 1e-6)!.length).toBeCloseTo(0.5);
  });
  it("applies probability and trig conditions the same way every time", () => {
    const p = newPattern("melodic");
    p.rows[0].steps[0] = { v: 1, p: 0.5 };
    const a = patternNotes(p, { start: 0, offset: 0, length: 40 }, at120);
    const b = patternNotes(p, { start: 0, offset: 0, length: 40 }, at120);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(3);
    expect(a.length).toBeLessThan(17);
    const c = newPattern("melodic");
    c.rows[0].steps[0] = { v: 1, c: "2:4" };
    const passes = patternNotes(c, { start: 0, offset: 0, length: 16 }, at120).map((x) => Math.round(x.time / 2));
    expect(passes).toEqual([1, 5]);
    const first = newPattern("melodic");
    first.rows[0].steps[0] = { v: 1, c: "first" };
    expect(patternNotes(first, { start: 0, offset: 0, length: 8 }, at120)).toHaveLength(1);
  });
  it("plays rows of different lengths as polymeters and follows trims", () => {
    const p = newPattern("drums");
    p.rows = [p.rows[0], { ...p.rows[1], steps: p.rows[1].steps.slice(0, 3) }];
    p.rows[0].steps[0] = { v: 1 };
    p.rows[1].steps[0] = { v: 1 };
    const notes = patternNotes(p, { start: 0, offset: 0, length: 2 }, at120);
    expect(notes.filter((n) => n.pitch === 38).length).toBe(6);
    // A clip trimmed to start half a second in still keeps the pattern's grid.
    const trimmed = clipNotes({ ...newMidiClip("c", 0.5, 1.5), offset: 0.5, notes: [], pattern: p }, at120);
    expect(trimmed.every((n) => n.start >= 0.5)).toBe(true);
    expect(trimmed.some((n) => Math.abs(n.start - 0.75) < 1e-6)).toBe(true);
  });
  it("edits: presets, euclid, shift, from notes, clean", () => {
    expect(euclid(3, 8)).toEqual([true, false, false, true, false, false, true, false]);
    expect(euclid(4, 16).filter(Boolean)).toHaveLength(4);
    let p = applyPreset(newPattern("drums"), "Four on the floor");
    expect(p.rows[0].steps.filter((s) => s.v > 0)).toHaveLength(4);
    p = shiftRow(p, p.rows[0].id, 1);
    expect(p.rows[0].steps[1].v).toBeGreaterThan(0);
    p = fillEuclid(p, p.rows[1].id, 5);
    expect(p.rows[1].steps.filter((s) => s.v > 0)).toHaveLength(5);
    const back = patternFromNotes([{ pitch: 40, velocity: 0.7, time: 0.25, length: 0.1 }], 2, 120);
    expect(back.rows[0].steps[2].v).toBeCloseTo(0.7);
    expect(cleanPattern({ rows: [{ pitch: 300, steps: [{ v: 3, r: 20, c: "bogus" }] }] })?.rows[0]).toEqual({ id: "row0", pitch: 127, steps: [{ v: 1, r: 8 }] });
    expect(cleanPattern("x")).toBeUndefined();
  });
});

const chord = (pitches: number[], start = 0, length = 1): TimedNote[] => pitches.map((pitch) => ({ pitch, velocity: 0.8, start, length }));

describe("MIDI effects", () => {
  it("arpeggiates held notes on the beat in many orders", () => {
    const fx = newMidiFx("arp", "a");
    fx.params.rate = 8; // 1/16
    const up = runMidiFx(chord([60, 64, 67]), [fx], at120);
    expect(up.map((n) => n.pitch)).toEqual([60, 64, 67, 60, 64, 67, 60, 64]);
    expect(up[1].start).toBeCloseTo(0.125);
    fx.params.mode = 1;
    expect(runMidiFx(chord([60, 64, 67]), [fx], at120).slice(0, 3).map((n) => n.pitch)).toEqual([67, 64, 60]);
    fx.params.mode = 2;
    expect(runMidiFx(chord([60, 64, 67]), [fx], at120).slice(0, 5).map((n) => n.pitch)).toEqual([60, 64, 67, 64, 60]);
    fx.params.mode = 8;
    expect(runMidiFx(chord([60, 64, 67], 0, 0.25), [fx], at120)).toHaveLength(6);
    fx.params.mode = 0;
    fx.params.octaves = 2;
    expect(runMidiFx(chord([60, 64], 0, 0.5), [fx], at120).map((n) => n.pitch)).toEqual([60, 64, 72, 76]);
  });
  it("builds chords, locks to a scale and follows the chord track", () => {
    const c = newMidiFx("chord", "c");
    c.params.shape = 1; // minor
    c.params.strum = 0.02;
    const out = runMidiFx(chord([57]), [c], at120);
    expect(out.map((n) => n.pitch)).toEqual([57, 60, 64]);
    expect(out[2].start).toBeCloseTo(0.04);
    const scale = newMidiFx("scale", "s");
    expect(runMidiFx(chord([61, 63, 66]), [scale], at120).map((n) => n.pitch)).toEqual([60, 62, 65]);
    scale.params.mode = 3;
    expect(runMidiFx(chord([61, 62]), [scale], at120).map((n) => n.pitch)).toEqual([62]);
    const follow = newMidiFx("follow", "f");
    const chords = [{ id: "1", time: 0, root: 9, quality: "min" }, { id: "2", time: 1, root: 5, quality: "maj" }];
    const fitted = runMidiFx([...chord([62], 0, 0.5), ...chord([62], 1, 0.5)], [follow], { ...at120, chords });
    expect(fitted.map((n) => n.pitch)).toEqual([60, 60]);
    follow.params.mode = 3;
    expect(runMidiFx(chord([60], 1), [follow], { ...at120, chords }).map((n) => n.pitch)).toEqual([65]);
  });
  it("echoes, humanizes reproducibly, transposes, randomizes and sets lengths", () => {
    const echo = newMidiFx("echo", "e");
    expect(runMidiFx(chord([60]), [echo], at120)).toHaveLength(4);
    const h = newMidiFx("humanize", "h");
    const a = runMidiFx(chord([60, 64]), [h], at120);
    expect(a).toEqual(runMidiFx(chord([60, 64]), [h], at120));
    const t = newMidiFx("transpose", "t");
    t.params.semitones = 12;
    expect(runMidiFx(chord([60]), [t], at120)[0].pitch).toBe(72);
    const off = { ...t, on: false };
    expect(runMidiFx(chord([60]), [off], at120)[0].pitch).toBe(60);
    const legato = newMidiFx("length", "l");
    legato.params.mode = 2;
    expect(runMidiFx([...chord([60], 0, 0.1), ...chord([62], 1, 0.1)], [legato], at120)[0].length).toBeCloseTo(1);
  });
  it("runs effects on pattern clips for export", () => {
    const clip = newMidiClip("c", 2, 2);
    clip.notes = [{ pitch: 60, velocity: 0.8, time: 0, length: 1 }];
    const t = newMidiFx("transpose", "t");
    t.params.semitones = 7;
    expect(playedClipNotes(at120, { midiFx: [t] }, clip)).toEqual([{ pitch: 67, velocity: 0.8, time: 0, length: 1 }]);
  });
  it("steps the live arpeggiator", () => {
    const fx = newMidiFx("arp", "a");
    const held = [{ pitch: 64, velocity: 1, order: 0 }, { pitch: 60, velocity: 1, order: 1 }];
    const walk = { pos: 0 };
    expect([0, 1, 2].map((s) => liveArpStep(held, fx, s, walk)[0].pitch)).toEqual([60, 64, 60]);
  });
});

describe("grooves and chords", () => {
  it("swings straight notes and reads a groove back out of them", () => {
    const swing = BUILTIN_GROOVES.find((g) => g.id === "swing16-66")!;
    const straight = [0, 1, 2, 3].map((i) => ({ start: i * 0.125, velocity: 1 }));
    const swung = applyGroove(straight, swing, at120);
    expect(swung[0].start).toBe(0);
    expect(swung[1].start).toBeCloseTo(0.125 + 0.32 * 0.125, 4);
    const g = extractGroove(swung.map((n) => ({ time: n.start, velocity: n.velocity })), at120, "x", "Extracted");
    expect(g.timing[1]).toBeCloseTo(0.32, 2);
    expect(g.timing).toHaveLength(16);
  });
  it("knows scales, chords and progressions", () => {
    expect(fitPitch(61, scaleClasses(0, "major"))).toBe(60);
    expect(diatonicChord(62, 0, "major")).toEqual([62, 65, 69]);
    expect(whiteKeyToScale(62, 0, "minorPent")).toBe(63);
    expect(detectChord([57, 60, 64])).toMatchObject({ root: 9, quality: "min" });
    expect(detectChord([55, 59, 62, 65])).toMatchObject({ root: 7, quality: "7" });
    let n = 0;
    const prog = progressionChords("pop", 0, (bar) => bar * 2, 0, () => "c" + n++);
    expect(prog.map((c) => [c.root, c.quality])).toEqual([[0, "maj"], [7, "maj"], [9, "min"], [5, "maj"]]);
    expect(chordAt(prog, 2.5)?.root).toBe(7);
    const notes = chordTrackNotes(prog, 0, 8, "block", at120);
    expect(notes.filter((x) => x.time === 0)).toHaveLength(4);
    const found = chordsFromNotes(notes.map((x) => ({ ...x, start: x.time })), [0, 2, 4, 6], () => "d" + n++);
    expect(found.map((c) => c.root)).toEqual([0, 7, 9, 5]);
  });
  it("saves the chord track, grooves, patterns and MIDI effects with the session", () => {
    const s = emptySession();
    s.chords = [{ id: "c1", time: 1, root: 2, quality: "m7" }];
    s.grooves = [{ id: "g", name: "Mine", division: 4, timing: [0, 0.2], velocity: [1, 0.8] }];
    s.tracks = [{ ...s.tracks[0], ...JSON.parse(JSON.stringify({ id: "m", kind: "midi", name: "M", color: "#fff", clips: [{ ...newMidiClip("c", 0, 2), pattern: newPattern("drums") }], volume: 1, pan: 0, panMode: "stereo", position: [0, 1, -1], mute: false, solo: false, phase: false, armed: false, output: "master", inserts: [], sends: [], automation: [], automationMode: "read", midiFx: [newMidiFx("arp", "a1"), { type: "nope" }] })) }];
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.chords?.[0].quality).toBe("m7");
    expect(back.grooves?.[0].timing).toEqual([0, 0.2]);
    expect(back.tracks[0].clips[0].pattern?.rows).toHaveLength(8);
    expect(back.tracks[0].midiFx?.map((x) => x.type)).toEqual(["arp"]);
  });
});
