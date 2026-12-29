/**
 * Studio panels for editing: clip tools (strip silence, batch changes, groups, apply in
 * place, freeze, export) and arrangement tools (sections, scenes, regions, free time and
 * tempo guides, several tempos).
 */
import { useMemo, useRef, useState } from "react";
import type { Clip, Session, Source, Track } from "../../studio/model";
import { clipEnd, editTrack, formatClock, isMidi } from "../../studio/model";
import type { AudioLookup, BatchChange, StripOptions } from "../../studio/clipBatch";
import { DEFAULT_STRIP, batchClips, clampStrip, stripClips, transientTimes } from "../../studio/clipBatch";
import { deleteSection, duplicateSection, moveSection, sections } from "../../studio/sections";
import { freezeState, unfreeze } from "../../studio/freeze";
import {
  beatsFromOnsets,
  bakeClip,
  clipsBetween,
  fitSpeed,
  groupClips,
  groupChain,
  guidesFromBeats,
  tapTempo,
  tempoFromGuides,
  topGroup,
  ungroup,
} from "../../studio/capture";
import {
  addRegion,
  addScene,
  copyToScene,
  currentSceneName,
  deleteScene,
  editRegion,
  extractObjects,
  readColorPresets,
  removeColorPreset,
  removeRegion,
  renameScene,
  saveColorPreset,
  shiftFrom,
  switchScene,
} from "../../studio/editTools";
import { encodeWav, zipFiles } from "../../studio/encode";
import { download } from "./studioPrefs";

import { t as tl } from "../../i18n";
export type EditApi = {
  session: Session;
  track?: Track;
  clips: Clip[];
  cursor: number;
  busy: boolean;
  rate: number;
  change: (next: Session, label: string) => void;
  select: (trackId: string, clips: string[]) => void;
  seek: (t: number) => void;
  newId: () => string;
  audio: AudioLookup;
  /** Adds audio as a new source and a clip at `at`, on `trackId` or a new track. */
  addAudio: (channels: Float32Array[], rate: number, name: string, at: number, trackId?: string, extra?: Partial<Source>) => void;
  /** Swaps clips for new sources (apply in place); returns nothing, changes the session. */
  replaceAudio: (items: { clipId: string; channels: Float32Array[]; rate: number; name: string }[], label: string) => void;
  freeze: (trackId: string) => void;
  /** Packs a session (and the audio it uses) as a project file. */
  pack: (s: Session) => Blob;
};

const safe = (n: string) => n.replace(/[^\p{L}\p{N} ._-]/gu, "_").slice(0, 80) || "clip";
const num = (v: string, fallback: number) => (Number.isFinite(Number(v)) && v.trim() !== "" ? Number(v) : fallback);

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="daw-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/* ================= Clip tools ================= */

export function ClipToolsPanel({ api }: { api: EditApi }) {
  const s = api.session;
  const ids = api.clips.map((c) => c.id);
  const audioIds = api.clips.filter((c) => !isMidi(c)).map((c) => c.id);
  const [strip, setStrip] = useState<StripOptions>(DEFAULT_STRIP);
  const [note, setNote] = useState("");
  const [gain, setGain] = useState("0");
  const [norm, setNorm] = useState("-1");
  const [normMode, setNormMode] = useState<"peak" | "loudness">("peak");
  const [fadeIn, setFadeIn] = useState("0.01");
  const [fadeOut, setFadeOut] = useState("0.05");
  const [pattern, setPattern] = useState("{name} ##");
  const [gap, setGap] = useState("0");
  const [groupName, setGroupName] = useState("");
  const [colors, setColors] = useState(readColorPresets);
  const [custom, setCustom] = useState(api.track?.color ?? "#a8b6ff");
  const t = api.track;
  const groupOf = api.clips[0] && topGroup(s, api.clips[0]);
  const group = groupOf ? s.groups?.find((g) => g.id === groupOf) : undefined;
  const depth = api.clips[0]?.group ? groupChain(s, api.clips[0].group).length : 0;

  const batch = (change: BatchChange, label: string) => {
    if (!audioIds.length) return setNote("Select audio clips first.");
    api.change(batchClips(s, audioIds, change, api.audio), label);
    setNote(label + ": " + audioIds.length + " clip" + (audioIds.length === 1 ? "" : "s") + ".");
  };
  const runStrip = () => {
    if (!audioIds.length) return setNote("Select audio clips first.");
    const r = stripClips(s, audioIds, api.audio, strip, api.newId);
    if (r.session === s) return setNote("Nothing to split: no silence (or onsets) found with these settings.");
    api.change(r.session, strip.mode === "silence" ? "Strip silence" : "Split at transients");
    if (t) api.select(t.id, r.created);
    setNote(`${r.regions} part${r.regions === 1 ? "" : "s"} kept${r.removed ? `, ${r.removed} removed` : ""}.`);
  };
  const applyInPlace = () => {
    const items = api.clips.flatMap((c) => {
      if (isMidi(c)) return [];
      const a = api.audio(c.sourceId);
      return a ? [{ clipId: c.id, channels: bakeClip(c, a.channels, a.rate), rate: a.rate, name: c.name + " (applied)" }] : [];
    });
    if (!items.length) return setNote("Select audio clips first.");
    api.replaceAudio(items, "Apply clip edits in place");
    setNote("Gain, fades, envelope and reverse are now part of the audio. The old audio stays in the project until you remove unused audio.");
  };
  const exportZip = async () => {
    const files = api.clips.flatMap((c, i) => {
      if (isMidi(c)) return [];
      const a = api.audio(c.sourceId);
      return a ? [{ name: `${String(i + 1).padStart(2, "0")} ${safe(c.name)}.wav`, blob: encodeWav(bakeClip(c, a.channels, a.rate), a.rate, 24) }] : [];
    });
    if (!files.length) return setNote("Select audio clips first.");
    if (files.length === 1) download(files[0].blob, files[0].name);
    else download(await zipFiles(files), "clips.zip");
    setNote(`Exported ${files.length} clip${files.length === 1 ? "" : "s"}.`);
  };
  const exportProject = (tracksToo: boolean) => {
    const part = extractObjects(s, tracksToo && t ? { tracks: [t.id] } : { clips: ids });
    if (!part.tracks.length) return setNote(tracksToo ? "Select a track first." : "Select clips first.");
    download(api.pack(part), safe(tracksToo && t ? t.name : api.clips[0]?.name ?? "clips") + ".audiotheca");
  };
  const freeze = t && freezeState(s, t);

  return (
    <div className="daw-tool-panel" aria-label={tl("Clip tools")}>
      <p className="daw-tool-note">{api.clips.length ? `${api.clips.length} clip${api.clips.length === 1 ? "" : "s"} selected on ${t?.name}.` : tl("Select clips on the timeline to use these tools.")}</p>

      <details open>
        <summary>{tl("Strip silence and split")}</summary>
        <div className="daw-tool-grid">
          <Field label={tl("Split at")}>
            <select value={strip.mode} onChange={(e) => setStrip(clampStrip({ ...strip, mode: e.currentTarget.value as StripOptions["mode"] }))}>
              <option value="silence">{tl("Silence")}</option>
              <option value="transients">{tl("Transients (hits)")}</option>
            </select>
          </Field>
          {strip.mode === "silence" ? (
            <>
              <Field label={tl("Threshold dB")}><input type="number" step={1} value={strip.thresholdDb} onChange={(e) => setStrip(clampStrip({ ...strip, thresholdDb: num(e.currentTarget.value, -45) }))} /></Field>
              <Field label={tl("Shortest silence s")}><input type="number" step={0.05} value={strip.minSilence} onChange={(e) => setStrip(clampStrip({ ...strip, minSilence: num(e.currentTarget.value, 0.25) }))} /></Field>
              <Field label={tl("Shortest sound s")}><input type="number" step={0.01} value={strip.minSound} onChange={(e) => setStrip(clampStrip({ ...strip, minSound: num(e.currentTarget.value, 0.05) }))} /></Field>
              <Field label={tl("Keep before s")}><input type="number" step={0.01} value={strip.preRoll} onChange={(e) => setStrip(clampStrip({ ...strip, preRoll: num(e.currentTarget.value, 0.02) }))} /></Field>
              <Field label={tl("Keep after s")}><input type="number" step={0.01} value={strip.postRoll} onChange={(e) => setStrip(clampStrip({ ...strip, postRoll: num(e.currentTarget.value, 0.08) }))} /></Field>
              <label className="daw-check"><input type="checkbox" checked={strip.remove} onChange={(e) => setStrip({ ...strip, remove: e.currentTarget.checked })} />{" "}{tl("Remove the silent parts")}</label>
            </>
          ) : (
            <>
              <Field label={tl("Sensitivity")}><input type="range" min={0} max={1} step={0.05} value={strip.sensitivity} onChange={(e) => setStrip(clampStrip({ ...strip, sensitivity: Number(e.currentTarget.value) }))} /></Field>
              <Field label={tl("Shortest gap s")}><input type="number" step={0.01} value={strip.minGap} onChange={(e) => setStrip(clampStrip({ ...strip, minGap: num(e.currentTarget.value, 0.1) }))} /></Field>
            </>
          )}
          <Field label={tl("Edge fades s")}><input type="number" step={0.001} value={strip.fade} onChange={(e) => setStrip(clampStrip({ ...strip, fade: num(e.currentTarget.value, 0.005) }))} /></Field>
        </div>
        <button type="button" className="daw-button" disabled={api.busy || !audioIds.length} onClick={runStrip}>{strip.mode === "silence" ? tl("Strip silence") : tl("Split at transients")}</button>
      </details>

      <details>
        <summary>{tl("Change every selected clip")}</summary>
        <div className="daw-tool-row">
          <Field label={tl("Gain dB")}><input type="number" step={0.5} value={gain} onChange={(e) => setGain(e.currentTarget.value)} /></Field>
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "gain", db: num(gain, 0), relative: true }, "Change clip gain")}>{tl("Add")}</button>
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "gain", db: num(gain, 0), relative: false }, "Set clip gain")}>{tl("Set")}</button>
        </div>
        <div className="daw-tool-row">
          <Field label={tl("Normalize to")}>
            <input type="number" step={0.5} value={norm} onChange={(e) => setNorm(e.currentTarget.value)} />
          </Field>
          <select aria-label={tl("Normalize by")} value={normMode} onChange={(e) => setNormMode(e.currentTarget.value as "peak" | "loudness")}>
            <option value="peak">{tl("dB peak")}</option>
            <option value="loudness">{tl("dB loudness (RMS)")}</option>
          </select>
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "normalize", mode: normMode, target: num(norm, -1) }, "Normalize clips")}>{tl("Normalize")}</button>
        </div>
        <div className="daw-tool-row">
          <Field label={tl("Fade in s")}><input type="number" step={0.01} value={fadeIn} onChange={(e) => setFadeIn(e.currentTarget.value)} /></Field>
          <Field label={tl("Fade out s")}><input type="number" step={0.01} value={fadeOut} onChange={(e) => setFadeOut(e.currentTarget.value)} /></Field>
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "fades", fadeIn: num(fadeIn, 0), fadeOut: num(fadeOut, 0) }, "Set fades")}>{tl("Set fades")}</button>
        </div>
        <div className="daw-tool-row">
          <Field label={tl("Rename")}><input value={pattern} onChange={(e) => setPattern(e.currentTarget.value)} title={tl("# is the number (## pads to two digits), {name} the old name")} /></Field>
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "rename", pattern }, "Rename clips")}>{tl("Rename")}</button>
        </div>
        <div className="daw-tool-row">
          <Field label={tl("Gap s")}><input type="number" step={0.01} value={gap} onChange={(e) => setGap(e.currentTarget.value)} /></Field>
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "butt", gap: num(gap, 0) }, "Butt clips together")}>{tl("Line up end to end")}</button>
        </div>
        <div className="daw-tool-row">
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "quantize", step: 60 / s.tempo }, "Quantize clips")}>{tl("Quantize starts to beats")}</button>
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "trimSilence", thresholdDb: strip.thresholdDb, pad: strip.preRoll }, "Trim silence")}>{tl("Trim silent ends")}</button>
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "reverse", on: !api.clips.every((c) => c.reverse) }, "Reverse clips")}>{tl("Reverse")}</button>
          <button type="button" className="daw-mini" onClick={() => batch({ kind: "mute", on: !api.clips.every((c) => c.mute) }, "Mute clips")}>{tl("Mute")}</button>
        </div>
      </details>

      <details>
        <summary>{tl("Groups")}</summary>
        <p className="daw-tool-note">
          {group ? `In group “${group.name}”${depth > 1 ? `, nested ${depth} deep` : ""}. Clicking any clip of a group selects the whole group (Alt-click picks one clip).` : tl("Grouped clips select and move together. Groups can hold other groups.")}
        </p>
        <div className="daw-tool-row">
          <input aria-label={tl("Group name")} placeholder={tl("Group name")} value={groupName} onChange={(e) => setGroupName(e.currentTarget.value)} />
          <button type="button" className="daw-mini" disabled={ids.length < 2} onClick={() => {
            const r = groupClips(s, ids, api.newId, groupName.trim() || undefined);
            if (r.group) api.change(r.session, "Group clips");
          }}>{tl("Group (Ctrl+G)")}</button>
          <button type="button" className="daw-mini" disabled={!group} onClick={() => group && api.change(ungroup(s, group.id), "Ungroup")}>{tl("Ungroup")}</button>
        </div>
      </details>

      <details>
        <summary>{tl("Apply in place and export")}</summary>
        <div className="daw-tool-row">
          <button type="button" className="daw-mini" disabled={api.busy || !audioIds.length} onClick={applyInPlace} title={tl("Writes clip gain, fades, envelope and reverse into new audio")}>{tl("Apply in place")}</button>
          <button type="button" className="daw-mini" disabled={!audioIds.length} onClick={() => void exportZip()}>{tl("Export clips as WAV")}</button>
          <button type="button" className="daw-mini" disabled={!ids.length} onClick={() => exportProject(false)}>{tl("Export clips as project")}</button>
          <button type="button" className="daw-mini" disabled={!t} onClick={() => exportProject(true)}>{tl("Export track as project")}</button>
        </div>
      </details>

      {t && (
        <details>
          <summary>{tl("Track: freeze, tempo and color")}</summary>
          <div className="daw-tool-row">
            {freeze === "none" ? (
              <button type="button" className="daw-mini" disabled={api.busy || !t.clips.length || t.kind === "bus"} onClick={() => api.freeze(t.id)} title={tl("Renders the track with its instrument and effects so it plays as audio")}>{tl("Freeze")}</button>
            ) : (
              <>
                <span className="daw-tool-note">{freeze === "frozen" ? tl("Frozen: plays its rendered audio.") : tl("Frozen audio is out of date.")}</span>
                {freeze === "stale" && <button type="button" className="daw-mini" disabled={api.busy} onClick={() => api.freeze(t.id)}>{tl("Freeze again")}</button>}
                <button type="button" className="daw-mini" onClick={() => api.change(unfreeze(s, t.id), "Unfreeze")}>{tl("Unfreeze")}</button>
              </>
            )}
          </div>
          <div className="daw-tool-row">
            <Field label={tl("Track tempo")}>
              <input type="number" min={20} max={300} step={0.1} placeholder={String(s.tempo)} value={t.tempo ?? ""} onChange={(e) => {
                const v = e.currentTarget.value;
                api.change(editTrack(s, t.id, { tempo: v === "" ? undefined : Math.min(300, Math.max(20, Number(v))) }), "Track tempo");
              }} />
            </Field>
            <span className="daw-tool-note" title={tl("Synced effects on this track follow its own tempo")}>{t.tempo ? `Its effects follow ${t.tempo} BPM; fit speed ${(fitSpeed(t.tempo, s.tempo) * 100).toFixed(1)}%.` : tl("Follows the project tempo.")}</span>
          </div>
          <div className="daw-tool-row">
            <input type="color" aria-label={tl("Track color")} value={custom} onChange={(e) => setCustom(e.currentTarget.value)} />
            <button type="button" className="daw-mini" onClick={() => api.change(editTrack(s, t.id, { color: custom }), "Track color")}>{tl("Use color")}</button>
            <button type="button" className="daw-mini" onClick={() => setColors(saveColorPreset(colors, custom))}>{tl("Save as preset")}</button>
            {colors.map((c) => (
              <button key={c} type="button" className="daw-swatch" style={{ background: c }} title={c + " · Alt-click to remove"} aria-label={"Color preset " + c}
                onClick={(e) => (e.altKey ? setColors(removeColorPreset(colors, c)) : api.change(editTrack(s, t.id, { color: c }), "Track color"))} />
            ))}
          </div>
        </details>
      )}
      {note && <p className="daw-tool-note" role="status">{note}</p>}
    </div>
  );
}

/* ================= Arrangement: sections, scenes, regions, tempo ================= */

export function ArrangeToolsPanel({ api }: { api: EditApi }) {
  const s = api.session;
  const list = useMemo(() => sections(s), [s]);
  const [taps, setTaps] = useState<number[]>([]);
  const [sceneName, setSceneName] = useState("");
  const [perBar, setPerBar] = useState(String(s.meter[0]));
  const [note, setNote] = useState("");
  const tapped = tapTempo(taps);
  const lastTap = useRef(0);
  const guides = s.tempoGuides ?? [];
  const fromGuides = tempoFromGuides(guides, s.meter);

  const tap = () => {
    const now = performance.now() / 1000;
    setTaps((x) => (now - lastTap.current > 2.5 ? [now] : [...x, now].slice(-16)));
    lastTap.current = now;
  };
  const tempoFromClip = () => {
    const c = api.clips.find((x) => !isMidi(x));
    const a = c && api.audio(c.sourceId);
    if (!c || !a) return setNote("Select an audio clip of the free playing first.");
    const onsets = transientTimes(a, c.offset, c.offset + c.length, { sensitivity: 0.6, minGap: 0.12 }).map((x) => c.start + (x - c.offset));
    const beats = beatsFromOnsets(onsets, clipEnd(c));
    if (beats.length < 4) return setNote("Not enough clear beats found in this clip.");
    const next = guidesFromBeats(beats, Math.max(1, Math.round(num(perBar, s.meter[0]))));
    api.change({ ...s, tempoGuides: next, freeTime: true }, "Tempo guides from playing");
    setNote(`${next.length} bar guides placed from ${beats.length} beats. Check them, then use “Make tempo map”.`);
  };

  return (
    <div className="daw-tool-panel" aria-label={tl("Arrangement tools")}>
      <details open>
        <summary>{tl("Sections")}</summary>
        {list.length ? (
          <ol className="daw-tool-list">
            {list.map((x) => (
              <li key={x.index}>
                <button type="button" className="daw-link" onClick={() => api.seek(x.start)}>{x.name}</button>
                <small> {formatClock(x.start)}–{formatClock(x.end)}</small>
                <span className="daw-tool-actions">
                  <button type="button" className="daw-mini" disabled={x.index === 0} onClick={() => api.change(moveSection(s, x.index, x.index - 1, api.newId), "Move section")} aria-label={"Move " + x.name + " earlier"}>↑</button>
                  <button type="button" className="daw-mini" disabled={x.index === list.length - 1} onClick={() => api.change(moveSection(s, x.index, x.index + 2, api.newId), "Move section")} aria-label={"Move " + x.name + " later"}>↓</button>
                  <button type="button" className="daw-mini" onClick={() => api.change(duplicateSection(s, x.index, api.newId), "Duplicate section")}>{tl("Duplicate")}</button>
                  <button type="button" className="daw-mini" onClick={() => api.select(api.track?.id ?? s.tracks[0]?.id ?? "", clipsBetween(s, x.start, x.end))}>{tl("Select")}</button>
                  <button type="button" className="daw-mini" onClick={() => api.change(deleteSection(s, x.index, api.newId), "Delete section")}>{tl("Delete")}</button>
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="daw-tool-note">{tl("Add markers (M) where the song's parts start; each part then moves, copies and deletes as one piece.")}</p>
        )}
      </details>

      <details>
        <summary>{tl("Scenes (")}{currentSceneName(s)})</summary>
        <p className="daw-tool-note">{tl("Scenes are other arrangements in this project. They share its audio, so a sound recorded in one is ready in all.")}</p>
        <div className="daw-tool-row">
          <input aria-label={tl("New scene name")} placeholder={tl("New scene name")} value={sceneName} onChange={(e) => setSceneName(e.currentTarget.value)} />
          <button type="button" className="daw-mini" onClick={() => api.change(addScene(s, api.newId(), sceneName, false), "New scene")}>{tl("New empty")}</button>
          <button type="button" className="daw-mini" onClick={() => api.change(addScene(s, api.newId(), sceneName, true), "Copy scene")}>{tl("Copy this one")}</button>
          <button type="button" className="daw-mini" disabled={!sceneName.trim()} onClick={() => api.change(renameScene(s, null, sceneName), "Rename scene")}>{tl("Rename this one")}</button>
        </div>
        <ul className="daw-tool-list">
          {(s.scenes ?? []).map((x) => (
            <li key={x.id}>
              <b>{x.name}</b> <small>{x.session.tracks.reduce((a, t) => a + t.clips.length, 0)} clips</small>
              <span className="daw-tool-actions">
                <button type="button" className="daw-mini" onClick={() => api.change(switchScene(s, x.id), "Switch scene")}>{tl("Show")}</button>
                <button type="button" className="daw-mini" disabled={!api.clips.length} onClick={() => api.change(copyToScene(s, x.id, api.clips.map((c) => c.id), api.newId), "Copy clips to scene")}>{tl("Copy selected clips here")}</button>
                <button type="button" className="daw-mini" onClick={() => api.change(deleteScene(s, x.id), "Delete scene")}>{tl("Delete")}</button>
              </span>
            </li>
          ))}
        </ul>
      </details>

      <details>
        <summary>{tl("Loop, choke and restart regions")}</summary>
        <p className="daw-tool-note">{tl("A loop region repeats the start of what is under it to its end. A choke region cuts each clip where the next one on its track starts. A restart point is where Return to start goes.")}</p>
        <div className="daw-tool-row">
          {(["loop", "choke"] as const).map((kind) => (
            <button key={kind} type="button" className="daw-mini" onClick={() => {
              const a = s.loop.end > s.loop.start ? s.loop.start : api.cursor;
              const b = s.loop.end > s.loop.start ? s.loop.end : api.cursor + (60 / s.tempo) * s.meter[0] * 4;
              api.change(addRegion(s, { id: api.newId(), kind, start: a, end: b, ...(kind === "loop" ? { span: Math.min(b - a, (60 / s.tempo) * s.meter[0]) } : {}) }), kind === "loop" ? "Add loop region" : "Add choke region");
            }}>{kind === "loop" ? tl("Loop region") : tl("Choke region")}{" "}{tl("(loop range)")}</button>
          ))}
          <button type="button" className="daw-mini" onClick={() => api.change(addRegion(s, { id: api.newId(), kind: "start", start: api.cursor, end: api.cursor }), "Add restart point")}>{tl("Restart point here")}</button>
        </div>
        <ul className="daw-tool-list">
          {(s.regions ?? []).map((r) => (
            <li key={r.id}>
              <b>{r.kind === "loop" ? tl("Loop") : r.kind === "choke" ? tl("Choke") : tl("Restart")}</b> <small>{formatClock(r.start)}{r.kind !== "start" ? "–" + formatClock(r.end) : ""}</small>
              {r.kind === "loop" && (
                <Field label={tl("Repeat every s")}>
                  <input type="number" step={0.01} min={0.01} value={Math.round((r.span ?? r.end - r.start) * 1000) / 1000} onChange={(e) => api.change(editRegion(s, r.id, { span: num(e.currentTarget.value, r.end - r.start) }), "Loop length")} />
                </Field>
              )}
              <button type="button" className="daw-mini" onClick={() => api.change(removeRegion(s, r.id), "Remove region")}>{tl("Remove")}</button>
            </li>
          ))}
        </ul>
      </details>

      <details>
        <summary>{tl("Free time and tempo guides")}</summary>
        <label className="daw-check">
          <input type="checkbox" checked={!!s.freeTime} onChange={(e) => {
            const next = { ...s };
            if (e.currentTarget.checked) next.freeTime = true;
            else delete next.freeTime;
            api.change(next, e.currentTarget.checked ? "Free time" : "Use tempo");
          }} />{" "}{tl("Start without a tempo (grid in seconds until guides are placed)")}
        </label>
        <div className="daw-tool-row">
          <button type="button" className="daw-mini" onClick={() => api.change({ ...s, tempoGuides: [...guides, api.cursor].sort((a, b) => a - b) }, "Add tempo guide")}>{tl("Bar guide at playhead")}</button>
          <button type="button" className="daw-mini" disabled={!guides.length} onClick={() => api.change({ ...s, tempoGuides: guides.slice(0, -1) }, "Remove tempo guide")}>{tl("Remove last guide")}</button>
          <button type="button" className="daw-mini" disabled={!guides.length} onClick={() => {
            const next = { ...s };
            delete next.tempoGuides;
            api.change(next, "Clear tempo guides");
          }}>{tl("Clear guides")}</button>
        </div>
        <p className="daw-tool-note">{guides.length} guide{guides.length === 1 ? "" : "s"}{fromGuides ? ` → ${fromGuides.tempo} BPM, ${fromGuides.tempoMap.length} tempo change${fromGuides.tempoMap.length === 1 ? "" : "s"}` : ""}.</p>
        <div className="daw-tool-row">
          <Field label={tl("Beats per bar")}><input type="number" min={1} max={32} value={perBar} onChange={(e) => setPerBar(e.currentTarget.value)} /></Field>
          <button type="button" className="daw-mini" onClick={tempoFromClip} title={tl("Finds the beat in free playing (it may speed up and slow down) and places a guide on every bar")}>{tl("Guides from selected clip")}</button>
          <button type="button" className="daw-mini" disabled={!fromGuides} onClick={() => {
            if (!fromGuides) return;
            const next: Session = { ...s, tempo: fromGuides.tempo, tempoMap: fromGuides.tempoMap };
            delete next.freeTime;
            api.change(next, "Tempo map from guides");
          }}>{tl("Make tempo map")}</button>
        </div>
        <div className="daw-tool-row">
          <button type="button" className="daw-mini" onClick={tap}>{tl("Tap tempo")}</button>
          <span className="daw-tool-note">{tapped ? tapped.toFixed(1) + " BPM" : tl("Tap four or more times")}</span>
          <button type="button" className="daw-mini" disabled={!tapped} onClick={() => tapped && api.change({ ...s, tempo: Math.round(tapped * 10) / 10 }, "Tap tempo")}>{tl("Use")}</button>
        </div>
      </details>

      <details>
        <summary>{tl("Shift everything after the playhead")}</summary>
        <p className="daw-tool-note">{tl("G and H move every clip from the playhead on by one grid step; Shift+G and Shift+H do the selected track only.")}</p>
        <div className="daw-tool-row">
          <button type="button" className="daw-mini" onClick={() => api.change(shiftFrom(s, api.cursor, -60 / s.tempo), "Shift left")}>{tl("← One beat")}</button>
          <button type="button" className="daw-mini" onClick={() => api.change(shiftFrom(s, api.cursor, 60 / s.tempo), "Shift right")}>{tl("One beat →")}</button>
          {api.track && <button type="button" className="daw-mini" onClick={() => api.change(shiftFrom(s, api.cursor, 60 / s.tempo, [api.track!.id]), "Shift track right")}>{tl("This track →")}</button>}
        </div>
      </details>
      {note && <p className="daw-tool-note" role="status">{note}</p>}
    </div>
  );
}

