/**
 * Metadata for exported audio: one set of tags written the way each format
 * expects (ID3v2.4 for MP3, Vorbis comments for FLAC and Opus, iTunes atoms
 * for M4A, a LIST/INFO chunk plus an id3 chunk for WAV).
 */

export type ExportTags = {
  title?: string;
  artist?: string;
  album?: string;
  albumArtist?: string;
  year?: string;
  genre?: string;
  /** "3" or "3/12". */
  track?: string;
  composer?: string;
  comment?: string;
  copyright?: string;
  isrc?: string;
  /** Album art (JPEG or PNG). */
  cover?: { mime: string; bytes: Uint8Array };
  /** Loudness tags (ReplayGain style) worked out from the bounce. */
  replayGain?: { gainDb: number; peak: number };
  /** Chapters (podcasts, audiobooks, DJ mixes), from the session's markers. */
  chapters?: { start: number; end: number; title: string }[];
};

export const TAG_FIELDS: { key: Exclude<keyof ExportTags, "cover" | "replayGain" | "chapters">; label: string }[] = [
  { key: "title", label: "Title" },
  { key: "artist", label: "Artist" },
  { key: "album", label: "Album" },
  { key: "albumArtist", label: "Album artist" },
  { key: "year", label: "Year" },
  { key: "genre", label: "Genre" },
  { key: "track", label: "Track number" },
  { key: "composer", label: "Composer" },
  { key: "copyright", label: "Copyright" },
  { key: "isrc", label: "ISRC" },
  { key: "comment", label: "Comment" },
];

const enc = new TextEncoder();
const clean = (v: string | undefined) => (v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 500);

/** ReplayGain 2.0 reference is -18 LUFS. */
export function replayGainFor(lufs: number, peak: number) {
  return Number.isFinite(lufs) ? { gainDb: Math.round((-18 - lufs) * 100) / 100, peak } : undefined;
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
const u32be = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const u32le = (n: number) => new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
const syncsafe = (n: number) => new Uint8Array([(n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127]);
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);

/* ---------------- ID3v2.4 ---------------- */

function id3Frame(id: string, body: Uint8Array) {
  return concat([ascii(id), syncsafe(body.length), new Uint8Array([0, 0]), body]);
}
const id3Text = (id: string, text: string) => id3Frame(id, concat([new Uint8Array([3]), enc.encode(text)]));
function id3Txxx(description: string, value: string) {
  return id3Frame("TXXX", concat([new Uint8Array([3]), enc.encode(description), new Uint8Array([0]), enc.encode(value)]));
}

/** A complete ID3v2.4 tag (header and frames), or an empty array when there is nothing to write. */
export function id3v2(tags: ExportTags): Uint8Array {
  const frames: Uint8Array[] = [];
  const text: [string, string | undefined][] = [
    ["TIT2", tags.title], ["TPE1", tags.artist], ["TALB", tags.album], ["TPE2", tags.albumArtist], ["TDRC", tags.year],
    ["TCON", tags.genre], ["TRCK", tags.track], ["TCOM", tags.composer], ["TCOP", tags.copyright], ["TSRC", tags.isrc],
  ];
  for (const [id, value] of text) if (clean(value)) frames.push(id3Text(id, clean(value)));
  if (clean(tags.comment)) frames.push(id3Frame("COMM", concat([new Uint8Array([3]), ascii("eng"), new Uint8Array([0]), enc.encode(clean(tags.comment))])));
  frames.push(id3Text("TSSE", "Audiotheca Studio"));
  if (tags.replayGain) {
    frames.push(id3Txxx("REPLAYGAIN_TRACK_GAIN", tags.replayGain.gainDb.toFixed(2) + " dB"));
    frames.push(id3Txxx("REPLAYGAIN_TRACK_PEAK", tags.replayGain.peak.toFixed(6)));
  }
  if (tags.cover) {
    frames.push(id3Frame("APIC", concat([new Uint8Array([3]), ascii(tags.cover.mime), new Uint8Array([0, 3, 0]), tags.cover.bytes])));
  }
  const chapters = tags.chapters ?? [];
  if (chapters.length) {
    const ids = chapters.map((_, i) => "chp" + i);
    // Table of contents: top level, ordered, every chapter.
    frames.push(id3Frame("CTOC", concat([ascii("toc"), new Uint8Array([0, 3, chapters.length]), ...ids.map((id) => concat([ascii(id), new Uint8Array([0])]))])));
    chapters.forEach((c, i) => {
      const ms = (t: number) => u32be(Math.max(0, Math.round(t * 1000)));
      frames.push(id3Frame("CHAP", concat([ascii(ids[i]), new Uint8Array([0]), ms(c.start), ms(c.end), u32be(0xffffffff), u32be(0xffffffff), id3Text("TIT2", clean(c.title) || "Chapter " + (i + 1))])));
    });
  }
  const body = concat(frames);
  return concat([ascii("ID3"), new Uint8Array([4, 0, 0]), syncsafe(body.length), body]);
}

/* ---------------- Vorbis comments (FLAC, Opus) ---------------- */

export function vorbisFields(tags: ExportTags): string[] {
  const out: string[] = [];
  const add = (k: string, v: string | undefined) => clean(v) && out.push(k + "=" + clean(v));
  add("TITLE", tags.title);
  add("ARTIST", tags.artist);
  add("ALBUM", tags.album);
  add("ALBUMARTIST", tags.albumArtist);
  add("DATE", tags.year);
  add("GENRE", tags.genre);
  const [num, total] = (tags.track ?? "").split("/");
  add("TRACKNUMBER", num);
  add("TRACKTOTAL", total);
  add("COMPOSER", tags.composer);
  add("COPYRIGHT", tags.copyright);
  add("ISRC", tags.isrc);
  add("COMMENT", tags.comment);
  if (tags.replayGain) {
    out.push("REPLAYGAIN_TRACK_GAIN=" + tags.replayGain.gainDb.toFixed(2) + " dB");
    out.push("REPLAYGAIN_TRACK_PEAK=" + tags.replayGain.peak.toFixed(6));
  }
  (tags.chapters ?? []).forEach((c, i) => {
    const n = String(i + 1).padStart(3, "0");
    out.push(`CHAPTER${n}=${clock(c.start)}`);
    out.push(`CHAPTER${n}NAME=${clean(c.title) || "Chapter " + (i + 1)}`);
  });
  return out;
}

function clock(t: number) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}

/** FLAC PICTURE block body (also used, base64'd, as METADATA_BLOCK_PICTURE in Opus). */
export function flacPicture(cover: NonNullable<ExportTags["cover"]>) {
  const mime = ascii(cover.mime);
  return concat([u32be(3), u32be(mime.length), mime, u32be(0), u32be(0), u32be(0), u32be(0), u32be(0), u32be(cover.bytes.length), cover.bytes]);
}

/** Vorbis comment packet body: vendor, count, then each "KEY=value". */
export function vorbisComment(tags: ExportTags, vendor = "Audiotheca Studio", picture = false) {
  const fields = vorbisFields(tags);
  if (picture && tags.cover) fields.push("METADATA_BLOCK_PICTURE=" + base64(flacPicture(tags.cover)));
  const parts = [u32le(enc.encode(vendor).length), enc.encode(vendor), u32le(fields.length)];
  for (const f of fields) {
    const b = enc.encode(f);
    parts.push(u32le(b.length), b);
  }
  return concat(parts);
}

function base64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Adds VORBIS_COMMENT (and PICTURE) blocks after a FLAC file's STREAMINFO. */
export async function tagFlac(file: Blob, tags: ExportTags): Promise<Blob> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "fLaC") return file;
  const blocks: [number, Uint8Array][] = [[4, vorbisComment(tags)]];
  if (tags.cover) blocks.push([6, flacPicture(tags.cover)]);
  const header = (type: number, last: boolean, size: number) => new Uint8Array([(last ? 128 : 0) | type, (size >>> 16) & 255, (size >>> 8) & 255, size & 255]);
  const info = bytes.slice(4, 42);
  const wasLast = (info[0] & 128) !== 0;
  info[0] &= 127;
  const added = blocks.flatMap(([type, body], i) => [header(type, wasLast && i === blocks.length - 1, body.length), body]);
  return new Blob([concat([bytes.subarray(0, 4), info, ...added, bytes.subarray(42)]) as Uint8Array<ArrayBuffer>], { type: "audio/flac" });
}

/** Appends a LIST/INFO chunk and an ID3 chunk to a WAV file and fixes the RIFF size. */
export async function tagWav(file: Blob, tags: ExportTags): Promise<Blob> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const info: [string, string | undefined][] = [
    ["INAM", tags.title], ["IART", tags.artist], ["IPRD", tags.album], ["ICRD", tags.year], ["IGNR", tags.genre],
    ["ITRK", tags.track], ["ICMT", tags.comment], ["ICOP", tags.copyright], ["ISRC", tags.isrc], ["ISFT", "Audiotheca Studio"],
  ];
  const sub: Uint8Array[] = [];
  for (const [id, value] of info) {
    if (!clean(value)) continue;
    const text = concat([enc.encode(clean(value)), new Uint8Array([0])]);
    sub.push(ascii(id), u32le(text.length), text);
    if (text.length % 2) sub.push(new Uint8Array([0]));
  }
  const list = concat([ascii("INFO"), ...sub]);
  const id3 = id3v2({ ...tags, chapters: undefined });
  const chunks: Uint8Array[] = [ascii("LIST"), u32le(list.length), list];
  chunks.push(ascii("id3 "), u32le(id3.length), id3);
  if (id3.length % 2) chunks.push(new Uint8Array([0]));
  const out = concat([bytes, ...chunks]);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return new Blob([out as Uint8Array<ArrayBuffer>], { type: "audio/wav" });
}

/* ---------------- MP4 / iTunes ---------------- */

export function atom(type: string, ...body: Uint8Array[]) {
  const payload = concat(body);
  return concat([u32be(payload.length + 8), ascii(type), payload]);
}

/** The `ilst` atom with iTunes-style tags. `©` is written as byte 0xA9. */
export function ilst(tags: ExportTags) {
  const data = (kind: number, value: Uint8Array) => atom("data", u32be(kind), u32be(0), value);
  const text = (key: string, value: string | undefined) => (clean(value) ? [atom(key, data(1, enc.encode(clean(value))))] : []);
  const items: Uint8Array[] = [
    ...text("\u00a9nam", tags.title), ...text("\u00a9ART", tags.artist), ...text("\u00a9alb", tags.album), ...text("aART", tags.albumArtist),
    ...text("\u00a9day", tags.year), ...text("\u00a9gen", tags.genre), ...text("\u00a9wrt", tags.composer), ...text("\u00a9cmt", tags.comment),
    ...text("cprt", tags.copyright), ...text("\u00a9too", "Audiotheca Studio"),
  ];
  const [num, total] = (tags.track ?? "").split("/").map((x) => parseInt(x, 10));
  if (Number.isFinite(num)) items.push(atom("trkn", data(0, new Uint8Array([0, 0, (num >> 8) & 255, num & 255, ((total || 0) >> 8) & 255, (total || 0) & 255, 0, 0]))));
  if (tags.cover) items.push(atom("covr", data(tags.cover.mime === "image/png" ? 14 : 13, tags.cover.bytes)));
  if (tags.isrc && clean(tags.isrc)) items.push(freeform("ISRC", clean(tags.isrc)));
  if (tags.replayGain) {
    items.push(freeform("replaygain_track_gain", tags.replayGain.gainDb.toFixed(2) + " dB"));
    items.push(freeform("replaygain_track_peak", tags.replayGain.peak.toFixed(6)));
  }
  return atom("ilst", ...items);
}

function freeform(name: string, value: string) {
  return atom("----", atom("mean", u32be(0), ascii("com.apple.iTunes")), atom("name", u32be(0), enc.encode(name)), atom("data", u32be(1), u32be(0), enc.encode(value)));
}

export const ascii8 = ascii;
export const concatBytes = concat;
export const be32 = u32be;
