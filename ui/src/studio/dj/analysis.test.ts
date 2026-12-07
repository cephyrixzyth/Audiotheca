import { describe, expect, it } from "vitest";
import { beatPhase, crossfadeGains, detectBeatgrid, peaks, snapToBeat, tapTempo } from "./analysis";

function clicks(bpm: number, offset: number, seconds: number, sr = 22050) {
  const out = new Float32Array(seconds * sr);
  const period = (60 / bpm) * sr;
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.02;
  for (let i = 0; i < out.length; i++) out[i] = noise();
  for (let k = 0; offset * sr + k * period < out.length; k++) {
    const start = Math.round(offset * sr + k * period);
    const accent = k % 4 === 0 ? 1 : 0.6;
    for (let i = 0; i < 600 && start + i < out.length; i++) out[start + i] += accent * Math.exp(-i / 120) * Math.sin(i * 0.9);
  }
  return out;
}

describe("DJ analysis", () => {
  it.each([
    [128, 0.3],
    [93, 0.12],
    [174, 0.05],
  ])("finds %s BPM and the first beat", (bpm, offset) => {
    const g = detectBeatgrid([clicks(bpm, offset, 30)], 22050)!;
    expect(g.bpm).toBeCloseTo(bpm, 0);
    const len = 60 / bpm;
    const err = Math.abs(((g.firstBeat - offset + len / 2) % len) - len / 2);
    expect(err).toBeLessThan(0.025);
  });
  it("returns null for silence or very short audio", () => {
    expect(detectBeatgrid([new Float32Array(22050)], 22050)).toBeNull();
  });
  it("snaps, phases and taps", () => {
    const g = { bpm: 120, firstBeat: 0.25 };
    expect(snapToBeat(g, 1.3)).toBeCloseTo(1.25);
    expect(snapToBeat(g, 1.6, true)).toBeCloseTo(1.75);
    expect(beatPhase(g, 0.5)).toBeCloseTo(0.5);
    expect(tapTempo([0, 0.5, 1, 1.5])).toBe(120);
    expect(tapTempo([0, 0.5])).toBeNull();
  });
  it("crossfades at constant power and computes peaks", () => {
    const [a, b] = crossfadeGains(0.5);
    expect(a * a + b * b).toBeCloseTo(1);
    expect(crossfadeGains(0)).toEqual([1, 0]);
    expect(crossfadeGains(0.5, true)).toEqual([1, 1]);
    const p = peaks([Float32Array.from([0, 0.5, -1, 0.25])], 2);
    expect(Array.from(p)).toEqual([0.5, 1]);
  });
});
