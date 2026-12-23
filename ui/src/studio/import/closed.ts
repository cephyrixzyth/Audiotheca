/**
 * Formats whose arrangement data is not published. What can be read reliably is
 * the audio a project uses (and sometimes its tempo), so these imports bring the
 * audio in as tracks and say plainly what was left behind and how to get it.
 */
import { readZip } from "./archive";
import { descendants, num, parseXml } from "./xml";
import type { XmlNode } from "./xml";
import { Report, baseName, decodeUrlPath, pathMedia, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";

export const AUDIO_EXT = /\.(wav|wave|bwf|aif|aiff|aifc|mp3|flac|ogg|m4a|caf|sd2|opus)$/i;

/** Every audio file name becomes a track with the whole file at the start of the session. */
export function mediaOnly(format: string, name: string, files: (string | MediaRef)[], report: Report, tempo?: number): ImportedProject {
  const seen = new Set<string>();
  const tracks: ImportTrack[] = [];
  for (const f of files) {
    const ref = typeof f === "string" ? pathMedia(f) : f;
    if (seen.has(ref.name.toLowerCase())) continue;
    seen.add(ref.name.toLowerCase());
    tracks.push({ name: stripExt(ref.name), kind: "audio", clips: [{ kind: "audio", name: stripExt(ref.name), start: 0, length: 0, offset: 0, media: ref }] });
  }
  if (tracks.length) report.partial(`Found ${tracks.length} audio file${tracks.length === 1 ? "" : "s"}; each is on its own track at the start of the session, ready to arrange.`);
  else report.skip("No audio files were found in this project");
  return { format, support: "media", name, tempo, markers: [], tracks, report: report.done() };
}

/** Printable strings (ASCII/UTF-8 and UTF-16LE) that look like audio file names or paths. */
export function audioNamesIn(b: Uint8Array): string[] {
  const out = new Set<string>();
  let s = "";
  const flush = () => {
    const m = s.match(/[^\0"<>|*?]*\.(wav|wave|bwf|aif|aiff|aifc|mp3|flac|ogg|m4a|caf|sd2)\b/gi);
    if (m) for (const x of m) if (x.trim().length > 4) out.add(x.trim());
    s = "";
  };
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c >= 0x20 && c < 0x7f) s += String.fromCharCode(c);
    else if (c >= 0xc2 && c <= 0xf4 && i + 1 < b.length) s += "_";
    else flush();
  }
  flush();
  // UTF-16LE pass
  for (let i = 0; i + 1 < b.length; i += 2) {
    const c = b[i] | (b[i + 1] << 8);
    if (c >= 0x20 && c < 0xd800 && c !== 0x7f) s += String.fromCharCode(c);
    else flush();
  }
  flush();
  for (let i = 1; i + 1 < b.length; i += 2) {
    const c = b[i] | (b[i + 1] << 8);
    if (c >= 0x20 && c < 0xd800 && c !== 0x7f) s += String.fromCharCode(c);
    else flush();
  }
  flush();
  // Keep the longest form of each file name (full paths beat bare names).
  const byName = new Map<string, string>();
  for (const x of out) {
    const n = baseName(x).toLowerCase();
    if (!byName.has(n) || x.length > byName.get(n)!.length) byName.set(n, x);
  }
  return [...byName.values()];
}

/** Pro Tools sessions are lightly obfuscated: every byte after the header is XORed with a key derived from two header bytes. */
export function unscramblePtx(input: Uint8Array): Uint8Array {
  const b = new Uint8Array(input);
  if (b.length < 0x14) throw new Error("This Pro Tools session is too short.");
  const type = b[0x12],
    value = b[0x13];
  const delta = (mul: number, negative: boolean) => {
    for (let i = 0; i < 256; i++) if (((i * mul) & 0xff) === value) return negative ? -i : i;
    return 0;
  };
  let d: number;
  if (type === 0x01) d = delta(53, false);
  else if (type === 0x05) d = delta(11, true);
  else throw new Error("This Pro Tools session version is not recognised.");
  const key = new Uint8Array(256);
  for (let i = 0; i < 256; i++) key[i] = (i * d) & 0xff;
  for (let i = 0x14; i < b.length; i++) b[i] ^= key[type === 0x01 ? i & 0xff : (i >> 12) & 0xff];
  return b;
}

export function parseProTools(bytes: Uint8Array, fileName: string): ImportedProject {
  const report = new Report();
  let names: string[] = [];
  try {
    names = audioNamesIn(unscramblePtx(bytes));
  } catch (e) {
    report.skip(e instanceof Error ? e.message : String(e));
  }
  report.skip("Pro Tools' track layout, clip positions, plug-ins and automation are not published, so they were not imported");
  report.info("For the full arrangement, use File → Export → Selected Tracks as New AAF/OMF in Pro Tools (Enforce Avid Compatibility, embed or copy audio), then import the AAF here.");
  report.info("Pro Tools keeps audio in the session's Audio Files folder: add that folder when asked for audio.");
  return mediaOnly("Pro Tools session", stripExt(fileName), names, report);
}

export function parseCubase(bytes: Uint8Array, fileName: string): ImportedProject {
  const report = new Report();
  const names = audioNamesIn(bytes);
  // Tempo is stored as a double after "Tempo" in many versions; read it when it is plausible.
  report.skip("Cubase/Nuendo track layout, event positions, plug-ins and automation are not published, so they were not imported");
  report.info("For the full arrangement, use File → Export → AAF (or OMF, or DAWproject in Cubase 14 and later), then import that file here.");
  report.info("Cubase keeps audio in the project's Audio folder: add that folder when asked for audio.");
  return mediaOnly(/\.npr$/i.test(fileName) ? "Nuendo project" : "Cubase project", stripExt(fileName), names, report);
}

export async function parseStudioOne(bytes: Uint8Array, fileName: string): Promise<ImportedProject> {
  const report = new Report();
  const entries = readZip(bytes);
  const xml = async (name: string) => {
    const e = entries.find((x) => x.name.toLowerCase() === name.toLowerCase());
    return e ? parseXml(new TextDecoder().decode(await e.read())) : undefined;
  };
  const pool = await xml("Song/mediapool.xml");
  const song = await xml("Song/song.xml");
  // The media pool lists every clip with a URL; the song refers to clips by id.
  const clips = new Map<string, MediaRef>();
  for (const el of pool ? descendants(pool, "AudioClip") : []) {
    const url = el.attrs.url ?? descendants(el, "Url")[0]?.attrs.url;
    const id = el.attrs.mediaID ?? el.attrs["x:id"] ?? el.attrs.id;
    if (url && id) clips.set(id, pathMedia(decodeUrlPath(url.replace(/^file:\/\/(localhost)?/, ""))));
  }
  let tempo: number | undefined;
  const tempoEl = song && descendants(song, "TempoMapSegment")[0];
  if (tempoEl) tempo = 60 / num(tempoEl.attrs.tempo, 0.5) || undefined;
  const tracks: ImportTrack[] = [];
  const events = (n: XmlNode) => descendants(n, "AudioEvent");
  for (const t of song ? descendants(song, "MediaTrack") : []) {
    const audio = events(t);
    if (!audio.length) continue;
    const track: ImportTrack = { name: t.attrs.name || "Track " + (tracks.length + 1), kind: "audio", clips: [] };
    for (const ev of audio) {
      const ref = clips.get(ev.attrs.clipID ?? "");
      if (!ref) continue;
      // Positions are seconds in recent versions.
      track.clips.push({ kind: "audio", name: ev.attrs.name || ref.name, start: num(ev.attrs.start), length: num(ev.attrs.length), offset: num(ev.attrs.offset), media: ref, gain: ev.attrs.gain ? num(ev.attrs.gain, 1) : undefined, mute: ev.attrs.mute === "1" });
    }
    if (track.clips.length) tracks.push(track);
  }
  if (tracks.length) {
    report.partial(`${tracks.length} audio tracks read from an unpublished format; check clip positions against the original.`);
    report.skip("Instrument parts, plug-ins and automation were not imported");
    report.info("For a complete transfer, use Song → Export Song as DAWproject (Studio One 6.5 and later) or AAF.");
    report.info("Studio One keeps audio in the song's Media folder: add that folder when asked for audio.");
    return { format: "Studio One song", support: "partial", name: stripExt(fileName), tempo, markers: [], tracks, report: report.done() };
  }
  report.skip("The song's arrangement could not be read; only its audio files were found");
  report.info("For a complete transfer, use Song → Export Song as DAWproject (Studio One 6.5 and later) or AAF.");
  return mediaOnly("Studio One song", stripExt(fileName), [...clips.values()], report, tempo);
}

/** FL Studio: a stream of events. Tempo and the samples the channels use are read. */
export function parseFl(bytes: Uint8Array, fileName: string): ImportedProject {
  const report = new Report();
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (tag(0) !== "FLhd") throw new Error("This is not an FL Studio project.");
  let at = 8 + v.getUint32(4, true);
  if (tag(at) !== "FLdt") throw new Error("This FL Studio project is damaged.");
  at += 8;
  let tempo: number | undefined;
  const samples: string[] = [];
  let unicode = false;
  while (at < bytes.length) {
    const id = bytes[at++];
    let size = 0;
    if (id < 64) size = 1;
    else if (id < 128) size = 2;
    else if (id < 192) size = 4;
    else {
      let shift = 0,
        b = 0;
      do {
        b = bytes[at++];
        size |= (b & 0x7f) << shift;
        shift += 7;
      } while (b & 0x80 && at < bytes.length);
    }
    const data = bytes.subarray(at, at + size);
    at += size;
    // A cut-off file ends inside an event; keep what was read so far.
    if (at > bytes.length) break;
    if (id === 66 && !tempo) tempo = v.getUint16(at - 2, true);
    else if (id === 156) tempo = v.getUint32(at - 4, true) / 1000;
    else if (id === 199) unicode = /^(1[1-9]|[2-9]\d)\./.test(new TextDecoder().decode(data));
    else if (id === 196) {
      const name = (unicode ? new TextDecoder("utf-16le") : new TextDecoder()).decode(data).replace(/\0+$/, "");
      if (name) samples.push(name.replace(/^%FLStudioFactoryData%/i, "FL Studio"));
    }
  }
  report.skip("FL Studio's playlist, patterns and plug-ins are not published, so they were not imported");
  report.info("For the arrangement, export stems (File → Export → Wave file, Split mixer tracks) or MIDI (File → Export → MIDI file) and import those.");
  return mediaOnly("FL Studio project", stripExt(fileName), samples.filter((s) => AUDIO_EXT.test(s)), report, tempo && tempo > 10 && tempo < 999 ? tempo : undefined);
}

export function parseRescue(format: string, fileName: string, files: string[], advice: string): ImportedProject {
  const report = new Report();
  report.skip(`${format} files are not readable outside ${format.split(" ")[0]}, so the arrangement was not imported`);
  report.info(advice);
  return mediaOnly(format, stripExt(fileName), files.filter((f) => AUDIO_EXT.test(f)), report);
}

