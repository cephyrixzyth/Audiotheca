import { describe, expect, it } from "vitest";
import { MASTER, audibleTracks, emptySession, groupControls, newTrack } from "./model";
import { isPlainMixer, mixerLayoutOf } from "./mixerLayout";
import { layoutFrom, updateGroup } from "./surfaceLayout";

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

  it("applies a group fader, mute and solo to the group's tracks only", () => {
    const s = emptySession();
    s.tracks = [newTrack("a", "A", 0), newTrack("b", "B", 1), newTrack("c", "C", 2)];
    const layout = layoutFrom([[["a", "b", MASTER], ["c"]]]);
    const group = layout.rows[0].groups[0].id;
    const faded = { ...s, mixerLayout: updateGroup(layout, group, { gain: 0.5 }) };
    expect([...groupControls(faded)]).toEqual([["a", { id: group, gain: 0.5, mute: false, solo: false }], ["b", { id: group, gain: 0.5, mute: false, solo: false }]]);
    expect(groupControls(s).size).toBe(0);
    const muted = { ...s, mixerLayout: updateGroup(faded.mixerLayout, group, { mute: true }) };
    expect([...audibleTracks(muted)]).toEqual(["c"]);
    const soloed = { ...s, mixerLayout: updateGroup(faded.mixerLayout, group, { solo: true }) };
    expect([...audibleTracks(soloed)].sort()).toEqual(["a", "b"]);
    // A member's own mute still wins inside a soloed group.
    soloed.tracks = soloed.tracks.map((t) => (t.id === "a" ? { ...t, mute: true } : t));
    expect([...audibleTracks(soloed)]).toEqual(["b"]);
    expect(isPlainMixer(mixerLayoutOf({ tracks: s.tracks, mixerLayout: updateGroup(mixerLayoutOf(s), "g:a", { color: "#4a90d9" }) }), s)).toBe(false);
  });
});
