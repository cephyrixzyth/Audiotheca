import { describe, expect, it } from "vitest";
import { camelotName, detectKey, harmonicMatch, keyName, shiftKey } from "./key";

const RATE = 22050;
const midiHz = (note: number) => 440 * 2 ** ((note - 69) / 12);

function chords(progression: number[][], seconds = 2) {
  const out = new Float32Array(progression.length * seconds * RATE * 2);
  const part = seconds * RATE;
  for (let repeat = 0; repeat < 2; repeat++) {
    progression.forEach((notes, index) => {
      const offset = (repeat * progression.length + index) * part;
      for (const note of notes) {
        for (let harmonic = 1; harmonic <= 3; harmonic++) {
          const step = (2 * Math.PI * midiHz(note) * harmonic) / RATE;
          for (let i = 0; i < part; i++) out[offset + i] += Math.sin(step * i) * 0.15 / harmonic;
        }
      }
    });
  }
  return out;
}

describe("DJ key detection", () => {
  it("finds C major from I-IV-V-I", () => {
    const key = detectKey([chords([[48, 60, 64, 67], [53, 60, 65, 69], [55, 59, 62, 67], [48, 60, 64, 67]])], RATE);
    expect(key && keyName(key)).toBe("C");
    expect(key && camelotName(key)).toBe("8B");
  });

  it("finds A minor from i-iv-V-i", () => {
    const key = detectKey([chords([[45, 57, 60, 64], [50, 57, 62, 65], [52, 56, 59, 64], [45, 57, 60, 64]])], RATE);
    expect(key && keyName(key)).toBe("Am");
    expect(key && camelotName(key)).toBe("8A");
  });

  it("returns null for silence", () => {
    expect(detectKey([new Float32Array(RATE * 10)], RATE)).toBeNull();
  });

  it("names Camelot positions, shifts keys with speed and finds harmonic neighbours", () => {
    expect(camelotName({ tonic: 7, mode: "major" })).toBe("9B");
    expect(camelotName({ tonic: 11, mode: "major" })).toBe("1B");
    expect(camelotName({ tonic: 4, mode: "minor" })).toBe("9A");
    expect(keyName(shiftKey({ tonic: 0, mode: "major" }, 2 ** (1 / 12)))).toBe("D♭");
    expect(keyName(shiftKey({ tonic: 0, mode: "minor" }, 0.94))).toBe("Bm");
    const c = { tonic: 0, mode: "major" } as const;
    expect(harmonicMatch(c, { tonic: 9, mode: "minor" })).toBe(true);
    expect(harmonicMatch(c, { tonic: 7, mode: "major" })).toBe(true);
    expect(harmonicMatch(c, { tonic: 5, mode: "major" })).toBe(true);
    expect(harmonicMatch(c, { tonic: 11, mode: "major" })).toBe(false);
    expect(harmonicMatch(c, { tonic: 2, mode: "major" })).toBe(false);
    expect(harmonicMatch(c, { tonic: 4, mode: "minor" })).toBe(false);
  });
});
