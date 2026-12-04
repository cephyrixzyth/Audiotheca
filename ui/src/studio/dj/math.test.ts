import { describe, expect, it } from "vitest";
import { crossfadeGains, estimateBpm, loopRange, syncRate } from "./math";

describe("DJ timing and mixing", () => {
  it("fades to each deck and keeps equal power at the midpoint", () => {
    expect(crossfadeGains(-1)).toEqual([1, 0]);
    expect(crossfadeGains(1)).toEqual([0, 1]);
    const [left, right] = crossfadeGains(0);
    expect(left).toBeCloseTo(right);
    expect(left * left + right * right).toBeCloseTo(1);
  });

  it("matches effective tempo and rejects unsupported playback speeds", () => {
    expect(syncRate(100, 120)).toBeCloseTo(1.2);
    expect(syncRate(0, 120)).toBeNull();
    expect(syncRate(70, 180)).toBeNull();
  });

  it("builds full-length loops within the available audio", () => {
    expect(loopRange(2, 4, 120, 8)).toEqual({ start: 2, end: 4 });
    expect(loopRange(7, 4, 120, 8)).toBeNull();
  });

  it("detects a steady 120 BPM click and leaves silence without a tempo", () => {
    const rate = 8000;
    const signal = new Float32Array(rate * 10);
    expect(estimateBpm(signal, rate)).toBeNull();
    for (let time = 0.25; time < 10; time += 0.5) {
      const offset = Math.round(time * rate);
      for (let i = 0; i < 160; i++) signal[offset + i] = Math.sin(i * 0.4) * (1 - i / 160);
    }
    expect(estimateBpm(signal, rate)).toBe(120);
  });
});
