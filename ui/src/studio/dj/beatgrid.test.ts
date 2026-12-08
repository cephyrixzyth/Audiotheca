import { describe, expect, it } from "vitest";
import { detectBeatgrid } from "./beatgrid";

function clicks(bpm: number, offset: number, seconds: number, sampleRate = 22050) {
  const out = new Float32Array(seconds * sampleRate);
  const period = (60 / bpm) * sampleRate;
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.02;
  for (let i = 0; i < out.length; i++) out[i] = noise();
  for (let k = 0; offset * sampleRate + k * period < out.length; k++) {
    const start = Math.round(offset * sampleRate + k * period);
    const accent = k % 4 === 0 ? 1 : 0.6;
    for (let i = 0; i < 600 && start + i < out.length; i++) out[start + i] += accent * Math.exp(-i / 120) * Math.sin(i * 0.9);
  }
  return out;
}

describe("DJ beat grid", () => {
  it.each([
    [128, 0.3],
    [93, 0.12],
    [174, 0.05],
  ])("finds %s BPM and the first beat", (bpm, offset) => {
    const grid = detectBeatgrid([clicks(bpm, offset, 30)], 22050)!;
    expect(grid.bpm).toBeCloseTo(bpm, 0);
    const beat = 60 / bpm;
    const error = Math.abs(((grid.firstBeat - offset + beat / 2) % beat) - beat / 2);
    expect(error).toBeLessThan(0.025);
  });

  it("returns null for silence or very short audio", () => {
    expect(detectBeatgrid([new Float32Array(22050)], 22050)).toBeNull();
    expect(detectBeatgrid([new Float32Array(22050 * 10)], 22050)).toBeNull();
  });
});
