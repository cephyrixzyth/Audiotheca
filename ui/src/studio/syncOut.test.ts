import { describe, expect, it } from "vitest";
import { fullFrame, quarterFrames, songPosition, SyncSender, type ClockReading } from "./syncOut";

function rig(reading: Partial<ClockReading>, options = { clock: true, mtc: 0 as const, markerChannel: 0 }, markers: { time: number }[] = []) {
  let now = 1000;
  const sent: { data: number[]; at: number }[] = [];
  let r: ClockReading = { playing: true, quarter: 0, bpm: 120, seconds: 0, barQuarters: 4, ...reading };
  const sender = new SyncSender({ send: (data, at = now) => sent.push({ data, at }) }, () => r, options, () => markers, () => now);
  const advance = (ms: number) => {
    for (let t = 0; t < ms; t += 10) {
      now += 10;
      r = { ...r, quarter: r.quarter + (10 * r.bpm) / 60000, seconds: r.seconds + 0.01 };
      sender.tick();
    }
  };
  return { sender, sent, advance, set: (p: Partial<ClockReading>) => (r = { ...r, ...p }), at: () => now };
}

describe("MIDI sync out", () => {
  it("encodes time code quarter frames and full frames", () => {
    // 01:02:03:04 at 25 fps.
    const frame = ((1 * 60 + 2) * 60 + 3) * 25 + 4;
    expect(quarterFrames(frame, 25).map((m) => m[1])).toEqual([0x04, 0x10, 0x23, 0x30, 0x42, 0x50, 0x61, 0x72]);
    expect(fullFrame(3723 + 4 / 25, 25)).toEqual([0xf0, 0x7f, 0x7f, 0x01, 0x01, 0x21, 2, 3, 4, 0xf7]);
    expect(songPosition(2.5)).toEqual([0xf2, 10, 0]);
    expect(songPosition(64)).toEqual([0xf2, 0, 2]);
  });

  it("sends 24 clock pulses per quarter note, starting with Start on a bar line", () => {
    const { sent, advance } = rig({ quarter: 1 });
    advance(3000);
    const start = sent.findIndex((m) => m.data[0] === 0xfa);
    expect(sent[0].data).toEqual(songPosition(4));
    expect(start).toBeGreaterThan(0);
    const pulses = sent.filter((m) => m.data[0] === 0xf8);
    // Start waits for bar 2 (quarter 4, 1.5 s in at 120 BPM); 1.5 s more is 3 quarters.
    expect(sent[start].at).toBeCloseTo(1000 + 1500, -1);
    expect(pulses.length).toBeGreaterThanOrEqual(72);
    expect(pulses[24].at - pulses[0].at).toBeCloseTo(500, 0);
  });

  it("stops the clock when playback stops and restarts on a jump", () => {
    const { sent, advance, set } = rig({});
    advance(600);
    set({ quarter: 32, seconds: 16 });
    advance(100);
    expect(sent.some((m) => m.data[0] === 0xfc)).toBe(true);
    expect(sent.filter((m) => m.data[0] === 0xf2).map((m) => m.data)).toContainEqual(songPosition(36));
    set({ playing: false });
    advance(20);
    expect(sent[sent.length - 1].data).toEqual([0xfc]);
  });

  it("sends time code and a note for each marker passed", () => {
    const { sent, advance } = rig({}, { clock: false, mtc: 25, markerChannel: 16 }, [{ time: 0.5 }, { time: 5 }]);
    advance(1000);
    expect(sent[0].data[0]).toBe(0xf0);
    const qf = sent.filter((m) => m.data[0] === 0xf1);
    expect(qf.length).toBeGreaterThanOrEqual(96);
    expect(qf.slice(0, 8).map((m) => m.data[1] >> 4)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(sent.filter((m) => m.data[0] === 0x9f)).toEqual([{ data: [0x9f, 0, 100], at: expect.any(Number) }]);
    expect(sent.some((m) => m.data[0] === 0xf8)).toBe(false);
  });
});

describe("sync sources", () => {
  it("counts quarter notes across a tempo map", async () => {
    const { studioQuarters } = await import("./syncOut");
    expect(studioQuarters([{ time: 0, tempo: 120 }, { time: 4, tempo: 60 }], 6)).toBeCloseTo(10);
    expect(studioQuarters([{ time: 0, tempo: 120 }], 0)).toBe(0);
  });

  it("follows the playing deck, or the crossfader side when both play", async () => {
    const { followedDeck, deckReading } = await import("./syncOut");
    const deck = (playing: boolean) => ({ playing, position: 10, bpm: 120, speed: 1.05, beatOrigin: 0.5 });
    expect(followedDeck({ A: deck(false), B: deck(true) }, "auto", -1)).toBe("B");
    expect(followedDeck({ A: deck(true), B: deck(true) }, "auto", 0.4)).toBe("B");
    expect(followedDeck({ A: deck(true), B: deck(true) }, "auto", 0)).toBe("A");
    expect(followedDeck({ A: deck(true), B: deck(true) }, "B", -1)).toBe("B");
    const four = { A: deck(false), B: deck(true), C: deck(true), D: deck(true) };
    expect(followedDeck(four, "auto", -0.5)).toBe("C");
    expect(followedDeck(four, "auto", 0.5)).toBe("B");
    expect(followedDeck(four, "auto", 0.5, { B: "thru" as const })).toBe("D");
    // With several crossfaders each deck is judged by its own.
    expect(followedDeck(four, "auto", (id) => (id === "B" || id === "D" ? -1 : 1))).toBe("B");
    expect(followedDeck({ B: deck(true), C: deck(true) }, "auto", () => -1, { B: "right", C: "left" })).toBe("C");
    expect(followedDeck({ A: deck(false), C: deck(false) }, "auto", 0)).toBe("A");
    expect(followedDeck(four, "E" as keyof typeof four, 0)).toBe("C");
    const r = deckReading(deck(true));
    expect(r.quarter).toBeCloseTo(19);
    expect(r.bpm).toBeCloseTo(126);
    expect(deckReading({ ...deck(true), bpm: null }).playing).toBe(false);
  });
});

describe("DJ control mirror", () => {
  it("maps the mixer to CCs and sends only changes", async () => {
    const { djControls, controlChanges } = await import("./syncOut");
    const deck = { volume: 1, filter: 0, eq: { low: 0, mid: 0, high: 0 }, echo: { amount: 0 }, playing: true };
    const mix = { crossfader: 0, master: 1, decks: { A: deck, B: { ...deck, playing: false, filter: -1 } } };
    const controls = djControls(mix);
    expect(controls.map((c) => c.cc)).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 30, 31, 32, 33, 34, 35, 36]);
    expect(controls.find((c) => c.label === "Crossfader")?.value).toBe(64);
    expect(controls.find((c) => c.label === "Deck B filter")?.value).toBe(0);
    expect(controls.find((c) => c.label === "Deck A low")?.value).toBe(92);
    const last = new Map<number, number>();
    expect(controlChanges(controls, last, 2)).toHaveLength(16);
    expect(controlChanges(controls, last, 2)).toEqual([]);
    const three = djControls({ ...mix, decks: { ...mix.decks, C: deck } });
    expect(three.filter((c) => c.label.startsWith("Deck C")).map((c) => c.cc)).toEqual([38, 39, 40, 41, 42, 43, 44]);
    const moved = djControls({ ...mix, crossfader: 1 });
    expect(controlChanges(moved, last, 2)).toEqual([[0xb1, 20, 127]]);
    const wide = djControls({ ...mix, booth: 1.5, crossfaders: [0, -1, 1] });
    expect(wide.slice(-3)).toEqual([
      { cc: 86, value: 127, label: "Booth" }, { cc: 87, value: 0, label: "Crossfader 2" }, { cc: 88, value: 127, label: "Crossfader 3" },
    ]);
  });
});
