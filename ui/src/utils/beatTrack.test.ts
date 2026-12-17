import { describe, expect, it } from "vitest";
import { tempoAlternatives, trackBeats } from "./beatTrack";

/** Short noisy clicks at a tempo, starting at an offset, with a quieter off-beat. */
function clicks(bpm: number, seconds: number, rate = 22050, offset = 0.1): Float32Array {
  const data = new Float32Array(Math.round(seconds * rate));
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const beat = 60 / bpm;
  for (let t = offset; t < seconds; t += beat / 2) {
    const on = Math.round((t - offset) / beat * 2) % 2 === 0;
    const start = Math.round(t * rate);
    for (let i = 0; i < rate * 0.02 && start + i < data.length; i++) data[start + i] = noise() * (on ? 0.9 : 0.3) * Math.exp(-i / (rate * 0.005));
  }
  return data;
}

describe("beat tracking", () => {
  it.each([90, 120, 128, 140, 174])("finds %i BPM", (bpm) => {
    const result = trackBeats(clicks(bpm, 20), 22050)!;
    expect(result).not.toBeNull();
    expect(Math.abs(result.bpm - bpm)).toBeLessThan(1.5);
  });

  it("places beats on the clicks", () => {
    const result = trackBeats(clicks(120, 20, 22050, 0.25), 22050)!;
    const near = result.beats.slice(2, 12).every((t) => Math.abs(((t - 0.25) / 0.5) - Math.round((t - 0.25) / 0.5)) < 0.08);
    expect(near).toBe(true);
    expect(result.confidence).toBeGreaterThan(0.2);
  });

  it("gives up on silence or very short audio", () => {
    expect(trackBeats(new Float32Array(22050 * 10), 22050)).toBeNull();
    expect(trackBeats(clicks(120, 1), 22050)).toBeNull();
  });

  it("offers half and double tempo", () => {
    expect(tempoAlternatives(140)).toEqual([70, 280]);
    expect(tempoAlternatives(60)).toEqual([120]);
  });
});
