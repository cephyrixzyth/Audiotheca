/**
 * What the Studio's right-click menus offer for each thing you can click:
 * clips, track headers, empty lane space, the ruler, markers, the master row
 * and mixer strips. The Studio screen supplies the actions.
 */
import { muteShown } from "../../studio/automation";
import { EFFECTS, EFFECT_TYPES, defaultEffect } from "../../studio/effects";
import type { EffectType } from "../../studio/effects";
import { COLORS } from "../../studio/session";
import {
  MASTER,
  allowedOutputs,
  barAt,
  barTime,
  editClip,
  editTrack,
  formatBars,
  holdsClips,
  isMidi,
  mapStripAutomation,
  mapTrack,
} from "../../studio/model";
import { newMidiClip } from "../../studio/midi";
import type { Clip, Session, Track } from "../../studio/model";
import { libraryPathOf } from "../../studio/swapSound";
import { duplicateTrack, moveTrack } from "../../studio/trackOps";
import { SEPARATOR, tidy } from "./ContextMenu";
import type { MenuItem } from "./ContextMenu";
import { TRACK_HEIGHTS, setTrackHeights } from "./Timeline";
import type { TimelineMenuTarget } from "./Timeline";

export type TrackHeightSetting = keyof typeof TRACK_HEIGHTS;

export type MenuActions = {
  session: Session;
  /** The selected clips (after the right-click picked its clip). */
  clips: string[];
  cursor: number;
  canPaste: boolean;
  /** The Track height setting. */
  heightSetting: TrackHeightSetting;
  rulerMode: "bars" | "clock";
  shortcut: (action: string) => string | undefined;
  /** Runs one of the Studio's edit commands, at a time instead of the playhead when given. */
  command: (name: string, at?: number) => void;
  change: (next: Session, label: string) => void;
  select: (track: string, clips: string[]) => void;
  seek: (time: number) => void;
  openClip: (clip: string) => void;
  addTrack: (kind: Track["kind"]) => void;
  setHeightSetting: (h: TrackHeightSetting) => void;
  setRulerMode: (m: "bars" | "clock") => void;
  zoom: (how: "in" | "out" | "fit") => void;
  renameClip: (clip: string) => void;
  renameTrack: (track: string) => void;
  /** Sets a mixer control the way a fader gesture would (so automation writes still work). */
  control: (strip: string, param: string, value: number) => void;
  openEffect: (strip: string, effect: string) => void;
  /** Opens the list of Library sounds like this clip's, to swap its audio. Absent when the index is unavailable. */
  swapSimilar?: (clip: string) => void;
  /** Sets the project tempo to the beat heard in a clip. */
  tempoFromClip?: (clip: string) => void;
  /** Writes the notes or drum hits heard in a clip onto a new MIDI track. */
  audioToMidi?: (clip: string, mode: "melody" | "drums") => void;
  newId: () => string;
};

const HEIGHT_LABELS: [TrackHeightSetting, string][] = [
  ["compact", "Small"],
  ["standard", "Medium"],
  ["large", "Large"],
  ["expanded", "Extra large"],
];

const COLOR_NAMES = ["Peach", "Mint", "Periwinkle", "Pink", "Green", "Gold"];

function colorMenu(a: MenuActions, t: Track): MenuItem {
  return {
    label: "Color",
    items: COLORS.map((c, i) => ({
      label: COLOR_NAMES[i] ?? c,
      checked: t.color.toLowerCase() === c.toLowerCase(),
      onSelect: () => a.change(editTrack(a.session, t.id, { color: c }), "Track color"),
    })),
  };
}

function heightMenu(a: MenuActions, t: Track, h: number): MenuItem {
  const s = a.session;
  const sized = s.tracks.some((x) => x.height !== undefined);
  return {
    label: "Track height",
    items: tidy([
      ...HEIGHT_LABELS.map(([id, label]) => ({
        label,
        checked: t.height === TRACK_HEIGHTS[id],
        onSelect: () => a.change(setTrackHeights(s, [t.id], TRACK_HEIGHTS[id]), "Track height"),
      })),
      { label: "Follow the Track height setting", checked: t.height === undefined, onSelect: () => a.change(setTrackHeights(s, [t.id], undefined), "Reset track height") },
      SEPARATOR,
      { label: "Make every track this height", onSelect: () => a.change(setTrackHeights(s, s.tracks.map((x) => x.id), h), "Track height") },
      { label: "Reset every track's height", disabled: !sized, onSelect: () => a.change(setTrackHeights(s, s.tracks.map((x) => x.id), undefined), "Reset track heights") },
    ]),
  };
}

function settingMenu(a: MenuActions): MenuItem {
  return {
    label: "Track height setting",
    items: [
      { label: "Fit to window", checked: a.heightSetting === "fit", onSelect: () => a.setHeightSetting("fit") },
      ...HEIGHT_LABELS.map(([id, label]) => ({ label, checked: a.heightSetting === id, onSelect: () => a.setHeightSetting(id) })),
    ],
  };
}

function addTrackMenu(a: MenuActions): MenuItem {
  return {
    label: "Add track",
    items: [
      { label: "Audio track", onSelect: () => a.addTrack("audio") },
      { label: "MIDI track", onSelect: () => a.addTrack("midi") },
      { label: "Bus", onSelect: () => a.addTrack("bus") },
    ],
  };
}

function automationToggle(s: Session, id: string, newId: () => string): Session {
  return mapStripAutomation(s, id, (t) =>
    t.automation.some((l) => l.show)
      ? { ...t, automation: t.automation.map((l) => ({ ...l, show: false })) }
      : {
          ...t,
          automation: t.automation.length
            ? t.automation.map((l, i) => ({ ...l, show: i === Math.max(0, t.automation.findIndex((x) => x.points.length)) }))
            : [{ id: newId(), param: "volume", points: [], show: true }],
        },
  );
}

function clipItems(a: MenuActions, track: Track, clip: Clip, time: number): MenuItem[] {
  const s = a.session;
  const ids = a.clips.length ? a.clips : [clip.id];
  const picked = s.tracks.flatMap((t) => t.clips).filter((c) => ids.includes(c.id));
  const many = picked.length > 1;
  const audio = picked.filter((c) => !isMidi(c));
  const allMuted = picked.every((c) => c.mute);
  const each = (patch: (c: Clip) => Partial<Clip>, label: string) => {
    let next = s;
    for (const c of picked) next = editClip(next, c.id, patch(c));
    a.change(next, label);
  };
  const k = a.shortcut;
  return tidy([
    { kind: "label", label: many ? picked.length + " clips" : clip.name || "Clip" },
    isMidi(clip) && { label: "Edit notes", onSelect: () => a.openClip(clip.id) },
    !many && { label: "Rename…", onSelect: () => a.renameClip(clip.id) },
    SEPARATOR,
    { label: "Cut", shortcut: k("cut"), onSelect: () => a.command("cut") },
    { label: "Copy", shortcut: k("copy"), onSelect: () => a.command("copy") },
    { label: "Paste at playhead", shortcut: k("paste"), disabled: !a.canPaste, onSelect: () => a.command("paste") },
    { label: "Duplicate", shortcut: k("duplicate"), onSelect: () => a.command("duplicate") },
    { label: "Linked copy", shortcut: k("duplicateLinked"), onSelect: () => a.command("duplicateLinked") },
    picked.some((c) => c.link) && { label: "Unlink", shortcut: k("unlink"), onSelect: () => a.command("unlink") },
    { label: many ? "Delete clips" : "Delete clip", shortcut: k("delete"), danger: true, onSelect: () => a.command("delete") },
    SEPARATOR,
    { label: "Split here", onSelect: () => a.command("split", time) },
    { label: "Split at playhead", shortcut: k("split"), disabled: !picked.some((c) => a.cursor > c.start + 1e-6 && a.cursor < c.start + c.length - 1e-6), onSelect: () => a.command("split") },
    many && { label: "Crossfade", shortcut: k("crossfade"), onSelect: () => a.command("crossfade") },
    { label: "Mute", checked: allMuted, onSelect: () => each(() => ({ mute: !allMuted }), allMuted ? "Unmute clip" : "Mute clip") },
    audio.length > 0 && { label: "Reverse", checked: audio.every((c) => c.reverse), shortcut: k("reverse"), onSelect: () => a.command("reverse") },
    SEPARATOR,
    {
      label: "Clip gain",
      items: [
        { label: "Reset to 0 dB", disabled: picked.every((c) => Math.abs(c.gain - 1) < 1e-4), onSelect: () => each(() => ({ gain: 1 }), "Reset clip gain") },
        { label: "+3 dB", onSelect: () => each((c) => ({ gain: Math.min(4, c.gain * 10 ** (3 / 20)) }), "Clip gain") },
        { label: "−3 dB", onSelect: () => each((c) => ({ gain: c.gain * 10 ** (-3 / 20) }), "Clip gain") },
      ],
    },
    audio.length > 0 && {
      label: "Fades",
      items: [
        { label: "Remove fades", disabled: audio.every((c) => !c.fadeIn && !c.fadeOut), onSelect: () => each(() => ({ fadeIn: 0, fadeOut: 0 }), "Remove fades") },
        { label: "Short fade in and out", onSelect: () => each((c) => ({ fadeIn: Math.min(0.01, c.length / 4), fadeOut: Math.min(0.01, c.length / 4) }), "Fades") },
      ],
    },
    SEPARATOR,
    { label: "Loop these clips", onSelect: () => a.command("loopSelection") },
    { label: "Select all on track", shortcut: k("selectAll"), onSelect: () => a.select(track.id, track.clips.map((c) => c.id)) },
    !many && audio.length === 1 && { label: "Play on a sampler", onSelect: () => a.command("sampleClip") },
    !many && audio.length === 1 && a.audioToMidi && {
      label: "Convert to MIDI",
      items: [
        { label: "Melody (one note at a time)", onSelect: () => a.audioToMidi?.(clip.id, "melody") },
        { label: "Drums (kick, snare, hi-hat)", onSelect: () => a.audioToMidi?.(clip.id, "drums") },
      ],
    },
    !many && audio.length === 1 && a.tempoFromClip && { label: "Set project tempo from this clip", onSelect: () => a.tempoFromClip?.(clip.id) },
    !many && audio.length === 1 && a.swapSimilar && !!libraryPathOf(s, clip) && { label: "Swap for a similar sound…", onSelect: () => a.swapSimilar?.(clip.id) },
    { label: "Bounce track in place", onSelect: () => a.command("bounceTrack") },
  ]);
}

/** Mute goes through the mixer controls, so it plays into its lane and records in Touch, Latch and Write. */
function muteItem(a: MenuActions, t: Track): MenuItem {
  const on = muteShown(t, a.cursor);
  return { label: "Mute", checked: on, onSelect: () => a.control(t.id, "mute", on ? 0 : 1) };
}

function trackItems(a: MenuActions, t: Track, height: number, rename: () => void): MenuItem[] {
  const s = a.session;
  const i = s.tracks.indexOf(t);
  const set = (patch: Partial<Track>, label: string) => a.change(editTrack(s, t.id, patch), label);
  return tidy([
    { kind: "label", label: t.name },
    { label: "Rename…", onSelect: rename },
    colorMenu(a, t),
    heightMenu(a, t, height),
    SEPARATOR,
    muteItem(a, t),
    { label: "Solo", checked: t.solo, onSelect: () => set({ solo: !t.solo }, "Solo") },
    t.kind !== "bus" && { label: "Record arm", checked: t.armed, onSelect: () => set({ armed: !t.armed }, "Record arm") },
    { label: "Show automation", checked: t.automation.some((l) => l.show), onSelect: () => a.change(automationToggle(s, t.id, a.newId), "Show automation") },
    !!t.takes?.length && { label: "Show takes", checked: !!t.showTakes, onSelect: () => set({ showTakes: !t.showTakes }, t.showTakes ? "Hide takes" : "Show takes") },
    SEPARATOR,
    addTrackMenu(a),
    {
      label: "Duplicate track",
      onSelect: () => {
        const { session, track } = duplicateTrack(s, t.id, a.newId);
        if (!track) return;
        a.change(session, "Duplicate track");
        a.select(track.id, []);
      },
    },
    { label: "Move up", disabled: i <= 0, onSelect: () => a.change(moveTrack(s, t.id, -1), "Move track") },
    { label: "Move down", disabled: i >= s.tracks.length - 1, onSelect: () => a.change(moveTrack(s, t.id, 1), "Move track") },
    SEPARATOR,
    holdsClips(t) && { label: "Select all clips", shortcut: a.shortcut("selectAll"), disabled: !t.clips.length, onSelect: () => a.select(t.id, t.clips.map((c) => c.id)) },
    holdsClips(t) && { label: "Bounce in place", disabled: !t.clips.some((c) => !c.mute), onSelect: () => a.command("bounceTrack") },
    SEPARATOR,
    { label: "Delete track", danger: true, onSelect: () => a.command("removeTrack") },
  ]);
}

function laneItems(a: MenuActions, t: Track, height: number, time: number): MenuItem[] {
  const s = a.session;
  const where = a.rulerMode === "bars" ? formatBars(s, time) : time.toFixed(2) + " s";
  return tidy([
    { kind: "label", label: t.name + " at " + where },
    holdsClips(t) && { label: "Paste here", shortcut: a.shortcut("paste"), disabled: !a.canPaste, onSelect: () => a.command("paste", time) },
    t.kind === "midi" && {
      label: "New MIDI clip here",
      onSelect: () => {
        const { bar } = barAt(s, time);
        const start = barTime(s, bar);
        const clip = newMidiClip(a.newId(), start, barTime(s, bar + 1) - start, "MIDI clip");
        a.change(mapTrack(s, t.id, (x) => ({ ...x, clips: [...x.clips, clip].sort((p, q) => p.start - q.start) })), "New MIDI clip");
        a.select(t.id, [clip.id]);
        a.openClip(clip.id);
      },
    },
    { label: "Move playhead here", onSelect: () => a.seek(time) },
    { label: "Add marker here", shortcut: a.shortcut("marker"), onSelect: () => a.command("marker", time) },
    SEPARATOR,
    holdsClips(t) && { label: "Select all clips", shortcut: a.shortcut("selectAll"), disabled: !t.clips.length, onSelect: () => a.select(t.id, t.clips.map((c) => c.id)) },
    { label: "Insert a bar here", onSelect: () => a.command("insertBar", time) },
    SEPARATOR,
    { label: "Track", items: trackItems(a, t, height, () => a.renameTrack(t.id)).filter((x) => x.kind !== "label") },
    addTrackMenu(a),
  ]);
}

function rulerItems(a: MenuActions, time: number): MenuItem[] {
  const s = a.session;
  const loop = s.loop;
  return tidy([
    { kind: "label", label: a.rulerMode === "bars" ? "Bar " + formatBars(s, time) : time.toFixed(2) + " s" },
    { label: "Move playhead here", onSelect: () => a.seek(time) },
    { label: "Add marker here", shortcut: a.shortcut("marker"), onSelect: () => a.command("marker", time) },
    SEPARATOR,
    { label: "Loop", checked: loop.enabled, shortcut: a.shortcut("loop"), onSelect: () => a.command("loop") },
    { label: "Set loop start here", disabled: time >= loop.end, onSelect: () => a.change({ ...s, loop: { ...loop, start: time } }, "Loop start") },
    { label: "Set loop end here", disabled: time <= loop.start, onSelect: () => a.change({ ...s, loop: { ...loop, end: time } }, "Loop end") },
    { label: "Loop selected clips", disabled: !a.clips.length, onSelect: () => a.command("loopSelection") },
    SEPARATOR,
    { label: "Insert a bar here", onSelect: () => a.command("insertBar", time) },
    { label: loop.enabled ? "Remove loop range" : "Remove this bar", onSelect: () => a.command("removeRange", time) },
    SEPARATOR,
    {
      label: "Ruler",
      items: [
        { label: "Bars and beats", checked: a.rulerMode === "bars", onSelect: () => a.setRulerMode("bars") },
        { label: "Minutes and seconds", checked: a.rulerMode === "clock", onSelect: () => a.setRulerMode("clock") },
      ],
    },
    { label: "Zoom in", onSelect: () => a.zoom("in") },
    { label: "Zoom out", onSelect: () => a.zoom("out") },
    { label: "Zoom to fit", onSelect: () => a.zoom("fit") },
  ]);
}

function markerItems(a: MenuActions, id: string, rename: () => void): MenuItem[] {
  const s = a.session;
  const m = s.markers.find((x) => x.id === id);
  if (!m) return [];
  const next = s.markers.find((x) => x.time > m.time + 1e-6);
  return tidy([
    { kind: "label", label: m.name || "Marker" },
    { label: "Go to marker", onSelect: () => a.seek(m.time) },
    { label: "Rename…", shortcut: "F2", onSelect: rename },
    next && { label: "Loop to the next marker", onSelect: () => a.change({ ...s, loop: { start: m.time, end: next.time, enabled: true } }, "Loop between markers") },
    SEPARATOR,
    { label: "Delete marker", danger: true, onSelect: () => a.change({ ...s, markers: s.markers.filter((x) => x.id !== id) }, "Remove marker") },
  ]);
}

function masterItems(a: MenuActions): MenuItem[] {
  const s = a.session;
  return tidy([
    { kind: "label", label: "Master" },
    { label: "Show automation", checked: s.master.automation.some((l) => l.show), onSelect: () => a.change(automationToggle(s, MASTER, a.newId), "Show automation") },
    { label: "Soft clip", checked: !!s.master.softClip, onSelect: () => a.change({ ...s, master: { ...s.master, softClip: !s.master.softClip } }, s.master.softClip ? "Soft clipper off" : "Soft clipper on") },
    { label: "Volume to 0 dB", disabled: Math.abs(s.master.volume - 1) < 1e-4, onSelect: () => a.control(MASTER, "volume", 1) },
    SEPARATOR,
    addTrackMenu(a),
  ]);
}

function emptyItems(a: MenuActions): MenuItem[] {
  return tidy([
    { label: "Add audio track", onSelect: () => a.addTrack("audio") },
    { label: "Add MIDI track", onSelect: () => a.addTrack("midi") },
    { label: "Add bus", onSelect: () => a.addTrack("bus") },
    SEPARATOR,
    { label: "Paste at playhead", shortcut: a.shortcut("paste"), disabled: !a.canPaste || !a.session.tracks.some(holdsClips), onSelect: () => a.command("paste") },
    { label: "Add marker at playhead", shortcut: a.shortcut("marker"), onSelect: () => a.command("marker") },
    SEPARATOR,
    settingMenu(a),
    { label: "Reset every track's height", disabled: !a.session.tracks.some((t) => t.height !== undefined), onSelect: () => a.change(setTrackHeights(a.session, a.session.tracks.map((t) => t.id), undefined), "Reset track heights") },
    { label: "Zoom to fit", onSelect: () => a.zoom("fit") },
  ]);
}

/** The menu for a right-click in the arrange view, with its accessible name. */
export function timelineMenu(a: MenuActions, target: TimelineMenuTarget): { label: string; items: MenuItem[] } {
  const s = a.session;
  const track = "track" in target ? s.tracks.find((t) => t.id === target.track) : undefined;
  switch (target.kind) {
    case "clip": {
      const clip = track?.clips.find((c) => c.id === target.clip);
      return { label: "Clip actions", items: track && clip ? clipItems(a, track, clip, target.time) : [] };
    }
    case "track":
      return { label: "Track actions", items: track ? trackItems(a, track, target.height, target.rename) : [] };
    case "lane":
      return { label: "Track lane actions", items: track ? laneItems(a, track, target.height, target.time) : [] };
    case "ruler":
      return { label: "Timeline actions", items: rulerItems(a, target.time) };
    case "marker":
      return { label: "Marker actions", items: markerItems(a, target.marker, target.rename) };
    case "master":
      return { label: "Master actions", items: masterItems(a) };
    case "empty":
      return { label: "Arrange actions", items: emptyItems(a) };
  }
}

/** The menu for a right-click on a mixer channel strip. */
export function stripMenu(a: MenuActions, id: string): { label: string; items: MenuItem[] } {
  const s = a.session;
  if (id === MASTER) {
    return {
      label: "Master channel actions",
      items: tidy([
        { kind: "label", label: "Master" },
        { label: "Volume to 0 dB", disabled: Math.abs(s.master.volume - 1) < 1e-4, onSelect: () => a.control(MASTER, "volume", 1) },
        { label: "Soft clip", checked: !!s.master.softClip, onSelect: () => a.change({ ...s, master: { ...s.master, softClip: !s.master.softClip } }, s.master.softClip ? "Soft clipper off" : "Soft clipper on") },
        insertMenu(a, MASTER, s.master.inserts.length),
        { label: "Bypass all inserts", disabled: !s.master.inserts.length, checked: !!s.master.inserts.length && s.master.inserts.every((e) => e.bypass), onSelect: () => bypassAll(a, MASTER) },
        { label: "Remove all inserts", danger: true, disabled: !s.master.inserts.length, onSelect: () => a.change({ ...s, master: { ...s.master, inserts: [] } }, "Remove inserts") },
      ]),
    };
  }
  const t = s.tracks.find((x) => x.id === id);
  if (!t) return { label: "Channel actions", items: [] };
  const i = s.tracks.indexOf(t);
  const set = (patch: Partial<Track>, label: string) => a.change(editTrack(s, t.id, patch), label);
  return {
    label: "Channel actions",
    items: tidy([
      { kind: "label", label: t.name },
      { label: "Rename…", onSelect: () => a.renameTrack(t.id) },
      colorMenu(a, t),
      SEPARATOR,
      muteItem(a, t),
      { label: "Solo", checked: t.solo, onSelect: () => set({ solo: !t.solo }, "Solo") },
      { label: "Invert phase", checked: t.phase, onSelect: () => set({ phase: !t.phase }, "Phase invert") },
      t.kind !== "bus" && { label: "Record arm", checked: t.armed, onSelect: () => set({ armed: !t.armed }, "Record arm") },
      SEPARATOR,
      { label: "Volume to 0 dB", disabled: Math.abs(t.volume - 1) < 1e-4, onSelect: () => a.control(t.id, "volume", 1) },
      { label: "Center pan", disabled: t.panMode === "3d" || Math.abs(t.pan) < 1e-4, onSelect: () => a.control(t.id, "pan", 0) },
      { label: "Pan in the 3D room", checked: t.panMode === "3d", onSelect: () => set({ panMode: t.panMode === "3d" ? "stereo" : "3d" }, t.panMode === "3d" ? "Stereo panning" : "3D panning") },
      {
        label: "Output",
        items: allowedOutputs(s, t.id).map((out) => ({
          label: out === MASTER ? "Master" : s.tracks.find((x) => x.id === out)?.name ?? "Bus",
          checked: t.output === out,
          onSelect: () => set({ output: out }, "Route output"),
        })),
      },
      SEPARATOR,
      insertMenu(a, t.id, t.inserts.length),
      { label: "Bypass all inserts", disabled: !t.inserts.length, checked: !!t.inserts.length && t.inserts.every((e) => e.bypass), onSelect: () => bypassAll(a, t.id) },
      { label: "Remove all inserts", danger: true, disabled: !t.inserts.length, onSelect: () => set({ inserts: [] }, "Remove inserts") },
      SEPARATOR,
      {
        label: "Duplicate track",
        onSelect: () => {
          const { session, track } = duplicateTrack(s, t.id, a.newId);
          if (!track) return;
          a.change(session, "Duplicate track");
          a.select(track.id, []);
        },
      },
      { label: "Move left", disabled: i <= 0, onSelect: () => a.change(moveTrack(s, t.id, -1), "Move track") },
      { label: "Move right", disabled: i >= s.tracks.length - 1, onSelect: () => a.change(moveTrack(s, t.id, 1), "Move track") },
      addTrackMenu(a),
      SEPARATOR,
      { label: "Delete track", danger: true, onSelect: () => a.command("removeTrack") },
    ]),
  };
}

function insertMenu(a: MenuActions, strip: string, count: number): MenuItem {
  return {
    label: "Add insert",
    disabled: count >= 10,
    items: EFFECT_TYPES.map((type: EffectType) => ({
      label: EFFECTS[type].label,
      onSelect: () => {
        const s = a.session;
        const fx = defaultEffect(type, a.newId());
        const next =
          strip === MASTER ? { ...s, master: { ...s.master, inserts: [...s.master.inserts, fx] } } : mapTrack(s, strip, (t) => ({ ...t, inserts: [...t.inserts, fx] }));
        a.change(next, "Add effect");
        a.openEffect(strip, fx.id);
      },
    })),
  };
}

function bypassAll(a: MenuActions, strip: string) {
  const s = a.session;
  const list = strip === MASTER ? s.master.inserts : s.tracks.find((t) => t.id === strip)?.inserts ?? [];
  const on = !list.every((e) => e.bypass);
  const inserts = list.map((e) => ({ ...e, bypass: on }));
  a.change(strip === MASTER ? { ...s, master: { ...s.master, inserts } } : mapTrack(s, strip, (t) => ({ ...t, inserts })), on ? "Bypass inserts" : "Enable inserts");
}
