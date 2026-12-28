/**
 * Reads DJ libraries exported from other DJ software: rekordbox XML, Traktor
 * NML collections, Serato crates and "database V2", and M3U, M3U8 and PLS
 * playlists. Also writes a rekordbox XML collection so cues, grids and
 * crates made here can be taken to other DJ software. Pure functions.
 */
import { children, descendants, num, parseXml, path as xmlPath, type XmlNode } from "../import/xml";
import { camelotName, keyName, type MusicalKey } from "./key";
import type { CollectionTrack, Crate, TrackSource } from "./collection";

/** Hot cue slots kept per track, as in most DJ software (A to H). */
export const IMPORT_CUE_SLOTS = 8;

export type ImportedTrack = {
  location: string;
  name: string;
  artist?: string;
  title?: string;
  duration?: number;
  bpm?: number;
  firstBeat?: number;
  musicalKey?: MusicalKey;
  cues: (number | null)[];
  cueNames: (string | null)[];
  cuePoint?: number;
  /** 0 to 5 stars. */
  rating?: number;
  comment?: string;
  plays?: number;
};
export type ImportedPlaylist = { name: string; folders: string[]; locations: string[] };
export type ImportedLibrary = { source: TrackSource; format: string; tracks: ImportedTrack[]; playlists: ImportedPlaylist[] };

const emptyCues = () => Array.from({ length: IMPORT_CUE_SLOTS }, () => null as number | null);
const emptyNames = () => Array.from({ length: IMPORT_CUE_SLOTS }, () => null as string | null);
const finite = (value: number) => Number.isFinite(value) ? value : undefined;
const positive = (value: number) => Number.isFinite(value) && value > 0 ? value : undefined;

const PITCH: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** The key for a Camelot code such as 8A, 12B. */
export function fromCamelot(number: number, letter: "A" | "B"): MusicalKey | null {
  if (!Number.isInteger(number) || number < 1 || number > 12) return null;
  // camelot() puts a major key at ((tonic * 7) mod 12 + 7) mod 12 + 1; 7 is its own inverse mod 12.
  const major = (((number - 8) * 7) % 12 + 12) % 12;
  return letter === "B" ? { tonic: major, mode: "major" } : { tonic: (major + 9) % 12, mode: "minor" };
}

/** Reads key text in the forms DJ software writes: Am, A min, F#, G♭m, 8A, 1m and 1d (Open Key). */
export function parseKeyText(raw: string | undefined | null): MusicalKey | null {
  const text = (raw ?? "").trim().replace(/♯/g, "#").replace(/♭/g, "b");
  if (!text) return null;
  const camelot = text.match(/^0?(\d{1,2})\s*([ABab])$/);
  if (camelot) return fromCamelot(Number(camelot[1]), camelot[2].toUpperCase() as "A" | "B");
  const open = text.match(/^0?(\d{1,2})\s*([dmDM])$/);
  if (open) {
    const n = Number(open[1]);
    if (n < 1 || n > 12) return null;
    return fromCamelot(((n - 1 + 7) % 12) + 1, open[2].toLowerCase() === "d" ? "B" : "A");
  }
  const named = text.match(/^([A-Ga-g])\s*([#b]?)\s*(m|min|minor|maj|major|M)?$/);
  if (!named) return null;
  let tonic = PITCH[named[1].toUpperCase()];
  if (named[2] === "#") tonic += 1;
  if (named[2] === "b") tonic -= 1;
  const minor = !!named[3] && !/^(maj|major|M)$/.test(named[3]);
  return { tonic: (tonic + 12) % 12, mode: minor ? "minor" : "major" };
}

/** Traktor's MUSICAL_KEY value: 0 to 11 are C to B major, 12 to 23 are C to B minor. */
export function traktorKey(value: number): MusicalKey | null {
  if (!Number.isInteger(value) || value < 0 || value > 23) return null;
  return { tonic: value % 12, mode: value < 12 ? "major" : "minor" };
}

const fileName = (location: string) => {
  const last = location.replace(/\\/g, "/").split("/").pop() ?? location;
  try { return decodeURIComponent(last); } catch { return last; }
};

const nameFor = (artist: string | undefined, title: string | undefined, location: string) =>
  artist && title ? `${artist} - ${title}` : title || fileName(location);

/** rekordbox (and other software that writes its XML: Engine DJ, djay, VirtualDJ, Lexicon, Rekord Buddy). */
export function parseRekordboxXml(text: string): ImportedLibrary {
  const root = parseXml(text);
  const dj = children(root, "DJ_PLAYLISTS")[0];
  if (!dj) throw new Error("This is not a rekordbox XML collection (no DJ_PLAYLISTS element).");
  const byId = new Map<string, string>();
  const tracks: ImportedTrack[] = [];
  for (const node of children(xmlPath(dj, "COLLECTION"), "TRACK")) {
    const a = node.attrs;
    if (!a.Location) continue;
    const cues = emptyCues();
    const cueNames = emptyNames();
    let cuePoint: number | undefined;
    for (const mark of children(node, "POSITION_MARK")) {
      const start = num(mark.attrs.Start, NaN);
      const slot = num(mark.attrs.Num, -1);
      if (!Number.isFinite(start)) continue;
      if (slot < 0) cuePoint ??= start;
      else if (slot < IMPORT_CUE_SLOTS && num(mark.attrs.Type, 0) !== 4) {
        cues[slot] = start;
        cueNames[slot] = mark.attrs.Name || null;
      }
    }
    const tempo = children(node, "TEMPO")[0];
    const bpm = positive(num(tempo?.attrs.Bpm, NaN)) ?? positive(num(a.AverageBpm, NaN));
    let firstBeat: number | undefined;
    if (tempo && bpm) {
      const start = num(tempo.attrs.Inizio, NaN);
      const beat = num(tempo.attrs.Battito, 1);
      // Inizio is the first grid beat; Battito its place in the bar. Move it to the bar's downbeat.
      if (Number.isFinite(start)) firstBeat = start + ((5 - Math.max(1, Math.min(4, beat))) % 4) * 60 / bpm;
    }
    const track: ImportedTrack = {
      location: a.Location,
      name: nameFor(a.Artist, a.Name, a.Location),
      ...(a.Artist ? { artist: a.Artist } : {}),
      ...(a.Name ? { title: a.Name } : {}),
      duration: positive(num(a.TotalTime, NaN)),
      bpm,
      firstBeat,
      musicalKey: parseKeyText(a.Tonality) ?? undefined,
      cues,
      cueNames,
      cuePoint,
      rating: a.Rating ? Math.round(num(a.Rating) / 51) : undefined,
      comment: a.Comments || undefined,
      plays: positive(num(a.PlayCount, NaN)),
    };
    tracks.push(track);
    if (a.TrackID) byId.set(a.TrackID, a.Location);
  }
  const playlists: ImportedPlaylist[] = [];
  const walk = (node: XmlNode, folders: string[]) => {
    for (const childNode of children(node, "NODE")) {
      const name = childNode.attrs.Name ?? "Playlist";
      if (childNode.attrs.Type === "1") {
        // KeyType 0 keys by TrackID, 1 by Location.
        const byLocation = childNode.attrs.KeyType === "1";
        const locations = children(childNode, "TRACK").map((entry) => byLocation ? entry.attrs.Key : byId.get(entry.attrs.Key ?? ""))
          .filter((value): value is string => !!value);
        playlists.push({ name, folders, locations });
      } else walk(childNode, name === "ROOT" && !folders.length ? folders : [...folders, name]);
    }
  };
  const top = xmlPath(dj, "PLAYLISTS");
  if (top) walk(top, []);
  return { source: "rekordbox", format: "rekordbox XML", tracks, playlists };
}

/** Traktor's "VOLUME" + "/:dir/:" + "FILE" location, as a path. */
function traktorLocation(entry: XmlNode) {
  const location = children(entry, "LOCATION")[0];
  if (!location?.attrs.FILE) return null;
  const dir = (location.attrs.DIR ?? "").replace(/\/:/g, "/");
  const volume = location.attrs.VOLUME ?? "";
  const windowsVolume = /^[A-Za-z]:$/.test(volume);
  return (windowsVolume ? volume : volume ? "/Volumes/" + volume : "") + dir + location.attrs.FILE;
}

/** The PRIMARYKEY form Traktor uses in playlists: VOLUME + DIR + FILE. */
function traktorKeyFor(entry: XmlNode) {
  const location = children(entry, "LOCATION")[0];
  return location ? (location.attrs.VOLUME ?? "") + (location.attrs.DIR ?? "") + (location.attrs.FILE ?? "") : "";
}

export function parseTraktorNml(text: string): ImportedLibrary {
  const root = parseXml(text);
  const nml = children(root, "NML")[0];
  if (!nml) throw new Error("This is not a Traktor collection (no NML element).");
  const byKey = new Map<string, string>();
  const tracks: ImportedTrack[] = [];
  for (const entry of children(xmlPath(nml, "COLLECTION"), "ENTRY")) {
    const location = traktorLocation(entry);
    if (!location) continue;
    byKey.set(traktorKeyFor(entry), location);
    const info = children(entry, "INFO")[0]?.attrs ?? {};
    const tempo = children(entry, "TEMPO")[0]?.attrs ?? {};
    const keyValue = children(entry, "MUSICAL_KEY")[0]?.attrs.VALUE;
    const cues = emptyCues();
    const cueNames = emptyNames();
    let cuePoint: number | undefined;
    let firstBeat: number | undefined;
    for (const cue of children(entry, "CUE_V2")) {
      const start = num(cue.attrs.START, NaN) / 1000;
      if (!Number.isFinite(start)) continue;
      const type = num(cue.attrs.TYPE, 0);
      const hot = num(cue.attrs.HOTCUE, -1);
      if (type === 4) {
        firstBeat ??= start;
        continue;
      }
      if (hot >= 0 && hot < IMPORT_CUE_SLOTS) {
        cues[hot] = start;
        cueNames[hot] = cue.attrs.NAME && cue.attrs.NAME !== "n.n." ? cue.attrs.NAME : null;
      } else if (type === 0 || type === 3) cuePoint ??= start;
    }
    const artist = entry.attrs.ARTIST || undefined;
    const title = entry.attrs.TITLE || undefined;
    tracks.push({
      location,
      name: nameFor(artist, title, location),
      ...(artist ? { artist } : {}),
      ...(title ? { title } : {}),
      duration: positive(num(info.PLAYTIME_FLOAT ?? info.PLAYTIME, NaN)),
      bpm: positive(num(tempo.BPM, NaN)),
      firstBeat,
      musicalKey: (keyValue !== undefined ? traktorKey(num(keyValue, -1)) : null) ?? parseKeyText(info.KEY) ?? undefined,
      cues,
      cueNames,
      cuePoint,
      rating: info.RANKING ? Math.round(num(info.RANKING) / 51) : undefined,
      comment: info.COMMENT || undefined,
      plays: positive(num(info.PLAYCOUNT, NaN)),
    });
  }
  const playlists: ImportedPlaylist[] = [];
  const walk = (node: XmlNode, folders: string[]) => {
    for (const childNode of children(xmlPath(node, "SUBNODES"), "NODE")) {
      const name = childNode.attrs.NAME ?? "Playlist";
      if (childNode.attrs.TYPE === "PLAYLIST") {
        const locations = descendants(childNode, "PRIMARYKEY").map((key) => byKey.get(key.attrs.KEY ?? "")).filter((value): value is string => !!value);
        playlists.push({ name, folders, locations });
      } else walk(childNode, [...folders, name]);
    }
  };
  const top = children(xmlPath(nml, "PLAYLISTS"), "NODE")[0];
  if (top) walk(top, []);
  return { source: "traktor", format: "Traktor NML", tracks, playlists };
}

type SeratoField = { tag: string; data: Uint8Array };

function seratoFields(bytes: Uint8Array): SeratoField[] {
  const fields: SeratoField[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (at + 8 <= bytes.length) {
    const tag = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const length = view.getUint32(at + 4);
    if (at + 8 + length > bytes.length) break;
    fields.push({ tag, data: bytes.subarray(at + 8, at + 8 + length) });
    at += 8 + length;
  }
  return fields;
}

const utf16 = (data: Uint8Array) => {
  let text = "";
  for (let i = 0; i + 1 < data.length; i += 2) text += String.fromCharCode((data[i] << 8) | data[i + 1]);
  return text.replace(/\0+$/, "");
};

/** Serato's binary formats: a .crate file, or the whole "database V2". */
export function parseSerato(bytes: Uint8Array, sourceName = "Crate"): ImportedLibrary {
  const fields = seratoFields(bytes);
  const version = fields.find((field) => field.tag === "vrsn");
  if (!version) throw new Error("This is not a Serato crate or database file.");
  const isDatabase = /database/i.test(utf16(version.data));
  const tracks: ImportedTrack[] = [];
  const locations: string[] = [];
  for (const field of fields) {
    if (field.tag !== "otrk") continue;
    const inner = seratoFields(field.data);
    const text = (tag: string) => {
      const found = inner.find((item) => item.tag === tag);
      return found ? utf16(found.data) : "";
    };
    const location = text("ptrk") || text("pfil");
    if (!location) continue;
    const full = /^([A-Za-z]:|\/)/.test(location) ? location : "/" + location;
    locations.push(full);
    if (isDatabase) {
      const artist = text("tart") || undefined;
      const title = text("tsng") || undefined;
      const length = text("tlen").match(/^(\d+):(\d+(?:\.\d+)?)$/);
      tracks.push({
        location: full,
        name: nameFor(artist, title, full),
        ...(artist ? { artist } : {}),
        ...(title ? { title } : {}),
        duration: length ? Number(length[1]) * 60 + Number(length[2]) : undefined,
        bpm: positive(Number(text("tbpm"))),
        musicalKey: parseKeyText(text("tkey")) ?? undefined,
        cues: emptyCues(),
        cueNames: emptyNames(),
        comment: text("tcom") || undefined,
      });
    }
  }
  // Serato names subcrates "Parent%%Child.crate".
  const name = sourceName.replace(/\.crate$/i, "").split("%%").pop() ?? sourceName;
  const folders = sourceName.replace(/\.crate$/i, "").split("%%").slice(0, -1);
  return {
    source: "serato",
    format: isDatabase ? "Serato database" : "Serato crate",
    tracks: isDatabase ? tracks : locations.map((location) => ({ location, name: fileName(location), cues: emptyCues(), cueNames: emptyNames() })),
    playlists: isDatabase ? [] : [{ name, folders, locations }],
  };
}

/** M3U, M3U8 and PLS playlists, as written by most players and DJ software. */
export function parsePlaylist(text: string, name = "Playlist"): ImportedLibrary {
  const tracks: ImportedTrack[] = [];
  const isPls = /^\s*\[playlist\]/im.test(text);
  let pending: { name?: string; duration?: number } = {};
  if (isPls) {
    const files = new Map<number, ImportedTrack>();
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^(File|Title|Length)(\d+)=(.*)$/i);
      if (!match) continue;
      const index = Number(match[2]);
      const track = files.get(index) ?? { location: "", name: "", cues: emptyCues(), cueNames: emptyNames() };
      if (/^file$/i.test(match[1])) track.location = match[3].trim();
      else if (/^title$/i.test(match[1])) track.name = match[3].trim();
      else track.duration = positive(Number(match[3]));
      files.set(index, track);
    }
    for (const [, track] of [...files].sort((a, b) => a[0] - b[0])) {
      if (track.location) tracks.push({ ...track, name: track.name || fileName(track.location) });
    }
  } else {
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const info = line.match(/^#EXTINF:\s*(-?\d+(?:\.\d+)?)\s*(?:[^,]*)?,(.*)$/i);
      if (info) {
        pending = { name: info[2].trim() || undefined, duration: positive(Number(info[1])) };
        continue;
      }
      if (line.startsWith("#")) continue;
      tracks.push({ location: line, name: pending.name ?? fileName(line), duration: finite(pending.duration ?? NaN), cues: emptyCues(), cueNames: emptyNames() });
      pending = {};
    }
  }
  return { source: "playlist", format: isPls ? "PLS playlist" : "M3U playlist", tracks, playlists: [{ name, folders: [], locations: tracks.map((track) => track.location) }] };
}

/** Picks a reader by file name and content. */
export function parseDjLibrary(fileName: string, bytes: Uint8Array): ImportedLibrary {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".crate") || /database v2$/i.test(fileName) || (bytes[0] === 0x76 && bytes[1] === 0x72 && bytes[2] === 0x73 && bytes[3] === 0x6e)) {
    return parseSerato(bytes, fileName);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Plain .m3u files from older software are often Windows-1252.
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  text = text.replace(/^\uFEFF/, "");
  if (lower.endsWith(".nml") || /<NML[\s>]/.test(text.slice(0, 2000))) return parseTraktorNml(text);
  if (lower.endsWith(".xml") || /<DJ_PLAYLISTS[\s>]/.test(text.slice(0, 2000))) return parseRekordboxXml(text);
  if (/\.(m3u8?|pls)$/.test(lower) || /^#EXTM3U/.test(text) || /^\s*\[playlist\]/i.test(text)) {
    return parsePlaylist(text, fileName.replace(/\.[^.]+$/, ""));
  }
  throw new Error("Choose a rekordbox XML, Traktor NML, Serato crate or database V2, M3U, M3U8 or PLS file.");
}

const xmlEscape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A file:// URL for a path, as rekordbox writes them. */
export function fileUrl(path: string) {
  const forward = path.replace(/\\/g, "/");
  const absolute = /^[A-Za-z]:\//.test(forward) ? "/" + forward : forward.startsWith("/") ? forward : "/" + forward;
  return "file://localhost" + absolute.split("/").map((part) => encodeURIComponent(part).replace(/%3A/gi, ":")).join("/");
}

/** A rekordbox XML collection of the library tracks, with cues, grids and the given crates as playlists. */
export function rekordboxXml(tracks: readonly CollectionTrack[], crates: readonly Crate[]) {
  const listed = tracks.filter((track) => track.path);
  const ids = new Map(listed.map((track, index) => [track.key, index + 1]));
  const attr = (name: string, value: string | number | undefined | null) => value === undefined || value === null || value === "" ? "" : ` ${name}="${xmlEscape(String(value))}"`;
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<DJ_PLAYLISTS Version="1.0.0">', '  <PRODUCT Name="Audiotheca" Version="1" Company=""/>',
    `  <COLLECTION Entries="${listed.length}">`];
  for (const track of listed) {
    const id = ids.get(track.key)!;
    const key = track.musicalKey ? `${keyName(track.musicalKey).replace("♯", "#").replace("♭", "b")}` : "";
    lines.push(`    <TRACK${attr("TrackID", id)}${attr("Name", track.title ?? track.name)}${attr("Artist", track.artist)}${attr("TotalTime", track.duration ? Math.round(track.duration) : undefined)}`
      + `${attr("AverageBpm", track.bpm ? track.bpm.toFixed(2) : undefined)}${attr("Tonality", key)}${attr("Rating", track.rating ? track.rating * 51 : undefined)}`
      + `${attr("Comments", track.comment ?? (track.musicalKey ? camelotName(track.musicalKey) : undefined))}${attr("PlayCount", track.plays)}${attr("Location", fileUrl(track.path!))}>`);
    if (track.bpm) lines.push(`      <TEMPO Inizio="${(track.firstBeat ?? 0).toFixed(3)}" Bpm="${track.bpm.toFixed(2)}" Metro="4/4" Battito="1"/>`);
    if (typeof track.cuePoint === "number") lines.push(`      <POSITION_MARK Name="" Type="0" Start="${track.cuePoint.toFixed(3)}" Num="-1"/>`);
    (track.cues ?? []).forEach((cue, slot) => {
      if (typeof cue === "number") lines.push(`      <POSITION_MARK${attr("Name", track.cueNames?.[slot] ?? "")} Type="0" Start="${cue.toFixed(3)}" Num="${slot}"/>`);
    });
    lines.push("    </TRACK>");
  }
  lines.push("  </COLLECTION>", "  <PLAYLISTS>", `    <NODE Type="0" Name="ROOT" Count="${crates.length}">`);
  for (const crate of crates) {
    const members = crate.tracks.map((key) => ids.get(key)).filter((id): id is number => !!id);
    lines.push(`      <NODE${attr("Name", crate.name)} Type="1" KeyType="0" Entries="${members.length}">`);
    for (const id of members) lines.push(`        <TRACK Key="${id}"/>`);
    lines.push("      </NODE>");
  }
  lines.push("    </NODE>", "  </PLAYLISTS>", "</DJ_PLAYLISTS>");
  return lines.join("\n") + "\n";
}
