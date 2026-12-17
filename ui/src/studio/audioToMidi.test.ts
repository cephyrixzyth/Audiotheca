import { describe, expect, it } from "vitest";
import { DRUM_NOTES, drumsToNotes, hzToMidi, melodyToNotes, yinPitch } from "./audioToMidi";

const RATE = 44100;

function tones(seq: [midi: number, seconds: number][], gap = 0.05): Float32Array {
  const total = seq.reduce((s, [, d]) => s + d + gap, 0);
  const out = new Float32Array(Math.round(total * RATE));
  let at = 0;
  for (const [midi, seconds] of seq) {
    const hz = 440 * 2 ** ((midi - 69) / 12);
    const n = Math.round(seconds * RATE);
    const start = Math.round(at * RATE);
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / 200, (n - i) / 200);
      out[start + i] = 0.5 * env * (Math.sin((2 * Math.PI * hz * i) / RATE) + 0.3 * Math.sin((4 * Math.PI * hz * i) / RATE));
    }
    at += seconds + gap;
  }
  return out;
}

describe("audio to MIDI", () => {
  it("finds the pitch of a tone", () => {
    const frame = tones([[57, 0.1]]).subarray(500, 1012);
    expect(Math.round(hzToMidi(yinPitch(frame, RATE)))).toBe(57);
  });

  it("turns a melody into notes with the right pitches and timing", () => {
    const notes = melodyToNotes(tones([[60, 0.3], [64, 0.3], [67, 0.3], [72, 0.4]]), RATE);
    expect(notes.map((n) => n.pitch)).toEqual([60, 64, 67, 72]);
    expect(notes[1].time).toBeGreaterThan(0.3);
    expect(notes[1].time).toBeLessThan(0.42);
    expect(notes[3].length).toBeGreaterThan(0.3);
  });

  it("returns nothing for silence", () => {
    expect(melodyToNotes(new Float32Array(RATE), RATE)).toEqual([]);
  });

  it("sorts drum hits into kick, snare and hi-hat", () => {
    const out = new Float32Array(RATE * 2);
    let seed = 5;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const hit = (at: number, kind: "kick" | "snare" | "hat") => {
      const start = Math.round(at * RATE);
      for (let i = 0; i < RATE * 0.15; i++) {
        const t = i / RATE;
        let v = 0;
        if (kind === "kick") v = Math.sin(2 * Math.PI * 55 * t) * Math.exp(-t / 0.08);
        if (kind === "snare") v = (0.6 * Math.sin(2 * Math.PI * 200 * t) + 0.5 * noise()) * Math.exp(-t / 0.05);
        if (kind === "hat") {
          const n = noise();
          v = (n - (out[start + i - 1] ?? 0) * 0) * Math.exp(-t / 0.01);
          v = i % 2 ? v : -v;
        }
        out[start + i] += 0.8 * v;
      }
    };
    hit(0.1, "kick");
    hit(0.6, "snare");
    hit(1.1, "hat");
    hit(1.6, "kick");
    const notes = drumsToNotes(out, RATE);
    expect(notes.map((n) => n.pitch)).toEqual([DRUM_NOTES.kick, DRUM_NOTES.snare, DRUM_NOTES.hat, DRUM_NOTES.kick]);
  });
});
