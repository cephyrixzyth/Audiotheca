/**
 * MIDI keyboards through the Web MIDI API (Chrome, Edge, Firefox and the
 * desktop app; Safari has none). Note events go to one listener, which plays
 * them on the selected MIDI track and records them while recording.
 */

import { decodeExpression, thin, type ExpressionEvent } from "./expression";
import type { NoteExpression } from "./model";

export type NoteEvent = { on: boolean; pitch: number; velocity: number; channel?: number };
/** A control change: a knob, fader or button on a controller. Value is 0-127. */
export type ControlEvent = { channel: number; cc: number; value: number };

/** Decodes a control change message, or null for anything else. */
export function decodeControl(data: ArrayLike<number>): ControlEvent | null {
  if (data.length < 3 || (data[0] & 0xf0) !== 0xb0) return null;
  return { channel: data[0] & 0x0f, cc: data[1] & 0x7f, value: data[2] & 0x7f };
}

export type MidiPortInfo = { id: string; name: string };
export type MidiInputEvent = {
  port: MidiPortInfo;
  channel: number;
  kind: "note" | "cc";
  number: number;
  value: number;
};

type MidiMessageHandler = (event: { data: Uint8Array | null }) => void;
type MidiAccess = {
  inputs: Map<string, MidiPort>;
  onstatechange: (() => void) | null;
};
type MidiPort = {
  id: string;
  name?: string | null;
  state?: string;
  close?: () => Promise<unknown>;
  onmidimessage: MidiMessageHandler | null;
  addEventListener?: (type: "midimessage", listener: MidiMessageHandler) => void;
  removeEventListener?: (type: "midimessage", listener: MidiMessageHandler) => void;
};

function portInfo(port: MidiPort): MidiPortInfo {
  return { id: port.id, name: port.name || "MIDI input" };
}

export function midiSupport(): string | null {
  if (typeof window !== "undefined" && !window.isSecureContext) return "MIDI input needs HTTPS or localhost.";
  if (typeof navigator === "undefined" || typeof navigator.requestMIDIAccess !== "function")
    return "This browser does not provide MIDI input.";
  return null;
}

/** Decodes one MIDI message into a note event, or null for anything else. */
export function decodeMessage(data: ArrayLike<number>): NoteEvent | null {
  if (data.length < 3) return null;
  const type = data[0] & 0xf0;
  const channel = data[0] & 0x0f;
  if (type === 0x90 && data[2] > 0) return { on: true, pitch: data[1], velocity: data[2] / 127, channel };
  if (type === 0x80 || (type === 0x90 && data[2] === 0)) return { on: false, pitch: data[1], velocity: 0, channel };
  return null;
}

export class MidiInput {
  private access: MidiAccess | null = null;
  private generation = 0;
  private readonly bound = new Map<MidiPort, () => void>();
  listener: ((event: NoteEvent) => void) | null = null;
  control: ((event: ControlEvent) => void) | null = null;
  /** Pitch bend, pressure and slide (CC 74), for per-note expression. */
  expression: ((event: ExpressionEvent) => void) | null = null;
  message: ((event: MidiInputEvent) => void) | null = null;
  portsChanged: ((ports: MidiPortInfo[]) => void) | null = null;

  async open(): Promise<string[]> {
    if (this.access) return this.names();
    const why = midiSupport();
    if (why) throw new Error(why);
    const generation = ++this.generation;
    const access = await navigator.requestMIDIAccess({ sysex: false }) as unknown as MidiAccess;
    if (generation !== this.generation) return [];
    this.access = access;
    this.bind();
    access.onstatechange = () => {
      if (this.access !== access) return;
      this.bind();
      this.portsChanged?.(this.ports());
    };
    return this.names();
  }

  ports(): MidiPortInfo[] {
    return [...this.bound.keys()].map(portInfo);
  }

  names(): string[] {
    return this.ports().map((port) => port.name);
  }

  private bind() {
    if (!this.access) return;
    const connected = new Set([...this.access.inputs.values()].filter((port) => port.state !== "disconnected"));
    for (const [port, detach] of this.bound) {
      if (connected.has(port)) continue;
      detach();
      this.bound.delete(port);
    }
    for (const port of connected) {
      if (this.bound.has(port)) continue;
      const receive: MidiMessageHandler = ({ data }) => {
        if (!data || !this.bound.has(port) || port.state === "disconnected") return;
        const note = decodeMessage(data);
        if (note) {
          this.listener?.(note);
          this.message?.({ port: portInfo(port), channel: data[0] & 0x0f, kind: "note", number: note.pitch, value: note.on ? data[2] & 0x7f : 0 });
        } else {
          const ex = decodeExpression(data);
          if (ex) this.expression?.(ex);
          const cc = decodeControl(data);
          if (!cc) return;
          this.control?.(cc);
          this.message?.({ port: portInfo(port), channel: cc.channel, kind: "cc", number: cc.cc, value: cc.value });
        }
      };

      if (port.addEventListener && port.removeEventListener) {
        port.addEventListener("midimessage", receive);
        this.bound.set(port, () => port.removeEventListener?.("midimessage", receive));
      } else {
        port.onmidimessage = receive;
        this.bound.set(port, () => { if (port.onmidimessage === receive) port.onmidimessage = null; });
      }
    }
  }

  get ready() {
    return !!this.access;
  }

  close() {
    this.generation++;
    if (this.access) this.access.onstatechange = null;
    for (const [port, detach] of this.bound) {
      detach();
      void port.close?.().catch(() => undefined);
    }
    this.bound.clear();
    this.access = null;
  }
}

/** Collects note events against the timeline while recording. */
export class NoteCapture {
  private held = new Map<string, { pitch: number; time: number; velocity: number; channel: number; expr: Record<string, { t: number; v: number }[]> }>();
  readonly notes: { pitch: number; velocity: number; time: number; length: number; expr?: NoteExpression }[] = [];

  event(e: NoteEvent, time: number, source = "") {
    const key = source + ":" + e.pitch;
    this.finish(key, time);
    if (e.on) {
      this.held.set(key, { pitch: e.pitch, time, velocity: e.velocity, channel: e.channel ?? 0, expr: {} });
    }
  }

  /** Adds an expression point to the held notes on the event's channel (or the one key, for polyphonic pressure). */
  expression(e: ExpressionEvent, time: number) {
    for (const h of this.held.values()) {
      if (h.channel !== e.channel || (e.pitch !== undefined && e.pitch !== h.pitch)) continue;
      (h.expr[e.kind] ??= []).push({ t: Math.max(0, time - h.time), v: e.value });
    }
  }

  private finish(key: string, time: number) {
    const on = this.held.get(key);
    if (!on) return;
    this.held.delete(key);
    const expr: NoteExpression = {};
    for (const [kind, points] of Object.entries(on.expr)) {
      if (points.length) expr[kind as keyof NoteExpression] = thin(points, kind === "bend" ? 0.02 : 0.005);
    }
    this.notes.push({
      pitch: on.pitch, velocity: on.velocity, time: on.time, length: Math.max(0.01, time - on.time),
      ...(Object.keys(expr).length ? { expr } : {}),
    });
  }

  /** Ends every held note at `time`. */
  close(time: number) {
    for (const key of this.held.keys()) this.finish(key, time);
    return this.notes;
  }
}
