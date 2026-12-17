import { describe, expect, it } from "vitest";
import { CLIP_RANGE_MIME, readLibraryDrop } from "./libraryDrag";

const transfer = (values: Record<string, string>) => ({ getData: (type: string) => values[type] ?? "" });

describe("library drags into Studio", () => {
  it("reads a selected range", () => {
    expect(readLibraryDrop(transfer({ [CLIP_RANGE_MIME]: JSON.stringify({ path: "/l/kick.wav", start: 0.25, end: 0.5 }) }))).toEqual({
      path: "/l/kick.wav",
      trim: [0.25, 0.5],
    });
  });

  it("drops the trim for the whole sound or a bad range", () => {
    expect(readLibraryDrop(transfer({ [CLIP_RANGE_MIME]: JSON.stringify({ path: "/l/a.wav", start: 0, end: 1 }) }))?.trim).toBeUndefined();
    expect(readLibraryDrop(transfer({ [CLIP_RANGE_MIME]: JSON.stringify({ path: "/l/a.wav", start: 0.6, end: 0.2 }) }))?.trim).toBeUndefined();
  });

  it("takes a plain library path only when it is audio", () => {
    expect(readLibraryDrop(transfer({ "application/x-audiotheca-path": "/l/pad.flac" }))).toEqual({ path: "/l/pad.flac" });
    expect(readLibraryDrop(transfer({ "application/x-audiotheca-path": "/l/readme.txt" }))).toBeNull();
    expect(readLibraryDrop(transfer({ [CLIP_RANGE_MIME]: "not json" }))).toBeNull();
  });
});
