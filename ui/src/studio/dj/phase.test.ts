import { describe, expect, it } from "vitest";
import { barBeat, beatPhase, phaseOffset, shortcutFor } from "./phase";

const key = (k: string, extra: Partial<KeyboardEvent> = {}) =>
  ({ key: k, ctrlKey: false, metaKey: false, altKey: false, repeat: false, target: null, ...extra }) as KeyboardEvent;

describe("beat phase", () => {
  it("measures the fraction of the current beat", () => {
    expect(beatPhase(0.25, 120, 0)).toBeCloseTo(0.5);
    expect(beatPhase(1, 120, 0.1)).toBeCloseTo(0.8);
  });
  it("counts bars and beats from the first downbeat", () => {
    expect(barBeat(0, 120, 0)).toEqual({ bar: 1, beat: 1 });
    expect(barBeat(2.6, 120, 0)).toEqual({ bar: 2, beat: 2 });
    expect(barBeat(0.1, 120, 0.5)).toBeNull();
  });
  it("wraps the offset between decks to half a beat either way", () => {
    expect(phaseOffset({ position: 0, bpm: 120, origin: 0 }, { position: 0.1, bpm: 120, origin: 0 })).toBeCloseTo(0.2);
    expect(phaseOffset({ position: 0.1, bpm: 120, origin: 0 }, { position: 0, bpm: 120, origin: 0 })).toBeCloseTo(-0.2);
    expect(phaseOffset({ position: 0, bpm: 120, origin: 0 }, { position: 0.45, bpm: 120, origin: 0 })).toBeCloseTo(-0.1);
    expect(phaseOffset({ position: 0, bpm: 120, origin: null }, { position: 0, bpm: 120, origin: 0 })).toBeNull();
  });
});

describe("shortcutFor", () => {
  it("maps deck keys and ignores modified or repeated presses", () => {
    expect(shortcutFor(key("q"))).toEqual({ type: "toggle-play", deck: "A" });
    expect(shortcutFor(key("P"))).toEqual({ type: "toggle-play", deck: "B" });
    expect(shortcutFor(key("8"))).toEqual({ type: "hot-cue", deck: "B", slot: 2 });
    expect(shortcutFor(key("q", { ctrlKey: true }))).toBeNull();
    expect(shortcutFor(key("q", { repeat: true }))).toBeNull();
    expect(shortcutFor(key("z"))).toBeNull();
  });
  it("leaves text fields alone", () => {
    const field = { closest: () => ({}) } as unknown as EventTarget;
    expect(shortcutFor(key("q", { target: field }))).toBeNull();
  });
});
