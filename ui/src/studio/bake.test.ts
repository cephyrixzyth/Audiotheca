import { describe, expect, it } from "vitest";
import { bakeBlocked, bakeKey, bakeRenderSession, bakeState, bakedPlays, unbake } from "./bake";
import { expandBlocks } from "./blocks";
import { defaultEffect } from "./effects";
import { emptySession, newClip, newTrack, usedSources } from "./model";
import type { Session } from "./model";
import { parseSession, remapSources } from "./validate";

function session(): Session {
  const s = emptySession();
  s.sources = [{ id: "a", name: "a", duration: 4 }, { id: "baked", name: "baked", duration: 3 }];
  const t = newTrack("t", "Gtr", 0);
  t.clips = [{ ...newClip("c", s.sources[0], 0), length: 4 }];
  const u = newTrack("u", "Bass", 1);
  s.tracks = [t, u];
  s.blocks = { fx: [{ id: "b", scope: "tracks", tracks: ["t"], start: 1, end: 2, effect: defaultEffect("filter", "f") }], automation: [{ id: "v", scope: "tracks", tracks: ["t"], start: 0, end: 4, param: "volume", points: [{ time: 0, value: 1 }] }], sends: [] };
  return s;
}

function baked(s: Session): Session {
  const out: Session = { ...s, blocks: { ...s.blocks!, fx: [{ ...s.blocks!.fx[0], bake: { key: "", tracks: { t: { sourceId: "baked", start: 1 } } } }] } };
  out.blocks!.fx[0].bake!.key = bakeKey(out, out.blocks!.fx[0]);
  return out;
}

describe("baked effect blocks", () => {
  it("plays the baked audio in place of the block while it is current", () => {
    const s = baked(session());
    expect(bakeState(s, s.blocks!.fx[0])).toBe("baked");
    expect(expandBlocks(s).tracks[0].inserts).toEqual([]);
    expect(bakedPlays(s)).toEqual([{ block: "b", track: "t", start: 1, end: 2, sourceId: "baked", at: 1 }]);
    expect(usedSources(s).has("baked")).toBe(true);
  });

  it("goes stale when what it was rendered from changes", () => {
    const s = baked(session());
    const clips = { ...s, tracks: [{ ...s.tracks[0], clips: [{ ...s.tracks[0].clips[0], gain: 0.5 }] }, s.tracks[1]] };
    expect(bakeState(clips, clips.blocks!.fx[0])).toBe("stale");
    expect(expandBlocks(clips).tracks[0].inserts).toHaveLength(1);
    const knob = { ...s, blocks: { ...s.blocks!, fx: [{ ...s.blocks!.fx[0], effect: { ...s.blocks!.fx[0].effect, params: { ...s.blocks!.fx[0].effect.params, cutoff: 300 } } }] } };
    expect(bakeState(knob, knob.blocks!.fx[0])).toBe("stale");
    // Renaming the block or moving another track's fader doesn't.
    const renamed = { ...s, blocks: { ...s.blocks!, fx: [{ ...s.blocks!.fx[0], name: "Sweep" }] }, tracks: [s.tracks[0], { ...s.tracks[1], volume: 0.2 }] };
    expect(bakeState(renamed, renamed.blocks!.fx[0])).toBe("baked");
    expect(bakeState(unbake(s, "b"), unbake(s, "b").blocks!.fx[0])).toBe("none");
  });

  it("renders without the fader, pan and send blocks, with or without the block", () => {
    const s = baked(session());
    const wet = bakeRenderSession(s, "t", "b", true);
    expect(wet.blocks!.automation).toEqual([]);
    expect(wet.blocks!.fx[0].bake).toBeUndefined();
    expect(wet.tracks[0]).toMatchObject({ volume: 1, pan: 0, sends: [], output: "master" });
    expect(bakeRenderSession(s, "t", "b", false).blocks!.fx).toEqual([]);
  });

  it("says why a block can't be baked", () => {
    const s = session();
    const b = s.blocks!.fx[0];
    expect(bakeBlocked(s, b)).toBeNull();
    expect(bakeBlocked(s, { ...b, effect: { ...defaultEffect("compressor", "k"), sidechain: "u" } })).toMatch(/listens/);
    const other = baked(s);
    const second = { ...b, id: "b2", start: 1.5, end: 3 };
    expect(bakeBlocked({ ...other, blocks: { ...other.blocks!, fx: [...other.blocks!.fx, second] } }, second)).toMatch(/overlaps/);
  });

  it("survives a save and a source remap", () => {
    const s = baked(session());
    let n = 0;
    const read = remapSources(parseSession(JSON.parse(JSON.stringify(s))), () => "id" + n++).session;
    const b = read.blocks!.fx[0];
    expect(b.bake!.tracks.t.sourceId).not.toBe("baked");
    expect(read.sources.some((x) => x.id === b.bake!.tracks.t.sourceId)).toBe(true);
    expect(bakeState(read, b)).toBe("baked");
  });
});
