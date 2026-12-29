import { describe, expect, it } from "vitest";
import {
  EQ_FREQUENCIES,
  EQ_PRESETS,
  chapterAt,
  clampGain,
  crossfadeGains,
  formatTime,
  indexAfterMove,
  lyricIndexAt,
  moveItem,
  nextIndex,
  playbackFormat,
  previousIndex,
  replayGainLinear,
  shuffled,
} from "./listenLogic";

const tags = { rg_track_gain: -6, rg_album_gain: -3, rg_track_peak: 0.5, rg_album_peak: 0.9 };

describe("replayGainLinear", () => {
  it("is unity when off", () => expect(replayGainLinear(tags, "off")).toBe(1));
  it("uses track gain", () => expect(replayGainLinear(tags, "track")).toBeCloseTo(Math.pow(10, -6 / 20)));
  it("uses album gain in album mode and auto mode within an album", () => {
    expect(replayGainLinear(tags, "album")).toBeCloseTo(Math.pow(10, -3 / 20));
    expect(replayGainLinear(tags, "auto", { sameAlbumAsNeighbour: true })).toBeCloseTo(Math.pow(10, -3 / 20));
    expect(replayGainLinear(tags, "auto", { sameAlbumAsNeighbour: false })).toBeCloseTo(Math.pow(10, -6 / 20));
  });
  it("keeps peaks under full scale", () => {
    const loud = { rg_track_gain: 10, rg_album_gain: null, rg_track_peak: 0.8, rg_album_peak: null };
    expect(replayGainLinear(loud, "track")).toBeCloseTo(1 / 0.8);
    expect(replayGainLinear(loud, "track", { preventClipping: false })).toBeCloseTo(Math.pow(10, 0.5));
  });
  it("uses the fallback for untagged songs", () => {
    const none = { rg_track_gain: null, rg_album_gain: null, rg_track_peak: null, rg_album_peak: null };
    expect(replayGainLinear(none, "track", { fallbackDb: -6 })).toBeCloseTo(Math.pow(10, -6 / 20));
  });
});

describe("queue order", () => {
  it("steps forward with repeat modes", () => {
    expect(nextIndex(0, 3, "off")).toBe(1);
    expect(nextIndex(2, 3, "off")).toBe(-1);
    expect(nextIndex(2, 3, "all")).toBe(0);
    expect(nextIndex(1, 3, "one")).toBe(1);
    expect(previousIndex(0, 3, "all")).toBe(2);
    expect(previousIndex(0, 3, "off")).toBe(0);
  });
  it("shuffles but keeps the current song first", () => {
    const out = shuffled([1, 2, 3, 4, 5], 2, () => 0);
    expect(out[0]).toBe(3);
    expect([...out].sort()).toEqual([1, 2, 3, 4, 5]);
  });
  it("moves items and tracks the playing index", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(indexAfterMove(0, 0, 2)).toBe(2);
    expect(indexAfterMove(2, 0, 3)).toBe(1);
    expect(indexAfterMove(1, 3, 0)).toBe(2);
    expect(indexAfterMove(1, 2, 3)).toBe(1);
  });
});

describe("lyrics and chapters", () => {
  const lines = [{ start: 1000 }, { start: 3500 }, { start: 8000 }];
  it("finds the current line", () => {
    expect(lyricIndexAt(lines, 0)).toBe(-1);
    expect(lyricIndexAt(lines, 1000)).toBe(0);
    expect(lyricIndexAt(lines, 5000)).toBe(1);
    expect(lyricIndexAt(lines, 99999)).toBe(2);
  });
  it("finds the current chapter", () => {
    expect(chapterAt([{ start: 0 }, { start: 60 }], 61)).toBe(1);
  });
});

describe("misc", () => {
  it("formats times", () => {
    expect(formatTime(65)).toBe("1:05");
    expect(formatTime(3725)).toBe("1:02:05");
    expect(formatTime(Number.NaN)).toBe("0:00");
  });
  it("crossfades at equal power", () => {
    const [a, b] = crossfadeGains(0.5);
    expect(a * a + b * b).toBeCloseTo(1);
    expect(crossfadeGains(0)).toEqual([1, 0]);
  });
  it("asks for a transcode only when the browser can't play the file", () => {
    expect(playbackFormat("flac")).toBeUndefined();
    expect(playbackFormat("ape")).toBe("opus");
    expect(playbackFormat("opus", true)).toBe("mp3");
  });
  it("has a gain for every band in every preset", () => {
    for (const gains of Object.values(EQ_PRESETS)) expect(gains).toHaveLength(EQ_FREQUENCIES.length);
    expect(clampGain(40)).toBe(12);
  });
});
