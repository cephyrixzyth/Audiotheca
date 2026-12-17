import { describe, expect, it } from "vitest";
import { emptySession, newClip, newTrack } from "./model";
import type { Session } from "./model";
import { libraryPathOf, swapClipSource } from "./swapSound";
import { parseSession } from "./validate";

function session(): Session {
  const s = emptySession();
  s.sources = [
    { id: "a", name: "kick.wav", duration: 2, library: "/lib/kick.wav" },
    { id: "r", name: "kick (stretched)", duration: 3, origin: { from: "a", speed: 0.66, semitones: 0 } },
    { id: "u", name: "upload.wav", duration: 1 },
  ];
  const t = newTrack("t", "Drums", 0);
  t.clips = [
    { ...newClip("c1", s.sources[0], 4), offset: 0.5, length: 1.5, gain: 0.5, fadeIn: 0.1, link: "L" },
    { ...newClip("c2", s.sources[0], 8), offset: 0.5, length: 1.5, link: "L" },
    newClip("c3", s.sources[1], 12),
    newClip("c4", s.sources[2], 16),
  ];
  s.tracks = [t];
  return s;
}

describe("swap a clip's sound", () => {
  it("finds the library file, following renders back", () => {
    const s = session();
    const clips = s.tracks[0].clips;
    expect(libraryPathOf(s, clips[0])).toBe("/lib/kick.wav");
    expect(libraryPathOf(s, clips[2])).toBe("/lib/kick.wav");
    expect(libraryPathOf(s, clips[3])).toBeUndefined();
  });

  it("keeps place and mix, plays the new sound from its start, and updates linked copies", () => {
    const s = session();
    const next = swapClipSource(s, "c1", { id: "n", name: "kick2.wav", duration: 0.8, library: "/lib/kick2.wav" });
    const [c1, c2, c3] = next.tracks[0].clips;
    expect(next.sources.map((x) => x.id)).toContain("n");
    expect(c1).toMatchObject({ sourceId: "n", name: "kick2.wav", start: 4, offset: 0, length: 0.8, gain: 0.5, fadeIn: 0.1 });
    expect(c2).toMatchObject({ sourceId: "n", start: 8, length: 0.8 });
    expect(c3.sourceId).toBe("r");
    expect(swapClipSource(s, "c3", { id: "m", name: "m", duration: 9 }).tracks[0].clips[2].length).toBe(3);
  });

  it("keeps the library path when a project is reopened", () => {
    const s = session();
    const parsed = parseSession(JSON.parse(JSON.stringify(s)));
    expect(parsed.sources[0].library).toBe("/lib/kick.wav");
    expect(parsed.sources[2].library).toBeUndefined();
  });
});
