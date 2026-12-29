/**
 * Sample kits: slicing audio (at transients, into equal parts or on the beat
 * grid), and writing a set of pads out as a kit: WAV files with loop points,
 * an SFZ or Decent Sampler preset, or files set up for hardware samplers.
 */
import { encodeWav } from "./encode";
import type { BitDepth } from "./encode";

/* ---------------- Slicing ---------------- */

/**
 * Onsets (in seconds) by spectral-energy rise: the level in short frames is
 * compared with the frames just before. `sensitivity` 0..1 finds more onsets
 * as it rises; onsets closer than `minGap` seconds are merged.
 */
export function detectOnsets(channels: Float32Array[], rate: number, sensitivity = 0.5, minGap = 0.05): number[] {
  const n = channels[0]?.length ?? 0;
  const hop = 256;
  const frames = Math.floor(n / hop);
  if (frames < 3) return [0];
  const energy = new Float32Array(frames);
  let prev = 0;
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) {
      // A first difference weighs high frequencies up, so clicks and attacks stand out from held bass.
      let x = 0;
      for (const ch of channels) x += ch[i];
      x /= channels.length;
      const d = x - prev;
      prev = x;
      e += d * d + x * x * 0.25;
    }
    energy[f] = Math.log10(1e-9 + e / hop);
  }
  const flux = new Float32Array(frames);
  for (let f = 1; f < frames; f++) {
    let before = -Infinity;
    for (let k = Math.max(0, f - 6); k < f; k++) before = Math.max(before, energy[k]);
    flux[f] = Math.max(0, energy[f] - before);
  }
  // The threshold rides on the local average flux; sensitivity lowers it.
  const threshold = 0.15 + (1 - Math.min(1, Math.max(0, sensitivity))) * 1.1;
  const quiet = Math.max(...energy) - 4;
  const onsets = [0];
  const gapFrames = Math.max(1, Math.round((minGap * rate) / hop));
  let last = -gapFrames;
  for (let f = 1; f < frames - 1; f++) {
    if (energy[f] < quiet) continue;
    let local = 0;
    for (let k = Math.max(1, f - 16); k <= Math.min(frames - 1, f + 16); k++) local += flux[k];
    local /= 33;
    if (flux[f] > threshold + local && flux[f] >= flux[f - 1] && flux[f] >= flux[f + 1] && f - last >= gapFrames) {
      const t = (f * hop) / rate;
      if (t - onsets[onsets.length - 1] >= minGap) onsets.push(t);
      last = f;
    }
  }
  return onsets;
}

/** `parts` equal slices of `length` seconds. */
export const equalSlices = (length: number, parts: number) => Array.from({ length: Math.max(1, Math.min(128, Math.round(parts))) }, (_, i) => (i * length) / Math.max(1, Math.round(parts)));

/** Slices every `step` seconds (a beat-grid division) across `length`. */
export function gridSlices(length: number, step: number): number[] {
  if (step <= 0) return [0];
  const out: number[] = [];
  for (let t = 0; t < length - 1e-6 && out.length < 128; t += step) out.push(t);
  return out;
}

/** Moves each slice to the nearest zero crossing within 5 ms, so pads start without a click. */
export function snapToZero(slices: number[], channel: Float32Array, rate: number): number[] {
  const reach = Math.round(rate * 0.005);
  return slices.map((t) => {
    const i = Math.round(t * rate);
    if (i <= 0) return 0;
    for (let d = 0; d <= reach; d++) {
      for (const j of [i - d, i + d]) {
        if (j > 0 && j < channel.length && channel[j - 1] <= 0 && channel[j] > 0) return j / rate;
      }
    }
    return t;
  });
}

/* ---------------- Pads and formats ---------------- */

export type KitPad = {
  id: string;
  name: string;
  sourceId: string;
  /** Seconds into the source. */
  start: number;
  end: number;
  /** Loop points in seconds from the pad's start; the pad loops while held when set. */
  loop?: { start: number; end: number };
  /** The note the pad sounds at its own pitch. */
  root: number;
  gain: number;
};

export type KitFormat = {
  id: string;
  label: string;
  /** Target sample rate; 0 keeps the session rate. */
  rate: number;
  bits: BitDepth;
  channels: 1 | 2 | 0;
  /** Longest file name the device shows, before the extension (0: no limit). */
  nameLength: number;
  /** Writes every pad into one evenly spaced chain file instead of one file each. */
  chain?: boolean;
  preset?: "sfz" | "dspreset";
  note: string;
};

export const KIT_FORMATS: KitFormat[] = [
  { id: "sfz", label: "SFZ instrument (WAV files + .sfz)", rate: 0, bits: 24, channels: 0, nameLength: 0, preset: "sfz", note: "Opens in SFZ players such as sfizz and in many DAW samplers." },
  { id: "dspreset", label: "Decent Sampler preset (WAV files + .dspreset)", rate: 0, bits: 24, channels: 0, nameLength: 0, preset: "dspreset", note: "Drop the folder into Decent Sampler, or zip it as a library." },
  { id: "wav", label: "Plain WAV folder", rate: 0, bits: 24, channels: 0, nameLength: 0, note: "One WAV per pad, with loop points written into the file." },
  { id: "mpc", label: "MPC-style drum folder (44.1 kHz, 24-bit)", rate: 44100, bits: 24, channels: 0, nameLength: 0, note: "Files are numbered by pad (A01, A02, …) so they land on pads in order when the folder is loaded." },
  { id: "octatrack", label: "Octatrack-style sample chain (44.1 kHz, 16-bit)", rate: 44100, bits: 16, channels: 2, nameLength: 0, chain: true, note: "One file with every pad in an equal slot; slice it on the device with a grid of the same number of slots." },
  { id: "digitakt", label: "Digitakt-style (48 kHz, 16-bit mono)", rate: 48000, bits: 16, channels: 1, nameLength: 24, note: "Mono 16-bit files at 48 kHz, short names." },
  { id: "digitakt-chain", label: "Digitakt-style sample chain (48 kHz, 16-bit mono)", rate: 48000, bits: 16, channels: 1, nameLength: 24, chain: true, note: "One mono file with every pad in an equal slot, for slice-grid playback." },
  { id: "sp404", label: "SP-404-style pads (48 kHz, 16-bit)", rate: 48000, bits: 16, channels: 2, nameLength: 0, note: "16-bit 48 kHz stereo WAVs numbered by pad." },
  { id: "ep133", label: "EP-133-style (46.875 kHz, 16-bit mono)", rate: 46875, bits: 16, channels: 1, nameLength: 0, note: "Mono files at the device's own rate, so it does not resample them." },
];

/** A file-system-safe name, cut to `max` characters when set. */
export function safeName(name: string, max = 0) {
  const clean = name.replace(/[^\p{L}\p{N} ._-]/gu, "_").replace(/\s+/g, " ").trim() || "pad";
  return max > 0 ? clean.slice(0, max).trim() : clean;
}

const PAD_BANKS = "ABCDEFGHIJ";
/** Pad labels in banks of 16: A01..A16, B01.. */
export const padLabel = (i: number) => PAD_BANKS[Math.floor(i / 16) % PAD_BANKS.length] + String((i % 16) + 1).padStart(2, "0");

/** Resamples and remixes channels to a format's rate and channel count (linear interpolation, with a short low-pass when going down). */
export function convert(channels: Float32Array[], fromRate: number, toRate: number, toChannels: 0 | 1 | 2): Float32Array[] {
  let chans = channels;
  if (toChannels === 1 && chans.length > 1) {
    const mono = new Float32Array(chans[0].length);
    for (const ch of chans) for (let i = 0; i < mono.length; i++) mono[i] += ch[i] / chans.length;
    chans = [mono];
  } else if (toChannels === 2 && chans.length === 1) chans = [chans[0], chans[0].slice()];
  if (!toRate || toRate === fromRate) return chans;
  const ratio = fromRate / toRate;
  return chans.map((ch) => {
    let src = ch;
    if (ratio > 1) {
      // Moving-average low-pass of about the ratio's width keeps the worst aliasing out.
      const w = Math.max(1, Math.round(ratio));
      src = new Float32Array(ch.length);
      let acc = 0;
      for (let i = 0; i < ch.length; i++) {
        acc += ch[i];
        if (i >= w) acc -= ch[i - w];
        src[i] = acc / Math.min(i + 1, w);
      }
    }
    const out = new Float32Array(Math.max(1, Math.floor(ch.length / ratio)));
    for (let i = 0; i < out.length; i++) {
      const x = i * ratio;
      const j = Math.floor(x);
      const f = x - j;
      out[i] = (src[j] ?? 0) * (1 - f) + (src[j + 1] ?? src[j] ?? 0) * f;
    }
    return out;
  });
}

/**
 * Adds a `smpl` chunk (root note and an optional forward loop, in sample
 * frames) to a WAV file, so samplers that read it pick up the loop.
 */
export async function withSmpl(wav: Blob, rate: number, root: number, loop?: { start: number; end: number }): Promise<Blob> {
  const loops = loop ? 1 : 0;
  const chunk = new DataView(new ArrayBuffer(8 + 36 + loops * 24));
  const tag = (at: number, s: string) => { for (let i = 0; i < 4; i++) chunk.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, "smpl");
  chunk.setUint32(4, 36 + loops * 24, true);
  chunk.setUint32(8, 0, true); // manufacturer
  chunk.setUint32(12, 0, true); // product
  chunk.setUint32(16, Math.round(1e9 / rate), true); // sample period in ns
  chunk.setUint32(20, Math.max(0, Math.min(127, Math.round(root))), true);
  chunk.setUint32(24, 0, true); // pitch fraction
  chunk.setUint32(28, 0, true); // SMPTE format
  chunk.setUint32(32, 0, true); // SMPTE offset
  chunk.setUint32(36, loops, true);
  chunk.setUint32(40, 0, true); // sampler data
  if (loop) {
    chunk.setUint32(44, 0, true); // cue id
    chunk.setUint32(48, 0, true); // forward loop
    chunk.setUint32(52, Math.max(0, Math.round(loop.start)), true);
    chunk.setUint32(56, Math.max(0, Math.round(loop.end) - 1), true); // the end frame is inclusive
    chunk.setUint32(60, 0, true);
    chunk.setUint32(64, 0, true); // play count: forever
  }
  const bytes = new Uint8Array(await wav.arrayBuffer());
  const out = new Uint8Array(bytes.length + chunk.byteLength);
  out.set(bytes);
  out.set(new Uint8Array(chunk.buffer), bytes.length);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return new Blob([out], { type: "audio/wav" });
}

/** Reads the root note and first loop back from a WAV's `smpl` chunk, or null. */
export function readSmpl(bytes: Uint8Array): { root: number; loop?: { start: number; end: number } } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 12;
  while (at + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const size = view.getUint32(at + 4, true);
    if (id === "smpl" && at + 8 + 36 <= bytes.length) {
      const root = view.getUint32(at + 20, true);
      const loops = view.getUint32(at + 36, true);
      if (loops > 0 && at + 8 + 36 + 24 <= bytes.length) return { root, loop: { start: view.getUint32(at + 52, true), end: view.getUint32(at + 56, true) + 1 } };
      return { root };
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

type Written = { pad: KitPad; file: string; frames: number; rate: number; loop?: { start: number; end: number }; key: number };

/** An SFZ file mapping each pad to its own key, from `firstKey` up. */
export function sfzText(name: string, files: Written[]): string {
  const lines = [`// ${name}`, "<control>", "default_path=samples/", "", "<global>", "ampeg_release=0.05", ""];
  for (const f of files) {
    lines.push("<region>");
    lines.push(`sample=${f.file}`);
    lines.push(`key=${f.key} pitch_keycenter=${f.key}`);
    if (Math.abs(f.pad.gain - 1) > 1e-3) lines.push(`volume=${(20 * Math.log10(Math.max(1e-6, f.pad.gain))).toFixed(2)}`);
    if (f.loop) lines.push("loop_mode=loop_continuous", `loop_start=${f.loop.start}`, `loop_end=${f.loop.end - 1}`);
    else lines.push("loop_mode=one_shot");
    lines.push("");
  }
  return lines.join("\n");
}

/** A Decent Sampler preset with one group, a volume knob and each pad on its own key. */
export function dspresetText(name: string, files: Written[]): string {
  const samples = files.map((f) => {
    const loop = f.loop ? ` loopEnabled="true" loopStart="${f.loop.start}" loopEnd="${f.loop.end - 1}"` : ` loopEnabled="false" trigger="attack"`;
    return `      <sample path="samples/${xml(f.file)}" rootNote="${f.key}" loNote="${f.key}" hiNote="${f.key}" volume="${(20 * Math.log10(Math.max(1e-6, f.pad.gain))).toFixed(2)}dB"${loop}/>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<DecentSampler minVersion="1.0.0">',
    "  <ui width=\"812\" height=\"375\">",
    "    <tab name=\"main\">",
    `      <label x="20" y="20" width="400" height="30" text="${xml(name)}" textSize="20"/>`,
    '      <labeled-knob x="20" y="80" label="Volume" type="float" minValue="0" maxValue="1" value="0.8" textColor="FFFFFFFF">',
    '        <binding type="amp" level="instrument" position="0" parameter="AMP_VOLUME"/>',
    "      </labeled-knob>",
    "    </tab>",
    "  </ui>",
    "  <groups>",
    '    <group ampVelTrack="1" release="0.05">',
    ...samples,
    "    </group>",
    "  </groups>",
    "</DecentSampler>",
    "",
  ].join("\n");
}

/**
 * Writes a kit: each pad cut from its source audio, converted for the format
 * and saved with its loop, plus the preset or a note, zipped up by the caller.
 */
export async function buildKit(
  name: string,
  pads: KitPad[],
  audio: (sourceId: string) => { channels: Float32Array[]; rate: number } | undefined,
  format: KitFormat,
  opts: { firstKey?: number; normalize?: boolean } = {},
): Promise<{ name: string; blob: Blob }[]> {
  const firstKey = opts.firstKey ?? 36;
  const files: { name: string; blob: Blob }[] = [];
  const written: Written[] = [];
  const cuts: { pad: KitPad; channels: Float32Array[]; rate: number }[] = [];
  for (const pad of pads) {
    const a = audio(pad.sourceId);
    if (!a) continue;
    const from = Math.max(0, Math.floor(pad.start * a.rate));
    const to = Math.min(a.channels[0].length, Math.max(from + 1, Math.ceil(pad.end * a.rate)));
    let chans: Float32Array[] = a.channels.map((ch) => ch.slice(from, to).map((x) => x * pad.gain));
    const outRate = format.rate || a.rate;
    chans = convert(chans, a.rate, outRate, format.channels);
    if (opts.normalize) {
      let peak = 0;
      for (const ch of chans) for (const x of ch) peak = Math.max(peak, Math.abs(x));
      if (peak > 1e-6) for (const ch of chans) for (let i = 0; i < ch.length; i++) ch[i] *= 0.95 / peak;
    }
    cuts.push({ pad, channels: chans, rate: outRate });
  }
  if (!cuts.length) return [];
  const base = safeName(name);
  if (format.chain) {
    // Every pad in an equal slot, as long as the longest pad, so a slice grid lines up.
    const rate = cuts[0].rate;
    const slot = Math.max(...cuts.map((c) => c.channels[0].length));
    const count = format.channels === 1 ? 1 : 2;
    const chain = Array.from({ length: count }, () => new Float32Array(slot * cuts.length));
    cuts.forEach((c, i) => {
      for (let ch = 0; ch < count; ch++) chain[ch].set(c.channels[Math.min(ch, c.channels.length - 1)], i * slot);
    });
    files.push({ name: `${base}/${safeName(base, format.nameLength)} chain ${cuts.length}.wav`, blob: encodeWav(chain, rate, format.bits, format.bits === 16) });
    files.push({ name: `${base}/README.txt`, blob: new Blob([chainNote(cuts.map((c) => c.pad.name), slot, rate, format)], { type: "text/plain" }) });
    return files;
  }
  const folder = format.preset ? `${base}/samples` : base;
  const used = new Set<string>();
  for (let i = 0; i < cuts.length; i++) {
    const { pad, channels, rate } = cuts[i];
    const numbered = format.id === "mpc" || format.id === "sp404" ? `${padLabel(i)} ${pad.name}` : `${String(i + 1).padStart(2, "0")} ${pad.name}`;
    let file = safeName(numbered, format.nameLength);
    while (used.has(file.toLowerCase())) file = safeName(file.slice(0, Math.max(1, (format.nameLength || 60) - 2)) + " " + i, format.nameLength);
    used.add(file.toLowerCase());
    file += ".wav";
    // Loop points are kept in seconds from the pad's start, so they land on the same audio at any output rate.
    const loop = pad.loop && pad.loop.end > pad.loop.start
      ? { start: Math.round(pad.loop.start * rate), end: Math.min(channels[0].length, Math.round(pad.loop.end * rate)) }
      : undefined;
    const key = firstKey + i;
    const blob = await withSmpl(encodeWav(channels, rate, format.bits, format.bits === 16), rate, format.preset ? key : pad.root, loop);
    files.push({ name: `${folder}/${file}`, blob });
    written.push({ pad, file, frames: channels[0].length, rate, loop, key });
  }
  if (format.preset === "sfz") files.push({ name: `${base}/${base}.sfz`, blob: new Blob([sfzText(name, written)], { type: "text/plain" }) });
  if (format.preset === "dspreset") files.push({ name: `${base}/${base}.dspreset`, blob: new Blob([dspresetText(name, written)], { type: "application/xml" }) });
  return files;
}

function chainNote(names: string[], slot: number, rate: number, format: KitFormat) {
  return [
    `${format.label}`,
    "",
    `${names.length} slots of ${slot} samples (${(slot / rate).toFixed(3)} s) each, ${rate} Hz, ${format.bits}-bit.`,
    `Slice the file into ${names.length} equal parts on the device.`,
    "",
    ...names.map((n, i) => `${String(i + 1).padStart(2, "0")}  ${n}`),
    "",
  ].join("\n");
}
