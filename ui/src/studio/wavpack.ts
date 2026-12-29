/** Lossless WavPack (.wv) export through libwavpack compiled to WebAssembly, with APEv2 tags. */
import type { ExportTags } from "./tags";

export async function encodeWavpack(channels: Float32Array[], rate: number, bits: 16 | 24 | 32, tags: ExportTags = {}): Promise<Uint8Array<ArrayBuffer>> {
  const { default: wavpack } = await import("@audio/encode-wavpack");
  const meta = {
    ...(tags.title ? { title: tags.title } : {}),
    ...(tags.artist ? { artist: tags.artist } : {}),
    ...(tags.album ? { album: tags.album } : {}),
    ...(tags.albumArtist ? { albumartist: tags.albumArtist } : {}),
    ...(tags.composer ? { composer: tags.composer } : {}),
    ...(tags.genre ? { genre: tags.genre } : {}),
    ...(tags.year ? { year: tags.year } : {}),
    ...(tags.track ? { track: tags.track } : {}),
    ...(tags.comment ? { comment: tags.comment } : {}),
    ...(tags.copyright ? { copyright: tags.copyright } : {}),
    ...(tags.isrc ? { isrc: tags.isrc } : {}),
    ...(tags.cover ? { pictures: [{ mime: tags.cover.mime, description: "Cover", data: tags.cover.bytes }] } : {}),
  };
  const enc = await wavpack({ sampleRate: rate, channels: channels.length, bitDepth: bits === 32 ? "float" : bits, highQuality: true, ...(Object.keys(meta).length ? { meta } : {}) });
  // Feed in slices so a long bounce does not need one huge copy inside the encoder.
  const parts: Uint8Array[] = [];
  const step = rate * 10;
  for (let at = 0; at < (channels[0]?.length ?? 0); at += step) parts.push(enc.encode(channels.map((c) => c.subarray(at, at + step))));
  parts.push(enc.flush());
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
