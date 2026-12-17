import { describe, expect, it } from "vitest";
import {
  findGroup, insertRow, layoutFrom, layoutItems, mergeWithNext, moveGroup, moveItemToGroup, moveItemToSpot,
  normalizeLayout, nudgeGroup, nudgeItem, shiftGroupRow, simpleLayout, ungroup, updateGroup, MAX_LAYOUT_ROWS,
  type SurfaceLayout,
} from "./surfaceLayout";

const shape = (layout: SurfaceLayout) => layout.rows.map((row) => row.groups.map((group) => group.items));

describe("surface layout", () => {
  it("normalizes saved layouts against the items that exist", () => {
    const saved = { rows: [
      { id: "r1", groups: [{ id: "g1", items: ["a", "gone", "b"], name: "  Pair  " }, { id: "g1", items: ["a"] }] },
      { id: "r2", groups: [{ id: "g2", items: [] }] },
      "junk",
    ] };
    const layout = normalizeLayout(saved, ["a", "b", "c"]);
    expect(shape(layout)).toEqual([[["a", "b"], ["c"]]]);
    expect(layout.rows[0].groups[0].name).toBe("Pair");
    expect(new Set(layout.rows.flatMap((r) => [r.id, ...r.groups.map((g) => g.id)])).size).toBe(3);
    expect(shape(normalizeLayout(null, ["x", "y"]))).toEqual([[["x"], ["y"]]]);
    expect(normalizeLayout({ rows: Array.from({ length: 20 }, (_, n) => ({ id: "r" + n, groups: [{ id: "g" + n, items: ["i" + n] }] })) },
      Array.from({ length: 20 }, (_, n) => "i" + n)).rows.length).toBe(MAX_LAYOUT_ROWS);
  });

  it("moves groups within and across rows", () => {
    const layout = layoutFrom([[["a"], ["b"], ["c"]], [["d"]]]);
    const a = layout.rows[0].groups[0].id;
    expect(shape(moveGroup(layout, a, { row: 0, index: 3 }))).toEqual([[["b"], ["c"], ["a"]], [["d"]]]);
    expect(shape(moveGroup(layout, a, { row: 1, index: 0 }))).toEqual([[["b"], ["c"]], [["a"], ["d"]]]);
    expect(shape(moveGroup(layout, a, { row: 2, index: 0 }))).toEqual([[["b"], ["c"]], [["d"]], [["a"]]]);
    const d = layout.rows[1].groups[0].id;
    expect(shape(moveGroup(layout, d, { row: 0, index: 1 }))).toEqual([[["a"], ["d"], ["b"], ["c"]]]);
  });

  it("moves items into groups and out to their own block", () => {
    const layout = layoutFrom([[["a", "b"], ["c"]], [["d"]]]);
    const c = layout.rows[0].groups[1].id;
    expect(shape(moveItemToGroup(layout, "a", c))).toEqual([[["b"], ["c", "a"]], [["d"]]]);
    expect(shape(moveItemToGroup(layout, "d", c, 0))).toEqual([[["a", "b"], ["d", "c"]]]);
    const ab = layout.rows[0].groups[0].id;
    expect(shape(moveItemToGroup(layout, "a", ab, 2))).toEqual([[["b", "a"], ["c"]], [["d"]]]);
    expect(shape(moveItemToSpot(layout, "b", { row: 0, index: 0 }))).toEqual([[["b"], ["a"], ["c"]], [["d"]]]);
    expect(shape(moveItemToSpot(layout, "d", { row: 0, index: 2 }))).toEqual([[["a", "b"], ["c"], ["d"]]]);
    expect(shape(moveItemToSpot(layout, "c", { row: 0, index: 0 }))).toEqual([[["c"], ["a", "b"]], [["d"]]]);
  });

  it("nudges items and groups with the keyboard", () => {
    const layout = layoutFrom([[["a", "b"], ["c"]]]);
    expect(shape(nudgeItem(layout, "a", 1))).toEqual([[["b", "a"], ["c"]]]);
    expect(shape(nudgeItem(layout, "b", 1))).toEqual([[["a"], ["b"], ["c"]]]);
    expect(shape(nudgeItem(layout, "a", -1))).toEqual([[["a"], ["b"], ["c"]]]);
    expect(shape(nudgeItem(layout, "c", -1))).toEqual([[["c"], ["a", "b"]]]);
    const ab = layout.rows[0].groups[0].id;
    expect(shape(nudgeGroup(layout, ab, 1))).toEqual([[["c"], ["a", "b"]]]);
    expect(nudgeGroup(layout, ab, -1)).toBe(layout);
    expect(shape(shiftGroupRow(layout, ab, 1))).toEqual([[["c"]], [["a", "b"]]]);
    expect(shape(shiftGroupRow(layout, ab, -1))).toEqual([[["a", "b"]], [["c"]]]);
    const single = layoutFrom([[["a"]]]);
    expect(shiftGroupRow(single, single.rows[0].groups[0].id, 1)).toBe(single);
  });

  it("groups, ungroups, names and folds", () => {
    const layout = simpleLayout(["a", "b", "c"]);
    const [a, b] = layout.rows[0].groups.map((g) => g.id);
    const merged = mergeWithNext(layout, a, 1);
    expect(shape(merged)).toEqual([[["a", "b"], ["c"]]]);
    expect(findGroup(merged, b)).not.toBeNull();
    const named = updateGroup(merged, b, { name: "Drums", compact: true, collapsed: true });
    expect(named.rows[0].groups[0]).toMatchObject({ name: "Drums", compact: true, collapsed: true });
    const cleared = updateGroup(named, b, { name: " ", collapsed: false });
    expect(cleared.rows[0].groups[0].name).toBeUndefined();
    expect(cleared.rows[0].groups[0].collapsed).toBeUndefined();
    const split = ungroup(named, b);
    expect(shape(split)).toEqual([[["a"], ["b"], ["c"]]]);
    expect(split.rows[0].groups.every((g) => g.compact)).toBe(false);
    expect(split.rows[0].groups.slice(0, 2).every((g) => g.compact)).toBe(true);
    expect(layoutItems(split)).toEqual(["a", "b", "c"]);
  });

  it("adds rows up to the limit", () => {
    let layout = simpleLayout(["a"]);
    for (let n = 0; n < 20; n++) layout = insertRow(layout, 0).layout;
    expect(layout.rows.length).toBe(MAX_LAYOUT_ROWS);
  });
});
