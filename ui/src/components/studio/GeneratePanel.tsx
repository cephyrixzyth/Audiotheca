import { useEffect, useRef, useState } from "react";
import {
  fetchGenerateJob, fetchGenerateStatus, mediaStreamUrl, startGenerate, startVoiceConversion,
  type GenerateJob, type GenerateStatus,
} from "../../api/client";
import { encodeWav } from "../../studio/encode";
import type { Clip, Session } from "../../studio/model";
import "./sequencing.css";

import { t } from "../../i18n";
export type GeneratePanelApi = {
  session: Session;
  /** The selected clip, used as the recording for voice conversion. */
  clip: Clip | null;
  buffer: (sourceId: string) => AudioBuffer | undefined;
  decode: (data: ArrayBuffer) => Promise<AudioBuffer>;
  audition: (channels: Float32Array[] | null, rate: number) => void;
  /** Puts audio on a new track at the playhead. */
  place: (channels: Float32Array[], name: string) => void;
};

type Result = { job: GenerateJob; channels: Float32Array[]; rate: number; name: string };

const POLL_MS = 1000;

/** The audio inside a clip's window, as plain channel arrays. */
export function clipWindow(clip: Clip, buffer: AudioBuffer): Float32Array[] {
  const from = Math.max(0, Math.floor(clip.offset * buffer.sampleRate));
  const to = Math.min(buffer.length, from + Math.ceil(clip.length * buffer.sampleRate));
  return Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch).slice(from, to));
}

function channelsOf(buffer: AudioBuffer): Float32Array[] {
  return Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch).slice());
}

/** Text-to-music, text-to-sound-effect and voice conversion through an extension the user adds. */
export function GeneratePanel({ api }: { api: GeneratePanelApi }) {
  const [status, setStatus] = useState<GenerateStatus | null>(null);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<"music" | "sfx">("sfx");
  const [prompt, setPrompt] = useState("");
  const [seconds, setSeconds] = useState(8);
  const [voice, setVoice] = useState("");
  const [job, setJob] = useState<GenerateJob | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const apiRef = useRef(api);
  apiRef.current = api;

  useEffect(() => {
    let live = true;
    fetchGenerateStatus().then((s) => { if (live) setStatus(s); }).catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, []);

  const running = job?.status === "running";
  useEffect(() => {
    if (!job || job.status !== "running") return;
    let live = true;
    const timer = window.setInterval(() => {
      fetchGenerateJob(job.id).then(async (next) => {
        if (!live || next.status === "running") return;
        setJob(next);
        if (next.status === "failed" || !next.path) { setError(next.error || "The job failed."); return; }
        const res = await fetch(await mediaStreamUrl(next.path));
        if (!res.ok) throw new Error("Could not load the generated sound.");
        const buffer = await apiRef.current.decode(await res.arrayBuffer());
        const name = next.kind === "voice" ? `Voice: ${next.voice}` : next.prompt.slice(0, 40);
        const result = { job: next, channels: channelsOf(buffer), rate: buffer.sampleRate, name };
        setResults((r) => [result, ...r].slice(0, 12));
        apiRef.current.place(result.channels, name);
      }).catch((e: Error) => { if (live) { setError(e.message); setJob(null); } });
    }, POLL_MS);
    return () => { live = false; window.clearInterval(timer); };
  }, [job]);

  async function generate() {
    setError("");
    try { setJob(await startGenerate(kind, prompt, seconds)); } catch (e) { setError((e as Error).message); }
  }

  async function convert() {
    const clip = api.clip;
    const buffer = clip?.sourceId ? api.buffer(clip.sourceId) : undefined;
    if (!clip || !buffer) { setError("Select an audio clip to convert."); return; }
    setError("");
    try {
      const wav = encodeWav(clipWindow(clip, buffer), buffer.sampleRate, 24);
      setJob(await startVoiceConversion(wav, voice.trim(), clip.name));
    } catch (e) { setError((e as Error).message); }
  }

  if (!status) return <section className="seq-panel" aria-label={t("Generate sounds")}><p className="muted">{error || t("Checking for a generator…")}</p></section>;
  const max = status.max_seconds;
  return (
    <section className="seq-panel gen-panel" aria-label={t("Generate sounds")}>
      {status.help && (
        <div className="gen-help">
          <p>{status.help.summary}</p>
          <ul>{status.help.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
      <fieldset disabled={!status.generate || running}>
        <legend>{t("From a description")}{status.generate ? "" : t(" (needs an extension)")}</legend>
        <div className="gen-row">
          <label>{t("Kind")}
            <select value={kind} onChange={(e) => setKind(e.target.value as "music" | "sfx")}>
              <option value="sfx">{t("Sound effect")}</option>
              <option value="music">{t("Music")}</option>
            </select>
          </label>
          <label>{t("Seconds")}
            <input type="number" min={0.5} max={max} step={0.5} value={seconds}
              onChange={(e) => setSeconds(Math.min(max, Math.max(0.5, Number(e.target.value) || 8)))} />
          </label>
        </div>
        <label className="gen-prompt">{t("Description")}
          <textarea rows={2} maxLength={500} value={prompt} placeholder={t("Heavy wooden door creaks open, then slams")}
            onChange={(e) => setPrompt(e.target.value)} />
        </label>
        <button type="button" onClick={() => void generate()} disabled={!prompt.trim()}>{t("Generate")}</button>
      </fieldset>
      <fieldset disabled={!status.voice || running}>
        <legend>{t("Voice conversion")}{status.voice ? "" : t(" (needs an extension)")}</legend>
        <p className="muted">{api.clip?.sourceId ? `Converts the selected clip "${api.clip.name}".` : t("Select an audio clip to convert.")}</p>
        <div className="gen-row">
          <label>{t("Voice")}
            <input value={voice} maxLength={80} placeholder={t("Voice name the extension knows")} onChange={(e) => setVoice(e.target.value)} />
          </label>
          <button type="button" onClick={() => void convert()} disabled={!voice.trim() || !api.clip?.sourceId}>{t("Convert")}</button>
        </div>
      </fieldset>
      {running && <p role="status">{t("Working… (")}{job?.engine})</p>}
      {error && <p role="alert" className="gen-error">{error}</p>}
      {results.length > 0 && (
        <ul className="gen-results" aria-label={t("Generated sounds")}>
          {results.map((r) => (
            <li key={r.job.id}>
              <span>{r.name}</span>
              <button type="button" onClick={() => api.audition(r.channels, r.rate)}>{t("Play")}</button>
              <button type="button" onClick={() => api.place(r.channels, r.name)}>{t("Place again")}</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
