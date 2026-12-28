import { describe, expect, it } from "vitest";
import { blockTracks, expandBlocks, mergeLane } from "./blocks";
import { defaultEffect, EFFECTS, EFFECT_TYPES, IR_TYPES, PRESETS, SIDECHAIN_TYPES, WORKLET_TYPES } from "./effects";
import { automationKey, reaches, structureKey } from "./engine";
import { needsWorklets } from "./fxWorklets";
import { springAllpasses, vowelFormants, VOWELS } from "./dspMore";
import { emptySession, newTrack, usedSources } from "./model";
import type { Session } from "./model";
import { parseSession, remapSources } from "./validate";

function session(): Session {
  const s = emptySession();
  s.tracks = [newTrack("a", "Drums", 0), newTrack("b", "Bass", 1), newTrack("c", "Keys", 2), newTrack("bus", "Echo", 3, "bus")];
  return s;
}

describe("timeline blocks", () => {
  it("acts on the tracks above a block, or on chosen tracks", () => {
    const s = session();
    expect(blockTracks(s, { scope: "above", under: "b" }).map((t) => t.id)).toEqual(["a", "b"]);
    expect(blockTracks(s, { scope: "tracks", tracks: ["c", "a"] }).map((t) => t.id)).toEqual(["a", "c"]);
    expect(blockTracks(s, { scope: "above", under: "gone" })).toEqual([]);
  });

  it("expands an effect block into region inserts with a mix curve", () => {
    const s = session();
    s.blocks = { fx: [{ id: "fx1", scope: "above", under: "b", start: 2, end: 4, effect: defaultEffect("delay", "d"), mix: [{ time: 2, value: 0 }, { time: 4, value: 1 }] }], automation: [], sends: [] };
    const x = expandBlocks(s);
    expect(x.tracks[0].inserts.map((e) => e.id)).toEqual(["fx1@a"]);
    expect(x.tracks[1].inserts[0].regions).toEqual([{ start: 2, end: 4 }]);
    expect(x.tracks[2].inserts).toEqual([]);
    const lane = x.tracks[0].automation.find((l) => l.param === "fx:fx1@a:mix")!;
    expect(lane.points[0].value).toBeCloseTo(s.blocks.fx[0].effect.params.mix);
    expect(lane.points.some((p) => p.time === 4 && p.value === 1)).toBe(true);
    // The original session is left alone and the expansion is cached.
    expect(s.tracks[0].inserts).toEqual([]);
    expect(expandBlocks(s)).toBe(x);
    expect(structureKey(s)).not.toBe(structureKey(session()));
  });

  it("merges a multi-track automation block into each lane, holding the old value outside", () => {
    const s = session();
    s.tracks[0].automation = [{ id: "l", param: "volume", show: true, points: [{ time: 0, value: 0.5 }, { time: 10, value: 0.5 }] }];
    s.blocks = { fx: [], sends: [], automation: [{ id: "m", scope: "tracks", tracks: ["a", "c"], start: 4, end: 6, param: "volume", points: [{ time: 4, value: 0 }, { time: 6, value: 1 }] }] };
    const x = expandBlocks(s);
    const a = x.tracks[0].automation[0].points;
    expect(a[0]).toEqual({ time: 0, value: 0.5 });
    expect(a.find((p) => p.time === 4)!.value).toBe(0);
    expect(a.find((p) => p.time > 6)!.value).toBeCloseTo(0.5);
    const c = x.tracks[2].automation.find((l) => l.param === "volume")!.points;
    expect(c[0].value).toBeCloseTo(s.tracks[2].volume);
    expect(x.tracks[1].automation).toEqual([]);
    expect(automationKey(s)).not.toBe(automationKey({ ...s, blocks: undefined }));
  });

  it("plays a reversed automation block backwards", () => {
    const s = session();
    s.blocks = { fx: [], sends: [], automation: [{ id: "m", scope: "tracks", tracks: ["a"], start: 0, end: 2, param: "pan", reverse: true, points: [{ time: 0, value: -1 }, { time: 2, value: 1 }] }] };
    const pts = expandBlocks(s).tracks[0].automation[0].points;
    expect(pts.find((p) => p.time === 0)!.value).toBe(1);
    expect(pts.find((p) => p.time === 2)!.value).toBe(-1);
  });

  it("moves an effect parameter on every insert of that type", () => {
    const s = session();
    s.tracks[0].inserts = [{ ...defaultEffect("filter", "f1") }];
    s.tracks[1].inserts = [{ ...defaultEffect("filter", "f2") }, { ...defaultEffect("filter", "f3") }];
    s.blocks = { fx: [], sends: [], automation: [{ id: "m", scope: "above", under: "c", start: 1, end: 3, param: "fx:filter:cutoff", points: [{ time: 1, value: 200 }, { time: 3, value: 5000 }] }] };
    const x = expandBlocks(s);
    expect(x.tracks[0].automation.map((l) => l.param)).toEqual(["fx:f1:cutoff"]);
    expect(x.tracks[1].automation.map((l) => l.param)).toEqual(["fx:f2:cutoff", "fx:f3:cutoff"]);
    expect(x.tracks[2].automation).toEqual([]);
  });

  it("turns send blocks into timed sends, delayed, reversed or looping", () => {
    const s = session();
    s.blocks = {
      fx: [],
      automation: [],
      sends: [
        { id: "s1", scope: "tracks", tracks: ["a"], start: 1, end: 2, target: "bus", level: 0.8, pre: false, offset: 0.5 },
        { id: "s2", scope: "tracks", tracks: ["b"], start: 1, end: 2, target: "bus", level: 1, pre: false, offset: -0.3 },
        { id: "s3", scope: "tracks", tracks: ["bus"], start: 0, end: 8, target: "bus", level: 0.6, pre: false, offset: 0.25 },
        { id: "s4", scope: "tracks", tracks: ["bus"], start: 0, end: 8, target: "bus", level: 0.6, pre: false, offset: 0 },
      ],
    };
    const x = expandBlocks(s);
    expect(x.tracks[0].sends[0]).toMatchObject({ target: "bus", delay: 0.5, regions: [{ start: 1, end: 2 }] });
    expect(x.tracks[1].sends[0]).toMatchObject({ reverse: 0.3 });
    // A delayed send into its own bus is a feedback loop; an undelayed one is dropped.
    expect(x.tracks[3].sends.map((y) => y.id)).toEqual(["s3@bus"]);
    expect(needsWorklets(s)).toBe(true);
  });

  it("keeps the old value before and after a merged span", () => {
    const merged = mergeLane([{ time: 0, value: 0 }, { time: 10, value: 1 }], 0, [{ time: 5, value: 0.2 }], 4, 6, false);
    expect(merged.find((p) => p.time === 4)!.value).toBe(0.2);
    expect(merged[merged.length - 1]).toEqual({ time: 10, value: 1 });
    expect(merged.find((p) => p.time > 6 && p.time < 7)!.value).toBeCloseTo(0.6, 2);
  });
});

describe("routing loops", () => {
  it("finds paths through outputs, undelayed sends and sidechain keys", () => {
    const s = session();
    s.tracks[0].output = "bus";
    expect(reaches(s, "a", "bus")).toBe(true);
    expect(reaches(s, "bus", "a")).toBe(false);
    s.tracks[3].sends = [{ id: "x", target: "bus", level: 1, pre: false, delay: 0.2 }];
    expect(reaches(s, "bus", "a")).toBe(false);
    s.tracks[1].inserts = [{ ...defaultEffect("compressor", "k"), sidechain: "a" }];
    expect(reaches(s, "a", "b")).toBe(true);
  });
});

describe("validation", () => {
  it("keeps sidechains, impulse responses, regions, timed sends and blocks", () => {
    const s = session();
    s.sources = [{ id: "ir1", name: "Hall IR", duration: 2 }];
    s.tracks[1].inserts = [{ ...defaultEffect("compressor", "c"), sidechain: "a" }, { ...defaultEffect("convolver", "v"), ir: "ir1", regions: [{ start: 3, end: 1 }, { start: 1, end: 2 }] }];
    s.tracks[0].sends = [{ id: "s", target: "bus", level: 1, pre: false, delay: 0.3, regions: [{ start: 0, end: 1 }] }];
    s.tracks[3].sends = [{ id: "fb", target: "bus", level: 0.5, pre: false, delay: 0.25 }];
    s.blocks = {
      fx: [{ id: "f", scope: "above", under: "c", start: 1, end: 3, effect: defaultEffect("spring", "e"), mix: [{ time: 1, value: 2 }] }],
      automation: [{ id: "m", scope: "tracks", tracks: ["a", "zz"], start: 0, end: 2, param: "fx:filter:cutoff", points: [{ time: 1, value: 1e9 }], reverse: true }],
      sends: [{ id: "x", scope: "tracks", tracks: ["a"], start: 0, end: 1, target: "a", level: 1, pre: false, offset: 0 }],
    };
    const p = parseSession(JSON.parse(JSON.stringify(s)));
    expect(p.tracks[1].inserts[0].sidechain).toBe("a");
    expect(p.tracks[1].inserts[1].ir).toBe("ir1");
    expect(p.tracks[1].inserts[1].regions).toEqual([{ start: 1, end: 2 }]);
    expect(p.tracks[0].sends[0]).toMatchObject({ delay: 0.3, regions: [{ start: 0, end: 1 }] });
    expect(p.tracks[3].sends.map((x) => x.id)).toEqual(["fb"]);
    expect(p.blocks!.fx[0].mix).toEqual([{ time: 1, value: 1 }]);
    expect(p.blocks!.automation[0].tracks).toEqual(["a"]);
    expect(p.blocks!.automation[0].points[0].value).toBe(EFFECTS.filter.params.find((x) => x.key === "cutoff")!.max);
    expect(p.blocks!.automation[0].reverse).toBe(true);
    // A send block must target a bus.
    expect(p.blocks!.sends).toEqual([]);
    expect(usedSources(p).has("ir1")).toBe(true);
    const { session: r, map } = remapSources(p, () => "fresh");
    expect(r.tracks[1].inserts[1].ir).toBe(map.get("ir1"));
  });

  it("drops a sidechain on an effect that has no key input", () => {
    const s = session();
    s.tracks[0].inserts = [{ ...defaultEffect("eq", "e"), sidechain: "b", ir: "x" }];
    const e = parseSession(JSON.parse(JSON.stringify(s))).tracks[0].inserts[0];
    expect(e.sidechain).toBeUndefined();
    expect(e.ir).toBeUndefined();
  });
});

describe("new effect catalog", () => {
  it("gives every effect in a special group a catalog entry and presets", () => {
    for (const t of [...SIDECHAIN_TYPES, ...IR_TYPES, ...WORKLET_TYPES]) {
      expect(EFFECT_TYPES).toContain(t);
      expect(PRESETS[t].length).toBeGreaterThan(0);
    }
    for (const t of ["grainhold", "vowel", "disperser", "cyclebend", "spring"] as const) expect(PRESETS[t].length).toBeGreaterThanOrEqual(3);
  });

  it("morphs vowel formants between neighbours", () => {
    expect(vowelFormants(0)).toEqual(VOWELS[0]);
    expect(vowelFormants(4)[0][0]).toBeCloseTo(VOWELS[4][0][0]);
    const mid = vowelFormants(0.5)[0][0];
    expect(mid).toBeGreaterThan(VOWELS[1][0][0]);
    expect(mid).toBeLessThan(VOWELS[0][0][0]);
  });

  it("spreads spring allpasses around the chirp", () => {
    const f = springAllpasses(2000);
    expect(f).toHaveLength(12);
    expect(f[0]).toBeLessThan(2000);
    expect(f[11]).toBeGreaterThan(2000);
  });
});

describe("modulators", () => {
  it("draws each LFO shape over one cycle", async () => {
    const { shapeAt, modRate, randomSteps } = await import("./modulators");
    expect(shapeAt("sine", 0.25)).toBeCloseTo(1);
    expect(shapeAt("triangle", 0.75)).toBeCloseTo(-1);
    expect(shapeAt("square", 0.6)).toBe(-1);
    expect(shapeAt("ramp", 0.75)).toBeCloseTo(0.5);
    expect(shapeAt("sawtooth", 0.75)).toBeCloseTo(-0.5);
    expect(modRate({ rate: 3, sync: 0 }, 120)).toBe(3);
    expect(modRate({ rate: 3, sync: 1 }, 120)).toBe(2);
    expect(randomSteps(8, "a")).toEqual(randomSteps(8, "a"));
    expect(randomSteps(8, "a")).not.toEqual(randomSteps(8, "b"));
    for (const v of randomSteps(64, "x")) expect(Math.abs(v)).toBeLessThanOrEqual(1);
  });

  it("validates modulators and drops targets on missing tracks", async () => {
    const { newModulator } = await import("./modulators");
    const s = session();
    const m = newModulator("m1", "envelope", 0);
    m.source = "a";
    m.targets = [{ strip: "b", param: "volume", depth: 3 }, { strip: "gone", param: "pan", depth: 0.5 }, { strip: "b", param: "mute", depth: 1 }];
    s.modulators = [m, { ...newModulator("m2", "lfo", 1), shape: "weird" as never, sync: 3 }];
    const p = parseSession(JSON.parse(JSON.stringify(s)));
    expect(p.modulators![0].targets).toEqual([{ strip: "b", param: "volume", depth: 1 }]);
    expect(p.modulators![0].source).toBe("a");
    expect(p.modulators![1].shape).toBe("sine");
    expect(p.modulators![1].sync).toBe(0);
    expect(structureKey(p)).not.toBe(structureKey({ ...p, modulators: undefined }));
  });
});
