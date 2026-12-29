import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  cancelConvert,
  fetchConvertJob,
  fetchConvertStatus,
  previewConvert,
  startConvert,
  type ConvertFormat,
  type ConvertJob,
  type ConvertOptions,
  type ConvertStatus,
} from "../../api/client";
import { Button, Dialog } from "../../ui";
import { count } from "../../utils/format";

import { t } from "../../i18n";
const POLL_MS = 1000;
const STORE = "audiotheca.convert.options";
const DEFAULTS: ConvertOptions = { format: "wav", sample_rate: 0, channels: "keep", normalize: false, bit_depth: 24 };

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function folderOf(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i > 0 ? path.slice(0, i) : path;
}

function loadOptions(): ConvertOptions {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(STORE) || "{}") as Partial<ConvertOptions>) };
  } catch {
    return DEFAULTS;
  }
}

/** Convert files into new copies in another format; the originals are never changed. */
export function ConvertDialog({ open, onClose, items }: { open: boolean; onClose: () => void; items: { path: string; name: string }[] }) {
  const [status, setStatus] = useState<ConvertStatus | null>(null);
  const [options, setOptions] = useState<ConvertOptions>(loadOptions);
  const [plan, setPlan] = useState<{ source: string; target: string }[] | null>(null);
  const [job, setJob] = useState<ConvertJob | null>(null);
  const [error, setError] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const navigate = useNavigate();
  const paths = items.map((item) => item.path);
  const key = JSON.stringify([paths, options]);

  useEffect(() => {
    if (!open) return;
    setError("");
    setJob(null);
    fetchConvertStatus().then(setStatus).catch((err: Error) => setError(err.message));
  }, [open]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    if (!open || !paths.length) return;
    let live = true;
    localStorage.setItem(STORE, JSON.stringify(options));
    previewConvert(paths, options)
      .then((res) => live && (setPlan(res.plan), setError("")))
      .catch((err: Error) => live && (setPlan(null), setError(err.message)));
    return () => {
      live = false;
    };
    // key stands in for paths and options, rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key]);

  const spec = status?.formats.find((f) => f.id === options.format);
  const running = job?.status === "running";
  const failed = job?.results.filter((r) => !r.ok) ?? [];
  const firstTarget = job?.results.find((r) => r.ok)?.target ?? plan?.[0]?.target;

  function setFormat(format: ConvertFormat) {
    const next = status?.formats.find((f) => f.id === format);
    setOptions((o) => {
      const { bit_depth: _d, bitrate: _b, ...rest } = o;
      void _d;
      void _b;
      return next?.depths
        ? { ...rest, format, bit_depth: next.depths.includes(o.bit_depth ?? 0) ? o.bit_depth : next.depths[Math.min(1, next.depths.length - 1)] }
        : { ...rest, format, bitrate: next?.bitrates?.includes(o.bitrate ?? 0) ? o.bitrate : 320 };
    });
  }

  function poll(id: string) {
    timer.current = window.setTimeout(() => {
      fetchConvertJob(id)
        .then((next) => {
          setJob(next);
          if (next.status === "running") poll(id);
        })
        .catch((err: Error) => setError(err.message));
    }, POLL_MS);
  }

  async function start() {
    setError("");
    try {
      const res = await startConvert(paths, options);
      setJob(res.job);
      if (res.job.status === "running") poll(res.job.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={`Convert ${count(items.length, "file")}`}
      description={t("Makes new copies in a Converted folder beside each file. The originals are never changed and no file is replaced.")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
          {running && job ? (
            <Button variant="secondary" onClick={() => void cancelConvert(job.id).then(setJob)}>
              {t("Stop after this file")}
            </Button>
          ) : (
            status?.available && (
              <Button variant="primary" disabled={!plan?.length} onClick={() => void start()}>
                {job ? t("Convert again") : `Convert ${count(plan?.length ?? 0, "file")}`}
              </Button>
            )
          )}
        </>
      }
    >
      {status && !status.available && status.install && (
        <div className="stems-install">
          <p>{status.install.summary}</p>
          <ul>
            {status.install.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}
      {status && (
        <fieldset className="convert-options" disabled={running}>
          <legend className="visually-hidden">{t("Output")}</legend>
          <label>
            <span>{t("Format")}</span>
            <select value={options.format} onChange={(e) => setFormat(e.target.value as ConvertFormat)}>
              {status.formats.map((f) => (
                <option key={f.id} value={f.id}>{f.label}</option>
              ))}
            </select>
          </label>
          {spec?.depths && (
            <label>
              <span>{t("Bit depth")}</span>
              <select value={options.bit_depth} onChange={(e) => setOptions((o) => ({ ...o, bit_depth: Number(e.target.value) }))}>
                {spec.depths.map((d) => (
                  <option key={d} value={d}>{d === 32 ? t("32-bit float") : `${d}-bit`}</option>
                ))}
              </select>
            </label>
          )}
          {spec?.bitrates && (
            <label>
              <span>{t("Bit rate")}</span>
              <select value={options.bitrate} onChange={(e) => setOptions((o) => ({ ...o, bitrate: Number(e.target.value) }))}>
                {spec.bitrates.map((b) => (
                  <option key={b} value={b}>{b} kbps</option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span>{t("Sample rate")}</span>
            <select value={options.sample_rate} onChange={(e) => setOptions((o) => ({ ...o, sample_rate: Number(e.target.value) }))}>
              {status.sample_rates.map((r) => (
                <option key={r} value={r}>{r ? `${(r / 1000).toLocaleString()} kHz` : t("Keep")}</option>
              ))}
            </select>
          </label>
          <label>
            <span>{t("Channels")}</span>
            <select value={options.channels} onChange={(e) => setOptions((o) => ({ ...o, channels: e.target.value as ConvertOptions["channels"] }))}>
              <option value="keep">{t("Keep")}</option>
              <option value="mono">{t("Mono")}</option>
              <option value="stereo">{t("Stereo")}</option>
            </select>
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={options.normalize} onChange={(e) => setOptions((o) => ({ ...o, normalize: e.target.checked }))} />
            {t("Even out loudness (−14 LUFS)")}
          </label>
        </fieldset>
      )}
      {plan && !job && (
        <div className="tag-grid-scroll">
          <table className="data-table">
            <caption className="visually-hidden">{t("Files that will be written")}</caption>
            <thead>
              <tr>
                <th>{t("From")}</th>
                <th>{t("New file")}</th>
              </tr>
            </thead>
            <tbody>
              {plan.slice(0, 200).map((row) => (
                <tr key={row.source}>
                  <td title={row.source}>{baseName(row.source)}</td>
                  <td title={row.target}>{baseName(row.target)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan[0] && <p className="count-muted">{t("Saved in")}{" "}{folderOf(plan[0].target)}{plan.length > 1 ? t(" (and the same folder beside each other file)") : ""}.</p>}
        </div>
      )}
      {job && (
        <div role="status" className="convert-progress">
          <progress max={job.total} value={job.done} aria-label={t("Converted so far")} />{" "}
          {job.status === "running"
            ? `Converting ${job.done + 1} of ${job.total}…`
            : `${job.status === "stopped" ? "Stopped. " : ""}Converted ${count(job.results.filter((r) => r.ok).length, "file")}${failed.length ? `, ${failed.length} failed` : ""}.`}
        </div>
      )}
      {failed.length > 0 && (
        <ul className="error-text">
          {failed.slice(0, 20).map((r) => (
            <li key={r.source}>
              {baseName(r.source)}: {r.error}
            </li>
          ))}
        </ul>
      )}
      {job && job.status !== "running" && firstTarget && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            onClose();
            navigate({ pathname: "/library", search: new URLSearchParams({ path: folderOf(firstTarget) }).toString() });
          }}
        >
          {t("Open the Converted folder")}
        </Button>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </Dialog>
  );
}
