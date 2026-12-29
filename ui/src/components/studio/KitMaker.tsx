import { useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { splitClips } from "../../studio/edit";
import { instrumentFromPreset, noteName } from "../../studio/instrument";
import { KIT_FORMATS, buildKit, detectOnsets, equalSlices, gridSlices, snapToZero } from "../../studio/kit";
import type { KitPad } from "../../studio/kit";
import { newMidiClip } from "../../studio/midi";
import { beatSecondsAt, isMidi, newTrack } from "../../studio/model";
import type { Clip, Session, Track } from "../../studio/model";
import { zipFiles } from "../../studio/encode";
import { randomId } from "../../utils/randomId";
import { download } from "./studioPrefs";
import "./sequencing.css";

import { t as tl } from "../../i18n";
export type KitMakerApi = {
  session: Session;
  track?: Track;
  clip?: Clip;
  buffer: (sourceId: string) => AudioBuffer | undefined;
  change: (next: Session, label: string) => void;
  select: (trackId: string, clipIds: string[]) => void;
  audition: (channels: Float32Array[] | null, rate: number) => void;
};

type Mode = "transients" | "equal" | "grid" | "manual";
const W = 640;
const H = 96;
const GRID = [
  { label: "1 bar", beats: 4 },
  { label: "1/2", beats: 2 },
  { label: "1/4", beats: 1 },
  { label: "1/8", beats: 0.5 },
  { label: "1/16", beats: 0.25 },
];
const channelsOf = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i));

/** Slices audio clips and builds sample kits for software and hardware samplers. */
export function KitMaker({ api }: { api: KitMakerApi }) {
  const { session: s, clip: c, track: t } = api;
  const audio = c && !isMidi(c) ? c : undefined;
  const buffer = audio ? api.buffer(audio.sourceId) : undefined;
  const [mode, setMode] = useState<Mode>("transients");
  const [sensitivity, setSensitivity] = useState(0.5);
  const [parts, setParts] = useState(8);
  const [gridBeats, setGridBeats] = useState(1);
  const [manual, setManual] = useState<{ clip: string; cuts: number[] } | null>(null);
  const [pads, setPads] = useState<KitPad[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [formatId, setFormatId] = useState("sfz");
  const [kitName, setKitName] = useState("My kit");
  const [normalize, setNormalize] = useState(false);
  const [message, setMessage] = useState("");
  const svg = useRef<SVGSVGElement>(null);

  // Slice points in seconds from the clip's start.
  const auto = useMemo(() => {
    if (!audio || !buffer) return [];
    const from = Math.floor(audio.offset * buffer.sampleRate);
    const to = Math.min(buffer.length, Math.ceil((audio.offset + audio.length) * buffer.sampleRate));
    const window = channelsOf(buffer).map((ch) => ch.subarray(from, to));
    let cuts: number[];
    if (mode === "equal") cuts = equalSlices(audio.length, parts);
    else if (mode === "grid") cuts = gridSlices(audio.length, beatSecondsAt(s, audio.start) * gridBeats);
    else cuts = detectOnsets(window, buffer.sampleRate, sensitivity);
    return snapToZero(cuts, window[0], buffer.sampleRate);
  }, [audio, buffer, mode, parts, gridBeats, sensitivity, s]);
  const cuts = mode === "manual" && manual && manual.clip === audio?.id ? manual.cuts : auto;

  const peaks = useMemo(() => {
    if (!audio || !buffer) return "";
    const data = buffer.getChannelData(0);
    const rate = buffer.sampleRate;
    let d = "";
    for (let x = 0; x < W; x++) {
      const a = Math.floor((audio.offset + (x / W) * audio.length) * rate);
      const b = Math.max(a + 1, Math.floor((audio.offset + ((x + 1) / W) * audio.length) * rate));
      let lo = 0, hi = 0;
      for (let i = a; i < b && i < data.length; i += Math.max(1, Math.floor((b - a) / 64))) {
        lo = Math.min(lo, data[i]);
        hi = Math.max(hi, data[i]);
      }
      d += `M${x},${H / 2 - hi * (H / 2 - 2)}L${x},${H / 2 - lo * (H / 2 - 2)}`;
    }
    return d;
  }, [audio, buffer]);

  /** Every audio source in the project as a pad (Library files added to the project included). */
  function addAllSources() {
    const add = s.sources
      .filter((x) => x.kind !== "video" && api.buffer(x.id))
      .map((x): KitPad => ({ id: randomId(), name: x.name.replace(/\.[a-z0-9]{2,4}$/i, ""), sourceId: x.id, start: 0, end: x.duration, root: 60, gain: 1 }));
    setPads((p) => [...p, ...add].slice(0, 128));
  }
  const addAll = (
    <button type="button" className="daw-button" onClick={addAllSources} title={tl("Add every sound in the project as a pad, such as files added from a Library search or collection")}>
      {tl("Add every project sound to kit")}
    </button>
  );

  if (!audio || !buffer) {
    return (
      <section className="seq-panel kit-panel" aria-label={tl("Sample kits")}>
        <p className="daw-hint">{tl("Select an audio clip to slice it. Slices go to the timeline, a slice sampler, or a kit for software and hardware samplers.")}</p>
        <div className="seq-bar">{addAll}</div>
        {pads.length > 0 && kitList()}
      </section>
    );
  }

  const ranges = cuts.map((start, i) => ({ start, end: cuts[i + 1] ?? audio.length }));

  function editManual(e: ReactPointerEvent<SVGSVGElement>) {
    if (!audio) return;
    const r = e.currentTarget.getBoundingClientRect();
    const time = ((e.clientX - r.left) / r.width) * audio.length;
    const base = manual && manual.clip === audio.id ? manual.cuts : cuts;
    const near = base.findIndex((x) => Math.abs(x - time) / audio.length < 0.01);
    const next = near > 0 ? base.filter((_, i) => i !== near) : near === 0 ? base : [...base, time].sort((a, b) => a - b);
    setMode("manual");
    setManual({ clip: audio.id, cuts: next });
  }

  function play(start: number, end: number) {
    if (!audio || !buffer) return;
    const from = Math.floor((audio.offset + start) * buffer.sampleRate);
    const to = Math.floor((audio.offset + end) * buffer.sampleRate);
    api.audition(channelsOf(buffer).map((ch) => ch.slice(from, to)), buffer.sampleRate);
  }

  function splitAtSlices() {
    if (!audio) return;
    let next = s;
    const ids = [audio.id];
    for (const cut of cuts.slice(1)) {
      const { session, created } = splitClips(next, ids, audio.start + cut, randomId);
      next = session;
      ids.push(...created);
    }
    api.change(next, "Split at slices");
    if (t) api.select(t.id, ids);
  }

  /** A MIDI track whose sampler plays one slice per key, with a clip that plays them back in the original order. */
  function sliceSampler() {
    if (!audio || !buffer) return;
    const inst = instrumentFromPreset("Sampler");
    inst.sample = audio.sourceId;
    inst.params.root = 36;
    inst.params.attack = 0.001;
    inst.params.release = 0.03;
    inst.slices = cuts.map((x) => (audio.offset + x) / buffer.duration).filter((x) => x < 1);
    inst.params.end = Math.min(1, (audio.offset + audio.length) / buffer.duration);
    const track = newTrack(randomId(), audio.name + " slices", s.tracks.length, "midi");
    track.instrument = inst;
    const clip = newMidiClip(randomId(), audio.start, audio.length, audio.name + " slices");
    clip.notes = ranges.map((r, i) => ({ pitch: 36 + i, velocity: 0.8, time: r.start, length: Math.max(0.01, r.end - r.start) }));
    track.clips = [clip];
    api.change({ ...s, tracks: [...s.tracks, track] }, "Make a slice sampler");
    api.select(track.id, [clip.id]);
    setMessage(`Slices play from ${noteName(36)} up: ${ranges.length} keys.`);
  }

  function addSlicesToKit() {
    if (!audio) return;
    const add = ranges.map((r, i): KitPad => ({
      id: randomId(),
      name: `${audio.name} ${i + 1}`,
      sourceId: audio.sourceId,
      start: audio.offset + r.start,
      end: audio.offset + r.end,
      root: 60,
      gain: audio.gain,
    }));
    setPads((p) => [...p, ...add].slice(0, 128));
  }

  function addClipToKit() {
    if (!audio) return;
    setPads((p) => [...p, { id: randomId(), name: audio.name, sourceId: audio.sourceId, start: audio.offset, end: audio.offset + audio.length, root: 60, gain: audio.gain }].slice(0, 128));
  }

  function kitList() {
    const format = KIT_FORMATS.find((f) => f.id === formatId) ?? KIT_FORMATS[0];
    const pad = pads.find((p) => p.id === picked);
    async function exportKit() {
      setMessage("");
      const files = await buildKit(kitName, pads, (id) => {
        const b = api.buffer(id);
        return b ? { channels: channelsOf(b), rate: b.sampleRate } : undefined;
      }, format, { normalize });
      if (!files.length) {
        setMessage("None of the pads has audio loaded.");
        return;
      }
      download(await zipFiles(files), (kitName.replace(/[^\p{L}\p{N} ._-]/gu, "_") || "kit") + ".zip");
      setMessage(`Saved ${files.length} files.`);
    }
    const setPad = (patch: Partial<KitPad>) => setPads((list) => list.map((p) => (p.id === picked ? { ...p, ...patch } : p)));
    return (
      <div className="kit-pads">
        <header className="seq-bar">
          <b>{tl("Kit ·")}{" "}{pads.length} pads</b>
          <label className="daw-field">
            <span>{tl("Name")}</span>
            <input type="text" aria-label={tl("Kit name")} value={kitName} maxLength={60} onChange={(e) => setKitName(e.currentTarget.value)} />
          </label>
          <button type="button" className="daw-button" onClick={() => { setPads([]); setPicked(null); }}>
            {tl("Clear kit")}
          </button>
        </header>
        <ol className="kit-grid">
          {pads.map((p, i) => (
            <li key={p.id}>
              <button type="button" className={"kit-pad" + (p.id === picked ? " is-picked" : "") + (p.loop ? " is-loop" : "")} onClick={() => {
                setPicked(p.id);
                const b = api.buffer(p.sourceId);
                if (b) api.audition(channelsOf(b).map((ch) => ch.slice(Math.floor(p.start * b.sampleRate), Math.floor(p.end * b.sampleRate))), b.sampleRate);
              }}>
                <small>{i + 1}</small>
                {p.name}
              </button>
            </li>
          ))}
        </ol>
        {pad && (
          <div className="kit-pad-editor" role="group" aria-label={"Pad " + pad.name}>
            <label className="daw-field">
              <span>{tl("Pad name")}</span>
              <input type="text" aria-label={tl("Pad name")} value={pad.name} maxLength={60} onChange={(e) => setPad({ name: e.currentTarget.value })} />
            </label>
            <label className="daw-field">
              <span>{tl("Root note")}</span>
              <input type="number" aria-label={tl("Pad root note")} min={0} max={127} value={pad.root} onChange={(e) => setPad({ root: Math.max(0, Math.min(127, e.currentTarget.valueAsNumber || 60)) })} />
            </label>
            <label className="daw-check">
              <input type="checkbox" checked={!!pad.loop} onChange={(e) => setPad({ loop: e.currentTarget.checked ? { start: (pad.end - pad.start) * 0.25, end: pad.end - pad.start } : undefined })} />
              {tl("Loop while held")}
            </label>
            {pad.loop && (
              <>
                <label className="daw-field">
                  <span>{tl("Loop start ·")}{" "}{pad.loop.start.toFixed(3)} s</span>
                  <input type="range" aria-label={tl("Loop start")} min={0} max={pad.end - pad.start} step={0.001} value={pad.loop.start} onChange={(e) => setPad({ loop: { start: Math.min(e.currentTarget.valueAsNumber, pad.loop!.end - 0.005), end: pad.loop!.end } })} />
                </label>
                <label className="daw-field">
                  <span>{tl("Loop end ·")}{" "}{pad.loop.end.toFixed(3)} s</span>
                  <input type="range" aria-label={tl("Loop end")} min={0} max={pad.end - pad.start} step={0.001} value={pad.loop.end} onChange={(e) => setPad({ loop: { start: pad.loop!.start, end: Math.max(e.currentTarget.valueAsNumber, pad.loop!.start + 0.005) } })} />
                </label>
              </>
            )}
            <button type="button" className="daw-button" onClick={() => { setPads((list) => list.filter((p) => p.id !== pad.id)); setPicked(null); }}>
              {tl("Remove pad")}
            </button>
          </div>
        )}
        <div className="seq-bar">
          <label className="daw-field">
            <span>{tl("Export as")}</span>
            <select aria-label={tl("Kit format")} value={formatId} onChange={(e) => setFormatId(e.currentTarget.value)}>
              {KIT_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
          <label className="daw-check">
            <input type="checkbox" checked={normalize} onChange={(e) => setNormalize(e.currentTarget.checked)} />
            {tl("Normalize each pad")}
          </label>
          <button type="button" className="daw-button daw-primary" disabled={!pads.length} onClick={() => void exportKit()}>
            {tl("Export kit")}
          </button>
        </div>
        <p className="daw-hint">{format.note}</p>
      </div>
    );
  }

  return (
    <section className="seq-panel kit-panel" aria-label={"Sample kits · " + audio.name}>
      <header className="seq-bar">
        <b>{audio.name}</b>
        <small>{cuts.length} slices</small>
        <label className="daw-field">
          <span>{tl("Slice by")}</span>
          <select aria-label={tl("Slice mode")} value={mode} onChange={(e) => setMode(e.currentTarget.value as Mode)}>
            <option value="transients">{tl("Transients")}</option>
            <option value="equal">{tl("Equal parts")}</option>
            <option value="grid">{tl("Beat grid")}</option>
            <option value="manual">{tl("By hand")}</option>
          </select>
        </label>
        {mode === "transients" && (
          <label className="daw-field">
            <span>{tl("Sensitivity ·")}{" "}{Math.round(sensitivity * 100)}%</span>
            <input type="range" aria-label={tl("Slice sensitivity")} min={0} max={1} step={0.01} value={sensitivity} onChange={(e) => setSensitivity(e.currentTarget.valueAsNumber)} />
          </label>
        )}
        {mode === "equal" && (
          <label className="daw-field">
            <span>{tl("Parts")}</span>
            <input type="number" aria-label={tl("Slice parts")} min={1} max={128} value={parts} onChange={(e) => setParts(Math.max(1, Math.min(128, e.currentTarget.valueAsNumber || 1)))} />
          </label>
        )}
        {mode === "grid" && (
          <label className="daw-field">
            <span>{tl("Every")}</span>
            <select aria-label={tl("Slice grid")} value={gridBeats} onChange={(e) => setGridBeats(Number(e.currentTarget.value))}>
              {GRID.map((g) => <option key={g.beats} value={g.beats}>{g.label}</option>)}
            </select>
          </label>
        )}
      </header>
      <svg ref={svg} className="kit-wave" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Waveform with ${cuts.length} slices. Click to add a slice, click a slice line to remove it.`} onPointerDown={editManual}>
        <path d={peaks} className="kit-peaks" />
        {ranges.map((r, i) => (
          <g key={i}>
            <line x1={(r.start / audio.length) * W} x2={(r.start / audio.length) * W} y1={0} y2={H} className="kit-cut" />
            <text x={(r.start / audio.length) * W + 3} y={11} className="kit-cut-label">{i + 1}</text>
          </g>
        ))}
      </svg>
      <div className="kit-slices" role="group" aria-label={tl("Play slices")}>
        {ranges.slice(0, 64).map((r, i) => (
          <button key={i} type="button" className="daw-mini" onClick={() => play(r.start, r.end)} title={`Slice ${i + 1}: ${r.start.toFixed(3)}–${r.end.toFixed(3)} s`}>
            {i + 1}
          </button>
        ))}
      </div>
      <div className="seq-bar">
        <button type="button" className="daw-button" disabled={cuts.length < 2} onClick={splitAtSlices}>
          {tl("Split clip at slices")}
        </button>
        <button type="button" className="daw-button" onClick={sliceSampler}>
          {tl("Make a slice sampler")}
        </button>
        <button type="button" className="daw-button" onClick={addSlicesToKit}>
          {tl("Add slices to kit")}
        </button>
        <button type="button" className="daw-button" onClick={addClipToKit}>
          {tl("Add whole clip to kit")}
        </button>
        {addAll}
      </div>
      {message && <p className="daw-hint" role="status">{message}</p>}
      {pads.length > 0 && kitList()}
    </section>
  );
}
