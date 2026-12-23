import { describe, expect, it } from "vitest";
import type { MidiInputEvent } from "../midiInput";
import { DJ_MIDI_TARGETS, DjMidiBindings, djMidiTargetsFor } from "./midi";

const port = { id: "p1", name: "Controller" } as MidiInputEvent["port"];
const cc = (number: number, value: number): MidiInputEvent => ({ port, channel: 0, kind: "cc", number, value });
const note = (number: number, value: number): MidiInputEvent => ({ port, channel: 0, kind: "note", number, value });

describe("DJ MIDI mapping", () => {
  it("offers every target once", () => {
    const ids = DJ_MIDI_TARGETS.map((target) => target.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ["eq-low-A", "kill-high-B", "filter-A", "trim-B", "speed-A", "sync-B", "nudge-up-A", "cue-transport-B"]) {
      expect(ids).toContain(id);
    }
  });

  it("maps EQ knobs with a centre detent at 0 dB", () => {
    const bindings = new DjMidiBindings();
    expect(bindings.learn("eq-low-A", cc(10, 64))).toBe(true);
    expect(bindings.command(cc(10, 64))).toEqual({ type: "eq", deck: "A", band: "low", db: 0 });
    expect(bindings.command(cc(10, 0))).toEqual({ type: "eq", deck: "A", band: "low", db: -24 });
    expect(bindings.command(cc(10, 127))).toEqual({ type: "eq", deck: "A", band: "low", db: 9 });
  });

  it("maps a speed fader across the deck's range and the filter around off", () => {
    const bindings = new DjMidiBindings();
    bindings.learn("speed-B", cc(20, 0));
    bindings.learn("filter-A", cc(21, 0));
    expect(bindings.command(cc(20, 127))).toEqual({ type: "speed-fader", deck: "B", position: 1 });
    expect(bindings.command(cc(21, 64))).toEqual({ type: "filter", deck: "A", value: 0 });
  });

  it("sends a release for momentary pitch bend buttons only", () => {
    const bindings = new DjMidiBindings();
    bindings.learn("nudge-up-A", note(40, 100));
    // The learning press is held; its release ends the bend.
    expect(bindings.command(note(40, 0))).toEqual({ type: "nudge", deck: "A", direction: 0 });
    expect(bindings.command(note(40, 100))).toEqual({ type: "nudge", deck: "A", direction: 1 });
    expect(bindings.command(note(40, 100))).toBeNull();
    expect(bindings.command(note(40, 0))).toEqual({ type: "nudge", deck: "A", direction: 0 });
    expect(bindings.command(note(40, 0))).toBeNull();
    bindings.learn("sync-A", note(41, 100));
    bindings.command(note(41, 0));
    expect(bindings.command(note(41, 100))).toEqual({ type: "sync", deck: "A" });
    expect(bindings.command(note(41, 0))).toBeNull();
  });

  it("lists targets for the decks shown", async () => {
    const { djMidiTargetsFor, DJ_MIDI_TARGETS } = await import("./midi");
    const two = djMidiTargetsFor(["A", "B"]);
    expect(two.some((t) => t.id === "play-C")).toBe(false);
    expect(two.some((t) => t.id === "crossfader")).toBe(true);
    expect(djMidiTargetsFor(["A", "B", "C", "D", "E"]).some((t) => t.id === "cue-E-4")).toBe(true);
    expect(DJ_MIDI_TARGETS.some((t) => t.id === "trim-H")).toBe(true);
  });

  it("offers further crossfaders and the booth level only when the mixer has them", () => {
    const ids = (crossfaders: number) => djMidiTargetsFor(["A", "B", "C", "D"], crossfaders).map((target) => target.id);
    expect(ids(1)).toContain("booth");
    expect(ids(1)).not.toContain("crossfader-2");
    expect(ids(2)).toContain("crossfader-2");
    expect(ids(2)).not.toContain("crossfader-3");
    const bindings = new DjMidiBindings();
    bindings.learn("crossfader-2", cc(30, 0));
    bindings.learn("booth", cc(31, 0));
    expect(bindings.command(cc(30, 127))).toEqual({ type: "crossfader", value: 1, index: 1 });
    expect(bindings.command(cc(31, 127))).toEqual({ type: "booth", value: 1.5 });
  });
});
