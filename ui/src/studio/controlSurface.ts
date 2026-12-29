/**
 * Hardware control surfaces: the Mackie Control (MCU) and HUI protocols.
 *
 * Both are MIDI. A surface has banks of eight channel strips (motor fader,
 * rotary encoder, mute/solo/rec/select buttons, a scribble strip) plus
 * transport keys. This module turns raw MIDI from the surface into actions,
 * and Studio state back into MIDI so faders move and lights follow.
 * It has no browser code, so it is tested on its own.
 */

export type SurfaceProtocol = "mcu" | "hui";

export type SurfaceAction =
  | { kind: "fader"; strip: number; value: number } // 0..1, strip 8 = master
  | { kind: "touch"; strip: number; touched: boolean }
  | { kind: "vpot"; strip: number; delta: number } // detents, + clockwise
  | { kind: "button"; strip: number; button: "mute" | "solo" | "rec" | "select" | "vpot" }
  | { kind: "transport"; key: "play" | "stop" | "record" | "rewind" | "forward" | "loop" | "marker" | "undo" | "save" }
  | { kind: "bank"; delta: number } // in strips: ±8 for bank, ±1 for channel
  | { kind: "jog"; delta: number }; // jog wheel ticks

export interface StripState {
  name: string;
  /** Fader position 0..1 (see faderPosition). */
  fader: number;
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  rec: boolean;
  select: boolean;
}

export interface SurfaceState {
  strips: StripState[]; // up to 8, the current bank
  master: number; // 0..1
  playing: boolean;
  recording: boolean;
  /** Position as text for the time display, e.g. "001.02.03" or "00:01:23". */
  time: string;
}

// --------------------------------------------------------------------------- fader taper

/** Volume (linear gain, 0..max) to a fader position 0..1 on a -60 dB .. top taper. */
export function faderPosition(gain: number, maxGain = 2): number {
  if (gain <= 0) return 0;
  const top = 20 * Math.log10(maxGain);
  const db = 20 * Math.log10(gain);
  return Math.max(0, Math.min(1, (db + 60) / (top + 60)));
}

export function faderGain(position: number, maxGain = 2): number {
  if (position <= 0.001) return 0;
  const top = 20 * Math.log10(maxGain);
  return Math.pow(10, (-60 + position * (top + 60)) / 20);
}

// --------------------------------------------------------------------------- Mackie Control

const MCU_BUTTONS: Record<number, SurfaceAction> = {
  91: { kind: "transport", key: "rewind" },
  92: { kind: "transport", key: "forward" },
  93: { kind: "transport", key: "stop" },
  94: { kind: "transport", key: "play" },
  95: { kind: "transport", key: "record" },
  86: { kind: "transport", key: "loop" }, // Cycle
  84: { kind: "transport", key: "marker" },
  81: { kind: "transport", key: "undo" },
  80: { kind: "transport", key: "save" },
  46: { kind: "bank", delta: -8 },
  47: { kind: "bank", delta: 8 },
  48: { kind: "bank", delta: -1 },
  49: { kind: "bank", delta: 1 },
};

/** Decodes one MIDI message from a Mackie Control surface. */
export function decodeMcu(data: ArrayLike<number>): SurfaceAction | null {
  if (data.length < 2) return null;
  const status = data[0] & 0xf0;
  const channel = data[0] & 0x0f;
  if (status === 0xe0 && data.length >= 3) {
    // Pitch bend per channel is a fader: channel 0-7 strips, 8 master.
    const value = ((data[2] & 0x7f) << 7) | (data[1] & 0x7f);
    return { kind: "fader", strip: channel, value: value / 16383 };
  }
  if (status === 0xb0 && data.length >= 3) {
    const cc = data[1];
    const v = data[2] & 0x7f;
    const delta = v & 0x40 ? -(v & 0x3f) : v & 0x3f;
    if (cc >= 16 && cc <= 23) return { kind: "vpot", strip: cc - 16, delta };
    if (cc === 60) return { kind: "jog", delta };
    return null;
  }
  if (status === 0x90 && data.length >= 3) {
    const note = data[1];
    const down = data[2] > 0;
    if (note >= 104 && note <= 112) return { kind: "touch", strip: note - 104, touched: down };
    if (!down) return null;
    if (note <= 7) return { kind: "button", strip: note, button: "rec" };
    if (note <= 15) return { kind: "button", strip: note - 8, button: "solo" };
    if (note <= 23) return { kind: "button", strip: note - 16, button: "mute" };
    if (note <= 31) return { kind: "button", strip: note - 24, button: "select" };
    if (note <= 39) return { kind: "button", strip: note - 32, button: "vpot" };
    return MCU_BUTTONS[note] ?? null;
  }
  return null;
}

const MCU_SYSEX_HEAD = [0xf0, 0x00, 0x00, 0x66, 0x14];

function lcdText(text: string, width: number): number[] {
  const clean = text.normalize("NFKD").replace(/[^\x20-\x7e]/g, "");
  return Array.from({ length: width }, (_, i) => clean.charCodeAt(i) || 0x20);
}

/** Messages that bring a Mackie Control surface in line with `state`. Only changes are sent when `previous` is given. */
export function encodeMcu(state: SurfaceState, previous?: SurfaceState): number[][] {
  const out: number[][] = [];
  const led = (note: number, on: boolean) => out.push([0x90, note, on ? 0x7f : 0x00]);
  state.strips.slice(0, 8).forEach((s, i) => {
    const p = previous?.strips[i];
    if (!p || Math.abs(p.fader - s.fader) > 1 / 1024) {
      const v = Math.round(Math.max(0, Math.min(1, s.fader)) * 16383);
      out.push([0xe0 | i, v & 0x7f, (v >> 7) & 0x7f]);
    }
    if (!p || p.rec !== s.rec) led(i, s.rec);
    if (!p || p.solo !== s.solo) led(8 + i, s.solo);
    if (!p || p.mute !== s.mute) led(16 + i, s.mute);
    if (!p || p.select !== s.select) led(24 + i, s.select);
    if (!p || Math.abs(p.pan - s.pan) > 0.01) {
      // V-pot ring, single-dot mode: 1..11 from left to right.
      const pos = Math.round(((s.pan + 1) / 2) * 10) + 1;
      out.push([0xb0, 0x30 + i, pos]);
    }
  });
  for (let i = state.strips.length; i < 8; i++) {
    if (!previous || previous.strips.length > i) out.push([0xe0 | i, 0, 0]);
  }
  if (!previous || Math.abs(previous.master - state.master) > 1 / 1024) {
    const v = Math.round(state.master * 16383);
    out.push([0xe8, v & 0x7f, (v >> 7) & 0x7f]);
  }
  if (!previous || previous.playing !== state.playing) {
    led(94, state.playing);
    led(93, !state.playing);
  }
  if (!previous || previous.recording !== state.recording) led(95, state.recording);
  const names = state.strips.slice(0, 8).map((s) => s.name);
  const before = previous?.strips.slice(0, 8).map((s) => s.name);
  if (!before || names.join("\n") !== before.join("\n")) {
    // Top line of the scribble strips: 7 characters per strip.
    const chars = names.flatMap((n) => lcdText(n, 7));
    while (chars.length < 56) chars.push(0x20);
    out.push([...MCU_SYSEX_HEAD, 0x12, 0x00, ...chars, 0xf7]);
  }
  if (!previous || previous.time !== state.time) {
    // The 10-digit time display: CC 0x40-0x49, rightmost digit first.
    const digits = state.time.replace(/[^0-9A-Za-z ]/g, "").padStart(10, " ").slice(-10);
    for (let i = 0; i < 10; i++) {
      const ch = digits.charCodeAt(9 - i);
      const code = ch >= 0x40 && ch <= 0x60 ? ch - 0x40 : ch >= 0x61 && ch <= 0x7a ? ch - 0x60 : ch;
      out.push([0xb0, 0x40 + i, code & 0x3f]);
    }
  }
  return out;
}

// --------------------------------------------------------------------------- HUI

/** HUI sends buttons as a zone select (CC 0x0F) followed by a port (CC 0x2F). */
export class HuiDecoder {
  private zone = -1;
  private faderHi = new Map<number, number>();

  decode(data: ArrayLike<number>): SurfaceAction | null {
    if (data.length < 3) return null;
    const status = data[0] & 0xf0;
    if (status === 0x90 && data[1] === 0x00 && data[2] === 0x00) return null; // ping reply
    if (status !== 0xb0) return null;
    const cc = data[1];
    const v = data[2] & 0x7f;
    if (cc <= 0x07) {
      this.faderHi.set(cc, v);
      return null;
    }
    if (cc >= 0x20 && cc <= 0x27) {
      const strip = cc - 0x20;
      const value = ((this.faderHi.get(strip) ?? 0) << 7) | v;
      return { kind: "fader", strip, value: value / 16383 };
    }
    if (cc >= 0x40 && cc <= 0x47) {
      const delta = v & 0x40 ? v & 0x3f : -(v & 0x3f);
      return { kind: "vpot", strip: cc - 0x40, delta };
    }
    if (cc === 0x0d) {
      const delta = v & 0x40 ? -(0x40 - (v & 0x3f)) : v & 0x3f;
      return { kind: "jog", delta };
    }
    if (cc === 0x0f) {
      this.zone = v;
      return null;
    }
    if (cc === 0x2f) {
      const port = v & 0x0f;
      const down = (v & 0x40) !== 0;
      return this.button(this.zone, port, down);
    }
    return null;
  }

  private button(zone: number, port: number, down: boolean): SurfaceAction | null {
    if (zone >= 0 && zone <= 7) {
      if (port === 0) return { kind: "touch", strip: zone, touched: down };
      if (!down) return null;
      const map: Record<number, "select" | "mute" | "solo" | "rec" | "vpot"> = { 1: "select", 2: "mute", 3: "solo", 5: "vpot", 7: "rec" };
      return map[port] ? { kind: "button", strip: zone, button: map[port] } : null;
    }
    if (!down) return null;
    if (zone === 0x0e) {
      const keys: Record<number, SurfaceAction> = {
        1: { kind: "transport", key: "rewind" },
        2: { kind: "transport", key: "forward" },
        3: { kind: "transport", key: "stop" },
        4: { kind: "transport", key: "play" },
        5: { kind: "transport", key: "record" },
      };
      return keys[port] ?? null;
    }
    if (zone === 0x0a) {
      // Bank and channel keys.
      const keys: Record<number, SurfaceAction> = {
        0: { kind: "bank", delta: -1 }, 1: { kind: "bank", delta: -8 }, 2: { kind: "bank", delta: 1 }, 3: { kind: "bank", delta: 8 },
      };
      return keys[port] ?? null;
    }
    return null;
  }
}

/** Messages that bring a HUI surface in line with `state`. */
export function encodeHui(state: SurfaceState, previous?: SurfaceState): number[][] {
  const out: number[][] = [];
  const led = (zone: number, port: number, on: boolean) => {
    out.push([0xb0, 0x0c, zone]);
    out.push([0xb0, 0x2c, (on ? 0x40 : 0x00) | port]);
  };
  state.strips.slice(0, 8).forEach((s, i) => {
    const p = previous?.strips[i];
    if (!p || Math.abs(p.fader - s.fader) > 1 / 1024) {
      const v = Math.round(s.fader * 16383);
      out.push([0xb0, i, (v >> 7) & 0x7f]);
      out.push([0xb0, 0x20 + i, v & 0x7f]);
    }
    if (!p || p.select !== s.select) led(i, 1, s.select);
    if (!p || p.mute !== s.mute) led(i, 2, s.mute);
    if (!p || p.solo !== s.solo) led(i, 3, s.solo);
    if (!p || p.rec !== s.rec) led(i, 7, s.rec);
  });
  if (!previous || previous.playing !== state.playing) {
    led(0x0e, 4, state.playing);
    led(0x0e, 3, !state.playing);
  }
  if (!previous || previous.recording !== state.recording) led(0x0e, 5, state.recording);
  const names = state.strips.slice(0, 8).map((s) => s.name);
  const before = previous?.strips.slice(0, 8).map((s) => s.name);
  if (!before || names.join("\n") !== before.join("\n")) {
    // Four-character channel names, one sysex per strip.
    names.forEach((n, i) => out.push([0xf0, 0x00, 0x00, 0x66, 0x05, 0x00, 0x10, i, ...lcdText(n, 4), 0xf7]));
  }
  return out;
}

/** HUI surfaces go quiet unless the host pings them about once a second. */
export const HUI_PING: number[] = [0x90, 0x00, 0x00];

// --------------------------------------------------------------------------- banks

/** First strip index of the bank after moving by `delta`, kept inside the session. */
export function moveBank(offset: number, delta: number, stripCount: number): number {
  const last = Math.max(0, stripCount - 8);
  return Math.max(0, Math.min(last, offset + delta));
}

/** Turns encoder detents into a pan change (-1..1), 2% per detent. */
export function panAfter(pan: number, delta: number): number {
  return Math.max(-1, Math.min(1, Math.round((pan + delta * 0.02) * 100) / 100));
}

// --------------------------------------------------------------------------- OSC controller apps

/** An OSC action: `strip` counts from the first track (not the bank); -1 is the master. */
export type OscAction = SurfaceAction & { absolute: true };

const OSC_TRANSPORT = new Set(["play", "stop", "record", "rewind", "forward", "loop", "marker", "undo", "save"]);

/**
 * Reads the Audiotheca OSC addresses:
 *   /audiotheca/track/<n>/volume 0..1     (fader position, like the on-screen fader)
 *   /audiotheca/track/<n>/pan 0..1        (0.5 is centre)
 *   /audiotheca/track/<n>/mute|solo|arm|select 1
 *   /audiotheca/master/volume 0..1
 *   /audiotheca/transport/play|stop|record|rewind|forward|undo 1
 *   /audiotheca/bank/next|previous 1
 */
export function decodeOsc(address: string, args: unknown[]): (SurfaceAction & { absolute?: boolean; pan?: number }) | null {
  const parts = address.split("/").filter(Boolean);
  if (parts[0] !== "audiotheca") return null;
  const num = typeof args[0] === "number" ? (args[0] as number) : args[0] === undefined ? 1 : Number(args[0]);
  if (!Number.isFinite(num)) return null;
  const pressed = num > 0;
  if (parts[1] === "track" && parts.length === 4) {
    const index = Number.parseInt(parts[2], 10) - 1;
    if (!(index >= 0 && index < 256)) return null;
    const what = parts[3];
    if (what === "volume") return { kind: "fader", strip: index, value: Math.max(0, Math.min(1, num)), absolute: true };
    if (what === "pan") return { kind: "vpot", strip: index, delta: 0, pan: Math.max(-1, Math.min(1, num * 2 - 1)), absolute: true };
    if (!pressed) return null;
    const button = what === "arm" ? "rec" : what;
    if (button === "mute" || button === "solo" || button === "rec" || button === "select") return { kind: "button", strip: index, button, absolute: true };
    return null;
  }
  if (parts[1] === "master" && parts[2] === "volume") return { kind: "fader", strip: 8, value: Math.max(0, Math.min(1, num)), absolute: true };
  if (parts[1] === "transport" && parts[2] && OSC_TRANSPORT.has(parts[2]) && pressed) {
    return { kind: "transport", key: parts[2] as Extract<SurfaceAction, { kind: "transport" }>["key"] };
  }
  if (parts[1] === "bank" && pressed) {
    if (parts[2] === "next") return { kind: "bank", delta: 8 };
    if (parts[2] === "previous" || parts[2] === "prev") return { kind: "bank", delta: -8 };
  }
  return null;
}
