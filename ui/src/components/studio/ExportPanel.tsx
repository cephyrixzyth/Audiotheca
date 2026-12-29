import { useState } from "react";
import { encodeFlac, encodeWav, zipFiles } from "../../studio/encode";
import type { BitDepth } from "../../studio/encode";
import { releaseTail, renderSession } from "../../studio/engine";
import type { AudioBank } from "../../studio/engine";
import { applyGain, dbfs, normalizeGain } from "../../studio/loudness";
import type { LoudnessReport, Normalize } from "../../studio/loudness";
import { DELIVERY_TARGETS, checkTarget, loudnessStats, targetById, targetGainDb, truePeakLimit } from "../../studio/mastering";
import type { Check, DeliveryTarget, LoudnessStats, TargetId } from "../../studio/mastering";
import { LOSSY_FORMATS, encodeLossy, lossyRate } from "../../studio/lossy";
import type { LossyFormat } from "../../studio/lossy";
import { encodeWavpack } from "../../studio/wavpack";
import { TAG_FIELDS, replayGainFor, tagFlac, tagWav } from "../../studio/tags";
import type { ExportTags } from "../../studio/tags";
import { LAYOUTS, SPATIAL_FORMATS, masterIgnored, renderBinaural, renderSurround, spatialRole } from "../../studio/surround";
import type { BedRole, SpatialFormat, SpatialRole } from "../../studio/surround";
import { editTrack, sessionFilename, sessionLength } from "../../studio/model";
import type { Session, SessionMeta } from "../../studio/model";
import { Button } from "../../ui";
import { download } from "./studioPrefs";

import { t as tl } from "../../i18n";
export type ExportFormat = "wav" | "flac" | "wavpack" | LossyFormat;

export type BounceSettings = {
  format: ExportFormat;
  bits: BitDepth;
  /** Lossy bitrate, kbps. */
  kbps: number;
  rate: 44100 | 48000 | 96000;
  range: "session" | "loop";
  normalize: "off" | "peak" | "lufs14" | "lufs16" | "lufs23" | "target";
  /** Delivery target used when normalize is "target", and for the checks. */
  target: TargetId;
  /** Limit true peaks to the target's ceiling instead of turning the whole mix down. */
  limit: boolean;
  dither: boolean;
  tail: number;
  stems: boolean;
  mono: boolean;
  spatial: SpatialFormat;
  /** Share of each track sent to the LFE in surround renders. */
  lfe: number;
  upmix: boolean;
  chapters: boolean;
  loudnessTags: boolean;
};

export const DEFAULT_BOUNCE: BounceSettings = {
  format: "wav",
  bits: 24,
  kbps: 256,
  rate: 48000,
  range: "session",
  normalize: "off",
  target: "spotify",
  limit: true,
  dither: true,
  tail: 1,
  stems: false,
  mono: false,
  spatial: "stereo",
  lfe: 0,
  upmix: false,
  chapters: true,
  loudnessTags: true,
};

const NORMALIZE: Record<Exclude<BounceSettings["normalize"], "target">, Normalize> = {
  off: { mode: "off" },
  peak: { mode: "peak", target: -1 },
  lufs14: { mode: "lufs", target: -14 },
  lufs16: { mode: "lufs", target: -16 },
  lufs23: { mode: "lufs", target: -23 },
};

const LOSSY = new Set<ExportFormat>(["mp3", "aac", "opus"]);
const EXT: Record<ExportFormat, string> = { wav: ".wav", flac: ".flac", wavpack: ".wv", mp3: ".mp3", aac: ".m4a", opus: ".opus" };

export type BounceResult = {
  name: string;
  blob: Blob;
  report: LoudnessReport;
  gain: number;
  stats?: LoudnessStats;
  checks?: Check[];
  target?: string;
  /** Most gain reduction the true-peak limiter applied, dB. */
  limited?: number;
  via?: "browser" | "server";
  channels?: number;
};

/** Tags for a bounce: the session's own, chapters from its markers and loudness from the result. */
export function bounceTags(session: Session, o: BounceSettings, stats: LoudnessStats | undefined, cover?: ExportTags["cover"], from = 0, to = sessionLength(session)): ExportTags {
  const meta: SessionMeta = session.meta ?? {};
  const markers = [...session.markers].filter((m) => m.time >= from && m.time < to).sort((a, b) => a.time - b.time);
  return {
    ...meta,
    title: meta.title || session.name || undefined,
    ...(cover ? { cover } : {}),
    ...(o.chapters && markers.length ? { chapters: markers.map((m, i) => ({ start: m.time - from, end: (markers[i + 1]?.time ?? to) - from, title: m.name || "Chapter " + (i + 1) })) } : {}),
    ...(o.loudnessTags && stats ? { replayGain: replayGainFor(stats.integrated, stats.truePeak) } : {}),
  };
}

async function encode(channels: Float32Array[], rate: number, o: BounceSettings, tags: ExportTags, mask?: number): Promise<{ blob: Blob; via?: "browser" | "server" }> {
  if (o.format === "flac") return { blob: await tagFlac(encodeFlac(channels, rate, o.bits === 16 ? 16 : 24, o.dither), tags) };
  if (o.format === "wavpack") return { blob: new Blob([await encodeWavpack(channels, rate, o.bits, tags)], { type: "audio/x-wavpack" }) };
  if (o.format === "wav") return { blob: await tagWav(encodeWav(channels, rate, o.bits, o.dither, mask), tags) };
  return encodeLossy(o.format, channels, rate, o.kbps, tags, (c, r) => encodeWav(c, r, 16, true));
}

/** Renders, measures, normalises, limits, checks and encodes one bounce. */
export async function bounce(session: Session, bank: AudioBank, o: BounceSettings, only?: Set<string>, label = "", cover?: ExportTags["cover"]): Promise<BounceResult> {
  const loop = o.range === "loop" && session.loop.end > session.loop.start;
  const from = loop ? session.loop.start : 0;
  const to = loop ? session.loop.end : sessionLength(session);
  const tail = loop ? 0 : Math.max(o.tail, releaseTail(session));
  const multichannel = !only && o.spatial !== "stereo" && o.spatial !== "binaural";
  // Lossy formats encode at their own rates, so render there directly.
  const rate = LOSSY.has(o.format) && !multichannel ? lossyRate(o.format as LossyFormat, o.rate) : o.rate;
  let channels: Float32Array[];
  let mask: number | undefined;
  if (multichannel) {
    const r = await renderSurround(session, bank, { format: o.spatial as "5.1", from, to: to + tail, rate, lfe: o.lfe, upmix: o.upmix });
    channels = r.channels;
    mask = r.mask;
  } else {
    const rendered = !only && o.spatial === "binaural"
      ? await renderBinaural(session, bank, from, to, rate, tail)
      : await renderSession(session, bank, { from, to, sampleRate: rate, tail, only });
    channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
  }
  if (o.mono && channels.length === 2) channels = [channels[0].map((x, i) => (x + channels[1][i]) * 0.5)];
  const target: DeliveryTarget | undefined = o.normalize === "target" ? targetById(o.target) : undefined;
  const measured = loudnessStats(channels, rate);
  let gain = 1;
  let limited: number | undefined;
  let out = channels;
  if (target) {
    const gainDb = targetGainDb(measured, target);
    if (o.limit) {
      const r = truePeakLimit(channels, rate, target.truePeak, gainDb);
      out = r.channels;
      limited = r.reductionDb;
    } else {
      // Without the limiter the gain stops where the true peak would pass the ceiling.
      gain = Math.min(10 ** (gainDb / 20), measured.truePeak > 0 ? 10 ** (target.truePeak / 20) / measured.truePeak : Infinity);
      out = applyGain(channels, gain);
    }
    gain = 10 ** (gainDb / 20);
  } else if (o.normalize !== "off" && o.normalize !== "target") {
    gain = normalizeGain({ lufs: measured.integrated, peak: measured.peak, truePeak: measured.truePeak }, NORMALIZE[o.normalize]);
    out = applyGain(channels, gain);
  }
  const stats = out === channels ? measured : loudnessStats(out, rate);
  const report = { lufs: stats.integrated, peak: stats.peak, truePeak: stats.truePeak };
  const shown = target ?? targetById(o.target);
  const checks = o.normalize === "target" || !multichannel ? (shown ? checkTarget(stats, shown) : undefined) : undefined;
  const tags = bounceTags(session, o, stats, cover, from, to);
  const { blob, via } = await encode(out, rate, o, tags, mask);
  return { name: sessionFilename(session) + label + EXT[o.format], blob, report, gain, stats, checks, target: shown?.label, limited, via, channels: out.length };
}

export async function bounceStems(session: Session, bank: AudioBank, o: BounceSettings, cover?: ExportTags["cover"]) {
  const results: BounceResult[] = [];
  for (const t of session.tracks.filter((x) => x.kind !== "bus" && x.clips.length)) {
    const r = await bounce(session, bank, { ...o, normalize: "off", spatial: "stereo" }, new Set([t.id]), " - " + t.name.replace(/[^\p{L}\p{N} ._-]/gu, "_"), cover);
    results.push(r);
  }
  if (!results.length) throw new Error("No tracks with clips to bounce.");
  return results;
}

const fmt = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "-∞");

export function ReportLine({ report }: { report: LoudnessReport }) {
  return (
    <span className="daw-report">
      {fmt(report.lufs)}{" "}{tl("LUFS · peak")}{" "}{fmt(dbfs(report.peak))}{" "}{tl("dBFS · true peak")}{" "}{fmt(dbfs(report.truePeak))}{" "}{tl("dBTP")}
      {dbfs(report.truePeak) > -1 && <b>{" "}{tl("· above -1 dBTP")}</b>}
    </span>
  );
}

/** A plain-text loudness report, for a client or a distributor. */
export function reportText(session: Session, r: BounceResult) {
  const s = r.stats;
  const lines = [`Loudness report: ${r.name}`, `Session: ${session.name || "Studio session"}`, `Made: ${new Date().toISOString()}`, ""];
  if (s) {
    lines.push(
      `Integrated loudness: ${fmt(s.integrated)} LUFS`, `Loudness range: ${fmt(s.range)} LU`, `Max short-term: ${fmt(s.maxShortTerm)} LUFS`,
      `Max momentary: ${fmt(s.maxMomentary)} LUFS`, `True peak: ${fmt(dbfs(s.truePeak))} dBTP`, `Sample peak: ${fmt(dbfs(s.peak))} dBFS`,
      `RMS: ${fmt(s.rms)} dBFS`, `Noise floor: ${fmt(s.noiseFloor)} dBFS`, `Stereo correlation: ${s.correlation.toFixed(2)}`,
      `Length: ${s.duration.toFixed(2)} s, ${s.channels} channel(s)`,
    );
  }
  if (r.limited) lines.push(`True-peak limiter: up to ${r.limited.toFixed(1)} dB of reduction`);
  if (r.checks?.length) {
    lines.push("", `Checks against ${r.target}:`);
    for (const c of r.checks) lines.push(`${c.ok ? "PASS" : "FAIL"}  ${c.label}: ${c.value} (want ${c.want})`);
  }
  return lines.join("\n") + "\n";
}

const GROUPS = [...new Set(DELIVERY_TARGETS.map((t) => t.group))];
const BED_ROLES: { id: BedRole | "object"; label: string }[] = [
  { id: "object", label: "Object (placed by 3D position)" },
  { id: "front", label: "Bed: front left/right" },
  { id: "center", label: "Bed: center" },
  { id: "rear", label: "Bed: rear surrounds" },
  { id: "wide", label: "Bed: side surrounds" },
  { id: "lfe", label: "Bed: LFE (sub)" },
];

export function ExportPanel({
  settings,
  set,
  run,
  busy,
  last,
  hasLoop,
  save,
  saved,
  session,
  change,
  cover,
  setCover,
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
  session?: Session;
  change?: (next: Session, label: string) => void;
  cover?: ExportTags["cover"];
  setCover?: (cover: ExportTags["cover"] | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("");
  const [note, setNote] = useState("");
  const o = settings;
  const field = <K extends keyof BounceSettings>(key: K, value: BounceSettings[K]) => set({ ...o, [key]: value });
  const lossy = LOSSY.has(o.format);
  const multichannel = o.spatial !== "stereo" && o.spatial !== "binaural";
  const target = targetById(o.target);
  const lossyInfo = LOSSY_FORMATS.find((f) => f.id === o.format);
  const meta: SessionMeta = session?.meta ?? {};
  const setMeta = (key: keyof SessionMeta, value: string) => {
    if (!session || !change) return;
    const next = { ...meta, [key]: value };
    if (!value.trim()) delete next[key];
    change({ ...session, meta: Object.keys(next).length ? next : undefined }, "Edit export tags");
  };
  const useTargetFormat = () => {
    const f = target?.format;
    if (!f) return;
    set({ ...o, normalize: "target", format: f.kind, ...(f.kbps ? { kbps: f.kbps } : {}), rate: (f.rate === 44100 ? 44100 : 48000), ...(f.bits ? { bits: f.bits } : {}), mono: !!f.mono, spatial: "stereo" });
  };
  return (
    <details className="daw-export" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{tl("Bounce mix or stems…")}</summary>
      <div className="daw-export-grid">
        <label className="daw-field">
          <span>{tl("Format")}</span>
          <select aria-label={tl("Export format")} value={lossy ? o.format : o.format + o.bits} onChange={(e) => {
            const v = e.target.value;
            if (v === "mp3" || v === "aac" || v === "opus") set({ ...o, format: v, kbps: LOSSY_FORMATS.find((f) => f.id === v)!.bitrates.includes(o.kbps) ? o.kbps : 192, spatial: multichannel ? "stereo" : o.spatial });
            else set({ ...o, format: v.startsWith("flac") ? "flac" : v.startsWith("wavpack") ? "wavpack" : "wav", bits: Number(v.replace(/\D/g, "")) as BitDepth });
          }}>
            <optgroup label={tl("Lossless")}>
              <option value="wav16">{tl("WAV 16-bit")}</option>
              <option value="wav24">{tl("WAV 24-bit")}</option>
              <option value="wav32">{tl("WAV 32-bit float")}</option>
              <option value="flac16">{tl("FLAC 16-bit")}</option>
              <option value="flac24">{tl("FLAC 24-bit")}</option>
              <option value="wavpack16">{tl("WavPack 16-bit")}</option>
              <option value="wavpack24">{tl("WavPack 24-bit")}</option>
              <option value="wavpack32">{tl("WavPack 32-bit float")}</option>
            </optgroup>
            <optgroup label={tl("Lossy")}>
              {LOSSY_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </optgroup>
          </select>
        </label>
        {lossyInfo && (
          <label className="daw-field">
            <span>{tl("Bitrate")}</span>
            <select aria-label={tl("Bitrate")} value={o.kbps} onChange={(e) => field("kbps", Number(e.target.value))}>
              {lossyInfo.bitrates.map((b) => <option key={b} value={b}>{b} kbps</option>)}
            </select>
          </label>
        )}
        <label className="daw-field">
          <span>{tl("Sample rate")}</span>
          <select value={o.rate} onChange={(e) => field("rate", Number(e.target.value) as BounceSettings["rate"])}>
            <option value={44100}>{tl("44.1 kHz")}</option>
            <option value={48000}>{tl("48 kHz")}</option>
            <option value={96000} disabled={lossy}>{tl("96 kHz")}</option>
          </select>
        </label>
        <label className="daw-field">
          <span>{tl("Range")}</span>
          <select value={o.range} onChange={(e) => field("range", e.target.value as BounceSettings["range"])}>
            <option value="session">{tl("Whole session")}</option>
            <option value="loop" disabled={!hasLoop}>
              {tl("Loop range")}
            </option>
          </select>
        </label>
        <label className="daw-field">
          <span>{tl("Normalize")}</span>
          <select aria-label={tl("Normalise")} value={o.normalize} onChange={(e) => field("normalize", e.target.value as BounceSettings["normalize"])}>
            <option value="off">{tl("Off")}</option>
            <option value="peak">{tl("Peak to -1 dBFS")}</option>
            <option value="lufs14">{tl("-14 LUFS (streaming)")}</option>
            <option value="lufs16">{tl("-16 LUFS (podcast)")}</option>
            <option value="lufs23">{tl("-23 LUFS (broadcast)")}</option>
            <option value="target">{tl("Delivery target…")}</option>
          </select>
        </label>
        <label className="daw-field">
          <span>{o.normalize === "target" ? tl("Deliver for") : tl("Check against")}</span>
          <select aria-label={tl("Delivery target")} value={o.target} onChange={(e) => field("target", e.target.value as TargetId)}>
            {GROUPS.map((g) => (
              <optgroup key={g} label={g}>
                {DELIVERY_TARGETS.filter((t) => t.group === g).map((t) => (
                  <option key={t.id} value={t.id}>{t.label} ({t.rms ? `RMS ${t.rms[0]} to ${t.rms[1]} dB` : t.lufs + " LUFS"}, {t.truePeak}{" "}{tl("dBTP)")}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="daw-field">
          <span>{tl("Tail")}</span>
          <select value={o.tail} onChange={(e) => field("tail", Number(e.target.value))}>
            <option value={0}>{tl("None")}</option>
            <option value={1}>1 s</option>
            <option value={3}>3 s</option>
            <option value={6}>6 s</option>
          </select>
        </label>
        <label className="daw-field">
          <span>{tl("Channels")}</span>
          <select aria-label={tl("Channels")} value={o.mono ? "mono" : o.spatial} onChange={(e) => {
            const v = e.target.value;
            if (v === "mono") set({ ...o, mono: true, spatial: "stereo" });
            else set({ ...o, mono: false, spatial: v as SpatialFormat, ...(v !== "stereo" && v !== "binaural" && LOSSY.has(o.format) ? { format: "wav", bits: 24 } : {}) });
          }}>
            <option value="mono">{tl("Mono")}</option>
            {SPATIAL_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
        {o.normalize === "target" && (
          <label className="daw-check">
            <input type="checkbox" checked={o.limit} onChange={(e) => field("limit", e.target.checked)} />
            {tl("True-peak limit to the target ceiling")}
          </label>
        )}
        <label className="daw-check">
          <input type="checkbox" checked={o.dither} disabled={o.bits !== 16 || lossy} onChange={(e) => field("dither", e.target.checked)} />
          {tl("Dither (16-bit)")}
        </label>
        <label className="daw-check">
          <input type="checkbox" checked={o.stems} onChange={(e) => field("stems", e.target.checked)} />
          {tl("Stems (one file per track, zipped)")}
        </label>
      </div>
      {target && (
        <p className="daw-hint">
          {target.label}: {target.note}{" "}
          {target.format && <button type="button" className="daw-mini" onClick={useTargetFormat}>{tl("Use its format (")}{target.format.kind.toUpperCase()}{target.format.kbps ? " " + target.format.kbps + " kbps" : ""}{target.format.mono ? tl(", mono") : ""})</button>}
        </p>
      )}
      {lossy && <p className="daw-hint">{o.format === "mp3" ? tl("MP3 is encoded in this page.") : tl("Uses this browser's own encoder, or the server's ffmpeg when the browser has none.")}</p>}
      {multichannel && session && change && (
        <fieldset className="daw-export-spatial">
          <legend>{LAYOUTS[o.spatial as "5.1"]?.label ?? tl("Ambisonics (AmbiX, W Y Z X)")}</legend>
          <p className="daw-hint">{tl("Objects are placed by their position in the 3D room. Bed tracks go to fixed speakers.")}{" "}{masterIgnored(session) && tl("Master inserts and bus routing to the master are left out of surround renders.")}</p>
          {session.tracks.filter((t) => t.kind !== "bus" && t.clips.length).map((t) => {
            const r = spatialRole(t);
            return (
              <label key={t.id} className="daw-field">
                <span>{t.name}</span>
                <select aria-label={"Surround role for " + t.name} value={r.role === "object" ? "object" : r.bed} onChange={(e) => {
                  const v = e.target.value as BedRole | "object";
                  const spatial: SpatialRole = v === "object" ? { role: "object" } : { role: "bed", bed: v };
                  change(editTrack(session, t.id, { spatial }), "Surround role");
                }}>
                  {BED_ROLES.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
              </label>
            );
          })}
          {o.spatial !== "ambix" && (
            <>
              <label className="daw-field">
                <span>{tl("LFE send")}</span>
                <select aria-label={tl("LFE send")} value={o.lfe} onChange={(e) => field("lfe", Number(e.target.value))}>
                  <option value={0}>{tl("Off (bed LFE tracks only)")}</option>
                  <option value={0.25}>{tl("-12 dB of every track")}</option>
                  <option value={0.5}>{tl("-6 dB of every track")}</option>
                </select>
              </label>
              <label className="daw-check">
                <input type="checkbox" checked={o.upmix} onChange={(e) => field("upmix", e.target.checked)} />
                {tl("Upmix the stereo front bed into center and surrounds")}
              </label>
            </>
          )}
        </fieldset>
      )}
      {session && change && (
        <details className="daw-export-tags">
          <summary>{tl("Tags, artwork and chapters")}</summary>
          <div className="daw-export-grid">
            {TAG_FIELDS.map((f) => (
              <label key={f.key} className="daw-field">
                <span>{f.label}</span>
                <input aria-label={"Tag " + f.label} key={f.key + (meta[f.key] ?? "")} defaultValue={f.key === "title" ? meta.title ?? session.name ?? "" : meta[f.key] ?? ""} maxLength={500}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim();
                    if (v !== (meta[f.key] ?? "")) setMeta(f.key, v);
                  }} />
              </label>
            ))}
            <label className="daw-field">
              <span>{tl("Artwork")}</span>
              <input type="file" aria-label={tl("Album artwork")} accept="image/jpeg,image/png" onChange={async (e) => {
                const file = e.currentTarget.files?.[0];
                if (!file) return;
                if (file.size > 5 * 1024 * 1024) {
                  setNote("Artwork must be under 5 MB.");
                  return;
                }
                setNote("");
                setCover?.({ mime: file.type === "image/png" ? "image/png" : "image/jpeg", bytes: new Uint8Array(await file.arrayBuffer()) });
              }} />
            </label>
            {cover && <Button onClick={() => setCover?.(undefined)}>{tl("Remove artwork")}</Button>}
            <label className="daw-check">
              <input type="checkbox" checked={o.chapters} onChange={(e) => field("chapters", e.target.checked)} />
              {tl("Chapters from markers (")}{session.markers.length})
            </label>
            <label className="daw-check">
              <input type="checkbox" checked={o.loudnessTags} onChange={(e) => field("loudnessTags", e.target.checked)} />
              {tl("Loudness tags (ReplayGain)")}
            </label>
          </div>
          {note && <p className="daw-hint" role="status">{note}</p>}
        </details>
      )}
      <div className="daw-export-actions">
        <Button variant="primary" disabled={busy} onClick={run}>
          {o.stems ? tl("Bounce stems") : tl("Bounce mix")}
        </Button>
        {last && (
          <a href={last.url} download={last.name}>
            {tl("Download")}{" "}{last.name}
          </a>
        )}
        {last && session && last.results.length === 1 && last.results[0].stats && (
          <button type="button" className="daw-mini" onClick={() => download(new Blob([reportText(session, last.results[0])], { type: "text/plain" }), last.name.replace(/\.[^.]+$/, "") + " loudness report.txt")}>
            {tl("Save loudness report")}
          </button>
        )}
      </div>
      {last && save && (
        <div className="daw-export-library">
          <label className="daw-field">
            <span>{tl("Library folder")}</span>
            <input
              aria-label={tl("Library folder for bounces")}
              placeholder={tl("Studio Bounces in your first library root")}
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            />
          </label>
          <Button disabled={busy} onClick={() => save(folder)}>
            {tl("Save to library")}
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
              {r.stats && <small>{" "}{tl("· range")}{" "}{fmt(r.stats.range)} LU</small>}
              {r.gain !== 1 && <small>{" "}{tl("· gain")}{" "}{fmt(dbfs(r.gain))}{" "}{tl("dB")}</small>}
              {!!r.limited && <small>{" "}{tl("· limiter up to")}{" "}{r.limited.toFixed(1)}{" "}{tl("dB")}</small>}
              {r.via === "server" && <small>{" "}{tl("· encoded by the server")}</small>}
              {!!r.checks?.length && (
                <ul className="daw-checks" aria-label={"Checks against " + r.target}>
                  {r.checks.map((c) => (
                    <li key={c.label} className={c.ok ? "is-ok" : "is-fail"}>
                      {c.ok ? "✓" : "✗"} {c.label}: {c.value} <small>{tl("(want")}{" "}{c.want})</small>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

export { zipFiles };
