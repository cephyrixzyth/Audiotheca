/** Reading the containers project files come in: ZIP, gzip and zlib streams. */

export type ZipEntry = { name: string; size: number; read: () => Promise<Uint8Array> };

async function inflate(data: Uint8Array, format: "deflate-raw" | "deflate" | "gzip"): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export const gunzip = (data: Uint8Array) => inflate(data, "gzip");
export const unzlib = (data: Uint8Array) => inflate(data, "deflate");
export const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
export const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

/** Lists a ZIP archive from its central directory. Entries are read (and inflated) on demand. */
export function readZip(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error("This is not a ZIP archive.");
  let count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  // ZIP64: the real values are in the ZIP64 end record.
  if (at === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc >= 0 && view.getUint32(loc, true) === 0x07064b50) {
      const rec = Number(view.getBigUint64(loc + 8, true));
      count = Number(view.getBigUint64(rec + 32, true));
      at = Number(view.getBigUint64(rec + 48, true));
    }
  }
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count && at + 46 <= bytes.length; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const method = view.getUint16(at + 10, true);
    let packed = view.getUint32(at + 20, true);
    let size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true),
      extraLen = view.getUint16(at + 30, true),
      commentLen = view.getUint16(at + 32, true);
    let local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    // ZIP64 extra field
    let e = at + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = view.getUint16(e, true),
        len = view.getUint16(e + 2, true);
      if (id === 1) {
        let p = e + 4;
        if (size === 0xffffffff) (size = Number(view.getBigUint64(p, true))), (p += 8);
        if (packed === 0xffffffff) (packed = Number(view.getBigUint64(p, true))), (p += 8);
        if (local === 0xffffffff) local = Number(view.getBigUint64(p, true));
      }
      e += 4 + len;
    }
    at = extraEnd + commentLen;
    if (name.endsWith("/")) continue;
    entries.push({
      name,
      size,
      read: async () => {
        if (view.getUint32(local, true) !== 0x04034b50) throw new Error("Damaged ZIP entry " + name);
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const raw = bytes.subarray(start, start + packed);
        if (method === 0) return raw;
        if (method === 8) return inflate(raw, "deflate-raw");
        throw new Error(name + " uses an unsupported compression method.");
      },
    });
  }
  return entries;
}

export async function readText(bytes: Uint8Array): Promise<string> {
  if (isGzip(bytes)) bytes = await gunzip(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  return new TextDecoder().decode(bytes);
}
