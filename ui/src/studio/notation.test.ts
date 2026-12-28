import { describe, expect, it } from "vitest";
import { accidentals, clipScore, guessKey, noteValue, scoreToMusicXml, spell, splitDuration } from "./notation";
import { newMidiClip } from "./midi";

const map = { tempo: 120, meter: [4, 4] as [number, number] };
// At 120 BPM a quarter note is 0.5 s.
const note = (pitch: number, q: number, len: number) => ({ pitch, velocity: 0.8, time: q * 0.5, length: len * 0.5 });

describe("notation", () => {
  it("spells notes in the key", () => {
    expect(spell(61, 2)).toMatchObject({ letter: 0, alter: 1, octave: 4 }); // C♯ in D major
    expect(spell(61, -4)).toMatchObject({ letter: 1, alter: -1 }); // D♭ in A♭ major
    expect(spell(60, 0)).toMatchObject({ letter: 0, alter: 0, octave: 4, step: 28 });
    expect(spell(71, -6)).toMatchObject({ letter: 0, alter: -1, octave: 5 }); // C♭ in G♭ major
    expect(guessKey([60, 62, 64, 66, 67, 69, 71].map((pitch) => ({ pitch, length: 1 })))).toBe(1);
  });
  it("splits durations into written values on the beat", () => {
    expect(splitDuration(0, 16, 4, 16, 4)).toEqual([16]);
    expect(splitDuration(2, 6, 4, 16, 4)).toEqual([2, 4]);
    expect(splitDuration(0, 5, 4, 16, 4)).toEqual([4, 1]);
    expect(noteValue(1.5)).toEqual({ type: "quarter", dots: 1 });
  });
  it("builds measures with rests, chords and ties across the bar line", () => {
    const c = { ...newMidiClip("c", 0, 4), notes: [note(60, 0, 1), note(64, 0, 1), note(67, 3, 2), note(43, 0, 8)] };
    const score = clipScore(c, map, { fifths: 0 });
    expect(score.measures).toHaveLength(2);
    const t1 = score.measures[0].staves.treble;
    expect(t1[0]).toMatchObject({ at: 0, dur: 4, pitches: [60, 64] });
    expect(t1[1]).toMatchObject({ at: 4, dur: 8, pitches: [] });
    expect(t1[2]).toMatchObject({ at: 12, dur: 4, pitches: [67], tieStart: [true] });
    expect(score.measures[1].staves.treble[0]).toMatchObject({ at: 0, dur: 4, pitches: [67], tieStop: [true], tieStart: [false] });
    expect(score.measures[0].staves.bass[0]).toMatchObject({ dur: 16, pitches: [43], tieStart: [true] });
    expect(score.measures[1].staves.bass[0]).toMatchObject({ dur: 16, tieStop: [true] });
  });
  it("prints accidentals once per bar and cancels them with a natural", () => {
    const ev = (p: number) => ({ at: 0, dur: 1, pitches: [p], tieStart: [false], tieStop: [false] });
    expect(accidentals([ev(61), ev(61), ev(60)], 0)).toEqual([[1], [null], [0]]);
    expect(accidentals([ev(66)], 1)).toEqual([[null]]);
    expect(accidentals([ev(65)], 1)).toEqual([[0]]);
  });
  it("writes MusicXML with a grand staff, ties and accidentals", () => {
    const c = { ...newMidiClip("c", 0, 4), name: "Tune <1>", notes: [note(61, 0, 1), note(48, 2, 4)] };
    const xml = scoreToMusicXml(clipScore(c, map, { fifths: 0 }));
    expect(xml).toContain("<staves>2</staves>");
    expect(xml).toContain("<work-title>Tune &lt;1&gt;</work-title>");
    expect(xml).toContain("<step>C</step><alter>1</alter><octave>4</octave>");
    expect(xml).toContain("<accidental>sharp</accidental>");
    expect(xml).toContain('<tie type="start"/>');
    expect(xml).toContain("<backup><duration>16</duration></backup>");
    expect(xml.match(/<measure /g)).toHaveLength(2);
  });
});
