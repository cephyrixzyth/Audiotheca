import { describe, expect, it } from "vitest";
import { parseProject } from "./index";
import { buildSession } from "./build";
import type { DecodedMedia } from "./build";
import { readCfb } from "./cfb";
import { parseFl } from "./closed";
import { decodeUrlPath } from "./types";
import type { ImportedProject } from "./types";
import { zipFiles } from "../encode";

const enc = (s: string) => new TextEncoder().encode(s);

describe("importer edge cases", () => {
  it("keeps a path whose percent signs are not URL escapes", () => {
    expect(decodeUrlPath("/media/Take%2001.wav")).toBe("/media/Take 01.wav");
    expect(decodeUrlPath("/media/100% wet.wav")).toBe("/media/100% wet.wav");
  });

  it("reads an OpenTimelineIO clip with a bare percent sign and no source range", async () => {
    const rt = (v: number) => ({ OTIO_SCHEMA: "RationalTime.1", value: v, rate: 48000 });
    const otio = {
      OTIO_SCHEMA: "Timeline.1",
      name: "Edit",
      tracks: {
        OTIO_SCHEMA: "Stack.1",
        children: [{
          OTIO_SCHEMA: "Track.1",
          kind: "Audio",
          name: "A1",
          children: [{
            OTIO_SCHEMA: "Clip.1",
            name: "fx",
            media_reference: {
              OTIO_SCHEMA: "ExternalReference.1",
              target_url: "file:///media/100% wet.wav",
              available_range: { start_time: rt(480000), duration: rt(96000) },
            },
          }],
        }],
      },
    };
    const p = await parseProject("cut.otio", enc(JSON.stringify(otio)));
    const c = p.tracks[0].clips[0];
    expect(c).toMatchObject({ start: 0, length: 2, offset: 0 });
    expect(c.kind === "audio" && c.media.name).toBe("100% wet.wav");
  });

  it("reads a DAWproject clip offset in the clip's own content time unit", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Project version="1.0">
  <Transport><Tempo unit="bpm" value="120"/></Transport>
  <Structure><Track contentType="audio" id="t1" name="Vox"><Channel id="c1" role="regular"/></Track></Structure>
  <Arrangement id="a"><Lanes timeUnit="beats"><Lanes track="t1"><Clips>
    <Clip time="4" duration="8" contentTimeUnit="seconds" playStart="1.5"><Audio sampleRate="44100" channels="2" duration="10"><File path="audio/vox.wav"/></Audio></Clip>
  </Clips></Lanes></Lanes></Arrangement>
</Project>`;
    const zip = new Uint8Array(await (await zipFiles([{ name: "project.xml", blob: new Blob([xml]) }])).arrayBuffer());
    const p = await parseProject("x.dawproject", zip);
    expect(p.tracks[0].clips[0]).toMatchObject({ start: 2, length: 4, offset: 1.5 });
  });

  it("skips clips and tempo points whose numbers are not usable", () => {
    const media = { key: "a.wav", name: "a.wav", path: "a.wav" };
    const clip = (start: number, length: number) => ({ kind: "audio" as const, name: "a", start, length, offset: 0, media });
    const p = {
      format: "Test", support: "full", name: "t", tempo: 120,
      tempoChanges: [{ time: Number.NaN, tempo: 90 }, { time: 4, tempo: Number.POSITIVE_INFINITY }, { time: 8, tempo: 0 }],
      tracks: [{ name: "T", kind: "audio", clips: [clip(Number.NaN, 2), clip(1, Number.POSITIVE_INFINITY), clip(0, 2)] }],
      markers: [], report: [],
    } as unknown as ImportedProject;
    const source = { id: "src", name: "a.wav", duration: 4 };
    const decoded = new Map<string, DecodedMedia>([["a.wav", { source, buffer: {} as AudioBuffer, blob: new Blob() }]]);
    let n = 0;
    const { session } = buildSession(p, decoded, () => "x" + ++n);
    const clips = session.tracks.flatMap((t) => t.clips);
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ start: 0, length: 2 });
    for (const point of session.tempoMap ?? []) {
      expect(Number.isFinite(point.tempo) && point.tempo >= 20 && point.tempo <= 300).toBe(true);
    }
    expect(JSON.stringify(session)).not.toMatch(/null/);
  });

  it("stops at the end of an FL Studio file whose last event runs past it", () => {
    // FLhd header, then an FLdt chunk holding one text event that claims far more bytes than exist.
    const head = [...enc("FLhd"), 6, 0, 0, 0, 0, 0, 1, 0, 96, 0];
    const data = [...enc("FLdt"), 0xff, 0xff, 0xff, 0x7f, 196, 0xff, 0xff, 0x7f];
    expect(() => parseFl(new Uint8Array([...head, ...data]), "song.flp")).not.toThrow();
  });

  it("rejects a compound file whose sector table loops, without hanging", () => {
    const bytes = new Uint8Array(512 * 3);
    bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const view = new DataView(bytes.buffer);
    view.setUint16(26, 3, true);
    view.setUint16(28, 0xfffe, true);
    view.setUint16(30, 9, true); // 512-byte sectors
    view.setUint16(32, 6, true);
    view.setUint32(44, 1, true); // one FAT sector
    view.setUint32(48, 0, true); // directory start
    view.setUint32(68, 1, true); // first DIFAT sector
    view.setUint32(72, 1000, true); // far more DIFAT sectors than the file holds
    for (let i = 0; i < 109; i++) view.setUint32(76 + i * 4, 0xffffffff, true);
    // DIFAT sector 1 names itself as the next DIFAT sector.
    for (let i = 0; i < 127; i++) view.setUint32(512 * 2 + i * 4, 0xffffffff, true);
    view.setUint32(512 * 2 + 127 * 4, 1, true);
    const started = Date.now();
    try {
      readCfb(bytes);
    } catch {
      // A clear failure is fine; a hang is not.
    }
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
