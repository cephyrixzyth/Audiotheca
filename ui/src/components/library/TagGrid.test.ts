import { describe, expect, it } from "vitest";
import { editAll, parseTags, tagChanges, type TagRow } from "./TagGrid";

const rows: TagRow[] = [
  { path: "a.wav", name: "a.wav", before: ["kick"], text: "kick" },
  { path: "b.wav", name: "b.wav", before: [], text: "" },
  { path: "c.wav", name: "c.wav", before: ["snare", "dry"], text: "dry, snare" },
];

describe("bulk tag grid", () => {
  it("parses, trims, lowercases and de-duplicates", () => {
    expect(parseTags(" Kick,  kick , Dusty   Vinyl,")).toEqual(["kick", "dusty vinyl"]);
  });

  it("reports only rows whose tags change, grouped by result", () => {
    expect(tagChanges(rows)).toEqual([]);
    const edited = editAll(rows, ["drums"], ["dry"]);
    expect(edited.map((r) => r.text)).toEqual(["kick, drums", "drums", "snare, drums"]);
    const changes = tagChanges(edited);
    expect(changes).toHaveLength(3);
    expect(changes.flatMap((c) => c.paths).sort()).toEqual(["a.wav", "b.wav", "c.wav"]);
    const same = tagChanges([{ ...rows[1], text: "x" }, { ...rows[0], before: [], text: "x" }]);
    expect(same).toEqual([{ paths: ["b.wav", "a.wav"], tags: ["x"] }]);
  });
});
