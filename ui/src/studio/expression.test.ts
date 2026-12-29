import { describe, expect, it } from "vitest";
import { cleanExpression, decodeExpression, exprAt, exprShape, thin, withExpression } from "./expression";
import { NoteCapture, decodeMessage } from "./midiInput";
import { clipNotes, cleanNote, newMidiClip } from "./midi";
import { emptySession, newTrack } from "./model";
import { parseSession } from "./validate";

describe("per-note expression", () => {
  it("decodes pitch bend, channel and key pressure, and slide (CC 74) with their channel", () => {
    expect(decodeExpression([0xe3, 0, 0x40])).toEqual({ channel: 3, kind: "bend", value: 0 });
    expect(decodeExpression([0xe1, 0x7f, 0x7f])!.value).toBeCloseTo(48, 1);
    // The master channel bends by the standard two semitones.
    expect(decodeExpression([0xe0, 0, 0])!.value).toBeCloseTo(-2);
    expect(decodeExpression([0xd2, 127])).toEqual({ channel: 2, kind: "pressure", value: 1 });
    expect(decodeExpression([0xa0, 60, 64])).toMatchObject({ kind: "pressure", pitch: 60 });
    expect(decodeExpression([0xb5, 74, 0])).toEqual({ channel: 5, kind: "timbre", value: 0 });
    expect(decodeExpression([0xb5, 7, 0])).toBeNull();
    expect(decodeMessage([0x94, 60, 100])).toMatchObject({ on: true, channel: 4 });
  });
  it("records each note's curve from its own channel", () => {
    const cap = new NoteCapture();
    cap.event({ on: true, pitch: 60, velocity: 1, channel: 1 }, 0, "midi");
    cap.event({ on: true, pitch: 64, velocity: 1, channel: 2 }, 0, "midi");
    for (let i = 0; i <= 10; i++) cap.expression({ channel: 1, kind: "bend", value: i / 10 }, i * 0.01);
    cap.expression({ channel: 2, kind: "pressure", value: 0.5 }, 0.05);
    cap.event({ on: false, pitch: 60, velocity: 0, channel: 1 }, 0.2, "midi");
    const notes = cap.close(0.3);
    const a = notes.find((n) => n.pitch === 60)!;
    const b = notes.find((n) => n.pitch === 64)!;
    // A straight ramp thins down to its two ends.
    expect(a.expr?.bend).toEqual([{ t: 0, v: 0 }, { t: 0.1, v: 1 }]);
    expect(a.expr?.pressure).toBeUndefined();
    expect(b.expr?.pressure).toEqual([{ t: 0.05, v: 0.5 }]);
  });
  it("reads curves, cleans them and writes shapes", () => {
    const pts = [{ t: 0, v: 0 }, { t: 1, v: 2 }];
    expect(exprAt(pts, 0.5, 0)).toBeCloseTo(1);
    expect(exprAt(pts, 5, 0)).toBe(2);
    expect(exprAt(undefined, 1, 1)).toBe(1);
    expect(cleanExpression({ bend: [{ t: 1, v: 99 }, { t: 0, v: 0 }, { t: "x" }], nope: [] })).toEqual({ bend: [{ t: 0, v: 0 }, { t: 1, v: 48 }] });
    expect(cleanExpression({})).toBeUndefined();
    expect(thin([{ t: 0, v: 0 }, { t: 1, v: 1 }, { t: 2, v: 0 }], 0.1)).toHaveLength(3);
    const vib = exprShape("vibrato", 1);
    expect(vib.kind).toBe("bend");
    expect(Math.max(...vib.points.map((p) => p.v))).toBeGreaterThan(0.2);
    const n = withExpression({ pitch: 60, velocity: 1, time: 0, length: 1 }, "timbre", exprShape("open", 1).points);
    expect(n.expr?.timbre?.[0].v).toBeCloseTo(0.2);
    expect(withExpression(n, "timbre", undefined).expr).toBeUndefined();
  });
  it("keeps expression through clip playback, note cleaning and saved sessions", () => {
    const expr = { bend: [{ t: 0, v: -1 }, { t: 0.5, v: 0 }] };
    const clip = { ...newMidiClip("c", 2, 4), notes: [{ pitch: 60, velocity: 1, time: 0, length: 1, expr }] };
    expect(clipNotes(clip)[0].expr).toEqual(expr);
    expect(cleanNote(clip.notes[0]).expr).toEqual(expr);
    const s = emptySession();
    s.tracks = [{ ...newTrack("m", "Keys", 0, "midi"), clips: [clip] }];
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.tracks[0].clips[0].notes?.[0].expr).toEqual(expr);
  });
});
