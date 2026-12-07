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

it("tap tempo, beat alignment, shifted loop boundaries and sharp cuts", async () => {
  const { tapTempo, snapToBeat, shiftLoop, phaseAlignedPosition } = await import("./math");
  expect(tapTempo([10, 10.5, 11, 11.5])).toBe(120);
  expect(tapTempo([10, 10.5, 11])).toBeNull();
  expect(snapToBeat(2.34, 120, 0.2)).toBeCloseTo(2.2);
  expect(snapToBeat(0.1, 120, 0.2)).toBeCloseTo(0.2);
  expect(shiftLoop({ start: 2, end: 4 }, 1, 5)).toEqual({ start: 3, end: 5 });
  expect(shiftLoop({ start: 1, end: 3 }, -1, 5)).toEqual({ start: 0, end: 2 });
  expect(crossfadeGains(0, true)).toEqual([1, 1]);
  expect(crossfadeGains(-1, true)).toEqual([1, 0]);
  expect(phaseAlignedPosition(2.15, 100, 0, 1.25, 120, 0)).toBeCloseTo(2.1);
  expect(phaseAlignedPosition(2.05, 120, 0, 1.45, 120, 0)).toBeCloseTo(1.95);
});
