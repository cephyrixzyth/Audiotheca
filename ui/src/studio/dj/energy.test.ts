import { describe, expect, it } from "vitest";
import type { BandPeaks } from "./bands";
import { detectPhrases, energyLevel, outroStart, phraseAt } from "./energy";

/** Band peaks for a track at `bpm`, with a kick on every beat in the loud sections. */
function track(seconds: number, bpm: number, level: (time: number) => number, kick: (time: number) => boolean): BandPeaks {
  const rate = 150;
  const bins = seconds * rate;
  const low = new Float32Array(bins), mid = new Float32Array(bins), high = new Float32Array(bins);
  const beat = 60 / bpm;
  for (let i = 0; i < bins; i++) {
    const time = i / rate;
    const phase = (time % beat) / beat;
    const amount = level(time);
    const hit = kick(time) && phase < 0.1;
    low[i] = amount * (hit ? 0.9 : 0.1);
    mid[i] = amount * (0.25 + (hit ? 0.3 : 0));
    high[i] = amount * (0.1 + (phase > 0.45 && phase < 0.55 ? 0.3 : 0));
  }
  return { rate, low, mid, high };
}

describe("energy", () => {
  it("scores a loud, busy track above a quiet one", () => {
    const loud = energyLevel(track(60, 128, () => 0.9, () => true))!;
    const quiet = energyLevel(track(60, 128, () => 0.05, () => false))!;
    expect(loud).toBeGreaterThanOrEqual(7);
    expect(quiet).toBeLessThanOrEqual(3);
    expect(energyLevel({ rate: 150, low: new Float32Array(100), mid: new Float32Array(100), high: new Float32Array(100) })).toBeNull();
  });

  it("finds intro, drop, breakdown and outro on 8-bar phrases", () => {
    const bpm = 120; // 2 s a bar, 16 s an 8-bar phrase
    const shape = (time: number) => time < 16 ? 0.25 : time < 48 ? 0.9 : time < 64 ? 0.3 : time < 96 ? 0.9 : 0.25;
    const kicks = (time: number) => (time >= 16 && time < 48) || (time >= 64 + 8 && time < 96) || time >= 96;
    const bands = track(112, bpm, shape, (time) => kicks(time) || time < 16);
    const phrases = detectPhrases(bands, 112, bpm, 0);
    expect(phrases.map((phrase) => phrase.label)).toEqual(["intro", "drop", "breakdown", "drop", "outro"]);
    expect(phrases[1]).toMatchObject({ start: 16, end: 48, bars: 16 });
    expect(outroStart(phrases)).toBe(96);
    expect(phraseAt(phrases, 50)?.label).toBe("breakdown");
    expect(detectPhrases(bands, 112, null, null)).toEqual([]);
  });
});
