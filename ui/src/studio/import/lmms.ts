/** LMMS projects (.mmp, or .mmpz compressed). Instrument patterns and sample tracks come across. */
import { child, children, descendants, num, parseXml } from "./xml";
import { Report, pathMedia, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";
import type { XmlNode } from "./xml";
import type { Note } from "../model";

/** Ticks in one bar of the beat editor (LMMS counts 192 per 4/4 bar). */
const BAR = 192;

function instrumentTrack(t: XmlNode, report: Report, name = t.attrs.name || "Track"): ImportTrack {
  const inst = child(t, "instrumenttrack");
  if (child(inst, "instrument")) report.skip("LMMS instruments were replaced by Studio's synth");
  return {
    name,
    kind: "midi",
    volume: num(inst?.attrs.vol, 100) / 100,
    pan: num(inst?.attrs.pan) / 100,
    mute: t.attrs.muted === "1",
    solo: t.attrs.solo === "1",
    drums: /kick|drum|perc|snare|hat|clap/i.test(name),
    clips: [],
  };
}

/**
 * Beat/Bassline tracks share one pattern editor, saved inside the first of them. Its
 * instrument tracks hold one pattern per beat track, the n-th at bar n. Each placement
 * (bbtco) of beat track n on the song repeats pattern n for the placement's length.
 */
function beatTrackParts(beatTracks: XmlNode[], tick: number, notesOf: (p: XmlNode) => Note[], report: Report): ImportTrack[] {
  if (!beatTracks.length) return [];
  const editor = beatTracks.map((b) => child(child(b, "bbtrack"), "trackcontainer")).find((c) => children(c, "track").length);
  if (!editor) return [];
  const out: ImportTrack[] = [];
  let placed = 0;
  for (const inst of children(editor, "track")) {
    if (num(inst.attrs.type) !== 0) {
      report.skip("Sample tracks inside the beat editor were not imported");
      continue;
    }
    const patterns = children(inst, "pattern").concat(children(inst, "midiclip"));
    const track = instrumentTrack(inst, report, `${inst.attrs.name || "Beat"} (beat editor)`);
    beatTracks.forEach((bb, index) => {
      const pattern = patterns.find((p) => Math.round(num(p.attrs.pos) / BAR) === index) ?? patterns[index];
      if (!pattern) return;
      const notes = notesOf(pattern);
      if (!notes.length) return;
      const span = Math.max(BAR, Math.ceil(num(pattern.attrs.len, BAR) / BAR) * BAR) * tick;
      for (const tco of children(bb, "bbtco")) {
        const start = num(tco.attrs.pos) * tick;
        const length = num(tco.attrs.len, BAR) * tick;
        for (let at = 0, n = 0; at < length - 1e-6 && n < 512; at += span, n++) {
          const piece = Math.min(span, length - at);
          track.clips.push({
            kind: "midi",
            name: bb.attrs.name || "Beat/Bassline",
            start: start + at,
            length: piece,
            notes: notes.filter((x) => x.time < piece),
            mute: tco.attrs.muted === "1" || bb.attrs.muted === "1",
          });
          placed++;
        }
      }
    });
    if (track.clips.length) out.push(track);
  }
  if (placed) report.ok(`${beatTracks.length} Beat/Bassline track${beatTracks.length === 1 ? "" : "s"} placed as ${placed} MIDI clips`);
  return out;
}

export function parseLmms(text: string, fileName: string): ImportedProject {
  const doc = parseXml(text);
  const root = child(doc, "lmms-project") ?? child(doc, "multimedia-project");
  if (!root) throw new Error("This is not an LMMS project.");
  const report = new Report();
  const head = child(root, "head");
  const tempo = num(head?.attrs.bpm ?? child(head, "bpm")?.attrs.value, 120);
  const meter: [number, number] = [num(head?.attrs.timesig_numerator, 4), num(head?.attrs.timesig_denominator, 4)];
  const beat = 60 / tempo;
  /** LMMS counts 192 ticks per 4/4 bar, 48 per quarter note. */
  const tick = beat / 48;
  const song = child(root, "song");
  const container = child(song, "trackcontainer");
  const media = new Map<string, MediaRef>();
  const tracks: ImportTrack[] = [];
  const beatTracks: XmlNode[] = [];
  const patternNotes = (p: XmlNode): Note[] =>
    children(p, "note").map((n) => {
      const len = num(n.attrs.len, 48);
      return {
        pitch: Math.max(0, Math.min(127, num(n.attrs.key, 57) + 12)),
        velocity: Math.max(0.01, Math.min(1, num(n.attrs.vol, 100) / 100)),
        time: num(n.attrs.pos) * tick,
        // Beat editor steps have a negative length: they play the whole sound. A 16th note stands in.
        length: Math.max(0.01, (len > 0 ? len : 12) * tick),
      };
    });
  for (const t of children(container, "track")) {
    const type = num(t.attrs.type);
    const name = t.attrs.name || "Track";
    if (type === 0) {
      const track = instrumentTrack(t, report);
      for (const p of children(t, "pattern").concat(children(t, "midiclip"))) {
        const notes = patternNotes(p);
        const len = num(p.attrs.len) * tick || Math.max(4 * beat, ...notes.map((n) => n.time + n.length));
        track.clips.push({ kind: "midi", name: p.attrs.name || name, start: num(p.attrs.pos) * tick, length: len, notes, mute: p.attrs.muted === "1" });
      }
      tracks.push(track);
    } else if (type === 2) {
      const st = child(t, "sampletrack");
      const track: ImportTrack = { name, kind: "audio", volume: num(st?.attrs.vol, 100) / 100, pan: num(st?.attrs.pan) / 100, mute: t.attrs.muted === "1", clips: [] };
      for (const c of children(t, "sampletco").concat(children(t, "sampleclip"))) {
        const src = c.attrs.src;
        if (!src) continue;
        const ref = media.get(src) ?? pathMedia(src);
        media.set(src, ref);
        track.clips.push({ kind: "audio", name: ref.name, start: num(c.attrs.pos) * tick, length: num(c.attrs.len) * tick, offset: Math.max(0, -num(c.attrs.off) * tick), media: ref, mute: c.attrs.muted === "1" });
      }
      tracks.push(track);
    } else if (type === 1) beatTracks.push(t);
    else if (type === 5 || type === 6) report.skip("Automation tracks were not imported");
  }
  tracks.push(...beatTrackParts(beatTracks, tick, patternNotes, report));
  if (descendants(child(song, "fxmixer") ?? child(song, "mixer"), "effect").length) report.skip("Mixer effects were not imported");
  report.ok(`${tracks.length} tracks and ${tracks.reduce((n, t) => n + t.clips.length, 0)} clips, tempo ${tempo} BPM`);
  return { format: "LMMS", support: "partial", name: stripExt(fileName), tempo, meter, markers: [], tracks, report: report.done() };
}
