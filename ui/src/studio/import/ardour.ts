/** Ardour sessions (.ardour): XML with sources, playlists of regions and routes. */
import { child, children, descendants, num, parseXml } from "./xml";
import type { XmlNode } from "./xml";
import { Report, pathMedia, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";

/** Superclock ticks per second in Ardour 7+ time positions ("a…" values). */
const SUPERCLOCK = 282240000;

export function parseArdour(text: string, fileName: string): ImportedProject {
  const doc = parseXml(text);
  const session = child(doc, "Session");
  if (!session) throw new Error("This is not an Ardour session.");
  const report = new Report();
  const rate = num(session.attrs["sample-rate"], 48000);
  const tm = child(session, "TempoMap");
  const tempoNode = descendants(tm, "Tempo")[0];
  const tempo = num(tempoNode?.attrs["note-types-per-minute"] ?? tempoNode?.attrs.npm ?? tempoNode?.attrs["beats-per-minute"], 120);
  const meterNode = descendants(tm, "Meter")[0];
  const meter: [number, number] = [num(meterNode?.attrs["divisions-per-bar"], 4), num(meterNode?.attrs["note-value"], 4)];
  if (descendants(tm, "Tempo").length > 1) report.skip("Tempo changes were not imported; the first tempo is used");
  /** Ardour 7+ writes "a<superclock>" (audio time) or "b<ticks>" (beat time); older versions write samples. */
  const time = (v: string | undefined) => {
    if (!v) return 0;
    if (v[0] === "a") return num(v.slice(1)) / SUPERCLOCK;
    if (v[0] === "b") return (num(v.slice(1)) / 1920) * (60 / tempo);
    return num(v) / rate;
  };

  const sources = new Map<string, XmlNode>();
  for (const s of children(child(session, "Sources"), "Source")) if (s.attrs.id) sources.set(s.attrs.id, s);
  const media = new Map<string, MediaRef>();
  const mediaOf = (id: string | undefined) => {
    const s = id ? sources.get(id) : undefined;
    if (!s) return undefined;
    if (s.attrs.type === "midi") return null;
    const file = s.attrs.origin && !s.attrs.name ? s.attrs.origin : s.attrs.name;
    if (!file) return undefined;
    const ref = media.get(file) ?? pathMedia(file);
    media.set(file, ref);
    return ref;
  };

  const playlists = new Map<string, XmlNode>();
  for (const p of children(child(session, "Playlists"), "Playlist")) {
    if (p.attrs.id) playlists.set(p.attrs.id, p);
    if (p.attrs.name) playlists.set("name:" + p.attrs.name, p);
  }
  const tracks: ImportTrack[] = [];
  for (const route of children(child(session, "Routes"), "Route")) {
    const flags = child(route, "PresentationInfo")?.attrs.flags ?? route.attrs.flags ?? "";
    if (/MasterOut|MonitorOut/.test(flags)) continue;
    const ctl = (name: string) => descendants(route, "Controllable").find((c) => c.attrs.name === name);
    const isMidi = /MidiTrack/.test(flags) || route.attrs["default-type"] === "midi";
    const playlistId = route.attrs["audio-playlist"] ?? route.attrs["midi-playlist"] ?? route.attrs.playlist;
    const diskstream = child(route, "Diskstream");
    const playlist = (playlistId ? playlists.get(playlistId) : undefined) ?? (diskstream?.attrs.playlist ? playlists.get("name:" + diskstream.attrs.playlist) : undefined);
    const track: ImportTrack = {
      name: route.attrs.name || "Track",
      kind: !playlist && /AudioBus|MidiBus|Bus/.test(flags) ? "bus" : isMidi ? "midi" : "audio",
      volume: ctl("gaincontrol") ? num(ctl("gaincontrol")!.attrs.value, 1) : undefined,
      pan: ctl("pan-azimuth") ? num(ctl("pan-azimuth")!.attrs.value, 0.5) * 2 - 1 : undefined,
      mute: num(ctl("mute")?.attrs.value) > 0,
      solo: num(ctl("solo")?.attrs["self-solo"] ?? ctl("solo")?.attrs.value) > 0,
      clips: [],
    };
    if (children(route, "Processor").some((p) => p.attrs.type && /plugin|ladspa|lv2|vst|luaproc/i.test(p.attrs.type))) report.skip("Plug-ins were not imported");
    for (const region of children(playlist, "Region")) {
      const ref = mediaOf(region.attrs["source-0"]);
      if (ref === null) {
        report.skip("MIDI regions were not imported (their notes live in separate .mid files; import those with Import audio)");
        continue;
      }
      if (!ref) continue;
      const fadeIn = descendants(child(region, "FadeIn"), "point");
      const fadeOut = descendants(child(region, "FadeOut"), "point");
      track.clips.push({
        kind: "audio",
        name: region.attrs.name || track.name,
        start: time(region.attrs.position),
        length: time(region.attrs.length),
        offset: time(region.attrs.start),
        media: ref,
        gain: num(region.attrs["scale-amplitude"], 1),
        mute: region.attrs.muted === "1",
        fadeIn: region.attrs["fade-in-active"] === "1" && fadeIn.length ? 64 / rate : 0,
        fadeOut: region.attrs["fade-out-active"] === "1" && fadeOut.length ? 64 / rate : 0,
      });
      if (region.attrs["source-1"] && region.attrs["source-1"] !== region.attrs["source-0"]) report.partial("Multichannel regions recorded as separate mono files use the first channel's file");
      if (region.attrs.stretch && num(region.attrs.stretch, 1) !== 1) report.skip("Time-stretched regions play at their original speed");
    }
    tracks.push(track);
  }
  const markers = children(child(session, "Locations"), "Location")
    .filter((l) => /IsMark|IsRangeMarker|IsCueMarker/.test(l.attrs.flags ?? ""))
    .map((l) => ({ time: time(l.attrs.start), name: l.attrs.name || "Marker" }));
  const clips = tracks.reduce((n, t) => n + t.clips.length, 0);
  report.ok(`${tracks.length} tracks and ${clips} regions, tempo ${tempo} BPM`);
  report.info("Ardour keeps audio in the session's interchange/…/audiofiles folder: add that folder when asked for audio.");
  return { format: "Ardour", support: "full", name: session.attrs.name || stripExt(fileName), tempo, meter, markers, tracks, report: report.done() };
}
