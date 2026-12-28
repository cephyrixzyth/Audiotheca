import { describe, expect, it } from "vitest";
import { barBeat, beatPhase, clampKeyPair, keyPairDecks, keyPairs, phaseOffset, shortcutFor } from "./phase";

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
  it("plays cues 5 to 8 with Shift and the digit keys", () => {
    expect(shortcutFor(key("#", { shiftKey: true, code: "Digit3" }))).toEqual({ type: "hot-cue", deck: "A", slot: 7 });
    expect(shortcutFor(key("(", { shiftKey: true, code: "Digit9" }))).toEqual({ type: "hot-cue", deck: "B", slot: 7 });
    expect(shortcutFor(key("%", { shiftKey: true, code: "Digit5" }))).toBeNull();
    expect(shortcutFor(key("Q", { shiftKey: true, code: "KeyQ" }))).toEqual({ type: "toggle-play", deck: "A" });
  });
  it("leaves text fields alone", () => {
    const field = { closest: () => ({}) } as unknown as EventTarget;
    expect(shortcutFor(key("q", { target: field }))).toBeNull();
  });
  it("keeps decks A and B on the same keys however many decks there are", () => {
    for (const decks of [1, 2, 5, 8]) {
      expect(shortcutFor(key("q"), 0, decks)).toEqual({ type: "toggle-play", deck: "A" });
      expect(shortcutFor(key("3"), 0, decks)).toEqual({ type: "hot-cue", deck: "A", slot: 3 });
    }
    expect(shortcutFor(key("o"), 0, 8)).toEqual({ type: "transport-cue", deck: "B" });
    expect(shortcutFor(key("p"), 0, 1)).toBeNull();
  });
  it("plays the chosen pair of decks", () => {
    expect(shortcutFor(key("q"), 1, 4)).toEqual({ type: "toggle-play", deck: "C" });
    expect(shortcutFor(key("i"), 1, 4)).toEqual({ type: "toggle-loop", deck: "D" });
    expect(shortcutFor(key("w"), 2, 6)).toEqual({ type: "transport-cue", deck: "E" });
    expect(shortcutFor(key("0"), 3, 8)).toEqual({ type: "hot-cue", deck: "H", slot: 4 });
    expect(shortcutFor(key("2"), 3, 8)).toEqual({ type: "hot-cue", deck: "G", slot: 2 });
  });
  it("has no right-hand deck in the last pair of an odd deck count", () => {
    expect(shortcutFor(key("q"), 1, 3)).toEqual({ type: "toggle-play", deck: "C" });
    expect(shortcutFor(key("p"), 1, 3)).toBeNull();
    expect(keyPairDecks(2, 5)).toEqual(["E"]);
  });
  it("chooses a pair with Z, X, C and V when there are decks past B", () => {
    expect(shortcutFor(key("x"), 0, 4)).toEqual({ type: "key-pair", pair: 1 });
    expect(shortcutFor(key("Z"), 1, 4)).toEqual({ type: "key-pair", pair: 0 });
    expect(shortcutFor(key("v"), 0, 7)).toEqual({ type: "key-pair", pair: 3 });
    expect(shortcutFor(key("c"), 0, 4)).toBeNull();
    expect(shortcutFor(key("x"), 0, 2)).toBeNull();
    expect(shortcutFor(key("x", { ctrlKey: true }), 0, 4)).toBeNull();
  });
  it("falls back to the last pair when the deck count shrinks", () => {
    expect(keyPairs(1)).toBe(1);
    expect(keyPairs(5)).toBe(3);
    expect(clampKeyPair(3, 4)).toBe(1);
    expect(shortcutFor(key("q"), 3, 4)).toEqual({ type: "toggle-play", deck: "C" });
  });
});
