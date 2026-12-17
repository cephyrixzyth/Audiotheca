import { describe, expect, it } from "vitest";
import { compileNamePattern, stemOf, tagsFromName } from "./nameTags";
import type { NamePattern } from "./nameTags";

const compile = (p: string) => compileNamePattern(p) as NamePattern;

describe("tags from file names", () => {
  it("reads fields around literal text and ignores the extension", () => {
    const p = compile("{artist} - {title}");
    expect(tagsFromName("/music/Acme - Night Drive.flac", p)).toEqual({ artist: "Acme", title: "Night Drive" });
    expect(tagsFromName("/music/NoDash.wav", p)).toBeNull();
  });

  it("matches literal text whatever its case, and skips {_}", () => {
    const p = compile("{title}_{bpm}BPM_{key}");
    expect(tagsFromName("kick_120bpm_C.wav", p)).toEqual({ title: "kick", bpm: "120", key: "C" });
    expect(tagsFromName("C:\\Packs\\x - Snare.wav", compile("{_} - {title}"))).toEqual({ title: "Snare" });
  });

  it("explains a bad pattern", () => {
    expect(compileNamePattern("")).toHaveProperty("error");
    expect(compileNamePattern("no fields")).toHaveProperty("error");
    expect(compileNamePattern("{a}{b}")).toHaveProperty("error");
    expect(compileNamePattern("{a} - {a}")).toHaveProperty("error");
    expect(compileNamePattern("{} - x")).toHaveProperty("error");
    expect(compileNamePattern("{a} - {b")).toHaveProperty("error");
    expect(compileNamePattern("{title} (x.y)")).not.toHaveProperty("error");
  });

  it("keeps dotted names whole", () => {
    expect(stemOf("/a/.hidden")).toBe(".hidden");
    expect(stemOf("v1.2 mix.wav")).toBe("v1.2 mix");
  });
});
