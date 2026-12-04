/** A small, forgiving XML reader for project files (no DTDs, no namespaces processing). */
export type XmlNode = { name: string; attrs: Record<string, string>; children: XmlNode[]; text: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function decodeEntities(s: string) {
  return s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

export function parseXml(src: string): XmlNode {
  const root: XmlNode = { name: "#document", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let i = 0;
  const attrRe = /([^\s=/>]+)\s*(?:=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/y;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i) stack[stack.length - 1].text += decodeEntities(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt + 9);
      stack[stack.length - 1].text += src.slice(lt + 9, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src[lt + 1] === "?" || src[lt + 1] === "!") {
      const end = src.indexOf(">", lt);
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    if (src[lt + 1] === "/") {
      const end = src.indexOf(">", lt);
      const name = src.slice(lt + 2, end).trim();
      // Close up to the matching element; tolerate stray closers.
      for (let k = stack.length - 1; k > 0; k--)
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    let j = lt + 1;
    while (j < src.length && !/[\s/>]/.test(src[j])) j++;
    const node: XmlNode = { name: src.slice(lt + 1, j), attrs: {}, children: [], text: "" };
    for (;;) {
      while (j < src.length && /\s/.test(src[j])) j++;
      if (j >= src.length || src[j] === ">" || src[j] === "/") break;
      attrRe.lastIndex = j;
      const m = attrRe.exec(src);
      if (!m) {
        j++;
        continue;
      }
      node.attrs[m[1]] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? "");
      j = attrRe.lastIndex;
    }
    const selfClosing = src[j] === "/";
    const end = src.indexOf(">", j);
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
    i = end < 0 ? src.length : end + 1;
  }
  return root;
}

/** First child (or descendant with `deep`) named `name`. */
export function child(n: XmlNode | undefined, name: string): XmlNode | undefined {
  return n?.children.find((c) => c.name === name);
}
export function children(n: XmlNode | undefined, name: string): XmlNode[] {
  return n ? n.children.filter((c) => c.name === name) : [];
}
/** Follows a path of child names, e.g. path(x, "DeviceChain", "Mixer", "Volume"). */
export function path(n: XmlNode | undefined, ...names: string[]): XmlNode | undefined {
  let at = n;
  for (const name of names) at = child(at, name);
  return at;
}
export function descendants(n: XmlNode | undefined, name: string, out: XmlNode[] = []): XmlNode[] {
  if (!n) return out;
  for (const c of n.children) {
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}
export const num = (v: string | undefined, fallback = 0) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : fallback;
};
