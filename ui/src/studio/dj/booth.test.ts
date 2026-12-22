import { describe, expect, it } from "vitest";
import { boothSlots } from "./booth";
import { decksFor } from "./decks";

describe("3D DJ booth", () => {
  it("keeps decks A and B where they were and steps further decks outwards, then up a tier", () => {
    expect(boothSlots(["A", "B"])).toEqual([{ id: "A", x: -0.77, tier: 0 }, { id: "B", x: 0.77, tier: 0 }]);
    const eight = boothSlots(decksFor(8));
    expect(eight.map((slot) => slot.tier)).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(eight[2].x).toBeCloseTo(-1.67);
    expect(eight[3].x).toBeCloseTo(1.67);
    expect(eight[4].x).toBe(-0.77);
    // No two decks share a place.
    expect(new Set(eight.map((slot) => `${slot.tier}:${slot.x.toFixed(2)}`)).size).toBe(8);
  });
});
