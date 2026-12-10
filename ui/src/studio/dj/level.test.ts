import { describe, expect, it } from "vitest";
import { autoTrim } from "./level";

const sine = (amplitude: number, seconds = 2, rate = 22050) =>
  Float32Array.from({ length: rate * seconds }, (_, i) => Math.sin((2 * Math.PI * 220 * i) / rate) * amplitude);

describe("DJ auto level", () => {
  it("cuts a loud track to the target", () => {
    // RMS of a full-scale sine is -3 dBFS.
    expect(autoTrim([sine(1)])).toBeCloseTo(-9, 0);
  });

  it("boosts a quiet track without lifting its peak past full scale", () => {
    // Peak -20 dBFS, RMS -23 dBFS: a +11 dB boost is capped at the +9 dB trim limit.
    expect(autoTrim([sine(0.1)])).toBe(9);
    // Peak -6 dBFS, RMS -9 dBFS: wants -3 dB.
    expect(autoTrim([sine(0.5)])).toBeCloseTo(-3, 0);
    // A short spike limits the boost to the headroom it leaves.
    const spiky = sine(0.1);
    spiky[100] = 0.5;
    expect(autoTrim([spiky])).toBeCloseTo(6, 0);
  });

  it("ignores silence and returns 0 for an empty track", () => {
    const padded = new Float32Array(22050 * 6);
    padded.set(sine(0.5), 22050 * 2);
    expect(autoTrim([padded])).toBeCloseTo(-3, 0);
    expect(autoTrim([new Float32Array(1000)])).toBe(0);
    expect(autoTrim([])).toBe(0);
  });
});
