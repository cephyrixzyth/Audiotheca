/** Adobe Audition multitrack sessions (.sesx): XML with tracks, clips and a file list. */
import { child, children, descendants, num, parseXml } from "./xml";
import { Report, pathMedia, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";

export function parseAudition(text: string, fileName: string): ImportedProject {
  const doc = parseXml(text);
  const sesx = child(doc, "sesx");
  const session = child(sesx, "session");
  if (!session) throw new Error("This is not an Audition session.");
  const report = new Report();
  const rate = num(session.attrs.sampleRate, 48000);
  const files = new Map<string, MediaRef>();
  for (const f of children(child(sesx, "files"), "file")) {
    const p = f.attrs.absolutePath || f.attrs.relativePath;
    if (f.attrs.id && p) files.set(f.attrs.id, pathMedia(p));
  }
  const tempoNode = descendants(session, "tempo")[0];
  const tempo = tempoNode ? num(tempoNode.attrs.beatsPerMinute ?? tempoNode.text, 120) : undefined;
  const tracks: ImportTrack[] = [];
  for (const t of children(child(session, "tracks"), "audioTrack").concat(children(child(session, "tracks"), "busTrack"))) {
    const params = child(t, "trackParameters");
    const name = child(params, "name")?.text.trim() || "Track " + (tracks.length + 1);
    const track: ImportTrack = { name, kind: t.name === "busTrack" ? "bus" : "audio", mute: child(params, "muted")?.text.trim() === "true", solo: child(params, "solo")?.text.trim() === "true", clips: [] };
    for (const c of children(t, "audioClip")) {
      const ref = files.get(c.attrs.fileID ?? "");
      if (!ref) continue;
      const start = num(c.attrs.startPoint) / rate,
        end = num(c.attrs.endPoint) / rate;
      track.clips.push({ kind: "audio", name: c.attrs.name || ref.name, start, length: end - start, offset: num(c.attrs.sourceInPoint) / rate, media: ref });
      if (child(c, "component")) report.skip("Clip effects were not imported");
    }
    if (descendants(t, "component").some((c) => c.attrs.componentID?.includes("Effect"))) report.skip("Track effects were not imported");
    tracks.push(track);
  }
  const markers = descendants(sesx, "marker").map((m) => ({ time: num(m.attrs.startPoint ?? m.attrs.start) / rate, name: m.attrs.name || "Marker" }));
  report.ok(`${tracks.length} tracks and ${tracks.reduce((n, t) => n + t.clips.length, 0)} clips`);
  return { format: "Adobe Audition", support: "full", name: stripExt(fileName), tempo, markers, tracks, report: report.done() };
}
