import { describe, expect, it } from "vitest";
import { keyMove, suggest, tempoRatio, type Candidate } from "./suggest";

const am = { tonic: 9, mode: "minor" as const }; // 8A
const em = { tonic: 4, mode: "minor" as const }; // 9A
const c = { tonic: 0, mode: "major" as const }; // 8B
const bm = { tonic: 11, mode: "minor" as const }; // 10A
const fsharp = { tonic: 6, mode: "major" as const }; // 2B, a clash with 8A

describe("keyMove", () => {
  it("names the Camelot moves", () => {
    expect(keyMove(am, am)?.id).toBe("same");
    expect(keyMove(am, em)?.id).toBe("up");
    expect(keyMove(em, am)?.id).toBe("down");
    expect(keyMove(am, c)?.id).toBe("relative");
    expect(keyMove(am, bm)?.id).toBe("boost");
    expect(keyMove(am, { tonic: 7, mode: "major" })?.id).toBe("diagonal"); // 8A to 9B
    expect(keyMove(am, fsharp)).toBeNull();
  });
});

describe("suggest", () => {
  const tracks: Candidate[] = [
    { key: "same", name: "Same", bpm: 125, musicalKey: am, energy: 6 },
    { key: "up", name: "Up", bpm: 126, musicalKey: em, energy: 8 },
    { key: "clash", name: "Clash", bpm: 125, musicalKey: fsharp, energy: 6 },
    { key: "fast", name: "Fast", bpm: 150, musicalKey: am, energy: 6 },
    { key: "half", name: "Half", bpm: 62.5, musicalKey: c, energy: 4 },
    { key: "played", name: "Played", bpm: 125, musicalKey: am, energy: 6 },
  ];
  const playing = { bpm: 125, musicalKey: am, energy: 6 };

  it("ranks compatible keys and close tempos, and leaves out clashes, far tempos and played tracks", () => {
    const keys = suggest(playing, tracks, { exclude: new Set(["played"]) }).map((s) => s.track.key);
    expect(keys[0]).toBe("same");
    expect(keys).toContain("up");
    expect(keys).toContain("half");
    expect(keys).not.toContain("clash");
    expect(keys).not.toContain("fast");
    expect(keys).not.toContain("played");
  });

  it("raises or lowers energy and matches tempo only", () => {
    expect(suggest(playing, tracks, { mode: "raise" }).map((s) => s.track.key)).toEqual(["up"]);
    expect(suggest(playing, tracks, { mode: "lower" }).map((s) => s.track.key)).toEqual(["half"]);
    expect(suggest(playing, tracks, { mode: "tempo" }).map((s) => s.track.key)).toContain("clash");
    expect(suggest(playing, tracks, { mode: "mashup", halfDouble: false }).map((s) => s.track.key).sort()).toEqual(["played", "same"]);
  });

  it("finds half and double time", () => {
    expect(tempoRatio(125, 62.5, true)).toBeCloseTo(1);
    expect(tempoRatio(125, 62.5, false)).toBeCloseTo(2);
  });
});
