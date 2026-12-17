import { describe, expect, it } from "vitest";
import { layoutItems } from "../surfaceLayout";
import { decksFor, readSides } from "./decks";
import { DJ_ARRANGEMENTS, djItems, readDjSetup, saveDjLayout, withDeckCount } from "./djLayout";

const shape = (layout: { rows: { groups: { items: string[] }[] }[] }) => layout.rows.map((row) => row.groups.map((group) => group.items));

describe("DJ layouts", () => {
  it("builds every arrangement with each block once, for any deck count", () => {
    for (const count of [1, 2, 3, 5, 8]) {
      const decks = decksFor(count);
      for (const preset of DJ_ARRANGEMENTS) {
        const items = layoutItems(preset.build(decks, readSides({})));
        expect(items.sort()).toEqual(djItems(decks).sort());
      }
    }
  });

  it("puts the mixer between left and right decks", () => {
    const layout = DJ_ARRANGEMENTS[1].build(decksFor(4), readSides({}));
    expect(shape(layout)).toEqual([[["deck:A", "deck:C"], ["strip:A", "strip:B", "strip:C", "strip:D", "master", "crossfader"], ["deck:B", "deck:D"]]]);
    expect(layout.rows[0].groups[1].name).toBe("DJ mixer");
  });

  it("reads a saved setup and falls back for bad data", () => {
    const fresh = readDjSetup(null, "performance-pads");
    expect(fresh.decks).toBe(2);
    expect(shape(fresh.layout)[0]).toEqual([["strip:A", "strip:B", "master", "crossfader"]]);
    expect(readDjSetup("{not json", "dual-decks").decks).toBe(2);
    const saved = readDjSetup(JSON.stringify({ decks: 3, sides: { C: "thru" }, layout: { rows: [] }, saved: [{ name: " Four ", decks: 4, layout: null }, { name: "x", decks: 4, layout: { rows: [] } }] }), "dual-decks");
    expect(saved.decks).toBe(3);
    expect(saved.sides.C).toBe("thru");
    expect(layoutItems(saved.layout)).toHaveLength(djItems(decksFor(3)).length);
    expect(saved.saved.map((entry) => entry.name)).toEqual(["x"]);
  });

  it("adds decks next to the last deck and strips next to the last strip", () => {
    const setup = readDjSetup(null, "dual-decks");
    const more = withDeckCount(setup, 4);
    expect(shape(more.layout)).toEqual([
      [["deck:A"], ["deck:B"], ["deck:C"], ["deck:D"]],
      [["strip:A", "strip:B", "strip:C", "strip:D", "master", "crossfader"]],
    ]);
    const fewer = withDeckCount(more, 1);
    expect(shape(fewer.layout)).toEqual([[["deck:A"]], [["strip:A", "master", "crossfader"]]]);
    expect(withDeckCount(setup, 2)).toBe(setup);
  });

  it("saves named layouts, replacing the same name", () => {
    let setup = readDjSetup(null, "dual-decks");
    setup = saveDjLayout(setup, "Club");
    setup = saveDjLayout(withDeckCount(setup, 3), "club");
    expect(setup.saved).toHaveLength(1);
    expect(setup.saved[0]).toMatchObject({ name: "club", decks: 3 });
    expect(saveDjLayout(setup, "  ")).toBe(setup);
  });
});
