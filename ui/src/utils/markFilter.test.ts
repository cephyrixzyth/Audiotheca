import { describe, expect, it } from "vitest";
import type { LibraryMark } from "../api/library";
import { cleanFilter, describeFilter, filterChips, isActive, matchesMark, without } from "./markFilter";

const mark = (patch: Partial<LibraryMark>): LibraryMark => ({ path: "/a.wav", rating: 0, color: "", favorite: false, tags: [], updated_at: 1, ...patch });

describe("mark filters", () => {
  it("needs every set filter to match", () => {
    const f = { favorite: true, minRating: 3, tag: "Kick" };
    expect(matchesMark(mark({ favorite: true, rating: 4, tags: ["kick"] }), f)).toBe(true);
    expect(matchesMark(mark({ favorite: true, rating: 2, tags: ["kick"] }), f)).toBe(false);
    expect(matchesMark(mark({ favorite: false, rating: 5, tags: ["kick"] }), f)).toBe(false);
    expect(matchesMark(undefined, f)).toBe(false);
    expect(matchesMark(undefined, {})).toBe(true);
    expect(matchesMark(mark({ color: "red" }), { color: "blue" })).toBe(false);
  });

  it("lists removable chips and describes the filter", () => {
    const f = { color: "red" as const, minRating: 4, favorite: true };
    expect(filterChips(f).map((c) => c.key)).toEqual(["favorite", "minRating", "color"]);
    expect(describeFilter(f)).toBe("Favorites, 4+ stars, Red label");
    expect(isActive(without(without(without(f, "color"), "minRating"), "favorite"))).toBe(false);
  });

  it("reads stored filters safely", () => {
    expect(cleanFilter({ favorite: true, minRating: 9, color: "teal", tag: " pad ", extra: 1 })).toEqual({ favorite: true, tag: "pad" });
    expect(cleanFilter(null)).toEqual({});
  });
});
