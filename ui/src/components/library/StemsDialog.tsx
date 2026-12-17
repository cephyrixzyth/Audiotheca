import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  fetchStemJob,
  fetchStemStatus,
  startStemSeparation,
  type StemJob,
  type StemMode,
  type StemStatus,
} from "../../api/client";
import { Button, Dialog } from "../../ui";
import { AudioPreviewStrip } from "../AudioPreviewStrip";

const POLL_MS = 2000;

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** Split a song into stems with the local separator, then audition the results or open their folder. */
export function StemsDialog({ open, onClose, path, name }: { open: boolean; onClose: () => void; path: string; name: string }) {
  const [status, setStatus] = useState<StemStatus | null>(null);
  const [mode, setMode] = useState<StemMode["id"]>("four");
  const [job, setJob] = useState<StemJob | null>(null);
  const [error, setError] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    setError("");
    fetchStemStatus()
      .then(setStatus)
      .catch((err: Error) => setError(err.message));
  }, [open]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function poll(id: string) {
    timer.current = window.setTimeout(() => {
      fetchStemJob(id)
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
      const started = await startStemSeparation(path, mode);
      setJob(started);
      if (started.status === "running") poll(started.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const running = job?.status === "running";
  const forThisSong = job && job.source === path ? job : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={`Separate stems: ${name}`}
      description="Splits the song into parts you can preview, remix or load into Studio. It runs on this computer; nothing is uploaded."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          {status?.available && (
            <Button variant="primary" disabled={running} onClick={() => void start()}>
              {running ? "Separating…" : forThisSong?.status === "done" ? "Separate again" : "Separate"}
            </Button>
          )}
        </>
      }
    >
      {!status && !error && <p className="count-muted">Checking for a stem separator…</p>}
      {status && !status.available && status.install && (
        <div className="stems-install">
          <p>{status.install.summary}</p>
          <p>To add it, run:</p>
          <pre>
            <code>{status.install.command}</code>
          </pre>
          <ul>
            {status.install.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}
      {status?.available && (
        <fieldset className="stems-modes" disabled={running}>
          <legend>Split into</legend>
          {status.modes.map((m) => (
            <label key={m.id} className="checkbox-label">
              <input type="radio" name="stem-mode" value={m.id} checked={mode === m.id} onChange={() => setMode(m.id)} />
              {m.label}
            </label>
          ))}
        </fieldset>
      )}
      {running && (
        <p role="status" className="count-muted">
          Separating… this takes a few minutes per song. You can close this window; the stems are saved when it finishes.
        </p>
      )}
      {forThisSong?.status === "failed" && (
        <p role="alert" className="error-text">
          {forThisSong.error}
        </p>
      )}
      {forThisSong?.status === "done" && (
        <div className="stems-results">
          <p role="status">
            Saved {forThisSong.stems.length} stems to <code>{forThisSong.out_dir}</code>.
          </p>
          <ul>
            {forThisSong.stems.map((stem) => (
              <li key={stem}>
                <span>{baseName(stem).replace(/\.wav$/i, "").replace(/_/g, " ")}</span>
                <AudioPreviewStrip path={stem} name={baseName(stem)} compact />
              </li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              onClose();
              navigate({ pathname: "/library", search: new URLSearchParams({ path: forThisSong.out_dir }).toString() });
            }}
          >
            Open the stems folder
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </Dialog>
  );
}
