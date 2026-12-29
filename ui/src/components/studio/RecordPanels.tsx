/**
 * Studio panels for recording and delivery: click, tuner, punch and rolling capture
 * (gated input buffers and the Studio's own output), post-production (timecode, ADR,
 * field recorder import, conform) and collaboration (comments, versions, sharing).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AdrCue, ClickSettings, Session, Timecode } from "../../studio/model";
import { CLICK_SOUNDS, DEFAULT_CLICK, formatClock, sessionName } from "../../studio/model";
import type { InputRecorder } from "../../studio/recorder";
import { GatedCapture, RingCapture, trimCapture } from "../../studio/capture";
import { StreamTap } from "../../studio/rolling";
import { TUNINGS, clickOf, detectPitch, nearestString, noteOf, smoothHz } from "../../studio/metronome";
import { ADR_STATUS, DEFAULT_TIMECODE, TIMECODE_RATES, adrCsv, adrMarkers, adrNumber, formatTimecode, markersEdl, parseTimecode } from "../../studio/timecode";
import { channelName, planFieldImport, readFieldWav } from "../../studio/fieldRecorder";
import type { FieldFile } from "../../studio/fieldRecorder";
import type { Change, EdlCut } from "../../studio/conform";
import { changeCsv, changeList, conformSession, mapCuts, readCut } from "../../studio/conform";
import { addComment, branchFrom, compareSessions, deleteVersion, editComment, removeComment, replyTo, restoreVersion, saveVersion } from "../../studio/versions";
import type { ProjectShare, ProjectVersion } from "../../api/account";
import { listProjectShares, listProjectVersions, listShareTargets, readProjectVersion, restoreProjectVersion, setProjectShares } from "../../api/account";
import { download } from "./studioPrefs";
import type { EditApi } from "./EditPanels";

import { t as tl } from "../../i18n";
export type RecordApi = EditApi & {
  recorder: () => Promise<InputRecorder | null>;
  context: () => AudioContext | null;
  /** Feeds a node from the Studio's main output (outside what you hear). */
  tapOutput: (node: AudioNode) => () => void;
  audition: (channels: Float32Array[] | null, rate: number) => void;
  /** The signed-in person's name for comments. */
  author: string;
  /** The account project this Studio project is saved as, when it is one. */
  accountProject: { id: string; name: string } | null;
  /** Opens a project file (an account version) in place of this one. */
  openBlob: (blob: Blob) => void;
  /** Adds tracks of decoded multichannel audio from a field recorder. */
  addField: (tracks: { name: string; channels: Float32Array[]; rate: number; at: number; info: FieldFile["info"] }[], timecodeStart?: number) => void;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const num = (v: string, fallback: number) => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);

/* ---------- Rolling capture store (lives as long as the page, not the panel) ---------- */

type Buffer = { id: number; label: string; gate: GatedCapture; stop?: () => void };
const store = {
  buffers: [] as Buffer[],
  output: null as null | { ring: RingCapture; tap: StreamTap; untap: () => void },
  version: 0,
  subs: new Set<() => void>(),
  bump() {
    this.version++;
    for (const f of this.subs) f();
  },
};
let nextBuffer = 1;
const subscribe = (f: () => void) => (store.subs.add(f), () => void store.subs.delete(f));
const useStore = () => useSyncExternalStore(subscribe, () => store.version);

/* ================= Click, tuner, punch, capture ================= */

export function CapturePanel({ api }: { api: RecordApi }) {
  useStore();
  const s = api.session;
  const click = clickOf(s);
  const setClick = (patch: Partial<ClickSettings>) => api.change({ ...s, click: { ...DEFAULT_CLICK, ...click, ...patch } }, "Click settings");
  const punch = s.punch ?? { start: s.loop.start, end: s.loop.end, enabled: false, preRoll: 2, postRoll: 1 };
  const setPunch = (patch: Partial<typeof punch>) => api.change({ ...s, punch: { ...punch, ...patch } }, "Punch");
  const [note, setNote] = useState("");
  const [threshold, setThreshold] = useState("-40");
  const [length, setLength] = useState("60");
  const [outSeconds, setOutSeconds] = useState("30");
  const [grab, setGrab] = useState("8");
  const [trim, setTrim] = useState(true);
  const [tuner, setTuner] = useState(false);
  const [tuning, setTuning] = useState("chromatic");
  const [reading, setReading] = useState<{ hz: number } | null>(null);

  useEffect(() => {
    if (!tuner) return;
    let off: (() => void) | undefined;
    let hz = 0;
    let frame = new Float32Array(0);
    let alive = true;
    void api.recorder().then((rec) => {
      if (!rec || !alive) return;
      off = rec.listen((data) => {
        const joined = new Float32Array(frame.length + data[0].length);
        joined.set(frame);
        joined.set(data[0], frame.length);
        frame = joined.slice(-4096);
        if (frame.length < 4096) return;
        const found = detectPitch(frame, rec.ctx.sampleRate);
        if (found > 0) {
          hz = smoothHz(hz, found);
          setReading({ hz });
        }
      });
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [tuner, api]);

  const addBuffer = async () => {
    const rec = await api.recorder();
    if (!rec) return setNote("No input is open. Pick an input in Recording first.");
    const gate = new GatedCapture(rec.channels, rec.ctx.sampleRate, Math.max(5, num(length, 60)), num(threshold, -40));
    const b: Buffer = { id: nextBuffer++, label: "Input buffer " + (store.buffers.length + 1), gate };
    let last = 0;
    b.stop = rec.listen((data) => {
      gate.push(data);
      const now = performance.now();
      if (now - last > 500) (last = now), store.bump();
    });
    store.buffers.push(b);
    store.bump();
  };
  const dropPiece = (b: Buffer, id: number) => {
    const p = b.gate.take(id);
    if (!p || !p.channels[0]?.length) return;
    const audio = trim ? trimCapture(p.channels, b.gate.rate, b.gate.thresholdDb - 6).channels : p.channels;
    if (!audio[0]?.length) return;
    api.addAudio(audio, b.gate.rate, `${b.label} ${new Date(p.at).toLocaleTimeString()}`, api.cursor, api.track?.kind === "audio" ? api.track.id : undefined);
  };
  const toggleOutput = async () => {
    if (store.output) {
      store.output.untap();
      store.output.tap.close();
      store.output = null;
      store.bump();
      return;
    }
    const ctx = api.context();
    if (!ctx) return;
    const ring = new RingCapture(2, ctx.sampleRate, Math.max(5, Math.min(600, num(outSeconds, 30))));
    const tap = new StreamTap(ctx, (data) => ring.push(data));
    try {
      await tap.open();
    } catch (e) {
      return setNote("Could not start the output capture. " + message(e));
    }
    store.output = { ring, tap, untap: api.tapOutput(tap.input) };
    store.bump();
  };
  const grabOutput = () => {
    const o = store.output;
    if (!o) return;
    const ch = o.ring.read(num(grab, 8));
    const audio = trim ? trimCapture(ch, o.ring.rate).channels : ch;
    if (!audio[0]?.length || audio[0].length < o.ring.rate * 0.02) return setNote("Nothing was playing in that time.");
    api.addAudio(audio, o.ring.rate, "Resampled " + new Date().toLocaleTimeString(), api.cursor);
  };
  const t = TUNINGS.find((x) => x.id === tuning)!;
  const r = reading ? noteOf(reading.hz) : null;
  const string = reading && t.notes.length ? nearestString(reading.hz, t.notes) : null;
  const cents = string ? string.cents : r?.cents ?? 0;

  return (
    <div className="daw-tool-panel" aria-label={tl("Click, tuner and capture")}>
      <details open>
        <summary>{tl("Click")}</summary>
        <div className="daw-tool-grid">
          <label className="daw-field"><span>{tl("Sound")}</span>
            <select value={click.sound} onChange={(e) => setClick({ sound: e.currentTarget.value as ClickSettings["sound"] })}>{CLICK_SOUNDS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
          </label>
          <label className="daw-field"><span>{tl("Level")}</span><input type="range" min={0} max={1} step={0.05} value={click.level} onChange={(e) => setClick({ level: Number(e.currentTarget.value) })} /></label>
          <label className="daw-field"><span>{tl("Per beat")}</span>
            <select value={click.subdivision} onChange={(e) => setClick({ subdivision: Number(e.currentTarget.value) })}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n === 1 ? tl("Beats") : n === 2 ? tl("Eighths") : n === 3 ? tl("Triplets") : tl("Sixteenths")}</option>)}</select>
          </label>
          <label className="daw-field"><span>{tl("Count-in bars")}</span><input type="number" min={0} max={4} value={click.countIn} onChange={(e) => setClick({ countIn: Math.max(0, Math.min(4, Math.round(num(e.currentTarget.value, 1)))) })} /></label>
          <label className="daw-check"><input type="checkbox" checked={!!click.recordOnly} onChange={(e) => setClick({ recordOnly: e.currentTarget.checked })} />{" "}{tl("Only while recording")}</label>
        </div>
        <div className="daw-tool-row" role="group" aria-label={tl("Accent pattern")}>
          {Array.from({ length: s.meter[0] }, (_, i) => {
            const v = click.pattern.length ? click.pattern[i % click.pattern.length] : i === 0 ? 2 : 1;
            return (
              <button key={i} type="button" className={"daw-mini daw-beat is-" + v} aria-label={`Beat ${i + 1}: ${v === 2 ? "accent" : v === 1 ? "normal" : "silent"}`}
                onClick={() => {
                  const pattern = Array.from({ length: s.meter[0] }, (_, j) => (click.pattern.length ? click.pattern[j % click.pattern.length] : j === 0 ? 2 : 1));
                  pattern[i] = (pattern[i] + 2) % 3;
                  setClick({ pattern });
                }}>{v === 2 ? "▲" : v === 1 ? "●" : "○"}</button>
            );
          })}
        </div>
      </details>

      <details>
        <summary>{tl("Punch in and out")}</summary>
        <label className="daw-check"><input type="checkbox" checked={punch.enabled} onChange={(e) => setPunch({ enabled: e.currentTarget.checked })} />{" "}{tl("Record only between the punch points")}</label>
        <div className="daw-tool-row">
          <label className="daw-field"><span>{tl("In")}</span><input type="number" step={0.01} value={Math.round(punch.start * 100) / 100} onChange={(e) => setPunch({ start: Math.max(0, num(e.currentTarget.value, 0)) })} /></label>
          <label className="daw-field"><span>{tl("Out")}</span><input type="number" step={0.01} value={Math.round(punch.end * 100) / 100} onChange={(e) => setPunch({ end: Math.max(punch.start + 0.05, num(e.currentTarget.value, punch.start + 1)) })} /></label>
          <label className="daw-field"><span>{tl("Pre-roll s")}</span><input type="number" step={0.5} min={0} value={punch.preRoll} onChange={(e) => setPunch({ preRoll: Math.max(0, num(e.currentTarget.value, 2)) })} /></label>
          <label className="daw-field"><span>{tl("Post-roll s")}</span><input type="number" step={0.5} min={0} value={punch.postRoll} onChange={(e) => setPunch({ postRoll: Math.max(0, num(e.currentTarget.value, 1)) })} /></label>
          <button type="button" className="daw-mini" disabled={!(s.loop.end > s.loop.start)} onClick={() => setPunch({ start: s.loop.start, end: s.loop.end })}>{tl("From loop range")}</button>
        </div>
      </details>

      <details>
        <summary>{tl("Tuner")}</summary>
        <div className="daw-tool-row">
          <button type="button" className="daw-mini" aria-pressed={tuner} onClick={() => setTuner((x) => !x)}>{tuner ? tl("Stop tuner") : tl("Start tuner")}</button>
          <select aria-label={tl("Tuning")} value={tuning} onChange={(e) => setTuning(e.currentTarget.value)}>{TUNINGS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
        </div>
        {tuner && (
          <div className="daw-tuner" role="status" aria-live="polite">
            <b>{string ? `String ${string.string + 1}` : r ? r.note + r.octave : "–"}</b>
            <meter min={-50} max={50} low={-10} high={10} optimum={0} value={cents} aria-label={tl("Cents off")} />
            <span>{reading ? `${reading.hz.toFixed(1)} Hz, ${cents > 0 ? "+" : ""}${cents} cents` : tl("Play a note")}</span>
          </div>
        )}
      </details>

      <details>
        <summary>{tl("Input buffers (always recording)")}</summary>
        <p className="daw-tool-note">{tl("Each buffer keeps what you play or say whenever the input is louder than the threshold, even when the Studio isn't recording. Click a piece to drop it in at the playhead.")}</p>
        <div className="daw-tool-row">
          <label className="daw-field"><span>{tl("Threshold dB")}</span><input type="number" step={1} value={threshold} onChange={(e) => setThreshold(e.currentTarget.value)} /></label>
          <label className="daw-field"><span>{tl("Keep s")}</span><input type="number" step={10} min={5} value={length} onChange={(e) => setLength(e.currentTarget.value)} /></label>
          <button type="button" className="daw-mini" onClick={() => void addBuffer()}>{tl("+ Buffer")}</button>
          <label className="daw-check"><input type="checkbox" checked={trim} onChange={(e) => setTrim(e.currentTarget.checked)} />{" "}{tl("Trim silence from pieces")}</label>
        </div>
        {store.buffers.map((b) => (
          <div key={b.id} className="daw-buffer">
            <div className="daw-tool-row">
              <b>{b.label}</b>
              <label className="daw-field"><span>{tl("Threshold")}</span><input type="number" step={1} value={b.gate.thresholdDb} onChange={(e) => ((b.gate.thresholdDb = num(e.currentTarget.value, -40)), store.bump())} /></label>
              <button type="button" className="daw-mini" onClick={() => (b.gate.clear(), store.bump())}>{tl("Clear")}</button>
              <button type="button" className="daw-mini" onClick={() => {
                b.stop?.();
                store.buffers = store.buffers.filter((x) => x !== b);
                store.bump();
              }}>{tl("Remove")}</button>
            </div>
            <div className="daw-pieces">
              {b.gate.pieces.map((p) => (
                <button key={p.id} type="button" className="daw-piece" title={tl("Add at the playhead (Alt-click to listen)")}
                  style={{ width: Math.max(8, Math.min(160, (p.channels[0]?.length ?? 0) / b.gate.rate * 20)) }}
                  onClick={(e) => (e.altKey ? api.audition(p.channels, b.gate.rate) : dropPiece(b, p.id))}>
                  {((p.channels[0]?.length ?? 0) / b.gate.rate).toFixed(1)}s
                </button>
              ))}
              {!b.gate.pieces.length && <small>{tl("Waiting for sound…")}</small>}
            </div>
          </div>
        ))}
      </details>

      <details>
        <summary>{tl("Capture the Studio's output")}</summary>
        <p className="daw-tool-note">{tl("Keeps the last stretch of everything the Studio plays, so a happy accident can be grabbed and resampled.")}</p>
        <div className="daw-tool-row">
          <label className="daw-field"><span>{tl("Keep s")}</span><input type="number" min={5} max={600} value={outSeconds} disabled={!!store.output} onChange={(e) => setOutSeconds(e.currentTarget.value)} /></label>
          <button type="button" className="daw-mini" aria-pressed={!!store.output} onClick={() => void toggleOutput()}>{store.output ? tl("Stop capturing") : tl("Start capturing")}</button>
          <label className="daw-field"><span>{tl("Grab last s")}</span><input type="number" min={1} value={grab} onChange={(e) => setGrab(e.currentTarget.value)} /></label>
          <button type="button" className="daw-mini" disabled={!store.output} onClick={grabOutput}>{tl("Grab as clip")}</button>
          {store.output && <small>{store.output.ring.held.toFixed(0)}{" "}{tl("s held")}</small>}
        </div>
      </details>
      {note && <p className="daw-tool-note" role="status">{note}</p>}
    </div>
  );
}

/* ================= Post-production ================= */

async function decodeFile(ctx: AudioContext, bytes: ArrayBuffer) {
  return ctx.decodeAudioData(bytes.slice(0));
}

export function PostPanel({ api }: { api: RecordApi }) {
  const s = api.session;
  const tc: Timecode = s.timecode ?? DEFAULT_TIMECODE;
  const setTc = (patch: Partial<Timecode>) => api.change({ ...s, timecode: { ...tc, ...patch } }, "Timecode");
  const [startText, setStartText] = useState(formatTimecode(0, tc));
  const [note, setNote] = useState("");
  const [split, setSplit] = useState(true);
  const [skipUnused, setSkipUnused] = useState(true);
  const [oldCut, setOldCut] = useState<EdlCut | null>(null);
  const [newCut, setNewCut] = useState<EdlCut | null>(null);
  const [changes, setChanges] = useState<Change[]>([]);
  const cues = s.adr ?? [];
  const setCues = (next: AdrCue[], label: string) => {
    const out: Session = { ...s, adr: next };
    if (!next.length) delete out.adr;
    api.change(out, label);
  };

  const importField = async (files: FileList) => {
    const ctx = api.context();
    if (!ctx) return;
    setNote("Reading field recordings…");
    try {
      const read: { name: string; file: FieldFile; bytes: ArrayBuffer }[] = [];
      for (const f of Array.from(files)) {
        const bytes = await f.arrayBuffer();
        const file = readFieldWav(bytes);
        if (!file) throw new Error(f.name + " is not a WAV file.");
        read.push({ name: f.name, file, bytes });
      }
      const plan = planFieldImport(read, { split, skipUnused, sessionStart: s.timecode ? s.timecode.start : undefined, at: api.cursor });
      const tracks: Parameters<RecordApi["addField"]>[0] = [];
      const decoded = new Map<number, AudioBuffer>();
      for (const p of plan.placements) {
        let buf = decoded.get(p.file);
        if (!buf) {
          buf = await decodeFile(ctx, read[p.file].bytes);
          decoded.set(p.file, buf);
        }
        const channels = p.channels.length === 1 ? [buf.getChannelData(Math.min(p.channels[0], buf.numberOfChannels - 1))] : Array.from({ length: buf.numberOfChannels }, (_, i) => buf!.getChannelData(i));
        tracks.push({ name: p.name, channels, rate: buf.sampleRate, at: p.start, info: { ...read[p.file].file.info, ...(p.channels.length === 1 ? { channel: channelName(read[p.file].file, read[p.file].name, p.channels[0], true) } : {}) } });
      }
      api.addField(tracks, plan.start);
      setNote(`${tracks.length} track${tracks.length === 1 ? "" : "s"} from ${read.length} file${read.length === 1 ? "" : "s"}${plan.start !== undefined ? ", placed by timecode" : ""}.`);
    } catch (e) {
      setNote("Could not import: " + message(e));
    }
  };
  const readEdl = async (file: File, which: "old" | "new") => {
    const cut = readCut(await file.text(), tc.fps);
    if (!cut.events.length) return setNote("No events in " + file.name + ".");
    if (which === "old") setOldCut(cut);
    else setNewCut(cut);
    const o = which === "old" ? cut : oldCut,
      n = which === "new" ? cut : newCut;
    if (o && n) setChanges(changeList(o, n));
  };

  return (
    <div className="daw-tool-panel" aria-label={tl("Post-production")}>
      <details open>
        <summary>{tl("Timecode")}</summary>
        <div className="daw-tool-row">
          <label className="daw-field"><span>{tl("Frame rate")}</span>
            <select value={tc.fps} onChange={(e) => setTc({ fps: Number(e.currentTarget.value), drop: false })}>{TIMECODE_RATES.map((r) => <option key={r} value={r}>{r}</option>)}</select>
          </label>
          {(tc.fps === 29.97 || tc.fps === 59.94) && <label className="daw-check"><input type="checkbox" checked={tc.drop} onChange={(e) => setTc({ drop: e.currentTarget.checked })} />{" "}{tl("Drop frame")}</label>}
          <label className="daw-field"><span>{tl("Timeline starts at")}</span>
            <input value={startText} onChange={(e) => setStartText(e.currentTarget.value)} onBlur={() => {
              const v = parseTimecode(startText, tc.fps, tc.drop);
              if (v === null) setStartText(formatTimecode(0, tc));
              else setTc({ start: v });
            }} />
          </label>
          <b className="daw-timecode" aria-label={tl("Playhead timecode")}>{formatTimecode(api.cursor, tc)}</b>
        </div>
      </details>

      <details>
        <summary>{tl("ADR cues (")}{cues.length})</summary>
        <div className="daw-tool-row">
          <button type="button" className="daw-mini" onClick={() => {
            const a = s.loop.end > s.loop.start ? s.loop.start : api.cursor;
            const b = s.loop.end > s.loop.start ? s.loop.end : api.cursor + 3;
            setCues([...cues, { id: api.newId(), start: a, end: b, character: "", line: "", status: "todo" as const }].sort((x, y) => x.start - y.start), "Add ADR cue");
          }}>{tl("Add cue (loop range)")}</button>
          <button type="button" className="daw-mini" disabled={!cues.length} onClick={() => download(new Blob([adrCsv(s)], { type: "text/csv" }), sessionName(s) + " ADR.csv")}>{tl("Cue sheet CSV")}</button>
          <button type="button" className="daw-mini" disabled={!cues.length} onClick={() => api.change({ ...s, markers: [...s.markers.filter((m) => !m.id.startsWith("adr:")), ...adrMarkers(cues)] }, "ADR markers")}>{tl("Markers from cues")}</button>
        </div>
        <ol className="daw-tool-list">
          {cues.map((c, i) => (
            <li key={c.id} className="daw-adr">
              <button type="button" className="daw-link" onClick={() => api.seek(Math.max(0, c.start - 3))} title={tl("Go to 3 s before the cue")}>{adrNumber(c, i)}</button>
              <small>{formatTimecode(c.start, tc)}–{formatTimecode(c.end, tc)}</small>
              <input aria-label={tl("Character")} placeholder={tl("Character")} value={c.character} onChange={(e) => setCues(cues.map((x) => (x.id === c.id ? { ...x, character: e.currentTarget.value.slice(0, 60) } : x)), "Edit ADR cue")} />
              <input aria-label={tl("Line")} placeholder={tl("Line")} value={c.line} onChange={(e) => setCues(cues.map((x) => (x.id === c.id ? { ...x, line: e.currentTarget.value.slice(0, 500) } : x)), "Edit ADR cue")} />
              <select aria-label={tl("Status")} value={c.status} onChange={(e) => setCues(cues.map((x) => (x.id === c.id ? { ...x, status: e.currentTarget.value as AdrCue["status"] } : x)), "ADR status")}>{ADR_STATUS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
              <button type="button" className="daw-mini" onClick={() => setCues(cues.filter((x) => x.id !== c.id), "Remove ADR cue")}>{tl("Remove")}</button>
            </li>
          ))}
        </ol>
      </details>

      <details>
        <summary>{tl("Markers as EDL")}</summary>
        <button type="button" className="daw-mini" disabled={!s.markers.length} onClick={() => download(new Blob([markersEdl(sessionName(s), s.markers, tc)], { type: "text/plain" }), sessionName(s) + " markers.edl")}>{tl("Export markers EDL")}</button>
      </details>

      <details>
        <summary>{tl("Field recorder import")}</summary>
        <p className="daw-tool-note">{tl("Broadcast WAV files are placed by their timecode, named from their scene, take and channel names, and polyphonic files can be split to one track per microphone.")}</p>
        <div className="daw-tool-row">
          <label className="daw-check"><input type="checkbox" checked={split} onChange={(e) => setSplit(e.currentTarget.checked)} />{" "}{tl("One track per channel")}</label>
          <label className="daw-check"><input type="checkbox" checked={skipUnused} onChange={(e) => setSkipUnused(e.currentTarget.checked)} />{" "}{tl("Skip channels marked unused")}</label>
          <label className="daw-mini daw-file">
            {tl("Choose WAV files")}
            <input type="file" accept=".wav,.bwf,.rf64,audio/wav" multiple hidden onChange={(e) => {
              const files = e.currentTarget.files;
              if (files?.length) void importField(files);
              e.currentTarget.value = "";
            }} />
          </label>
        </div>
      </details>

      <details>
        <summary>{tl("Conform to a new picture cut")}</summary>
        <p className="daw-tool-note">{tl("Load the EDL the sound was cut to and the EDL of the new picture edit. The change list shows what moved; Conform rebuilds the timeline to the new cut.")}</p>
        <div className="daw-tool-row">
          <label className="daw-mini daw-file">{tl("Old cut EDL")}{oldCut ? " ✓" : ""}<input type="file" accept=".edl,text/plain" hidden onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void readEdl(f, "old");
          }} /></label>
          <label className="daw-mini daw-file">{tl("New cut EDL")}{newCut ? " ✓" : ""}<input type="file" accept=".edl,text/plain" hidden onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void readEdl(f, "new");
          }} /></label>
          <button type="button" className="daw-mini" disabled={!changes.length} onClick={() => download(new Blob([changeCsv(changes)], { type: "text/csv" }), "change list.csv")}>{tl("Change list CSV")}</button>
          <button type="button" className="daw-button" disabled={!oldCut || !newCut} onClick={() => {
            if (!oldCut || !newCut) return;
            const zero = (cut: EdlCut) => Math.min(...cut.events.map((x) => x.recIn));
            api.change(conformSession(s, mapCuts(oldCut, newCut), zero(oldCut), zero(newCut), api.newId), "Conform to new cut");
            setNote("Conformed. New or lengthened picture is marked “New picture”.");
          }}>{tl("Conform")}</button>
        </div>
        {changes.length > 0 && (
          <ul className="daw-tool-list">
            {changes.slice(0, 200).map((c, i) => (
              <li key={i}><b>{c.kind}</b> {c.event} {c.name ?? c.reel}{c.shift ? ` (${c.shift > 0 ? "+" : ""}${c.shift.toFixed(2)} s)` : ""}</li>
            ))}
          </ul>
        )}
      </details>
      {note && <p className="daw-tool-note" role="status">{note}</p>}
    </div>
  );
}

/* ================= Collaboration ================= */

export function CollabPanel({ api }: { api: RecordApi }) {
  const s = api.session;
  const [text, setText] = useState("");
  const [reply, setReply] = useState<Record<string, string>>({});
  const [versionName, setVersionName] = useState("");
  const [compare, setCompare] = useState<{ id: string; lines: string[] } | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [remote, setRemote] = useState<ProjectVersion[] | null>(null);
  const [shares, setShares] = useState<ProjectShare[] | null>(null);
  const [targets, setTargets] = useState<{ username: string; display_name: string }[]>([]);
  const [note, setNote] = useState("");
  const comments = (s.comments ?? []).filter((c) => showResolved || !c.resolved);
  const project = api.accountProject;
  const loadedFor = useRef("");

  useEffect(() => {
    if (!project || loadedFor.current === project.id) return;
    loadedFor.current = project.id;
    listProjectVersions(project.id).then(setRemote, () => setRemote(null));
    listProjectShares(project.id).then(setShares, () => setShares(null));
    listShareTargets().then(setTargets, () => setTargets([]));
  }, [project]);

  const saveShares = (next: ProjectShare[]) => {
    if (!project) return;
    setProjectShares(project.id, next.map((x) => ({ username: x.username, access: x.access }))).then(
      (r) => {
        setShares(r);
        setNote("Sharing saved.");
      },
      (e) => setNote(message(e)),
    );
  };

  return (
    <div className="daw-tool-panel" aria-label={tl("Comments and versions")}>
      <details open>
        <summary>{tl("Comments (")}{(s.comments ?? []).filter((c) => !c.resolved).length}{" "}{tl("open)")}</summary>
        <form className="daw-tool-row" onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          const range = s.loop.enabled && s.loop.end > s.loop.start && api.cursor >= s.loop.start && api.cursor <= s.loop.end;
          api.change(addComment(s, { id: api.newId(), time: range ? s.loop.start : api.cursor, ...(range ? { end: s.loop.end } : {}), ...(api.track ? { track: api.track.id } : {}), author: api.author, text: text.trim().slice(0, 2000), at: Date.now() }), "Add comment");
          setText("");
        }}>
          <input aria-label={tl("Comment")} placeholder={`Comment at ${formatClock(api.cursor)}`} value={text} onChange={(e) => setText(e.currentTarget.value)} />
          <button type="submit" className="daw-mini" disabled={!text.trim()}>{tl("Add")}</button>
          <label className="daw-check"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.currentTarget.checked)} />{" "}{tl("Show resolved")}</label>
        </form>
        <ul className="daw-tool-list">
          {comments.map((c) => (
            <li key={c.id} className={c.resolved ? "is-resolved" : ""}>
              <button type="button" className="daw-link" onClick={() => api.seek(c.time)}>{formatClock(c.time)}{c.end !== undefined ? "–" + formatClock(c.end) : ""}</button>
              <b> {c.author || tl("Someone")}</b>{c.track && <small> on {s.tracks.find((t) => t.id === c.track)?.name}</small>}: {c.text}
              {(c.replies ?? []).map((r) => <div key={r.id} className="daw-reply"><b>{r.author || tl("Someone")}</b>: {r.text}</div>)}
              <div className="daw-tool-row">
                <input aria-label={tl("Reply")} placeholder={tl("Reply")} value={reply[c.id] ?? ""} onChange={(e) => setReply({ ...reply, [c.id]: e.currentTarget.value })} />
                <button type="button" className="daw-mini" disabled={!reply[c.id]?.trim()} onClick={() => {
                  api.change(replyTo(s, c.id, { id: api.newId(), author: api.author, text: reply[c.id].trim().slice(0, 2000), at: Date.now() }), "Reply");
                  setReply({ ...reply, [c.id]: "" });
                }}>{tl("Reply")}</button>
                <button type="button" className="daw-mini" onClick={() => api.change(editComment(s, c.id, { resolved: !c.resolved }), c.resolved ? "Reopen comment" : "Resolve comment")}>{c.resolved ? tl("Reopen") : tl("Resolve")}</button>
                <button type="button" className="daw-mini" onClick={() => api.change(removeComment(s, c.id), "Delete comment")}>{tl("Delete")}</button>
              </div>
            </li>
          ))}
        </ul>
      </details>

      <details>
        <summary>{tl("Versions in this project (")}{s.versions?.length ?? 0})</summary>
        <div className="daw-tool-row">
          <input aria-label={tl("Version name")} placeholder={tl("Version name")} value={versionName} onChange={(e) => setVersionName(e.currentTarget.value)} />
          <button type="button" className="daw-mini" onClick={() => {
            api.change(saveVersion(s, api.newId(), versionName), "Save version");
            setVersionName("");
          }}>{tl("Save version")}</button>
        </div>
        <ul className="daw-tool-list">
          {[...(s.versions ?? [])].reverse().map((v) => (
            <li key={v.id}>
              <b>{v.name}</b> <small>{new Date(v.at).toLocaleString()}</small>
              <span className="daw-tool-actions">
                <button type="button" className="daw-mini" onClick={() => setCompare(compare?.id === v.id ? null : { id: v.id, lines: compareSessions(v.session, s) })}>{tl("Compare")}</button>
                <button type="button" className="daw-mini" onClick={() => api.change(restoreVersion(s, v.id), "Restore version")}>{tl("Restore")}</button>
                <button type="button" className="daw-mini" onClick={() => {
                  const b = branchFrom(s, v.id);
                  if (b) download(api.pack({ ...b, sources: s.sources }), sessionName(b) + ".audiotheca");
                }} title={tl("Saves this version as a separate project file")}>{tl("Branch")}</button>
                <button type="button" className="daw-mini" onClick={() => api.change(deleteVersion(s, v.id), "Delete version")}>{tl("Delete")}</button>
              </span>
              {compare?.id === v.id && <ul className="daw-compare">{compare.lines.length ? compare.lines.map((l, i) => <li key={i}>{l}</li>) : <li>{tl("No differences.")}</li>}</ul>}
            </li>
          ))}
        </ul>
      </details>

      <details>
        <summary>{tl("Saved on the server")}</summary>
        {!project ? <p className="daw-tool-note">{tl("Save the project to your account (Project menu) to keep every save as a version and share it with other people on this server.")}</p> : (
          <>
            <p className="daw-tool-note">{project.name}{tl(": each save keeps the one before as a version.")}</p>
            <ul className="daw-tool-list">
              {(remote ?? []).map((v) => (
                <li key={v.id}>
                  <b>{v.label || new Date(v.saved_at * 1000).toLocaleString()}</b> <small>by {v.saved_by}</small>
                  <button type="button" className="daw-mini" onClick={() => readProjectVersion(project.id, v.id).then(api.openBlob, (e) => setNote(message(e)))}>{tl("Open")}</button>
                  <button type="button" className="daw-mini" onClick={() => restoreProjectVersion(project.id, v.id).then(() => setNote("Restored on the server. Open the project again to load it."), (e) => setNote(message(e)))}>{tl("Restore")}</button>
                </li>
              ))}
              {remote && !remote.length && <li>{tl("No earlier versions yet.")}</li>}
            </ul>
            {shares && (
              <>
                <p className="daw-tool-note">{tl("Shared with:")}</p>
                <ul className="daw-tool-list">
                  {shares.map((x) => (
                    <li key={x.username}>
                      {x.display_name || x.username}
                      <select aria-label={"Access for " + x.username} value={x.access} onChange={(e) => saveShares(shares.map((y) => (y.username === x.username ? { ...y, access: e.currentTarget.value as ProjectShare["access"] } : y)))}>
                        <option value="view">{tl("Can listen")}</option>
                        <option value="comment">{tl("Can comment")}</option>
                        <option value="edit">{tl("Can edit")}</option>
                      </select>
                      <button type="button" className="daw-mini" onClick={() => saveShares(shares.filter((y) => y.username !== x.username))}>{tl("Remove")}</button>
                    </li>
                  ))}
                </ul>
                <select aria-label={tl("Share with")} value="" onChange={(e) => {
                  const who = targets.find((x) => x.username === e.currentTarget.value);
                  if (who) saveShares([...shares, { ...who, access: "view" }]);
                }}>
                  <option value="">{tl("Share with…")}</option>
                  {targets.filter((x) => !shares.some((y) => y.username === x.username)).map((x) => <option key={x.username} value={x.username}>{x.display_name || x.username}</option>)}
                </select>
              </>
            )}
          </>
        )}
      </details>
      {note && <p className="daw-tool-note" role="status">{note}</p>}
    </div>
  );
}

