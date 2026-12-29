/** Audio file writers for bounces: WAV (16/24-bit PCM, 32-bit float), FLAC and a stored ZIP for stems. */

export type BitDepth = 16 | 24 | 32;

/** Triangular dither for 16-bit output, seeded so renders are repeatable. */
function ditherSource(seed = 1) {
  let s = seed;
  const next = () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  return () => next() - next();
}

/** Float samples to integers, with optional TPDF dither. */
export function quantize(x: number, bits: 16 | 24, dither?: () => number) {
  const max = bits === 16 ? 32767 : 8388607;
  const v = x * (max + (x < 0 ? 1 : 0)) + (dither ? dither() : 0);
  return Math.max(-max - 1, Math.min(max, Math.round(v)));
}

/**
 * WAV writer. More than two channels (or an explicit `channelMask`) writes
 * WAVE_FORMAT_EXTENSIBLE so players know which speaker each channel feeds.
 */
export function encodeWav(channels: Float32Array[], sampleRate: number, bits: BitDepth = 16, dither = false, channelMask?: number): Blob {
  const n = channels[0]?.length ?? 0;
  const ch = channels.length;
  const bytes = bits / 8;
  const float = bits === 32;
  const extensible = channelMask !== undefined || ch > 2;
  const fmtSize = extensible ? 40 : float ? 18 : 16;
  const factSize = float ? 12 : 0;
  const header = 12 + 8 + fmtSize + factSize + 8;
  const buffer = new ArrayBuffer(header + n * ch * bytes);
  const view = new DataView(buffer);
  const tag = (at: number, text: string) => {
    for (let j = 0; j < text.length; j++) view.setUint8(at + j, text.charCodeAt(j));
  };
  tag(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, fmtSize, true);
  view.setUint16(20, extensible ? 0xfffe : float ? 3 : 1, true);
  view.setUint16(22, ch, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * ch * bytes, true);
  view.setUint16(32, ch * bytes, true);
  view.setUint16(34, bits, true);
  let at = 36;
  if (extensible) {
    view.setUint16(36, 22, true);
    view.setUint16(38, bits, true);
    view.setUint32(40, channelMask ?? 0, true);
    // KSDATAFORMAT_SUBTYPE_PCM or _IEEE_FLOAT: {0000000x-0000-0010-8000-00aa00389b71}
    const guid = [float ? 3 : 1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];
    guid.forEach((b, i) => view.setUint8(44 + i, b));
    at = 60;
  } else if (float) {
    view.setUint16(36, 0, true);
    at = 38;
  }
  if (float) {
    tag(at, "fact");
    view.setUint32(at + 4, 4, true);
    view.setUint32(at + 8, n, true);
    at += 12;
  }
  tag(at, "data");
  view.setUint32(at + 4, n * ch * bytes, true);
  let o = at + 8;
  const d = dither && bits === 16 ? ditherSource() : undefined;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      const x = channels[c][i];
      if (float) view.setFloat32(o, x, true);
      else if (bits === 16) view.setInt16(o, quantize(Math.max(-1, Math.min(1, x)), 16, d), true);
      else {
        const v = quantize(Math.max(-1, Math.min(1, x)), 24);
        view.setUint8(o, v & 0xff);
        view.setUint8(o + 1, (v >> 8) & 0xff);
        view.setUint8(o + 2, (v >> 16) & 0xff);
      }
      o += bytes;
    }
  return new Blob([buffer], { type: "audio/wav" });
}

/* ---------------- FLAC ---------------- */

class BitWriter {
  bytes: Uint8Array;
  length = 0;
  private acc = 0;
  private bits = 0;
  constructor(size = 1 << 16) {
    this.bytes = new Uint8Array(size);
  }
  private grow() {
    const next = new Uint8Array(this.bytes.length * 2);
    next.set(this.bytes);
    this.bytes = next;
  }
  private byte(b: number) {
    if (this.length >= this.bytes.length) this.grow();
    this.bytes[this.length++] = b;
  }
  /** Writes the low `n` bits of `value` (n ≤ 32). */
  write(value: number, n: number) {
    while (n > 0) {
      const take = Math.min(n, 8 - this.bits);
      const shift = n - take;
      const chunk = Math.floor(value / 2 ** shift) & ((1 << take) - 1);
      this.acc = (this.acc << take) | chunk;
      this.bits += take;
      n -= take;
      if (this.bits === 8) {
        this.byte(this.acc);
        this.acc = 0;
        this.bits = 0;
      }
    }
  }
  unary(zeros: number) {
    while (zeros >= 24) {
      this.write(0, 24);
      zeros -= 24;
    }
    this.write(1, zeros + 1);
  }
  align() {
    if (this.bits) this.write(0, 8 - this.bits);
  }
  get aligned() {
    return this.bits === 0;
  }
}

const CRC8 = (() => {
  const t = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
    t[i] = c;
  }
  return t;
})();
const CRC16 = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let j = 0; j < 8; j++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff;
    t[i] = c;
  }
  return t;
})();
function crc8(b: Uint8Array, from: number, to: number) {
  let c = 0;
  for (let i = from; i < to; i++) c = CRC8[c ^ b[i]];
  return c;
}
function crc16(b: Uint8Array, from: number, to: number) {
  let c = 0;
  for (let i = from; i < to; i++) c = ((c << 8) & 0xffff) ^ CRC16[(c >> 8) ^ b[i]];
  return c;
}

function utf8Number(w: BitWriter, n: number) {
  if (n < 0x80) return w.write(n, 8);
  const count = n < 0x800 ? 2 : n < 0x10000 ? 3 : n < 0x200000 ? 4 : n < 0x4000000 ? 5 : 6;
  const tail: number[] = [];
  let v = n;
  for (let i = 1; i < count; i++) {
    tail.unshift(0x80 | (v & 0x3f));
    v = Math.floor(v / 64);
  }
  w.write(((0xff << (8 - count)) & 0xff) | v, 8);
  for (const b of tail) w.write(b, 8);
}

function zigzag(x: number) {
  return x >= 0 ? x * 2 : -x * 2 - 1;
}

/** Residual of fixed predictor `order`. */
function residual(x: Int32Array, order: number): Int32Array {
  const n = x.length;
  const r = new Int32Array(n - order);
  for (let i = order; i < n; i++) {
    let p = 0;
    switch (order) {
      case 1: p = x[i - 1]; break;
      case 2: p = 2 * x[i - 1] - x[i - 2]; break;
      case 3: p = 3 * x[i - 1] - 3 * x[i - 2] + x[i - 3]; break;
      case 4: p = 4 * x[i - 1] - 6 * x[i - 2] + 4 * x[i - 3] - x[i - 4]; break;
    }
    r[i - order] = x[i] - p;
  }
  return r;
}

function riceParam(r: Int32Array, from: number, to: number) {
  let sum = 0;
  for (let i = from; i < to; i++) sum += zigzag(r[i]);
  const mean = sum / Math.max(1, to - from);
  let k = 0;
  while (k < 30 && 2 ** (k + 1) <= mean) k++;
  return k;
}

function riceCost(r: Int32Array, k: number) {
  let bits = 0;
  for (let i = 0; i < r.length; i++) bits += Math.floor(zigzag(r[i]) / 2 ** k) + 1 + k;
  return bits;
}

function writeSubframe(w: BitWriter, x: Int32Array, bps: number) {
  // Pick the cheapest of the fixed predictors (orders 0-4).
  let best = 0,
    bestCost = Infinity,
    bestRes = x,
    bestK = 0;
  for (let order = 0; order <= Math.min(4, x.length - 1); order++) {
    const r = order ? residual(x, order) : x;
    const k = riceParam(r, 0, r.length);
    const cost = riceCost(r, k) + order * bps;
    if (cost < bestCost) {
      best = order;
      bestCost = cost;
      bestRes = r;
      bestK = k;
    }
  }
  if (bestCost >= x.length * bps) {
    // Verbatim.
    w.write(0, 1);
    w.write(0b000001, 6);
    w.write(0, 1);
    for (let i = 0; i < x.length; i++) w.write(x[i] < 0 ? x[i] + 2 ** bps : x[i], bps);
    return;
  }
  w.write(0, 1);
  w.write(0b001000 | best, 6);
  w.write(0, 1);
  for (let i = 0; i < best; i++) w.write(x[i] < 0 ? x[i] + 2 ** bps : x[i], bps);
  const wide = bestK > 14;
  w.write(wide ? 1 : 0, 2); // RICE or RICE2
  w.write(0, 4); // partition order 0
  w.write(bestK, wide ? 5 : 4);
  for (let i = 0; i < bestRes.length; i++) {
    const u = zigzag(bestRes[i]);
    const q = Math.floor(u / 2 ** bestK);
    w.unary(q);
    if (bestK) w.write(u % 2 ** bestK, bestK);
  }
}

export function encodeFlac(channels: Float32Array[], sampleRate: number, bits: 16 | 24 = 16, dither = false): Blob {
  const ch = channels.length;
  const n = channels[0]?.length ?? 0;
  const block = 4096;
  const ints = channels.map((data) => {
    const d = dither && bits === 16 ? ditherSource(7) : undefined;
    const out = new Int32Array(n);
    for (let i = 0; i < n; i++) out[i] = quantize(Math.max(-1, Math.min(1, data[i])), bits, d);
    return out;
  });
  const w = new BitWriter(Math.max(1 << 16, n * ch * (bits / 8)));
  w.write(0x664c6143, 32); // "fLaC"
  // STREAMINFO, last metadata block.
  w.write(1, 1);
  w.write(0, 7);
  w.write(34, 24);
  w.write(Math.min(block, Math.max(16, n)), 16);
  w.write(Math.min(block, Math.max(16, n)), 16);
  w.write(0, 24);
  w.write(0, 24);
  w.write(sampleRate, 20);
  w.write(ch - 1, 3);
  w.write(bits - 1, 5);
  w.write(Math.floor(n / 2 ** 32), 4);
  w.write(n >>> 0, 32);
  for (let i = 0; i < 16; i++) w.write(0, 8); // MD5 unknown
  const rateCode = ({ 44100: 9, 48000: 10, 96000: 11, 88200: 0, 192000: 0 } as Record<number, number>)[sampleRate] ?? 0;
  const sizeCode = bits === 16 ? 4 : 6;
  for (let frame = 0, at = 0; at < n; frame++, at += block) {
    const len = Math.min(block, n - at);
    const start = w.length;
    w.write(0b11111111111110, 14);
    w.write(0, 1);
    w.write(0, 1); // fixed block size
    w.write(len === block ? 0b1100 : 0b0111, 4);
    w.write(rateCode, 4);
    w.write(ch - 1, 4); // independent channels
    w.write(sizeCode, 3);
    w.write(0, 1);
    utf8Number(w, frame);
    if (len !== block) w.write(len - 1, 16);
    w.write(crc8(w.bytes, start, w.length), 8);
    for (let c = 0; c < ch; c++) writeSubframe(w, ints[c].subarray(at, at + len), bits);
    w.align();
    w.write(crc16(w.bytes, start, w.length), 16);
  }
  return new Blob([w.bytes.slice(0, w.length)], { type: "audio/flac" });
}

/* ---------------- ZIP (stored) ---------------- */

const CRC32 = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
export function crc32(b: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC32[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export async function zipFiles(files: { name: string; blob: Blob }[]): Promise<Blob> {
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer()) as Uint8Array<ArrayBuffer>;
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    const entry = new Uint8Array(46 + name.length);
    entry.set(new Uint8Array(c.buffer));
    entry.set(name, 46);
    central.push(entry);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
}
