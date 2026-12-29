import { describe, expect, it } from "vitest";
import { addScene, cleanLauncher, recordTakes, emptyLauncher, followTarget, nextBoundary, removeScene, setSlot, slotFromClip } from "./launcher";
import { LaunchRuntime } from "./launchRuntime";
import { newMidiClip } from "./midi";
import { emptySession, newTrack } from "./model";
import type { Clip } from "./model";
import { parseSession } from "./validate";

const clip = (name: string) => ({ ...newMidiClip("c-" + name, 8, 2, name), notes: [{ pitch: 60, velocity: 1, time: 0, length: 0.5 }] });

function launcher() {
  let l = emptyLauncher();
  ["a", "b", "c"].forEach((n, i) => (l = setSlot(l, slotFromClip("s" + n, "t", i, clip(n)))));
  return l;
}

describe("clip launcher", () => {
  it("puts clips in slots, adds and removes scenes", () => {
    const l = launcher();
    expect(l.slots.map((s) => s.clip.start)).toEqual([0, 0, 0]);
    const fewer = removeScene(l, 0);
    expect(fewer.scenes).toHaveLength(3);
    expect(fewer.slots.map((s) => s.scene)).toEqual([0, 1]);
    expect(addScene(l, "x").scenes).toHaveLength(5);
    // A slot replaces whatever was in its cell.
    expect(setSlot(l, slotFromClip("sz", "t", 0, clip("z"))).slots.filter((s) => s.scene === 0).map((s) => s.id)).toEqual(["sz"]);
  });
  it("picks follow-action targets", () => {
    const l = launcher();
    const [a, b, c] = l.slots;
    const f = (x: typeof a, follow: NonNullable<typeof a.follow>) => ({ ...x, follow });
    expect(followTarget(l, f(a, { a: "next", b: "stop", chance: 1, bars: 1 }), 0.5)).toBe(b);
    expect(followTarget(l, f(a, { a: "next", b: "stop", chance: 0.3, bars: 1 }), 0.5)).toBeNull();
    expect(followTarget(l, f(a, { a: "previous", b: "stop", chance: 1, bars: 1 }), 0)).toBe(c);
    expect(followTarget(l, f(b, { a: "other", b: "stop", chance: 1, bars: 1 }), 0, 0.99)).toBe(c);
    expect(followTarget(l, a, 0)).toBe("keep");
  });
  it("quantizes launches to the bar", () => {
    expect(nextBoundary(3.1, 1, 2, 1)).toBeCloseTo(5);
    expect(nextBoundary(3.1, 1, 2, 0.5)).toBeCloseTo(4);
    expect(nextBoundary(3.1, 1, 2, 0)).toBe(3.1);
  });
  it("keeps the launcher in saved projects and drops slots on missing tracks", () => {
    const s = emptySession();
    s.tracks = [{ ...newTrack("t", "Keys", 0, "midi") }];
    s.launcher = setSlot(launcher(), slotFromClip("gone", "nope", 3, clip("d")));
    s.launcher.slots[0] = { ...s.launcher.slots[0], follow: { a: "next", b: "again", chance: 0.7, bars: 2 }, mode: "gate" };
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.launcher?.slots.map((x) => x.id).sort()).toEqual(["sa", "sb", "sc"]);
    expect(back.launcher?.slots.find((x) => x.id === "sa")).toMatchObject({ mode: "gate", follow: { a: "next", chance: 0.7, bars: 2 } });
    expect(cleanLauncher(null, new Set(), () => null)).toBeUndefined();
  });
  it("loops a playing slot ahead of the clock and hands over on a follow action", () => {
    const s = emptySession();
    s.tempo = 120; // a bar is 2 s
    const l = launcher();
    l.quantize = 0;
    l.slots = l.slots.map((x) => (x.id === "sa" ? { ...x, follow: { a: "next", b: "next", chance: 1, bars: 1 } } : x));
    s.launcher = l;
    const spans: { slot: string; when: number }[] = [];
    let now = 0;
    const host = {
      context: { get currentTime() { return now; } } as BaseAudioContext,
      playing: false,
      cursor: 0,
      launchGraph: () => graph,
    };
    const graph = { launchSpan: (_t: string, c: Clip, _f: number, _to: number, when: number) => { spans.push({ slot: c.name, when }); return [{ at: when, stop: () => {} }]; } };
    const run = new LaunchRuntime(host, () => 0.5);
    run.launch(s, "sa");
    for (now = 0; now < 3; now += 0.05) run.tick();
    run.dispose();
    // "a" (2 s long) plays once from 0.03, then "b" takes over at the bar (2.03).
    expect(spans[0]).toEqual({ slot: "a", when: 0.03 });
    expect(spans.find((x) => x.slot === "b")?.when).toBeCloseTo(2.03, 5);
    expect(spans.filter((x) => x.slot === "a")).toHaveLength(1);
  });

  it("mutes the track's arrangement while a slot plays and records the launcher into the arrangement", () => {
    const s = emptySession();
    s.tempo = 120;
    const t = newTrack("t", "Keys", 0, "midi");
    t.clips = [{ ...clip("arr"), id: "arr", start: 0, length: 8 }];
    s.tracks = [t];
    const l = launcher();
    l.quantize = 0;
    s.launcher = l;
    let now = 0;
    const mutes: { at: number; muted: boolean }[] = [];
    let recorded: Parameters<typeof recordTakes>[1] = [];
    const host = {
      context: { get currentTime() { return now; } } as BaseAudioContext,
      playing: true,
      get cursor() { return now; },
      launchGraph: () => graph,
    };
    const graph = {
      launchSpan: (_t: string, _c: Clip, _f: number, _to: number, when: number) => [{ at: when, stop: () => {} }],
      muteArrangement: (_t: string, at: number, muted: boolean) => mutes.push({ at, muted }),
    };
    const run = new LaunchRuntime(host, () => 0.5);
    expect(run.startRecording((takes) => (recorded = takes))).toBe(true);
    run.launch(s, "sa");
    for (now = 0; now < 3; now += 0.05) run.tick();
    run.stopTrack(s, "t", true);
    for (; now < 3.2; now += 0.05) run.tick();
    run.stopRecording();
    run.dispose();
    expect(mutes[0]).toEqual({ at: 0.03, muted: true });
    expect(mutes.some((m) => !m.muted && m.at > 3)).toBe(true);
    // Two passes of the 2 s slot, the second cut off where the track was stopped.
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({ track: "t", from: 0, to: 2, at: 0.03 });
    expect(recorded[1].at).toBeCloseTo(2.03, 5);
    expect(recorded[1].to).toBeLessThan(1.1);
    const next = recordTakes(s, recorded, (() => { let i = 0; return () => "n" + i++; })());
    const clips = next.tracks[0].clips;
    // The arrangement clip keeps what is outside the recorded range; the takes sit in between.
    expect(clips.map((c) => [+c.start.toFixed(2), +c.length.toFixed(2)])).toEqual([[0, 0.03], [0.03, 2], [2.03, +recorded[1].to.toFixed(2)], [+(2.03 + recorded[1].to).toFixed(2), +(8 - 2.03 - recorded[1].to).toFixed(2)]]);
    expect(clips[1].name).toBe("a");
    expect(clips[3].offset).toBeCloseTo(2.03 + recorded[1].to, 5);
  });
});
