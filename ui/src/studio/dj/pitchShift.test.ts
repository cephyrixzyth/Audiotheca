import { describe, expect, it } from "vitest";
import { PitchShifter } from "./pitchShift";

const RATE = 48000;

function run(shifter: PitchShifter, signal: Float32Array) {
  const out = new Float32Array(signal.length);
  for (let start = 0; start < signal.length; start += 128) {
    const block = signal.subarray(start, start + 128);
    const left = new Float32Array(block.length);
    const right = new Float32Array(block.length);
    shifter.process([block, block], [left, right]);
    out.set(left, start);
  }
  return out;
}

function frequency(signal: Float32Array, from: number) {
  let crossings = 0;
  let first = -1;
  let last = -1;
  for (let i = from + 1; i < signal.length; i++) {
    if (signal[i - 1] < 0 && signal[i] >= 0) {
      if (first < 0) first = i;
      last = i;
      crossings++;
    }
  }
  return ((crossings - 1) * RATE) / (last - first);
}

const sine = (hz: number, seconds: number) => Float32Array.from({ length: RATE * seconds }, (_, i) => Math.sin((2 * Math.PI * hz * i) / RATE) * 0.5);

describe("key lock pitch shifter", () => {
  it("passes audio through unchanged at ratio 1, delayed by its latency", () => {
    const shifter = new PitchShifter(RATE);
    let seed = 3;
    const noise = Float32Array.from({ length: RATE }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5);
    const out = run(shifter, noise);
    let worst = 0;
    for (let i = shifter.latency + 4096; i < noise.length; i++) worst = Math.max(worst, Math.abs(out[i] - noise[i - shifter.latency]));
    expect(worst).toBeLessThan(1e-5);
  });

  it.each([2 ** (1 / 12), 1 / 1.08, 1.5])("shifts pitch by a ratio of %s", (ratio) => {
    const shifter = new PitchShifter(RATE);
    shifter.ratio = ratio;
    const out = run(shifter, sine(440, 2));
    expect(frequency(out, RATE / 2) / (440 * ratio)).toBeCloseTo(1, 2);
  });

  it("keeps a steady level while shifting", () => {
    const shifter = new PitchShifter(RATE);
    shifter.ratio = 1.06;
    const out = run(shifter, sine(220, 2));
    let energy = 0;
    for (let i = RATE / 2; i < out.length; i++) energy += out[i] * out[i];
    const rms = Math.sqrt(energy / (out.length - RATE / 2));
    expect(rms).toBeGreaterThan(0.3);
    expect(rms).toBeLessThan(0.42);
  });
});
