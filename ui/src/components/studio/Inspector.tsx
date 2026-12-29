import { FADE_SHAPES, clipEnd, editClip, editTrack, formatClock, fromDb, isMidi, sourceOf, toDb } from "../../studio/model";
import { INSTRUMENT_PARAMS, instrumentFromPreset, noteName, usesSample } from "../../studio/instrument";
import type { Instrument } from "../../studio/instrument";
import { MAX_SPEED, MIN_SPEED } from "../../studio/stretch";
import { useState } from "react";
import type { Clip, FadeShape, Point, Session, Track } from "../../studio/model";
import { trimEnd, trimStart } from "../../studio/edit";
import type { AudioBank } from "../../studio/engine";
import { Button } from "../../ui";
import { useEffect, useRef } from "react";
import { waveformPeaks } from "../../studio/waveform";
import { linkCount } from "../../studio/link";
import { EnvelopeEditor, ScriptEditor, WarpEditor } from "./ClipTools";
import { PluginChainEditor, TrackPluginEditor } from "./PluginTools";
import type { PluginSlot } from "../../studio/plugins";
import type { Warp } from "../../studio/shape";
import { InstrumentBrowser, type InstrumentMonitor } from "./InstrumentBrowser";
import { MidiFxEditor } from "./MidiFxEditor";
import { freshSeed, mutateParams } from "../../studio/mutate";

import { t as tl } from "../../i18n";
const DEFAULT_TRACK_INSTRUMENT = instrumentFromPreset("Soft keys");

export type InspectorApi = {
  session: Session;
  bank: AudioBank;
  instrumentMonitor: InstrumentMonitor;
  active: boolean;
  track?: Track;
  clip?: Clip;
  /** Live edit inside a gesture (slider drag); commit() files one undo step. */
  preview: (next: Session, label: string) => void;
  commit: () => void;
  change: (next: Session, label: string) => void;
  /** Names a clip in the project as it is now, whichever clip is selected. */
  renameClip: (clip: string, name: string) => void;
  command: (name: "split" | "duplicate" | "duplicateLinked" | "unlink" | "reverse" | "delete" | "removeTrack" | "bounceTrack" | "sampleClip") => void;
  /** Renders a time-stretched or pitch-shifted copy of the clip's audio. */
  stretch: (speed: number, semitones: number) => void;
  /** Renders warp markers into new audio for the clip, or removes the warp. */
  warp: (warp: Warp | null) => void;
  /** Runs a clip script (or removes one with null); resolves to an error message or "". */
  script: (name: string, code: string | null) => Promise<string>;
  /** Renders the clip through a plugin chain (or removes the plugins with null); resolves to an error message or "". */
  plugins: (chain: PluginSlot[] | null) => Promise<string>;
  /** Plays a MIDI clip through an instrument plugin chain into audio on a new track; resolves to an error message or "". */
  instrument: (chain: PluginSlot[]) => Promise<string>;
  /** Bounces the selected track through a plugin chain onto a new track; resolves to an error message or "". */
  bounceThrough: (chain: PluginSlot[]) => Promise<string>;
  busy: boolean;
  /** The audio clip the MIDI keyboard plays (pitched from middle C), if any. */
  keyClip?: string;
  setKeyClip: (clipId: string | null) => void;
};

/** The clip's name. What was typed is kept when another clip is picked before the field loses focus. */
function ClipName({ clip, rename }: { clip: Clip; rename: InspectorApi["renameClip"] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = useRef<string | null>(null);
  const save = useRef(() => {});
  save.current = () => {
    const name = typed.current?.trim();
    typed.current = null;
    if (name && name !== clip.name) rename(clip.id, name);
  };
  useEffect(() => () => save.current(), []);
  return (
    <input
      value={draft ?? clip.name}
      maxLength={120}
      aria-label={tl("Clip name")}
      onChange={(e) => {
        typed.current = e.target.value;
        setDraft(e.target.value);
      }}
      onBlur={() => {
        save.current();
        setDraft(null);
      }}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

/** Built-in instrument for a MIDI track. */
function InstrumentEditor({ api, track }: { api: InspectorApi; track: Track }) {
  const s = api.session;
  const inst = track.instrument ?? DEFAULT_TRACK_INSTRUMENT;
  const audio = s.sources.filter((x) => x.kind !== "video");
  const firstAudio = audio[0]?.id;
  const set = (next: Instrument, label: string, gesture = false) => {
    const session = editTrack(s, track.id, { instrument: next });
    if (gesture) api.preview(session, label);
    else api.change(session, label);
  };
  return (
    <section className="daw-instrument" aria-label={tl("Instrument")}>
      <div className="studio-current-clip">
        <i style={{ background: track.color }} />
        {tl("Instrument")}
      </div>
      <InstrumentBrowser label={tl("Instrument preset")} instrument={inst} active={api.active} getMonitor={api.instrumentMonitor}
        select={(preset) => {
          const next = instrumentFromPreset(preset);
          // Switching between sample presets keeps the chosen sample.
          const sample = inst.sample ?? firstAudio;
          set((usesSample(next) || next.type === "wavetable") && sample ? { ...next, sample } : next, "Instrument preset");
        }} />
      {(usesSample(inst) || inst.type === "wavetable") && (
        <label className="daw-field">
          <span>{tl("Sample")}</span>
          <select aria-label={tl("Instrument sample")} value={inst.sample ?? ""} onChange={(e) => set({ ...inst, sample: e.target.value || undefined }, "Instrument sample")}>
            <option value="">{tl("None (silent)")}</option>
            {audio.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name} ({x.duration.toFixed(1)} s)
              </option>
            ))}
          </select>
        </label>
      )}
      {usesSample(inst) && !inst.sample && <p className="daw-hint">{tl("Choose a sample, or use \"Play on a sampler\" on any audio clip.")}</p>}
      <label className="daw-check" title={tl("The master's Shared pitch and Shared tone automation lanes move every MIDI track's instrument together")}>
        <input type="checkbox" checked={!track.ignoreShared} onChange={(e) => api.change(editTrack(s, track.id, { ignoreShared: e.target.checked ? undefined : true }), "Follow shared lanes")} />
        {tl("Follow the shared pitch and tone lanes")}
      </label>
      <div className="studio-switches">
        <Button size="sm" title={tl("New random settings for this instrument (its level stays)")}
          onClick={() => set({ ...inst, preset: "", params: mutateParams(INSTRUMENT_PARAMS[inst.type], inst.params, 1, freshSeed()) }, "Randomize instrument")}>
          {tl("Randomize")}
        </Button>
        <Button size="sm" title={tl("Nudge every setting a little at random")}
          onClick={() => set({ ...inst, preset: "", params: mutateParams(INSTRUMENT_PARAMS[inst.type], inst.params, 0.12, freshSeed()) }, "Mutate instrument")}>
          {tl("Mutate")}
        </Button>
      </div>
      <div className="studio-sliders">
        {INSTRUMENT_PARAMS[inst.type].map((spec) => {
          const v = inst.params[spec.key] ?? spec.value;
          const toSlider = (x: number) => (spec.log ? Math.log(x / spec.min) / Math.log(spec.max / spec.min) : x);
          const fromSlider = (x: number) => (spec.log ? spec.min * (spec.max / spec.min) ** x : x);
          const display = spec.options
            ? spec.options[Math.round(v)]
            : spec.key === "root"
              ? noteName(Math.round(v))
            : spec.unit === "%"
              ? Math.round(v * 100) + "%"
              : (v >= 100 ? Math.round(v) : v < 0.1 ? v.toFixed(3) : v.toFixed(2)) + " " + spec.unit;
          return (
            <Slider
              key={spec.key}
              label={spec.label}
              value={toSlider(v)}
              min={spec.log ? 0 : spec.min}
              max={spec.log ? 1 : spec.max}
              step={spec.log ? 0.001 : spec.step}
              unit={spec.unit}
              display={display}
              set={(x) => set({ ...inst, preset: "", params: { ...inst.params, [spec.key]: fromSlider(x) } }, "Instrument " + spec.label.toLowerCase(), true)}
              done={api.commit}
            />
          );
        })}
      </div>
    </section>
  );
}

/** Speed and pitch for an audio clip, rendered offline into a new source. */
function TimePitch({ api, clip }: { api: InspectorApi; clip: Clip }) {
  const source = sourceOf(api.session, clip.sourceId);
  const current = source?.origin ?? { speed: 1, semitones: 0 };
  const [speed, setSpeed] = useState(current.speed);
  const [semitones, setSemitones] = useState(current.semitones);
  const [bpm, setBpm] = useState("");
  const key = clip.id + ":" + clip.sourceId;
  const [shown, setShown] = useState(key);
  if (shown !== key) {
    setShown(key);
    setSpeed(current.speed);
    setSemitones(current.semitones);
  }
  const changed = Math.abs(speed - current.speed) > 1e-4 || Math.abs(semitones - current.semitones) > 1e-4;
  return (
    <details className="daw-timepitch">
      <summary>{tl("Time and pitch")}</summary>
      <div className="studio-sliders">
        <Slider
          label={tl("Speed")}
          value={Math.log2(speed)}
          min={Math.log2(MIN_SPEED)}
          max={Math.log2(MAX_SPEED)}
          step={0.001}
          unit=""
          display={Math.round(speed * 1000) / 10 + "%"}
          set={(x) => setSpeed(Math.round(2 ** x * 1000) / 1000)}
        />
        <Slider label={tl("Pitch")} value={semitones} min={-12} max={12} step={0.1} unit="st" display={(semitones > 0 ? "+" : "") + semitones.toFixed(1) + " st"} set={setSemitones} />
      </div>
      <label className="daw-field">
        <span>{tl("Source tempo")}</span>
        <input
          type="number"
          aria-label={tl("Source tempo in BPM")}
          placeholder="BPM"
          min={20}
          max={300}
          value={bpm}
          onChange={(e) => setBpm(e.target.value)}
        />
      </label>
      <div className="studio-switches">
        <Button size="sm" disabled={!(Number(bpm) >= 20)} onClick={() => setSpeed(Math.min(MAX_SPEED, Math.max(MIN_SPEED, api.session.tempo / Number(bpm))))} title={tl("Set the speed so the clip plays at the session tempo")}>
          {tl("Match")}{" "}{api.session.tempo} BPM
        </Button>
        <Button size="sm" variant="primary" disabled={!changed || api.busy} onClick={() => api.stretch(speed, semitones)}>
          {tl("Apply")}
        </Button>
        <Button size="sm" variant="ghost" disabled={(current.speed === 1 && current.semitones === 0) || api.busy} onClick={() => api.stretch(1, 0)}>
          {tl("Reset")}
        </Button>
      </div>
      <p className="daw-hint">{tl("Changes the clip's speed without changing pitch, or pitch without changing speed. The original audio is kept, so you can reset or try again at any time.")}</p>
    </details>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 0.01,
  unit,
  display,
  set,
  done,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  display?: string;
  set: (n: number) => void;
  done?: () => void;
}) {
  return (
    <label className="studio-slider">
      <span>{label}</span>
      <output>{display ?? (unit === "%" ? Math.round(value * 100) + "%" : value.toFixed(2) + " " + unit)}</output>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => set(e.currentTarget.valueAsNumber)}
        onPointerUp={done}
        onKeyUp={done}
        onBlur={done}
      />
    </label>
  );
}

/** Whole-source overview with the clip's region highlighted. */
function SourceWave({ clip, buffer, color }: { clip: Clip; buffer?: AudioBuffer; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current,
      ctx = canvas?.getContext("2d");
    if (!buffer || !canvas || !ctx) return;
    const draw = () => {
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * devicePixelRatio));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * devicePixelRatio));
      const { width, height } = canvas;
      const peaks = waveformPeaks(buffer, 400);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = color;
      for (let i = 0; i < peaks.length; i++) {
        const t = ((i + 0.5) / peaks.length) * buffer.duration;
        ctx.globalAlpha = t < clip.offset || t > clip.offset + clip.length ? 0.21 : 0.95;
        const y = Math.max(1, peaks[i] * height * 0.48);
        ctx.fillRect((i * width) / peaks.length, height / 2 - y, Math.max(1, width / peaks.length - 1), y * 2);
      }
      ctx.globalAlpha = 1;
      for (const b of [clip.offset, clip.offset + clip.length])
        ctx.fillRect(Math.min(width - 2, (b / buffer.duration) * width), 0, 2, height);
    };
    draw();
    const obs = new ResizeObserver(draw);
    obs.observe(canvas);
    return () => obs.disconnect();
  }, [buffer, clip.offset, clip.length, color]);
  return <canvas className="studio-wave" ref={ref} role="img" aria-label={`${clip.name} source, using ${clip.offset.toFixed(2)} s to ${(clip.offset + clip.length).toFixed(2)} s`} />;
}

export function Inspector({ api }: { api: InspectorApi }) {
  const { session: s, track: t, clip: c } = api;
  if (!t) return <p className="daw-empty">{tl("Select a track or clip.")}</p>;
  const setTrack = (patch: Partial<Track>) => api.preview(editTrack(s, t.id, patch), "Edit track");
  const setClip = (patch: Partial<Clip>, label = "Edit clip") => c && api.preview(editClip(s, c.id, patch), label);
  const source = c && sourceOf(s, c.sourceId);
  return (
    <>
      <div className="studio-current-clip">
        <i style={{ background: t.color }} />
        {t.kind === "bus" ? tl("Bus") : t.kind === "midi" ? tl("MIDI track") : tl("Track")} inspector
      </div>
      <header>
        <h3>{t.name}</h3>
      </header>
      <div className="studio-switches">
        <Button size="sm" active={t.mute} aria-pressed={t.mute} title={tl("Silence this track")} onClick={() => api.change(editTrack(s, t.id, { mute: !t.mute }), "Mute")}>
          {tl("Mute")}
        </Button>
        <Button size="sm" active={t.solo} aria-pressed={t.solo} onClick={() => api.change(editTrack(s, t.id, { solo: !t.solo }), "Solo")}>
          {tl("Solo")}
        </Button>
        {t.kind !== "bus" && (
          <Button size="sm" disabled={api.busy || !t.clips.length} onClick={() => api.command("bounceTrack")} title={tl("Render this track to audio on a new track and mute the original")}>
            {tl("Bounce in place")}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => api.command("removeTrack")}>
          {tl("Remove track")}
        </Button>
      </div>
      <div className="studio-sliders">
        <Slider label={tl("Gain")} value={Math.min(1.5, t.volume)} min={0} max={1.5} unit="%" set={(volume) => setTrack({ volume })} done={api.commit} />
        {t.panMode === "stereo" && (
          <Slider
            label={tl("Pan")}
            value={t.pan}
            min={-1}
            max={1}
            unit=""
            display={Math.abs(t.pan) < 0.005 ? "C" : (t.pan < 0 ? "L" : "R") + Math.round(Math.abs(t.pan) * 100)}
            set={(pan) => setTrack({ pan })}
            done={api.commit}
          />
        )}
      </div>
      <label className="daw-check">
        <input
          type="checkbox"
          checked={t.panMode === "3d"}
          onChange={(e) => api.change(editTrack(s, t.id, { panMode: e.target.checked ? "3d" : "stereo" }), "Panning mode")}
        />
        {tl("Place in the 3D listening room (binaural)")}
      </label>
      {t.panMode === "3d" && (
        <details className="studio-coordinates">
          <summary>{tl("Speaker position")}</summary>
          <div className="studio-sliders">
            {(["Left / right", "Height", "Back / front"] as const).map((label, i) => (
              <Slider
                key={label}
                label={label}
                value={t.position[i]}
                unit="m"
                min={[-3.4, 0.25, -4][i]}
                max={[3.4, 3, 2][i]}
                set={(n) => {
                  const position = [...t.position] as Point;
                  position[i] = n;
                  setTrack({ position });
                }}
                done={api.commit}
              />
            ))}
          </div>
        </details>
      )}
      {t.kind !== "bus" && <TrackPluginEditor busy={api.busy} track={t} bounce={api.bounceThrough} />}
      {t.kind !== "bus" && (
        <div className="daw-choke">
          <label className="daw-check" title={t.kind === "midi" ? tl("Each note stops when the next one starts (monophonic)") : tl("Each clip stops when the next one starts, like a hi-hat choke")}>
            <input
              type="checkbox"
              checked={t.choke !== undefined}
              onChange={(e) => api.change(editTrack(s, t.id, { choke: e.target.checked ? 0.02 : undefined }), e.target.checked ? "Choke on" : "Choke off")}
            />
            {tl("Choke:")}{" "}{t.kind === "midi" ? tl("each note cuts off the last") : tl("each clip cuts off the last")}
          </label>
          {t.choke !== undefined && t.kind === "audio" && (
            <Slider
              label={tl("Choke fade")}
              value={t.choke}
              min={0.001}
              max={0.5}
              step={0.001}
              unit="s"
              display={Math.round(t.choke * 1000) + " ms"}
              set={(choke) => setTrack({ choke })}
              done={api.commit}
            />
          )}
        </div>
      )}
      {t.kind === "midi" && <MidiFxEditor api={{ session: s, bank: api.bank, track: t, clip: c, change: api.change, preview: api.preview, commit: api.commit }} />}
      {t.kind === "midi" && <InstrumentEditor api={api} track={t} />}
      {c && (
        <section className="daw-clip-inspector" aria-label={tl("Clip editor")}>
          <div className="studio-current-clip">
            <i style={{ background: t.color }} />
            {tl("Clip editor")}
          </div>
          <label className="daw-field">
            <span>{tl("Clip name")}</span>
            <ClipName key={c.id} clip={c} rename={api.renameClip} />
          </label>
          {!isMidi(c) && <SourceWave clip={c} buffer={api.bank.get(c.sourceId)} color={t.color} />}
          <p className="daw-hint">
            {formatClock(c.start)} – {formatClock(clipEnd(c))}{" "}{tl("on the timeline")}
          </p>
          <div className="studio-switches">
            <Button size="sm" onClick={() => api.command("split")} title={tl("Split at the playhead (S)")}>
              {tl("Split")}
            </Button>
            <Button size="sm" onClick={() => api.command("duplicate")} title={tl("Duplicate (Ctrl+D)")}>
              {tl("Duplicate")}
            </Button>
            <Button size="sm" onClick={() => api.command("duplicateLinked")} title={tl("Linked copy: edits to one copy change them all (Ctrl+Shift+D)")}>
              {tl("Linked copy")}
            </Button>
            {c.link && (
              <Button size="sm" variant="ghost" onClick={() => api.command("unlink")} title={tl("Make this clip independent of its copies")}>
                {tl("Unlink")}
              </Button>
            )}
            {!isMidi(c) && (
              <Button size="sm" onClick={() => api.command("sampleClip")} title={tl("Make a MIDI track whose sampler plays this clip's audio at any pitch")}>
                {tl("Play on a sampler")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => api.command("delete")} title={tl("Delete (Del)")}>
              {tl("Delete clip")}
            </Button>
            <label className="daw-check">
              <input type="checkbox" checked={!!c.mute} onChange={(e) => api.change(editClip(s, c.id, { mute: e.target.checked }), "Mute clip")} />
              {tl("Mute clip")}
            </label>
            {!isMidi(c) && (
              <label className="daw-check">
                <input type="checkbox" checked={!!c.reverse} onChange={() => api.command("reverse")} />
                {tl("Reverse")}
              </label>
            )}
            {!isMidi(c) && (
              <label className="daw-check" title={tl("Your MIDI keyboard plays this clip, pitched from middle C, until you turn this off")}>
                <input type="checkbox" checked={api.keyClip === c.id} onChange={(e) => api.setKeyClip(e.target.checked ? c.id : null)} />
                {tl("Play from the keyboard")}
              </label>
            )}
          </div>
          {c.link && <p className="daw-hint">{tl("Linked with")}{" "}{linkCount(s, c) - 1} other {linkCount(s, c) === 2 ? "clip" : "clips"}{tl(": changes to contents apply to all of them.")}</p>}
          <div className="studio-sliders">
            <Slider
              label={isMidi(c) ? tl("Clip velocity") : tl("Clip gain")}
              value={Math.max(-36, toDb(c.gain))}
              min={-36}
              max={12}
              step={0.1}
              unit="dB"
              display={(toDb(c.gain) === -Infinity ? "-∞" : toDb(c.gain).toFixed(1)) + " dB"}
              set={(db) => setClip({ gain: db <= -36 ? 0 : fromDb(db) }, "Clip gain")}
              done={api.commit}
            />
            <Slider
              label={tl("Clip pan")}
              value={c.pan ?? 0}
              min={-1}
              max={1}
              step={0.01}
              unit=""
              display={!c.pan ? "C" : (c.pan < 0 ? "L" : "R") + Math.round(Math.abs(c.pan) * 100)}
              set={(pan) => setClip({ pan: Math.abs(pan) < 0.005 ? undefined : pan }, "Clip pan")}
              done={api.commit}
            />
            {isMidi(c) && (
              <Slider
                label={tl("Clip transpose")}
                value={c.pitch ?? 0}
                min={-24}
                max={24}
                step={1}
                unit="st"
                display={(c.pitch ?? 0) > 0 ? "+" + c.pitch + " st" : (c.pitch ?? 0) + " st"}
                set={(pitch) => setClip({ pitch: pitch || undefined }, "Clip transpose")}
                done={api.commit}
              />
            )}
            <Slider
              label={tl("Timeline position")}
              value={c.start}
              min={0}
              max={Math.max(30, c.start + 10)}
              step={0.001}
              unit="s"
              set={(start) => setClip({ start }, "Move clip")}
              done={api.commit}
            />
            <Slider
              step={0.001}
              label={tl("Trim in")}
              value={c.offset}
              min={0}
              max={c.offset + c.length - 0.01}
              unit="s"
              set={(offset) => api.preview(trimStart(s, c.id, c.start + (offset - c.offset)), "Trim clip start")}
              done={api.commit}
            />
            <Slider
              step={0.001}
              label={tl("Trim out")}
              value={c.offset + c.length}
              min={c.offset + 0.01}
              max={isMidi(c) ? Math.max(c.offset + c.length * 2, c.offset + c.length + 8) : (source?.duration ?? c.offset + c.length)}
              unit="s"
              set={(end) => api.preview(trimEnd(s, c.id, c.start + (end - c.offset)), "Trim clip end")}
              done={api.commit}
            />
            {!isMidi(c) && <Slider label={tl("Fade in")} value={c.fadeIn} min={0} max={c.length} step={0.001} unit="s" set={(fadeIn) => setClip({ fadeIn }, "Fade in")} done={api.commit} />}
            {!isMidi(c) && <Slider label={tl("Fade out")} value={c.fadeOut} min={0} max={c.length} step={0.001} unit="s" set={(fadeOut) => setClip({ fadeOut }, "Fade out")} done={api.commit} />}
          </div>
          <EnvelopeEditor api={api} clip={c} buffer={isMidi(c) ? undefined : api.bank.get(c.sourceId)} color={t.color} />
          {!isMidi(c) && <TimePitch api={api} clip={c} />}
          {!isMidi(c) && <WarpEditor api={api} clip={c} color={t.color} />}
          {!isMidi(c) && <ScriptEditor api={api} clip={c} />}
          <PluginChainEditor api={api} clip={c} />
          {!isMidi(c) && <div className="daw-fade-shapes">
            {(["fadeInShape", "fadeOutShape"] as const).map((key) => (
              <label key={key} className="daw-field">
                <span>{key === "fadeInShape" ? tl("Fade-in shape") : tl("Fade-out shape")}</span>
                <select value={c[key]} onChange={(e) => api.change(editClip(s, c.id, { [key]: e.target.value as FadeShape }), "Fade shape")}>
                  {FADE_SHAPES.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>}
        </section>
      )}
    </>
  );
}
