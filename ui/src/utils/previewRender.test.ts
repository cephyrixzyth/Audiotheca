import { describe, expect, it } from "vitest";
import { needsRender, pitchClass, previewPlan, renderName, semitonesToKey, trimChannels } from "./previewRender";

const session = { projectBpm: 120, projectKey: "D", tempoSync: false, keySync: false, pitchShiftSemitones: 0 };

describe("preview in the project's tempo and key", () => {
  it("reads keys in their common spellings", () => {
    expect(pitchClass("C")).toBe(0);
    expect(pitchClass("F#m")).toBe(6);
    expect(pitchClass("Bb minor")).toBe(10);
    expect(pitchClass("e♭")).toBe(3);
    expect(pitchClass("")).toBeNull();
    expect(pitchClass("H")).toBeNull();
  });

  it("moves to the project key by the shortest step", () => {
    expect(semitonesToKey("C", "D")).toBe(2);
    expect(semitonesToKey("C", "A")).toBe(-3);
    expect(semitonesToKey("C", "F#")).toBe(-6);
    expect(semitonesToKey(undefined, "D")).toBe(0);
  });

  it("plans speed from tempo and pitch from key plus manual shift", () => {
    expect(previewPlan({ bpm: 100, key: "C" }, session)).toEqual({ speed: 1, semitones: 0 });
    expect(previewPlan({ bpm: 100, key: "C" }, { ...session, tempoSync: true })).toEqual({ speed: 1.2, semitones: 0 });
    const both = previewPlan({ bpm: 60, key: "C" }, { ...session, tempoSync: true, keySync: true, pitchShiftSemitones: 12 });
    expect(both).toEqual({ speed: 2, semitones: 14 });
    expect(needsRender(both)).toBe(true);
    expect(previewPlan({}, { ...session, tempoSync: true, keySync: true })).toEqual({ speed: 1, semitones: 0 });
  });

  it("trims channels to a range", () => {
    const left = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const [out] = trimChannels([left], 0.2, 0.5);
    expect(Array.from(out)).toEqual([2, 3, 4]);
    expect(trimChannels([left], 1, 1)[0].length).toBe(1);
  });

  it("names a rendered range", () => {
    expect(renderName("kick.wav", { speed: 1, semitones: 0 })).toBe("kick.wav");
    expect(renderName("loop.wav", { speed: 1.2, semitones: -3 }, { start: 0.25, end: 0.5, seconds: 4 })).toBe(
      "loop (1.00–2.00s, 120% speed, -3 st).wav",
    );
  });
});
