import { beforeEach, describe, expect, it } from "vitest";
import { captureSnapshot, changedSince, morphSnapshots, recallSnapshot } from "./mixSnapshots";
import { BUILTIN_STRIPS, BUILTIN_TEMPLATES, applyStripPreset, cleanTemplate, insertTemplate, readTemplates, templateOf, writeTemplates } from "./templates";
import { defaultEffect } from "./effects";
import { MASTER, emptySession, newTrack } from "./model";
import { parseSession } from "./validate";

let n = 0;
const id = () => "n" + ++n;
const mix = () => {
  const s = emptySession();
  const a = newTrack("a", "A", 0);
  a.inserts = [defaultEffect("filter", "f")];
  const bus = newTrack("bus", "Bus", 1, "bus");
  a.sends = [{ id: "s", target: "bus", level: 0.5, pre: false }];
  s.tracks = [a, bus];
  return s;
};

describe("mix snapshots", () => {
  it("recalls levels, pans, mutes, insert settings and sends, within the scope", () => {
    const s = mix();
    const snap = captureSnapshot(s, "x", "Verse");
    const moved = { ...s, master: { ...s.master, volume: 0.2 }, tracks: s.tracks.map((t) => (t.id === "a" ? { ...t, volume: 0.1, pan: 1, mute: true, inserts: [{ ...t.inserts[0], params: { ...t.inserts[0].params, cutoff: 200 } }], sends: [{ ...t.sends[0], level: 1.5 }] } : t)) };
    expect(changedSince(moved, snap)).toBe(2);
    const back = recallSnapshot(moved, snap);
    expect(back.tracks[0]).toMatchObject({ volume: s.tracks[0].volume, pan: 0, mute: false });
    expect(back.tracks[0].inserts[0].params.cutoff).toBe(s.tracks[0].inserts[0].params.cutoff);
    expect(back.tracks[0].sends[0].level).toBe(0.5);
    expect(back.master.volume).toBe(1);
    const levelsOnly = recallSnapshot(moved, snap, { levels: true, pans: false, mutes: false, inserts: false, sends: false });
    expect(levelsOnly.tracks[0]).toMatchObject({ volume: s.tracks[0].volume, pan: 1, mute: true });
    const safe = recallSnapshot(moved, snap, undefined, new Set(["a", MASTER]));
    expect(safe.tracks[0].volume).toBe(0.1);
    expect(safe.master.volume).toBe(0.2);
  });

  it("morphs between two snapshots, switching mutes halfway", () => {
    const s = mix();
    const a = captureSnapshot(s, "a", "A");
    const b = captureSnapshot({ ...s, tracks: s.tracks.map((t) => (t.id === "a" ? { ...t, volume: 1.5, mute: true } : t)) }, "b", "B");
    const quarter = morphSnapshots(s, a, b, 0.25);
    expect(quarter.tracks[0].volume).toBeCloseTo(0.7 + (1.5 - 0.7) * 0.25);
    expect(quarter.tracks[0].mute).toBe(false);
    expect(morphSnapshots(s, a, b, 0.75).tracks[0].mute).toBe(true);
  });

  it("survives a save and load", () => {
    const s = mix();
    s.snapshots = [captureSnapshot(s, "x", "Chorus")];
    const p = parseSession(JSON.parse(JSON.stringify(s)));
    expect(p.snapshots![0].strips.a.inserts[0].params.cutoff).toBe(s.tracks[0].inserts[0].params.cutoff);
    expect(p.snapshots![0].name).toBe("Chorus");
  });
});

describe("templates and channel strips", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    globalThis.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), key: () => null, length: 0 } as Storage;
  });

  it("saves a track with the busses it feeds, without clips, and adds it with fresh ids", () => {
    const s = mix();
    s.tracks[0].clips = [{ ...(s.tracks[0].clips[0] ?? {}), id: "c", sourceId: "z", name: "c", start: 0, offset: 0, length: 1, gain: 1, fadeIn: 0, fadeOut: 0, fadeInShape: "linear", fadeOutShape: "linear" }];
    const tpl = templateOf(s, ["a"], "Mine");
    expect(tpl.tracks.map((t) => t.id)).toEqual(["a", "bus"]);
    expect(tpl.tracks[0].clips).toEqual([]);
    writeTemplates([tpl]);
    const [loaded] = readTemplates();
    expect(loaded.tracks).toHaveLength(2);
    const { session, added } = insertTemplate(emptySession(), loaded, id);
    expect(added).toHaveLength(2);
    const [t, b] = session.tracks;
    expect(t.sends[0].target).toBe(b.id);
    expect(t.id).not.toBe("a");
  });

  it("keeps every built-in template valid, with routing and sidechains inside it", () => {
    for (const tpl of BUILTIN_TEMPLATES) {
      const clean = cleanTemplate(JSON.parse(JSON.stringify(tpl)))!;
      expect(clean.tracks.length, tpl.name).toBe(tpl.tracks.length);
      const { session } = insertTemplate(emptySession(), clean, id);
      const ids = new Set(session.tracks.map((x) => x.id));
      for (const x of session.tracks) {
        expect(x.output === MASTER || ids.has(x.output), tpl.name).toBe(true);
        for (const e of x.inserts) if (e.sidechain) expect(ids.has(e.sidechain)).toBe(true);
      }
    }
  });

  it("puts a channel strip on a track", () => {
    const t = applyStripPreset(newTrack("t", "T", 0), BUILTIN_STRIPS[0], id);
    expect(t.inserts.map((e) => e.type)).toEqual(["eq", "deesser", "compressor"]);
    expect(new Set(t.inserts.map((e) => e.id)).size).toBe(3);
  });
});
