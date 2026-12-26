import { describe, expect, it } from "vitest";
import { createDjControls, heardKey, newDeckState, type DeckState } from "./controls";
import type { DjEngine } from "./engine";
import { perDeck } from "./decks";

function setup(patch: Partial<DeckState> = {}) {
  const calls: string[] = [];
  const deck = {
    position: 10,
    playing: false,
    setLoop: (loop: unknown) => calls.push("loop " + JSON.stringify(loop)),
    setKeyLock: (on: boolean) => calls.push("key-lock " + on),
    setVolume: (value: number) => calls.push("volume " + value),
    setEcho: (echo: unknown) => calls.push("echo " + JSON.stringify(echo)),
    setEq: (band: string, db: number) => calls.push(`eq ${band} ${db}`),
    setFilter: (value: number) => calls.push("filter " + value),
    setTrim: (gain: number) => calls.push("trim " + gain.toFixed(3)),
    setRate: (rate: number) => calls.push("rate " + rate.toFixed(4)),
    seek(seconds: number) { calls.push("seek " + seconds); deck.position = seconds; },
    play() { calls.push("play"); deck.playing = true; },
    pause() { calls.push("pause"); deck.playing = false; },
  };
  const engine = { decks: { A: deck, B: deck }, context: { resume: async () => undefined } } as unknown as DjEngine;
  const states = perDeck(() => newDeckState());
  states.A = { ...newDeckState(), track: { key: "t", name: "t", duration: 120, peaks: new Float32Array(1) }, bpm: 120, ...patch };
  const reports: string[] = [];
  const controls = createDjControls({
    active: () => true,
    engine: () => engine,
    deck: (id) => states[id],
    updateDeck: (id, next) => { states[id] = { ...states[id], ...next }; },
    updateMixer: () => undefined,
    refresh: () => undefined,
    report: (message) => { if (message) reports.push(message); },
  });
  return { controls, states, calls, reports, deck };
}

describe("DJ controls", () => {
  it("halves and doubles the loop length, resizing an active loop from its start", async () => {
    const { controls, states, calls } = setup({ loop: { start: 10, end: 12 }, loopBeats: 4 });
    await controls.dispatch({ type: "loop-halve", deck: "A" });
    expect(states.A.loopBeats).toBe(2);
    expect(states.A.loop).toEqual({ start: 10, end: 11 });
    await controls.dispatch({ type: "loop-halve", deck: "A" });
    await controls.dispatch({ type: "loop-halve", deck: "A" });
    await controls.dispatch({ type: "loop-halve", deck: "A" });
    expect(states.A.loopBeats).toBe(0.25);
    expect(states.A.loop).toEqual({ start: 10, end: 10.125 });
    await controls.dispatch({ type: "loop-halve", deck: "A" });
    expect(states.A.loopBeats).toBe(0.25);
    await controls.dispatch({ type: "loop-double", deck: "A" });
    expect(states.A.loopBeats).toBe(0.5);
    expect(calls.filter((call) => call.startsWith("loop")).length).toBe(5);
  });

  it("refuses to double a loop past the end of the track", async () => {
    const { controls, states, reports } = setup({ loop: { start: 110, end: 118 }, loopBeats: 16 });
    await controls.dispatch({ type: "loop-double", deck: "A" });
    expect(states.A.loopBeats).toBe(16);
    const shorter = setup({ loop: { start: 115, end: 119 }, loopBeats: 8 });
    await shorter.controls.dispatch({ type: "loop-double", deck: "A" });
    expect(shorter.states.A.loopBeats).toBe(8);
    expect(shorter.reports[0]).toMatch(/past the end/);
    expect(reports).toEqual([]);
  });

  it("toggles key lock, clamps volume and validates echo", async () => {
    const { controls, states, calls } = setup();
    await controls.dispatch({ type: "key-lock", deck: "A" });
    expect(states.A.keyLock).toBe(true);
    await controls.dispatch({ type: "key-lock", deck: "A", enabled: false });
    expect(states.A.keyLock).toBe(false);
    await controls.dispatch({ type: "volume", deck: "A", value: 3 });
    expect(states.A.volume).toBe(1);
    await controls.dispatch({ type: "volume", deck: "A", value: Number.NaN });
    await controls.dispatch({ type: "echo", deck: "A", amount: 0.5 });
    expect(states.A.echo).toEqual({ amount: 0.5, beats: 0.75 });
    await controls.dispatch({ type: "echo", deck: "A", beats: 9 });
    expect(states.A.echo).toEqual({ amount: 0.5, beats: 0.75 });
    expect(calls).toEqual(["key-lock true", "key-lock false", "volume 1", 'echo {"amount":0.5,"beats":0.75}']);
  });

  it("reports the key heard after a speed change unless key lock holds it", () => {
    const state = { ...newDeckState(), key: { tonic: 9, mode: "minor" as const, confidence: 0.8 }, speed: 1.06 };
    expect(heardKey(state)).toEqual({ tonic: 10, mode: "minor" });
    expect(heardKey({ ...state, keyLock: true })).toMatchObject({ tonic: 9, mode: "minor" });
    expect(heardKey(newDeckState())).toBeNull();
  });

  it("keeps EQ values under a kill and restores them when the kill ends", async () => {
    const { controls, states, calls } = setup();
    await controls.dispatch({ type: "eq", deck: "A", band: "low", db: -30 });
    expect(states.A.eq.low).toBe(-24);
    await controls.dispatch({ type: "kill", deck: "A", band: "low" });
    await controls.dispatch({ type: "eq", deck: "A", band: "low", db: 3 });
    expect(states.A.kills.low).toBe(true);
    await controls.dispatch({ type: "kill", deck: "A", band: "low" });
    expect(calls).toEqual(["eq low -24", "eq low -60", "eq low 3"]);
  });

  it("rests the filter at off near the centre and converts trim to gain", async () => {
    const { controls, states, calls } = setup();
    await controls.dispatch({ type: "filter", deck: "A", value: 0.01 });
    await controls.dispatch({ type: "filter", deck: "A", value: -0.5 });
    await controls.dispatch({ type: "trim", deck: "A", db: -6 });
    expect(states.A).toMatchObject({ filter: -0.5, trim: -6 });
    expect(calls).toEqual(["filter 0", "filter -0.5", "trim 0.501"]);
  });

  it("maps the speed fader across the selected range and nudges around the set speed", async () => {
    const { controls, states, calls } = setup();
    await controls.dispatch({ type: "speed-range", deck: "A", range: "8" });
    await controls.dispatch({ type: "speed-fader", deck: "A", position: -1 });
    expect(states.A.speed).toBeCloseTo(0.92);
    await controls.dispatch({ type: "speed-fader", deck: "A", position: 0.5 });
    expect(states.A.speed).toBeCloseTo(1.04);
    calls.length = 0;
    await controls.dispatch({ type: "nudge", deck: "A", direction: 1 });
    await controls.dispatch({ type: "nudge", deck: "A", direction: 0 });
    expect(calls).toEqual(["rate 1.0816", "rate 1.0400"]);
    expect(states.A.speed).toBeCloseTo(1.04);
  });

  it("never starts a stopped deck from CUE, however often it is pressed", async () => {
    const { controls, states, calls, deck } = setup();
    await controls.dispatch({ type: "transport-cue", deck: "A" });
    expect(states.A.cuePoint).toBe(10);
    await controls.dispatch({ type: "transport-cue", deck: "A" });
    await controls.dispatch({ type: "transport-cue", deck: "A" });
    expect(deck.playing).toBe(false);
    expect(calls.filter((call) => call === "play")).toEqual([]);
    await controls.dispatch({ type: "toggle-play", deck: "A" });
    expect(deck.playing).toBe(true);
    deck.position = 14;
    await controls.dispatch({ type: "transport-cue", deck: "A" });
    expect(deck.playing).toBe(false);
    expect(deck.position).toBe(10);
    await controls.dispatch({ type: "transport-cue", deck: "A" });
    expect(deck.playing).toBe(false);
  });

  it("syncs to the other deck's tempo when no target is given", async () => {
    const { controls, states, reports } = setup();
    await controls.dispatch({ type: "sync", deck: "A" });
    expect(reports[0]).toMatch(/BPM on both decks/);
    states.B = { ...states.B, bpm: 126, speed: 1 };
    await controls.dispatch({ type: "sync", deck: "A" });
    expect(states.A.speed).toBeCloseTo(1.05);
  });
});
