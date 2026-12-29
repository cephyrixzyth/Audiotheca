import { describe, expect, it } from "vitest";
import { BeatClock } from "./networkTempo";

describe("network beat clock", () => {
  it("projects the beat from the quickest reading and finds the next bar", () => {
    const clock = new BeatClock();
    // 120 BPM: two beats a second. A slow reply (80 ms) and a quick one (10 ms).
    clock.add({ tempo: 120, beat: 10, quantum: 4, sent: 1000, received: 1080 });
    clock.add({ tempo: 120, beat: 12.05, quantum: 4, sent: 2000, received: 2010 });
    expect(clock.uncertainty).toBe(5);
    expect(clock.beatAt(2005)).toBeCloseTo(12.05, 6);
    expect(clock.beatAt(2505)).toBeCloseTo(13.05, 6);
    // From beat 12.05 the next bar line is beat 16: 3.95 beats, 1.975 s.
    expect(clock.untilNextBar(2005)).toBeCloseTo(1.975, 6);
    // Too close to start in time: the bar after.
    expect(clock.untilNextBar(2005, 2.5)).toBeCloseTo(3.975, 6);
  });

  it("forgets readings from before a tempo change", () => {
    const clock = new BeatClock();
    clock.add({ tempo: 120, beat: 0, quantum: 4, sent: 0, received: 2 });
    clock.add({ tempo: 90, beat: 8, quantum: 4, sent: 1000, received: 1040 });
    expect(clock.tempo).toBe(90);
    expect(clock.uncertainty).toBe(20);
    expect(clock.beatAt(1020)).toBeCloseTo(8, 6);
  });
});
