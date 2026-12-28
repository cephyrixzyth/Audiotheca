import { describe, expect, it } from "vitest";
import { cleanGraph, defaultGraph, graphPresets, macroable, modulatable, pruneGraph, removeFromLane, removeLane } from "./effectGraph";
import type { EffectGraph } from "./effectGraph";
import { EFFECTS, cleanRack, defaultEffect } from "./effects";
import { emptySession, newTrack } from "./model";
import { parseSession } from "./validate";
import { structureKey } from "./engine";
import { batchSteps, defaultRepair, planFixes } from "./restore";

let n = 0;
const id = () => "id" + n++;

describe("effect builder graphs", () => {
  it("every preset is valid and survives cleaning unchanged", () => {
    for (const p of graphPresets()) {
      const clean = cleanGraph(structuredClone(p.graph), id);
      expect(clean.lanes.length, p.name).toBe(p.graph.lanes.length);
      expect(clean.mods, p.name).toEqual(p.graph.mods);
      expect(clean.macros.map((m) => m.targets.length), p.name).toEqual(p.graph.macros.map((m) => m.targets.length));
    }
  });

  it("drops nested builders, unknown effects and links to missing controls", () => {
    const raw = {
      lanes: [{ effects: [{ type: "graph", params: {} }, { type: "nope" }, { type: "filter", params: { cutoff: 1e9 } }], level: 99, pan: -5 }],
      mods: [{ lane: 0, slot: 0, param: "cutoff", shape: 9, rate: 1000, depth: 3 }, { lane: 0, slot: 4, param: "cutoff" }, { lane: 0, slot: 0, param: "mode" }],
      macros: [{ name: "", targets: [{ lane: 0, slot: 0, param: "resonance", min: -100, max: 100 }] }],
    };
    const g = cleanGraph(raw, id);
    expect(g.lanes[0].effects.map((e) => e.type)).toEqual(["filter"]);
    expect(g.lanes[0].effects[0].params.cutoff).toBe(EFFECTS.filter.params.find((p) => p.key === "cutoff")!.max);
    expect(g.lanes[0].level).toBe(12);
    expect(g.lanes[0].pan).toBe(-1);
    expect(g.mods).toHaveLength(1);
    expect(g.mods[0]).toMatchObject({ shape: 4, rate: 40, depth: 1 });
    expect(g.macros).toHaveLength(4);
    expect(g.macros[0].name).toBe("Macro 1");
    const spec = EFFECTS.filter.params.find((p) => p.key === "resonance")!;
    expect(g.macros[0].targets[0]).toMatchObject({ min: spec.min, max: spec.max });
  });

  it("removing an effect or lane keeps links pointing at the same effect", () => {
    const g: EffectGraph = {
      lanes: [
        { effects: [defaultEffect("eq", "a"), defaultEffect("filter", "b")], level: 0, pan: 0, mute: false },
        { effects: [defaultEffect("chorus", "c")], level: 0, pan: 0, mute: false },
      ],
      mods: [{ lane: 0, slot: 1, param: "cutoff", shape: 0, rate: 1, depth: 0.5 }, { lane: 1, slot: 0, param: "rate", shape: 0, rate: 1, depth: 0.5 }],
      macros: defaultGraph().macros,
    };
    const a = removeFromLane(g, 0, 0);
    expect(a.lanes[0].effects.map((e) => e.id)).toEqual(["b"]);
    expect(a.mods[0]).toMatchObject({ lane: 0, slot: 0, param: "cutoff" });
    const b = removeLane(g, 0);
    expect(b.mods).toEqual([{ lane: 0, slot: 0, param: "rate", shape: 0, rate: 1, depth: 0.5 }]);
    expect(pruneGraph({ ...g, mods: [...g.mods, { lane: 0, slot: 0, param: "nope", shape: 0, rate: 1, depth: 1 }] }).mods).toHaveLength(2);
  });

  it("lists LFO targets as automatable controls and macro targets as any continuous control", () => {
    const sat = defaultEffect("saturation", "s");
    expect(modulatable(sat).map((p) => p.key)).not.toContain("drive");
    expect(macroable(sat).map((p) => p.key)).toContain("drive");
  });

  it("saves in sessions and racks, and a graph change rebuilds the audio", () => {
    const s = emptySession();
    const t = newTrack("t", "T", 0);
    const fx = { ...defaultEffect("graph", "g"), graph: cleanGraph(structuredClone(graphPresets()[1].graph), id) };
    t.inserts = [fx];
    s.tracks = [t];
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.tracks[0].inserts[0].graph).toEqual(fx.graph);
    const rack = cleanRack({ name: "Mine", effects: [fx] });
    expect(rack?.effects[0].graph?.mods).toEqual(fx.graph.mods);
    const changed = structuredClone(s);
    changed.tracks[0].inserts[0].graph!.lanes[0].level = -6;
    expect(structureKey(changed)).not.toBe(structureKey(s));
  });
});

describe("one-click fix and batch", () => {
  it("builds a chain from the findings in a sensible order and suits speech", () => {
    const findings = [
      { id: "noise", level: "warn" as const, title: "", detail: "", fix: [{ kind: "denoise" as const }] },
      { id: "clip", level: "bad" as const, title: "", detail: "", fix: [{ kind: "declip" as const }] },
      { id: "quiet", level: "info" as const, title: "", detail: "", fix: [{ kind: "normalize" as const }] },
    ];
    expect(planFixes(findings, [], 0, id).map((s) => s.kind)).toEqual(["declip", "denoise", "normalize"]);
    const speech = planFixes(findings, [], 1, id).map((s) => s.kind);
    expect(speech).toContain("enhance");
    expect(speech).not.toContain("normalize");
    expect(speech.indexOf("declip")).toBeLessThan(speech.indexOf("enhance"));
    expect(planFixes(findings, [], 2, id).map((s) => s.kind)).toContain("decrackle");
  });

  it("leaves clip-only modules out of a batch and falls back from learned noise", () => {
    const steps = [
      defaultRepair("spectral", "a", { region: { start: 0, end: 1, low: 1, high: 2 } }),
      { ...defaultRepair("denoise", "b", { params: { profile: 1 } }), learn: [0, 1] as [number, number] },
      defaultRepair("declick", "c"),
    ];
    const out = batchSteps(steps);
    expect(out.map((s) => s.kind)).toEqual(["denoise", "declick"]);
    expect(out[0].params.profile).toBe(0);
    expect(out[0].learn).toBeUndefined();
  });
});
