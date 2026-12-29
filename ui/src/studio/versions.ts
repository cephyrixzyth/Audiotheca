/**
 * Named versions kept inside a project, a plain-language comparison of two
 * versions, and timeline comments. Pure.
 */
import type { Comment, Session, Version } from "./model";
import { clipEnd, formatDb, sessionName } from "./model";
import { MAX_VERSIONS } from "./validate";

const withoutVersions = (s: Session): Session => {
  const rest = { ...s };
  delete rest.versions;
  return rest;
};

/** Saves the session as a named version (the oldest go once there are more than the limit). */
export function saveVersion(s: Session, id: string, name: string, note = "", at = Date.now()): Session {
  const v: Version = { id, name: name.trim().slice(0, 100) || "Version " + ((s.versions?.length ?? 0) + 1), at, ...(note.trim() ? { note: note.trim().slice(0, 2000) } : {}), session: withoutVersions(s) };
  return { ...s, versions: [...(s.versions ?? []), v].slice(-MAX_VERSIONS) };
}

/** Goes back to a version. The versions list stays, and sources either side needs are kept. */
export function restoreVersion(s: Session, versionId: string): Session {
  const v = s.versions?.find((x) => x.id === versionId);
  if (!v) return s;
  const sources = [...v.session.sources, ...s.sources.filter((x) => !v.session.sources.some((y) => y.id === x.id))];
  return { ...v.session, sources, versions: s.versions };
}

/** A version on its own, as a new project (branch). */
export function branchFrom(s: Session, versionId: string): Session | null {
  const v = s.versions?.find((x) => x.id === versionId);
  return v ? { ...v.session, name: (v.session.name ? sessionName(v.session) + " – " : "") + v.name } : null;
}

export const deleteVersion = (s: Session, versionId: string): Session => {
  const versions = (s.versions ?? []).filter((v) => v.id !== versionId);
  const rest: Session = { ...s, versions };
  if (!versions.length) delete rest.versions;
  return rest;
};

/** What changed from `a` to `b`, one line per change, most important first. */
export function compareSessions(a: Session, b: Session): string[] {
  const out: string[] = [];
  if (a.tempo !== b.tempo) out.push(`Tempo ${a.tempo} → ${b.tempo} BPM`);
  if (a.meter.join("/") !== b.meter.join("/")) out.push(`Meter ${a.meter.join("/")} → ${b.meter.join("/")}`);
  if (JSON.stringify(a.tempoMap ?? []) !== JSON.stringify(b.tempoMap ?? [])) out.push("Tempo map changed");
  const before = new Map(a.tracks.map((t) => [t.id, t]));
  const after = new Map(b.tracks.map((t) => [t.id, t]));
  for (const t of b.tracks) if (!before.has(t.id)) out.push(`Added track ${t.name}`);
  for (const t of a.tracks) if (!after.has(t.id)) out.push(`Removed track ${t.name}`);
  for (const t of b.tracks) {
    const o = before.get(t.id);
    if (!o) continue;
    const tag = t.name;
    if (o.name !== t.name) out.push(`Renamed ${o.name} to ${t.name}`);
    const oc = new Map(o.clips.map((c) => [c.id, c]));
    const nc = new Map(t.clips.map((c) => [c.id, c]));
    const added = t.clips.filter((c) => !oc.has(c.id)).length;
    const removed = o.clips.filter((c) => !nc.has(c.id)).length;
    let moved = 0,
      edited = 0;
    for (const c of t.clips) {
      const p = oc.get(c.id);
      if (!p) continue;
      if (Math.abs(p.start - c.start) > 1e-6) moved++;
      else if (JSON.stringify(p) !== JSON.stringify(c)) edited++;
    }
    const clipBits = [added && `${added} added`, removed && `${removed} removed`, moved && `${moved} moved`, edited && `${edited} edited`].filter(Boolean);
    if (clipBits.length) out.push(`${tag}: clips ${clipBits.join(", ")}`);
    if (Math.abs(o.volume - t.volume) > 1e-4) out.push(`${tag}: fader ${formatDb(o.volume)} → ${formatDb(t.volume)}`);
    if (Math.abs(o.pan - t.pan) > 1e-4) out.push(`${tag}: pan ${o.pan.toFixed(2)} → ${t.pan.toFixed(2)}`);
    if (o.mute !== t.mute) out.push(`${tag}: ${t.mute ? "muted" : "unmuted"}`);
    const fx = (x: typeof t) => x.inserts.map((e) => e.type).join(", ");
    if (fx(o) !== fx(t)) out.push(`${tag}: effects ${fx(o) || "none"} → ${fx(t) || "none"}`);
    else if (JSON.stringify(o.inserts) !== JSON.stringify(t.inserts)) out.push(`${tag}: effect settings changed`);
    if (JSON.stringify(o.automation) !== JSON.stringify(t.automation)) out.push(`${tag}: automation changed`);
  }
  if (Math.abs(a.master.volume - b.master.volume) > 1e-4) out.push(`Master ${formatDb(a.master.volume)} → ${formatDb(b.master.volume)}`);
  if (JSON.stringify(a.master.inserts) !== JSON.stringify(b.master.inserts)) out.push("Master effects changed");
  const am = a.markers.map((m) => m.name + "@" + m.time).join("|"),
    bm = b.markers.map((m) => m.name + "@" + m.time).join("|");
  if (am !== bm) out.push(`Markers ${a.markers.length} → ${b.markers.length}`);
  const len = (s: Session) => Math.max(0, ...s.tracks.flatMap((t) => t.clips.map(clipEnd)));
  if (Math.abs(len(a) - len(b)) > 0.01) out.push(`Length ${len(a).toFixed(1)} s → ${len(b).toFixed(1)} s`);
  return out.length ? out : ["No differences"];
}

/* ---------------- Comments ---------------- */

export function addComment(s: Session, c: Comment): Session {
  return { ...s, comments: [...(s.comments ?? []), c].sort((x, y) => x.time - y.time) };
}
export function editComment(s: Session, id: string, patch: Partial<Comment>): Session {
  return { ...s, comments: (s.comments ?? []).map((c) => (c.id === id ? { ...c, ...patch } : c)) };
}
export function replyTo(s: Session, id: string, reply: { id: string; author: string; text: string; at: number }): Session {
  return { ...s, comments: (s.comments ?? []).map((c) => (c.id === id ? { ...c, replies: [...(c.replies ?? []), reply] } : c)) };
}
export function removeComment(s: Session, id: string): Session {
  const comments = (s.comments ?? []).filter((c) => c.id !== id);
  const rest: Session = { ...s, comments };
  if (!comments.length) delete rest.comments;
  return rest;
}
