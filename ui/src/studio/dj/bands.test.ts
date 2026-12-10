import { describe, expect, it } from "vitest";
import { bandPeaks } from "./bands";

const tone = (hz: number, rate = 44100, seconds = 1) =>
  Float32Array.from({ length: rate * seconds }, (_, i) => 0.8 * Math.sin(2 * Math.PI * hz * i / rate));
const mean = (values: Float32Array) => values.reduce((sum, value) => sum + value, 0) / values.length;

describe("bandPeaks", () => {
  it("bins at the requested rate", () => {
    const bands = bandPeaks([tone(100, 8000, 2)], 8000, 50);
    expect(bands.low).toHaveLength(100);
    expect(bands.rate).toBeCloseTo(50);
  });
  it("puts a bass tone in the low band and a hiss-range tone in the high band", () => {
    const bass = bandPeaks([tone(60)], 44100, 20);
    expect(mean(bass.low)).toBeGreaterThan(mean(bass.high) * 3);
    const treble = bandPeaks([tone(6000)], 44100, 20);
    expect(mean(treble.high)).toBeGreaterThan(mean(treble.low) * 3);
  });
  it("handles silence and empty input", () => {
    expect(bandPeaks([new Float32Array(800)], 8000).low.every((value) => value === 0)).toBe(true);
    expect(bandPeaks([], 8000).low).toHaveLength(1);
  });
});
