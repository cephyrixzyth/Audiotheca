import { useCallback, useEffect, useRef, useState } from "react";
import type { UndoBatch } from "../../api/libraryTools";
import { errorText } from "../../api/features";
import { Button } from "../../ui";
import { count } from "../../utils/format";

import { t } from "../../i18n";
export function clock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toFixed(1).padStart(4, "0")}`;
}

export function size(bytes: number): string {
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`;
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.round(bytes / 1e3)} kB`;
}

export function when(seconds: number | null | undefined): string {
  return seconds ? new Date(seconds * 1000).toLocaleString() : "never";
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Run an async action with busy and error state, so every view reports failures the same way. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (err) {
      setError(errorText(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

/** Poll a job by id until its state is no longer running. */
export function useJob<T extends { id: string; state: string }>(fetcher: (id: string) => Promise<T>, onDone?: (job: T) => void) {
  const [job, setJob] = useState<T | null>(null);
  const timer = useRef<number | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const follow = useCallback((first: T) => {
    setJob(first);
    if (timer.current) window.clearTimeout(timer.current);
    const active = (j: T) => j.state === "running" || j.state === "checking";
    const tick = () => {
      timer.current = window.setTimeout(() => {
        fetcher(first.id)
          .then((next) => {
            setJob(next);
            if (active(next)) tick();
            else done.current?.(next);
          })
          .catch(() => tick());
      }, 1200);
    };
    if (active(first)) tick();
    else done.current?.(first);
  }, [fetcher]);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  return { job, follow };
}

/** Recent write batches with an Undo button each. */
export function UndoList({ batches, undo, noun = "file" }: { batches: UndoBatch[]; undo: (batch: string) => Promise<void>; noun?: string }) {
  const [working, setWorking] = useState<string | null>(null);
  if (!batches.length) return null;
  return (
    <details className="tools-undo">
      <summary>{t("Recent changes (")}{batches.length})</summary>
      <ul>
        {batches.slice(0, 20).map((b) => (
          <li key={b.batch}>
            <span>{when(b.created)}</span>
            <span>{b.label || b.kind}</span>
            <span>{count(b.files, noun)}</span>
            {b.undone ? (
              <span className="tools-muted">{t("Undone")}</span>
            ) : (
              <Button size="sm" variant="secondary" disabled={working === b.batch}
                onClick={() => { setWorking(b.batch); void undo(b.batch).finally(() => setWorking(null)); }}>
                {t("Undo")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ScoreBar({ value, label }: { value: number; label: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className="tools-score" title={`${label}: ${pct}%`}>
      <span>{label}</span>
      <meter min={0} max={100} value={pct} aria-label={label} />
      <span className="tools-num">{pct}%</span>
    </div>
  );
}
