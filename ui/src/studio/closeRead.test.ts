import { describe, expect, it } from "vitest";
import { fittedRowHeight } from "../components/studio/Timeline";
import { mergeSectionOrder } from "../hooks/useSectionOrder";
import { createDjControls, newDeckState } from "./dj/controls";
import type { DjEngine } from "./dj/engine";
import { perDeck } from "./dj/decks";
import { MASTER, emptySession, newTrack } from "./model";
import { applyRoomPatch } from "./roomAdapter";
import { layoutFrom, updateGroup } from "./surfaceLayout";

describe("fitted track rows", () => {
  it("leave room for the rows of mixer group faders", () => {
    const s = emptySession();
    s.tracks = Array.from({ length: 8 }, (_, i) => newTrack("t" + i, "Track " + i, i));
    const layout = layoutFrom([[["t0", "t1"], ["t2"], [MASTER]]], { 0: "Drums" });
    const grouped = { ...s, mixerLayout: updateGroup(layout, layout.rows[0].groups[0].id, { gain: 0.5 }) };
    // One group fader row is 40px, shared by the eight track rows.
    expect(fittedRowHeight(grouped, 600)).toBe(fittedRowHeight(s, 600) - 5);
  });
});

describe("saved panel order", () => {
  it("keeps each panel once and keeps hidden panels where they were", () => {
    expect(mergeSectionOrder(["b", "a", "b", "gone"], ["a", "b", "c"])).toEqual(["b", "a", "c"]);
    // "job" is hidden right now but still part of the defaults, so it stays second.
    expect(mergeSectionOrder(["controls", "job", "history"], ["controls", "job", "history"])).toEqual(["controls", "job", "history"]);
  });
});

describe("DJ seek and loops", () => {
  function deckWithLoop(heardLag: number) {
    let at = 0;
    const deck = {
      get position() { return at - heardLag; },
      playing: true,
      seek: (seconds: number) => { at = seconds; },
      setLoop: () => undefined,
    };
    const states = perDeck(() => newDeckState());
    states.A = { ...newDeckState(), track: { key: "t", name: "t", duration: 120, peaks: new Float32Array(1) }, bpm: 120, loop: { start: 10, end: 12 } };
    const controls = createDjControls({
      active: () => true,
      engine: () => ({ decks: { A: deck } }) as unknown as DjEngine,
      deck: (id) => states[id],
      updateDeck: (id, next) => { states[id] = { ...states[id], ...next }; },
      updateMixer: () => undefined,
      refresh: () => undefined,
      report: () => undefined,
    });
    return { controls, states };
  }

  it("keeps the loop shown when a seek lands on its start, whatever the key-lock delay", async () => {
    const { controls, states } = deckWithLoop(0.031);
    await controls.dispatch({ type: "seek", deck: "A", seconds: 10 });
    expect(states.A.loop).toEqual({ start: 10, end: 12 });
  });

  it("drops the loop when a seek leaves it", async () => {
    const { controls, states } = deckWithLoop(0.031);
    await controls.dispatch({ type: "seek", deck: "A", seconds: 12.01 });
    expect(states.A.loop).toBeNull();
  });
});

describe("3D room speaker", () => {
  it("a click that moves nothing leaves the session alone", () => {
    const s = emptySession();
    s.tracks = [newTrack("a", "Kick", 0)];
    expect(applyRoomPatch(s, "a", {}, [])).toBe(s);
    expect(s.tracks[0].panMode).toBe("stereo");
  });
});
