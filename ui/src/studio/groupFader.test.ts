import { describe, expect, it } from "vitest";
import { automatableParams, lane, valueAt } from "./automation";
import { controlValue, setControl, withLane } from "./controls";
import { ccToValue, controlTargets, learnMapping, mappingLabel } from "./midiMap";
import { MASTER, emptySession, faderGroups, groupStripId, mapStripAutomation, newTrack, stripOf } from "./model";
import { layoutFrom, normalizeLayout, updateGroup } from "./surfaceLayout";
import { parseSession } from "./validate";

function grouped() {
  const s = emptySession();
  s.tracks = [newTrack("a", "Kick", 0), newTrack("b", "Snare", 1), newTrack("c", "Bass", 2)];
  const layout = layoutFrom([[["a", "b"], ["c"], [MASTER]]], { 0: "Drums" });
  const group = layout.rows[0].groups[0].id;
  return { s: { ...s, mixerLayout: updateGroup(layout, group, { gain: 0.5 }) }, group, strip: groupStripId(group) };
}

describe("group fader as a control", () => {
  it("is a strip with a volume and a mute, only while the group has a fader", () => {
    const { s, group, strip } = grouped();
    const view = stripOf(s, strip)!;
    expect(view).toMatchObject({ id: strip, name: "Drums", volume: 0.5, mute: false, automationMode: "read", group: true });
    expect(automatableParams(view, s).map((p) => p.param)).toEqual(["volume", "mute"]);
    expect(faderGroups(s).map((g) => g.id)).toEqual([group]);
    const plain = { ...s, mixerLayout: updateGroup(s.mixerLayout!, group, { gain: undefined }) };
    expect(stripOf(plain, strip)).toBeUndefined();
    expect(faderGroups(plain)).toEqual([]);
  });

  it("reads and sets the fader and the mute like a track's", () => {
    const { s, strip } = grouped();
    expect(controlValue(s, strip, "volume")).toBe(0.5);
    const louder = setControl(s, strip, "volume", 1.2);
    expect(controlValue(louder, strip, "volume")).toBeCloseTo(1.2);
    expect(controlValue(setControl(s, strip, "volume", 9), strip, "volume")).toBeLessThanOrEqual(2);
    const muted = setControl(s, strip, "mute", 1);
    expect(controlValue(muted, strip, "mute")).toBe(1);
    expect(stripOf(muted, strip)!.mute).toBe(true);
    // The tracks themselves are untouched.
    expect(louder.tracks).toEqual(s.tracks);
  });

  it("keeps automation lanes and the mode on the group, through save and load", () => {
    const { s, strip } = grouped();
    const drawn = withLane(s, strip, "volume", [{ time: 0, value: 1 }, { time: 4, value: 0.25 }]);
    const volume = lane(stripOf(drawn, strip)!, "volume")!;
    expect(valueAt(volume.points, 2)).toBeCloseTo(0.625);
    const touch = mapStripAutomation(drawn, strip, (t) => ({ ...t, automationMode: "touch" }));
    expect(stripOf(touch, strip)!.automationMode).toBe("touch");
    const loaded = parseSession(JSON.parse(JSON.stringify(touch)));
    const again = stripOf(loaded, strip)!;
    expect(again.automationMode).toBe("touch");
    expect(lane(again, "volume")!.points).toEqual(volume.points);
    // A pan lane has no meaning on a group and is not kept.
    expect(withLane(s, strip, "pan", [{ time: 0, value: 1 }])).toBe(s);
  });

  it("drops lanes that are not a group's and lanes of a group without a fader", () => {
    const { s, group } = grouped();
    const raw = JSON.parse(JSON.stringify(s.mixerLayout));
    raw.rows[0].groups[0].automation = [
      { id: "l1", param: "volume", show: true, points: [{ time: 1, value: 0.5 }, { time: "x", value: 1 }] },
      { id: "l2", param: "pan", show: false, points: [{ time: 0, value: 0 }] },
    ];
    const items = ["a", "b", "c", MASTER];
    const kept = normalizeLayout(raw, items).rows[0].groups[0];
    expect(kept.id).toBe(group);
    expect(kept.automation?.map((l) => l.param)).toEqual(["volume"]);
    expect(kept.automation?.[0].points).toEqual([{ time: 1, value: 0.5 }]);
    delete raw.rows[0].groups[0].gain;
    expect(normalizeLayout(raw, items).rows[0].groups[0].automation).toBeUndefined();
  });
});

describe("MIDI learn for group faders", () => {
  it("offers each group fader as a target and scales a controller onto it", () => {
    const { s, strip } = grouped();
    const target = controlTargets(s).find((t) => t.strip === strip)!;
    expect(target.name).toBe("Group Drums");
    expect(target.params.map((p) => p.param)).toEqual(["volume", "mute"]);
    const fader = { id: "m1", channel: 0, cc: 20, strip, param: "volume" };
    const bound = learnMapping(s, fader);
    expect(mappingLabel(bound, fader)).toBe("Group Drums · Volume");
    expect(ccToValue(bound, fader, 0)).toBe(0);
    const top = ccToValue(bound, fader, 127)!;
    expect(top).toBeCloseTo(target.params[0].max);
    expect(controlValue(setControl(bound, strip, "volume", top), strip, "volume")).toBeCloseTo(top);
    const mute = { id: "m2", channel: 0, cc: 21, strip, param: "mute" };
    expect(ccToValue(bound, mute, 127)).toBe(1);
    expect(ccToValue(bound, mute, 0)).toBe(0);
    // The binding survives a save and load.
    expect(parseSession(JSON.parse(JSON.stringify(bound))).midiMap).toEqual([fader]);
  });
});
