import { useEffect, useState } from "react";
import { findSimilar, type SimilarSample } from "../../api/features";
import { Button, Dialog } from "../../ui";
import { AudioPreviewStrip } from "../AudioPreviewStrip";

import { t } from "../../i18n";
const LIMIT = 8;

function formatLength(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  return seconds < 10 ? seconds.toFixed(2) + " s" : Math.round(seconds) + " s";
}

/**
 * Lists the Library sounds closest to a clip's sound, with previews, so one can
 * replace the clip's audio while keeping where it sits and how it is mixed.
 */
export function SwapSimilarDialog({
  path,
  clipName,
  onPick,
  onClose,
}: {
  path: string;
  clipName: string;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [results, setResults] = useState<SimilarSample[] | null>(null);
  const [error, setError] = useState("");
  const [otherFolders, setOtherFolders] = useState(false);

  useEffect(() => {
    let live = true;
    setResults(null);
    setError("");
    findSimilar(path, { limit: LIMIT, excludeSameFolder: otherFolders })
      .then((found) => live && setResults(found.results.filter((r) => r.path !== path)))
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [path, otherFolders]);

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={`Swap “${clipName}” for a similar sound`}
      description={t("The clip keeps its place, length, gain and fades; only its audio changes. Undo puts the old sound back.")}
      footer={
        <Button variant="ghost" onClick={onClose}>
          {t("Cancel")}
        </Button>
      }
    >
      <label className="checkbox-label">
        <input type="checkbox" checked={otherFolders} onChange={(e) => setOtherFolders(e.target.checked)} />
        {t("Only from other folders")}
      </label>
      {!results && !error && (
        <p role="status" className="count-muted">
          {t("Finding similar sounds…")}
        </p>
      )}
      {results && results.length === 0 && (
        <p role="status" className="count-muted">
          {t("No similar sounds found. Index more folders from the Library's Similar sounds panel to widen the search.")}
        </p>
      )}
      {results && results.length > 0 && (
        <ol className="swap-similar-list" aria-label={t("Similar sounds, closest first")}>
          {results.map((r) => (
            <li key={r.path}>
              <div className="swap-similar-name">
                <strong>{r.name}</strong>
                <span className="count-muted">
                  {r.folder}
                  {r.duration_s != null ? " · " + formatLength(r.duration_s) : ""} · {Math.round(Math.max(0, r.score) * 100)}{t("% alike")}
                </span>
              </div>
              <AudioPreviewStrip path={r.path} name={r.name} compact />
              <Button size="sm" variant="secondary" aria-label={`Use ${r.name}`} onClick={() => onPick(r.path)}>
                {t("Use this")}
              </Button>
            </li>
          ))}
        </ol>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </Dialog>
  );
}
