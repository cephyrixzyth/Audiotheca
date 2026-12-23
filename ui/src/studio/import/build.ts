/** Turns an imported project and its decoded audio into a Studio session. */
import { MAX_TIME, clamp, emptySession, newClip, newTrack } from "../model";
import type { Clip, Session, Source, TempoChange } from "../model";
import { newMidiClip } from "../midi";
import { instrumentFromPreset } from "../instrument";
import type { ImportedProject, MediaRef, ReportLine } from "./types";

export type DecodedMedia = { source: Source; buffer: AudioBuffer; blob: Blob };

/** Converts tempo changes given in seconds into Studio's bar-based tempo map. */
function tempoChanges(p: ImportedProject, meter: [number, number]): TempoChange[] {
  const points = (p.tempoMap ?? [])
    .filter((pt) => Number.isFinite(pt.time) && Number.isFinite(pt.tempo) && pt.tempo > 0)
    .map((pt) => ({ ...pt, tempo: clamp(pt.tempo, 20, 300) }))
    .sort((a, b) => a.time - b.time);
  if (points.length < 2) return [];
  const out: TempoChange[] = [];
  let bar = 0,
    at = 0,
    tempo = points[0].tempo,
    m = points[0].meter ?? meter;
  for (const pt of points.slice(1)) {
    const barLen = (60 / tempo) * m[0] * (4 / m[1]);
    const bars = Math.max(1, Math.round((pt.time - at) / barLen));
    bar += bars;
    at += bars * barLen;
    tempo = clamp(pt.tempo, 20, 300);
    m = pt.meter ?? m;
    if (out.length && out[out.length - 1].bar === bar) out[out.length - 1] = { bar, tempo, meter: m };
    else out.push({ bar, tempo, meter: m });
  }
  return out.slice(0, 500);
}

export function buildSession(
  p: ImportedProject,
  media: Map<string, DecodedMedia>,
  fresh: () => string,
): { session: Session; report: ReportLine[]; missing: MediaRef[] } {
  const s = emptySession();
  s.name = p.name.slice(0, 100);
  if (p.tempo) s.tempo = clamp(Math.round(p.tempo * 1000) / 1000, 20, 300);
  if (p.meter && p.meter[0] >= 1 && p.meter[0] <= 32 && [1, 2, 4, 8, 16].includes(p.meter[1])) s.meter = p.meter;
  const map = tempoChanges(p, s.meter);
  if (map.length) s.tempoMap = map;
  const report: ReportLine[] = [...p.report];
  const missing = new Map<string, MediaRef>();
  let missingClips = 0,
    clipped = 0,
    unreadable = 0;
  const used = new Set<string>();
  p.tracks.forEach((it, index) => {
    const t = newTrack(fresh(), it.name.slice(0, 100) || "Track", s.tracks.length, it.kind);
    if (it.volume !== undefined && Number.isFinite(it.volume)) t.volume = clamp(it.volume, 0, 2);
    if (it.pan !== undefined && Number.isFinite(it.pan)) t.pan = clamp(it.pan, -1, 1);
    t.mute = !!it.mute;
    t.solo = !!it.solo;
    if (it.color && /^#[\da-f]{6}$/i.test(it.color)) t.color = it.color;
    if (it.kind === "midi") t.instrument = instrumentFromPreset(it.drums ? "Drum kit" : "Soft keys");
    void index;
    const clips: Clip[] = [];
    for (const c of it.clips) {
      // A value a reader could not make sense of must not reach the session as NaN.
      if (!Number.isFinite(c.start) || !Number.isFinite(c.length)) {
        unreadable++;
        continue;
      }
      if (c.start < 0) clipped++;
      const start = clamp(c.start, 0, MAX_TIME);
      if (c.kind === "midi") {
        if (it.kind !== "midi") continue;
        const clip = newMidiClip(fresh(), start, Math.max(0.05, c.length), c.name.slice(0, 100));
        clip.notes = c.notes
          .filter((n) => Number.isFinite(n.time) && Number.isFinite(n.length))
          .map((n) => ({ pitch: Math.round(clamp(n.pitch, 0, 127)), velocity: clamp(n.velocity, 0.01, 1), time: Math.max(0, n.time), length: Math.max(0.01, n.length) }));
        if (c.mute) clip.mute = true;
        clips.push(clip);
        continue;
      }
      if (it.kind !== "audio") continue;
      const m = media.get(c.media.key);
      if (!m) {
        missing.set(c.media.key, c.media);
        missingClips++;
        continue;
      }
      used.add(m.source.id);
      const dur = m.source.duration;
      const offset = clamp(Number.isFinite(c.offset) ? c.offset : 0, 0, Math.max(0, dur - 0.01));
      const length = Math.min(c.length > 0 ? c.length : dur - offset, dur - offset);
      if (length < 0.005) continue;
      const clip = newClip(fresh(), m.source, start, c.name.slice(0, 100) || m.source.name);
      clip.offset = offset;
      clip.length = length;
      if (c.gain !== undefined && Number.isFinite(c.gain)) clip.gain = clamp(c.gain, 0, 4);
      clip.fadeIn = clamp(Number.isFinite(c.fadeIn) ? c.fadeIn! : 0, 0, length / 2);
      clip.fadeOut = clamp(Number.isFinite(c.fadeOut) ? c.fadeOut! : 0, 0, length / 2);
      if (c.mute) clip.mute = true;
      if (c.reverse) clip.reverse = true;
      clips.push(clip);
    }
    t.clips = clips.sort((a, b) => a.start - b.start);
    s.tracks.push(t);
  });
  s.sources = [...media.values()].filter((m) => used.has(m.source.id)).map((m) => m.source);
  s.markers = p.markers
    .filter((m) => Number.isFinite(m.time) && m.time >= 0)
    .slice(0, 1000)
    .map((m) => ({ id: fresh(), time: clamp(m.time, 0, MAX_TIME), name: m.name.slice(0, 100) || "Marker" }));
  const end = Math.max(8, ...s.tracks.flatMap((t) => t.clips.map((c) => c.start + c.length)));
  s.loop = { start: 0, end: Math.min(end, MAX_TIME), enabled: false };
  if (unreadable) report.push({ level: "skipped", text: `${unreadable} clip${unreadable === 1 ? " was" : "s were"} left out because the file gives no usable position or length for ${unreadable === 1 ? "it" : "them"}` });
  if (clipped) report.push({ level: "partial", text: `${clipped} clips started before the session's zero and were moved to the start` });
  if (missingClips)
    report.push({ level: "skipped", text: `${missingClips} clip${missingClips === 1 ? " was" : "s were"} left out because their audio was not found: ${[...missing.values()].slice(0, 12).map((m) => m.name).join(", ")}${missing.size > 12 ? ` and ${missing.size - 12} more` : ""}` });
  return { session: s, report, missing: [...missing.values()] };
}
