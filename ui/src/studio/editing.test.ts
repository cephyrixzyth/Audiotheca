import { describe, expect, it } from "vitest";
import { batchClips, renameFrom, soundRegions, stripClips, transientTimes, DEFAULT_STRIP } from "./clipBatch";
import { deleteSection, duplicateSection, moveSection, sections } from "./sections";
import { freezeKey, freezeState, playableSession, unfreeze } from "./freeze";
import { expandBlocks } from "./blocks";
import { defaultEffect } from "./effects";
import { adrCsv, formatFrames, formatTimecode, markersEdl, parseTimecode } from "./timecode";
import { cutSpans, cutsForWords, fillerIndexes, parseSubtitles, searchWords, sessionWords, toSrt, toVtt } from "./transcript";
import { changeList, conformSession, mapCuts, readCut } from "./conform";
import { parseIxml, planFieldImport, readFieldWav } from "./fieldRecorder";
import { beatWeight, clickEvents, nearestString, noteOf } from "./metronome";
import { autoShifts, detectNotes, renderShifts, snapToScale } from "./pitchEdit";
import { landRecording, punchPasses } from "./comp";
import { emptySession, newClip, newTrack, usedSources } from "./model";
import type { Clip, Session, Source } from "./model";
import { parseSession, remapSources } from "./validate";

let n = 0;
const id = () => "x" + ++n;
const src = (sid: string, duration = 10): Source => ({ id: sid, name: sid, duration });
const RATE = 1000;

/** 10 s of audio at 1 kHz: sound (a 0.5 amplitude square) where `on` says, silence elsewhere. */
function audio(on: [number, number][], seconds = 10) {
  const ch = new Float32Array(seconds * RATE);
  for (const [a, b] of on) for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) ch[i] = i % 2 ? 0.5 : -0.5;
  return { channels: [ch], rate: RATE };
}

function session(clips: Clip[], extra: Partial<Session> = {}): Session {
  const s = emptySession();
  s.sources = [src("a"), src("b")];
  const t = newTrack("t", "Vox", 0);
  t.clips = clips;
  s.tracks = [t];
  return { ...s, ...extra };
}

describe("strip silence and split", () => {
  const a = audio([[1, 2], [2.1, 3], [6, 7]]);
  it("finds sound regions, bridging short gaps and padding", () => {
    const r = soundRegions(a, 0, 10, { ...DEFAULT_STRIP, preRoll: 0, postRoll: 0, minSilence: 0.25 });
    expect(r.length).toBe(2);
    expect(r[0][0]).toBeCloseTo(1, 1);
    expect(r[0][1]).toBeCloseTo(3, 1);
    expect(r[1][0]).toBeCloseTo(6, 1);
  });
  it("strips silence from a clip, keeping timeline positions", () => {
    const s = session([{ ...newClip("c", src("a"), 5), length: 10 }]);
    const out = stripClips(s, ["c"], () => a, { preRoll: 0, postRoll: 0 }, id);
    const clips = out.session.tracks[0].clips;
    expect(clips.length).toBe(2);
    expect(clips[0].start).toBeCloseTo(6, 1);
    expect(clips[0].offset).toBeCloseTo(1, 1);
    expect(clips[1].start).toBeCloseTo(11, 1);
    expect(out.created.length).toBe(1);
  });
  it("splits only, keeping the silent parts", () => {
    const s = session([{ ...newClip("c", src("a"), 0), length: 10 }]);
    const out = stripClips(s, ["c"], () => a, { remove: false, preRoll: 0, postRoll: 0 }, id);
    const total = out.session.tracks[0].clips.reduce((x, c) => x + c.length, 0);
    expect(total).toBeCloseTo(10, 3);
    expect(out.session.tracks[0].clips.length).toBe(5);
  });
  it("splits at transients", () => {
    const hits = audio([[1, 1.05], [3, 3.05], [5, 5.05]]);
    const times = transientTimes(hits, 0, 10, { sensitivity: 0.5, minGap: 0.1 });
    expect(times.map((t) => Math.round(t))).toEqual([1, 3, 5]);
    const s = session([{ ...newClip("c", src("a"), 0), length: 10 }]);
    expect(stripClips(s, ["c"], () => hits, { mode: "transients" }, id).session.tracks[0].clips.length).toBe(4);
  });
});

describe("batch clip changes", () => {
  const s = session([{ ...newClip("c1", src("a"), 0), length: 2 }, { ...newClip("c2", src("b"), 5), length: 2 }]);
  it("sets gain, fades and names on every clip", () => {
    let out = batchClips(s, ["c1", "c2"], { kind: "gain", db: -6, relative: false });
    expect(out.tracks[0].clips[0].gain).toBeCloseTo(0.501, 2);
    out = batchClips(out, ["c1", "c2"], { kind: "fades", fadeIn: 0.1, fadeOut: 0.3 });
    expect(out.tracks[0].clips.every((c) => c.fadeIn === 0.1 && c.fadeOut === 0.3)).toBe(true);
    out = batchClips(out, ["c1", "c2"], { kind: "rename", pattern: "Line ##" });
    expect(out.tracks[0].clips.map((c) => c.name)).toEqual(["Line 01", "Line 02"]);
  });
  it("normalizes by peak and butt-joins", () => {
    const out = batchClips(s, ["c1"], { kind: "normalize", mode: "peak", target: 0 }, () => audio([[0, 2]]));
    expect(out.tracks[0].clips[0].gain).toBeCloseTo(2, 2);
    const butted = batchClips(s, ["c1", "c2"], { kind: "butt", gap: 0 });
    expect(butted.tracks[0].clips[1].start).toBeCloseTo(2);
  });
  it("fills rename patterns", () => expect(renameFrom("{name} take #", 2, "Vox")).toBe("Vox take 3"));
});

describe("sections", () => {
  const base = () => {
    const s = session([{ ...newClip("c", src("a"), 0), length: 10 }]);
    s.markers = [{ id: "m1", time: 0, name: "Intro" }, { id: "m2", time: 4, name: "Verse" }, { id: "m3", time: 8, name: "Chorus" }];
    return s;
  };
  it("are cut by markers", () => expect(sections(base()).map((x) => [x.name, x.start, x.end])).toEqual([["Intro", 0, 4], ["Verse", 4, 8], ["Chorus", 8, 10]]));
  it("delete closes the gap", () => {
    const out = deleteSection(base(), 1, id);
    expect(sections(out).map((x) => x.name)).toEqual(["Intro", "Chorus"]);
    expect(out.tracks[0].clips.reduce((x, c) => x + c.length, 0)).toBeCloseTo(6);
  });
  it("duplicate inserts a copy after", () => {
    const out = duplicateSection(base(), 1, id);
    expect(sections(out).map((x) => x.name)).toEqual(["Intro", "Verse", "Verse", "Chorus"]);
    expect(out.tracks[0].clips.reduce((x, c) => x + c.length, 0)).toBeCloseTo(14);
  });
  it("move puts the part first and keeps the audio with it", () => {
    const out = moveSection(base(), 2, 0, id);
    expect(sections(out).map((x) => x.name)).toEqual(["Chorus", "Intro", "Verse"]);
    const first = out.tracks[0].clips.find((c) => c.start === 0)!;
    expect(first.offset).toBeCloseTo(8);
  });
});

describe("freeze", () => {
  it("stands in for the track only while it is current", () => {
    const s = session([{ ...newClip("c", src("a"), 1), length: 2 }]);
    s.sources.push(src("f", 3));
    const t = s.tracks[0];
    const frozen = { ...s, tracks: [{ ...t, freeze: { sourceId: "f", key: freezeKey(s, t), start: 1 } }] };
    expect(freezeState(frozen, frozen.tracks[0])).toBe("frozen");
    expect(playableSession(frozen).tracks[0].clips[0].sourceId).toBe("f");
    expect(usedSources(frozen).has("f")).toBe(true);
    const edited = { ...frozen, tracks: [{ ...frozen.tracks[0], clips: [{ ...t.clips[0], gain: 0.5 }] }] };
    expect(freezeState(edited, edited.tracks[0])).toBe("stale");
    expect(playableSession(edited).tracks[0].clips[0].sourceId).toBe("a");
    expect(unfreeze(frozen, "t").tracks[0].freeze).toBeUndefined();
  });
  it("leaves the frozen track out of effect blocks it already has rendered in", () => {
    const s = session([{ ...newClip("c", src("a"), 1), length: 2 }]);
    s.sources.push(src("f", 3));
    s.blocks = { fx: [{ id: "b", scope: "tracks", tracks: ["t"], start: 1, end: 2, effect: defaultEffect("filter", "e") }], automation: [{ id: "v", scope: "tracks", tracks: ["t"], start: 1, end: 2, param: "volume", points: [{ time: 1, value: 0.5 }] }], sends: [] };
    const t = s.tracks[0];
    const frozen: Session = { ...s, tracks: [{ ...t, freeze: { sourceId: "f", key: freezeKey(s, t), start: 1 } }] };
    expect(freezeState(frozen, frozen.tracks[0])).toBe("frozen");
    const played = expandBlocks(playableSession(frozen)).tracks[0];
    expect(played.inserts).toEqual([]);
    // Fader automation blocks still apply to the frozen audio.
    expect(played.automation.some((l) => l.param === "volume")).toBe(true);
    // Changing the block makes the freeze stale.
    const moved: Session = { ...frozen, blocks: { ...frozen.blocks!, fx: [{ ...frozen.blocks!.fx[0], end: 3 }] } };
    expect(freezeState(moved, moved.tracks[0])).toBe("stale");
  });
  it("survives a save and a source remap", () => {
    const s = session([{ ...newClip("c", src("a"), 1), length: 2 }]);
    s.sources.push(src("f", 3));
    s.tracks[0] = { ...s.tracks[0], freeze: { sourceId: "f", key: freezeKey(s, s.tracks[0]), start: 1 } };
    const read = remapSources(parseSession(JSON.parse(JSON.stringify(s))), id).session;
    expect(freezeState(read, read.tracks[0])).toBe("frozen");
  });
});

describe("timecode", () => {
  it("formats and parses non-drop", () => {
    expect(formatTimecode(3661.5, { fps: 25, drop: false, start: 0 })).toBe("01:01:01:12");
    expect(parseTimecode("01:01:01:12", 25)).toBeCloseTo(3661.48, 2);
  });
  it("handles drop-frame 29.97", () => {
    expect(formatFrames(1800, 29.97, true)).toBe("00:01:00;02");
    expect(formatFrames(17982, 29.97, true)).toBe("00:10:00;00");
    expect(parseTimecode("00:01:00;02", 29.97, true)! * 29.97).toBeCloseTo(1800, 0);
  });
  it("exports ADR cues and EDL markers", () => {
    const csv = adrCsv({ adr: [{ id: "1", start: 10, end: 12, character: "Mara", line: "=Get down", status: "todo" }], timecode: { fps: 24, drop: false, start: 3600 } });
    expect(csv).toContain("MARA 001,Mara,01:00:10:00,01:00:12:00");
    expect(csv).toContain(`"'=Get down"`);
    expect(markersEdl("T", [{ id: "m", time: 1, name: "Hit" }])).toContain("* LOC: 00:00:01:00 RED    Hit");
  });
});

describe("transcripts", () => {
  const words = [
    { start: 0, end: 0.4, text: "So" },
    { start: 0.5, end: 0.8, text: "um" },
    { start: 0.9, end: 1.3, text: "welcome" },
    { start: 1.4, end: 1.8, text: "back" },
  ];
  const s = () => {
    const x = session([{ ...newClip("c", src("a"), 2), length: 10 }]);
    x.sources[0] = { ...x.sources[0], transcript: { words } };
    return x;
  };
  it("places words on the timeline and searches them", () => {
    const w = sessionWords(s());
    expect(w[2].at).toBeCloseTo(2.9);
    expect(searchWords(w, "welcome ba").length).toBe(1);
    expect(fillerIndexes(words)).toEqual([1]);
  });
  it("deleting a word cuts its audio and closes up", () => {
    const x = s();
    const w = sessionWords(x);
    const spans = cutsForWords([w[1]], w);
    const out = cutSpans(x, spans, id, false, ["t"]);
    const after = sessionWords(out);
    expect(after.map((v) => v.text)).toEqual(["So", "welcome", "back"]);
    expect(after[1].at).toBeLessThan(2.9);
  });
  it("writes and reads subtitles", () => {
    const srt = toSrt(words);
    expect(srt).toContain("00:00:00,000 --> 00:00:01,800");
    expect(toVtt(words).startsWith("WEBVTT")).toBe(true);
    expect(parseSubtitles(srt).map((x) => x.text)).toEqual(["So", "um", "welcome", "back"]);
  });
  it("is kept through a save", () => expect(parseSession(JSON.parse(JSON.stringify(s()))).sources[0].transcript?.words.length).toBe(4));
});

describe("conform", () => {
  const OLD = `TITLE: OLD
001  A001 V C 01:00:00:00 01:00:04:00 01:00:00:00 01:00:04:00
002  B001 V C 02:00:00:00 02:00:04:00 01:00:04:00 01:00:08:00
`;
  const NEW = `TITLE: NEW
001  B001 V C 02:00:00:00 02:00:04:00 01:00:00:00 01:00:04:00
002  A001 V C 01:00:00:00 01:00:02:00 01:00:04:00 01:00:06:00
003  C001 V C 03:00:00:00 03:00:01:00 01:00:06:00 01:00:07:00
`;
  it("lists changes", () => {
    const c = changeList(readCut(OLD, 25), readCut(NEW, 25));
    expect(c.map((x) => x.kind)).toEqual(["moved", "trimmed", "new", "removed"]);
  });
  it("moves the sound to the new cut", () => {
    const s = session([{ ...newClip("c", src("a"), 0), length: 8 }]);
    const pieces = mapCuts(readCut(OLD, 25), readCut(NEW, 25));
    const out = conformSession(s, pieces, 3600, 3600, id);
    const clips = out.tracks[0].clips;
    expect(clips.map((c) => [c.start, c.offset, c.length].map((v) => Math.round(v * 100) / 100))).toEqual([[0, 4, 4], [4, 0, 2]]);
    expect(out.markers[0].name).toContain("New picture");
  });
});

/** A WAV header with fmt, bext (time reference) and iXML chunks and a tiny data chunk. */
function fieldWav() {
  const xml = `<BWFXML><SCENE>12A</SCENE><TAKE>3</TAKE><SPEED><TIMECODE_RATE>25/1</TIMECODE_RATE></SPEED><TRACK_LIST><TRACK><CHANNEL_INDEX>1</CHANNEL_INDEX><INTERLEAVE_INDEX>1</INTERLEAVE_INDEX><NAME>Boom</NAME></TRACK><TRACK><CHANNEL_INDEX>2</CHANNEL_INDEX><INTERLEAVE_INDEX>2</INTERLEAVE_INDEX><NAME>Lav &amp; Mara</NAME></TRACK></TRACK_LIST></BWFXML>`;
  const xb = new TextEncoder().encode(xml);
  const size = 12 + 24 + 8 + 602 + 8 + xb.length + (xb.length & 1) + 8 + 16;
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  const w = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, size - 8, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 2, true);
  v.setUint32(24, 48000, true);
  v.setUint16(34, 16, true);
  w(36, "bext");
  v.setUint32(40, 602, true);
  v.setUint32(44 + 338, 48000 * 3600, true);
  let at = 44 + 602;
  w(at, "iXML");
  v.setUint32(at + 4, xb.length, true);
  new Uint8Array(buf, at + 8, xb.length).set(xb);
  at += 8 + xb.length + (xb.length & 1);
  w(at, "data");
  v.setUint32(at + 4, 16, true);
  return buf;
}

describe("field recorder files", () => {
  it("reads BWF timecode and iXML names", () => {
    const f = readFieldWav(fieldWav())!;
    expect(f.channels).toBe(2);
    expect(f.info.timecode).toBe(3600);
    expect(f.info).toMatchObject({ scene: "12A", take: "3", fps: 25 });
    expect(f.names).toEqual(["Boom", "Lav & Mara"]);
  });
  it("plans one track per channel at timecode", () => {
    const f = readFieldWav(fieldWav())!;
    const late = { ...f, info: { ...f.info, timecode: 3610 } };
    const plan = planFieldImport([{ name: "a.wav", file: f }, { name: "b.wav", file: late }], { split: true, skipUnused: true, at: 0 });
    expect(plan.start).toBe(3600);
    expect(plan.placements.map((p) => [p.name, p.start])).toEqual([["Boom · Sc 12A Tk 3", 0], ["Lav & Mara · Sc 12A Tk 3", 0], ["Boom · Sc 12A Tk 3", 10], ["Lav & Mara · Sc 12A Tk 3", 10]]);
  });
  it("marks unused channels", () => expect(parseIxml("<TRACK_LIST><TRACK><INTERLEAVE_INDEX>2</INTERLEAVE_INDEX><FUNCTION>NONE</FUNCTION></TRACK></TRACK_LIST>").unused).toEqual([1]));
});

describe("metronome and tuner", () => {
  it("uses the accent pattern and subdivisions", () => {
    const s = { ...emptySession(), click: { sound: "wood" as const, level: 1, pattern: [2, 0, 1, 1], subdivision: 2, countIn: 1 } };
    const e = clickEvents(s, 0, 2);
    expect(e.filter((x) => x.weight === 2).length).toBe(1);
    expect(e.length).toBe(3 + 4);
    expect(beatWeight([], 0)).toBe(2);
  });
  it("names notes and strings", () => {
    expect(noteOf(440)).toMatchObject({ note: "A", octave: 4, cents: 0 });
    expect(noteOf(445)!.cents).toBe(20);
    expect(nearestString(110, [40, 45, 50])).toMatchObject({ string: 1, cents: 0 });
  });
});

describe("pitch editing", () => {
  it("snaps to a key and detects notes", () => {
    expect(snapToScale(61.3, 0, [0, 2, 4, 5, 7, 9, 11])).toBe(62);
    const track = new Float32Array([0, 60.1, 60.2, 60, 60.1, 60, 60, 0, 0, 64.2, 64.1, 64.2, 64, 64.1, 64.3, 0]);
    const notes = detectNotes(track, 0, 0.03);
    expect(notes.length).toBe(2);
    const shifts = autoShifts(notes, 0, "major", 1);
    expect(shifts[1].shift).toBeCloseTo(-0.2, 2);
  });
  it("renders a shift without changing length", () => {
    const rate = 8000;
    const ch = Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * 220 * i) / rate));
    const out = renderShifts([ch], rate, [{ start: 0.2, end: 0.6, shift: 2 }]);
    expect(out[0].length).toBe(ch.length);
    expect(out[0][100]).toBeCloseTo(ch[100]);
  });
});

describe("punch recording", () => {
  it("keeps only the punch range", () => {
    const rec = { ...newClip("r", src("a"), 2), length: 6 };
    const [p] = punchPasses([rec], { start: 4, end: 6 });
    expect([p.start, p.offset, p.length]).toEqual([4, 2, 2]);
    const s = session([{ ...newClip("c", src("b"), 0), length: 10 }]);
    const out = landRecording(s, "t", rec, null, id, (k) => "Take " + k, { start: 4, end: 6 });
    const clips = out.session.tracks[0].clips;
    expect(clips.map((c) => c.sourceId)).toEqual(["b", "a", "b"]);
  });
});

describe("session fields", () => {
  it("keep comments, punch, click, timecode, ADR and versions through a save", () => {
    const s = session([{ ...newClip("c", src("a"), 0), length: 2 }], {
      punch: { start: 1, end: 3, enabled: true, preRoll: 2, postRoll: 1 },
      click: { sound: "cowbell", level: 0.5, pattern: [2, 1], subdivision: 3, countIn: 2 },
      comments: [{ id: "k", time: 1, author: "Chris", text: "Louder here", at: 1, replies: [{ id: "r", author: "Sam", text: "ok", at: 2 }] }],
      timecode: { fps: 29.97, drop: true, start: 3600 },
      adr: [{ id: "a1", start: 1, end: 2, character: "Mara", line: "Go", status: "recorded" }],
    });
    s.versions = [{ id: "v", name: "Rough mix", at: 5, session: { ...s, versions: undefined } }];
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.punch).toEqual(s.punch);
    expect(back.click).toEqual(s.click);
    expect(back.comments).toEqual(s.comments);
    expect(back.timecode).toEqual(s.timecode);
    expect(back.adr).toEqual(s.adr);
    expect(back.versions?.[0].session.tracks[0].clips.length).toBe(1);
    const remapped = remapSources(back, id).session;
    expect(remapped.versions![0].session.sources[0].id).toBe(remapped.sources[0].id);
  });
});

import { RingCapture, bakeClip, expandToGroups, groupClips, pruneGroups, tapTempo, tempoFromGuides, trimCapture, ungroup } from "./capture";
import { barTime } from "./model";

describe("capture buffer", () => {
  it("keeps the newest audio and reads it oldest first", () => {
    const r = new RingCapture(1, 10, 1);
    r.push([Float32Array.from([1, 2, 3, 4, 5, 6])]);
    r.push([Float32Array.from([7, 8, 9, 10, 11, 12])]);
    expect(Array.from(r.read(1)[0])).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(Array.from(r.read(0.3)[0])).toEqual([10, 11, 12]);
    r.push([Float32Array.from(Array.from({ length: 25 }, (_, i) => i))]);
    expect(Array.from(r.read()[0])).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
  });
  it("trims silence from a capture", () => {
    const x = new Float32Array(100);
    x[40] = 0.5;
    x[60] = 0.5;
    const t = trimCapture([x], 100, -40, 0.02);
    expect(t.channels[0].length).toBe(25);
    expect(t.from).toBeCloseTo(0.38);
  });
});

describe("clip groups", () => {
  const s0 = () => {
    const s = session([{ ...newClip("a1", src("a"), 0), length: 1 }, { ...newClip("a2", src("a"), 2), length: 1 }, { ...newClip("a3", src("a"), 4), length: 1 }]);
    return s;
  };
  it("nest, select as one block and ungroup a level at a time", () => {
    let { session: s, group: inner } = groupClips(s0(), ["a1", "a2"], id, "Hook");
    expect(expandToGroups(s, ["a1"]).sort()).toEqual(["a1", "a2"]);
    const outer = groupClips(s, ["a2", "a3"], id);
    s = outer.session;
    expect(expandToGroups(s, ["a1"]).sort()).toEqual(["a1", "a2", "a3"]);
    s = ungroup(s, outer.group!);
    expect(expandToGroups(s, ["a3"])).toEqual(["a3"]);
    expect(expandToGroups(s, ["a1"]).sort()).toEqual(["a1", "a2"]);
    s = ungroup(s, inner!);
    expect(pruneGroups(s).groups).toBeUndefined();
  });
  it("survive a save", () => {
    const { session: s } = groupClips(s0(), ["a1", "a2"], id);
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.tracks[0].clips.filter((c) => c.group).length).toBe(2);
  });
});

describe("apply in place", () => {
  it("bakes gain, reverse and fades into the audio", () => {
    const ch = Float32Array.from({ length: 10 }, (_, i) => i / 10);
    const c = { ...newClip("c", src("a", 1), 0), offset: 0.2, length: 0.5, gain: 2, reverse: true };
    const out = bakeClip(c, [ch], 10)[0];
    expect(Array.from(out).map((x) => Math.round(x * 10) / 10)).toEqual([1.2, 1, 0.8, 0.6, 0.4]);
  });
});

describe("tempo guides", () => {
  it("fit bar lines to guides, with a pickup bar", () => {
    const fit = tempoFromGuides([1, 3, 5, 6.5], [4, 4])!;
    expect(fit.tempo).toBeCloseTo(240);
    const s = { ...emptySession(), ...fit };
    expect(barTime(s, 2)).toBeCloseTo(3);
    expect(barTime(s, 3)).toBeCloseTo(5);
    expect(fit.tempoMap.at(-1)!.tempo).toBeCloseTo(160);
  });
  it("reads tap tempo", () => expect(tapTempo([0, 0.5, 1, 1.5, 2])).toBe(120));
});

import { beatsFromOnsets, grain, guidesFromBeats, stampClips } from "./capture";

describe("tempo from free playing", () => {
  it("follows a performance that speeds up", () => {
    const onsets: number[] = [];
    let t = 0.3,
      beat = 0.5;
    for (let i = 0; i < 32; i++) {
      onsets.push(t);
      t += beat;
      beat *= 0.99;
    }
    const beats = beatsFromOnsets(onsets, t);
    expect(beats.length).toBeGreaterThanOrEqual(30);
    expect(beats[10]).toBeCloseTo(onsets[10], 1);
    expect(guidesFromBeats(beats, 4).length).toBe(Math.ceil(beats.length / 4));
  });
  it("makes scrub grains and stamps copies", () => {
    expect(grain([new Float32Array(100).fill(1)], 100, 0.5, 0.1)[0][5]).toBeCloseTo(1, 1);
    const s = session([{ ...newClip("a1", src("a"), 1), length: 1 }]);
    const out = stampClips(s, ["a1"], 4, id);
    expect(out.session.tracks[0].clips.map((c) => c.start)).toEqual([1, 4]);
  });
});
