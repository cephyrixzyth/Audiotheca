/**
 * OMF 2.0 (Open Media Framework) compositions, the older interchange format
 * many DAWs still export. OMF files are Bento containers: a table of contents
 * lists objects, their properties and where each value's bytes are.
 *
 * This reader follows the OMF Interchange Specification 2.1 and the Bento
 * container layout. It reads composition tracks, source clips, gain and fades,
 * and the WAV/AIFF media embedded in the file.
 */
import { Report, baseName, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";
import { startsWith } from "./pcm";

const MAGIC = [0xa4, 0x43, 0x4d, 0xa5, 0x48, 0x64, 0x72, 0xd7];

type Value = { type: number; parts: Uint8Array[] };
type BObj = { id: number; props: Map<number, Value[]>; refList?: number };

/** Reads the Bento table of contents. */
function readBento(bytes: Uint8Array) {
  const label = bytes.length - 24;
  if (label < 0 || !MAGIC.every((m, i) => bytes[label + i] === m)) throw new Error("This is not an OMF file.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let little = true;
  const check = (le: boolean) => {
    const off = view.getUint32(label + 16, le),
      size = view.getUint32(label + 20, le);
    return off > 0 && off + size <= label + 24 && size > 0;
  };
  if (!check(true)) little = false;
  if (!check(little)) throw new Error("The OMF table of contents is damaged.");
  const bufSize = view.getUint16(label + 10, little) * 1024 || 8192;
  const tocOffset = view.getUint32(label + 16, little),
    tocSize = view.getUint32(label + 20, little);
  const u32 = (o: number) => view.getUint32(o, little);
  const objects = new Map<number, BObj>();
  let obj: BObj | undefined,
    prop = 0,
    type = 0,
    current: Value | undefined;
  const add = (part: Uint8Array, continued: boolean) => {
    if (!obj) return;
    if (continued && current) current.parts.push(part);
    else {
      current = { type, parts: [part] };
      const list = obj.props.get(prop) ?? [];
      list.push(current);
      obj.props.set(prop, list);
    }
  };
  let at = tocOffset;
  const end = tocOffset + tocSize;
  while (at < end) {
    const code = bytes[at++];
    switch (code) {
      case 1:
        obj = objects.get(u32(at)) ?? { id: u32(at), props: new Map() };
        objects.set(obj.id, obj);
        at += 4;
        break;
      case 2:
        prop = u32(at);
        at += 4;
        break;
      case 3:
        type = u32(at);
        at += 4;
        break;
      case 4:
        at += 4;
        break;
      case 5:
      case 6:
        add(bytes.subarray(u32(at), u32(at) + u32(at + 4)), code === 6);
        at += 8;
        break;
      case 7:
      case 8: {
        const off = Number(view.getBigUint64(at, little));
        add(bytes.subarray(off, off + u32(at + 8)), code === 8);
        at += 12;
        break;
      }
      case 9:
        add(new Uint8Array(0), false);
        break;
      case 10:
      case 11:
      case 12:
      case 13:
      case 14:
        add(bytes.subarray(at, at + (code === 14 ? 4 : code - 9)), code === 14);
        at += 4;
        break;
      case 15:
        if (obj) obj.refList = u32(at);
        at += 4;
        break;
      case 16:
      case 17:
        at += 4;
        break;
      case 18:
      case 19:
        at += 8;
        break;
      case 24: {
        // End of a TOC buffer: continue at the next buffer boundary.
        const rel = at - tocOffset;
        at = tocOffset + Math.ceil(rel / bufSize) * bufSize;
        break;
      }
      default:
        // Unknown code: stop rather than misread everything after it.
        at = end;
    }
  }
  return { objects, little };
}

const join = (v: Value | undefined) => {
  if (!v) return new Uint8Array(0);
  if (v.parts.length === 1) return v.parts[0];
  const out = new Uint8Array(v.parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of v.parts) out.set(p, at), (at += p.length);
  return out;
};
const ascii = (b: Uint8Array) => {
  let s = "";
  for (const c of b) {
    if (!c) break;
    s += String.fromCharCode(c);
  }
  return s;
};

export function parseOmf(bytes: Uint8Array, fileName: string): ImportedProject {
  const { objects } = readBento(bytes);
  const report = new Report();
  // Property and type definitions are objects whose value is their global name.
  const names = new Map<string, number>();
  for (const o of objects.values())
    for (const values of o.props.values())
      for (const v of values) {
        const s = ascii(join(v));
        if (/^(OMFI|omfi|CM):[\w:]+$/.test(s) && !names.has(s)) names.set(s, o.id);
      }
  const pid = (name: string) => names.get(name) ?? -1;
  if (names.has("OMFI:TRKG:Tracks") && !names.has("OMFI:MOBJ:Slots"))
    throw new Error("This is an OMF 1.0 file. Export OMF 2.0 or AAF from your DAW instead.");
  let little = true;
  const header = [...objects.values()].find((o) => ascii(join(o.props.get(pid("OMFI:OOBJ:ObjClass"))?.[0])) === "HEAD");
  if (!header) throw new Error("This OMF file has no header.");
  const order = join(header.props.get(pid("OMFI:HEAD:ByteOrder"))?.[0]);
  if (order[0] === 0x4d) little = false;
  const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const val = (o: BObj | undefined, name: string) => (o ? join(o.props.get(pid(name))?.[0]) : new Uint8Array(0));
  const int = (o: BObj | undefined, name: string) => {
    const b = val(o, name);
    if (b.length >= 8) return Number(dv(b).getBigInt64(0, little));
    if (b.length >= 4) return dv(b).getInt32(0, little);
    if (b.length >= 2) return dv(b).getInt16(0, little);
    return b[0] ?? 0;
  };
  const rational = (o: BObj | undefined, name: string) => {
    const b = val(o, name);
    if (b.length < 8) return 0;
    const den = dv(b).getInt32(4, little);
    return den ? dv(b).getInt32(0, little) / den : 0;
  };
  const str = (o: BObj | undefined, name: string) => ascii(val(o, name));
  const cls = (o: BObj | undefined) => (o ? ascii(join(o.props.get(pid("OMFI:OOBJ:ObjClass"))?.[0])) : "");
  /** Object references are keys into the referring object's reference list, or object ids. */
  const refMaps = new Map<number, Map<number, number>>();
  const deref = (from: BObj, key: number): BObj | undefined => {
    if (from.refList !== undefined) {
      let map = refMaps.get(from.id);
      if (!map) {
        map = new Map();
        const list = objects.get(from.refList);
        for (const values of list?.props.values() ?? [])
          for (const v of values) {
            const b = join(v);
            for (let i = 0; i + 8 <= b.length; i += 8) map.set(dv(b).getUint32(i, little), dv(b).getUint32(i + 4, little));
          }
        refMaps.set(from.id, map);
      }
      const id = map.get(key);
      if (id !== undefined) return objects.get(id);
    }
    return objects.get(key);
  };
  const ref = (o: BObj | undefined, name: string) => {
    const b = val(o, name);
    return o && b.length >= 4 ? deref(o, dv(b).getUint32(0, little)) : undefined;
  };
  const refs = (o: BObj | undefined, name: string): BObj[] => {
    const b = val(o, name);
    if (!o || b.length < 2) return [];
    let start = 0,
      count = Math.floor(b.length / 4);
    if ((b.length - 2) % 4 === 0 && dv(b).getUint16(0, little) === (b.length - 2) / 4) (start = 2), (count = (b.length - 2) / 4);
    const out: BObj[] = [];
    for (let i = 0; i < count; i++) {
      const r = deref(o, dv(b).getUint32(start + i * 4, little));
      if (r) out.push(r);
    }
    return out;
  };
  const uid = (o: BObj | undefined, name: string) => Array.from(val(o, name)).join(".");

  const all = [...objects.values()];
  const mobs = all.filter((o) => /^(CMOB|MMOB|SMOB)$/.test(cls(o)));
  const byId = new Map(mobs.map((m) => [uid(m, "OMFI:MOBJ:MobID"), m]));
  const mediaData = new Map<string, BObj>();
  for (const o of all) if (/^(WAVE|AIFC|MDAT)$/.test(cls(o))) mediaData.set(uid(o, "OMFI:MDAT:MobID"), o);

  const media = new Map<string, MediaRef>();
  const resolve = (clip: BObj, depth = 0): { ref?: MediaRef; offset: number } => {
    const id = uid(clip, "OMFI:SCLP:SourceID");
    const mob = byId.get(id);
    if (!mob || depth > 8) return { offset: 0 };
    const trackId = int(clip, "OMFI:SCLP:SourceTrackID");
    const slots = refs(mob, "OMFI:MOBJ:Slots");
    const slot = slots.find((s) => int(ref(s, "OMFI:MSLT:TrackDesc"), "OMFI:TRKD:TrackID") === trackId) ?? slots[0];
    const rate = rational(slot, "OMFI:MSLT:EditRate") || 1;
    const start = int(clip, "OMFI:SCLP:StartTime") / rate;
    const data = mediaData.get(id);
    const desc = ref(mob, "OMFI:SMOB:MediaDescription");
    if (cls(mob) === "SMOB" && (data || /^(WAVD|AIFD)$/.test(cls(desc)))) {
      let m = media.get(id);
      if (!m) {
        const loc = refs(desc, "OMFI:MDES:Locator")[0];
        const path = str(loc, "OMFI:DOSL:PathName") || str(loc, "OMFI:UNXL:PathName") || str(loc, "OMFI:MACL:FileName") || str(loc, "OMFI:TXTL:Name") || str(loc, "OMFI:NETL:URLString");
        m = { key: "omf:" + id, name: path ? baseName(path.replace(/:/g, "/")) : (str(mob, "OMFI:MOBJ:Name") || "audio " + media.size) + (cls(desc) === "AIFD" ? ".aif" : ".wav"), path: path || undefined };
        const raw = data && (val(data, "OMFI:WAVE:data").length ? val(data, "OMFI:WAVE:data") : val(data, "OMFI:AIFC:data"));
        if (raw && raw.length && (startsWith(raw, "RIFF") || startsWith(raw, "FORM"))) m.data = async () => new Blob([raw as BlobPart]);
        media.set(id, m);
      }
      return { ref: m, offset: start };
    }
    let seg = ref(slot, "OMFI:MSLT:Segment");
    if (cls(seg) === "SEQU") seg = refs(seg, "OMFI:SEQU:Components").find((c) => cls(c) === "SCLP");
    if (cls(seg) === "SCLP") {
      const inner = resolve(seg!, depth + 1);
      return { ...inner, offset: inner.offset + start };
    }
    return { offset: 0 };
  };

  const comps = mobs.filter((m) => cls(m) === "CMOB");
  const usedIds = new Set<string>();
  for (const o of all) if (cls(o) === "SCLP") usedIds.add(uid(o, "OMFI:SCLP:SourceID"));
  const tops = comps.filter((c) => !usedIds.has(uid(c, "OMFI:MOBJ:MobID")));
  const comp = (tops.length ? tops : comps).sort((a, b) => refs(b, "OMFI:MOBJ:Slots").length - refs(a, "OMFI:MOBJ:Slots").length)[0];
  if (!comp) throw new Error("This OMF file has no composition.");
  const tracks: ImportTrack[] = [];
  for (const slot of refs(comp, "OMFI:MOBJ:Slots")) {
    const seg = ref(slot, "OMFI:MSLT:Segment");
    const kind = str(ref(seg, "OMFI:CPNT:DataKind"), "OMFI:DDEF:DataKindID");
    if (kind && !/Sound/i.test(kind)) {
      report.skip("Video, timecode and edge code tracks were not imported");
      continue;
    }
    const rate = rational(slot, "OMFI:MSLT:EditRate") || 1;
    const desc = ref(slot, "OMFI:MSLT:TrackDesc");
    const track: ImportTrack = { name: str(desc, "OMFI:TRKD:TrackName") || "Audio " + (tracks.length + 1), kind: "audio", clips: [] };
    const walk = (o: BObj | undefined, at: number, gain: number, depth: number) => {
      if (!o || depth > 30) return;
      const c = cls(o);
      const length = int(o, "OMFI:CPNT:Length") / rate;
      if (c === "SEQU") {
        let pos = at;
        for (const x of refs(o, "OMFI:SEQU:Components")) {
          if (cls(x) === "TRAN") {
            pos -= int(x, "OMFI:CPNT:Length") / rate;
            report.skip("Transitions were imported as overlaps without a crossfade");
            continue;
          }
          walk(x, pos, gain, depth + 1);
          pos += int(x, "OMFI:CPNT:Length") / rate;
        }
      } else if (c === "SCLP") {
        const { ref: m, offset } = resolve(o);
        if (!m) return report.skip("Clips whose media is not in the file were left out");
        track.clips.push({ kind: "audio", name: m.name.replace(/\.[^.]+$/, ""), start: at, length, offset, media: m, gain, fadeIn: int(o, "OMFI:SCLP:FadeInLength") / rate, fadeOut: int(o, "OMFI:SCLP:FadeOutLength") / rate });
      } else if (c === "EFFE") {
        let g = gain,
          input: BObj | undefined;
        for (const s of refs(o, "OMFI:EFFE:EffectSlots")) {
          const arg = int(s, "OMFI:ESLT:ArgID");
          const value = ref(s, "OMFI:ESLT:ArgValue");
          if (arg === -1) input = value;
          else if (cls(value) === "CVAL") {
            const r = rational(value, "OMFI:CVAL:Value");
            if (r > 0 && r <= 4) g *= r;
          } else report.skip("Gain and pan automation on clips was not imported");
        }
        walk(input, at, g, depth + 1);
      } else if (c === "SLCT") walk(ref(o, "OMFI:SLCT:Selected"), at, gain, depth + 1);
    };
    walk(seg, 0, 1, 0);
    if (track.clips.length) tracks.push(track);
  }
  const embedded = [...media.values()].filter((m) => m.data).length;
  report.ok(`${tracks.length} audio tracks and ${tracks.reduce((n, t) => n + t.clips.length, 0)} clips`);
  if (embedded) report.ok(`${embedded} audio files embedded in the OMF`);
  if (media.size > embedded) report.info(`${media.size - embedded} audio files are linked, not embedded: add the folder they are in when asked for audio.`);
  return { format: "OMF", support: "full", name: str(comp, "OMFI:MOBJ:Name") || stripExt(fileName), markers: [], tracks, report: report.done() };
}
