/** CMX 3600 edit decision lists (.edl): audio events with source clip names. */
import { Report, pathMedia, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";

export function parseEdl(text: string, fileName: string, fps = 30): ImportedProject {
  const report = new Report();
  const tc = (s: string) => {
    const m = /^(\d+):(\d+):(\d+)[:;.](\d+)$/.exec(s);
    return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / fps : NaN;
  };
  type Event = { reel: string; channels: string; srcIn: number; srcOut: number; recIn: number; recOut: number; name?: string };
  const events: Event[] = [];
  let title = stripExt(fileName);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("TITLE:")) title = line.slice(6).trim() || title;
    const m = /^\d+\s+(\S+)\s+(\S+)\s+(C|D|W\d*|K\S*)\s+(?:\d+\s+)?(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/.exec(line);
    if (m) {
      events.push({ reel: m[1], channels: m[2], srcIn: tc(m[4]), srcOut: tc(m[5]), recIn: tc(m[6]), recOut: tc(m[7]) });
      if (m[3] !== "C") report.skip("Dissolves and wipes were imported as cuts");
      continue;
    }
    const name = /^\*\s*(?:FROM CLIP NAME|SOURCE FILE):\s*(.+)$/i.exec(line);
    if (name && events.length) events[events.length - 1].name ??= name[1].trim();
  }
  const audio = events.filter((e) => /^A/i.test(e.channels) && Number.isFinite(e.recIn));
  if (events.length > audio.length) report.skip("Video events were not imported");
  const zero = audio.length ? Math.min(...audio.map((e) => e.recIn)) : 0;
  const byChannel = new Map<string, ImportTrack>();
  const media = new Map<string, MediaRef>();
  for (const e of audio) {
    const file = e.name ?? e.reel;
    const ref = media.get(file) ?? pathMedia(file);
    media.set(file, ref);
    const track = byChannel.get(e.channels) ?? { name: "Audio " + e.channels.replace(/^A/i, "") || "Audio", kind: "audio" as const, clips: [] };
    byChannel.set(e.channels, track);
    track.clips.push({ kind: "audio", name: file, start: e.recIn - zero, length: e.recOut - e.recIn, offset: e.srcIn, media: ref });
  }
  report.ok(`${audio.length} audio events on ${byChannel.size} tracks`);
  report.partial(`Timecode read at ${fps} frames per second; the first event starts the session (it was at ${zero.toFixed(2)} s). Source timecode is taken as seconds into each file.`);
  return { format: "Edit decision list", support: "partial", name: title, markers: [], tracks: [...byChannel.values()], report: report.done() };
}
