import { describe, expect, it, vi } from "vitest";
import { duplicateTrack, moveTrack, removeTrack } from "./trackOps";
import { MASTER, TRACK_ROW_MAX, TRACK_ROW_MIN, emptySession, newClip, newTrack } from "./model";
import type { Session } from "./model";
import { parseSession } from "./validate";
import { FIT_ROW_MAX, fittedRowHeight, rowHeightOf, setTrackHeights } from "../components/studio/Timeline";
import { stripMenu, timelineMenu } from "../components/studio/studioMenus";
import type { MenuActions } from "../components/studio/studioMenus";
import { liveMenu, tidy } from "../components/studio/ContextMenu";
import type { MenuItem } from "../components/studio/ContextMenu";

let n = 0;
const id = () => "x" + ++n;

function session(): Session {
  const s = emptySession();
  s.sources = [{ id: "src", name: "src", duration: 10 }];
  const a = newTrack("a", "Drums", 0);
  a.clips = [newClip("c1", s.sources[0], 0), { ...newClip("c2", s.sources[0], 12), link: "L" }];
  a.inserts = [{ id: "fx1", type: "eq", bypass: false, params: {} } as never];
  const bus = newTrack("bus", "Verb", 1, "bus");
  a.sends = [{ id: "s1", target: "bus", level: 0.5, pre: false, mute: false }];
  a.automation = [
    { id: "l1", param: "send:s1", points: [{ time: 1, value: 0.2 }], show: true },
    { id: "l2", param: "fx:fx1:gain", points: [], show: false },
  ];
  const b = newTrack("b", "Bass", 2);
  b.output = "bus";
  s.tracks = [a, bus, b];
  return s;
}

describe("track edits from the right-click menus", () => {
  it("duplicates a track under itself with fresh ids, following its send and effect lanes", () => {
    const s = session();
    const { session: next, track } = duplicateTrack(s, "a", id);
    expect(track).toBeDefined();
    expect(next.tracks.map((t) => t.name)).toEqual(["Drums", "Drums copy", "Verb", "Bass"]);
    const copy = next.tracks[1];
    expect(copy.clips.map((c) => c.id)).not.toContain("c1");
    expect(copy.clips[1].link).toBe("L");
    expect(copy.sends[0].id).not.toBe("s1");
    expect(copy.sends[0].target).toBe("bus");
    expect(copy.automation[0].param).toBe("send:" + copy.sends[0].id);
    expect(copy.automation[1].param).toBe(`fx:${copy.inserts[0].id}:gain`);
    // The original is untouched.
    expect(next.tracks[0]).toBe(s.tracks[0]);
  });

  it("moves tracks up and down and stops at the ends", () => {
    const s = session();
    expect(moveTrack(s, "b", -1).tracks.map((t) => t.id)).toEqual(["a", "b", "bus"]);
    expect(moveTrack(s, "a", -1)).toBe(s);
    expect(moveTrack(s, "b", 1)).toBe(s);
  });

  it("removes a track and sends what fed it back to the master", () => {
    const next = removeTrack(session(), "bus");
    expect(next.tracks.map((t) => t.id)).toEqual(["a", "b"]);
    expect(next.tracks[1].output).toBe(MASTER);
    expect(next.tracks[0].sends).toEqual([]);
    expect(next.tracks[0].automation.map((l) => l.param)).toEqual(["fx:fx1:gain"]);
  });
});

describe("dragged track heights", () => {
  it("sets, clamps and clears row heights", () => {
    const s = session();
    const tall = setTrackHeights(s, ["a"], 200.4);
    expect(tall.tracks[0].height).toBe(200);
    expect(setTrackHeights(s, ["a"], 5).tracks[0].height).toBe(TRACK_ROW_MIN);
    expect(setTrackHeights(s, ["a"], 9999).tracks[0].height).toBe(TRACK_ROW_MAX);
    const cleared = setTrackHeights(tall, ["a"], undefined);
    expect("height" in cleared.tracks[0]).toBe(false);
    // Nothing to change keeps the same session, so no empty undo step.
    expect(setTrackHeights(s, ["a"], undefined)).toBe(s);
    expect(rowHeightOf({ height: 90 }, 60)).toBe(90);
    expect(rowHeightOf({}, 60)).toBe(60);
  });

  it("fits the other tracks around rows someone sized", () => {
    const s = session();
    const even = fittedRowHeight(s, 600);
    const sized = fittedRowHeight(setTrackHeights(s, ["a"], 300), 600);
    expect(sized).toBeLessThan(even);
    expect(fittedRowHeight(setTrackHeights(s, ["a", "b", "bus"], 50), 600)).toBe(FIT_ROW_MAX);
  });

  it("saves the height with the project and keeps it in range when loading", () => {
    const s = setTrackHeights(session(), ["a"], 222);
    const back = parseSession(JSON.parse(JSON.stringify(s)));
    expect(back.tracks[0].height).toBe(222);
    expect("height" in back.tracks[1]).toBe(false);
    const wild = JSON.parse(JSON.stringify(s));
    wild.tracks[0].height = 1e9;
    wild.tracks[1].height = "tall";
    const fixed = parseSession(wild);
    expect(fixed.tracks[0].height).toBe(TRACK_ROW_MAX);
    expect("height" in fixed.tracks[1]).toBe(false);
  });
});

function actions(s: Session, patch: Partial<MenuActions> = {}): MenuActions {
  return {
    session: s,
    clips: [],
    cursor: 0,
    canPaste: false,
    heightSetting: "fit",
    rulerMode: "bars",
    shortcut: (a) => (a === "copy" ? "Ctrl+C" : undefined),
    command: vi.fn(),
    change: vi.fn(),
    select: vi.fn(),
    seek: vi.fn(),
    openClip: vi.fn(),
    addTrack: vi.fn(),
    setHeightSetting: vi.fn(),
    setRulerMode: vi.fn(),
    zoom: vi.fn(),
    renameClip: vi.fn(),
    renameTrack: vi.fn(),
    control: vi.fn(),
    openEffect: vi.fn(),
    newId: id,
    ...patch,
  };
}

const labels = (items: MenuItem[]) => items.flatMap((i) => (i.kind === "separator" ? [] : [i.label]));
const find = (items: MenuItem[], label: string) => {
  const hit = items.find((i) => i.kind !== "separator" && i.kind !== "label" && i.label === label);
  if (!hit || hit.kind === "separator" || hit.kind === "label") throw new Error("No menu item " + label);
  return hit;
};

describe("Studio right-click menus", () => {
  it("offers clip edits, with shortcuts, and splits where the click was", () => {
    const a = actions(session(), { clips: ["c1"] });
    const { items } = timelineMenu(a, { kind: "clip", track: "a", clip: "c1", time: 3.5 });
    expect(labels(items)).toEqual(expect.arrayContaining(["Cut", "Copy", "Duplicate", "Delete clip", "Split here", "Mute", "Reverse", "Rename…"]));
    expect(find(items, "Copy").shortcut).toBe("Ctrl+C");
    expect(find(items, "Paste at playhead").disabled).toBe(true);
    find(items, "Split here").onSelect?.();
    expect(a.command).toHaveBeenCalledWith("split", 3.5);
    find(items, "Mute").onSelect?.();
    const muted = vi.mocked(a.change).mock.calls[0][0] as Session;
    expect(muted.tracks[0].clips[0].mute).toBe(true);
  });

  it("shows Unlink only for linked clips", () => {
    const s = session();
    expect(labels(timelineMenu(actions(s, { clips: ["c1"] }), { kind: "clip", track: "a", clip: "c1", time: 0 }).items)).not.toContain("Unlink");
    expect(labels(timelineMenu(actions(s, { clips: ["c2"] }), { kind: "clip", track: "a", clip: "c2", time: 12 }).items)).toContain("Unlink");
  });

  it("sizes a track from its header menu and can apply that size to every track", () => {
    const a = actions(session());
    const { items } = timelineMenu(a, { kind: "track", track: "a", height: 88, rename: vi.fn() });
    const height = find(items, "Track height");
    find(height.items!, "Large").onSelect?.();
    expect((vi.mocked(a.change).mock.calls[0][0] as Session).tracks[0].height).toBe(116);
    find(height.items!, "Make every track this height").onSelect?.();
    expect((vi.mocked(a.change).mock.calls[1][0] as Session).tracks.map((t) => t.height)).toEqual([88, 88, 88]);
    expect(find(items, "Move up").disabled).toBe(true);
    expect(find(items, "Delete track").danger).toBe(true);
  });

  it("adds markers and loop points where the ruler was clicked", () => {
    const a = actions(session());
    const { items } = timelineMenu(a, { kind: "ruler", time: 2 });
    find(items, "Add marker here").onSelect?.();
    expect(a.command).toHaveBeenCalledWith("marker", 2);
    find(items, "Set loop start here").onSelect?.();
    expect((vi.mocked(a.change).mock.calls[0][0] as Session).loop.start).toBe(2);
  });

  it("gives mixer strips routing, inserts and reset items", () => {
    const a = actions(session());
    const { items } = stripMenu(a, "b");
    const out = find(items, "Output");
    expect(labels(out.items!)).toEqual(["Master", "Verb"]);
    expect(out.items!.find((i) => i.kind !== "separator" && i.kind !== "label" && i.label === "Verb")).toMatchObject({ checked: true });
    find(items, "Volume to 0 dB").onSelect?.();
    expect(a.control).toHaveBeenCalledWith("b", "volume", 1);
    find(find(items, "Add insert").items!, "Compressor").onSelect?.();
    expect((vi.mocked(a.change).mock.calls[0][0] as Session).tracks[2].inserts).toHaveLength(1);
    expect(a.openEffect).toHaveBeenCalled();
    expect(labels(stripMenu(a, MASTER).items)).toContain("Soft clip");
  });

  it("tidies away stray separators", () => {
    const sep: MenuItem = { kind: "separator" };
    expect(tidy([sep, false, { label: "A" }, sep, sep, null, { label: "B" }, sep])).toEqual([{ label: "A" }, sep, { label: "B" }]);
  });
});

describe("menus left open while the project changes", () => {
  const pick = (items: MenuItem[], ...path: string[]): Extract<MenuItem, { label: string; onSelect?: () => void }> => {
    const found = items.find((x) => x.kind !== "separator" && x.kind !== "label" && x.label === path[0]) as never as { items?: MenuItem[] };
    return (path.length > 1 ? pick(found.items!, ...path.slice(1)) : found) as never;
  };

  it("runs an item against the project as it is when picked", () => {
    let project = "old";
    const ran: string[] = [];
    const build = (): MenuItem[] => {
      const seen = project;
      return [{ label: "Color", items: [{ label: "Mint", onSelect: () => ran.push(seen) }] }];
    };
    const items = liveMenu(build);
    project = "new";
    pick(items, "Color", "Mint").onSelect?.();
    expect(ran).toEqual(["new"]);
  });

  it("does nothing when the item is gone, off, or already switched", () => {
    const run = vi.fn();
    let now: MenuItem[] = [{ label: "Mute", checked: false, onSelect: run }];
    const items = liveMenu(() => now);
    now = [];
    pick(items, "Mute").onSelect?.();
    now = [{ label: "Mute", checked: true, onSelect: run }];
    pick(items, "Mute").onSelect?.();
    now = [{ label: "Mute", checked: false, disabled: true, onSelect: run }];
    pick(items, "Mute").onSelect?.();
    expect(run).not.toHaveBeenCalled();
  });

  it("tells items that share a label apart", () => {
    const ran: number[] = [];
    const items = liveMenu(() => [0, 1].map((n) => ({ label: "Bus", onSelect: () => ran.push(n) })));
    (items[1] as { onSelect: () => void }).onSelect();
    expect(ran).toEqual([1]);
  });
});
