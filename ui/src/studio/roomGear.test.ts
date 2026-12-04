import { describe, expect, it } from "vitest";
import { demoSession, MASTER } from "./model";
import { applyRoomGearEdit, roomInstrumentSurface, roomMixStrips } from "./roomGear";

describe("room gear", () => {
  it("applies channel and master edits to the session used for export", () => {
    const session = demoSession();
    const first = session.tracks[0];
    const muted = applyRoomGearEdit(session, first.id, { kind: "mute" }, () => "effect");
    expect(muted.tracks[0].mute).toBe(!first.mute);
    expect(muted.tracks[1]).toBe(session.tracks[1]);
    const louder = applyRoomGearEdit(muted, MASTER, { kind: "gain", delta: 2 }, () => "effect");
    expect(louder.master.volume).toBeGreaterThan(muted.master.volume);
    expect(roomMixStrips(louder).map((strip) => strip.id)).toEqual([MASTER, ...session.tracks.map((track) => track.id)]);
  });

  it("installs and edits built-in processors without duplicating them", () => {
    const session = demoSession();
    const installed = applyRoomGearEdit(session, MASTER, { kind: "insert", type: "compressor" }, () => "rack-1");
    const original = installed.master.inserts.find((effect) => effect.id === "rack-1")!;
    expect(original.type).toBe("compressor");
    const changed = applyRoomGearEdit(installed, MASTER, { kind: "parameter", id: original.id, key: "threshold", value: -120 }, () => "unused");
    const bypassed = applyRoomGearEdit(changed, MASTER, { kind: "bypass", id: original.id }, () => "unused");
    const fx = bypassed.master.inserts.find((effect) => effect.id === original.id)!;
    expect(fx.params.threshold).toBe(-60);
    expect(fx.bypass).toBe(true);
    expect(applyRoomGearEdit(bypassed, MASTER, { kind: "parameter", id: "gone", key: "attack", value: 0.02 }, () => "")).toBe(bypassed);
  });

  it("maps different instruments to different playing surfaces", () => {
    expect(roomInstrumentSurface("Concert grand")).toMatchObject({ kind: "keys", pitches: [60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71] });
    expect(roomInstrumentSurface("Acoustic guitar · Live").kind).toBe("strings");
    expect(roomInstrumentSurface("Conga").kind).toBe("pads");
    expect(roomInstrumentSurface("Trumpet").kind).toBe("fingers");
  });
});
