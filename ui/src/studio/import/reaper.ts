/** REAPER projects (.rpp): a text file of nested <BLOCK ...> sections. */
import { Report, pathMedia, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";
import type { Note } from "../model";

export type RppNode = { tag: string; params: string[]; lines: string[][]; children: RppNode[] };

/** Splits a line into tokens, keeping quoted strings ("..." '...' `...`) together. */
export function tokens(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (line[i] === " " || line[i] === "\t") i++;
    if (i >= line.length) break;
    const q = line[i];
    if (q === '"' || q === "'" || q === "`") {
      const end = line.indexOf(q, i + 1);
      out.push(line.slice(i + 1, end < 0 ? line.length : end));
      i = end < 0 ? line.length : end + 1;
    } else {
      let j = i;
      while (j < line.length && line[j] !== " " && line[j] !== "\t") j++;
      out.push(line.slice(i, j));
      i = j;
    }
  }
  return out;
}

export function parseRpp(text: string): RppNode {
  const root: RppNode = { tag: "#root", params: [], lines: [], children: [] };
  const stack = [root];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("<")) {
      // A block written on one line ("<VST "Comp">" in hand-edited files) has no closing line.
      const closed = line.length > 1 && line.endsWith(">") && (line.match(/"/g)?.length ?? 0) % 2 === 0;
      const [tag, ...params] = tokens(closed ? line.slice(1, -1) : line.slice(1));
      const node: RppNode = { tag, params, lines: [], children: [] };
      stack[stack.length - 1].children.push(node);
      if (!closed) stack.push(node);
    } else if (line === ">") {
      if (stack.length > 1) stack.pop();
    } else stack[stack.length - 1].lines.push(tokens(line));
  }
  return root;
}

const line = (n: RppNode | undefined, key: string) => n?.lines.find((l) => l[0] === key);
const kids = (n: RppNode | undefined, tag: string) => (n ? n.children.filter((c) => c.tag === tag) : []);
const f = (v: string | undefined, d = 0) => {
  const x = Number(v);
  return v !== undefined && Number.isFinite(x) ? x : d;
};

/** MIDI events from an inline <SOURCE MIDI> block: "E delta status data1 data2" in hex. */
function midiNotes(src: RppNode, beat: number, report: Report): Note[] {
  const has = line(src, "HASDATA");
  const ppq = f(has?.[2], 960);
  let tick = 0;
  const open = new Map<number, { tick: number; vel: number }>();
  const notes: Note[] = [];
  for (const l of src.lines) {
    const k = l[0];
    if (k !== "E" && k !== "e" && k !== "X" && k !== "x") continue;
    tick += f(l[1]);
    if (k === "X" || k === "x") continue;
    const status = parseInt(l[2], 16),
      d1 = parseInt(l[3], 16),
      d2 = parseInt(l[4] ?? "0", 16);
    const type = status & 0xf0;
    if (type === 0x90 && d2 > 0) open.set(d1, { tick, vel: d2 });
    else if (type === 0x80 || (type === 0x90 && d2 === 0)) {
      const o = open.get(d1);
      if (o) {
        notes.push({ pitch: d1, velocity: o.vel / 127, time: (o.tick / ppq) * beat, length: Math.max(0.01, ((tick - o.tick) / ppq) * beat) });
        open.delete(d1);
      }
    }
  }
  if (src.lines.some((l) => l[0] === "CCINTERP" || ((l[0] === "E" || l[0] === "e") && (parseInt(l[2], 16) & 0xf0) === 0xb0))) report.skip("MIDI controller data (CC, pitch bend) was not imported");
  return notes;
}

/** Finds the playable source of an item take, looking inside SECTION (reverse/section) wrappers. */
function sourceOf(take: RppNode | undefined): { src?: RppNode; reverse: boolean; sectionStart: number } {
  let src = take ? kids(take, "SOURCE")[0] : undefined;
  let reverse = false,
    sectionStart = 0;
  while (src && src.params[0] === "SECTION") {
    if (f(line(src, "MODE")?.[1]) & 2) reverse = true;
    sectionStart += f(line(src, "STARTPOS")?.[1]);
    src = kids(src, "SOURCE")[0];
  }
  return { src, reverse, sectionStart };
}

export function parseReaper(text: string, fileName: string): ImportedProject {
  const root = parseRpp(text);
  const project = kids(root, "REAPER_PROJECT")[0];
  if (!project) throw new Error("This is not a REAPER project.");
  const report = new Report();
  const t = line(project, "TEMPO");
  const tempo = f(t?.[1], 120),
    meter: [number, number] = [f(t?.[2], 4), f(t?.[3], 4)];
  const beat = 60 / tempo;
  const tempoEnv = kids(project, "TEMPOENVEX")[0];
  const tempoMap = (tempoEnv?.lines ?? []).filter((l) => l[0] === "PT").map((l) => ({ time: f(l[1]), tempo: f(l[2], tempo) }));
  if (tempoMap.some((p) => Math.abs(p.tempo - tempo) > 0.01)) report.partial("Tempo changes were imported as steps at the nearest bar");
  const markers = project.lines
    .filter((l) => l[0] === "MARKER")
    .filter((l) => !(f(l[4]) & 1)) // bit 1 = region
    .map((l) => ({ time: f(l[2]), name: l[3] || "Marker " + l[1] }));
  if (project.lines.some((l) => l[0] === "MARKER" && f(l[4]) & 1)) report.skip("Regions were imported as markers at their start");
  for (const l of project.lines) if (l[0] === "MARKER" && f(l[4]) & 1) markers.push({ time: f(l[2]), name: l[3] || "Region " + l[1] });

  const media = new Map<string, MediaRef>();
  const tracks: ImportTrack[] = [];
  for (const tr of kids(project, "TRACK")) {
    const vp = line(tr, "VOLPAN"),
      ms = line(tr, "MUTESOLO");
    const track: ImportTrack = {
      name: line(tr, "NAME")?.[1] || "Track " + (tracks.length + 1),
      kind: "audio",
      volume: f(vp?.[1], 1),
      pan: f(vp?.[2], 0),
      mute: f(ms?.[1]) === 1,
      solo: f(ms?.[2]) > 0,
      clips: [],
    };
    const color = f(line(tr, "PEAKCOL")?.[1], -1);
    if (color > 0x1000000) {
      const rgb = color & 0xffffff; // Windows stores BGR
      const r = rgb & 0xff,
        g = (rgb >> 8) & 0xff,
        b = (rgb >> 16) & 0xff;
      track.color = "#" + [r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("");
    }
    if (kids(tr, "FXCHAIN")[0]?.children.length) report.skip("Track FX (plug-ins) were not imported");
    if (tr.lines.some((l) => l[0] === "AUXRECV")) report.skip("Sends between tracks were not imported");
    if (f(line(tr, "ISBUS")?.[1]) === 1) report.skip("Folder tracks were flattened");
    for (const item of kids(tr, "ITEM")) {
      const start = f(line(item, "POSITION")?.[1]),
        length = f(line(item, "LENGTH")?.[1]);
      const soffs = f(line(item, "SOFFS")?.[1]);
      const ivp = line(item, "VOLPAN");
      const gain = f(ivp?.[1], 1) * f(line(item, "TAKEVOLPAN")?.[2], 1);
      const fadeIn = f(line(item, "FADEIN")?.[2]),
        fadeOut = f(line(item, "FADEOUT")?.[2]);
      const mute = f(line(item, "MUTE")?.[1]) === 1;
      const rate = line(item, "PLAYRATE");
      if (rate && Math.abs(f(rate[1], 1) - 1) > 1e-4) report.skip("Items with a changed play rate play at normal speed");
      if (item.lines.filter((l) => l[0] === "TAKE").length) report.skip("Only the active take of each item was imported");
      const { src, reverse, sectionStart } = sourceOf(item);
      const name = line(item, "NAME")?.[1] || track.name;
      if (!src || length <= 0) continue;
      const kind = src.params[0];
      if (kind === "MIDI") {
        const notes = midiNotes(src, beat, report)
          .map((n) => ({ ...n, time: n.time - soffs }))
          .filter((n) => n.time + n.length > 0 && n.time < length);
        track.clips.push({ kind: "midi", name, start, length, notes, mute });
        track.kind = "midi";
      } else if (kind === "WAVE" || kind === "MP3" || kind === "FLAC" || kind === "VORBIS" || kind === "OPUS" || kind === "WAVPACK") {
        const file = line(src, "FILE")?.[1];
        if (!file) continue;
        const ref = media.get(file) ?? pathMedia(file);
        media.set(file, ref);
        track.clips.push({ kind: "audio", name, start, length, offset: soffs + sectionStart, media: ref, gain, fadeIn, fadeOut, mute, reverse });
        if (reverse) report.info("Reversed items were imported reversed");
      } else if (kind === "VIDEO") report.skip("Video items were not imported (use Import video)");
      else report.skip(`${kind} items were not imported`);
    }
    if (track.kind === "midi") {
      const audio = track.clips.filter((c) => c.kind === "audio");
      if (audio.length) {
        // REAPER mixes audio and MIDI items on one track; Studio keeps them on separate tracks.
        track.clips = track.clips.filter((c) => c.kind === "midi");
        tracks.push(track, { ...track, name: track.name + " (audio)", kind: "audio", clips: audio });
        report.info("Tracks with both audio and MIDI items were split into two tracks");
        continue;
      }
    }
    tracks.push(track);
  }
  if (kids(project, "MASTERFXLIST")[0]?.children.length) report.skip("Master FX were not imported");
  const clips = tracks.reduce((n, t) => n + t.clips.length, 0);
  report.ok(`${tracks.length} tracks and ${clips} items, tempo ${tempo} BPM, ${meter.join("/")}`);
  return {
    format: "REAPER",
    support: "full",
    name: stripExt(fileName),
    tempo,
    meter,
    tempoMap: tempoMap.length > 1 ? tempoMap : undefined,
    markers: markers.sort((a, b) => a.time - b.time),
    tracks,
    report: report.done(),
  };
}
