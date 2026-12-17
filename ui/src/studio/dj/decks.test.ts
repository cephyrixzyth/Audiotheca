import { describe, expect, it } from "vitest";
import { clampDeckCount, crossfaderGain, decksFor, defaultSide, perDeck, phasePair, readSides, syncPartner } from "./decks";

describe("DJ decks", () => {
  it("lists decks for a count between one and eight", () => {
    expect(decksFor(2)).toEqual(["A", "B"]);
    expect(decksFor(5)).toEqual(["A", "B", "C", "D", "E"]);
    expect(decksFor(0)).toEqual(["A"]);
    expect(decksFor(99)).toHaveLength(8);
    expect(clampDeckCount(Number.NaN)).toBe(2);
  });

  it("puts decks on alternate crossfader sides and reads saved sides", () => {
    expect(["A", "B", "C", "D"].map((id) => defaultSide(id as "A"))).toEqual(["left", "right", "left", "right"]);
    const sides = readSides({ A: "thru", C: "right", D: "sideways" });
    expect([sides.A, sides.B, sides.C, sides.D]).toEqual(["thru", "right", "right", "right"]);
  });

  it("applies the crossfader per side, and not to thru channels", () => {
    expect(crossfaderGain("left", -1)).toBe(1);
    expect(crossfaderGain("right", -1)).toBe(0);
    expect(crossfaderGain("thru", -1)).toBe(1);
    expect(crossfaderGain("right", 1, true)).toBe(1);
    expect(crossfaderGain("left", 0)).toBeCloseTo(Math.SQRT1_2);
  });

  it("picks a sync partner and the phase meter pair", () => {
    const deck = (bpm: number | null, loaded = true) => ({ bpm, track: loaded ? {} : null });
    const decks = perDeck(() => deck(null, false));
    Object.assign(decks, { A: deck(120), B: deck(124), C: deck(128), D: deck(null) });
    const sides = readSides({});
    const playing = new Set(["C"]);
    const visible = decksFor(4);
    expect(syncPartner("A", visible, decks, (id) => playing.has(id), sides)).toBe("C");
    expect(syncPartner("C", visible, decks, () => false, sides)).toBe("B");
    expect(syncPartner("A", ["A"], decks, () => false, sides)).toBeNull();
    expect(phasePair(visible, sides)).toEqual(["A", "B"]);
    expect(phasePair(visible, { ...sides, A: "thru", B: "thru" })).toEqual(["C", "D"]);
    expect(phasePair(["A"], sides)).toBeNull();
  });
});
