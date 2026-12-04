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
      const start = startB * beat,
        length = (endB - startB) * beat;
      if (length <= 0) continue;
      if (bool(child(loop, "LoopOn")) && endB - startB > loopEnd - loopStart + 1e-6) report.skip("Looped clips were imported as one pass");
      if (clip.name === "MidiClip") {
        const notes: Note[] = [];
        for (const key of descendants(child(clip, "Notes"), "KeyTrack")) {
          const pitch = val(child(key, "MidiKey"), 60);
          for (const n of descendants(key, "MidiNoteEvent")) {
            if (n.attrs.IsEnabled === "false") continue;
            const t = (num(n.attrs.Time) - loopStart - startRel) * beat;
            notes.push({ pitch, velocity: Math.max(0.01, Math.min(1, num(n.attrs.Velocity, 100) / 127)), time: t, length: Math.max(0.01, num(n.attrs.Duration, 0.25) * beat) });
          }
        }
        track.clips.push({ kind: "midi", name: clipName, start, length, notes: notes.filter((n) => n.time + n.length > 0 && n.time < length), mute: disabled });
      } else if (clip.name === "AudioClip") {
        const file = fileOf(child(clip, "SampleRef"));
        if (!file) continue;
        const ref = media.get(file) ?? pathMedia(file);
        media.set(file, ref);
        const warped = bool(child(clip, "IsWarped"));
        let offset: number;
        const markers = descendants(child(clip, "WarpMarkers"), "WarpMarker").map((w) => ({ sec: num(w.attrs.SecTime), beat: num(w.attrs.BeatTime) }));
        const contentBeat = loopStart + startRel;
        if (warped && markers.length >= 2) {
          // Content position in the file, following the warp markers.
          let i = 0;
          while (i < markers.length - 2 && markers[i + 1].beat < contentBeat) i++;
          const a = markers[i],
            b = markers[i + 1];
          offset = a.sec + ((contentBeat - a.beat) * (b.sec - a.sec)) / Math.max(1e-6, b.beat - a.beat);
          const fileSecondsPerBeat = (b.sec - a.sec) / Math.max(1e-6, b.beat - a.beat);
          if (Math.abs(fileSecondsPerBeat - beat) / beat > 0.01) report.skip("Warped audio plays at its original speed (Live stretched it to the set's tempo)");
        } else offset = warped ? contentBeat * beat : contentBeat;
        const fades = child(clip, "Fades");
        track.clips.push({
          kind: "audio",
          name: clipName,
          start,
          length,
          offset: Math.max(0, offset),
          media: ref,
          gain: val(child(clip, "SampleVolume"), 1),
          fadeIn: fades ? val(child(fades, "FadeInLength")) * (warped ? beat : 1) : 0,
          fadeOut: fades ? val(child(fades, "FadeOutLength")) * (warped ? beat : 1) : 0,
          mute: disabled,
        });
        if (val(child(clip, "PitchCoarse")) || val(child(clip, "PitchFine"))) report.skip("Clip transposition was not imported");
      }
    }
    if (descendants(child(tr, "AutomationEnvelopes"), "AutomationEnvelope").length) report.skip("Automation was not imported");
    tracks.push(track);
  }
  const markers = descendants(child(set, "Locators"), "Locator").map((l) => ({ time: val(child(l, "Time")) * beat, name: child(l, "Name")?.attrs.Value || "Locator" }));
  report.ok(`${tracks.length} tracks and ${tracks.reduce((n, t) => n + t.clips.length, 0)} arrangement clips, tempo ${tempo} BPM`);
  report.info("Samples are referenced by path; add the set's Project folder (with its Samples folder) when asked for audio.");
  return { format: "Ableton Live", support: "partial", name: stripExt(fileName), tempo, meter, markers, tracks, report: report.done() };
}
