/** OpenTimelineIO (.otio): a JSON editorial timeline, used by video editors and many audio tools. */
import { Report, decodeUrlPath, pathMedia, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";

type Json = Record<string, unknown>;
const rt = (v: unknown) => {
  const o = v as { value?: number; rate?: number } | undefined;
  return o && typeof o.value === "number" && o.rate ? o.value / o.rate : 0;
};
const schema = (o: unknown) => String((o as Json | undefined)?.OTIO_SCHEMA ?? "").split(".")[0];

export function parseOtio(text: string, fileName: string): ImportedProject {
  const root = JSON.parse(text) as Json;
  const timeline = schema(root) === "Timeline" ? root : schema(root) === "SerializableCollection" ? ((root.children as Json[]) ?? []).find((c) => schema(c) === "Timeline") : undefined;
  if (!timeline) throw new Error("This OTIO file has no timeline.");
  const report = new Report();
  const stack = timeline.tracks as Json;
  const tracks: ImportTrack[] = [];
  const markers: { time: number; name: string }[] = [];
  const media = new Map<string, MediaRef>();
  const addMarkers = (o: Json, offset: number) => {
    for (const m of (o.markers as Json[]) ?? []) markers.push({ time: offset + rt((m.marked_range as Json)?.start_time), name: String(m.name || "Marker") });
  };
  addMarkers(stack, 0);
  for (const tr of (stack?.children as Json[]) ?? []) {
    if (schema(tr) !== "Track") continue;
    const kind = String(tr.kind ?? "");
    if (kind === "Video") {
      report.skip("Video tracks were not imported (use Import video)");
      continue;
    }
    const track: ImportTrack = { name: String(tr.name || "Track " + (tracks.length + 1)), kind: "audio", clips: [] };
    let at = 0;
    addMarkers(tr, 0);
    for (const item of (tr.children as Json[]) ?? []) {
      const s = schema(item);
      const range = item.source_range as Json | undefined;
      let length = rt(range?.duration);
      if (s === "Transition") {
        report.skip("Transitions were imported as plain cuts");
        continue;
      }
      if (s === "Clip") {
        const refs = (item.media_references as Json | undefined) ?? undefined;
        const ref = (refs ? (refs[String(item.active_media_reference_key ?? "DEFAULT_MEDIA")] as Json) : (item.media_reference as Json)) ?? {};
        const url = String(ref.target_url ?? "");
        // A clip with no source_range plays the whole of its media.
        if (!range) length = rt((ref.available_range as Json)?.duration);
        if (url) {
          const path = decodeUrlPath(url.replace(/^file:\/\/(localhost)?/, ""));
          const m = media.get(path) ?? pathMedia(path);
          media.set(path, m);
          const available = range ? rt((ref.available_range as Json)?.start_time) : 0;
          track.clips.push({ kind: "audio", name: String(item.name || m.name), start: at, length, offset: Math.max(0, rt(range?.start_time) - available), media: m });
          if (((item.effects as unknown[]) ?? []).length) report.skip("Clip effects (speed changes and the like) were not imported");
        } else report.skip("Clips without media (generators, missing references) were left as gaps");
        addMarkers(item, at - rt(range?.start_time));
      } else if (s === "Stack") report.skip("Nested stacks were left as gaps");
      at += length;
    }
    tracks.push(track);
  }
  const clips = tracks.reduce((n, t) => n + t.clips.length, 0);
  report.ok(`${tracks.length} audio tracks and ${clips} clips`);
  report.info("OpenTimelineIO has no tempo; the session keeps its own.");
  return { format: "OpenTimelineIO", support: "full", name: String(timeline.name || stripExt(fileName)), markers, tracks, report: report.done() };
}
