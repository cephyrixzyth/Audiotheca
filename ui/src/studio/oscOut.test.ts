import { describe, expect, it } from "vitest";
import { cleanPrefix, OscFollower } from "./oscOut";

const at = (quarter: number, playing = true, bpm = 120) => ({ playing, quarter, bpm, seconds: (quarter * 60) / bpm, barQuarters: 4 });
const all = { prefix: "/prism", tempo: true, beats: true, markers: true, macros: true };

describe("OSC out", () => {
  it("cleans the address prefix", () => {
    expect(cleanPrefix("")).toBe("/prism");
    expect(cleanPrefix("resolume/composition/")).toBe("/resolume/composition");
    expect(cleanPrefix("/a b/c")).toBe("/c");
  });

  it("sends tempo once and again when it changes", () => {
    const f = new OscFollower({ ...all, beats: false, markers: false, macros: false });
    expect(f.tick(at(0))).toEqual([{ address: "/prism/bpm", args: [120] }]);
    expect(f.tick(at(0.5))).toEqual([]);
    expect(f.tick(at(0.6, true, 128))).toEqual([{ address: "/prism/bpm", args: [128] }]);
  });

  it("sends each beat crossed, numbered within the bar", () => {
    const f = new OscFollower({ ...all, tempo: false });
    f.tick(at(2.9));
    expect(f.tick(at(3.1))).toEqual([{ address: "/prism/beat", args: [4] }]);
    expect(f.tick(at(4.0))).toEqual([{ address: "/prism/beat", args: [1] }]);
    expect(f.tick(at(4.5))).toEqual([]);
  });

  it("does not fire beats or cues across a jump or while stopped", () => {
    const f = new OscFollower({ ...all, tempo: false });
    f.tick(at(1));
    expect(f.tick(at(9))).toEqual([]);
    expect(f.tick(at(2))).toEqual([]);
    f.tick(at(3, false));
    expect(f.tick(at(5, false))).toEqual([]);
  });

  it("fires a cue for each marker the playhead passes", () => {
    const f = new OscFollower({ ...all, tempo: false, beats: false });
    const markers = [{ time: 1 }, { time: 2 }];
    f.tick(at(1.9), markers);
    expect(f.tick(at(2.1), markers)).toEqual([{ address: "/prism/cue/1", args: [1] }]);
    expect(f.tick(at(3), markers)).toEqual([]);
    expect(f.tick(at(4.1), markers)).toEqual([{ address: "/prism/cue/2", args: [1] }]);
  });

  it("sends DJ mixer moves as macros only when they change", () => {
    const f = new OscFollower({ ...all, tempo: false, beats: false, markers: false });
    const controls = [{ cc: 20, value: 127, label: "Crossfader" }, { cc: 22, value: 0, label: "Deck A volume" }];
    expect(f.tick(at(0), [], controls)).toEqual([
      { address: "/prism/macro/1", args: [1] },
      { address: "/prism/macro/3", args: [0] },
    ]);
    expect(f.tick(at(0.1), [], controls)).toEqual([]);
    expect(f.tick(at(0.2), [], [{ cc: 20, value: 64, label: "Crossfader" }])).toEqual([{ address: "/prism/macro/1", args: [0.504] }]);
  });
});
