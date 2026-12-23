/** DAWproject (.dawproject): the open exchange format. A ZIP holding project.xml and the audio. */
import { readZip } from "./archive";
import { child, children, num, parseXml } from "./xml";
import type { XmlNode } from "./xml";
import { Report, baseName, mediaKeyOf, stripExt } from "./types";
import type { ImportClip, ImportTrack, ImportedProject, MediaRef } from "./types";

export async function parseDawProject(bytes: Uint8Array, fileName: string): Promise<ImportedProject> {
  const entries = readZip(bytes);
  const project = entries.find((e) => e.name === "project.xml");
  if (!project) throw new Error("This DAWproject has no project.xml.");
  const doc = parseXml(new TextDecoder().decode(await project.read()));
  const root = child(doc, "Project");
  if (!root) throw new Error("project.xml is not a DAWproject.");
  const report = new Report();
  const inside = new Map(entries.map((e) => [e.name.replace(/\\/g, "/"), e]));
  const meta = entries.find((e) => e.name === "metadata.xml");
  let name = stripExt(fileName);
  if (meta) {
    const title = child(child(parseXml(new TextDecoder().decode(await meta.read())), "MetaData"), "Title")?.text.trim();
    if (title) name = title;
  }
  const transport = child(root, "Transport");
  const tempo = num(child(transport, "Tempo")?.attrs.value, 120);
  const sig = child(transport, "TimeSignature");
  const meter: [number, number] = [num(sig?.attrs.numerator, 4), num(sig?.attrs.denominator, 4)];
  const beat = 60 / tempo;

  // Tracks (with channels) live in Structure, possibly nested in folder tracks.
  type Info = { track: ImportTrack; channelId?: string; role?: string };
  const byId = new Map<string, Info>();
  const order: Info[] = [];
  const walk = (n: XmlNode, depth: number) => {
    for (const t of children(n, "Track")) {
      const ch = child(t, "Channel");
      const role = ch?.attrs.role;
      const content = t.attrs.contentType ?? "";
      const kind = role === "effect" || role === "submix" || (!content && children(t, "Track").length) ? "bus" : content.includes("notes") ? "midi" : "audio";
      const vol = child(ch, "Volume"),
        pan = child(ch, "Pan");
      let volume = vol ? num(vol.attrs.value, 1) : undefined;
      if (vol?.attrs.unit === "decibel" && volume !== undefined) volume = 10 ** (volume / 20);
      let panValue = pan ? num(pan.attrs.value, 0.5) : undefined;
      if (pan && pan.attrs.unit === "normalized" && panValue !== undefined) panValue = panValue * 2 - 1;
      const info: Info = {
        channelId: ch?.attrs.id,
        role,
        track: {
          name: t.attrs.name || "Track",
          kind: role === "master" ? "bus" : kind,
          volume,
          pan: panValue,
          mute: child(ch, "Mute")?.attrs.value === "true",
          solo: ch?.attrs.solo === "true",
          color: /^#[\da-f]{6}$/i.test(t.attrs.color ?? "") ? t.attrs.color : undefined,
          clips: [],
        },
      };
      if (role === "master") report.info("The master channel's level was not imported; Studio's master stays at 0 dB.");
      else {
        if (depth) report.skip("Folder and group track nesting was flattened");
        order.push(info);
      }
      if (t.attrs.id) byId.set(t.attrs.id, info);
      if (ch?.attrs.id) byId.set(ch.attrs.id, info);
      if (ch && children(ch, "Devices").some((d) => d.children.length)) report.skip("Plug-in and device chains were not imported (Studio has its own effects)");
      walk(t, depth + 1);
    }
  };
  walk(child(root, "Structure") ?? root, 0);

  const media = new Map<string, MediaRef>();
  const mediaFor = (file: XmlNode | undefined): MediaRef | undefined => {
    const p = file?.attrs.path;
    if (!p) return undefined;
    const key = mediaKeyOf(p);
    let ref = media.get(key);
    if (!ref) {
      const entry = file.attrs.external === "true" ? undefined : inside.get(p.replace(/\\/g, "/"));
      ref = { key, name: baseName(p), path: p, ...(entry ? { data: async () => new Blob([(await entry.read()) as BlobPart]) } : {}) };
      media.set(key, ref);
    }
    return ref;
  };

  // Time conversion: every element can switch units with timeUnit; beats use the project tempo.
  const toSec = (v: number, unit: string) => (unit === "seconds" ? v : v * beat);
  let markers: { time: number; name: string }[] = [];

  const clipsIn = (clipsNode: XmlNode, unit: string, track: ImportTrack, outerStart: number, outerOffset: number, outerEnd: number) => {
    const u = clipsNode.attrs.timeUnit ?? unit;
    for (const c of children(clipsNode, "Clip")) {
      const cu = c.attrs.timeUnit ?? u;
      const start = toSec(num(c.attrs.time), cu) + outerStart - outerOffset;
      const length = toSec(num(c.attrs.duration), cu);
      // contentTimeUnit governs playStart and the nested timeline; time and duration keep the parent's unit.
      const inner = c.attrs.contentTimeUnit ?? cu;
      const playStart = toSec(num(c.attrs.playStart), inner);
      const fu = c.attrs.fadeTimeUnit ?? cu;
      const clipName = c.attrs.name || track.name;
      if (c.attrs.enable === "false") report.skip("Disabled clips were imported muted");
      const end = Math.min(start + length, outerEnd);
      const begin = Math.max(start, outerStart);
      if (end <= begin) continue;
      for (const content of c.children) {
        const contentUnit = content.attrs.timeUnit ?? inner;
        if (content.name === "Notes") {
          const notes = children(content, "Note").map((n) => ({
            pitch: Math.max(0, Math.min(127, Math.round(num(n.attrs.key, 60)))),
            velocity: Math.max(0.01, Math.min(1, num(n.attrs.vel, 0.8))),
            time: toSec(num(n.attrs.time), contentUnit) - playStart - (begin - start),
            length: Math.max(0.01, toSec(num(n.attrs.duration, 0.25), contentUnit)),
          })).filter((n) => n.time > -n.length && n.time < end - begin);
          track.clips.push({ kind: "midi", name: clipName, start: begin, length: end - begin, notes, mute: c.attrs.enable === "false" });
          if (track.kind === "audio") track.kind = "midi";
          if (child(c, "Loop") || c.attrs.loopStart) report.skip("Looped MIDI clips were imported as one pass");
        } else if (content.name === "Audio" || content.name === "Warps") {
          const audio = content.name === "Audio" ? content : child(content, "Audio");
          const ref = mediaFor(child(audio, "File"));
          if (!ref) continue;
          let offset = playStart;
          if (content.name === "Warps") {
            const warps = children(content, "Warp").map((w) => ({ t: num(w.attrs.time), c: num(w.attrs.contentTime) }));
            const cuWarp = content.attrs.contentTimeUnit ?? "seconds";
            if (warps.length >= 2) {
              const a = warps[0],
                b = warps[warps.length - 1];
              const ratio = (toSec(b.c, cuWarp) - toSec(a.c, cuWarp)) / Math.max(1e-6, toSec(b.t, contentUnit) - toSec(a.t, contentUnit));
              if (Math.abs(ratio - 1) > 0.01) report.skip("Time-stretched (warped) audio plays at its original speed");
              offset = toSec(a.c, cuWarp) + (playStart - toSec(a.t, contentUnit)) * ratio;
            }
          }
          const fadeIn = toSec(num(c.attrs.fadeInTime), fu),
            fadeOut = toSec(num(c.attrs.fadeOutTime), fu);
          track.clips.push({
            kind: "audio",
            name: clipName,
            start: begin,
            length: end - begin,
            offset: Math.max(0, offset + (begin - start)),
            media: ref,
            fadeIn,
            fadeOut,
            mute: c.attrs.enable === "false",
          });
          if (track.kind === "midi") report.skip("Audio clips on instrument tracks were moved to the track's audio");
        } else if (content.name === "Clips") {
          clipsIn(content, contentUnit, track, begin, playStart, end);
        } else if (content.name === "Lanes") {
          for (const l of children(content, "Clips")) clipsIn(l, contentUnit, track, begin, playStart, end);
        }
      }
    }
  };

  const lanes = (n: XmlNode, unit: string) => {
    for (const l of n.children) {
      const u = l.attrs.timeUnit ?? unit;
      if (l.name === "Lanes") {
        const info = l.attrs.track ? byId.get(l.attrs.track) : undefined;
        if (info) {
          for (const c of l.children) {
            const cu = c.attrs.timeUnit ?? u;
            if (c.name === "Clips") clipsIn(c, cu, info.track, 0, 0, Infinity);
            else if (c.name === "Lanes") lanes(c, cu);
            else if (c.name === "Points") report.skip("Automation was not imported");
          }
        } else lanes(l, u);
      } else if (l.name === "Markers") {
        markers = markers.concat(children(l, "Marker").map((m) => ({ time: toSec(num(m.attrs.time), u), name: m.attrs.name || "Marker" })));
      } else if (l.name === "Points") report.skip("Automation was not imported");
    }
  };
  const arrangement = child(root, "Arrangement");
  const top = child(arrangement, "Lanes");
  if (top) lanes({ ...top, children: [top] }, top.attrs.timeUnit ?? "beats");
  const markersNode = child(arrangement, "Markers");
  if (markersNode) markers = markers.concat(children(markersNode, "Marker").map((m) => ({ time: toSec(num(m.attrs.time), markersNode.attrs.timeUnit ?? "beats"), name: m.attrs.name || "Marker" })));
  if (child(arrangement, "TempoAutomation")) report.skip("Tempo changes were not imported; the starting tempo is used");
  if (child(root, "Scenes")?.children.length) report.skip("Clip launcher scenes were not imported (only the arrangement)");

  const tracks = order.map((i) => i.track);
  const clips = tracks.reduce((n, t) => n + t.clips.length, 0);
  report.ok(`${tracks.length} tracks and ${clips} clips, tempo ${tempo} BPM, ${meter.join("/")}`);
  return { format: "DAWproject", support: "full", name, tempo, meter, markers, tracks, report: report.done() };
}

export type { ImportClip };
