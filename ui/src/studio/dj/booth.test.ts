import { describe, expect, it } from "vitest";
import { boothSlots, crossfaderRows } from "./booth";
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

  it("fits every crossfader between the load buttons and the record button", () => {
    expect(crossfaderRows(1)).toEqual([{ slot: -0.174, cap: 0.058, keys: -0.265, key: 0.089 }]);
    for (const count of [2, 3, 4]) {
      const rows = crossfaderRows(count);
      expect(rows).toHaveLength(count);
      let floor = -0.03;
      for (const row of rows) {
        // Each cap sits clear of what is above it, and its keys clear of the cap.
        expect(row.slot + row.cap / 2).toBeLessThan(floor);
        expect(row.keys + row.key / 2).toBeLessThan(row.slot - row.cap / 2);
        expect(row.key).toBeGreaterThan(0.03);
        floor = row.keys - row.key / 2;
      }
      // The record button's top edge.
      expect(floor).toBeGreaterThan(-0.391 + 0.0445);
    }
  });
});
