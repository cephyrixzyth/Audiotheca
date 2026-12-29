import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyVolumeTags,
  cancelHealthJob,
  cancelIntegrity,
  downloadHealthExport,
  downloadManifest,
  fetchFolderLoudness,
  fetchHealthJob,
  fetchHealthResults,
  fetchHealthStatus,
  fetchIntegrity,
  fetchIntegrityJob,
  fetchIntegrityProblems,
  fetchVolumeBatches,
  fetchVolumePresets,
  planVolumeTags,
  resolveIntegrity,
  runIntegrity,
  saveIntegritySettings,
  startHealthCheck,
  undoVolumeBatch,
  verifyChecksumFile,
  type FolderLoudness,
  type HealthCounts,
  type HealthJob,
  type HealthOptions,
  type HealthRow,
  type HealthServerStatus,
  type HealthStatus,
  type IntegrityJob,
  type IntegrityProblem,
  type IntegritySummary,
  type VolumeTagBatch,
  type VolumeTagOptions,
  type VolumeTagPlan,
} from "../api/libraryHealth";
import { errorText } from "../api/features";
import { useAccount } from "../account/AccountContext";
import { Badge, Button, Tabs, type BadgeTone } from "../ui";
import { count } from "../utils/format";
import { FolderField } from "./FolderField";
import { PathLink } from "./PathLink";
import { useConfirm, WorkIssue, WorkScope } from "./ReviewWorkbench";
import "./LibraryHealthPanel.css";

import { t } from "../i18n";
const TONE: Record<HealthStatus, BadgeTone> = { ok: "success", info: "neutral", warning: "medium", error: "high" };
const STATUS_LABEL: Record<HealthStatus, string> = { ok: "OK", info: "Note", warning: "Warning", error: "Damaged" };

function num(value: number | null | undefined, digits = 1, suffix = ""): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "—" : `${value.toFixed(digits)}${suffix}`;
}

function gain(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(2)} dB`;
}

function duration(seconds: number): string {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}:${String(s % 60).padStart(2, "0")}`;
}

function bytes(value: number): string {
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)} TB`;
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)} GB`;
  return `${(value / 1e6).toFixed(1)} MB`;
}

function formatLabel(path: string, f: HealthRow["metrics"]["format"]): string {
  if (!f) return "";
  const ext = path.split(".").pop()?.toUpperCase() ?? "";
  const rate = f.sample_rate ? ` ${(f.sample_rate / 1000).toFixed(1)} kHz` : "";
  const bits = f.lossless && f.bits_per_sample ? ` ${f.bits_per_sample}-bit` : "";
  return `${ext}${rate}${bits}`;
}

function stamp(seconds: number | null | undefined): string {
  return seconds ? new Date(seconds * 1000).toLocaleString() : "never";
}

/** Poll a job until it stops running. */
function usePoll<T extends { status: string }>(fetcher: (id: string) => Promise<T>, onDone: () => void) {
  const [job, setJob] = useState<T | null>(null);
  const timer = useRef<number | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const follow = useCallback((first: T & { id: string }) => {
    setJob(first);
    if (timer.current) window.clearTimeout(timer.current);
    const tick = (id: string) => {
      timer.current = window.setTimeout(() => {
        fetcher(id)
          .then((next) => {
            setJob(next);
            if (next.status === "running" || next.status === "collecting") tick(id);
            else done.current();
          })
          .catch(() => tick(id));
      }, 1200);
    };
    if (first.status === "running" || first.status === "collecting") tick(first.id);
    else done.current();
  }, [fetcher]);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  return { job, follow };
}

export function LibraryHealthPanel() {
  const [view, setView] = useState("checks");
  const { state } = useAccount();
  const admin = !state.accounts_enabled || state.user?.role === "admin";
  return (
    <div className="review-workspace library-health">
      <Tabs
        value={view}
        onValueChange={setView}
        aria-label={t("Library health views")}
        items={[
          { value: "checks", label: "Health checks" },
          { value: "loudness", label: "Loudness report" },
          { value: "tags", label: "Volume tags" },
          ...(admin ? [{ value: "checksums", label: "Checksum watch" }] : []),
        ]}
      />
      {view === "checks" && <ChecksView />}
      {view === "loudness" && <LoudnessView />}
      {view === "tags" && <VolumeTagsView />}
      {view === "checksums" && admin && <ChecksumView />}
    </div>
  );
}

// ── Health checks ────────────────────────────────────────────────────────────

function ChecksView() {
  const [server, setServer] = useState<HealthServerStatus | null>(null);
  const [folder, setFolder] = useState("");
  const [options, setOptions] = useState<HealthOptions | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [filter, setFilter] = useState<{ issue?: string; status?: string; search?: string }>({});
  const [rows, setRows] = useState<HealthRow[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<HealthCounts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback((offset = 0) => {
    fetchHealthResults({ ...filter, folder: folder.trim() || undefined, offset, limit: 200 })
      .then((r) => {
        setRows((current) => (offset ? [...current, ...r.rows] : r.rows));
        setTotal(r.total);
        setCounts(r.counts);
      })
      .catch((err) => setError(errorText(err)));
  }, [filter, folder]);
  const { job, follow } = usePoll<HealthJob>(fetchHealthJob, () => load(0));

  useEffect(() => {
    fetchHealthStatus()
      .then((s) => {
        setServer(s);
        setOptions((o) => o ?? s.defaults);
        if (s.running) follow(s.running);
      })
      .catch((err) => setError(errorText(err)));
  }, [follow]);
  useEffect(() => { load(0); }, [load]);

  const running = job?.status === "running";
  const set = (patch: Partial<HealthOptions>) => setOptions((o) => (o ? { ...o, ...patch } : o));
  async function start() {
    if (!options) return;
    setError(null);
    try {
      follow(await startHealthCheck(folder.trim() ? [folder.trim()] : [], options));
    } catch (err) {
      setError(errorText(err));
    }
  }

  const issueChips = useMemo(() => {
    if (!counts || !server) return [];
    return Object.entries(counts.issues)
      .sort((a, b) => b[1] - a[1])
      .map(([code, n]) => ({ code, n, meta: server.issues[code] }));
  }, [counts, server]);

  return (
    <section className="health-view">
      <WorkScope
        title={t("Health checks")}
        detail={t("Plays every audio file from start to end without changing it, and reports damaged or cut-short files, clipping, DC offset, silence, phase problems, lossless files made from MP3s, upsampled audio and loudness. Files that have not changed since their last check are skipped.")}
      />
      {server?.note && <div className="banner dry">{server.note}</div>}
      {server && !server.loudness && <div className="banner dry">{t("Loudness and true peak need the scipy package on the server. Other checks still run.")}</div>}
      {error && <WorkIssue message={error} />}
      {options && (
        <div className="health-controls">
          <FolderField label={t("Folder to check")} value={folder} onChange={setFolder} />
          <fieldset className="health-checks">
            <legend>{t("Checks")}</legend>
            {([
              ["decode", "Damage (decode every file, FLAC checksums)"],
              ["qc", "QC (clipping, DC offset, silence, phase)"],
              ["loudness", "Loudness (LUFS, range, true peak, DR)"],
              ["source", "Source (fake lossless, upsampling, padded bits)"],
              ["recheck", "Re-check unchanged files"],
            ] as [keyof HealthOptions, string][]).map(([key, label]) => (
              <label key={key} className="checkbox-label">
                <input type="checkbox" checked={Boolean(options[key])} onChange={(e) => set({ [key]: e.target.checked } as Partial<HealthOptions>)} /> {label}
              </label>
            ))}
          </fieldset>
          <Button size="sm" variant="ghost" onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced}>
            {advanced ? t("Hide thresholds") : t("Thresholds…")}
          </Button>
          {advanced && (
            <div className="form-grid">
              {([
                ["silence_db", "Silence below (dBFS)", 1],
                ["edge_silence_s", "Flag silence at start or end longer than (s)", 0.5],
                ["long_silence_s", "Flag gaps inside longer than (s)", 0.5],
                ["clip_run", "Clipped run length (samples)", 1],
                ["dc_offset_db", "DC offset above (dBFS)", 1],
                ["workers", "Files at once (0 = automatic)", 1],
              ] as [keyof HealthOptions, string, number][]).map(([key, label, step]) => (
                <label key={key} className="form-field">
                  <span>{label}</span>
                  <input className="field-input" type="number" step={step} value={Number(options[key])}
                    onChange={(e) => set({ [key]: Number(e.target.value) } as Partial<HealthOptions>)} />
                </label>
              ))}
            </div>
          )}
          <div className="health-actions">
            {running ? (
              <Button variant="secondary" onClick={() => job && void cancelHealthJob(job.id).then(follow)}>{t("Stop")}</Button>
            ) : (
              <Button variant="primary" onClick={() => void start()}>{t("Check")}{" "}{folder.trim() ? t("this folder") : t("the library")}</Button>
            )}
            {job && (
              <span className="count-muted" aria-live="polite">
                {running ? t("Checking") : job.status === "done" ? t("Finished") : job.status === "failed" ? t("Failed") : t("Stopped")}:{" "}
                {count(job.done, "file")} of {job.total.toLocaleString()}
                {job.skipped ? `, ${job.skipped.toLocaleString()} unchanged` : ""}
                {job.counts.error ? `, ${count(job.counts.error, "damaged file")}` : ""}
                {job.counts.warning ? `, ${job.counts.warning.toLocaleString()} with warnings` : ""}
                {job.error ? `. ${job.error}` : ""}
              </span>
            )}
          </div>
          {running && job.total > 0 && <progress className="health-progress" max={job.total} value={job.done} />}
        </div>
      )}

      {counts && (
        <div className="health-chips" role="group" aria-label={t("Filter results")}>
          <button type="button" className={`chip${!filter.issue && !filter.status ? " is-active" : ""}`} onClick={() => setFilter({ search: filter.search })}>
            {t("All")}{" "}{counts.files.toLocaleString()}
          </button>
          {(["error", "warning", "info", "ok"] as HealthStatus[]).map((s) => counts.status[s] ? (
            <button key={s} type="button" className={`chip${filter.status === s ? " is-active" : ""}`} onClick={() => setFilter({ status: s, search: filter.search })}>
              {STATUS_LABEL[s]} {counts.status[s].toLocaleString()}
            </button>
          ) : null)}
          {issueChips.map(({ code, n, meta }) => (
            <button key={code} type="button" className={`chip chip-${meta?.severity ?? "info"}${filter.issue === code ? " is-active" : ""}`}
              onClick={() => setFilter({ issue: code, search: filter.search })}>
              {meta?.label ?? code} {n.toLocaleString()}
            </button>
          ))}
          <input className="field-input health-search" placeholder={t("Filter by path")} value={filter.search ?? ""}
            onChange={(e) => setFilter((f) => ({ ...f, search: e.target.value }))} aria-label={t("Filter by path")} />
        </div>
      )}
      <div className="health-actions">
        <Button size="sm" variant="ghost" onClick={() => void downloadHealthExport("csv", { folder: folder.trim() || undefined, issue: filter.issue })}>{t("Export CSV")}</Button>
        <Button size="sm" variant="ghost" onClick={() => void downloadHealthExport("json", { folder: folder.trim() || undefined, issue: filter.issue })}>{t("Export JSON")}</Button>
      </div>
      {rows.length === 0 ? (
        <p className="count-muted">{counts?.files ? t("No files match this filter.") : t("No files checked yet.")}</p>
      ) : (
        <table className="data-table health-table">
          <thead>
            <tr><th>{t("Status")}</th><th>{t("File")}</th><th>{t("Findings")}</th><th>LUFS</th><th>{t("True peak")}</th><th>DR</th><th>{t("Format")}</th></tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const m = row.metrics;
              const f = m.format;
              const open = expanded === row.path;
              return (
                <tr key={row.path} className={`health-row is-${row.status}`}>
                  <td><Badge tone={TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge></td>
                  <td className="health-path"><PathLink path={row.path} /></td>
                  <td>
                    {row.issues.length === 0 ? <span className="count-muted">{t("No problems found")}</span> : (
                      <button type="button" className="health-findings" aria-expanded={open} onClick={() => setExpanded(open ? null : row.path)}>
                        {row.issues.map((i) => i.label).join(", ")}
                      </button>
                    )}
                    {open && (
                      <ul className="health-details">
                        {row.issues.map((i) => <li key={i.code + i.detail}><strong>{i.label}:</strong> {i.detail}</li>)}
                        {m.spectrum && <li>{t("Spectrum reaches")}{" "}{(m.spectrum.cutoff_hz / 1000).toFixed(1)}{" "}{t("kHz of")}{" "}{(m.spectrum.nyquist_hz / 1000).toFixed(1)}{" "}{t("kHz.")}</li>}
                        {m.effective_bits ? <li>{t("Uses")}{" "}{m.effective_bits} bits.</li> : null}
                        <li>LRA {num(m.lra, 1, " LU")}{t(", PLR")}{" "}{num(m.plr_db, 1, " dB")}{t(", sample peak")}{" "}{num(m.sample_peak_db, 1, " dBFS")}.</li>
                      </ul>
                    )}
                  </td>
                  <td className="health-num">{num(m.integrated_lufs)}</td>
                  <td className="health-num">{num(m.true_peak_db, 1, " dBTP")}</td>
                  <td className="health-num">{m.dr === null || m.dr === undefined ? "—" : `DR${Math.round(m.dr)}`}</td>
                  <td className="count-muted health-num">{formatLabel(row.path, f)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {rows.length < total && <Button variant="secondary" onClick={() => load(rows.length)}>{t("Show more (")}{(total - rows.length).toLocaleString()}{" "}{t("left)")}</Button>}
    </section>
  );
}

// ── Loudness report ──────────────────────────────────────────────────────────

function LoudnessView() {
  const [folder, setFolder] = useState("");
  const [rows, setRows] = useState<FolderLoudness[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<keyof FolderLoudness>("folder");
  useEffect(() => {
    fetchFolderLoudness(folder.trim() || undefined).then((r) => setRows(r.folders)).catch((err) => setError(errorText(err)));
  }, [folder]);
  const sorted = useMemo(() => {
    if (!rows) return [];
    return [...rows].sort((a, b) => {
      const x = a[sort];
      const y = b[sort];
      if (typeof x === "number" && typeof y === "number") return y - x;
      return String(x ?? "").localeCompare(String(y ?? ""));
    });
  }, [rows, sort]);
  const head = (key: keyof FolderLoudness, label: string) => (
    <th aria-sort={sort === key ? "descending" : undefined}><button type="button" className="th-sort" onClick={() => setSort(key)}>{label}</button></th>
  );
  return (
    <section className="health-view">
      <WorkScope
        title={t("Loudness report")}
        detail={t("One row per folder from the last health check: the album's integrated loudness (EBU R128), the quietest and loudest track, the widest loudness range, the highest true peak and the dynamic range (DR) value. Run a health check with loudness turned on to fill it.")}
      />
      {error && <WorkIssue message={error} />}
      <div className="health-controls">
        <FolderField label={t("Folder")} value={folder} onChange={setFolder} />
        <div className="health-actions">
          <Button size="sm" variant="ghost" onClick={() => void downloadHealthExport("dr", { folder: folder.trim() || undefined })}>{t("Download DR log")}</Button>
          <Button size="sm" variant="ghost" onClick={() => void downloadHealthExport("csv", { folder: folder.trim() || undefined })}>{t("Export every file (CSV)")}</Button>
        </div>
      </div>
      {rows && rows.length === 0 && <p className="count-muted">{t("No measured folders yet.")}</p>}
      {sorted.length > 0 && (
        <table className="data-table health-table">
          <thead>
            <tr>
              {head("folder", "Folder")}{head("files", "Files")}{head("seconds", "Length")}{head("album_lufs", "Album LUFS")}
              {head("quietest_lufs", "Quietest")}{head("loudest_lufs", "Loudest")}{head("lra_max", "Max LRA")}
              {head("true_peak_db", "True peak")}{head("dr", "DR")}{head("problems", "Problems")}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.folder}>
                <td className="health-path"><PathLink path={r.folder} /></td>
                <td>{r.files}</td>
                <td>{duration(r.seconds)}</td>
                <td><strong>{num(r.album_lufs)}</strong></td>
                <td>{num(r.quietest_lufs)}</td>
                <td>{num(r.loudest_lufs)}</td>
                <td>{num(r.lra_max, 1, " LU")}</td>
                <td className={r.true_peak_db !== null && r.true_peak_db > -1 ? "health-hot" : undefined}>{num(r.true_peak_db, 1, " dBTP")}</td>
                <td>{r.dr === null ? "—" : `DR${r.dr}`}</td>
                <td>
                  {r.errors ? <Badge tone="high">{r.errors} damaged</Badge> : null}{" "}
                  {r.fake_lossless ? <Badge tone="medium">{r.fake_lossless}{" "}{t("lossy source")}</Badge> : null}{" "}
                  {r.clipping ? <Badge tone="medium">{r.clipping} clipping</Badge> : null}
                  {!r.errors && !r.fake_lossless && !r.clipping && (r.problems ? `${r.problems}` : "—")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// ── Volume tags ──────────────────────────────────────────────────────────────

const DEFAULT_TAG_OPTIONS: VolumeTagOptions = {
  preset: "replaygain2",
  mode: "both",
  peak: "sample",
  album_by: "folder",
  prevent_clipping: false,
  skip_existing: false,
  reference_tag: true,
};

function VolumeTagsView() {
  const [folder, setFolder] = useState("");
  const [options, setOptions] = useState<VolumeTagOptions>(DEFAULT_TAG_OPTIONS);
  const [presets, setPresets] = useState<Record<string, { label: string; target: number }>>({});
  const [plan, setPlan] = useState<VolumeTagPlan | null>(null);
  const [batches, setBatches] = useState<VolumeTagBatch[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const paths = folder.trim() ? [folder.trim()] : [];

  const reloadBatches = useCallback(() => {
    fetchVolumeBatches().then((r) => setBatches(r.batches)).catch(() => undefined);
  }, []);
  useEffect(() => {
    fetchVolumePresets().then((r) => setPresets(r.presets)).catch((err) => setError(errorText(err)));
    reloadBatches();
  }, [reloadBatches]);

  const preview = useCallback(async () => {
    setError(null);
    setMsg(null);
    setBusy(true);
    try {
      setPlan(await planVolumeTags(paths, options));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder, options]);

  const { job, follow } = usePoll<HealthJob>(fetchHealthJob, () => void preview());
  const measuring = job?.status === "running";
  const needsCheck = plan?.rows.filter((r) => r.status === "needs_check") ?? [];
  const ready = plan?.summary.ready ?? 0;
  const set = (patch: Partial<VolumeTagOptions>) => { setOptions((o) => ({ ...o, ...patch })); setPlan(null); };

  async function measure() {
    setError(null);
    try {
      follow(await startHealthCheck(needsCheck.slice(0, 5000).map((r) => r.path), { decode: true, qc: false, loudness: true, source: false }));
    } catch (err) {
      setError(errorText(err));
    }
  }

  function write() {
    confirm({
      title: options.mode === "remove" ? "Remove volume tags?" : "Write volume tags?",
      detail: `${count(ready, "file")} will get new tags. The audio is not changed, and you can undo this batch below.`,
      action: options.mode === "remove" ? "Remove tags" : "Write tags",
      danger: true,
      run: async () => {
        const result = await applyVolumeTags(paths, options);
        setMsg(`Tagged ${count(result.written, "file")}${result.failed.length ? `; ${result.failed.length} failed: ${result.failed[0].error}` : ""}.`);
        reloadBatches();
        await preview();
      },
    });
  }

  return (
    <section className="health-view">
      {dialog}
      <WorkScope
        title={t("Volume tags")}
        detail={t("Writes ReplayGain 2 tags (and R128 gains for Opus) so players play every track, or every album, at the same volume. Only tags change, never the audio. Gains come from the health check's loudness, so measure first.")}
      />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      <div className="health-controls">
        <FolderField label={t("Files to tag")} value={folder} onChange={(v) => { setFolder(v); setPlan(null); }} />
        <div className="form-grid">
          <label className="form-field">
            <span>{t("Target")}</span>
            <select className="field-input" value={options.preset} onChange={(e) => set({ preset: e.target.value })}>
              {Object.entries(presets).map(([key, p]) => <option key={key} value={key}>{p.label}</option>)}
              <option value="custom">{t("Custom…")}</option>
            </select>
          </label>
          {options.preset === "custom" && (
            <label className="form-field">
              <span>{t("Target loudness (LUFS)")}</span>
              <input className="field-input" type="number" step={0.5} min={-40} max={-5} value={options.target_lufs ?? -18}
                onChange={(e) => set({ target_lufs: Number(e.target.value) })} />
            </label>
          )}
          <label className="form-field">
            <span>{t("Write")}</span>
            <select className="field-input" value={options.mode} onChange={(e) => set({ mode: e.target.value as VolumeTagOptions["mode"] })}>
              <option value="both">{t("Track and album gain")}</option>
              <option value="track">{t("Track gain only")}</option>
              <option value="album">{t("Album gain only")}</option>
              <option value="remove">{t("Remove volume tags")}</option>
            </select>
          </label>
          <label className="form-field">
            <span>{t("Peak")}</span>
            <select className="field-input" value={options.peak} onChange={(e) => set({ peak: e.target.value as VolumeTagOptions["peak"] })}>
              <option value="sample">{t("Sample peak (most players)")}</option>
              <option value="true">{t("True peak")}</option>
            </select>
          </label>
          <label className="form-field">
            <span>{t("Album is")}</span>
            <select className="field-input" value={options.album_by} onChange={(e) => set({ album_by: e.target.value as VolumeTagOptions["album_by"] })}>
              <option value="folder">{t("Each folder")}</option>
              <option value="tag">{t("Files with the same album tag in a folder")}</option>
            </select>
          </label>
        </div>
        <p>
          <label className="checkbox-label"><input type="checkbox" checked={options.prevent_clipping} onChange={(e) => set({ prevent_clipping: e.target.checked })} />{" "}{t("Lower gains that would clip")}</label>{" "}
          <label className="checkbox-label"><input type="checkbox" checked={options.skip_existing} onChange={(e) => set({ skip_existing: e.target.checked })} />{" "}{t("Skip files that already have tags")}</label>{" "}
          <label className="checkbox-label"><input type="checkbox" checked={options.reference_tag} onChange={(e) => set({ reference_tag: e.target.checked })} />{" "}{t("Write the reference loudness tag")}</label>
        </p>
        <div className="health-actions">
          <Button variant="secondary" disabled={busy} onClick={() => void preview()}>{busy ? t("Working…") : t("Preview")}</Button>
          {needsCheck.length > 0 && (
            <Button variant="secondary" disabled={measuring} onClick={() => void measure()}>
              {measuring ? `Measuring ${job?.done ?? 0} of ${job?.total ?? needsCheck.length}…` : `Measure ${count(needsCheck.length, "file")}`}
            </Button>
          )}
          <Button variant="primary" disabled={!ready || busy} onClick={write}>
            {options.mode === "remove" ? t("Remove") : t("Write")} tags{ready ? ` (${ready.toLocaleString()})` : ""}
          </Button>
        </div>
      </div>
      {plan && (
        <>
          <p className="count-muted">
            {Object.entries(plan.summary).map(([k, n]) => `${n.toLocaleString()} ${k === "ready" ? "ready" : k === "skip" ? "skipped" : "not measured"}`).join(" · ")}
            {plan.albums ? ` · ${count(plan.albums, "album")}` : ""}
          </p>
          <table className="data-table health-table">
            <thead><tr><th>{t("File")}</th><th>{t("Status")}</th><th>LUFS</th><th>{t("Track gain")}</th><th>{t("Album gain")}</th><th>{t("Now")}</th></tr></thead>
            <tbody>
              {plan.rows.slice(0, 500).map((r) => (
                <tr key={r.path}>
                  <td className="health-path"><PathLink path={r.path} /></td>
                  <td>{r.status === "ready" ? <Badge tone="ready">{t("Ready")}</Badge> : <span className="count-muted">{r.reason}</span>}{r.limited ? t(" (lowered to avoid clipping)") : ""}</td>
                  <td>{num(r.lufs)}</td>
                  <td className="health-num">{gain(r.track_gain)}</td>
                  <td className="health-num">{gain(r.album_gain)}</td>
                  <td className="count-muted">{r.before.REPLAYGAIN_TRACK_GAIN ?? r.before.R128_TRACK_GAIN ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan.rows.length > 500 && <p className="count-muted">{t("Showing the first 500 of")}{" "}{plan.rows.length.toLocaleString()} files.</p>}
        </>
      )}
      {batches.length > 0 && (
        <>
          <h3>{t("Earlier batches")}</h3>
          <table className="data-table">
            <thead><tr><th>{t("When")}</th><th>{t("Files")}</th><th>{t("Target")}</th><th /></tr></thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.batch}>
                  <td>{stamp(b.created)}</td>
                  <td>{b.files}</td>
                  <td>{b.options ? `${b.options.mode === "remove" ? "Removed" : num(b.options.target_lufs, 0, " LUFS")}` : ""}</td>
                  <td>
                    {b.undone ? <span className="count-muted">{t("Undone")}</span> : (
                      <Button size="sm" variant="ghost" onClick={() => confirm({
                        title: "Undo this batch?",
                        detail: "Puts back the volume tags these files had before. Files whose tags changed since are left alone.",
                        action: "Undo",
                        danger: true,
                        run: async () => {
                          const r = await undoVolumeBatch(b.batch);
                          setMsg(`Restored ${count(r.restored, "file")}${r.conflicts.length ? `, left ${r.conflicts.length} that changed since` : ""}.`);
                          reloadBatches();
                        },
                      })}>{t("Undo")}</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

// ── Checksum watch ───────────────────────────────────────────────────────────

const KIND_LABEL: Record<IntegrityProblem["kind"], string> = {
  corrupt: "Changed without an edit",
  missing: "Missing",
  changed: "Edited",
  unreadable: "Unreadable",
  moved: "Moved",
  edited: "Edited (accepted)",
};

function ChecksumView() {
  const [data, setData] = useState<IntegritySummary | null>(null);
  const [problems, setProblems] = useState<IntegrityProblem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cron, setCron] = useState("");
  const [roots, setRoots] = useState("");
  const [budget, setBudget] = useState("0");
  const [throttle, setThrottle] = useState("0");
  const [runFolder, setRunFolder] = useState("");
  const [manifestFolder, setManifestFolder] = useState("");
  const [checkFile, setCheckFile] = useState("");
  const [checkResult, setCheckResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  const load = useCallback((fill = false) => {
    fetchIntegrity()
      .then((d) => {
        setData(d);
        if (fill) {
          setCron(d.settings.cron);
          setRoots(d.settings.roots.join("\n"));
          setBudget(String(d.settings.max_gb_per_run));
          setThrottle(String(d.settings.throttle_mb_s));
        }
      })
      .catch((err) => setError(errorText(err)));
    fetchIntegrityProblems().then((r) => setProblems(r.problems)).catch(() => undefined);
  }, []);
  const { job, follow } = usePoll<IntegrityJob>(fetchIntegrityJob, () => load());
  useEffect(() => { load(true); }, [load]);
  useEffect(() => { if (data?.running && !job) follow(data.running); }, [data, job, follow]);

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    setMsg(null);
    try {
      await fn();
      if (done) setMsg(done);
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  const running = job?.status === "running";
  const s = data?.settings;
  const toggle = (path: string) => setSelected((cur) => {
    const next = new Set(cur);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  });
  const resolve = (action: "accept" | "forget" | "dismiss") => {
    const paths = [...selected];
    const text = {
      accept: "Saves the files' current checksums as correct. Do this only if you know the change was wanted, for example after restoring a good copy.",
      forget: "Stops tracking these files. They get a new checksum if they appear again.",
      dismiss: "Hides these notices. The files stay tracked as they are.",
    }[action];
    confirm({
      title: `${action === "accept" ? "Accept" : action === "forget" ? "Forget" : "Dismiss"} ${count(paths.length, "file")}?`,
      detail: text,
      action: action === "accept" ? "Accept" : action === "forget" ? "Forget" : "Dismiss",
      run: async () => {
        await resolveIntegrity(paths, action);
        setSelected(new Set());
        load();
      },
    });
  };

  return (
    <section className="health-view">
      {dialog}
      <WorkScope
        title={t("Checksum watch")}
        detail={t("Remembers a checksum for every library file and checks them again on a schedule. A file whose bytes changed while its size and date stayed the same was damaged by the disk or a copy, not edited, so it is reported. Edited, moved and missing files are listed too. Files are only read.")}
      />
      {data && !data.scheduler_enabled && <div className="banner dry">{t("The scheduler is off on this server (AUDIOTHECA_SCHEDULER=0), so checks only run when you start one.")}</div>}
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      {data && s && (
        <>
          <div className="health-stats">
            <span><strong>{data.files.toLocaleString()}</strong>{" "}{t("files tracked (")}{bytes(data.bytes)})</span>
            <span><strong>{(data.states.corrupt ?? 0).toLocaleString()}</strong>{" "}{t("changed without an edit")}</span>
            <span><strong>{(data.states.missing ?? 0).toLocaleString()}</strong> missing</span>
            <span>{t("Oldest check:")}{" "}{stamp(data.oldest_check)}</span>
            <span>{s.enabled && data.next_run ? `Next check: ${new Date(data.next_run).toLocaleString()}` : t("No check planned")}</span>
          </div>
          <p>
            <label className="checkbox-label">
              <input type="checkbox" checked={s.enabled} onChange={(e) => void act(() => saveIntegritySettings({ enabled: e.target.checked }),
                e.target.checked ? "Scheduled checksum checks are on." : "Scheduled checksum checks are off.")} />{" "}{t("Check on a schedule")}
            </label>{" "}
            <label className="checkbox-label">
              <input type="checkbox" checked={s.notify} onChange={(e) => void act(() => saveIntegritySettings({ notify: e.target.checked }))} />{" "}{t("Notify me about damaged or missing files")}
            </label>{" "}
            <label className="checkbox-label">
              <input type="checkbox" checked={s.accept_edits} onChange={(e) => void act(() => saveIntegritySettings({ accept_edits: e.target.checked }))} />{" "}{t("Accept edited files (new date) automatically")}
            </label>{" "}
            <label className="checkbox-label">
              <input type="checkbox" checked={s.audio_only} onChange={(e) => void act(() => saveIntegritySettings({ audio_only: e.target.checked }))} />{" "}{t("Audio files only")}
            </label>{" "}
            <label className="checkbox-label">
              <input type="checkbox" checked={s.embedded} onChange={(e) => void act(() => saveIntegritySettings({ embedded: e.target.checked }))} />{" "}{t("Also check MD5s stored inside WAV files")}
            </label>
          </p>
          <div className="form-grid">
            <label className="form-field">
              <span>{t("When to check")}</span>
              <input className="field-input" value={cron} onChange={(e) => setCron(e.target.value)} placeholder={t("0 4 * * 0 or @weekly")} />
            </label>
            <label className="form-field">
              <span>{t("Read at most (GB per run, 0 = all)")}</span>
              <input className="field-input" type="number" min={0} value={budget} onChange={(e) => setBudget(e.target.value)} />
            </label>
            <label className="form-field">
              <span>{t("Read speed limit (MB/s, 0 = none)")}</span>
              <input className="field-input" type="number" min={0} value={throttle} onChange={(e) => setThrottle(e.target.value)} />
            </label>
            <label className="form-field health-roots">
              <span>{t("Folders (one per line, empty = all library folders)")}</span>
              <textarea className="field-input" rows={3} value={roots} onChange={(e) => setRoots(e.target.value)} />
            </label>
            <Button variant="primary" onClick={() => void act(() => saveIntegritySettings({
              cron: cron.trim(), max_gb_per_run: Number(budget) || 0, throttle_mb_s: Number(throttle) || 0,
              roots: roots.split("\n").map((r) => r.trim()).filter(Boolean),
            }), "Checksum settings saved.")}>{t("Save")}</Button>
          </div>
          <p className="count-muted">{t("A GB limit spreads a big library over several runs: each run checks the files checked longest ago. New files are always added.")}</p>
          <div className="health-controls">
            <FolderField label={t("Check now")} value={runFolder} onChange={setRunFolder} placeholder={t("The folders above")} />
            <div className="health-actions">
              {running ? (
                <Button variant="secondary" onClick={() => job && void cancelIntegrity(job.id).then(follow)}>{t("Stop")}</Button>
              ) : (
                <Button variant="primary" onClick={() => void act(async () => follow(await runIntegrity(runFolder.trim() ? [runFolder.trim()] : undefined)))}>{t("Run now")}</Button>
              )}
              {job && (
                <span className="count-muted" aria-live="polite">
                  {running ? `${job.phase}: ${(job.stats.hashed ?? 0).toLocaleString()} files read (${bytes(job.stats.bytes ?? 0)})` :
                    `Last run ${job.status}: ${job.results.map((r) => `${r.new ?? 0} new, ${r.verified ?? 0} verified, ${r.corrupt ?? 0} changed without an edit, ${r.missing ?? 0} missing, ${r.moved ?? 0} moved${r.pending ? `, ${r.pending} left for the next run` : ""}`).join("; ")}`}
                </span>
              )}
            </div>
          </div>
        </>
      )}
      <h3>{t("Needs attention")}</h3>
      {problems.length === 0 ? <p className="count-muted">{t("Nothing to report.")}</p> : (
        <>
          <div className="health-actions">
            <Button size="sm" variant="secondary" disabled={!selected.size} onClick={() => resolve("accept")}>{t("Accept current version")}</Button>
            <Button size="sm" variant="ghost" disabled={!selected.size} onClick={() => resolve("forget")}>{t("Forget")}</Button>
            <Button size="sm" variant="ghost" disabled={!selected.size} onClick={() => resolve("dismiss")}>{t("Dismiss")}</Button>
          </div>
          <table className="data-table health-table">
            <thead><tr><th aria-label={t("Select")} /><th>{t("What")}</th><th>{t("File")}</th><th>{t("Details")}</th><th>{t("Found")}</th></tr></thead>
            <tbody>
              {problems.map((p) => (
                <tr key={p.id} className={p.kind === "corrupt" ? "health-row is-error" : undefined}>
                  <td><input type="checkbox" aria-label={`Select ${p.path}`} checked={selected.has(p.path)} onChange={() => toggle(p.path)} /></td>
                  <td><Badge tone={p.kind === "corrupt" ? "high" : p.kind === "missing" ? "medium" : "neutral"}>{KIND_LABEL[p.kind]}</Badge></td>
                  <td className="health-path"><PathLink path={p.path} /></td>
                  <td>{p.detail}</td>
                  <td>{stamp(p.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <h3>{t("Checksum files")}</h3>
      <div className="health-controls">
        <FolderField label={t("Export checksums for")} value={manifestFolder} onChange={setManifestFolder} placeholder={t("Choose a folder")} />
        <div className="health-actions">
          {(["sha256", "md5", "sfv"] as const).map((algo) => (
            <Button key={algo} size="sm" variant="ghost" disabled={!manifestFolder.trim()} onClick={() => void downloadManifest(manifestFolder.trim(), algo)}>
              {algo === "sfv" ? "SFV" : algo.toUpperCase()} file
            </Button>
          ))}
        </div>
        <label className="form-field">
          <span>{t("Verify a .sha256, .sha1, .md5 or .sfv file in the library")}</span>
          <div className="health-folder-row">
            <input className="field-input" value={checkFile} onChange={(e) => setCheckFile(e.target.value)} placeholder={t("/library/Album/album.md5")} />
            <Button size="sm" variant="secondary" disabled={!checkFile.trim()} onClick={() => void act(async () => {
              const r = await verifyChecksumFile(checkFile.trim());
              setCheckResult(`${r.counts.ok} match, ${r.counts.mismatch} differ, ${r.counts.missing} missing` +
                (r.problems.length ? `: ${r.problems.slice(0, 5).map((p) => `${p.name} (${p.status})`).join(", ")}` : ""));
            })}>{t("Verify")}</Button>
          </div>
        </label>
        {checkResult && <p className="count-muted">{checkResult}</p>}
      </div>
      {data && data.runs.length > 0 && (
        <>
          <h3>{t("Recent runs")}</h3>
          <table className="data-table">
            <thead><tr><th>{t("Started")}</th><th>{t("Folder")}</th><th>{t("How")}</th><th>{t("Result")}</th><th>{t("Read")}</th></tr></thead>
            <tbody>
              {data.runs.map((r) => (
                <tr key={r.id}>
                  <td>{stamp(r.started)}</td>
                  <td className="health-path"><code>{r.root}</code></td>
                  <td>{r.trigger}</td>
                  <td>{r.status === "done" ? `${r.new ?? 0} new · ${r.verified ?? 0} verified · ${r.corrupt ?? 0} damaged · ${r.missing ?? 0} missing` : r.status}{r.error ? ` (${r.error})` : ""}</td>
                  <td>{bytes(r.bytes ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
