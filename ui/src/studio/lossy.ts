/**
 * Lossy exports: MP3 (LAME, in the page), Opus in Ogg and AAC in M4A (the
 * browser's own encoders through WebCodecs). When the browser has no Opus or
 * AAC encoder, the server's ffmpeg can encode instead (see `serverTranscode`).
 */
import { atom, be32, concatBytes, id3v2, ilst, vorbisComment, ascii8 } from "./tags";
import type { ExportTags } from "./tags";
import { crc32 } from "./encode";
import { resample } from "./stretch";

export type LossyFormat = "mp3" | "opus" | "aac";
export const LOSSY_FORMATS: { id: LossyFormat; label: string; ext: string; mime: string; rates: number[]; bitrates: number[] }[] = [
  { id: "mp3", label: "MP3", ext: ".mp3", mime: "audio/mpeg", rates: [44100, 48000], bitrates: [128, 192, 256, 320] },
  { id: "aac", label: "AAC (M4A)", ext: ".m4a", mime: "audio/mp4", rates: [44100, 48000], bitrates: [128, 192, 256, 320] },
  { id: "opus", label: "Opus (Ogg)", ext: ".opus", mime: "audio/ogg", rates: [48000], bitrates: [64, 96, 128, 160, 256] },
];
export const lossyFormat = (id: LossyFormat) => LOSSY_FORMATS.find((f) => f.id === id)!;

/** The sample rate a lossy format is encoded at, given the bounce rate. */
export function lossyRate(id: LossyFormat, rate: number) {
  const rates = lossyFormat(id).rates;
  return rates.includes(rate) ? rate : rates[rates.length - 1];
}

export function toRate(channels: Float32Array[], from: number, to: number): Float32Array[] {
  if (from === to) return channels;
  const length = Math.max(1, Math.round(((channels[0]?.length ?? 0) * to) / from));
  return channels.map((c) => resample(c, length));
}

const int16 = (x: Float32Array) => {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767)));
  return out;
};

/* ---------------- MP3 ---------------- */

export async function encodeMp3(channels: Float32Array[], rate: number, kbps: number, tags: ExportTags = {}): Promise<Blob> {
  const { Mp3Encoder } = await import("@breezystack/lamejs");
  const stereo = channels.length > 1;
  const enc = new Mp3Encoder(stereo ? 2 : 1, rate, kbps);
  const left = int16(channels[0]);
  const right = stereo ? int16(channels[1]) : undefined;
  const parts: Uint8Array[] = [id3v2(tags)];
  const block = 1152 * 32;
  for (let i = 0; i < left.length; i += block) {
    const out = enc.encodeBuffer(left.subarray(i, i + block), right?.subarray(i, i + block));
    if (out.length) parts.push(out.slice());
    // Let the page breathe on long mixes.
    if ((i / block) % 64 === 63) await new Promise((r) => setTimeout(r));
  }
  parts.push(enc.flush().slice());
  return new Blob(parts as Uint8Array<ArrayBuffer>[], { type: "audio/mpeg" });
}

/* ---------------- WebCodecs ---------------- */

type Chunk = { data: Uint8Array; timestamp: number; duration: number };

const codecFor = (format: "opus" | "aac") => (format === "opus" ? "opus" : "mp4a.40.2");

/** Whether this browser can encode the format itself. */
export async function browserEncodes(format: LossyFormat, rate = 48000, channels = 2, kbps = 192): Promise<boolean> {
  if (format === "mp3") return true;
  const Encoder = (globalThis as { AudioEncoder?: typeof AudioEncoder }).AudioEncoder;
  if (!Encoder) return false;
  try {
    const r = await Encoder.isConfigSupported({ codec: codecFor(format), sampleRate: rate, numberOfChannels: channels, bitrate: kbps * 1000 });
    return !!r.supported;
  } catch {
    return false;
  }
}

async function webCodecs(format: "opus" | "aac", channels: Float32Array[], rate: number, kbps: number) {
  const chunks: Chunk[] = [];
  let description: Uint8Array | null = null;
  let failure: unknown = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ data, timestamp: chunk.timestamp, duration: chunk.duration ?? 0 });
      const d = meta?.decoderConfig?.description;
      if (d && !description) description = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array((d as ArrayBufferView).buffer, (d as ArrayBufferView).byteOffset, (d as ArrayBufferView).byteLength).slice();
    },
    error: (e) => (failure = e),
  });
  encoder.configure({ codec: codecFor(format), sampleRate: rate, numberOfChannels: channels.length, bitrate: kbps * 1000 });
  const frames = channels[0].length;
  const block = 4800;
  for (let i = 0; i < frames; i += block) {
    const n = Math.min(block, frames - i);
    const planar = new Float32Array(n * channels.length);
    channels.forEach((c, k) => planar.set(c.subarray(i, i + n), k * n));
    encoder.encode(new AudioData({ format: "f32-planar", sampleRate: rate, numberOfFrames: n, numberOfChannels: channels.length, timestamp: Math.round((i / rate) * 1e6), data: planar }));
    if (encoder.encodeQueueSize > 32) await new Promise((r) => setTimeout(r, 0));
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
  return { chunks, description: description as Uint8Array | null };
}

/* ---------------- Ogg Opus ---------------- */

const OGG_CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();
export function oggCrc(b: Uint8Array) {
  let c = 0;
  for (let i = 0; i < b.length; i++) c = ((c << 8) ^ OGG_CRC[((c >>> 24) ^ b[i]) & 255]) >>> 0;
  return c >>> 0;
}

/** One Ogg page holding whole packets (each under 255 * 255 bytes). */
export function oggPage(packets: Uint8Array[], granule: number, serial: number, sequence: number, flags: number) {
  const lacing: number[] = [];
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) {
      lacing.push(255);
      n -= 255;
    }
    lacing.push(n);
  }
  const header = new Uint8Array(27 + lacing.length);
  const v = new DataView(header.buffer);
  header.set(ascii8("OggS"));
  header[5] = flags;
  // 64-bit granule position, little endian.
  v.setUint32(6, granule % 2 ** 32, true);
  v.setUint32(10, Math.floor(granule / 2 ** 32), true);
  v.setUint32(14, serial, true);
  v.setUint32(18, sequence, true);
  header[26] = lacing.length;
  header.set(lacing, 27);
  const page = concatBytes([header, ...packets]);
  new DataView(page.buffer).setUint32(22, oggCrc(page), true);
  return page;
}

export function opusHead(channels: number, preSkip: number, inputRate: number) {
  const h = new Uint8Array(19);
  const v = new DataView(h.buffer);
  h.set(ascii8("OpusHead"));
  h[8] = 1;
  h[9] = channels;
  v.setUint16(10, preSkip, true);
  v.setUint32(12, inputRate, true);
  v.setInt16(16, 0, true);
  h[18] = 0;
  return h;
}

export function muxOggOpus(chunks: Chunk[], channels: number, rate: number, tags: ExportTags, preSkip = 312) {
  const serial = crc32(new TextEncoder().encode(String(chunks.length) + rate)) >>> 0;
  const pages: Uint8Array[] = [oggPage([opusHead(channels, preSkip, rate)], 0, serial, 0, 2)];
  pages.push(oggPage([concatBytes([ascii8("OpusTags"), vorbisComment(tags, "Audiotheca Studio", true)])], 0, serial, 1, 0));
  let seq = 2;
  let granule = preSkip;
  let batch: Uint8Array[] = [];
  let size = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    granule += Math.round(((c.duration || 20000) * 48000) / 1e6);
    batch.push(c.data);
    size += c.data.length;
    const last = i === chunks.length - 1;
    if (last || batch.length >= 50 || size > 32000) {
      pages.push(oggPage(batch, granule, serial, seq++, last ? 4 : 0));
      batch = [];
      size = 0;
    }
  }
  return new Blob(pages as Uint8Array<ArrayBuffer>[], { type: "audio/ogg" });
}

/* ---------------- M4A (AAC) ---------------- */

const u16 = (n: number) => new Uint8Array([(n >> 8) & 255, n & 255]);
const zeros = (n: number) => new Uint8Array(n);
const fullAtom = (type: string, version: number, flags: number, ...body: Uint8Array[]) => atom(type, new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...body);

function descriptor(tag: number, body: Uint8Array) {
  // Expandable size, always written as four bytes.
  const n = body.length;
  return concatBytes([new Uint8Array([tag, 0x80 | ((n >> 21) & 127), 0x80 | ((n >> 14) & 127), 0x80 | ((n >> 7) & 127), n & 127]), body]);
}

/** AudioSpecificConfig for AAC-LC when the encoder did not hand one over. */
export function audioSpecificConfig(rate: number, channels: number) {
  const index = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000].indexOf(rate);
  const i = index < 0 ? 4 : index;
  return new Uint8Array([(2 << 3) | (i >> 1), ((i & 1) << 7) | (channels << 3)]);
}

export function muxM4a(chunks: Chunk[], channels: number, rate: number, kbps: number, tags: ExportTags, config?: Uint8Array | null) {
  const asc = config && config.length >= 2 ? config : audioSpecificConfig(rate, channels);
  const samples = chunks.length * 1024;
  const sizes = chunks.map((c) => c.data.length);
  const ftyp = atom("ftyp", ascii8("M4A "), be32(512), ascii8("M4A "), ascii8("isom"), ascii8("iso2"), ascii8("mp41"));
  const esds = fullAtom("esds", 0, 0, descriptor(3, concatBytes([u16(1), new Uint8Array([0]),
    descriptor(4, concatBytes([new Uint8Array([0x40, 0x15, 0, 0, 0]), be32(kbps * 1000), be32(kbps * 1000), descriptor(5, asc)])),
    descriptor(6, new Uint8Array([2]))])));
  const mp4a = atom("mp4a", zeros(6), u16(1), zeros(8), u16(channels), u16(16), zeros(4), u16(rate > 65535 ? 0 : rate), u16(0), esds);
  const build = (offset: number) => {
    const stbl = atom("stbl",
      fullAtom("stsd", 0, 0, be32(1), mp4a),
      fullAtom("stts", 0, 0, be32(1), be32(chunks.length), be32(1024)),
      fullAtom("stsc", 0, 0, be32(1), be32(1), be32(chunks.length || 1), be32(1)),
      fullAtom("stsz", 0, 0, be32(0), be32(chunks.length), ...sizes.map(be32)),
      fullAtom("stco", 0, 0, be32(1), be32(offset)));
    const minf = atom("minf", fullAtom("smhd", 0, 0, zeros(4)), atom("dinf", fullAtom("dref", 0, 0, be32(1), fullAtom("url ", 0, 1))), stbl);
    const mdia = atom("mdia",
      fullAtom("mdhd", 0, 0, zeros(8), be32(rate), be32(samples), u16(0x55c4), u16(0)),
      fullAtom("hdlr", 0, 0, zeros(4), ascii8("soun"), zeros(12), ascii8("Sound\0")),
      minf);
    const matrix = concatBytes([be32(0x10000), zeros(12), be32(0x10000), zeros(12), be32(0x40000000)]);
    const durationMs = Math.round((samples / rate) * 1000);
    const trak = atom("trak", fullAtom("tkhd", 0, 7, zeros(8), be32(1), zeros(4), be32(durationMs), zeros(8), u16(0), u16(0), u16(0x0100), u16(0), matrix, zeros(8)), mdia);
    const mvhd = fullAtom("mvhd", 0, 0, zeros(8), be32(1000), be32(durationMs), be32(0x10000), u16(0x0100), zeros(10), matrix, zeros(24), be32(2));
    const meta = fullAtom("meta", 0, 0, fullAtom("hdlr", 0, 0, zeros(4), ascii8("mdir"), ascii8("appl"), zeros(9)), ilst(tags));
    return atom("moov", mvhd, trak, atom("udta", meta));
  };
  // The sample table points into mdat, which follows moov, so moov is built twice.
  const first = build(0);
  const moov = build(ftyp.length + first.length + 8);
  const payload = concatBytes(chunks.map((c) => c.data));
  const mdat = concatBytes([be32(payload.length + 8), ascii8("mdat"), payload]);
  return new Blob([ftyp, moov, mdat] as Uint8Array<ArrayBuffer>[], { type: "audio/mp4" });
}

/* ---------------- Server fallback ---------------- */

/** Encodes a WAV on the server with ffmpeg. Rejects when the server has no ffmpeg. */
export async function serverTranscode(wav: Blob, format: LossyFormat, kbps: number, tags: ExportTags): Promise<Blob> {
  const { cover: _cover, chapters: _chapters, replayGain, ...text } = tags;
  void _cover;
  void _chapters;
  const meta: Record<string, string> = Object.fromEntries(Object.entries(text).filter(([, v]) => typeof v === "string" && v.trim()) as [string, string][]);
  if (replayGain) {
    meta.replaygain_track_gain = replayGain.gainDb.toFixed(2) + " dB";
    meta.replaygain_track_peak = replayGain.peak.toFixed(6);
  }
  const query = new URLSearchParams({ format, bitrate: String(kbps), tags: JSON.stringify(meta) });
  const response = await fetch("/api/studio/transcode?" + query.toString(), { method: "POST", body: wav, credentials: "include", headers: { "Content-Type": "audio/wav" } });
  if (!response.ok) {
    let detail = "HTTP " + response.status;
    try {
      detail = ((await response.json()) as { detail?: string }).detail ?? detail;
    } catch {
      /* not JSON */
    }
    throw new Error(detail);
  }
  return new Blob([await response.arrayBuffer()], { type: lossyFormat(format).mime });
}

/**
 * Encodes float audio to a lossy format at the format's rate. `wav` builds a
 * WAV for the server fallback only when it is needed.
 */
export async function encodeLossy(
  format: LossyFormat,
  channels: Float32Array[],
  rate: number,
  kbps: number,
  tags: ExportTags,
  wav: (channels: Float32Array[], rate: number) => Blob,
): Promise<{ blob: Blob; via: "browser" | "server" }> {
  const target = lossyRate(format, rate);
  const audio = toRate(channels, rate, target);
  if (format === "mp3") return { blob: await encodeMp3(audio, target, kbps, tags), via: "browser" };
  if (await browserEncodes(format, target, audio.length, kbps)) {
    const { chunks, description } = await webCodecs(format, audio, target, kbps);
    if (format === "opus") {
      const preSkip = description && description.length >= 12 && String.fromCharCode(...description.subarray(0, 8)) === "OpusHead" ? description[10] | (description[11] << 8) : 312;
      return { blob: muxOggOpus(chunks, audio.length, target, tags, preSkip), via: "browser" };
    }
    return { blob: muxM4a(chunks, audio.length, target, kbps, tags, description), via: "browser" };
  }
  try {
    return { blob: await serverTranscode(wav(audio, target), format, kbps, tags), via: "server" };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(`This browser has no ${lossyFormat(format).label} encoder, and the server could not encode it either (${why}). MP3 works everywhere.`);
  }
}
