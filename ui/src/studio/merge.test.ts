import { describe, expect, it } from "vitest";
import { mergeSession } from "./merge";
import { demoSession, emptySession, newClip, newTrack } from "./model";
import { packProject, unpackProject } from "./projectFile";
import { defaultEffect } from "./effects";
import { parseSession } from "./validate";

let n = 0;
const fresh = () => "id" + ++n;

describe("importing a project into a session", () => {
  const make = (count: number) => ({ ...emptySession(), tracks: Array.from({ length: count }, (_, i) => newTrack("t" + i, "Track " + i, i)) });

  it("round-trips 256 tracks and refuses 257 before replacing the session", async () => {
    const target = make(200);
    const { session } = mergeSession(target, make(56), 0, fresh);
    expect(parseSession(session).tracks).toHaveLength(256);
    expect((await unpackProject(packProject(session, new Map()))).session.tracks).toHaveLength(256);
    expect(() => mergeSession(target, make(57), 0, fresh)).toThrow(/256 tracks.*257/);
    expect(() => packProject(make(257), new Map())).toThrow(/256 tracks/);
    expect(target.tracks).toHaveLength(200);
  });

  it("checks UTF-8 byte length on the combined manifest", () => {
    const assets = new Map<string, Blob>();
    const large = () => {
      const session = make(1);
      session.sources = Array.from({ length: 750 }, () => {
        const id = fresh();
        assets.set(id, new Blob(["a"]));
        return { id, name: "file", duration: 1, library: "音".repeat(4000) };
      });
      session.tracks[0].clips = session.sources.map((s, i) => newClip(fresh(), s, i));
      return session;
    };
    const a = large(), b = large();
    expect(() => packProject(a, assets)).not.toThrow();
    expect(() => mergeSession(a, b, 0, fresh, assets)).toThrow(/16 MiB/);
    const both = { ...a, sources: [...a.sources, ...b.sources], tracks: [...a.tracks, { ...b.tracks[0], id: "other" }] };
    expect(JSON.stringify(both).length).toBeLessThan(16 * 1024 * 1024);
    expect(() => packProject(both, assets)).toThrow(/16 MiB/);
  });
  it("adds the tracks with fresh ids, shifted to the import point", () => {
    const target = demoSession();
    const incoming = demoSession();
    incoming.sources = [{ id: "src-a", name: "Vox", duration: 4 }];
    const vox = newTrack("t1", "Vox", 0);
    vox.clips = [{ ...newClip("c1", incoming.sources[0], 1), link: "L" }, { ...newClip("c2", incoming.sources[0], 6), link: "L" }];
    const bus = newTrack("b1", "Verb", 1, "bus");
    const fx = defaultEffect("delay", "fx1");
    vox.inserts = [fx];
    vox.sends = [{ id: "s1", target: "b1", level: 0.5, pre: false }];
    vox.output = "b1";
    vox.automation = [
      { id: "a1", param: "send:s1", points: [{ time: 0, value: 1 }], show: true },
      { id: "a2", param: "fx:fx1:mix", points: [{ time: 2, value: 0.3 }], show: false },
    ];
    incoming.tracks = [vox, bus];
    incoming.markers = [{ id: "m1", time: 3, name: "Verse" }];
    const { session, tracks, markers } = mergeSession(target, incoming, 10, fresh);

    expect(tracks).toHaveLength(2);
    expect(markers).toBe(1);
    expect(session.tracks).toHaveLength(target.tracks.length + 2);
    expect(session.tempo).toBe(target.tempo);
    const [v, b] = session.tracks.slice(-2);
    expect(v.id).not.toBe("t1");
    expect(v.output).toBe(b.id);
    expect(v.sends[0].target).toBe(b.id);
    expect(v.clips.map((c) => c.start)).toEqual([11, 16]);
    expect(v.clips[0].link).toBe(v.clips[1].link);
    expect(v.clips[0].link).not.toBe("L");
    expect(v.automation[0].param).toBe("send:" + v.sends[0].id);
    expect(v.automation[1].param).toBe(`fx:${v.inserts[0].id}:mix`);
    expect(v.automation[1].points[0].time).toBe(12);
    expect(session.markers.find((m) => m.name === "Verse")?.time).toBe(13);
    // Demo voices the target already has are shared, not duplicated.
    expect(session.sources.filter((s) => s.id === "bass")).toHaveLength(1);
    expect(session.sources.some((s) => s.id === "src-a")).toBe(true);
    // The result is still a valid session.
    expect(() => parseSession(JSON.parse(JSON.stringify(session)))).not.toThrow();
    const ids = new Set(session.tracks.map((t) => t.id));
    expect(ids.size).toBe(session.tracks.length);
  });
});
