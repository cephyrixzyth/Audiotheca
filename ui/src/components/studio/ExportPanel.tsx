import { useState } from "react";
import { encodeFlac, encodeWav, zipFiles } from "../../studio/encode";
import type { BitDepth } from "../../studio/encode";
import { releaseTail, renderSession } from "../../studio/engine";
import type { AudioBank } from "../../studio/engine";
import { analyse, applyGain, dbfs, normalizeGain } from "../../studio/loudness";
import type { LoudnessReport, Normalize } from "../../studio/loudness";
import { sessionFilename, sessionLength } from "../../studio/model";
import type { Session } from "../../studio/model";
import { Button } from "../../ui";

export type BounceSettings = {
  format: "wav" | "flac";
  bits: BitDepth;
  rate: 44100 | 48000 | 96000;
  range: "session" | "loop";
  normalize: "off" | "peak" | "lufs14" | "lufs16" | "lufs23";
  dither: boolean;
  tail: number;
  stems: boolean;
};

export const DEFAULT_BOUNCE: BounceSettings = {
  format: "wav",
  bits: 24,
  rate: 48000,
  range: "session",
  normalize: "off",
  dither: true,
  tail: 1,
  stems: false,
};

const NORMALIZE: Record<BounceSettings["normalize"], Normalize> = {
  off: { mode: "off" },
  peak: { mode: "peak", target: -1 },
  lufs14: { mode: "lufs", target: -14 },
  lufs16: { mode: "lufs", target: -16 },
  lufs23: { mode: "lufs", target: -23 },
};

export type BounceResult = { name: string; blob: Blob; report: LoudnessReport; gain: number };

function encode(channels: Float32Array[], rate: number, o: BounceSettings) {
  if (o.format === "flac") return encodeFlac(channels, rate, o.bits === 16 ? 16 : 24, o.dither);
  return encodeWav(channels, rate, o.bits, o.dither);
}

/** Renders, measures, normalises and encodes one bounce. */
export async function bounce(session: Session, bank: AudioBank, o: BounceSettings, only?: Set<string>, label = "") {
  const loop = o.range === "loop" && session.loop.end > session.loop.start;
  const rendered = await renderSession(session, bank, {
    from: loop ? session.loop.start : 0,
    to: loop ? session.loop.end : sessionLength(session),
    sampleRate: o.rate,
    tail: loop ? 0 : Math.max(o.tail, releaseTail(session)),
    only,
  });
  const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
  const before = analyse(channels, o.rate);
  const gain = normalizeGain(before, NORMALIZE[o.normalize]);
  const out = applyGain(channels, gain);
  const report = gain === 1 ? before : analyse(out, o.rate);
  const ext = o.format === "flac" ? ".flac" : ".wav";
  return { name: sessionFilename(session) + label + ext, blob: encode(out, o.rate, o), report, gain };
}

export async function bounceStems(session: Session, bank: AudioBank, o: BounceSettings) {
  const results: BounceResult[] = [];
  for (const t of session.tracks.filter((x) => x.kind !== "bus" && x.clips.length)) {
    const r = await bounce(session, bank, { ...o, normalize: "off" }, new Set([t.id]), " - " + t.name.replace(/[^\p{L}\p{N} ._-]/gu, "_"));
    results.push(r);
  }
  if (!results.length) throw new Error("No tracks with clips to bounce.");
  return results;
}

const fmt = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "-∞");

export function ReportLine({ report }: { report: LoudnessReport }) {
  return (
    <span className="daw-report">
      {fmt(report.lufs)} LUFS · peak {fmt(dbfs(report.peak))} dBFS · true peak {fmt(dbfs(report.truePeak))} dBTP
      {dbfs(report.truePeak) > -1 && <b> · above -1 dBTP</b>}
    </span>
  );
}

export function ExportPanel({
  settings,
  set,
  run,
  busy,
  last,
  hasLoop,
  save,
  saved,
}: {
  settings: BounceSettings;
  set: (s: BounceSettings) => void;
  run: () => void;
  busy: boolean;
  last: { results: BounceResult[]; url: string; name: string } | null;
  hasLoop: boolean;
  /** Saves the last bounce into the library; folder is a library path or empty for the default. */
  save?: (folder: string) => void;
  saved?: string;
}) {
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("");
  const o = settings;
  const field = <K extends keyof BounceSettings>(key: K, value: BounceSettings[K]) => set({ ...o, [key]: value });
  return (
    <details className="daw-export" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Bounce mix or stems…</summary>
      <div className="daw-export-grid">
        <label className="daw-field">
          <span>Format</span>
          <select value={o.format + o.bits} onChange={(e) => {
            const v = e.target.value;
            set({ ...o, format: v.startsWith("flac") ? "flac" : "wav", bits: Number(v.replace(/\D/g, "")) as BitDepth });
          }}>
            <option value="wav16">WAV 16-bit</option>
            <option value="wav24">WAV 24-bit</option>
            <option value="wav32">WAV 32-bit float</option>
            <option value="flac16">FLAC 16-bit</option>
            <option value="flac24">FLAC 24-bit</option>
          </select>
        </label>
        <label className="daw-field">
          <span>Sample rate</span>
          <select value={o.rate} onChange={(e) => field("rate", Number(e.target.value) as BounceSettings["rate"])}>
            <option value={44100}>44.1 kHz</option>
            <option value={48000}>48 kHz</option>
            <option value={96000}>96 kHz</option>
          </select>
        </label>
        <label className="daw-field">
          <span>Range</span>
          <select value={o.range} onChange={(e) => field("range", e.target.value as BounceSettings["range"])}>
            <option value="session">Whole session</option>
            <option value="loop" disabled={!hasLoop}>
              Loop range
            </option>
          </select>
        </label>
        <label className="daw-field">
          <span>Normalise</span>
          <select value={o.normalize} onChange={(e) => field("normalize", e.target.value as BounceSettings["normalize"])}>
            <option value="off">Off</option>
            <option value="peak">Peak to -1 dBFS</option>
            <option value="lufs14">-14 LUFS (streaming)</option>
            <option value="lufs16">-16 LUFS (podcast)</option>
            <option value="lufs23">-23 LUFS (broadcast)</option>
          </select>
        </label>
        <label className="daw-field">
          <span>Tail</span>
          <select value={o.tail} onChange={(e) => field("tail", Number(e.target.value))}>
            <option value={0}>None</option>
            <option value={1}>1 s</option>
            <option value={3}>3 s</option>
            <option value={6}>6 s</option>
          </select>
        </label>
        <label className="daw-check">
          <input type="checkbox" checked={o.dither} disabled={o.bits !== 16} onChange={(e) => field("dither", e.target.checked)} />
          Dither (16-bit)
        </label>
        <label className="daw-check">
          <input type="checkbox" checked={o.stems} onChange={(e) => field("stems", e.target.checked)} />
          Stems (one file per track, zipped)
        </label>
      </div>
      <div className="daw-export-actions">
        <Button variant="primary" disabled={busy} onClick={run}>
          {o.stems ? "Bounce stems" : "Bounce mix"}
        </Button>
        {last && (
          <a href={last.url} download={last.name}>
            Download {last.name}
          </a>
        )}
      </div>
      {last && save && (
        <div className="daw-export-library">
          <label className="daw-field">
            <span>Library folder</span>
            <input
              aria-label="Library folder for bounces"
              placeholder="Studio Bounces in your first library root"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            />
          </label>
          <Button disabled={busy} onClick={() => save(folder)}>
            Save to library
          </Button>
          {saved && (
            <small role="status" className="daw-hint">
              {saved}
            </small>
          )}
        </div>
      )}
      {last && (
        <ul className="daw-report-list">
          {last.results.map((r) => (
            <li key={r.name}>
              <b>{r.name}</b> <ReportLine report={r.report} />
              {r.gain !== 1 && <small> · normalised {fmt(dbfs(r.gain))} dB</small>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

export { zipFiles };
