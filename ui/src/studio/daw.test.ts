import { describe, expect, it } from "vitest";
import { thin, valueAt, writePass, shiftAutomation, automatableParams, muteShown } from "./automation";
import {
  clipsAt,
  copyClips,
  crossfade,
  deleteClips,
  duplicateClips,
  fadeGain,
  moveClips,
  pasteClips,
  pruneSources,
  splitClips,
  trimEnd,
  trimStart,
} from "./edit";
import { EFFECTS, EFFECT_TYPES, defaultEffect } from "./effects";
import { crc32, encodeFlac, encodeWav, zipFiles } from "./encode";
import { automationKey, clipKey, meterWindow, structureKey } from "./engine";
import { History } from "./history";
import { integratedLoudness, normalizeGain, samplePeak, truePeak } from "./loudness";
import {
  MASTER,
  allowedOutputs,
  audibleTracks,
  demoSession,
  emptySession,
  formatBars,
  gridSeconds,
  migrateLegacy,
  newClip,
  newTrack,
  sessionLength,
  snap,
} from "./model";
import type { Session, Source } from "./model";
import { packProject, unpackProject } from "./projectFile";
import { demoProject } from "./session";
import { parseSession } from "./validate";

let n = 0;
const id = () => "id" + ++n;

function twoClips(): Session {
  const s = emptySession();
  const src: Source = { id: "src", name: "Take", duration: 10 };
  s.sources = [src];
  const t = newTrack("t1", "Vox", 0);
  t.clips = [
    { ...newClip("a", src, 0), length: 4 },
    { ...newClip("b", src, 6), offset: 4, length: 3 },
  ];
  const t2 = newTrack("t2", "Gtr", 1);
  s.tracks = [t, t2];
  return s;
}

describe("session model", () => {
  it("migrates version 1 projects into one clip per track, keeping ids for stored audio", () => {
    const legacy = demoProject();
    legacy.tracks[0] = { ...legacy.tracks[0], start: 1, end: 3, offset: 5, volume: 1.2 };
    const s = migrateLegacy(legacy);
    expect(s.version).toBe(2);
    expect(s.sources.map((x) => x.id)).toEqual(["bass", "keys", "percussion"]);
    const c = s.tracks[0].clips[0];
    expect([c.start, c.offset, c.length, c.sourceId]).toEqual([5, 1, 2, "bass"]);
    expect(s.tracks[0].panMode).toBe("3d");
    expect(s.tracks[0].volume).toBe(1.2);
    expect(sessionLength(s)).toBe(12);
  });

  it("keeps a soloed track's busses open and lets mute win", () => {
    const s = demoSession();
    const solo = { ...s, tracks: s.tracks.map((t) => (t.id === "keys" ? { ...t, solo: true } : t)) };
    expect([...audibleTracks(solo)].sort()).toEqual(["demo-room", "keys"]);
    const muted = { ...solo, tracks: solo.tracks.map((t) => (t.id === "demo-room" ? { ...t, mute: true } : t)) };
    expect([...audibleTracks(muted)]).toEqual(["keys"]);
  });

  it("refuses routing that would feed a bus back into itself", () => {
    const s = emptySession();
    const a = newTrack("a", "A", 0, "bus"),
      b = newTrack("b", "B", 1, "bus");
    b.output = "a";
    s.tracks = [a, b, newTrack("t", "T", 2)];
    expect(allowedOutputs(s, "a")).toEqual([MASTER]);
    expect(allowedOutputs(s, "t")).toEqual([MASTER, "a", "b"]);
  });

  it("formats bars and snaps to the grid", () => {
    const s = { tempo: 120, meter: [4, 4] as [number, number] };
    expect(formatBars(s, 0)).toBe("1|1|000");
    expect(formatBars(s, 2.25)).toBe("2|1|480");
    expect(gridSeconds(s, "bar")).toBe(2);
    expect(snap(1.3, gridSeconds(s, "beat"))).toBe(1.5);
    expect(gridSeconds({ tempo: 120, meter: [6, 8] }, "beat")).toBe(0.25);
  });
});

describe("clip editing", () => {
  it("splits a clip into two that play the same audio", () => {
    const { session, created } = splitClips(twoClips(), ["a"], 1.5, id);
    const clips = session.tracks[0].clips;
    expect(created).toHaveLength(1);
    expect(clips.map((c) => [c.start, c.offset, c.length])).toEqual([
      [0, 0, 1.5],
      [1.5, 1.5, 2.5],
      [6, 4, 3],
    ]);
    expect(splitClips(twoClips(), ["a"], 4.5, id).created).toEqual([]);
    expect(clipsAt(twoClips(), ["t1"], 7)).toEqual(["b"]);
  });

  it("trims edges with the audio anchored to the timeline and within the source", () => {
    let s = trimStart(twoClips(), "b", 5);
    expect(s.tracks[0].clips[1]).toMatchObject({ start: 5, offset: 3, length: 4 });
    s = trimStart(s, "a", -3);
    expect(s.tracks[0].clips[0]).toMatchObject({ start: 0, offset: 0, length: 4 });
    s = trimEnd(s, "b", 100);
    expect(s.tracks[0].clips[1].length).toBe(7);
  });

  it("moves a group without squashing it and across tracks", () => {
    const s = moveClips(twoClips(), ["a", "b"], -3);
    expect(s.tracks[0].clips.map((c) => c.start)).toEqual([0, 6]);
    const down = moveClips(twoClips(), ["b"], 1, 1);
    expect(down.tracks[0].clips.map((c) => c.id)).toEqual(["a"]);
    expect(down.tracks[1].clips[0]).toMatchObject({ id: "b", start: 7 });
    expect(moveClips(twoClips(), ["b"], 0, 5).tracks[1].clips[0].id).toBe("b");
  });

  it("shuffle delete closes the gap and moves automation with it", () => {
    const base = twoClips();
    base.tracks[0].automation = [{ id: "l", param: "volume", show: true, points: [{ time: 1, value: 0.5 }, { time: 7, value: 1 }] }];
    const s = deleteClips(base, ["a"], true);
    expect(s.tracks[0].clips.map((c) => c.start)).toEqual([2]);
    expect(s.tracks[0].automation[0].points).toEqual([{ time: 3, value: 1 }]);
    expect(deleteClips(base, ["a"]).tracks[0].clips[0].start).toBe(6);
  });

  it("duplicates after the selection and pastes at a time, inserting in shuffle mode", () => {
    const { session, created } = duplicateClips(twoClips(), ["a"], id);
    expect(session.tracks[0].clips.find((c) => c.id === created[0])!.start).toBe(4);
    const board = copyClips(twoClips(), ["a", "b"])!;
    expect(board.span).toBe(9);
    const pasted = pasteClips(twoClips(), board, "t2", 20, id).session;
    expect(pasted.tracks[1].clips.map((c) => c.start)).toEqual([20, 26]);
    const shuffled = pasteClips(twoClips(), board, "t1", 5, id, true).session;
    expect(shuffled.tracks[0].clips.map((c) => c.start)).toEqual([0, 5, 11, 15]);
  });

  it("crossfades butting clips by extending both into the join", () => {
    const s = twoClips();
    s.tracks[0].clips[1] = { ...s.tracks[0].clips[1], start: 4 };
    const x = crossfade(s, ["a"], 0.5).tracks[0].clips;
    expect(x[0]).toMatchObject({ length: 4.25, fadeOut: 0.5 });
    expect(x[1]).toMatchObject({ start: 3.75, offset: 3.75, fadeIn: 0.5 });
    // Equal-power fades keep constant power across the join.
    const mid = 0.25;
    const g = fadeGain(x[0], x[0].length - 0.5 + mid) ** 2 + fadeGain(x[1], mid) ** 2;
    expect(g).toBeCloseTo(1, 5);
  });

  it("drops sources no clip uses", () => {
    const s = twoClips();
    s.sources.push({ id: "orphan", name: "x", duration: 1 });
    expect(pruneSources(s).sources.map((x) => x.id)).toEqual(["src"]);
  });
});

describe("automation", () => {
  const pts = [
    { time: 1, value: 0 },
    { time: 3, value: 1 },
  ];
  it("interpolates, holds at the ends and steps for switches", () => {
    expect(valueAt(pts, 0)).toBe(0);
    expect(valueAt(pts, 2)).toBe(0.5);
    expect(valueAt(pts, 9)).toBe(1);
    expect(valueAt(pts, 2, true)).toBe(0);
  });
  it("writes a pass over a range and keeps the shape around it", () => {
    const out = writePass([{ time: 0, value: 0.2 }, { time: 10, value: 0.2 }], 2, 4, [
      { time: 2, value: 0.9 },
      { time: 3, value: 0.9 },
      { time: 4, value: 0.5 },
    ]);
    expect(valueAt(out, 1)).toBeCloseTo(0.2, 2);
    expect(valueAt(out, 2.5)).toBeCloseTo(0.9, 5);
    expect(valueAt(out, 6)).toBeCloseTo(0.2, 2);
  });
  it("goes back to the old level after a Touch release past the lane's last point", () => {
    const lane = [{ time: 0, value: 0.2 }, { time: 1, value: 0.2 }];
    const recorded = [{ time: 2, value: 0.9 }, { time: 4, value: 0.9 }];
    // A pass that ran to the stop keeps its last level; a Touch release returns.
    expect(valueAt(writePass(lane, 2, 4, recorded), 6)).toBeCloseTo(0.9, 5);
    const touched = writePass(lane, 2, 4, recorded, false, true);
    expect(valueAt(touched, 3)).toBeCloseTo(0.9, 5);
    expect(valueAt(touched, 6)).toBeCloseTo(0.2, 5);
  });
  it("does not pile up edge points when passes repeat over the same range", () => {
    let lane = [{ time: 0, value: 0.2 }, { time: 10, value: 0.2 }];
    const recorded = [{ time: 2, value: 0.9 }, { time: 4, value: 0.9 }];
    lane = writePass(lane, 2, 4, recorded);
    const once = lane.length;
    for (let i = 0; i < 5; i++) lane = writePass(lane, 2, 4, recorded);
    expect(lane).toHaveLength(once);
    expect(valueAt(lane, 1)).toBeCloseTo(0.2, 2);
    expect(valueAt(lane, 6)).toBeCloseTo(0.2, 2);
  });
  it("thins collinear points and shifts lanes", () => {
    expect(thin([0, 1, 2, 3].map((t) => ({ time: t, value: t / 3 })))).toHaveLength(2);
    expect(shiftAutomation([{ id: "x", param: "pan", show: false, points: pts }], 2, 5)[0].points.map((p) => p.time)).toEqual([1, 8]);
  });
  it("lists every automatable control on a strip", () => {
    const t = newTrack("t", "T", 0);
    t.inserts = [defaultEffect("reverb", "fx")];
    const params = automatableParams(t).map((p) => p.param);
    expect(params).toContain("fx:fx:mix");
    expect(params).not.toContain("fx:fx:decay");
  });
});

describe("history and engine keys", () => {
  it("records one undo step per gesture", () => {
    const h = new History<number>();
    h.begin(1, "drag");
    h.begin(2, "drag");
    h.commit(5);
    expect(h.undo(5)?.doc).toBe(1);
    expect(h.redo(1)?.doc).toBe(5);
    h.begin(5, "noop");
    h.commit(5);
    expect(h.past).toHaveLength(1);
  });
  it("separates structural, clip and automation changes", () => {
    const s = demoSession();
    const louder = { ...s, tracks: s.tracks.map((t) => ({ ...t, volume: 1 })) };
    expect(structureKey(louder)).toBe(structureKey(s));
    expect(clipKey(louder)).toBe(clipKey(s));
    const moved = moveClips(s, ["bass-clip"], 1);
    expect(clipKey(moved)).not.toBe(clipKey(s));
    const fx = { ...s, master: { ...s.master, inserts: [defaultEffect("limiter", "lim")] } };
    expect(structureKey(fx)).not.toBe(structureKey(s));
    expect(automationKey({ ...s, tempo: 90 })).not.toBe(automationKey(s));
  });
  it("has defaults inside every parameter range", () => {
    for (const type of EFFECT_TYPES)
      for (const p of EFFECTS[type].params) expect(p.value >= p.min && p.value <= p.max).toBe(true);
  });
});

describe("files", () => {
  it("round-trips a version 2 project and rekeys imported sources", async () => {
    const s = twoClips();
    s.tracks[0].inserts = [defaultEffect("eq", "eq1")];
    s.tracks.push(newTrack("bus", "Verb", 2, "bus"));
    s.tracks[0].sends = [{ id: "snd", target: "bus", level: 0.3, pre: true }];
    s.markers = [{ id: "m", time: 2, name: "Verse" }];
    const file = packProject(s, new Map([["src", new Blob([new Uint8Array([1, 2, 3])])]]));
    const { session, assets } = await unpackProject(file);
    const src = session.sources[0].id;
    expect(src).not.toBe("src");
    expect(session.tracks[0].clips.every((c) => c.sourceId === src)).toBe(true);
    expect(session.tracks[0].sends[0]).toMatchObject({ target: "bus", pre: true });
    expect(session.markers[0].name).toBe("Verse");
    expect(new Uint8Array(await assets.get(src)!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    await expect(unpackProject(file.slice(0, -1))).rejects.toThrow("incomplete");
    await expect(unpackProject(new Blob([file, "extra"]))).rejects.toThrow("trailing");
  });

  it("opens version 1 project files", async () => {
    const legacy = demoProject();
    legacy.tracks.push({ ...legacy.tracks[0], id: "ext", voice: undefined, name: "Take", duration: 1.5, end: 1.5 });
    const manifest = new TextEncoder().encode(JSON.stringify({ version: 1, tracks: legacy.tracks, sizes: [0, 0, 0, 2] }));
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, manifest.length, true);
    const file = new Blob([new TextEncoder().encode("Audiotheca spatial project\n"), size, manifest, new Uint8Array([7, 9])]);
    const { session, assets } = await unpackProject(file);
    expect(session.tracks).toHaveLength(4);
    const ext = session.sources[3];
    expect(new Uint8Array(await assets.get(ext.id)!.arrayBuffer())).toEqual(new Uint8Array([7, 9]));
  });

  it("repairs hostile values when parsing", () => {
    const s = demoSession() as unknown as Record<string, unknown>;
    const raw = JSON.parse(JSON.stringify(s));
    raw.tempo = 9999;
    raw.tracks[0].volume = 50;
    raw.tracks[0].output = "nowhere";
    raw.tracks[0].inserts = [{ id: "x", type: "eq", bypass: false, params: { hpf: -5 } }];
    const p = parseSession(raw);
    expect(p.tempo).toBe(300);
    expect(p.tracks[0].volume).toBe(2);
    expect(p.tracks[0].output).toBe(MASTER);
    expect(p.tracks[0].inserts[0].params.hpf).toBe(20);
    expect(() => parseSession({ ...raw, tracks: [{ ...raw.tracks[0], inserts: [{ id: "y", type: "evil" }] }] })).toThrow();
  });

  it("writes 24-bit and float WAV headers", async () => {
    const wav24 = new DataView(await encodeWav([new Float32Array([1, -1])], 48000, 24).arrayBuffer());
    expect(wav24.getUint16(34, true)).toBe(24);
    expect(wav24.getUint8(44) | (wav24.getUint8(45) << 8) | (wav24.getInt8(46) << 16)).toBe(8388607);
    const f = new DataView(await encodeWav([new Float32Array([0.25]), new Float32Array([-2])], 44100, 32).arrayBuffer());
    expect(f.getUint16(20, true)).toBe(3);
    expect(f.getFloat32(58, true)).toBe(0.25);
    expect(f.getFloat32(62, true)).toBe(-2);
  });

  it("writes FLAC frames with a valid stream header", async () => {
    const data = new Float32Array(10000).map((_, i) => 0.5 * Math.sin(i / 10));
    const bytes = new Uint8Array(await encodeFlac([data, data], 44100, 16).arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("fLaC");
    expect(bytes.length).toBeLessThan(10000 * 4);
    // First frame sync code follows the 42-byte header.
    expect(bytes[42]).toBe(0xff);
    expect(bytes[43] & 0xfc).toBe(0xf8);
  });

  it("zips stems with correct checksums", async () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    const zip = new Uint8Array(await (await zipFiles([{ name: "a.wav", blob: new Blob(["hi"]) }])).arrayBuffer());
    expect(new DataView(zip.buffer).getUint32(0, true)).toBe(0x04034b50);
    expect(new DataView(zip.buffer).getUint32(zip.length - 22, true)).toBe(0x06054b50);
  });
});

describe("loudness", () => {
  const rate = 48000;
  const sine = (amp: number, seconds = 3) => new Float32Array(rate * seconds).map((_, i) => amp * Math.sin((2 * Math.PI * 997 * i) / rate));
  it("measures a -20 dBFS stereo sine near -20 LUFS", () => {
    const s = sine(0.1);
    expect(integratedLoudness([s, s], rate)).toBeCloseTo(-20, 0);
    expect(integratedLoudness([new Float32Array(rate), new Float32Array(rate)], rate)).toBe(-Infinity);
  });
  it("finds inter-sample peaks and caps LUFS normalisation at -1 dBTP", () => {
    const x = new Float32Array(400).map((_, i) => Math.sin((Math.PI / 2) * i + Math.PI / 4));
    expect(samplePeak([x])).toBeCloseTo(Math.SQRT1_2, 3);
    expect(truePeak([x])).toBeGreaterThan(0.9);
    const g = normalizeGain({ lufs: -30, peak: 0.5, truePeak: 0.5 }, { mode: "lufs", target: -14 });
    expect(0.5 * g).toBeCloseTo(10 ** (-1 / 20), 5);
    expect(normalizeGain({ lufs: -20, peak: 0.5, truePeak: 0.5 }, { mode: "peak", target: 0 })).toBe(2);
  });
});

describe("meter window", () => {
  it("spans more than one display frame at every sample rate", () => {
    for (const rate of [22050, 44100, 48000, 88200, 96000, 192000]) {
      const size = meterWindow(rate);
      expect(Number.isInteger(Math.log2(size))).toBe(true);
      expect(size / rate).toBeGreaterThanOrEqual(0.02);
      expect(size).toBeLessThanOrEqual(32768);
    }
    expect(meterWindow(48000)).toBe(1024);
  });
});

describe("clipKey reuse", () => {
  it("gives the same key for the same clips and a new key when a clip list is replaced", () => {
    const s = demoSession();
    const first = clipKey(s);
    const faderMove: Session = { ...s, tracks: s.tracks.map((t, i) => (i === 0 ? { ...t, volume: 0.25 } : t)) };
    expect(clipKey(faderMove)).toBe(first);
    const target = s.tracks.find((t) => t.clips.length > 0)!;
    const edited: Session = {
      ...s,
      tracks: s.tracks.map((t) => (t === target ? { ...t, clips: t.clips.map((c, i) => (i === 0 ? { ...c, start: c.start + 1 } : c)) } : t)),
    };
    expect(clipKey(edited)).not.toBe(first);
  });
});

describe("muteShown", () => {
  const strip = (mode: "read" | "touch" | "off", mute = false) => ({
    mute,
    automationMode: mode,
    automation: [{ id: "m", param: "mute", show: true, points: [{ time: 0, value: 0 }, { time: 2, value: 1 }, { time: 4, value: 0 }] }],
  });
  it("follows the mute lane at the playhead while the lane plays", () => {
    expect(muteShown(strip("read"), 1)).toBe(false);
    expect(muteShown(strip("read"), 3)).toBe(true);
    expect(muteShown(strip("read"), 5)).toBe(false);
  });
  it("shows the button itself when automation is off or a pass writes it", () => {
    expect(muteShown(strip("off", true), 3)).toBe(true);
    expect(muteShown(strip("off"), 3)).toBe(false);
    expect(muteShown(strip("touch", false), 3, true)).toBe(false);
    expect(muteShown({ ...strip("read", true), automation: [] }, 3)).toBe(true);
  });
});
