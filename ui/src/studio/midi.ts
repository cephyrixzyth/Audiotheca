/**
 * MIDI clip helpers and Standard MIDI File (.mid) reading and writing.
 * Notes are stored in seconds from the clip's content origin, so a MIDI clip
 * trims, splits and moves exactly like an audio clip.
 */
import { envelopeAt } from "./shape";
import type { Clip, Note, NoteExpression, Session, TempoChange } from "./model";
import { cleanExpression } from "./expression";
import { patternNotes } from "./sequencer";
import { MAX_TIME, clamp, newTrack } from "./model";
import type { IdFactory } from "./edit";

export const MIN_NOTE = 0.01;

export function newMidiClip(id: string, start: number, length: number, name = "MIDI clip"): Clip {
  return {
    id,
    sourceId: "",
    name,
    start: clamp(start, 0, MAX_TIME),
    offset: 0,
    length: Math.max(MIN_NOTE, length),
    gain: 1,
    fadeIn: 0,
    fadeOut: 0,
    fadeInShape: "equalPower",
    fadeOutShape: "equalPower",
    notes: [],
  };
}

export function cleanNote(n: Note): Note {
  const expr = n.expr ? cleanExpression(n.expr) : undefined;
  return {
    pitch: Math.round(clamp(n.pitch, 0, 127)),
    velocity: clamp(n.velocity, 0, 1),
    time: clamp(n.time, 0, MAX_TIME),
    length: clamp(n.length, MIN_NOTE, MAX_TIME),
    ...(expr ? { expr } : {}),
  };
}

export const sortNotes = (notes: Note[]) =>
  [...notes].sort((a, b) => a.time - b.time || a.pitch - b.pitch);

/** Snaps note starts (and optionally lengths) to a grid step, with a strength of 0..1. */
export function quantize(notes: Note[], step: number, strength = 1, lengths = false): Note[] {
  if (step <= 0) return notes;
  return sortNotes(
    notes.map((n) => {
      const target = Math.round(n.time / step) * step;
      const time = n.time + (target - n.time) * strength;
      const length = lengths ? Math.max(step, Math.round(n.length / step) * step) : n.length;
      return cleanNote({ ...n, time, length });
    }),
  );
}

export const transpose = (notes: Note[], semitones: number) =>
  notes.map((n) => cleanNote({ ...n, pitch: n.pitch + semitones }));

/** Notes a clip plays, in timeline seconds, clipped to its window. A step pattern plays with the tempo map given (120 BPM without one). */
export function clipNotes(
  c: Clip,
  map: { tempo: number; meter: [number, number]; tempoMap?: TempoChange[] } = { tempo: 120, meter: [4, 4] },
): { pitch: number; velocity: number; start: number; length: number; expr?: NoteExpression; pan?: number }[] {
  const out = [];
  const end = c.offset + c.length;
  const notes = c.pattern ? [...(c.notes ?? []), ...patternNotes(c.pattern, c, map)] : (c.notes ?? []);
  for (const n of notes) {
    if (n.time < c.offset - 1e-9 || n.time >= end) continue;
    out.push({
      pitch: c.pitch ? clamp(n.pitch + c.pitch, 0, 127) : n.pitch,
      velocity: clamp(n.velocity * c.gain * envelopeAt(c.envelope, n.time), 0, 1),
      start: c.start + (n.time - c.offset),
      length: Math.min(n.length, end - n.time),
      ...(n.expr ? { expr: n.expr } : {}),
      ...(c.pan ? { pan: c.pan } : {}),
    });
  }
  return out;
}

/* ---------------- Standard MIDI Files ---------------- */

export type MidiFileTrack = { name: string; channel: number; notes: Note[]; drums: boolean };
export type MidiFile = { tempo?: number; meter?: [number, number]; tracks: MidiFileTrack[]; duration: number };

class Reader {
  pos = 0;
  constructor(readonly d: Uint8Array) {}
  u8() {
    if (this.pos >= this.d.length) throw new Error("The MIDI file ends early.");
    return this.d[this.pos++];
  }
  u16() {
    return (this.u8() << 8) | this.u8();
  }
  u32() {
    return ((this.u8() << 24) >>> 0) + (this.u8() << 16) + (this.u8() << 8) + this.u8();
  }
  vlq() {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const b = this.u8();
      v = (v << 7) | (b & 0x7f);
      if (!(b & 0x80)) return v;
    }
    throw new Error("Malformed MIDI length.");
  }
  text(n: number) {
    if (this.pos + n > this.d.length) throw new Error("The MIDI file ends early.");
    const s = new TextDecoder("latin1").decode(this.d.subarray(this.pos, this.pos + n));
    this.pos += n;
    return s;
  }
}

type RawEvent = { tick: number; kind: "on" | "off" | "tempo" | "name" | "meter"; ch: number; a: number; b: number; text?: string };

/** Parses a format 0 or 1 Standard MIDI File into notes in seconds, using its tempo map. */
export function parseMidiFile(bytes: ArrayBuffer | Uint8Array): MidiFile {
  const r = new Reader(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  if (r.text(4) !== "MThd") throw new Error("This is not a MIDI file.");
  const headerLength = r.u32();
  const format = r.u16();
  const count = r.u16();
  const division = r.u16();
  r.pos += headerLength - 6;
  if (format > 1) throw new Error("MIDI format 2 files are not supported.");
  if (division & 0x8000) throw new Error("SMPTE-timed MIDI files are not supported.");
  if (count > 512) throw new Error("Too many MIDI tracks.");
  const ppq = division || 480;
  const tracks: { name: string; events: RawEvent[] }[] = [];
  for (let t = 0; t < count && r.pos < r.d.length; t++) {
    const id = r.text(4);
    const length = r.u32();
    const end = r.pos + length;
    if (end > r.d.length) throw new Error("The MIDI file ends early.");
    if (id !== "MTrk") {
      r.pos = end;
      t--;
      continue;
    }
    const events: RawEvent[] = [];
    let tick = 0,
      status = 0,
      name = "";
    while (r.pos < end) {
      tick += r.vlq();
      let b = r.u8();
      if (b === 0xff) {
        const type = r.u8();
        const len = r.vlq();
        const start = r.pos;
        if (type === 0x51 && len === 3) events.push({ tick, kind: "tempo", ch: 0, a: (r.u8() << 16) | (r.u8() << 8) | r.u8(), b: 0 });
        else if (type === 0x58 && len >= 2) events.push({ tick, kind: "meter", ch: 0, a: r.u8(), b: 2 ** r.u8() });
        else if (type === 0x03 && !name) name = r.text(len).trim();
        r.pos = start + len;
        if (type === 0x2f) break;
        continue;
      }
      if (b === 0xf0 || b === 0xf7) {
        r.pos += r.vlq();
        continue;
      }
      if (b & 0x80) status = b;
      else {
        if (!status) throw new Error("Malformed MIDI event.");
        r.pos--;
        b = status;
      }
      const type = status & 0xf0,
        ch = status & 0x0f;
      if (type === 0xc0 || type === 0xd0) {
        r.u8();
        continue;
      }
      const a = r.u8(),
        v = r.u8();
      if (type === 0x90 && v > 0) events.push({ tick, kind: "on", ch, a, b: v });
      else if (type === 0x80 || (type === 0x90 && v === 0)) events.push({ tick, kind: "off", ch, a, b: v });
    }
    r.pos = end;
    tracks.push({ name, events });
  }
  // Tempo map from every track (format 1 keeps it in track 0).
  const tempos = tracks
    .flatMap((t) => t.events.filter((e) => e.kind === "tempo"))
    .sort((x, y) => x.tick - y.tick);
  const map: { tick: number; seconds: number; spt: number }[] = [{ tick: 0, seconds: 0, spt: 0.5 / ppq }];
  for (const e of tempos) {
    const last = map[map.length - 1];
    const seconds = last.seconds + (e.tick - last.tick) * last.spt;
    if (e.tick === last.tick) last.spt = e.a / 1e6 / ppq;
    else map.push({ tick: e.tick, seconds, spt: e.a / 1e6 / ppq });
  }
  const toSeconds = (tick: number) => {
    let m = map[0];
    for (const x of map) if (x.tick <= tick) m = x;
    return m.seconds + (tick - m.tick) * m.spt;
  };
  const meterEvent = tracks.flatMap((t) => t.events).find((e) => e.kind === "meter" && e.tick === 0);
  const out: MidiFileTrack[] = [];
  let duration = 0;
  for (const t of tracks) {
    const byChannel = new Map<number, Note[]>();
    const open = new Map<number, RawEvent[]>();
    const sorted = [...t.events].sort((x, y) => x.tick - y.tick || (x.kind === "off" ? -1 : 1));
    for (const e of sorted) {
      if (e.kind !== "on" && e.kind !== "off") continue;
      const key = e.ch * 128 + e.a;
      if (e.kind === "on") {
        open.set(key, [...(open.get(key) ?? []), e]);
        continue;
      }
      const stack = open.get(key);
      const on = stack?.shift();
      if (!on) continue;
      const time = toSeconds(on.tick);
      const end = toSeconds(e.tick);
      const list = byChannel.get(e.ch) ?? [];
      list.push(cleanNote({ pitch: e.a, velocity: on.b / 127, time, length: Math.max(MIN_NOTE, end - time) }));
      byChannel.set(e.ch, list);
      duration = Math.max(duration, end);
    }
    for (const [ch, notes] of byChannel) {
      if (!notes.length) continue;
      out.push({
        name: t.name || (ch === 9 ? "Drums" : "MIDI " + (out.length + 1)),
        channel: ch,
        notes: sortNotes(notes),
        drums: ch === 9,
      });
    }
  }
  const first = tempos.find((e) => e.tick === 0) ?? tempos[0];
  return {
    tempo: first ? Math.round((60e6 / first.a) * 100) / 100 : undefined,
    meter: meterEvent ? [meterEvent.a, meterEvent.b] : undefined,
    tracks: out,
    duration,
  };
}

function vlq(n: number) {
  const bytes = [n & 0x7f];
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
}

/** Writes notes as a format 0 MIDI file at the session tempo (480 ticks per beat). */
export function writeMidiFile(notes: Note[], tempo: number, meter: [number, number], name = "", channel = 0): Uint8Array<ArrayBuffer> {
  const ppq = 480;
  const tick = (seconds: number) => Math.max(0, Math.round((seconds * tempo * ppq) / 60));
  const events: { tick: number; bytes: number[]; order: number }[] = [];
  const us = Math.round(60e6 / tempo);
  events.push({ tick: 0, order: 0, bytes: [0xff, 0x51, 3, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff] });
  events.push({ tick: 0, order: 0, bytes: [0xff, 0x58, 4, meter[0], Math.round(Math.log2(meter[1])), 24, 8] });
  if (name) {
    const text = Array.from(new TextEncoder().encode(name.slice(0, 100)));
    events.push({ tick: 0, order: 0, bytes: [0xff, 0x03, ...vlq(text.length), ...text] });
  }
  const ch = channel & 0x0f;
  for (const n of notes) {
    const v = Math.max(1, Math.min(127, Math.round(n.velocity * 127)));
    const a = tick(n.time),
      b = Math.max(a + 1, tick(n.time + n.length));
    events.push({ tick: a, order: 2, bytes: [0x90 | ch, n.pitch, v] });
    events.push({ tick: b, order: 1, bytes: [0x80 | ch, n.pitch, 0] });
  }
  events.sort((x, y) => x.tick - y.tick || x.order - y.order);
  const body: number[] = [];
  let last = 0;
  for (const e of events) {
    body.push(...vlq(e.tick - last), ...e.bytes);
    last = e.tick;
  }
  body.push(0, 0xff, 0x2f, 0);
  const out = new Uint8Array(new ArrayBuffer(14 + 8 + body.length));
  const dv = new DataView(out.buffer);
  out.set([0x4d, 0x54, 0x68, 0x64], 0);
  dv.setUint32(4, 6);
  dv.setUint16(8, 0);
  dv.setUint16(10, 1);
  dv.setUint16(12, ppq);
  out.set([0x4d, 0x54, 0x72, 0x6b], 14);
  dv.setUint32(18, body.length);
  out.set(body, 22);
  return out;
}

/** Adds the tracks of a parsed MIDI file to a session as MIDI tracks with one clip each. */
export function importMidi(s: Session, file: MidiFile, at: number, baseName: string, newId: IdFactory, instrumentFor: (drums: boolean) => NonNullable<ReturnType<typeof newTrack>["instrument"]>) {
  const tracks = file.tracks.map((ft, i) => {
    const t = newTrack(newId(), file.tracks.length > 1 ? ft.name : baseName, s.tracks.length + i, "midi");
    t.instrument = instrumentFor(ft.drums);
    const clip = newMidiClip(newId(), at, Math.max(MIN_NOTE, file.duration), file.tracks.length > 1 ? ft.name : baseName);
    clip.notes = ft.notes;
    t.clips = [clip];
    return t;
  });
  return { session: { ...s, tracks: [...s.tracks, ...tracks] }, created: tracks };
}
