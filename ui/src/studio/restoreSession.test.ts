import { describe, expect, it } from "vitest";
import { emptySession, newClip, newTrack, usedSources } from "./model";
import type { Source } from "./model";
import { parseSession, remapSources } from "./validate";
import { defaultRepair } from "./restore";
import { defaultSfx } from "./sfx";
import { BUILTIN_RACKS, EFFECTS, EFFECT_TYPES, PRESETS, cleanRack } from "./effects";

describe("restored and generated sources in sessions", () => {
  it("keep their chain and recipe through a save, and keep the original", () => {
    const a: Source = { id: "a", name: "take", duration: 2 };
    const steps = [defaultRepair("declick", "s1"), defaultRepair("spectral", "s2", { region: { start: 0.1, end: 0.4, low: 900, high: 1800 } }), { ...defaultRepair("denoise", "s3"), learn: [0, 0.5] as [number, number] }];
    const b: Source = { id: "b", name: "take (restored)", duration: 2, repair: { from: "a", steps } };
    const g: Source = { id: "g", name: "Whoosh 4", duration: 1.4, sfx: defaultSfx("whoosh", 4) };
    const s = emptySession();
    s.sources = [b, a, g];
    const t = newTrack("t", "T", 0);
    t.clips = [newClip("c", b, 0), newClip("d", g, 3)];
    s.tracks = [t];
    expect([...usedSources(s)].sort()).toEqual(["a", "b", "g"]);
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.sources[0].repair).toEqual(b.repair);
    expect(back.sources[2].sfx).toEqual(g.sfx);
    const { session, map } = remapSources(s, () => "z" + Math.random());
    expect(session.sources[0].repair?.from).toBe(map.get("a"));
  });

  it("drops bad modules and clamps values from a file", () => {
    const s = emptySession();
    s.sources = [
      { id: "a", name: "a", duration: 1 },
      { id: "b", name: "b", duration: 1, repair: { from: "a", steps: [{ id: "x", kind: "nonsense" as never, on: true, params: {} }, { id: "y", kind: "denoise", on: true, params: { reduction: 900 } }] } },
      { id: "c", name: "c", duration: 1, repair: { from: "missing", steps: [] } },
      { id: "d", name: "d", duration: 1, sfx: { recipe: "laser", params: { length: 400 }, seed: 3 } },
      { id: "e", name: "e", duration: 1, sfx: { recipe: "nope" as never, params: {}, seed: 3 } },
    ];
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.sources[1].repair!.steps.map((x) => x.kind)).toEqual(["denoise"]);
    expect(back.sources[1].repair!.steps[0].params.reduction).toBe(40);
    expect(back.sources[2].repair).toBeUndefined();
    expect(back.sources[3].sfx!.params.length).toBe(30);
    expect(back.sources[4].sfx).toBeUndefined();
  });
});

describe("effects catalog", () => {
  it("has presets that name real parameters for every effect", () => {
    for (const type of EFFECT_TYPES) {
      const keys = EFFECTS[type].params.map((p) => p.key);
      for (const preset of PRESETS[type]) for (const k of Object.keys(preset.params)) expect(keys, `${type} ${preset.name}`).toContain(k);
    }
  });
  it("builtin racks are valid and saved racks are cleaned", () => {
    for (const rack of BUILTIN_RACKS) expect(cleanRack(rack)).toEqual(rack);
    expect(cleanRack({ name: "x", effects: [{ type: "bogus" }] })).toBeNull();
    expect(cleanRack({ name: " Mine ", effects: [{ type: "eq", params: { hpf: 99999 } }] })!.effects[0].params.hpf).toBe(1000);
  });
});
