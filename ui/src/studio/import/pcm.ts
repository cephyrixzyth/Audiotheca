/** Wraps raw PCM (as stored inside AAF and OMF files) in a WAV header so browsers can decode it. */
export function wavFromPcm(pcm: Uint8Array, rate: number, channels: number, bits: number, bigEndian = false): Blob {
  const bytes = bits / 8;
  let data = pcm;
  if (bigEndian && bytes > 1) {
    data = new Uint8Array(pcm.length - (pcm.length % bytes));
    for (let i = 0; i < data.length; i += bytes) for (let k = 0; k < bytes; k++) data[i + k] = pcm[i + bytes - 1 - k];
  }
  if (bits === 8 && bigEndian) {
    // AIFF 8-bit is signed; WAV 8-bit is unsigned.
    data = pcm.map((v) => (v + 128) & 0xff);
  }
  const header = new DataView(new ArrayBuffer(44));
  const text = (o: number, s: string) => [...s].forEach((c, i) => header.setUint8(o + i, c.charCodeAt(0)));
  text(0, "RIFF");
  header.setUint32(4, 36 + data.length, true);
  text(8, "WAVE");
  text(12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * channels * bytes, true);
  header.setUint16(32, channels * bytes, true);
  header.setUint16(34, bits, true);
  text(36, "data");
  header.setUint32(40, data.length, true);
  return new Blob([header.buffer, data as BlobPart], { type: "audio/wav" });
}

/** Reads the format from a WAV "fmt " chunk or an AIFF "COMM" chunk found anywhere in `b`. */
export function formatFromSummary(b: Uint8Array): { rate: number; channels: number; bits: number; bigEndian: boolean } | undefined {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const find = (tag: string) => {
    outer: for (let i = 0; i + 4 <= b.length; i++) {
      for (let k = 0; k < 4; k++) if (b[i + k] !== tag.charCodeAt(k)) continue outer;
      return i;
    }
    return -1;
  };
  const fmt = find("fmt ");
  if (fmt >= 0 && fmt + 24 <= b.length) return { channels: v.getUint16(fmt + 10, true), rate: v.getUint32(fmt + 12, true), bits: v.getUint16(fmt + 22, true), bigEndian: false };
  const comm = find("COMM");
  if (comm >= 0 && comm + 26 <= b.length) {
    // 80-bit extended float sample rate
    const exp = v.getUint16(comm + 16, false) & 0x7fff;
    const mant = v.getUint32(comm + 18, false);
    const rate = Math.round(mant * 2 ** (exp - 16383 - 31));
    return { channels: v.getUint16(comm + 8, false), bits: v.getUint16(comm + 14, false), rate, bigEndian: true };
  }
  return undefined;
}

export function startsWith(b: Uint8Array, s: string) {
  return s.split("").every((c, i) => b[i] === c.charCodeAt(0));
}
