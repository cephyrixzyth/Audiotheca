/**
 * Studio panels for voice work: speech (transcripts, edit by text, fillers and pauses,
 * subtitles, speech search across the library) and the pitch editor.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { Clip, Session, Source, Word } from "../../studio/model";
import { formatClock, isMidi } from "../../studio/model";
import type { TimelineWord } from "../../studio/transcript";
import {
  clipWords,
  cutSpans,
  cutsForWords,
  fillerIndexes,
  longPauses,
  parseSubtitles,
  searchWords,
  sessionWords,
  timelineToWords,
  toSrt,
  toText,
  toVtt,
  transcriptOf,
} from "../../studio/transcript";
import type { PitchNote, PitchShift } from "../../studio/pitchEdit";
import { SCALES, autoShifts, detectNotes, pitchTrack } from "../../studio/pitchEdit";
import type { RepairStep } from "../../studio/restore";
import { NOTE_NAMES } from "../../studio/metronome";
import { encodeWav } from "../../studio/encode";
import type { SpeechHit, TranscriptStatus } from "../../api/transcripts";
import { fetchTranscript, fetchTranscriptStatus, searchSpeech, startTranscripts, transcribeAudio, waitForTranscript } from "../../api/transcripts";
import { download } from "./studioPrefs";
import type { EditApi } from "./EditPanels";

import { t } from "../../i18n";
export type VoiceApi = EditApi & {
  /** Re-renders the selected clips through a repair chain (null removes it). */
  repair: (steps: RepairStep[] | null, progress: (done: number, label: string) => void) => Promise<{ error: string }>;
  /** Adds a library file to the Studio (for a speech search hit). */
  openLibrary: (path: string, at?: number) => void;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Follows a clip's source back through same-timing renders to the audio that was recorded or imported. */
function rootOf(s: Session, id: string): Source | undefined {
  let src = s.sources.find((x) => x.id === id);
  for (let guard = 0; src && guard < 16; guard++) {
    const from = src.repair?.from ?? src.plugins?.from ?? src.script?.from;
    const next = from ? s.sources.find((x) => x.id === from) : undefined;
    if (!next) return src;
    src = next;
  }
  return src;
}

function setTranscript(s: Session, sourceId: string, words: Word[], engine?: string, language?: string | null): Session {
  return { ...s, sources: s.sources.map((x) => (x.id === sourceId ? { ...x, transcript: { words, ...(engine ? { engine } : {}), ...(language ? { language } : {}), at: Date.now() } } : x)) };
}

/* ================= Speech ================= */

export function SpeechPanel({ api }: { api: VoiceApi }) {
  const s = api.session;
  const clip = api.clips.find((c) => !isMidi(c));
  const root = clip ? rootOf(s, clip.sourceId) : undefined;
  const [status, setStatus] = useState<TranscriptStatus | null>(null);
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [libQuery, setLibQuery] = useState("");
  const [hits, setHits] = useState<SpeechHit[]>([]);
  const [pause, setPause] = useState("0.8");
  const [keep, setKeep] = useState("0.3");
  const [everyTrack, setEveryTrack] = useState(true);
  const stop = useRef({ stop: false });
  useEffect(() => {
    fetchTranscriptStatus().then(setStatus, () => setStatus(null));
    const signal = stop.current;
    return () => void (signal.stop = true);
  }, []);
  const words: TimelineWord[] = useMemo(() => (api.track && clip ? clipWords(s, api.track.id, clip) : []), [s, api.track, clip]);
  const all = useMemo(() => sessionWords(s), [s]);
  const found = useMemo(() => (query.trim() ? searchWords(all, query) : []), [all, query]);
  const key = (w: TimelineWord) => w.clipId + ":" + w.index;

  const transcribe = async () => {
    if (!clip || !root) return;
    setWorking(true);
    setNote("Transcribing… this runs on the server and can take a while.");
    try {
      let words: Word[] = [];
      let engine = "",
        language: string | null = null;
      if (root.library) {
        const job = await waitForTranscript(await startTranscripts([root.library]), (j) => setNote(`Transcribing ${j.done}/${j.total}…`), stop.current);
        if (job.status !== "done") throw new Error(job.error || job.failed[0]?.error || "Transcription stopped.");
        const rec = await fetchTranscript(root.library);
        words = rec.words;
        engine = rec.engine ?? "";
        language = rec.language;
      } else {
        const a = api.audio(root.id);
        if (!a) throw new Error("The audio is not loaded.");
        const job = await waitForTranscript(await transcribeAudio(encodeWav(a.channels, a.rate, 16)), () => setNote("Transcribing…"), stop.current);
        if (job.status !== "done" || !job.result) throw new Error(job.error || "Transcription stopped.");
        words = job.result.words;
        engine = job.result.engine;
        language = job.result.language;
      }
      api.change(setTranscript(api.session, root.id, words, engine, language), "Transcribe");
      setNote(`${words.length} words.`);
    } catch (e) {
      setNote(message(e));
    } finally {
      setWorking(false);
    }
  };
  const importSubs = async (file: File) => {
    if (!root || !clip) return;
    const parsed = parseSubtitles(await file.text());
    if (!parsed.length) return setNote("No cues found in that file.");
    // Subtitle times are timeline times from the clip's start; store them in the source's seconds.
    const words = parsed.map((w) => ({ ...w, start: w.start + clip.offset, end: w.end + clip.offset }));
    api.change(setTranscript(s, root.id, words, "subtitles"), "Import subtitles");
    setNote(`${words.length} lines imported.`);
  };
  const cut = (chosen: TimelineWord[], label: string) => {
    if (!chosen.length) return setNote("Nothing to cut.");
    const spans = cutsForWords(chosen, words.length ? words : all);
    api.change(cutSpans(s, spans, api.newId, everyTrack, api.track ? [api.track.id] : []), label);
    setPicked(new Set());
    setNote(`${label}: ${chosen.length} word${chosen.length === 1 ? "" : "s"}.`);
  };
  const exportAs = (kind: "srt" | "vtt" | "txt") => {
    const list = timelineToWords(words.length ? words : all);
    if (!list.length) return setNote("No words to export.");
    const text = kind === "srt" ? toSrt(list) : kind === "vtt" ? toVtt(list) : toText(list);
    download(new Blob([text], { type: "text/plain;charset=utf-8" }), (s.name || "transcript") + "." + kind);
  };

  return (
    <div className="daw-tool-panel" aria-label={t("Speech")}>
      <p className="daw-tool-note">
        {status?.available ? `Transcription engine: ${status.engine}.` : status?.install ? `No transcription engine on the server. ${status.install.summary}` : t("Transcription needs the Audiotheca server.")}
        {status?.install?.command && !status.available && <code> {status.install.command}</code>}
      </p>
      <div className="daw-tool-row">
        <button type="button" className="daw-mini" disabled={!clip || working || !status?.available} onClick={() => void transcribe()}>{transcriptOf(s, clip?.sourceId ?? "") ? t("Transcribe again") : t("Transcribe clip")}</button>
        <label className="daw-mini daw-file">
          {t("Import SRT/VTT")}
          <input type="file" accept=".srt,.vtt,text/vtt" hidden disabled={!clip} onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void importSubs(f);
          }} />
        </label>
        <button type="button" className="daw-mini" onClick={() => exportAs("srt")}>SRT</button>
        <button type="button" className="daw-mini" onClick={() => exportAs("vtt")}>VTT</button>
        <button type="button" className="daw-mini" onClick={() => exportAs("txt")}>{t("Text")}</button>
      </div>

      {words.length > 0 && (
        <>
          <p className="daw-tool-note">{t("Click a word to go there; Shift-click to pick words, then cut them out of the audio.")}</p>
          <div className="daw-words" role="list">
            {words.map((w) => (
              <button key={key(w)} type="button" role="listitem"
                className={"daw-word" + (picked.has(key(w)) ? " is-picked" : "") + (fillerIndexes([w]).length ? " is-filler" : "")}
                title={formatClock(w.at)}
                onClick={(e) => {
                  if (e.shiftKey || e.ctrlKey || e.metaKey) {
                    const next = new Set(picked);
                    if (next.has(key(w))) next.delete(key(w));
                    else next.add(key(w));
                    setPicked(next);
                  } else api.seek(w.at);
                }}>
                {w.speaker && <small>{w.speaker}: </small>}
                {w.text}
              </button>
            ))}
          </div>
          <div className="daw-tool-row">
            <button type="button" className="daw-mini" disabled={!picked.size} onClick={() => cut(words.filter((w) => picked.has(key(w))), "Cut words")}>{t("Cut picked words")}</button>
            <button type="button" className="daw-mini" onClick={() => cut(fillerIndexes(words).map((i) => words[i]), "Remove fillers")}>{t("Remove fillers (um, uh…)")}</button>
            <label className="daw-check"><input type="checkbox" checked={everyTrack} onChange={(e) => setEveryTrack(e.currentTarget.checked)} />{" "}{t("Cut every track")}</label>
          </div>
          <div className="daw-tool-row">
            <label className="daw-field"><span>{t("Pauses longer than s")}</span><input type="number" step={0.1} value={pause} onChange={(e) => setPause(e.currentTarget.value)} /></label>
            <label className="daw-field"><span>{t("Shorten to s")}</span><input type="number" step={0.1} value={keep} onChange={(e) => setKeep(e.currentTarget.value)} /></label>
            <button type="button" className="daw-mini" onClick={() => {
              const spans = longPauses(words, Number(pause) || 0.8, Number(keep) || 0.3);
              if (!spans.length) return setNote("No pauses that long.");
              api.change(cutSpans(s, spans, api.newId, everyTrack, api.track ? [api.track.id] : []), "Shorten pauses");
              setNote(`${spans.length} pause${spans.length === 1 ? "" : "s"} shortened.`);
            }}>{t("Shorten pauses")}</button>
          </div>
        </>
      )}

      <details open={!!query}>
        <summary>{t("Find words in this project")}</summary>
        <input type="search" aria-label={t("Find spoken words")} placeholder={t("Words to find")} value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
        <ul className="daw-tool-list">
          {found.slice(0, 100).map((hit, i) => (
            <li key={i}><button type="button" className="daw-link" onClick={() => {
              api.seek(hit[0].at);
              api.select(hit[0].trackId, [hit[0].clipId]);
            }}>{formatClock(hit[0].at)} · {hit.map((w) => w.text).join(" ")}</button></li>
          ))}
          {query.trim() && !found.length && <li>{t("No matches.")}</li>}
        </ul>
      </details>

      <details>
        <summary>{t("Search speech across the library")}</summary>
        <form className="daw-tool-row" onSubmit={(e) => {
          e.preventDefault();
          searchSpeech(libQuery).then((r) => {
            setHits(r.hits);
            setNote(`${r.hits.length} hit${r.hits.length === 1 ? "" : "s"} in ${r.files} transcribed file${r.files === 1 ? "" : "s"}.`);
          }, (err) => setNote(message(err)));
        }}>
          <input type="search" aria-label={t("Search library speech")} placeholder={t("Spoken words")} value={libQuery} onChange={(e) => setLibQuery(e.currentTarget.value)} />
          <button type="submit" className="daw-mini" disabled={libQuery.trim().length < 2}>{t("Search")}</button>
        </form>
        <ul className="daw-tool-list">
          {hits.map((h, i) => (
            <li key={i}>
              <small>{h.path.split(/[\\/]/).pop()} {formatClock(h.time)}</small> {h.before} <mark>{h.match}</mark> {h.after}
              <button type="button" className="daw-mini" onClick={() => api.openLibrary(h.path, api.cursor)}>{t("Add to Studio")}</button>
            </li>
          ))}
        </ul>
        <p className="daw-tool-note">{t("Transcribe library folders from the Library page or with the transcripts API; searched files stay on the server.")}</p>
      </details>
      {note && <p className="daw-tool-note" role="status">{note}</p>}
    </div>
  );
}

/* ================= Pitch editor ================= */

const noteName = (p: number) => NOTE_NAMES[((Math.round(p) % 12) + 12) % 12] + (Math.floor(Math.round(p) / 12) - 1);

function chainOf(s: Session, c: Clip | undefined): RepairStep[] {
  const src = c && s.sources.find((x) => x.id === c.sourceId);
  return src?.repair?.steps ?? [];
}

export function PitchPanel({ api }: { api: VoiceApi }) {
  const s = api.session;
  const clip = api.clips.find((c) => !isMidi(c));
  const src = clip && s.sources.find((x) => x.id === clip.sourceId);
  const root = src?.repair ? s.sources.find((x) => x.id === src.repair!.from) ?? src : src;
  const existing = chainOf(s, clip).find((x) => x.kind === "pitch");
  const [notes, setNotes] = useState<PitchNote[]>([]);
  const [shifts, setShifts] = useState<PitchShift[]>(existing?.shifts ?? []);
  const [key, setKey] = useState(0);
  const [scale, setScale] = useState(SCALES[0].id);
  const [amount, setAmount] = useState(1);
  const [flatten, setFlatten] = useState(0);
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const analysed = useRef("");

  const analyse = () => {
    if (!clip || !root) return;
    const a = api.audio(root.id);
    if (!a) return setNote("The original audio is not loaded.");
    const track = pitchTrack(a.channels, a.rate, clip.offset, clip.offset + clip.length);
    const found = detectNotes(track, clip.offset);
    setNotes(found);
    analysed.current = root.id + ":" + clip.offset + ":" + clip.length;
    if (!existing) setShifts(found.map((n) => ({ start: n.start, end: n.end, shift: 0 })));
    setNote(`${found.length} notes found.`);
  };
  const apply = async (list: PitchShift[] | null) => {
    if (!clip) return;
    const others = chainOf(s, clip).filter((x) => x.kind !== "pitch");
    const live = (list ?? []).filter((x) => Math.abs(x.shift) > 0.005 || (x.flatten ?? 0) > 0);
    const steps = live.length ? [...others, { id: existing?.id ?? api.newId(), kind: "pitch" as const, on: true, params: {}, shifts: live }] : others;
    setWorking(true);
    const r = await api.repair(steps.length ? steps : null, (_d, label) => setNote(label));
    setWorking(false);
    setNote(r.error || (live.length ? `${live.length} notes moved.` : "Pitch edits removed."));
  };
  const lo = notes.length ? Math.floor(Math.min(...notes.map((n) => n.pitch))) - 2 : 48;
  const hi = notes.length ? Math.ceil(Math.max(...notes.map((n) => n.pitch))) + 2 : 72;
  const span = Math.max(1, hi - lo);
  const t0 = clip?.offset ?? 0,
    t1 = (clip?.offset ?? 0) + (clip?.length ?? 1);
  const drag = useRef<{ i: number; y: number; shift: number } | null>(null);

  return (
    <div className="daw-tool-panel" aria-label={t("Pitch editor")}>
      {!clip ? <p className="daw-tool-note">{t("Select a sung or played audio clip (one voice or instrument at a time).")}</p> : (
        <>
          <div className="daw-tool-row">
            <button type="button" className="daw-mini" disabled={working} onClick={analyse}>{t("Find notes")}</button>
            <label className="daw-field"><span>{t("Key")}</span>
              <select value={key} onChange={(e) => setKey(Number(e.currentTarget.value))}>{NOTE_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}</select>
            </label>
            <label className="daw-field"><span>{t("Scale")}</span>
              <select value={scale} onChange={(e) => setScale(e.currentTarget.value)}>{SCALES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
            </label>
            <label className="daw-field"><span>{t("Correction")}{" "}{Math.round(amount * 100)}%</span><input type="range" min={0} max={1} step={0.05} value={amount} onChange={(e) => setAmount(Number(e.currentTarget.value))} /></label>
            <label className="daw-field"><span>{t("Flatten drift")}{" "}{Math.round(flatten * 100)}%</span><input type="range" min={0} max={1} step={0.05} value={flatten} onChange={(e) => setFlatten(Number(e.currentTarget.value))} /></label>
            <button type="button" className="daw-mini" disabled={!notes.length} onClick={() => setShifts(autoShifts(notes, key, scale, amount, flatten))}>{t("Correct to scale")}</button>
          </div>
          <svg className="daw-pitch-view" viewBox="0 0 1000 240" preserveAspectRatio="none" role="img" aria-label={`${notes.length} notes. Drag a note up or down to move its pitch.`}
            onPointerMove={(e: ReactPointerEvent<SVGSVGElement>) => {
              const d = drag.current;
              if (!d) return;
              const r = e.currentTarget.getBoundingClientRect();
              const delta = ((d.y - e.clientY) / r.height) * span;
              setShifts((list) => list.map((x, j) => (j === d.i ? { ...x, shift: Math.round((d.shift + delta) * (e.shiftKey ? 100 : 1)) / (e.shiftKey ? 100 : 1) } : x)));
            }}
            onPointerUp={() => (drag.current = null)}
            onPointerLeave={() => (drag.current = null)}>
            {Array.from({ length: span + 1 }, (_, k) => lo + k).map((p) => (
              <line key={p} x1={0} x2={1000} y1={240 - ((p - lo) / span) * 240} y2={240 - ((p - lo) / span) * 240} className={[1, 3, 6, 8, 10].includes(((p % 12) + 12) % 12) ? "is-sharp" : ""} />
            ))}
            {notes.map((n, i) => {
              const sh = shifts[i]?.shift ?? 0;
              const x = ((n.start - t0) / (t1 - t0)) * 1000,
                w = Math.max(2, ((n.end - n.start) / (t1 - t0)) * 1000);
              const y = (p: number) => 240 - ((p - lo) / span) * 240;
              return (
                <g key={i}>
                  <polyline className="daw-pitch-curve" points={n.curve.map((p, k) => (p > 0 ? `${x + (k / Math.max(1, n.curve.length - 1)) * w},${y(p + sh)}` : "")).filter(Boolean).join(" ")} />
                  <rect className="daw-pitch-note" x={x} width={w} y={y(n.pitch + sh) - 5} height={10} rx={3}
                    onPointerDown={(e) => {
                      (e.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture(e.pointerId);
                      drag.current = { i, y: e.clientY, shift: sh };
                    }}>
                    <title>{`${noteName(n.pitch)} ${sh ? (sh > 0 ? "+" : "") + sh.toFixed(2) + " st" : ""}`}</title>
                  </rect>
                </g>
              );
            })}
          </svg>
          <div className="daw-tool-row">
            <button type="button" className="daw-button" disabled={working || !shifts.length} onClick={() => void apply(shifts)}>{t("Apply pitch edits")}</button>
            <button type="button" className="daw-mini" disabled={working || !existing} onClick={() => void apply(null)}>{t("Remove pitch edits")}</button>
          </div>
        </>
      )}
      {note && <p className="daw-tool-note" role="status">{note}</p>}
    </div>
  );
}
