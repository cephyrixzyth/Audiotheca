/**
 * What every project importer produces: tracks, clips (audio or MIDI), tempo
 * and markers, with times in seconds, plus a report of what came across.
 */
import type { Note } from "../model";

/** An audio file a clip plays: embedded in the project file, or referenced by path. */
export type MediaRef = {
  /** Stable key shared by every clip that plays this file. */
  key: string;
  /** File name, used to find the file among the files the person adds or in the library. */
  name: string;
  /** The path as the project wrote it, for the report. */
  path?: string;
  /** Audio stored inside the project file. */
  data?: () => Promise<Blob>;
  /** Raw PCM stored inside the project (AAF/OMF), when the essence is not a playable file. */
  pcm?: { rate: number; channels: number; bits: number; bigEndian?: boolean; float?: boolean; read: () => Promise<Uint8Array> };
};

export type ImportAudioClip = {
  kind: "audio";
  name: string;
  /** Timeline start, seconds. */
  start: number;
  length: number;
  /** Where the clip starts inside its file, seconds. */
  offset: number;
  media: MediaRef;
  gain?: number;
  fadeIn?: number;
  fadeOut?: number;
  mute?: boolean;
  reverse?: boolean;
};
export type ImportMidiClip = {
  kind: "midi";
  name: string;
  start: number;
  length: number;
  /** Notes in seconds from the clip start. */
  notes: Note[];
  mute?: boolean;
};
export type ImportClip = ImportAudioClip | ImportMidiClip;

export type ImportTrack = {
  name: string;
  kind: "audio" | "midi" | "bus";
  /** Linear gain, 1 = 0 dB. */
  volume?: number;
  /** -1 (left) to 1 (right). */
  pan?: number;
  mute?: boolean;
  solo?: boolean;
  color?: string;
  /** MIDI tracks: use the drum kit. */
  drums?: boolean;
  clips: ImportClip[];
};

export type ReportLevel = "ok" | "partial" | "skipped" | "info";
export type ReportLine = { level: ReportLevel; text: string };

export type Support = "full" | "partial" | "media" | "none";
export type ImportedProject = {
  format: string;
  support: Support;
  name: string;
  tempo?: number;
  meter?: [number, number];
  tempoMap?: { time: number; tempo: number; meter?: [number, number] }[];
  markers: { time: number; name: string }[];
  tracks: ImportTrack[];
  report: ReportLine[];
};

export class Report {
  lines: ReportLine[] = [];
  private counts = new Map<string, number>();
  ok(text: string) {
    this.lines.push({ level: "ok", text });
  }
  info(text: string) {
    this.lines.push({ level: "info", text });
  }
  partial(text: string) {
    this.lines.push({ level: "partial", text });
  }
  /** Records something that was left out; repeats of the same reason are counted, not listed. */
  skip(reason: string) {
    const n = (this.counts.get(reason) ?? 0) + 1;
    this.counts.set(reason, n);
    if (n === 1) this.lines.push({ level: "skipped", text: reason });
  }
  done(): ReportLine[] {
    return this.lines.map((l) => {
      const n = l.level === "skipped" ? (this.counts.get(l.text) ?? 1) : 1;
      return n > 1 ? { ...l, text: `${l.text} (×${n})` } : l;
    });
  }
}

export const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
export const stripExt = (p: string) => baseName(p).replace(/\.[^.]+$/, "");
export function mediaKeyOf(path: string) {
  return path.replace(/\\/g, "/").toLowerCase();
}
export function pathMedia(path: string): MediaRef {
  return { key: mediaKeyOf(path), name: baseName(path), path };
}
/** decodeURIComponent that leaves the text alone when it holds a bare "%" (as in "100% wet.wav"). */
export function decodeUrlPath(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
