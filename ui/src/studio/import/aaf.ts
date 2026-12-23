/**
 * AAF (Advanced Authoring Format): the interchange format most DAWs and video
 * editors export. A structured-storage file of objects; the composition's
 * audio slots become tracks, source clips become clips, and audio is taken
 * from the file (embedded essence) or found by name (linked media).
 */
import { readCfb } from "./cfb";
import type { CfbEntry } from "./cfb";
import { Report, baseName, decodeUrlPath, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";
import { formatFromSummary, startsWith, wavFromPcm } from "./pcm";

/* Stored forms */
const SF_STRONG = 0x22,
  SF_VECTOR = 0x32,
  SF_SET = 0x3a;

/* Property ids */
const P = {
  header: 0x0002,
  dataDef: 0x0201,
  length: 0x0202,
  position: 0x0601,
  comment: 0x0602,
  opInputs: 0x0b02,
  opParams: 0x0b03,
  nestedSlots: 0x0c01,
  selected: 0x0f01,
  components: 0x1001,
  sourceId: 0x1101,
  sourceSlot: 0x1102,
  startTime: 0x1201,
  fadeIn: 0x1202,
  fadeOut: 0x1204,
  mobs: 0x1901,
  essence: 0x1902,
  essenceMobId: 0x2701,
  essenceData: 0x2702,
  locators: 0x2f01,
  descLength: 0x3002,
  descRate: 0x3001,
  aifcSummary: 0x3101,
  waveSummary: 0x3801,
  content: 0x3b03,
  pcmBits: 0x3d01,
  pcmRate: 0x3d03,
  pcmChannels: 0x3d07,
  url: 0x4001,
  mobId: 0x4401,
  mobName: 0x4402,
  slots: 0x4403,
  usage: 0x4408,
  descriptor: 0x4701,
  slotId: 0x4801,
  slotName: 0x4802,
  segment: 0x4803,
  eventRate: 0x4901,
  editRate: 0x4b01,
  constValue: 0x4d01,
};
/* Class ids: the third group of the class AUID, e.g. 0d010101-0101-3500-… is CompositionMob. */
const C = {
  commentMarker: 0x08,
  filler: 0x09,
  operationGroup: 0x0a,
  nestedScope: 0x0b,
  selector: 0x0e,
  sequence: 0x0f,
  sourceClip: 0x11,
  transition: 0x17,
  aifc: 0x26,
  wave: 0x2c,
  compositionMob: 0x35,
  masterMob: 0x36,
  sourceMob: 0x37,
  eventSlot: 0x39,
  timelineSlot: 0x3b,
  constantValue: 0x3d,
  descriptiveMarker: 0x41,
  pcm: 0x48,
};

type Prop = { form: number; data: Uint8Array };
type Obj = { dir: CfbEntry; cls: number; props: Map<number, Prop> };

const utf16 = (b: Uint8Array) => new TextDecoder("utf-16le").decode(b).replace(/\0.*$/s, "");
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

function load(dir: CfbEntry | undefined): Obj | undefined {
  if (!dir) return undefined;
  const stream = dir.get("properties");
  const props = new Map<number, Prop>();
  if (stream) {
    const b = stream.read();
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const count = v.getUint16(2, true);
    let at = 4 + count * 6;
    for (let i = 0; i < count; i++) {
      const pid = v.getUint16(4 + i * 6, true),
        form = v.getUint16(6 + i * 6, true),
        size = v.getUint16(8 + i * 6, true);
      props.set(pid, { form, data: b.subarray(at, at + size) });
      at += size;
    }
  }
  // Class AUID 0d010101-0101-XX00-…: XX is the class.
  const part = dir.clsid.split("-");
  const cls = part[0] === "0d010101" && part[1] === "0101" ? parseInt(part[2].slice(0, 2), 16) : -1;
  return { dir, cls, props };
}

function strong(o: Obj | undefined, pid: number): Obj | undefined {
  const p = o?.props.get(pid);
  if (!o || !p || p.form !== SF_STRONG) return undefined;
  return load(o.dir.get(utf16(p.data)));
}
function many(o: Obj | undefined, pid: number): Obj[] {
  const p = o?.props.get(pid);
  if (!o || !p || (p.form !== SF_VECTOR && p.form !== SF_SET)) return [];
  const name = utf16(p.data);
  const index = o.dir.get(name + " index")?.read();
  if (!index || index.length < 12) return [];
  const v = new DataView(index.buffer, index.byteOffset, index.byteLength);
  const count = v.getUint32(0, true);
  const keys: number[] = [];
  if (p.form === SF_VECTOR) for (let i = 0; i < count; i++) keys.push(v.getUint32(12 + i * 4, true));
  else {
    // count, next free key, last free key, key property id (u16), key size (u8), then entries.
    const keySize = index[14];
    for (let i = 0; i < count; i++) keys.push(v.getUint32(15 + i * (8 + keySize), true));
  }
  return keys.map((k) => load(o.dir.get(`${name}{${k.toString(16)}}`))).filter((x): x is Obj => !!x);
}
function int(o: Obj | undefined, pid: number): number {
  const d = o?.props.get(pid)?.data;
  if (!d) return 0;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (d.length >= 8) return Number(v.getBigInt64(0, true));
  if (d.length >= 4) return v.getInt32(0, true);
  if (d.length >= 2) return v.getInt16(0, true);
  return d[0] ?? 0;
}
function rational(o: Obj | undefined, pid: number): number {
  const d = o?.props.get(pid)?.data;
  if (!d || d.length < 8) return 0;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const den = v.getInt32(4, true);
  return den ? v.getInt32(0, true) / den : 0;
}
const text = (o: Obj | undefined, pid: number) => {
  const d = o?.props.get(pid)?.data;
  return d ? utf16(d) : "";
};
const bytesOf = (o: Obj | undefined, pid: number) => o?.props.get(pid)?.data;
/** The data definition a component points at: "sound", "picture" or "". */
function kindOf(o: Obj | undefined): string {
  const d = bytesOf(o, P.dataDef);
  if (!d || d.length < 21) return "";
  const key = hex(d.subarray(5, 21));
  // AUIDs are stored little-endian in their first three groups.
  if (key.startsWith("0202030100020000") || key.startsWith("e1ebe178ef6cd211")) return "sound";
  if (key.startsWith("0202030100010000") || key.startsWith("e18c3c6fef6cd211") || key.startsWith("32a7cb05aa1dd311")) return "picture";
  return "other";
}

export function parseAaf(bytes: Uint8Array, fileName: string): ImportedProject {
  const root = load(readCfb(bytes));
  const header = strong(root, P.header);
  const content = strong(header, P.content);
  if (!content) throw new Error("This AAF file has no content.");
  const report = new Report();
  const mobs = many(content, P.mobs);
  const byId = new Map<string, Obj>();
  for (const m of mobs) {
    const id = bytesOf(m, P.mobId);
    if (id) byId.set(hex(id), m);
  }
  const essence = new Map<string, Obj>();
  for (const e of many(content, P.essence)) {
    const id = bytesOf(e, P.essenceMobId);
    if (id) essence.set(hex(id), e);
  }

  // The top-level composition: the composition mob no other composition uses.
  const comps = mobs.filter((m) => m.cls === C.compositionMob);
  const used = new Set<string>();
  const scan = (o: Obj | undefined, depth = 0) => {
    if (!o || depth > 50) return;
    if (o.cls === C.sourceClip) {
      const id = bytesOf(o, P.sourceId);
      if (id) used.add(hex(id));
    }
    for (const pid of [P.segment, P.selected]) scan(strong(o, pid), depth + 1);
    for (const pid of [P.components, P.opInputs, P.nestedSlots, P.slots]) for (const c of many(o, pid)) scan(c, depth + 1);
  };
  comps.forEach((c) => scan(c));
  const tops = comps.filter((c) => !used.has(hex(bytesOf(c, P.mobId) ?? new Uint8Array())));
  const comp = (tops.length ? tops : comps).sort((a, b) => many(b, P.slots).length - many(a, P.slots).length)[0];
  if (!comp) throw new Error("This AAF file has no composition (it may hold media only).");
  if (comps.length > 1 && tops.length > 1) report.info(`The file has ${tops.length} sequences; the one with the most tracks was imported.`);

  const media = new Map<string, MediaRef>();
  /** Follows a source clip through master mobs to the file it plays; returns the media and the extra offset in seconds. */
  const resolve = (clip: Obj, depth = 0): { ref?: MediaRef; offset: number; missing?: string } => {
    const id = bytesOf(clip, P.sourceId);
    const mob = id ? byId.get(hex(id)) : undefined;
    if (!mob || depth > 10) return { offset: 0, missing: "Clips pointing at media that is not in the file were left out" };
    const slotId = int(clip, P.sourceSlot);
    const slot = many(mob, P.slots).find((s) => int(s, P.slotId) === slotId) ?? many(mob, P.slots)[0];
    const rate = rational(slot, P.editRate) || 1;
    const start = int(clip, P.startTime) / rate;
    const desc = strong(mob, P.descriptor);
    if (mob.cls === C.sourceMob && desc && (desc.cls === C.pcm || desc.cls === C.wave || desc.cls === C.aifc || desc.props.has(P.pcmRate))) {
      const key = hex(id!);
      let ref = media.get(key);
      if (!ref) {
        const url = text(many(desc, P.locators)[0], P.url);
        const name = url ? decodeUrlPath(baseName(url.replace(/^file:\/\/[^/]*/, ""))) : (text(mob, P.mobName) || "audio " + media.size) + ".wav";
        ref = { key, name, path: url || undefined };
        const ess = essence.get(key);
        const stream = ess && ess.props.get(P.essenceData);
        if (ess && stream) {
          const streamName = utf16(stream.data.subarray(1));
          const entry = ess.dir.get(streamName);
          if (entry) {
            ref.data = async () => {
              const raw = entry.read();
              if (startsWith(raw, "RIFF") || startsWith(raw, "FORM")) return new Blob([raw as BlobPart]);
              const summary = bytesOf(desc, P.waveSummary) ?? bytesOf(desc, P.aifcSummary);
              const fmt = (summary && formatFromSummary(summary)) ?? {
                rate: Math.round(rational(desc, P.pcmRate) || rational(desc, P.descRate) || 48000),
                channels: int(desc, P.pcmChannels) || 1,
                bits: int(desc, P.pcmBits) || 16,
                bigEndian: desc.cls === C.aifc,
              };
              return wavFromPcm(raw, fmt.rate, fmt.channels, fmt.bits, fmt.bigEndian);
            };
          }
        }
        media.set(key, ref);
      }
      return { ref, offset: start };
    }
    // A master mob (or a source mob describing a tape): follow its segment.
    let seg = strong(slot, P.segment);
    for (let guard = 0; seg && seg.cls !== C.sourceClip && guard < 10; guard++) {
      if (seg.cls === C.sequence) seg = many(seg, P.components).find((c) => c.cls === C.sourceClip);
      else if (seg.cls === C.operationGroup) seg = many(seg, P.opInputs)[0];
      else if (seg.cls === C.selector) seg = strong(seg, P.selected);
      else break;
    }
    if (seg?.cls === C.sourceClip && bytesOf(seg, P.sourceId)?.some((b) => b)) {
      const inner = resolve(seg, depth + 1);
      return { ...inner, offset: inner.offset + start };
    }
    return { offset: 0, missing: "Clips whose media is not linked or embedded (offline media) were left out" };
  };

  const tracks: ImportTrack[] = [];
  const markers: { time: number; name: string }[] = [];
  for (const slot of many(comp, P.slots)) {
    const seg = strong(slot, P.segment);
    if (slot.cls === C.eventSlot || (!slot.props.has(P.editRate) && slot.props.has(P.eventRate))) {
      const rate = rational(slot, P.eventRate) || 1;
      for (const ev of seg?.cls === C.sequence ? many(seg, P.components) : seg ? [seg] : [])
        if (ev.props.has(P.position)) markers.push({ time: int(ev, P.position) / rate, name: text(ev, P.comment) || "Marker" });
      continue;
    }
    const kind = kindOf(seg) || kindOf(slot);
    if (kind && kind !== "sound") {
      report.skip("Video and timecode tracks were not imported");
      continue;
    }
    const rate = rational(slot, P.editRate) || 1;
    const origin = int(slot, 0x4b02) / rate;
    const track: ImportTrack = { name: text(slot, P.slotName) || "Audio " + (tracks.length + 1), kind: "audio", clips: [] };
    const walk = (o: Obj | undefined, at: number, gain: number, depth: number) => {
      if (!o || depth > 30) return;
      const length = int(o, P.length) / rate;
      if (o.cls === C.sequence) {
        let pos = at;
        for (const c of many(o, P.components)) {
          if (c.cls === C.transition) {
            pos -= int(c, P.length) / rate;
            report.skip("Transitions were imported as overlaps without a crossfade");
            continue;
          }
          walk(c, pos, gain, depth + 1);
          pos += int(c, P.length) / rate;
        }
      } else if (o.cls === C.sourceClip) {
        const { ref, offset, missing } = resolve(o);
        if (!ref) {
          if (missing) report.skip(missing);
          return;
        }
        track.clips.push({
          kind: "audio",
          name: text(o, 0x0006) || ref.name.replace(/\.[^.]+$/, ""),
          start: at - origin,
          length,
          offset,
          media: ref,
          gain,
          fadeIn: int(o, P.fadeIn) / rate,
          fadeOut: int(o, P.fadeOut) / rate,
        });
      } else if (o.cls === C.operationGroup) {
        let g = gain;
        for (const param of many(o, P.opParams)) {
          if (param.cls !== C.constantValue) {
            report.skip("Volume and pan automation on clips was not imported");
            continue;
          }
          const d = bytesOf(param, P.constValue);
          if (d && d.length === 8) {
            const v = new DataView(d.buffer, d.byteOffset, 8);
            const value = v.getInt32(4, true) ? v.getInt32(0, true) / v.getInt32(4, true) : 1;
            if (value > 0 && value <= 4) g *= value;
          }
        }
        walk(many(o, P.opInputs)[0], at, g, depth + 1);
      } else if (o.cls === C.selector) walk(strong(o, P.selected), at, gain, depth + 1);
      else if (o.cls === C.nestedScope) {
        const s = many(o, P.nestedSlots);
        walk(s[s.length - 1], at, gain, depth + 1);
      }
    };
    walk(seg, 0, 1, 0);
    if (track.clips.length || seg) tracks.push(track);
  }
  const clips = tracks.reduce((n, t) => n + t.clips.length, 0);
  const embedded = [...media.values()].filter((m) => m.data).length;
  report.ok(`${tracks.length} audio tracks and ${clips} clips from "${text(comp, P.mobName) || stripExt(fileName)}"`);
  if (embedded) report.ok(`${embedded} audio file${embedded === 1 ? "" : "s"} embedded in the AAF`);
  if (media.size > embedded) report.info(`${media.size - embedded} audio file${media.size - embedded === 1 ? " is" : "s are"} linked, not embedded: add the folder they are in when asked for audio.`);
  report.info("AAF carries no tempo; the session keeps its own. Track volume, pan and plug-ins are not part of the exchange.");
  return { format: "AAF", support: "full", name: text(comp, P.mobName) || stripExt(fileName), markers, tracks: tracks.filter((t) => t.clips.length), report: report.done() };
}
