/**
 * Field recorder files: polyphonic (multichannel) Broadcast WAVs with BWF
 * and iXML metadata, as written by location sound recorders. Reads the time
 * reference (timecode of the first sample), frame rate, scene, take, tape,
 * notes and each channel's name, so an import can split the file into one
 * mono track per channel, name them, and place every file at its timecode.
 */
import type { FieldInfo } from "./model";

export type FieldFile = {
  channels: number;
  sampleRate: number;
  /** Frames (samples per channel). */
  frames: number;
  info: FieldInfo;
  /** Channel names from iXML, by interleave index (0-based). Missing names are empty. */
  names: string[];
  /** Channels the recorder marked as not armed or as unused, when it says. */
  unused: number[];
  description?: string;
};

const ascii = (b: Uint8Array) => {
  let s = "";
  for (const x of b) {
    if (x === 0) break;
    s += String.fromCharCode(x);
  }
  return s.trim();
};
const utf8 = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: false }).decode(b).replace(/\0+$/, "");

/** iXML <SPEED> rate like "25/1", "30000/1001" or "24000/1001 ND". */
export function parseRate(text: string): number | undefined {
  const m = text.trim().match(/^(\d+)(?:\s*\/\s*(\d+))?/);
  if (!m) return undefined;
  const v = Number(m[1]) / Number(m[2] ?? 1);
  return Number.isFinite(v) && v > 0 && v < 200 ? Math.round(v * 1000) / 1000 : undefined;
}

const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim() : undefined;
};

/** Reads the iXML document a recorder embeds. */
export function parseIxml(xml: string): { info: FieldInfo; names: string[]; unused: number[] } {
  const info: FieldInfo = {};
  const speed = tag(xml, "SPEED") ?? "";
  const rate = parseRate(tag(speed, "TIMECODE_RATE") ?? "");
  if (rate) info.fps = rate;
  for (const [key, name] of [["scene", "SCENE"], ["take", "TAKE"], ["tape", "TAPE"], ["note", "NOTE"]] as const) {
    const v = tag(xml, name);
    if (v) info[key] = v.slice(0, 200);
  }
  const names: string[] = [];
  const unused: number[] = [];
  const list = tag(xml, "TRACK_LIST") ?? "";
  for (const m of list.matchAll(/<TRACK>([\s\S]*?)<\/TRACK>/gi)) {
    const t = m[1];
    const index = Number(tag(t, "INTERLEAVE_INDEX") ?? tag(t, "CHANNEL_INDEX") ?? NaN) - 1;
    if (!Number.isInteger(index) || index < 0 || index > 255) continue;
    names[index] = (tag(t, "NAME") ?? "").slice(0, 100);
    const fn = (tag(t, "FUNCTION") ?? "").toUpperCase();
    if (fn === "NONE" || fn === "UNUSED") unused.push(index);
  }
  for (let i = 0; i < names.length; i++) names[i] ??= "";
  return { info, names, unused };
}

/**
 * Reads a WAV's header chunks (RIFF or RF64). Only the first few megabytes are
 * needed; returns null for anything that is not a PCM or float WAV.
 */
export function readFieldWav(bytes: ArrayBuffer): FieldFile | null {
  const v = new DataView(bytes);
  if (bytes.byteLength < 12) return null;
  const id = ascii(new Uint8Array(bytes, 0, 4));
  if ((id !== "RIFF" && id !== "RF64" && id !== "BW64") || ascii(new Uint8Array(bytes, 8, 4)) !== "WAVE") return null;
  let channels = 0,
    sampleRate = 0,
    bits = 0,
    dataSize = 0;
  let ds64Data = 0;
  let timeReference: number | undefined;
  let description: string | undefined;
  let ixml: ReturnType<typeof parseIxml> | null = null;
  let at = 12;
  while (at + 8 <= bytes.byteLength) {
    const name = String.fromCharCode(...new Uint8Array(bytes, at, 4));
    const size = v.getUint32(at + 4, true);
    const body = at + 8;
    const avail = Math.max(0, Math.min(size, bytes.byteLength - body));
    if (name === "ds64" && avail >= 24) ds64Data = v.getUint32(body + 8, true) + v.getUint32(body + 12, true) * 2 ** 32;
    else if (name === "fmt " && avail >= 16) {
      channels = v.getUint16(body + 2, true);
      sampleRate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
    } else if (name === "bext" && avail >= 346) {
      description = ascii(new Uint8Array(bytes, body, 256)) || undefined;
      const low = v.getUint32(body + 338, true),
        high = v.getUint32(body + 342, true);
      timeReference = low + high * 2 ** 32;
    } else if (name === "iXML" && avail > 0) ixml = parseIxml(utf8(new Uint8Array(bytes, body, avail)));
    else if (name === "data") {
      dataSize = size === 0xffffffff && ds64Data ? ds64Data : size;
      // The data chunk is usually last and may run past the bytes read; header chunks after it are rare.
      if (body + size > bytes.byteLength) break;
    }
    at = body + size + (size & 1);
  }
  if (!channels || !sampleRate || !bits) return null;
  const frames = Math.floor(dataSize / (channels * (bits / 8)));
  const info: FieldInfo = { ...(ixml?.info ?? {}) };
  if (timeReference !== undefined && sampleRate) info.timecode = timeReference / sampleRate;
  return { channels, sampleRate, frames, info, names: Array.from({ length: channels }, (_, i) => ixml?.names[i] ?? ""), unused: ixml?.unused ?? [], ...(description ? { description } : {}) };
}

/** A name for one channel of a field file: the recorder's track name, else "Ch N". */
export function channelName(file: Pick<FieldFile, "names" | "info">, fileName: string, channel: number, split: boolean) {
  const base = fileName.replace(/\.[^.]+$/, "");
  const label = file.names[channel] || (split ? "Ch " + (channel + 1) : "");
  const takeName = [file.info.scene && "Sc " + file.info.scene, file.info.take && "Tk " + file.info.take].filter(Boolean).join(" ");
  return [label, takeName || base].filter(Boolean).join(" · ").slice(0, 200) || base;
}

export type FieldPlacement = {
  file: number;
  /** Channel indexes in the file this track plays (one for a split file). */
  channels: number[];
  name: string;
  /** Group key, so channels of one take land on neighbouring tracks in the same order each time. */
  lane: string;
  start: number;
};

/**
 * Plans where field files land. With `split`, every used channel becomes its
 * own mono track; otherwise each file is one track. Files with timecode are
 * placed at their timecode minus the session's start timecode; when the
 * session has none yet, the earliest file sets it (`start` in the result).
 * Files without timecode go after the last placed file.
 */
export function planFieldImport(
  files: { name: string; file: FieldFile }[],
  o: { split: boolean; skipUnused: boolean; sessionStart?: number; at: number },
): { placements: FieldPlacement[]; start: number | undefined } {
  const coded = files.filter((f) => f.file.info.timecode !== undefined);
  const start = o.sessionStart ?? (coded.length ? Math.min(...coded.map((f) => f.file.info.timecode!)) : undefined);
  const placements: FieldPlacement[] = [];
  let tail = o.at;
  files.forEach(({ name, file }, i) => {
    const tc = file.info.timecode;
    const at = tc !== undefined && start !== undefined ? Math.max(0, tc - start) : tail;
    tail = Math.max(tail, at + file.frames / file.sampleRate);
    if (o.split && file.channels > 1) {
      for (let c = 0; c < file.channels; c++) {
        if (o.skipUnused && file.unused.includes(c)) continue;
        placements.push({ file: i, channels: [c], name: channelName(file, name, c, true), lane: file.names[c] || "Ch " + (c + 1), start: at });
      }
    } else placements.push({ file: i, channels: Array.from({ length: file.channels }, (_, c) => c), name: channelName(file, name, -1, false), lane: "file", start: at });
  });
  return { placements, start };
}
