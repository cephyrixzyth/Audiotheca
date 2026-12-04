/**
 * MIDI keyboards through the Web MIDI API (Chrome, Edge, Firefox and the
 * desktop app; Safari has none). Note events go to one listener, which plays
 * them on the selected MIDI track and records them while recording.
 */

export type NoteEvent = { on: boolean; pitch: number; velocity: number };
/** A control change: a knob, fader or button on a controller. Value is 0-127. */
export type ControlEvent = { channel: number; cc: number; value: number };

/** Decodes a control change message, or null for anything else. */
export function decodeControl(data: ArrayLike<number>): ControlEvent | null {
  if (data.length < 3 || (data[0] & 0xf0) !== 0xb0) return null;
  return { channel: data[0] & 0x0f, cc: data[1] & 0x7f, value: data[2] & 0x7f };
}

type MidiAccess = {
  inputs: Map<string, MidiPort>;
  onstatechange: ((e: unknown) => void) | null;
};
type MidiPort = {
  id: string;
  name?: string | null;
  onmidimessage: ((e: { data: Uint8Array }) => void) | null;
};

export function midiSupport(): string | null {
  if (typeof navigator === "undefined" || !("requestMIDIAccess" in navigator))
    return "This browser has no MIDI keyboard support. Use Chrome, Edge, Firefox or the desktop app.";
  if (!window.isSecureContext) return "MIDI keyboards need HTTPS or localhost.";
  return null;
}

/** Decodes one MIDI message into a note event, or null for anything else. */
export function decodeMessage(data: ArrayLike<number>): NoteEvent | null {
  if (data.length < 3) return null;
  const type = data[0] & 0xf0;
  if (type === 0x90 && data[2] > 0) return { on: true, pitch: data[1], velocity: data[2] / 127 };
  if (type === 0x80 || (type === 0x90 && data[2] === 0)) return { on: false, pitch: data[1], velocity: 0 };
  return null;
}

export class MidiInput {
  private access: MidiAccess | null = null;
  listener: ((e: NoteEvent) => void) | null = null;
  control: ((e: ControlEvent) => void) | null = null;

  async open(): Promise<string[]> {
    const why = midiSupport();
    if (why) throw new Error(why);
    const request = (navigator as unknown as { requestMIDIAccess: () => Promise<MidiAccess> }).requestMIDIAccess;
    this.access = await request.call(navigator);
    this.bind();
    this.access.onstatechange = () => this.bind();
    return this.names();
  }

  names() {
    return this.access ? [...this.access.inputs.values()].map((p) => p.name || "MIDI input") : [];
  }

  private bind() {
    if (!this.access) return;
    for (const port of this.access.inputs.values()) {
      port.onmidimessage = (e) => {
        const event = decodeMessage(e.data);
        if (event) this.listener?.(event);
        else {
          const cc = decodeControl(e.data);
          if (cc) this.control?.(cc);
        }
      };
    }
  }

  get ready() {
    return !!this.access;
  }

  close() {
    if (!this.access) return;
    for (const port of this.access.inputs.values()) port.onmidimessage = null;
    this.access.onstatechange = null;
    this.access = null;
  }
}

/** Collects note events against the timeline while recording. */
export class NoteCapture {
  private held = new Map<string, { pitch: number; time: number; velocity: number }>();
  readonly notes: { pitch: number; velocity: number; time: number; length: number }[] = [];

  event(e: NoteEvent, time: number, source = "") {
    const key = source + ":" + e.pitch;
    this.finish(key, time);
    if (e.on) {
      this.held.set(key, { pitch: e.pitch, time, velocity: e.velocity });
    }
  }

  private finish(key: string, time: number) {
    const on = this.held.get(key);
    if (!on) return;
    this.held.delete(key);
    this.notes.push({ pitch: on.pitch, velocity: on.velocity, time: on.time, length: Math.max(0.01, time - on.time) });
  }

  /** Ends every held note at `time`. */
  close(time: number) {
    for (const key of this.held.keys()) this.finish(key, time);
    return this.notes;
  }
}
