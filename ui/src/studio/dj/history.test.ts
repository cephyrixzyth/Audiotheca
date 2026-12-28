import { describe, expect, it } from "vitest";
import { clockText, cueSheet, mixOffsets, PlayTracker, setPlaylist, tracklistCsv, tracklistText, type OnAir } from "./history";

const deck = (over: Partial<OnAir> = {}): OnAir => ({ deck: "A", trackKey: "lib:/m/Artist - One.mp3", name: "Artist - One.mp3", gain: 1, playing: true, bpm: 124, key: "8A", path: "/m/Artist - One.mp3", duration: 300, ...over });

describe("PlayTracker", () => {
  it("logs a track after ten seconds in the mix, timed from when it was first heard", () => {
    const tracker = new PlayTracker();
    expect(tracker.tick(1000, [deck()])).toEqual([]);
    expect(tracker.tick(10_999, [deck()])).toEqual([]);
    const [entry] = tracker.tick(11_000, [deck()]);
    expect(entry).toMatchObject({ trackKey: "lib:/m/Artist - One.mp3", at: 1000, deck: "A", bpm: 124 });
    expect(tracker.tick(30_000, [deck()])).toEqual([]);
  });

  it("does not count a deck that is cued but faded out, and restarts the clock when it drops out", () => {
    const tracker = new PlayTracker();
    tracker.tick(0, [deck({ gain: 0.05 })]);
    expect(tracker.tick(20_000, [deck({ gain: 0.05 })])).toEqual([]);
    tracker.tick(21_000, [deck()]);
    tracker.tick(25_000, [deck({ playing: false })]);
    tracker.tick(26_000, [deck()]);
    expect(tracker.tick(35_000, [deck()])).toEqual([]);
    expect(tracker.tick(36_000, [deck()])[0].at).toBe(26_000);
  });

  it("counts the next track on the same deck", () => {
    const tracker = new PlayTracker();
    tracker.tick(0, [deck()]);
    expect(tracker.tick(10_000, [deck()])).toHaveLength(1);
    const next = deck({ trackKey: "lib:/m/Two.mp3", name: "Two.mp3" });
    tracker.tick(11_000, [next]);
    expect(tracker.tick(21_000, [next])).toHaveLength(1);
  });
});

describe("exports", () => {
  const entries = [
    { trackKey: "a", name: "DJ One - First.mp3", deck: "A", at: 1_000, bpm: 120, key: "8A", path: "/m/a.mp3", duration: 200 },
    { trackKey: "b", name: "Second Tune.flac", deck: "B", at: 95_500, bpm: 122, key: null },
    { trackKey: "c", name: "Late, \"quoted\".wav", deck: "A", at: 3_700_000, bpm: null, key: "9A" },
  ];

  it("times tracks from the recording start and keeps the one already playing at 0", () => {
    const timed = mixOffsets(entries, 5_000);
    expect(timed.map((item) => [item.entry.trackKey, item.offset])).toEqual([["a", 0], ["b", 90.5], ["c", 3695]]);
    expect(mixOffsets(entries, 100_000).map((item) => item.entry.trackKey)).toEqual(["b", "c"]);
  });

  it("writes a tracklist, CSV and CUE sheet", () => {
    const timed = mixOffsets(entries, 1_000);
    expect(tracklistText(timed)).toBe("01. 00:00 DJ One - First\n02. 01:34 Second Tune\n03. 1:01:39 Late, \"quoted\"\n");
    const csv = tracklistCsv(timed).split("\r\n");
    expect(csv[0]).toBe("#,Start,Played at,Deck,Artist,Title,BPM,Key,File");
    expect(csv[1]).toContain(",DJ One,First,120.0,8A,/m/a.mp3");
    expect(csv[3]).toContain("\"Late, \"\"quoted\"\"\"");
    const cue = cueSheet(timed, "Mix.webm", "Friday", "Me");
    expect(cue).toContain('FILE "Mix.webm" WAVE');
    expect(cue).toContain("  TRACK 02 AUDIO\r\n    TITLE \"Second Tune\"\r\n    INDEX 01 01:34:38");
    expect(cue).toContain('    PERFORMER "DJ One"');
    expect(clockText(59.9)).toBe("00:59");
  });

  it("writes an M3U8 playlist of the set", () => {
    expect(setPlaylist(entries.slice(0, 2))).toBe("#EXTM3U\n#EXTINF:200,DJ One - First\n/m/a.mp3\n#EXTINF:-1,Second Tune\nSecond Tune.flac\n");
  });

  it("guards CSV cells against formulas", () => {
    const csv = tracklistCsv([{ entry: { ...entries[0], name: "=HYPERLINK(1).mp3" }, offset: 0 }]);
    expect(csv).toContain("\"'=HYPERLINK(1)\"");
  });
});
