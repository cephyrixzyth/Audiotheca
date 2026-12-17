import { describe, expect, it } from "vitest";
import { MASTER } from "./model";
import { isPlainMixer, mixerLayoutOf } from "./mixerLayout";
import { layoutFrom } from "./surfaceLayout";

const tracks = (...ids: string[]) => ids.map((id) => ({ id })) as never[];
const shape = (layout: ReturnType<typeof mixerLayoutOf>) => layout.rows.map((row) => row.groups.map((g) => g.items));

describe("mixer layout", () => {
  it("shows one row with the master last until arranged", () => {
    const layout = mixerLayoutOf({ tracks: tracks("a", "b") });
    expect(shape(layout)).toEqual([[["a"], ["b"], [MASTER]]]);
    expect(isPlainMixer(layout, { tracks: tracks("a", "b") })).toBe(true);
  });

  it("keeps groups and rows, adds new tracks before a lone master and drops deleted ones", () => {
    const saved = layoutFrom([[["a", "b"]], [["c"], [MASTER]]], { 0: "Drums" });
    const layout = mixerLayoutOf({ tracks: tracks("a", "c", "d"), mixerLayout: saved });
    expect(shape(layout)).toEqual([[["a"]], [["c"], ["d"], [MASTER]]]);
    expect(layout.rows[0].groups[0].name).toBe("Drums");
    expect(isPlainMixer(layout, { tracks: tracks("a", "c", "d") })).toBe(false);
  });
});
