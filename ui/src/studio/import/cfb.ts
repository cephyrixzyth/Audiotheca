/** Compound File Binary (structured storage) reader, the container AAF files use. */

export type CfbEntry = {
  name: string;
  type: number;
  clsid: string;
  children: CfbEntry[];
  size: number;
  read: () => Uint8Array;
  get(name: string): CfbEntry | undefined;
};

const FREE = 0xffffffff,
  END = 0xfffffffe;

function guid(b: Uint8Array) {
  const h = (i: number, n: number, le: boolean) => {
    const s = Array.from(b.subarray(i, i + n));
    return (le ? s.reverse() : s).map((x) => x.toString(16).padStart(2, "0")).join("");
  };
  return `${h(0, 4, true)}-${h(4, 2, true)}-${h(6, 2, true)}-${h(8, 2, false)}-${h(10, 6, false)}`;
}

export function isCfb(b: Uint8Array) {
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  return b.length > 512 && sig.every((v, i) => b[i] === v);
}

export function readCfb(bytes: Uint8Array): CfbEntry {
  if (!isCfb(bytes)) throw new Error("This is not a structured storage (AAF) file.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (o: number) => view.getUint32(o, true);
  const sectorSize = 1 << view.getUint16(0x1e, true);
  const miniSize = 1 << view.getUint16(0x20, true);
  const miniCutoff = u32(0x38);
  const sector = (n: number) => bytes.subarray((n + 1) * sectorSize, (n + 2) * sectorSize);
  // DIFAT: 109 entries in the header, then chained DIFAT sectors.
  const difat: number[] = [];
  for (let i = 0; i < 109; i++) difat.push(u32(0x4c + i * 4));
  let next = u32(0x44);
  // A damaged file can chain DIFAT sectors in a loop; visit each sector once.
  const visited = new Set<number>();
  while (next !== END && next !== FREE && !visited.has(next) && (next + 2) * sectorSize <= bytes.length) {
    visited.add(next);
    const s = sector(next);
    const sv = new DataView(s.buffer, s.byteOffset, s.byteLength);
    for (let i = 0; i < sectorSize / 4 - 1; i++) difat.push(sv.getUint32(i * 4, true));
    next = sv.getUint32(sectorSize - 4, true);
  }
  const fat: number[] = [];
  for (const d of difat) {
    if (d === FREE || d === END) continue;
    const s = sector(d);
    const sv = new DataView(s.buffer, s.byteOffset, s.byteLength);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(sv.getUint32(i * 4, true));
  }
  const chain = (start: number, table: number[]) => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let n = start; n !== END && n !== FREE && n < table.length && !seen.has(n); n = table[n]) {
      seen.add(n);
      out.push(n);
    }
    return out;
  };
  const readChain = (start: number, size: number) => {
    const out = new Uint8Array(size);
    let at = 0;
    for (const n of chain(start, fat)) {
      if (at >= size) break;
      const s = sector(n).subarray(0, Math.min(sectorSize, size - at));
      out.set(s, at);
      at += s.length;
    }
    return out;
  };
  const dirBytes = (() => {
    const parts = chain(u32(0x30), fat).map(sector);
    const out = new Uint8Array(parts.length * sectorSize);
    parts.forEach((p, i) => out.set(p, i * sectorSize));
    return out;
  })();
  const dv = new DataView(dirBytes.buffer);
  const count = dirBytes.length / 128;
  const miniFat: number[] = [];
  {
    const mf = readChain(u32(0x3c), u32(0x40) * sectorSize);
    const mv = new DataView(mf.buffer);
    for (let i = 0; i < mf.length / 4; i++) miniFat.push(mv.getUint32(i * 4, true));
  }
  const rootStart = dv.getUint32(116, true),
    rootSize = Number(dv.getBigUint64(120, true));
  let miniStream: Uint8Array | undefined;
  const readMini = (start: number, size: number) => {
    miniStream ??= readChain(rootStart, rootSize);
    const out = new Uint8Array(size);
    let at = 0;
    for (const n of chain(start, miniFat)) {
      if (at >= size) break;
      const s = miniStream.subarray(n * miniSize, Math.min(n * miniSize + miniSize, n * miniSize + size - at));
      out.set(s, at);
      at += s.length;
    }
    return out;
  };
  const decoder = new TextDecoder("utf-16le");
  const entries: CfbEntry[] = [];
  const links: { left: number; right: number; child: number }[] = [];
  for (let i = 0; i < count; i++) {
    const o = i * 128;
    const nameLen = dv.getUint16(o + 64, true);
    const type = dirBytes[o + 66];
    const start = dv.getUint32(o + 116, true);
    const size = Number(view.getUint16(0x1a, true) === 3 ? dv.getUint32(o + 120, true) : dv.getBigUint64(o + 120, true));
    const entry: CfbEntry = {
      name: decoder.decode(dirBytes.subarray(o, o + Math.max(0, nameLen - 2))),
      type,
      clsid: guid(dirBytes.subarray(o + 80, o + 96)),
      children: [],
      size,
      read: () => (type === 2 ? (size < miniCutoff ? readMini(start, size) : readChain(start, size)) : new Uint8Array(0)),
      get(name) {
        return this.children.find((c) => c.name === name);
      },
    };
    entries.push(entry);
    links.push({ left: dv.getInt32(o + 68, true), right: dv.getInt32(o + 72, true), child: dv.getInt32(o + 76, true) });
  }
  // Children of a storage form a red-black tree rooted at its child id.
  const collect = (id: number, into: CfbEntry[], guard: Set<number>) => {
    if (id < 0 || id >= entries.length || guard.has(id)) return;
    guard.add(id);
    collect(links[id].left, into, guard);
    into.push(entries[id]);
    collect(links[id].right, into, guard);
  };
  entries.forEach((e, i) => {
    if (e.type === 1 || e.type === 5) collect(links[i].child, e.children, new Set());
  });
  return entries[0];
}
