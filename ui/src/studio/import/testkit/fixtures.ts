/** Writers for small test projects (structured storage AAF and Bento OMF). Used only by tests. */

const te = new TextEncoder();
export const utf16z = (s: string) => {
  const b = new Uint8Array((s.length + 1) * 2);
  for (let i = 0; i < s.length; i++) (b[i * 2] = s.charCodeAt(i) & 0xff), (b[i * 2 + 1] = s.charCodeAt(i) >> 8);
  return b;
};
export const u16 = (n: number) => new Uint8Array(new Uint16Array([n]).buffer);
export const u32 = (n: number) => new Uint8Array(new Uint32Array([n]).buffer);
export const i64 = (n: number) => new Uint8Array(new BigInt64Array([BigInt(n)]).buffer);
export const rational = (num: number, den: number) => new Uint8Array(new Int32Array([num, den]).buffer);
export function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, at), (at += p.length);
  return out;
}
function guidBytes(g: string) {
  const h = g.replace(/-/g, "");
  const b = Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
  return concat([b.subarray(0, 4).reverse(), b.subarray(4, 6).reverse(), b.subarray(6, 8).reverse(), b.subarray(8)]);
}

/* ---------------- Compound file writer ---------------- */
export type CfbNode = { name: string; clsid?: string; children?: CfbNode[]; data?: Uint8Array };

export function writeCfb(root: CfbNode): Uint8Array {
  const S = 512;
  type Flat = { node: CfbNode; type: number; child: number; right: number; start: number; size: number };
  const flat: Flat[] = [];
  const add = (n: CfbNode, type: number): number => {
    const id = flat.length;
    flat.push({ node: n, type, child: -1, right: -1, start: 0xfffffffe, size: n.data?.length ?? 0 });
    let prev = -1;
    for (const c of n.children ?? []) {
      const cid = add(c, c.data ? 2 : 1);
      if (prev < 0) flat[id].child = cid;
      else flat[prev].right = cid;
      prev = cid;
    }
    return id;
  };
  add(root, 5);
  const dirSectors = Math.ceil((flat.length * 128) / S);
  const dataSectors = flat.reduce((n, f) => n + Math.ceil(f.size / S), 0);
  let fatSectors = 1;
  while (fatSectors * (S / 4) < fatSectors + dirSectors + dataSectors) fatSectors++;
  const total = fatSectors + dirSectors + dataSectors;
  const fat = new Uint32Array(fatSectors * (S / 4)).fill(0xffffffff);
  for (let i = 0; i < fatSectors; i++) fat[i] = 0xfffffffd;
  const chain = (start: number, n: number) => {
    for (let i = 0; i < n; i++) fat[start + i] = i === n - 1 ? 0xfffffffe : start + i + 1;
  };
  chain(fatSectors, dirSectors);
  let next = fatSectors + dirSectors;
  for (const f of flat) {
    const n = Math.ceil(f.size / S);
    if (!n) continue;
    f.start = next;
    chain(next, n);
    next += n;
  }
  const out = new Uint8Array((total + 1) * S);
  const v = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  v.setUint16(0x18, 0x3e, true);
  v.setUint16(0x1a, 3, true);
  v.setUint16(0x1c, 0xfffe, true);
  v.setUint16(0x1e, 9, true);
  v.setUint16(0x20, 6, true);
  v.setUint32(0x2c, fatSectors, true);
  v.setUint32(0x30, fatSectors, true);
  v.setUint32(0x38, 0, true); // no mini stream: every stream uses full sectors
  v.setUint32(0x3c, 0xfffffffe, true);
  v.setUint32(0x44, 0xfffffffe, true);
  for (let i = 0; i < 109; i++) v.setUint32(0x4c + i * 4, i < fatSectors ? i : 0xffffffff, true);
  out.set(new Uint8Array(fat.buffer), S);
  const dir = (fatSectors + 1) * S;
  flat.forEach((f, i) => {
    const o = dir + i * 128;
    const name = utf16z(f.node.name);
    out.set(name, o);
    v.setUint16(o + 64, name.length, true);
    out[o + 66] = f.type;
    out[o + 67] = 1;
    v.setInt32(o + 68, -1, true);
    v.setInt32(o + 72, f.right, true);
    v.setInt32(o + 76, f.child, true);
    if (f.node.clsid) out.set(guidBytes(f.node.clsid), o + 80);
    v.setUint32(o + 116, f.start, true);
    v.setUint32(o + 120, f.size, true);
    if (f.size) out.set(f.node.data!, (f.start + 1) * S);
  });
  for (let i = flat.length; i < dirSectors * 4; i++) {
    v.setInt32(dir + i * 128 + 68, -1, true);
    v.setInt32(dir + i * 128 + 72, -1, true);
    v.setInt32(dir + i * 128 + 76, -1, true);
  }
  return out;
}

/* ---------------- AAF object helpers ---------------- */
export type AafObj = { cls?: number; props: [number, number, Uint8Array][]; nodes: CfbNode[] };
const classId = (c: number) => `0d010101-0101-${c.toString(16).padStart(2, "0")}00-060e-2b3402060101`;
function propsStream(o: AafObj): CfbNode {
  const head = concat([new Uint8Array([0x4c, 0x20]), u16(o.props.length), ...o.props.map(([pid, form, d]) => concat([u16(pid), u16(form), u16(d.length)]))]);
  return { name: "properties", data: concat([head, ...o.props.map((p) => p[2])]) };
}
export function aafNode(name: string, o: AafObj): CfbNode {
  return { name, clsid: o.cls !== undefined ? classId(o.cls) : undefined, children: [propsStream(o), ...o.nodes] };
}
export const obj = (cls: number | undefined, ...props: [number, number, Uint8Array][]): AafObj => ({ cls, props, nodes: [] });
export function strongRef(parent: AafObj, pid: number, name: string, child: AafObj) {
  parent.props.push([pid, 0x22, utf16z(name)]);
  parent.nodes.push(aafNode(name, child));
}
export function vectorRef(parent: AafObj, pid: number, name: string, items: AafObj[], set = false) {
  parent.props.push([pid, set ? 0x3a : 0x32, utf16z(name)]);
  const head = concat([u32(items.length), u32(items.length), u32(0xffffffff)]);
  const index = set ? concat([head, u16(0x4401), new Uint8Array([32]), ...items.map((_, i) => concat([u32(i), u32(1), new Uint8Array(32).fill(i + 1)]))]) : concat([head, ...items.map((_, i) => u32(i))]);
  parent.nodes.push({ name: name + " index", data: index });
  items.forEach((it, i) => parent.nodes.push(aafNode(`${name}{${i.toString(16)}}`, it)));
}
export const mobId = (n: number) => {
  const b = new Uint8Array(32);
  b.fill(n, 16);
  b[0] = 6;
  return b;
};
export const soundDef = () => concat([u16(0), u16(0x0001), new Uint8Array([16]), guidBytes("01030202-0200-0000-060e-2b3404010101")]);

/* ---------------- Bento (OMF) writer ---------------- */
export function writeBento(objects: { id: number; props: { prop: number; type: number; value: Uint8Array }[] }[]): Uint8Array {
  const values: Uint8Array[] = [];
  let at = 0;
  const toc: Uint8Array[] = [];
  for (const o of objects) {
    toc.push(new Uint8Array([1]), u32(o.id));
    for (const p of o.props) {
      toc.push(new Uint8Array([2]), u32(p.prop), new Uint8Array([3]), u32(p.type), new Uint8Array([5]), u32(at), u32(p.value.length));
      values.push(p.value);
      at += p.value.length;
    }
  }
  const body = concat(values);
  const tocBytes = concat(toc);
  const label = concat([new Uint8Array([0xa4, 0x43, 0x4d, 0xa5, 0x48, 0x64, 0x72, 0xd7]), u16(0), u16(64), u16(1), u16(0), u32(body.length), u32(tocBytes.length)]);
  return concat([body, tocBytes, label]);
}
export const ascii = (s: string) => concat([te.encode(s), new Uint8Array([0])]);
