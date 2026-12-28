import { describe, expect, it } from "vitest";
import { newDeckState, type DeckState, type DjControlCommand } from "./controls";
import type { DeckId } from "./decks";
import { AutomixRunner, audibleRange, entryPoint, transitionFrame, transitionStart, DEFAULT_AUTOMIX, type QueueItem } from "./automix";

function loaded(key: string, duration = 240, bpm = 120): DeckState {
  const peaks = new Float32Array(240).fill(0.5);
  peaks[0] = 0;
  peaks[239] = 0;
  return { ...newDeckState(), track: { key, name: key, duration, peaks }, bpm, beatOrigin: 0.5 };
}

function rig(queue: QueueItem[]) {
  const decks: Record<string, DeckState> = { A: newDeckState(), B: newDeckState() };
  const frames: Record<string, { position: number; playing: boolean }> = { A: { position: 0, playing: false }, B: { position: 0, playing: false } };
  const log: DjControlCommand[] = [];
  let crossfader = 0;
  const runner = new AutomixRunner({
    pair: () => ({ left: "A", right: "B", crossfader: 0 }),
    deck: (id) => decks[id],
    frame: (id) => frames[id],
    load: async (id, item) => { decks[id] = loaded(item.key); frames[id] = { position: 0, playing: false }; return true; },
    dispatch: async (command) => {
      log.push(command);
      if (command.type === "crossfader") crossfader = command.value;
      else if ("deck" in command) {
        const id = command.deck as DeckId;
        if (command.type === "play") frames[id].playing = true;
        if (command.type === "pause") frames[id].playing = false;
        if (command.type === "seek") frames[id].position = command.seconds;
        if (command.type === "kill") decks[id] = { ...decks[id], kills: { ...decks[id].kills, [command.band]: !!command.enabled } };
      }
    },
    next: () => queue.shift() ?? null,
    report: () => undefined,
    changed: () => undefined,
  });
  return { runner, decks, frames, log, crossfader: () => crossfader };
}

describe("automix", () => {
  it("plays the queue and crossfades into the next track at the end", async () => {
    const r = rig([{ key: "one", name: "One", path: "/one" }, { key: "two", name: "Two", path: "/two" }]);
    r.runner.start();
    await r.runner.tick(0);
    expect(r.frames.A.playing).toBe(true);
    expect(r.crossfader()).toBe(-1);
    await r.runner.tick(0.05);
    expect(r.decks.B.track?.key).toBe("two");
    const start = transitionStart(r.decks.A, r.runner.options);
    expect(start).toBeCloseTo(239 - 16, 0);
    r.frames.A.position = start + 0.01;
    await r.runner.tick(1);
    expect(r.frames.B.playing).toBe(true);
    expect(r.runner.status.phase).toBe("mixing");
    await r.runner.tick(1 + 8);
    expect(r.crossfader()).toBeCloseTo(0, 1);
    await r.runner.tick(1 + 16.1);
    expect(r.frames.A.playing).toBe(false);
    expect(r.crossfader()).toBe(1);
    expect(r.runner.status).toMatchObject({ phase: "playing", live: "B", next: "A" });
  });

  it("swaps the bass halfway and restores the kills", async () => {
    expect(transitionFrame("bass-swap", 0.2)).toMatchObject({ toLowKill: true, fromLowKill: false, blend: 0.5 });
    expect(transitionFrame("bass-swap", 0.6)).toMatchObject({ toLowKill: false, fromLowKill: true });
    expect(transitionFrame("echo-out", 0.45)).toMatchObject({ blend: 0, fromEcho: 0.75 });
    expect(transitionFrame("brake", 0.75).fromSpeed).toBeCloseTo(0.5);
    const r = rig([{ key: "one", name: "One", path: "/one" }, { key: "two", name: "Two", path: "/two" }]);
    r.runner.options = { ...DEFAULT_AUTOMIX, style: "bass-swap" };
    r.runner.start();
    await r.runner.tick(0);
    await r.runner.tick(0);
    r.runner.mixNow();
    await r.runner.tick(10);
    await r.runner.tick(12);
    expect(r.decks.B.kills.low).toBe(true);
    await r.runner.tick(20);
    expect(r.decks.A.kills.low).toBe(true);
    await r.runner.tick(30);
    expect(r.decks.A.kills.low).toBe(false);
    expect(r.decks.B.kills.low).toBe(false);
  });

  it("finds the audible range and enters on a downbeat", () => {
    const peaks = new Float32Array([0, 0, 0.5, 0.5, 0.01]);
    expect(audibleRange(peaks, 10)).toEqual([4, 8]);
    const state = loaded("x");
    expect(entryPoint(state, DEFAULT_AUTOMIX)).toBeCloseTo(2.5);
    expect(entryPoint(state, { ...DEFAULT_AUTOMIX, skipSilence: false })).toBeCloseTo(0.5);
  });
});
