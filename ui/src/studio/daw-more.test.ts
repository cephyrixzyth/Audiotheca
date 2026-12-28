import { describe, expect, it } from "vitest";
import { clearRange, compRange, landRecording, passesFromRecording, promoteTake, usedRanges } from "./comp";
import { copyClips, moveClips, pasteClips, pruneSources, splitClips, trimEnd } from "./edit";
import { automatableParams } from "./automation";
import { clampInstrument, instrumentFromPreset, noteName, releaseTime } from "./instrument";
import { clipNotes, newMidiClip, parseMidiFile, quantize, transpose, writeMidiFile } from "./midi";
import { decodeMessage, NoteCapture } from "./midiInput";
import { MASTER, emptySession, mapStripAutomation, newClip, newTrack, normalizeClip, stripOf, usedSources } from "./model";
import type { Clip, Note, Session, Source } from "./model";
import { packProject, unpackProject } from "./projectFile";
import { resample, stretchAudio, wsola } from "./stretch";
import { parseSession, remapSources } from "./validate";

let n = 0;
const id = () => "id" + ++n;
const src = (sid: string, duration = 10): Source => ({ id: sid, name: sid, duration });

function sessionWith(...clips: Clip[]): Session {
  const s = emptySession();
  s.sources = [src("a"), src("b")];
  const t = newTrack("t", "Vox", 0);
  t.clips = clips;
  s.tracks = [t];
  return s;
}

/* ---------------- MIDI ---------------- */

describe("MIDI clips", () => {
  const notes: Note[] = [
    { pitch: 60, velocity: 0.8, time: 0, length: 0.5 },
    { pitch: 64, velocity: 0.5, time: 0.52, length: 0.4 },
    { pitch: 67, velocity: 1, time: 1.9, length: 1 },
  ];

  it("plays only the notes inside the clip window, in timeline time", () => {
    const c = { ...newMidiClip("m", 10, 1.3), notes, offset: 0.5 };
    const played = clipNotes(c);
    expect(played.map((x) => x.pitch)).toEqual([64]);
    expect(played[0].start).toBeCloseTo(10.02);
  });

  it("clips notes that run past the clip end", () => {
    const c = { ...newMidiClip("m", 0, 2.2), notes };
    const last = clipNotes(c).find((x) => x.pitch === 67)!;
    expect(last.length).toBeCloseTo(0.3);
  });

  it("quantizes and transposes", () => {
    const q = quantize(notes, 0.25);
    expect(q.map((x) => x.time)).toEqual([0, 0.5, 2]);
    expect(quantize(notes, 0.25, 0.5)[1].time).toBeCloseTo(0.51);
    expect(transpose(notes, 12).map((x) => x.pitch)).toEqual([72, 76, 79]);
    expect(transpose([{ ...notes[0], pitch: 120 }], 12)[0].pitch).toBe(127);
  });

  it("splits and trims like audio, and can grow past its notes", () => {
    const s = emptySession();
    const t = newTrack("m", "Keys", 0, "midi");
    t.clips = [{ ...newMidiClip("c", 0, 4), notes }];
    s.tracks = [t];
    const { session: split, created } = splitClips(s, ["c"], 1, id);
    const [left, right] = split.tracks[0].clips;
    expect(created).toHaveLength(1);
    expect(left.length).toBeCloseTo(1);
    expect(right.offset).toBeCloseTo(1);
    expect(clipNotes(right).map((x) => x.pitch)).toEqual([67]);
    const grown = trimEnd(s, "c", 30).tracks[0].clips[0];
    expect(grown.length).toBeCloseTo(30);
  });

  it("round-trips through a Standard MIDI File", () => {
    const bytes = writeMidiFile(notes, 120, [4, 4], "Riff");
    const file = parseMidiFile(bytes);
    expect(file.tempo).toBeCloseTo(120);
    expect(file.meter).toEqual([4, 4]);
    expect(file.tracks).toHaveLength(1);
    const back = file.tracks[0].notes;
    expect(back.map((x) => x.pitch)).toEqual([60, 64, 67]);
    back.forEach((x, i) => {
      expect(x.time).toBeCloseTo(notes[i].time, 2);
      expect(x.length).toBeCloseTo(notes[i].length, 2);
      expect(x.velocity).toBeCloseTo(notes[i].velocity, 1);
    });
    expect(file.tracks[0].name).toBe("Riff");
  });

  it("reads a tempo change and drum channel from a format 1 file", () => {
    // Track 0: tempo 120 then 60 at beat 1. Track 1: channel 10 kick on beats 0 and 2.
    const vlq = (v: number) => (v < 128 ? [v] : [0x80 | (v >> 7), v & 0x7f]);
    const chunk = (body: number[]) => [0x4d, 0x54, 0x72, 0x6b, 0, 0, (body.length >> 8) & 0xff, body.length & 0xff, ...body];
    const tempo0 = [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, ...vlq(480), 0xff, 0x51, 3, 0x0f, 0x42, 0x40, 0, 0xff, 0x2f, 0];
    const drums = [0, 0x99, 36, 100, ...vlq(240), 0x89, 36, 0, ...vlq(720), 0x99, 36, 100, ...vlq(240), 0x89, 36, 0, 0, 0xff, 0x2f, 0];
    const bytes = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 2, 0x01, 0xe0, ...chunk(tempo0), ...chunk(drums)]);
    const file = parseMidiFile(bytes);
    expect(file.tracks).toHaveLength(1);
    expect(file.tracks[0].drums).toBe(true);
    const [a, b] = file.tracks[0].notes;
    expect(a.time).toBeCloseTo(0);
    expect(a.length).toBeCloseTo(0.25);
    // Beat 2 = 0.5 s at 120 BPM, then one beat at 60 BPM = 1 s.
    expect(b.time).toBeCloseTo(1.5);
  });

  it("rejects files that are not MIDI", () => {
    expect(() => parseMidiFile(new TextEncoder().encode("RIFF....WAVE"))).toThrow(/not a MIDI file/);
    expect(() => parseMidiFile(new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6]))).toThrow();
  });

  it("decodes keyboard messages and captures notes against the timeline", () => {
    expect(decodeMessage([0x90, 60, 127])).toEqual({ on: true, pitch: 60, velocity: 1, channel: 0 });
    expect(decodeMessage([0x93, 60, 127])?.channel).toBe(3);
    expect(decodeMessage([0x90, 60, 0])?.on).toBe(false);
    expect(decodeMessage([0x80, 60, 40])?.on).toBe(false);
    expect(decodeMessage([0xb0, 7, 100])).toBeNull();
    const cap = new NoteCapture();
    cap.event({ on: true, pitch: 60, velocity: 0.5 }, 1);
    cap.event({ on: true, pitch: 64, velocity: 0.7 }, 1.2);
    cap.event({ on: false, pitch: 60, velocity: 0 }, 1.5);
    const notes = cap.close(2);
    expect(notes).toEqual([
      { pitch: 60, velocity: 0.5, time: 1, length: 0.5 },
      { pitch: 64, velocity: 0.7, time: 1.2, length: 0.8 },
    ]);
  });

  it("keeps MIDI and audio clips on tracks of their own kind", () => {
    const s = emptySession();
    s.sources = [src("a")];
    const audio = newTrack("au", "Audio", 0);
    audio.clips = [newClip("ac", s.sources[0], 0)];
    const midi = newTrack("mi", "Keys", 1, "midi");
    midi.clips = [newMidiClip("mc", 0, 2)];
    const midi2 = newTrack("mi2", "Bass", 2, "midi");
    s.tracks = [audio, midi, midi2];
    // A MIDI clip dragged down one row lands on the next MIDI track.
    const moved = moveClips(s, ["mc"], 0, 1);
    expect(moved.tracks[2].clips.map((c) => c.id)).toEqual(["mc"]);
    // An audio clip cannot be dragged onto a MIDI track.
    expect(moveClips(s, ["ac"], 0, 1).tracks[0].clips).toHaveLength(1);
    // Pasting a MIDI clip on an audio track does nothing.
    const board = copyClips(s, ["mc"])!;
    expect(pasteClips(s, board, "au", 4, id).created).toHaveLength(0);
    expect(pasteClips(s, board, "mi2", 4, id).created).toHaveLength(1);
  });

  it("validates instruments and names notes", () => {
    const inst = clampInstrument({ type: "synth", preset: "x", params: { cutoff: 1e9, wave: 2 } });
    expect(inst.params.cutoff).toBe(18000);
    expect(inst.params.attack).toBeGreaterThan(0);
    expect(clampInstrument(undefined).type).toBe("synth");
    expect(instrumentFromPreset("Drum kit").type).toBe("drums");
    expect(releaseTime(instrumentFromPreset("Warm pad"))).toBeGreaterThan(1);
    expect(noteName(60)).toBe("C4");
    expect(noteName(69)).toBe("A4");
  });
});

/* ---------------- Time and pitch ---------------- */

function sine(freq: number, seconds: number, rate = 22050) {
  const d = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < d.length; i++) d[i] = Math.sin((2 * Math.PI * freq * i) / rate) * 0.5;
  return d;
}
/** Frequency estimate from zero crossings in the middle of a signal. */
function pitchOf(d: Float32Array, rate = 22050) {
  const a = Math.floor(d.length * 0.2),
    b = Math.floor(d.length * 0.8);
  let crossings = 0;
  for (let i = a + 1; i < b; i++) if (d[i - 1] < 0 && d[i] >= 0) crossings++;
  return crossings / ((b - a) / rate);
}

describe("time-stretch and pitch-shift", () => {
  it("changes length but keeps pitch", () => {
    const input = sine(440, 1);
    const [slow] = stretchAudio([input], 22050, { speed: 0.5, semitones: 0 });
    expect(slow.length).toBe(input.length * 2);
    expect(pitchOf(slow)).toBeGreaterThan(425);
    expect(pitchOf(slow)).toBeLessThan(455);
    const [fast] = stretchAudio([input], 22050, { speed: 1.5, semitones: 0 });
    expect(fast.length).toBe(Math.round(input.length / 1.5));
    expect(Math.abs(pitchOf(fast) - 440)).toBeLessThan(15);
  });

  it("changes pitch but keeps length", () => {
    const input = sine(440, 1);
    const [up] = stretchAudio([input], 22050, { speed: 1, semitones: 12 });
    expect(up.length).toBe(input.length);
    expect(Math.abs(pitchOf(up) - 880)).toBeLessThan(30);
    const [down] = stretchAudio([input], 22050, { speed: 1, semitones: -7 });
    expect(Math.abs(pitchOf(down) - 440 * 2 ** (-7 / 12))).toBeLessThan(15);
  });

  it("keeps the level steady and stereo channels aligned", () => {
    const l = sine(300, 0.6),
      r = sine(300, 0.6);
    const [a, b] = wsola([l, r], 22050, 1.3);
    let diff = 0,
      peak = 0;
    for (let i = 0; i < a.length; i++) {
      diff = Math.max(diff, Math.abs(a[i] - b[i]));
      if (i > a.length * 0.1 && i < a.length * 0.9) peak = Math.max(peak, Math.abs(a[i]));
    }
    expect(diff).toBe(0);
    expect(peak).toBeGreaterThan(0.4);
    expect(peak).toBeLessThan(0.6);
  });

  it("resamples smoothly", () => {
    const up = resample(new Float32Array([0, 1, 0, -1]), 8);
    expect(up).toHaveLength(8);
    expect(up[0]).toBeCloseTo(0);
    expect(Math.max(...up)).toBeLessThanOrEqual(1.2);
  });
});

/* ---------------- Comping ---------------- */

describe("comping", () => {
  const clip = (cid: string, sourceId: string, start: number, length: number, offset = 0): Clip => ({
    ...newClip(cid, src(sourceId), start),
    offset,
    length,
  });

  it("clears a range, splitting straddling clips", () => {
    const out = clearRange([clip("x", "a", 0, 4)], 1, 2, id);
    expect(out.map((c) => [c.start, c.length, c.offset])).toEqual([
      [0, 1, 0],
      [2, 2, 2],
    ]);
  });

  it("swipes a take range into the comp with short edge fades", () => {
    let s = sessionWith(clip("comp", "a", 0, 4));
    s = { ...s, tracks: [{ ...s.tracks[0], takes: [{ id: "k1", name: "Take 1", clips: [clip("t1", "b", 0, 4)] }] }] };
    const next = compRange(s, "t", "k1", 1, 2, id);
    const clips = next.tracks[0].clips;
    expect(clips.map((c) => c.sourceId)).toEqual(["a", "b", "a"]);
    const piece = clips[1];
    expect(piece.start).toBeCloseTo(1);
    expect(piece.offset).toBeCloseTo(1);
    expect(piece.length).toBeCloseTo(1);
    expect(piece.fadeIn).toBeGreaterThan(0);
    expect(clips[0].fadeOut).toBeGreaterThan(0);
    expect(usedRanges(next.tracks[0], s.tracks[0].takes![0].clips[0])).toEqual([[1, 2]]);
    // A whole take replaces the comp over its span.
    const all = promoteTake(next, "t", "k1", id).tracks[0].clips;
    expect(all.every((c) => c.sourceId === "b")).toBe(true);
  });

  it("splits a loop recording into one take per pass", () => {
    const rec = { ...newClip("r", src("rec", 30), 1), offset: 0.2, length: 9 };
    const passes = passesFromRecording(rec, { start: 2, end: 5 }, id);
    // 1→5 (4 s), then 2→5 three times for the remaining 5 s: 3 s and 2 s.
    expect(passes.map((p) => [p.start, p.length, p.offset])).toEqual([
      [1, 4, 0.2],
      [2, 3, 4.2],
      [2, 2, 7.2],
    ]);
  });

  it("lands a recording as takes, keeping what the comp had", () => {
    const s = { ...sessionWith(clip("old", "a", 0, 6)), sources: [src("a"), src("rec", 20)] };
    const rec = { ...newClip("r", src("rec", 20), 2), length: 9 };
    const { session, comp } = landRecording(s, "t", rec, { start: 2, end: 5 }, id, (k) => "Take " + k);
    const t = session.tracks[0];
    expect(t.takes!.map((k) => k.name)).toEqual(["Original", "Take 2", "Take 3", "Take 4"]);
    expect(t.showTakes).toBe(true);
    // The last full pass is the comp between 2 and 5; the old clip remains around it.
    const placed = t.clips.find((c) => c.id === comp[0])!;
    expect(placed.sourceId).toBe("rec");
    expect(placed.offset).toBeCloseTo(6);
    expect(t.clips.filter((c) => c.sourceId === "a").map((c) => [c.start, c.length])).toEqual([
      [0, 2],
      [5, 1],
    ]);
  });

  it("a single pass onto an empty track creates no take lanes", () => {
    const s = { ...sessionWith(), sources: [src("rec", 20)] };
    const { session } = landRecording(s, "t", newClip("r", src("rec", 20), 0), null, id, (k) => "Take " + k);
    expect(session.tracks[0].takes ?? []).toHaveLength(0);
    expect(session.tracks[0].clips).toHaveLength(1);
  });

  it("keeps sources used only by takes, the video or a stretch", () => {
    const s = sessionWith(clip("c", "b", 0, 2));
    s.sources = [src("a"), src("b"), src("gone"), { ...src("v"), kind: "video" }, { ...src("st"), origin: { from: "a", speed: 0.5, semitones: 0 } }];
    s.tracks[0].takes = [{ id: "k", name: "Take", clips: [clip("tk", "st", 0, 1)] }];
    s.video = { sourceId: "v", start: 0 };
    expect([...usedSources(s)].sort()).toEqual(["a", "b", "st", "v"]);
    expect(pruneSources(s).sources.map((x) => x.id)).toEqual(["a", "b", "v", "st"]);
  });
});

/* ---------------- Master automation and files ---------------- */

describe("master strip and portable files", () => {
  it("edits master automation like a track's", () => {
    const s = sessionWith();
    const next = mapStripAutomation(s, MASTER, (m) => ({ ...m, automationMode: "touch", automation: [{ id: "l", param: "volume", points: [{ time: 1, value: 0.5 }], show: true }] }));
    expect(next.master.automationMode).toBe("touch");
    expect(stripOf(next, MASTER)!.automation[0].points).toHaveLength(1);
    expect(automatableParams(stripOf(next, MASTER)!, next, true).map((p) => p.param)).toEqual(["volume", "shared:pitch", "shared:tone"]);
  });

  it("validates MIDI tracks, takes, stretched sources and the video", () => {
    const s = emptySession();
    s.sources = [src("a"), { id: "s", name: "slow", duration: 20, origin: { from: "a", speed: 0.5, semitones: 2 } }, { id: "v", name: "film.mp4", duration: 30, kind: "video" }];
    const midi = newTrack("m", "Keys", 0, "midi");
    midi.instrument = instrumentFromPreset("Pluck");
    midi.clips = [{ ...newMidiClip("mc", 1, 4), notes: [{ pitch: 200, velocity: 3, time: 0, length: 1 }] }];
    const audio = newTrack("au", "Vox", 1);
    audio.clips = [newClip("c", s.sources[1], 0)];
    audio.takes = [{ id: "k", name: "Take 1", clips: [newClip("kc", s.sources[0], 0)] }];
    audio.showTakes = true;
    s.tracks = [midi, audio];
    s.video = { sourceId: "v", start: 2 };
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.tracks[0].kind).toBe("midi");
    expect(back.tracks[0].instrument!.preset).toBe("Pluck");
    expect(back.tracks[0].clips[0].notes![0]).toMatchObject({ pitch: 127, velocity: 1 });
    expect(back.tracks[1].takes![0].clips).toHaveLength(1);
    expect(back.sources[1].origin).toEqual({ from: "a", speed: 0.5, semitones: 2 });
    expect(back.video).toEqual({ sourceId: "v", start: 2 });
    // A clip may not point at the video, and the video must be a video.
    const bad = JSON.parse(JSON.stringify(s));
    bad.tracks[1].clips[0].sourceId = "v";
    expect(() => parseSession(bad)).toThrow(/video/);
    const bad2 = JSON.parse(JSON.stringify(s));
    bad2.video.sourceId = "a";
    expect(() => parseSession(bad2)).toThrow(/video/);
    // Fresh ids keep every reference intact.
    let k = 0;
    const { session: remapped } = remapSources(back, () => "fresh" + ++k);
    const ids = new Set(remapped.sources.map((x) => x.id));
    expect(ids.has(remapped.video!.sourceId)).toBe(true);
    expect(ids.has(remapped.sources[1].origin!.from)).toBe(true);
    expect(ids.has(remapped.tracks[1].takes![0].clips[0].sourceId)).toBe(true);
    expect(remapped.tracks[0].clips[0].sourceId).toBe("");
  });

  it("packs MIDI, takes and video into a portable file", async () => {
    const s = emptySession();
    s.sources = [src("a", 1), { id: "v", name: "film.webm", duration: 3, kind: "video" }];
    const midi = newTrack("m", "Keys", 0, "midi");
    midi.clips = [{ ...newMidiClip("mc", 0, 2), notes: [{ pitch: 60, velocity: 0.5, time: 0, length: 1 }] }];
    const audio = newTrack("au", "Vox", 1);
    audio.takes = [{ id: "k", name: "Take 1", clips: [newClip("kc", s.sources[0], 0)] }];
    s.tracks = [midi, audio];
    s.video = { sourceId: "v", start: 0 };
    const assets = new Map<string, Blob>([
      ["a", new Blob([new Uint8Array(10)])],
      ["v", new Blob([new Uint8Array(20)])],
    ]);
    const { session, assets: back } = await unpackProject(packProject(s, assets));
    expect(session.tracks[0].clips[0].notes).toHaveLength(1);
    expect(session.tracks[1].takes).toHaveLength(1);
    expect(back.get(session.video!.sourceId)!.size).toBe(20);
    expect(back.get(session.tracks[1].takes![0].clips[0].sourceId)!.size).toBe(10);
  });

  it("MIDI clips are not bound by a source length", () => {
    const c = normalizeClip({ ...newMidiClip("m", 0, 100), offset: 50 });
    expect(c.length).toBe(100);
    expect(c.offset).toBe(50);
  });
});
