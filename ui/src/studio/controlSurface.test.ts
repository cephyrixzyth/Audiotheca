import { describe, expect, it } from "vitest";
import { HuiDecoder, decodeMcu, encodeHui, encodeMcu, faderGain, faderPosition, moveBank, panAfter, type SurfaceState } from "./controlSurface";

const state = (patch: Partial<SurfaceState> = {}): SurfaceState => ({
  strips: [
    { name: "Drums", fader: 0.75, pan: 0, mute: false, solo: false, rec: false, select: true },
    { name: "Bass guitar", fader: 0.5, pan: -0.5, mute: true, solo: false, rec: true, select: false },
  ],
  master: 0.8,
  playing: false,
  recording: false,
  time: "001.01.01",
  ...patch,
});

describe("fader taper", () => {
  it("round-trips gain through the fader position", () => {
    for (const g of [0.01, 0.25, 1, 1.8]) expect(faderGain(faderPosition(g))).toBeCloseTo(g, 4);
    expect(faderPosition(0)).toBe(0);
    expect(faderGain(0)).toBe(0);
  });
});

describe("Mackie Control", () => {
  it("reads faders, encoders, buttons, touch and transport", () => {
    expect(decodeMcu([0xe2, 0x7f, 0x7f])).toEqual({ kind: "fader", strip: 2, value: 1 });
    expect(decodeMcu([0xe8, 0, 0x40])?.kind).toBe("fader");
    expect(decodeMcu([0xb0, 17, 0x03])).toEqual({ kind: "vpot", strip: 1, delta: 3 });
    expect(decodeMcu([0xb0, 17, 0x42])).toEqual({ kind: "vpot", strip: 1, delta: -2 });
    expect(decodeMcu([0x90, 18, 0x7f])).toEqual({ kind: "button", strip: 2, button: "mute" });
    expect(decodeMcu([0x90, 9, 0x7f])).toEqual({ kind: "button", strip: 1, button: "solo" });
    expect(decodeMcu([0x90, 94, 0x7f])).toEqual({ kind: "transport", key: "play" });
    expect(decodeMcu([0x90, 94, 0x00])).toBeNull();
    expect(decodeMcu([0x90, 105, 0x7f])).toEqual({ kind: "touch", strip: 1, touched: true });
    expect(decodeMcu([0x90, 105, 0x00])).toEqual({ kind: "touch", strip: 1, touched: false });
    expect(decodeMcu([0x90, 47, 0x7f])).toEqual({ kind: "bank", delta: 8 });
  });
  it("moves faders, lights buttons and writes the scribble strips", () => {
    const msgs = encodeMcu(state());
    expect(msgs).toContainEqual([0xe0, 0x7f & Math.round(0.75 * 16383), Math.round(0.75 * 16383) >> 7]);
    expect(msgs).toContainEqual([0x90, 24, 0x7f]); // strip 1 selected
    expect(msgs).toContainEqual([0x90, 17, 0x7f]); // strip 2 muted
    expect(msgs).toContainEqual([0x90, 1, 0x7f]); // strip 2 armed
    const lcd = msgs.find((m) => m[0] === 0xf0)!;
    expect(lcd.slice(0, 7)).toEqual([0xf0, 0, 0, 0x66, 0x14, 0x12, 0]);
    expect(String.fromCharCode(...lcd.slice(7, 14))).toBe("Drums  ");
    expect(String.fromCharCode(...lcd.slice(14, 21))).toBe("Bass gu");
    expect(lcd[lcd.length - 1]).toBe(0xf7);
  });
  it("only sends what changed", () => {
    const a = state();
    const b = state({ playing: true });
    expect(encodeMcu(b, a)).toEqual([[0x90, 94, 0x7f], [0x90, 93, 0]]);
    expect(encodeMcu(a, a)).toEqual([]);
  });
});

describe("HUI", () => {
  it("reads 14-bit faders and zone/port buttons", () => {
    const hui = new HuiDecoder();
    expect(hui.decode([0xb0, 0x01, 0x7f])).toBeNull();
    expect(hui.decode([0xb0, 0x21, 0x7f])).toEqual({ kind: "fader", strip: 1, value: 1 });
    expect(hui.decode([0xb0, 0x0f, 0x03])).toBeNull();
    expect(hui.decode([0xb0, 0x2f, 0x42])).toEqual({ kind: "button", strip: 3, button: "mute" });
    expect(hui.decode([0xb0, 0x2f, 0x40])).toEqual({ kind: "touch", strip: 3, touched: true });
    hui.decode([0xb0, 0x0f, 0x0e]);
    expect(hui.decode([0xb0, 0x2f, 0x44])).toEqual({ kind: "transport", key: "play" });
    expect(hui.decode([0xb0, 0x2f, 0x04])).toBeNull();
  });
  it("lights buttons through zone and port", () => {
    const msgs = encodeHui(state());
    const i = msgs.findIndex((m) => m[0] === 0xb0 && m[1] === 0x0c && m[2] === 1);
    expect(msgs.slice(i, i + 4)).toContainEqual([0xb0, 0x2c, 0x42]);
  });
});

describe("helpers", () => {
  it("keeps banks inside the session", () => {
    expect(moveBank(0, 8, 20)).toBe(8);
    expect(moveBank(8, 8, 20)).toBe(12);
    expect(moveBank(0, -1, 20)).toBe(0);
    expect(moveBank(0, 8, 5)).toBe(0);
  });
  it("turns encoder detents into pan", () => {
    expect(panAfter(0, 5)).toBe(0.1);
    expect(panAfter(0.99, 5)).toBe(1);
  });
});

describe("OSC controller apps", () => {
  it("reads track, master, transport and bank addresses", async () => {
    const { decodeOsc } = await import("./controlSurface");
    expect(decodeOsc("/audiotheca/track/3/volume", [0.5])).toEqual({ kind: "fader", strip: 2, value: 0.5, absolute: true });
    expect(decodeOsc("/audiotheca/track/1/pan", [0.75])).toMatchObject({ kind: "vpot", strip: 0, pan: 0.5 });
    expect(decodeOsc("/audiotheca/track/1/arm", [1])).toEqual({ kind: "button", strip: 0, button: "rec", absolute: true });
    expect(decodeOsc("/audiotheca/track/1/mute", [0])).toBeNull();
    expect(decodeOsc("/audiotheca/master/volume", [1])).toMatchObject({ kind: "fader", strip: 8 });
    expect(decodeOsc("/audiotheca/transport/play", [])).toEqual({ kind: "transport", key: "play" });
    expect(decodeOsc("/audiotheca/bank/next", [1])).toEqual({ kind: "bank", delta: 8 });
    expect(decodeOsc("/other/track/1/volume", [1])).toBeNull();
    expect(decodeOsc("/audiotheca/track/0/volume", [1])).toBeNull();
  });
});
