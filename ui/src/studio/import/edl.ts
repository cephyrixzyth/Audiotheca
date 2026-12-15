/** CMX 3600 edit decision lists (.edl): audio events with source clip names, dissolves as crossfades. */
import { Report, pathMedia, stripExt } from "./types";
import type { ImportAudioClip, ImportTrack, ImportedProject, MediaRef } from "./types";

type Event = {
  num: string;
  reel: string;
  /** Audio channel numbers this event plays on (1-based). Empty for video only. */
  channels: number[];
  transition: string;
  /** Dissolve length in frames. */
  frames: number;
  srcIn: string;
  srcOut: string;
  recIn: string;
  recOut: string;
  name?: string;
};

/** Audio channel numbers in a CMX channel field: A, A2, AA, A1/A2, AA/V, B (audio 1 + video), V. */
export function edlChannels(field: string): number[] {
  const f = field.toUpperCase();
  if (f === "B") return [1];
  if (f === "AA" || f === "AA/V") return [1, 2];
  const out = new Set<number>();
  for (const part of f.split("/")) {
    const m = /^A(\d*)$/.exec(part);
    if (m) out.add(m[1] ? +m[1] : 1);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Seconds for a timecode. Drop-frame (`;` or FCM: DROP FRAME) skips frame labels 0 and 1 each
 * minute except every tenth, so labels map to real 29.97 fps time.
 */
export function timecodeSeconds(tc: string, fps: number, drop: boolean): number {
  const m = /^(\d+):(\d+):(\d+)[:;.,](\d+)$/.exec(tc);
  if (!m) return NaN;
  const [h, min, s, f] = [+m[1], +m[2], +m[3], +m[4]];
  if (!drop) return h * 3600 + min * 60 + s + f / fps;
  const nominal = Math.round(fps);
  const totalMinutes = h * 60 + min;
  const dropped = 2 * (totalMinutes - Math.floor(totalMinutes / 10));
  const frames = (h * 3600 + min * 60 + s) * nominal + f - dropped;
  return frames / (nominal * 1000 / 1001);
}

/** Frame rate from the largest frame label: 24, 25 or 30 (29.97 when drop-frame). */
function inferRate(events: Event[], dropHeader: boolean): { fps: number; drop: boolean; guessed: boolean } {
  const labels = events.flatMap((e) => [e.srcIn, e.srcOut, e.recIn, e.recOut]);
  const drop = dropHeader || labels.some((l) => l.includes(";"));
  if (drop) return { fps: 30 * 1000 / 1001, drop: true, guessed: false };
  const frames = labels.map((l) => +(/[:;.,](\d+)$/.exec(l)?.[1] ?? 0));
  const max = Math.max(0, ...frames);
  if (max >= 25) return { fps: 30, drop: false, guessed: false };
  if (max === 24) return { fps: 25, drop: false, guessed: false };
  if (max === 23 && labels.length >= 16) return { fps: 24, drop: false, guessed: false };
  return { fps: 30, drop: false, guessed: true };
}

export function parseEdl(text: string, fileName: string, fps?: number): ImportedProject {
  const report = new Report();
  const events: Event[] = [];
  let title = stripExt(fileName);
  let dropHeader = false;
  let speedChanges = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("TITLE:")) title = line.slice(6).trim() || title;
    if (/^FCM:\s*DROP FRAME/i.test(line)) dropHeader = true;
    if (/^M2\s/.test(line)) speedChanges++;
    const m = /^(\d+)\s+(\S+)\s+(\S+)\s+(C|D|W\d*|K\S*)\s+(?:(\d+)\s+)?(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/.exec(line);
    if (m) {
      events.push({
        num: m[1], reel: m[2], channels: edlChannels(m[3]), transition: m[4], frames: m[5] ? +m[5] : 0,
        srcIn: m[6], srcOut: m[7], recIn: m[8], recOut: m[9],
      });
      if (/^[WK]/.test(m[4])) report.skip("Wipes and keys were imported as cuts");
      continue;
    }
    const aud = /^AUD\s+([\d\s]+)$/i.exec(line);
    if (aud && events.length) {
      const last = events[events.length - 1];
      last.channels = [...new Set([...last.channels, ...aud[1].trim().split(/\s+/).map(Number)])].sort((a, b) => a - b);
      continue;
    }
    const name = /^\*\s*(?:FROM CLIP NAME|SOURCE FILE):\s*(.+)$/i.exec(line);
    if (name && events.length) events[events.length - 1].name ??= name[1].trim();
  }
  if (speedChanges) report.skip(`${speedChanges} speed change${speedChanges === 1 ? "" : "s"} (M2) ignored; those events play at normal speed`);

  const rate = fps ? { fps, drop: false, guessed: false } : inferRate(events, dropHeader);
  const sec = (tc: string) => timecodeSeconds(tc, rate.fps, rate.drop);
  const audio = events.filter((e) => e.channels.length && Number.isFinite(sec(e.recIn)));
  if (events.some((e) => !e.channels.length)) report.skip("Video events were not imported");
  const zero = audio.length ? Math.min(...audio.map((e) => sec(e.recIn))) : 0;

  const byChannel = new Map<number, ImportTrack>();
  const media = new Map<string, MediaRef>();
  let dissolves = 0;
  for (const e of audio) {
    const start = sec(e.recIn) - zero;
    const length = sec(e.recOut) - sec(e.recIn);
    const fade = e.transition === "D" ? e.frames / rate.fps : 0;
    for (const channel of e.channels) {
      const track = byChannel.get(channel) ?? { name: `Audio ${channel}`, kind: "audio" as const, clips: [] };
      byChannel.set(channel, track);
      if (fade > 0) {
        // The outgoing clip keeps playing under the incoming one for the dissolve's length.
        const previous = track.clips[track.clips.length - 1] as ImportAudioClip | undefined;
        if (previous && Math.abs(previous.start + previous.length - start) < 0.5 / rate.fps) {
          previous.length += fade;
          previous.fadeOut = fade;
        }
      }
      // A dissolve's first line names the outgoing source with no length; it adds no clip.
      if (length <= 0) continue;
      const file = e.name ?? e.reel;
      const ref = media.get(file) ?? pathMedia(file);
      media.set(file, ref);
      const clip: ImportAudioClip = { kind: "audio", name: file, start, length, offset: sec(e.srcIn), media: ref };
      if (fade > 0) clip.fadeIn = Math.min(fade, length);
      track.clips.push(clip);
    }
    if (fade > 0) dissolves++;
  }
  const tracks = [...byChannel.entries()].sort(([a], [b]) => a - b).map(([, track]) => track);
  const clips = tracks.reduce((n, t) => n + t.clips.length, 0);
  report.ok(`${clips} audio events on ${tracks.length} track${tracks.length === 1 ? "" : "s"}`);
  if (dissolves) report.ok(`${dissolves} dissolve${dissolves === 1 ? "" : "s"} imported as crossfades`);
  const rateLabel = rate.drop ? "29.97 fps drop-frame" : `${Math.round(rate.fps * 100) / 100} fps`;
  report.info(`Timecode read at ${rateLabel}${rate.guessed ? " (assumed: the list never shows a frame above 23)" : ""}; the first event starts the session (it was at ${zero.toFixed(2)} s).`);
  report.partial("Source timecode is taken as seconds into each file; files whose own timecode does not start at zero will need their clip offsets checked.");
  return { format: "Edit decision list", support: "partial", name: title, markers: [], tracks, report: report.done() };
}
