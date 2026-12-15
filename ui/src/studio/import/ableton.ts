/** Ableton Live sets (.als): gzipped XML. The arrangement's audio and MIDI clips come across. */
import { child, children, descendants, num, parseXml, path } from "./xml";
import type { XmlNode } from "./xml";
import { Report, pathMedia, stripExt } from "./types";
import type { ImportTrack, ImportedProject, MediaRef } from "./types";
import type { Note } from "../model";

const val = (n: XmlNode | undefined, d = 0) => num(n?.attrs.Value, d);
const bool = (n: XmlNode | undefined) => n?.attrs.Value === "true";

/** Live's 70-colour palette, roughly; the index is stored per track. */
const PALETTE = ["#ff94a6", "#ffa529", "#cc9927", "#f7f47c", "#bffb00", "#1aff2f", "#25ffa8", "#5cffe8", "#8bc5ff", "#5480e4", "#92a7ff", "#d86ce4", "#e553a0", "#ffffff"];

function fileOf(ref: XmlNode | undefined): string | undefined {
  const file = child(ref, "FileRef");
  if (!file) return undefined;
  const full = child(file, "Path")?.attrs.Value;
  if (full) return full;
  const rel = child(file, "RelativePath");
  const name = child(file, "Name")?.attrs.Value;
  const dirs = children(rel, "RelativePathElement").map((e) => e.attrs.Dir ?? "");
  const relValue = rel?.attrs.Value;
  if (relValue) return relValue;
  return name ? [...dirs, name].filter(Boolean).join("/") : undefined;
}

type Segment = { at: number; content: number; beats: number };

/**
 * The passes a clip plays on the arrangement: from its start position to the loop end, then
 * the loop region again and again until the clip ends. Unlooped clips are one pass.
 */
export function clipSegments(startB: number, endB: number, loopOn: boolean, loopStart: number, loopEnd: number, startRel: number): Segment[] {
  const total = endB - startB;
  const first = loopStart + startRel;
  const span = loopEnd - loopStart;
  if (!loopOn || span <= 1e-6 || total <= loopEnd - first + 1e-6) return [{ at: startB, content: first, beats: total }];
  const out: Segment[] = [];
  let at = startB, content = first, left = total;
  while (left > 1e-6 && out.length < 512) {
    const beats = Math.min(left, loopEnd - content);
    if (beats > 1e-6) out.push({ at, content, beats });
    at += beats;
    left -= beats;
    content = loopStart;
  }
  return out;
}

export function parseAbleton(text: string, fileName: string): ImportedProject {
  const doc = parseXml(text);
  const set = path(doc, "Ableton", "LiveSet");
  if (!set) throw new Error("This is not an Ableton Live set.");
  const report = new Report();
  const master = child(set, "MasterTrack") ?? child(set, "MainTrack");
  const tempo = val(path(master, "DeviceChain", "Mixer", "Tempo", "Manual"), 120);
  const sig = descendants(path(master, "DeviceChain", "Mixer"), "RemoteableTimeSignature")[0];
  let meter: [number, number] = [4, 4];
  if (sig) meter = [val(child(sig, "Numerator"), 4), val(child(sig, "Denominator"), 4)];
  else {
    const enc = val(path(master, "DeviceChain", "Mixer", "TimeSignature", "TimeSignatures", "RemoteableTimeSignature", "Numerator"), 0);
    if (enc) meter = [enc, 4];
  }
  const beat = 60 / tempo;
  if (descendants(path(master, "AutomationEnvelopes"), "AutomationEnvelope").length) report.skip("Tempo and master automation was not imported");
  const media = new Map<string, MediaRef>();
  const tracks: ImportTrack[] = [];
  let looped = 0;
  let stretched = false;
  for (const tr of child(set, "Tracks")?.children ?? []) {
    if (!/^(AudioTrack|MidiTrack|ReturnTrack|GroupTrack)$/.test(tr.name)) continue;
    const name = path(tr, "Name", "UserName")?.attrs.Value || path(tr, "Name", "EffectiveName")?.attrs.Value || tr.name;
    const mixer = path(tr, "DeviceChain", "Mixer");
    const colorIndex = val(child(tr, "Color") ?? child(tr, "ColorIndex"), -1);
    const track: ImportTrack = {
      name: name || "Track",
      kind: tr.name === "MidiTrack" ? "midi" : tr.name === "AudioTrack" ? "audio" : "bus",
      volume: val(path(mixer, "Volume", "Manual"), 1),
      pan: val(path(mixer, "Pan", "Manual"), 0),
      mute: path(mixer, "Speaker", "Manual") ? !bool(path(mixer, "Speaker", "Manual")) : false,
      solo: bool(child(mixer, "SoloSink")) || bool(path(mixer, "Solo", "Manual")),
      color: colorIndex >= 0 ? PALETTE[colorIndex % PALETTE.length] : undefined,
      clips: [],
    };
    if (tr.name === "GroupTrack") report.skip("Group tracks were imported as plain busses; their members play to the master");
    const devices = path(tr, "DeviceChain", "DeviceChain", "Devices") ?? path(tr, "DeviceChain", "Devices");
    if (devices?.children.length) report.skip("Instruments and effects were not imported (MIDI tracks use Studio's synth)");
    const sequencer = path(tr, "DeviceChain", "MainSequencer");
    if (descendants(child(sequencer, "ClipSlotList"), "AudioClip").length + descendants(child(sequencer, "ClipSlotList"), "MidiClip").length)
      report.skip("Session view clips were not imported (only the arrangement)");
    const arranger = descendants(sequencer, "ArrangerAutomation")[0];
    for (const clip of child(arranger, "Events")?.children ?? []) {
      const time = num(clip.attrs.Time);
      const startB = val(child(clip, "CurrentStart"), time),
        endB = val(child(clip, "CurrentEnd"), time);
      const loop = child(clip, "Loop");
      const loopStart = val(child(loop, "LoopStart")),
        loopEnd = val(child(loop, "LoopEnd")),
        startRel = val(child(loop, "StartRelative"));
      const clipName = child(clip, "Name")?.attrs.Value || track.name;
      const disabled = bool(child(clip, "Disabled"));
      if (endB - startB <= 0) continue;
      const segments = clipSegments(startB, endB, bool(child(loop, "LoopOn")), loopStart, loopEnd, startRel);
      if (segments.length > 1) looped++;
      if (clip.name === "MidiClip") {
        const notes: { pitch: number; velocity: number; beat: number; beats: number }[] = [];
        for (const key of descendants(child(clip, "Notes"), "KeyTrack")) {
          const pitch = val(child(key, "MidiKey"), 60);
          for (const n of descendants(key, "MidiNoteEvent")) {
            if (n.attrs.IsEnabled === "false") continue;
            notes.push({ pitch, velocity: Math.max(0.01, Math.min(1, num(n.attrs.Velocity, 100) / 127)), beat: num(n.attrs.Time), beats: num(n.attrs.Duration, 0.25) });
          }
        }
        for (const seg of segments) {
          const segLength = seg.beats * beat;
          const segNotes: Note[] = notes
            .map((n) => ({ pitch: n.pitch, velocity: n.velocity, time: (n.beat - seg.content) * beat, length: Math.max(0.01, n.beats * beat) }))
            .filter((n) => n.time + n.length > 0 && n.time < segLength);
          track.clips.push({ kind: "midi", name: clipName, start: seg.at * beat, length: segLength, notes: segNotes, mute: disabled });
        }
      } else if (clip.name === "AudioClip") {
        const file = fileOf(child(clip, "SampleRef"));
        if (!file) continue;
        const ref = media.get(file) ?? pathMedia(file);
        media.set(file, ref);
        const warped = bool(child(clip, "IsWarped"));
        const markers = descendants(child(clip, "WarpMarkers"), "WarpMarker").map((w) => ({ sec: num(w.attrs.SecTime), beat: num(w.attrs.BeatTime) }));
        /** Position in the file, seconds, of a content beat (following warp markers when warped). */
        const fileSeconds = (contentBeat: number) => {
          if (warped && markers.length >= 2) {
            let i = 0;
            while (i < markers.length - 2 && markers[i + 1].beat < contentBeat) i++;
            const a = markers[i],
              b = markers[i + 1];
            const fileSecondsPerBeat = (b.sec - a.sec) / Math.max(1e-6, b.beat - a.beat);
            if (Math.abs(fileSecondsPerBeat - beat) / beat > 0.01) stretched = true;
            return a.sec + (contentBeat - a.beat) * fileSecondsPerBeat;
          }
          return warped ? contentBeat * beat : contentBeat;
        };
        const fades = child(clip, "Fades");
        const fadeIn = fades ? val(child(fades, "FadeInLength")) * (warped ? beat : 1) : 0;
        const fadeOut = fades ? val(child(fades, "FadeOutLength")) * (warped ? beat : 1) : 0;
        segments.forEach((seg, i) => {
          track.clips.push({
            kind: "audio",
            name: clipName,
            start: seg.at * beat,
            length: seg.beats * beat,
            offset: Math.max(0, fileSeconds(seg.content)),
            media: ref,
            gain: val(child(clip, "SampleVolume"), 1),
            fadeIn: i === 0 ? fadeIn : 0,
            fadeOut: i === segments.length - 1 ? fadeOut : 0,
            mute: disabled,
          });
        });
        if (val(child(clip, "PitchCoarse")) || val(child(clip, "PitchFine"))) report.skip("Clip transposition was not imported");
      }
    }
    if (descendants(child(tr, "AutomationEnvelopes"), "AutomationEnvelope").length) report.skip("Automation was not imported");
    tracks.push(track);
  }
  if (looped) report.ok(`${looped} looped clip${looped === 1 ? "" : "s"} unrolled into one clip per pass`);
  if (stretched) report.skip("Warped audio plays at its original speed (Live stretched it to the set's tempo)");
  const markers = descendants(child(set, "Locators"), "Locator").map((l) => ({ time: val(child(l, "Time")) * beat, name: child(l, "Name")?.attrs.Value || "Locator" }));
  report.ok(`${tracks.length} tracks and ${tracks.reduce((n, t) => n + t.clips.length, 0)} arrangement clips, tempo ${tempo} BPM`);
  report.info("Samples are referenced by path; add the set's Project folder (with its Samples folder) when asked for audio.");
  return { format: "Ableton Live", support: "partial", name: stripExt(fileName), tempo, meter, markers, tracks, report: report.done() };
}
