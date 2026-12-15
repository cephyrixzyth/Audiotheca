import { describe, expect, it } from "vitest";
import { chainLabel, cleanChain, notesForRender } from "./plugins";
import { emptySession, newClip, newTrack, usedSources } from "./model";
import type { Session } from "./model";
import { parseSession, remapSources } from "./validate";

const slot = { id: "VST3-Gain-1", format: "VST3", path: "/p/Gain.vst3", name: "Gain" };

describe("plugin chains", () => {
  it("keeps known fields and drops bad entries", () => {
    const chain = cleanChain([{ ...slot, state: "AAAA", bypass: true, extra: 1 }, { name: "no id" }, 5, { ...slot, state: "not base64!" }]);
    expect(chain).toEqual([{ ...slot, state: "AAAA", bypass: true }, slot]);
    expect(cleanChain([])).toBeNull();
    expect(cleanChain("x")).toBeNull();
  });

  it("names a chain by its live plugins", () => {
    expect(chainLabel([slot])).toBe("Gain");
    expect(chainLabel([slot, { ...slot, name: "Verb" }, { ...slot, name: "Delay" }])).toBe("Gain +2");
    expect(chainLabel([{ ...slot, bypass: true }])).toBe("bypassed");
  });

  it("moves a clip window's notes to zero and trims them to it", () => {
    const notes = [
      { pitch: 60, velocity: 1, time: 0.5, length: 1 },
      { pitch: 62, velocity: 1, time: 2, length: 5 },
      { pitch: 64, velocity: 1, time: 9, length: 1 },
    ];
    expect(notesForRender(notes, 1, 4)).toEqual([
      { pitch: 60, velocity: 1, time: 0, length: 0.5 },
      { pitch: 62, velocity: 1, time: 1, length: 3 },
    ]);
  });
});

describe("plugin renders in projects", () => {
  const base = (): Session => {
    const s = emptySession();
    return {
      ...s,
      sources: [
        { id: "a", name: "Drums", duration: 4 },
        { id: "b", name: "Drums (Gain)", duration: 6, plugins: { from: "a", chain: [slot] } },
        { id: "c", name: "Keys (Synth)", duration: 3, plugins: { chain: [slot], midi: { notes: [{ pitch: 69, velocity: 0.5, time: 0, length: 1 }], length: 1, bpm: 120 } } },
      ],
    };
  };

  it("survive a save and load, and keep their original audio", () => {
    const s = base();
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.sources.find((x) => x.id === "b")?.plugins).toEqual({ from: "a", chain: [slot] });
    expect(back.sources.find((x) => x.id === "c")?.plugins?.midi?.notes).toHaveLength(1);
    const track = newTrack("t", "Drums", 0, "audio");
    track.clips = [newClip("k", back.sources[1], 0)];
    const used = usedSources({ ...back, tracks: [track] });
    expect(used.has("a")).toBe(true);
  });

  it("drop a render whose original is missing, and follow remapped ids", () => {
    const s = base();
    const broken = parseSession(JSON.parse(JSON.stringify({ ...s, sources: s.sources.filter((x) => x.id !== "a") })));
    expect(broken.sources.find((x) => x.id === "b")?.plugins).toBeUndefined();
    let n = 0;
    const { session, map } = remapSources(s, () => "n" + n++);
    expect(session.sources.find((x) => x.id === map.get("b"))?.plugins?.from).toBe(map.get("a"));
  });
});
