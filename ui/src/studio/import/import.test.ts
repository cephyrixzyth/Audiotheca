import { edlChannels, timecodeSeconds } from "./edl";
import { clipSegments } from "./ableton";
import { describe, expect, it } from "vitest";
import { parseProject, formatFor } from "./index";
import { buildSession } from "./build";
import type { DecodedMedia } from "./build";
import { parseRpp, tokens } from "./reaper";
import { readZip } from "./archive";
import { unscramblePtx } from "./closed";
import { zipFiles } from "../encode";
import { parseSession } from "../validate";
import {
  aafNode, ascii, concat, i64, mobId, obj, rational, soundDef, strongRef, u16, u32, utf16z, vectorRef, writeBento, writeCfb,
} from "./testkit/fixtures";

const enc = (s: string) => new TextEncoder().encode(s);
async function gzip(s: string) {
  const stream = new Blob([enc(s)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const clipsOf = (p: Awaited<ReturnType<typeof parseProject>>) => p.tracks.flatMap((t) => t.clips);

describe("REAPER", () => {
  const rpp = `<REAPER_PROJECT 0.1 "7.0" 1700000000
  TEMPO 100 3 4
  MARKER 1 2.5 "Verse" 0
  MARKER 2 10 "Chorus" 1
  <TRACK {A}
    NAME "Lead vox"
    VOLPAN 0.5 -0.25 -1 -1 1
    MUTESOLO 0 2 0
    <ITEM
      POSITION 1.5
      LENGTH 4
      SOFFS 0.75
      VOLPAN 1 0 0.5 -1
      FADEIN 1 0.1 0 1 0 0 0
      NAME "take 1"
      <SOURCE WAVE
        FILE "C:\\Audio\\Vox 01.wav"
      >
    >
    <ITEM
      POSITION 8
      LENGTH 2
      <SOURCE MIDI
        HASDATA 1 960 QN
        E 0 90 3c 64
        E 960 80 3c 00
        E 0 90 40 7f
        E 480 80 40 00
      >
    >
  >
>`;
  it("tokenizes quoted values", () => {
    expect(tokens(`NAME "a b" 'c' 3`)).toEqual(["NAME", "a b", "c", "3"]);
    expect(parseRpp(rpp).children[0].tag).toBe("REAPER_PROJECT");
  });
  it("treats a block opened and closed on one line as closed", () => {
    const root = parseRpp(`<REAPER_PROJECT\n<TRACK\n<FXCHAIN\n<VST "Comp >">\n>\n>\n<TRACK\n>\n>`);
    const project = root.children[0];
    expect(project.children.map((c) => c.tag)).toEqual(["TRACK", "TRACK"]);
    expect(project.children[0].children[0].children[0].params).toEqual(["Comp >"]);
  });
  it("reads tracks, items, MIDI and markers", async () => {
    const p = await parseProject("Song.rpp", enc(rpp));
    expect(p.format).toBe("REAPER");
    expect(p.tempo).toBe(100);
    expect(p.meter).toEqual([3, 4]);
    expect(p.markers.map((m) => m.name)).toEqual(["Verse", "Chorus"]);
    expect(p.tracks).toHaveLength(2);
    const [midi, audio] = p.tracks;
    expect(midi.kind).toBe("midi");
    expect(audio.name).toBe("Lead vox (audio)");
    expect(audio.volume).toBe(0.5);
    expect(audio.solo).toBe(true);
    const a = audio.clips[0];
    expect(a).toMatchObject({ kind: "audio", start: 1.5, length: 4, offset: 0.75, fadeIn: 0.1, name: "take 1" });
    expect(a.kind === "audio" && a.media.name).toBe("Vox 01.wav");
    const m = midi.clips[0];
    expect(m.kind === "midi" && m.notes).toEqual([
      { pitch: 60, velocity: 100 / 127, time: 0, length: 0.6 },
      { pitch: 64, velocity: 1, time: 0.6, length: 0.3 },
    ]);
  });
});

describe("DAWproject", () => {
  it("reads tracks, clips, notes and embedded audio from the ZIP", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Project version="1.0">
  <Transport><Tempo unit="bpm" value="90"/><TimeSignature numerator="6" denominator="8"/></Transport>
  <Structure>
    <Track contentType="audio" id="t1" name="Drums" color="#ff0000"><Channel id="c1" role="regular"><Volume unit="linear" value="0.5"/><Pan unit="normalized" value="0.25"/><Mute value="true"/></Channel></Track>
    <Track contentType="notes" id="t2" name="Keys"><Channel id="c2" role="regular"/></Track>
    <Track contentType="audio" id="t3" name="Master"><Channel id="c3" role="master"/></Track>
  </Structure>
  <Arrangement id="a">
    <Lanes timeUnit="beats">
      <Lanes track="t1"><Clips>
        <Clip time="4" duration="8" playStart="2" fadeTimeUnit="seconds" fadeInTime="0.05"><Audio sampleRate="44100" channels="2" duration="10"><File path="audio/loop.wav"/></Audio></Clip>
      </Clips></Lanes>
      <Lanes track="t2"><Clips>
        <Clip time="0" duration="4"><Notes><Note time="0" duration="1" key="60" vel="0.5"/><Note time="2" duration="0.5" key="67" vel="1"/></Notes></Clip>
      </Clips></Lanes>
    </Lanes>
    <Markers><Marker time="8" name="Drop"/></Markers>
  </Arrangement>
</Project>`;
    const zip = new Uint8Array(await (await zipFiles([{ name: "project.xml", blob: new Blob([xml]) }, { name: "audio/loop.wav", blob: new Blob([new Uint8Array([1, 2, 3])]) }])).arrayBuffer());
    expect(readZip(zip).map((e) => e.name)).toEqual(["project.xml", "audio/loop.wav"]);
    const p = await parseProject("x.dawproject", zip);
    expect(p).toMatchObject({ format: "DAWproject", tempo: 90, meter: [6, 8] });
    expect(p.tracks.map((t) => [t.name, t.kind])).toEqual([["Drums", "audio"], ["Keys", "midi"]]);
    expect(p.tracks[0]).toMatchObject({ volume: 0.5, pan: -0.5, mute: true, color: "#ff0000" });
    const beat = 60 / 90;
    const audio = p.tracks[0].clips[0];
    expect(audio).toMatchObject({ start: 4 * beat, offset: 2 * beat, fadeIn: 0.05 });
    expect(audio.length).toBeCloseTo(8 * beat);
    expect(audio.kind === "audio" && (await (await audio.media.data!()).arrayBuffer()).byteLength).toBe(3);
    const notes = p.tracks[1].clips[0];
    expect(notes.kind === "midi" && notes.notes.map((n) => [n.pitch, n.time])).toEqual([[60, 0], [67, 2 * beat]]);
    expect(p.markers).toEqual([{ time: 8 * beat, name: "Drop" }]);
  });
});

describe("Ardour", () => {
  it("reads routes, playlists and regions in samples and superclock", async () => {
    const xml = `<Session version="7003" name="Demo" sample-rate="48000">
  <Sources><Source name="Gtr-1.wav" type="audio" id="s1"/></Sources>
  <Locations><Location name="Intro" start="a282240000" end="a282240000" flags="IsMark"/></Locations>
  <Playlists><Playlist id="p1" name="Gtr"><Region name="Gtr-1" position="a564480000" length="a282240000" start="a141120000" scale-amplitude="0.5" source-0="s1"/></Playlist></Playlists>
  <Routes><Route name="Gtr" audio-playlist="p1"><PresentationInfo flags="AudioTrack"/><Controllable name="gaincontrol" value="0.8"/><Controllable name="pan-azimuth" value="0.75"/></Route>
  <Route name="Master"><PresentationInfo flags="MasterOut"/></Route></Routes>
  <TempoMap><Tempos><Tempo npm="132"/></Tempos><Meters><Meter divisions-per-bar="3" note-value="4"/></Meters></TempoMap>
</Session>`;
    const p = await parseProject("Demo.ardour", enc(xml));
    expect(p).toMatchObject({ tempo: 132, meter: [3, 4], markers: [{ time: 1, name: "Intro" }] });
    expect(p.tracks).toHaveLength(1);
    expect(p.tracks[0]).toMatchObject({ name: "Gtr", volume: 0.8, pan: 0.5 });
    expect(p.tracks[0].clips[0]).toMatchObject({ start: 2, length: 1, offset: 0.5, gain: 0.5 });
  });
});

describe("Ableton Live", () => {
  it("reads arrangement clips from the gzipped set", async () => {
    const xml = `<?xml version="1.0"?><Ableton><LiveSet>
<Tracks>
 <AudioTrack Id="1"><Name><EffectiveName Value="Beat"/><UserName Value=""/></Name>
  <DeviceChain><Mixer><Volume><Manual Value="0.5"/></Volume><Pan><Manual Value="0.2"/></Pan><Speaker><Manual Value="false"/></Speaker></Mixer>
  <MainSequencer><Sample><ArrangerAutomation><Events>
   <AudioClip Time="8"><CurrentStart Value="8"/><CurrentEnd Value="16"/><Loop><LoopStart Value="0"/><LoopEnd Value="8"/><StartRelative Value="0"/></Loop><Name Value="Break"/>
    <SampleRef><FileRef><RelativePath Value="Samples/Imported/break.wav"/><Name Value="break.wav"/></FileRef></SampleRef>
    <IsWarped Value="true"/><WarpMarkers><WarpMarker SecTime="0" BeatTime="0"/><WarpMarker SecTime="4" BeatTime="8"/></WarpMarkers></AudioClip>
  </Events></ArrangerAutomation></Sample></MainSequencer></DeviceChain></AudioTrack>
 <MidiTrack Id="2"><Name><EffectiveName Value="Bass"/></Name><DeviceChain><Mixer/><MainSequencer><ClipTimeable><ArrangerAutomation><Events>
   <MidiClip Time="0"><CurrentStart Value="0"/><CurrentEnd Value="4"/><Loop><LoopStart Value="0"/><LoopEnd Value="4"/><StartRelative Value="0"/></Loop>
    <Notes><KeyTracks><KeyTrack><Notes><MidiNoteEvent Time="1" Duration="0.5" Velocity="127"/></Notes><MidiKey Value="36"/></KeyTrack></KeyTracks></Notes></MidiClip>
 </Events></ArrangerAutomation></ClipTimeable></MainSequencer></DeviceChain></MidiTrack>
</Tracks>
<MasterTrack><DeviceChain><Mixer><Tempo><Manual Value="120"/></Tempo></Mixer></DeviceChain></MasterTrack>
<Locators><Locators><Locator><Time Value="4"/><Name Value="B"/></Locator></Locators></Locators>
</LiveSet></Ableton>`;
    const p = await parseProject("Set.als", await gzip(xml));
    expect(p.format).toBe("Ableton Live");
    expect(p.tracks.map((t) => [t.name, t.kind])).toEqual([["Beat", "audio"], ["Bass", "midi"]]);
    expect(p.tracks[0]).toMatchObject({ volume: 0.5, pan: 0.2, mute: true });
    expect(p.tracks[0].clips[0]).toMatchObject({ start: 4, length: 4, offset: 0, name: "Break" });
    const c = p.tracks[0].clips[0];
    expect(c.kind === "audio" && c.media.path).toBe("Samples/Imported/break.wav");
    const n = p.tracks[1].clips[0];
    expect(n.kind === "midi" && n.notes[0]).toEqual({ pitch: 36, velocity: 1, time: 0.5, length: 0.25 });
    expect(p.markers).toEqual([{ time: 2, name: "B" }]);
  });
  it("unrolls looped clips into one clip per pass", async () => {
    // A 2-beat loop that starts half a beat in, stretched to 5 beats on the arrangement.
    expect(clipSegments(0, 5, true, 0, 2, 0.5)).toEqual([
      { at: 0, content: 0.5, beats: 1.5 }, { at: 1.5, content: 0, beats: 2 }, { at: 3.5, content: 0, beats: 1.5 },
    ]);
    expect(clipSegments(0, 2, true, 0, 4, 0)).toEqual([{ at: 0, content: 0, beats: 2 }]);
    const xml = `<?xml version="1.0"?><Ableton><LiveSet><Tracks>
 <MidiTrack Id="2"><Name><EffectiveName Value="Hat"/></Name><DeviceChain><Mixer/><MainSequencer><ClipTimeable><ArrangerAutomation><Events>
   <MidiClip Time="0"><CurrentStart Value="0"/><CurrentEnd Value="4"/><Loop><LoopStart Value="0"/><LoopEnd Value="1"/><StartRelative Value="0"/><LoopOn Value="true"/></Loop>
    <Notes><KeyTracks><KeyTrack><Notes><MidiNoteEvent Time="0.5" Duration="0.25" Velocity="100"/></Notes><MidiKey Value="42"/></KeyTrack></KeyTracks></Notes></MidiClip>
 </Events></ArrangerAutomation></ClipTimeable></MainSequencer></DeviceChain></MidiTrack>
 <AudioTrack Id="1"><Name><EffectiveName Value="Loop"/></Name><DeviceChain><Mixer/><MainSequencer><Sample><ArrangerAutomation><Events>
   <AudioClip Time="0"><CurrentStart Value="0"/><CurrentEnd Value="4"/><Loop><LoopStart Value="2"/><LoopEnd Value="4"/><StartRelative Value="0"/><LoopOn Value="true"/></Loop>
    <SampleRef><FileRef><RelativePath Value="loop.wav"/></FileRef></SampleRef><IsWarped Value="true"/>
    <WarpMarkers><WarpMarker SecTime="0" BeatTime="0"/><WarpMarker SecTime="2" BeatTime="4"/></WarpMarkers></AudioClip>
 </Events></ArrangerAutomation></Sample></MainSequencer></DeviceChain></AudioTrack>
</Tracks><MasterTrack><DeviceChain><Mixer><Tempo><Manual Value="120"/></Tempo></Mixer></DeviceChain></MasterTrack></LiveSet></Ableton>`;
    const p = await parseProject("Set.als", await gzip(xml));
    const hats = p.tracks[0].clips;
    expect(hats.map((c) => c.start)).toEqual([0, 0.5, 1, 1.5]);
    expect(hats.every((c) => c.kind === "midi" && c.notes.length === 1 && c.notes[0].time === 0.25)).toBe(true);
    const loops = p.tracks[1].clips;
    expect(loops.map((c) => [c.start, c.length, c.kind === "audio" && c.offset])).toEqual([[0, 1, 1], [1, 1, 1]]);
    expect(p.report.some((l) => /2 looped clips unrolled/.test(l.text))).toBe(true);
  });
});

describe("other open formats", () => {
  it("places LMMS Beat/Bassline patterns where their tracks are used", async () => {
    const xml = `<lmms-project><head bpm="120"/><song><trackcontainer>
<track type="1" name="Beat A"><bbtrack><trackcontainer type="bbtrackcontainer">
  <track type="0" name="Kick"><instrumenttrack vol="100"><instrument name="audiofileprocessor"/></instrumenttrack>
    <pattern pos="0" len="192" steps="16"><note pos="0" len="-192" key="57" vol="100"/><note pos="96" len="-192" key="57" vol="50"/></pattern>
    <pattern pos="192" len="192" steps="16"><note pos="48" len="-192" key="57" vol="100"/></pattern>
  </track>
</trackcontainer></bbtrack><bbtco pos="0" len="384"/></track>
<track type="1" name="Beat B"><bbtrack><trackcontainer/></bbtrack><bbtco pos="384" len="192"/></track>
</trackcontainer></song></lmms-project>`;
    const p = await parseProject("x.mmp", enc(xml));
    expect(p.tracks).toHaveLength(1);
    const kick = p.tracks[0];
    expect(kick).toMatchObject({ name: "Kick (beat editor)", kind: "midi", drums: true });
    // Beat A plays two bars (2 s at 120 BPM): pattern 0 twice. Beat B plays pattern 1 once.
    expect(kick.clips.map((c) => [c.name, c.start, c.length])).toEqual([["Beat A", 0, 2], ["Beat A", 2, 2], ["Beat B", 4, 2]]);
    const [first, , last] = kick.clips;
    expect(first.kind === "midi" && first.notes.map((n) => n.time)).toEqual([0, 1]);
    expect(first.kind === "midi" && first.notes[0].length).toBeCloseTo(0.125);
    expect(last.kind === "midi" && last.notes.map((n) => n.time)).toEqual([0.5]);
  });
  it("reads LMMS patterns and sample tracks", async () => {
    const xml = `<lmms-project><head bpm="120" timesig_numerator="4" timesig_denominator="4"/><song><trackcontainer>
<track type="0" name="Lead"><instrumenttrack vol="50" pan="-100"><instrument name="tripleoscillator"/></instrumenttrack><pattern pos="192" len="192" name="A"><note pos="0" len="48" key="57" vol="100"/></pattern></track>
<track type="2" name="Loops"><sampletrack vol="100"/><sampletco pos="0" len="384" src="samples/loop.ogg"/></track>
</trackcontainer></song></lmms-project>`;
    const p = await parseProject("x.mmp", enc(xml));
    expect(p.tracks[0]).toMatchObject({ kind: "midi", volume: 0.5, pan: -1 });
    const pat = p.tracks[0].clips[0];
    expect(pat).toMatchObject({ start: 2, length: 2 });
    expect(pat.kind === "midi" && pat.notes[0]).toEqual({ pitch: 69, velocity: 1, time: 0, length: 0.5 });
    expect(p.tracks[1].clips[0]).toMatchObject({ start: 0, length: 4 });
  });
  it("reads OpenTimelineIO audio tracks with gaps", async () => {
    const rt = (v: number) => ({ OTIO_SCHEMA: "RationalTime.1", value: v, rate: 48000 });
    const otio = {
      OTIO_SCHEMA: "Timeline.1",
      name: "Edit",
      tracks: {
        OTIO_SCHEMA: "Stack.1",
        children: [
          { OTIO_SCHEMA: "Track.1", kind: "Video", children: [] },
          {
            OTIO_SCHEMA: "Track.1",
            kind: "Audio",
            name: "A1",
            children: [
              { OTIO_SCHEMA: "Gap.1", source_range: { start_time: rt(0), duration: rt(48000) } },
              { OTIO_SCHEMA: "Clip.1", name: "dialog", source_range: { start_time: rt(96000), duration: rt(24000) }, media_reference: { OTIO_SCHEMA: "ExternalReference.1", target_url: "file:///media/Dialog%2001.wav" } },
            ],
          },
        ],
      },
    };
    const p = await parseProject("cut.otio", enc(JSON.stringify(otio)));
    expect(p.tracks).toHaveLength(1);
    const c = p.tracks[0].clips[0];
    expect(c).toMatchObject({ start: 1, length: 0.5, offset: 2 });
    expect(c.kind === "audio" && c.media.name).toBe("Dialog 01.wav");
  });
  it("reads Audition sessions", async () => {
    const xml = `<sesx><session sampleRate="48000"><tracks><audioTrack><trackParameters><name>VO</name></trackParameters><audioClip name="vo" fileID="0" startPoint="48000" endPoint="96000" sourceInPoint="24000"/></audioTrack></tracks></session><files><file id="0" absolutePath="D:/vo.wav"/></files></sesx>`;
    const p = await parseProject("x.sesx", enc(xml));
    expect(p.tracks[0].clips[0]).toMatchObject({ start: 1, length: 1, offset: 0.5 });
  });
  it("reads CMX 3600 audio events", async () => {
    const edl = `TITLE: Reel 1
FCM: NON-DROP FRAME
001  AX       A     C        00:00:01:00 00:00:03:00 01:00:00:00 01:00:02:00
* FROM CLIP NAME: music.wav
002  AX       V     C        00:00:00:00 00:00:01:00 01:00:02:00 01:00:03:00
003  AX       A2    C        00:00:00:00 00:00:01:15 01:00:02:00 01:00:03:15
* FROM CLIP NAME: fx.wav`;
    const p = await parseProject("x.edl", enc(edl));
    expect(p.name).toBe("Reel 1");
    expect(p.tracks).toHaveLength(2);
    expect(p.tracks[0].clips[0]).toMatchObject({ start: 0, length: 2, offset: 1 });
    expect(p.tracks[1].clips[0]).toMatchObject({ start: 2, length: 1.5 });
  });
  it("turns EDL dissolves into crossfades and reads stereo and extra channels", async () => {
    const edl = `TITLE: Mix
001  MUSIC    AA    C        00:00:00:00 00:00:04:00 00:00:00:00 00:00:04:00
* FROM CLIP NAME: a.wav
002  MUSIC    AA    C        00:00:04:00 00:00:04:00 00:00:04:00 00:00:04:00
002  OTHER    AA    D    030 00:00:10:00 00:00:14:00 00:00:04:00 00:00:08:00
* FROM CLIP NAME: b.wav
003  FX       A     C        00:00:00:00 00:00:02:00 00:00:08:00 00:00:10:00
AUD  3
* FROM CLIP NAME: hit.wav
M2   OTHER       050.0                00:00:10:00`;
    const p = await parseProject("x.edl", enc(edl));
    expect(p.tracks.map((t) => t.name)).toEqual(["Audio 1", "Audio 2", "Audio 3"]);
    const [a, b, hit] = p.tracks[0].clips;
    expect(a).toMatchObject({ name: "a.wav", start: 0, length: 5, fadeOut: 1 });
    expect(b).toMatchObject({ name: "b.wav", start: 4, length: 4, offset: 10, fadeIn: 1 });
    expect(hit).toMatchObject({ name: "hit.wav", start: 8 });
    expect(p.tracks[1].clips).toHaveLength(2);
    expect(p.tracks[2].clips.map((c) => c.name)).toEqual(["hit.wav"]);
    expect(p.report.some((l) => /speed change/.test(l.text))).toBe(true);
    expect(p.report.some((l) => /1 dissolve imported as crossfades/.test(l.text))).toBe(true);
  });
  it("reads drop-frame EDL timecode at 29.97 and infers 25 fps lists", async () => {
    expect(timecodeSeconds("00:01:00;02", 30000 / 1001, true)).toBeCloseTo(60 * 1.001 - 0.002, 2);
    expect(timecodeSeconds("00:10:00;00", 30000 / 1001, true)).toBeCloseTo(600, 1);
    const edl = `001  AX  A  C  00:00:00:00 00:00:01:24 00:00:00:00 00:00:01:24
* FROM CLIP NAME: pal.wav`;
    const p = await parseProject("x.edl", enc(edl));
    expect(p.tracks[0].clips[0].length).toBeCloseTo(1.96, 5);
    expect(edlChannels("A1/A2")).toEqual([1, 2]);
    expect(edlChannels("V")).toEqual([]);
    expect(edlChannels("B")).toEqual([1]);
  });
});

describe("AAF", () => {
  it("follows a composition through master and source mobs to embedded audio", async () => {
    // File source mob with PCM descriptor and embedded essence
    const pcm = obj(0x48, [0x3d03, 0x82, rational(48000, 1)], [0x3d07, 0x82, u32(1)], [0x3d01, 0x82, u32(16)]);
    const fileMob = obj(0x37, [0x4401, 0x82, mobId(3)], [0x4402, 0x82, utf16z("Kick.wav")]);
    strongRef(fileMob, 0x4701, "EssenceDescription-4701", pcm);
    const fileSlot = obj(0x3b, [0x4801, 0x82, u32(1)], [0x4b01, 0x82, rational(48000, 1)]);
    strongRef(fileSlot, 0x4803, "Segment-4803", obj(0x11, [0x0201, 0x02, soundDef()], [0x0202, 0x82, i64(96000)], [0x1101, 0x82, new Uint8Array(32)]));
    vectorRef(fileMob, 0x4403, "Slots-4403", [fileSlot]);
    // Master mob points at the file mob, 0.5 s in.
    const master = obj(0x36, [0x4401, 0x82, mobId(2)], [0x4402, 0x82, utf16z("Kick")]);
    const mSlot = obj(0x3b, [0x4801, 0x82, u32(1)], [0x4b01, 0x82, rational(48000, 1)]);
    strongRef(mSlot, 0x4803, "Segment-4803", obj(0x11, [0x0201, 0x02, soundDef()], [0x0202, 0x82, i64(48000)], [0x1101, 0x82, mobId(3)], [0x1102, 0x82, u32(1)], [0x1201, 0x82, i64(24000)]));
    vectorRef(master, 0x4403, "Slots-4403", [mSlot]);
    // Composition: filler 1 s, then a clip of 0.25 s starting 0.1 s into the master clip, inside a gain operation.
    const comp = obj(0x35, [0x4401, 0x82, mobId(1)], [0x4402, 0x82, utf16z("Mix")]);
    const cSlot = obj(0x3b, [0x4801, 0x82, u32(1)], [0x4802, 0x82, utf16z("Drums")], [0x4b01, 0x82, rational(25, 1)]);
    const seq = obj(0x0f, [0x0201, 0x02, soundDef()], [0x0202, 0x82, i64(50)]);
    const filler = obj(0x09, [0x0201, 0x02, soundDef()], [0x0202, 0x82, i64(25)]);
    const clip = obj(0x11, [0x0201, 0x02, soundDef()], [0x0202, 0x82, i64(10)], [0x1101, 0x82, mobId(2)], [0x1102, 0x82, u32(1)], [0x1201, 0x82, i64(4800)], [0x1202, 0x82, i64(2)]);
    const op = obj(0x0a, [0x0201, 0x02, soundDef()], [0x0202, 0x82, i64(10)]);
    vectorRef(op, 0x0b02, "InputSegments-b02", [clip]);
    vectorRef(op, 0x0b03, "Parameters-b03", [obj(0x3d, [0x4d01, 0x82, rational(1, 2)])]);
    vectorRef(seq, 0x1001, "Components-1001", [filler, op]);
    strongRef(cSlot, 0x4803, "Segment-4803", seq);
    vectorRef(comp, 0x4403, "Slots-4403", [cSlot]);
    // Content storage with mobs and essence data
    const content = obj(0x18);
    vectorRef(content, 0x1901, "Mobs-1901", [comp, master, fileMob], true);
    const essence = obj(0x23, [0x2701, 0x82, mobId(3)], [0x2702, 0x42, concat([new Uint8Array([0x55]), utf16z("Data-2702")])]);
    essence.nodes.push({ name: "Data-2702", data: new Uint8Array(new Int16Array([0, 1000, -1000, 0]).buffer) });
    vectorRef(content, 0x1902, "EssenceData-1902", [essence], true);
    const header = obj(0x2f);
    strongRef(header, 0x3b03, "Content-3b03", content);
    const root = obj(undefined);
    strongRef(root, 0x0002, "Header-2", header);
    const file = writeCfb({ ...aafNode("Root Entry", root) });

    const p = await parseProject("mix.aaf", file);
    expect(p.format).toBe("AAF");
    expect(p.name).toBe("Mix");
    expect(p.tracks).toHaveLength(1);
    expect(p.tracks[0].name).toBe("Drums");
    const c = p.tracks[0].clips[0];
    expect(c).toMatchObject({ start: 1, length: 0.4, gain: 0.5, fadeIn: 0.08 });
    expect(c.kind === "audio" && c.offset).toBeCloseTo(0.6);
    const wav = new Uint8Array(await (await (c.kind === "audio" ? c.media.data!() : new Blob())).arrayBuffer());
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(48000);
    expect(wav.length).toBe(44 + 8);
  });
});

describe("OMF", () => {
  it("reads a composition with embedded WAVE media", async () => {
    const names = ["OMFI:OOBJ:ObjClass", "OMFI:HEAD:ByteOrder", "OMFI:MOBJ:MobID", "OMFI:MOBJ:Name", "OMFI:MOBJ:Slots", "OMFI:MSLT:Segment", "OMFI:MSLT:EditRate", "OMFI:MSLT:TrackDesc", "OMFI:TRKD:TrackID", "OMFI:TRKD:TrackName", "OMFI:CPNT:Length", "OMFI:SEQU:Components", "OMFI:SCLP:SourceID", "OMFI:SCLP:SourceTrackID", "OMFI:SCLP:StartTime", "OMFI:MDAT:MobID", "OMFI:WAVE:data", "OMFI:SMOB:MediaDescription"];
    const id = (n: string) => 100 + names.indexOf(n);
    const defs = names.map((n) => ({ id: id(n), props: [{ prop: 2, type: 3, value: ascii(n) }] }));
    const P = (n: string, value: Uint8Array) => ({ prop: id(n), type: 50, value });
    const uid = (n: number) => concat([u32(1), u32(2), u32(n)]);
    const wav = concat([new TextEncoder().encode("RIFF"), new Uint8Array(40)]);
    const objects = [
      ...defs,
      { id: 1000, props: [P("OMFI:OOBJ:ObjClass", ascii("HEAD")), P("OMFI:HEAD:ByteOrder", u16(0x4949))] },
      { id: 1001, props: [P("OMFI:OOBJ:ObjClass", ascii("CMOB")), P("OMFI:MOBJ:MobID", uid(1)), P("OMFI:MOBJ:Name", ascii("Show")), P("OMFI:MOBJ:Slots", u32(1002))] },
      { id: 1002, props: [P("OMFI:OOBJ:ObjClass", ascii("MSLT")), P("OMFI:MSLT:Segment", u32(1004)), P("OMFI:MSLT:EditRate", rational(48000, 1)), P("OMFI:MSLT:TrackDesc", u32(1003))] },
      { id: 1003, props: [P("OMFI:OOBJ:ObjClass", ascii("TRKD")), P("OMFI:TRKD:TrackID", u32(1)), P("OMFI:TRKD:TrackName", ascii("Dialog"))] },
      { id: 1004, props: [P("OMFI:OOBJ:ObjClass", ascii("SEQU")), P("OMFI:SEQU:Components", concat([u32(1005), u32(1006)]))] },
      { id: 1005, props: [P("OMFI:OOBJ:ObjClass", ascii("FILL")), P("OMFI:CPNT:Length", u32(48000))] },
      { id: 1006, props: [P("OMFI:OOBJ:ObjClass", ascii("SCLP")), P("OMFI:CPNT:Length", u32(24000)), P("OMFI:SCLP:SourceID", uid(2)), P("OMFI:SCLP:SourceTrackID", u32(1)), P("OMFI:SCLP:StartTime", u32(12000))] },
      { id: 1007, props: [P("OMFI:OOBJ:ObjClass", ascii("SMOB")), P("OMFI:MOBJ:MobID", uid(2)), P("OMFI:MOBJ:Name", ascii("line 4")), P("OMFI:MOBJ:Slots", u32(1008))] },
      { id: 1008, props: [P("OMFI:OOBJ:ObjClass", ascii("MSLT")), P("OMFI:MSLT:EditRate", rational(48000, 1))] },
      { id: 1009, props: [P("OMFI:OOBJ:ObjClass", ascii("WAVE")), P("OMFI:MDAT:MobID", uid(2)), P("OMFI:WAVE:data", wav)] },
    ];
    const p = await parseProject("show.omf", writeBento(objects));
    expect(p.tracks).toHaveLength(1);
    expect(p.tracks[0].name).toBe("Dialog");
    const c = p.tracks[0].clips[0];
    expect(c).toMatchObject({ start: 1, length: 0.5, offset: 0.25 });
    expect(c.kind === "audio" && !!c.media.data).toBe(true);
  });
});

describe("closed formats", () => {
  it("unscrambles Pro Tools sessions and finds the audio files", async () => {
    const plain = concat([new Uint8Array(0x12), new Uint8Array([0x05, 0x2b]), new Uint8Array(9000), new TextEncoder().encode("\x00\x00\x0a\x00\x00\x00Vox_01.wav\x09\x00\x00\x00Gtr L.aif\x00".repeat(3))]);
    const scrambled = unscramblePtx(plain); // XOR is its own inverse
    expect(scrambled).not.toEqual(plain);
    const p = await parseProject("Session.ptx", scrambled);
    expect(p.support).toBe("media");
    expect(p.tracks.map((t) => t.name).sort()).toEqual(["Gtr L", "Vox_01"]);
  });
  it("reads FL Studio tempo and samples", async () => {
    const text = (id: number, s: string) => concat([new Uint8Array([id, s.length * 2 + 2]), utf16z(s)]);
    const events = concat([new Uint8Array([199, 7]), new TextEncoder().encode("20.8.4\0"), new Uint8Array([156]), u32(128000), text(196, "C:\\Samples\\kick.wav")]);
    const flp = concat([new TextEncoder().encode("FLhd"), u32(6), u16(0), u16(1), u16(96), new TextEncoder().encode("FLdt"), u32(events.length), events]);
    const p = await parseProject("beat.flp", flp);
    expect(p.tempo).toBe(128);
    expect(p.tracks.map((t) => t.name)).toEqual(["kick"]);
  });
  it("explains formats it cannot read and keeps their audio", async () => {
    const p = await parseProject("Song.logicx", new Uint8Array(0), ["Song.logicx/Media/Audio Files/Bass#01.wav", "Song.logicx/Alternatives/000/ProjectData"]);
    expect(p.support).toBe("media");
    expect(p.tracks.map((t) => t.name)).toEqual(["Bass#01"]);
    expect(p.report.some((l) => /AAF/.test(l.text))).toBe(true);
    await expect(parseProject("x.unknown", enc("hello"))).rejects.toThrow(/does not recognise/);
    expect(formatFor("a.RPP")?.id).toBe("reaper");
  });
});

describe("building a session", () => {
  it("places resolved audio, keeps MIDI and reports missing files", async () => {
    const p = await parseProject("Song.rpp", enc(`<REAPER_PROJECT 0.1
  TEMPO 140 4 4
  <TRACK
    NAME "A"
    <ITEM
      POSITION -0.5
      LENGTH 10
      SOFFS 1
      <SOURCE WAVE
        FILE "a.wav"
      >
    >
    <ITEM
      POSITION 3
      LENGTH 1
      <SOURCE WAVE
        FILE "missing.wav"
      >
    >
  >
>`));
    let n = 0;
    const fresh = () => "x" + ++n;
    const source = { id: "src", name: "a.wav", duration: 4 };
    const media = new Map<string, DecodedMedia>([["a.wav", { source, buffer: {} as AudioBuffer, blob: new Blob() }]]);
    const { session, report, missing } = buildSession(p, media, fresh);
    expect(session.tempo).toBe(140);
    expect(session.tracks[0].clips).toHaveLength(1);
    expect(session.tracks[0].clips[0]).toMatchObject({ start: 0, offset: 1, length: 3 });
    expect(missing.map((m) => m.name)).toEqual(["missing.wav"]);
    expect(report.some((l) => l.level === "skipped" && /missing\.wav/.test(l.text))).toBe(true);
    expect(() => parseSession(JSON.parse(JSON.stringify(session)))).not.toThrow();
  });
});
