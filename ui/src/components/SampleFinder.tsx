import { useCallback, useEffect, useState } from "react";
import {
  errorText,
  fetchSimilarityStatus,
  fetchSampleTags,
  findSimilar,
  indexSimilarity,
  saveSimilarityRoots,
  searchSimilarityIndex,
  type SimilarSample,
  type SimilarityStatus,
} from "../api/features";
import { Button } from "../ui";
import { PathLink } from "./PathLink";
import { WorkIssue, WorkScope } from "./ReviewWorkbench";

import { t } from "../i18n";
function seconds(value: number | null | undefined): string {
  if (value == null) return "—";
  return value >= 10 ? `${value.toFixed(0)} s` : `${value.toFixed(2)} s`;
}

function SimilarTable({ rows }: { rows: SimilarSample[] }) {
  if (rows.length === 0) return <p className="empty">{t("No close matches in the index.")}</p>;
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>{t("Match")}</th>
          <th>{t("Sound")}</th>
          <th>{t("Length")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.path}>
            <td>{Math.round(Math.max(0, r.score) * 100)}%</td>
            <td>
              {r.name}
              <PathLink path={r.path} className="path count-muted" />
            </td>
            <td>{seconds(r.duration_s)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Index management and "more like this" search across the sample library. */
export function SampleFinderView() {
  const [status, setStatus] = useState<SimilarityStatus | null>(null);
  const [roots, setRoots] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Array<{ path: string; name: string; duration_s: number | null }>>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [results, setResults] = useState<SimilarSample[] | null>(null);
  const [otherFolders, setOtherFolders] = useState(true);

  const reload = useCallback(() => {
    fetchSimilarityStatus()
      .then((s) => {
        setStatus(s);
        setRoots((current) => current || s.roots.join("\n"));
      })
      .catch((err) => setError(errorText(err)));
  }, []);
  useEffect(() => reload(), [reload]);

  async function index() {
    setBusy(true);
    setError(null);
    try {
      await saveSimilarityRoots(roots.split("\n").map((r) => r.trim()).filter(Boolean));
      setStatus(await indexSimilarity());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function search() {
    setError(null);
    try {
      setMatches((await searchSimilarityIndex(query)).results);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function similar(path: string) {
    setPicked(path);
    setResults(null);
    setError(null);
    try {
      setResults((await findSimilar(path, { excludeSameFolder: otherFolders, limit: 30 })).results);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <section>
      <WorkScope
        title={t("Sample finder")}
        detail={t("Find sounds that sound alike, across packs and vendors. Audiotheca measures each sample's tone, brightness, noisiness and shape on this computer; nothing is uploaded. Index your sample folders once, then pick a sound to see its closest matches. Select an audio file in the Library to do the same from there.")}
      />
      {error && <WorkIssue message={error} />}
      <label className="form-field">
        <span>{t("Sample folders (one per line, inside a library root)")}</span>
        <textarea className="field-input" rows={3} value={roots} onChange={(e) => setRoots(e.target.value)} />
      </label>
      <div className="toolbar">
        <Button variant="primary" disabled={busy || !roots.trim()} onClick={() => void index()}>
          {busy ? t("Indexing…") : status?.remaining ? t("Index the next batch") : t("Save and index")}
        </Button>
        {status && (
          <span className="count-muted">
            {status.count.toLocaleString()}{" "}{t("sounds indexed")}
            {status.skipped > 0 && ` · ${status.skipped.toLocaleString()} skipped`}
            {status.remaining ? ` · ${status.remaining.toLocaleString()} still to analyze` : ""}
            {" · "}
            {status.method}
            {status.indexed_at && ` · ${new Date(status.indexed_at).toLocaleString()}`}
          </span>
        )}
      </div>
      {status && status.skipped > 0 && (
        <details className="work-disclosure">
          <summary>{t("Why some files were skipped")}</summary>
          <ul>
            {Object.entries(status.skip_reasons).map(([reason, n]) => (
              <li key={reason}>
                {reason}: {n}
              </li>
            ))}
          </ul>
          <p className="count-muted">{t("FLAC, MP3, OGG and M4A need the optional soundfile package.")}</p>
        </details>
      )}
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <input
          className="field-input"
          placeholder={t("Find a sound in the index by name, e.g. kick 808")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button type="submit" disabled={!query.trim() || !status?.count}>
          {t("Search")}
        </Button>
        <label>
          <input type="checkbox" checked={otherFolders} onChange={(e) => setOtherFolders(e.target.checked)} />{" "}{t("Only other folders")}
        </label>
      </form>
      {matches.length > 0 && (
        <ul className="count-muted" style={{ maxHeight: "12rem", overflowY: "auto" }}>
          {matches.map((m) => (
            <li key={m.path}>
              <button type="button" className="quick-link" onClick={() => void similar(m.path)}>
                {m.name}
              </button>{" "}
              <span>{m.path}</span>
            </li>
          ))}
        </ul>
      )}
      {picked && (
        <>
          <h3>{t("Sounds like")}{" "}{picked.split(/[\\/]/).pop()}</h3>
          {results ? <SimilarTable rows={results} /> : <p className="count-muted">{t("Comparing…")}</p>}
        </>
      )}
    </section>
  );
}

/** Compact "Find similar sounds" block for the Library inspector. */
/** Add ``folder`` to the sample finder's folders and index it, reporting progress. */
export async function indexFolderForFinder(
  folder: string,
  progress: (text: string) => void,
): Promise<SimilarityStatus> {
  const current = await fetchSimilarityStatus();
  if (!current.roots.includes(folder)) await saveSimilarityRoots([...current.roots, folder]);
  progress("Indexing this folder…");
  let next = await indexSimilarity(500);
  while ((next.remaining ?? 0) > 0) {
    progress(`Indexed ${next.count}, ${next.remaining} to go…`);
    next = await indexSimilarity(500);
  }
  return next;
}

function folderOf(path: string): string {
  return path.replace(/[/\\][^/\\]*$/, "") || path;
}

/** Library inspector: descriptor words for the sound, and similar sounds that open in place. */
export function SimilarSounds({ path, onPick }: { path: string; onPick?: (path: string) => void }) {
  const [rows, setRows] = useState<SimilarSample[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<SimilarityStatus | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [indexing, setIndexing] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await fetchSimilarityStatus());
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    setRows(null);
    setError(null);
    setTags([]);
    let live = true;
    void fetchSampleTags(path)
      .then((data) => live && setTags(data.tags))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [path]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setRows((await findSimilar(path, { limit: 8 })).results);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function indexFolder() {
    setError(null);
    try {
      const next = await indexFolderForFinder(folderOf(path), setIndexing);
      setStatus(next);
      await run();
      const data = await fetchSampleTags(path).catch(() => null);
      if (data) setTags(data.tags);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setIndexing(null);
    }
  }

  const empty = status !== null && status.count === 0;
  const covered = status?.roots.some((root) => path.startsWith(root)) ?? false;

  return (
    <div className="library-similar">
      {tags.length > 0 && (
        <p className="sound-tags" aria-label={t("Sounds")}>
          {tags.map((tag) => (
            <span key={tag} className="sound-tag">
              {tag}
            </span>
          ))}
        </p>
      )}
      <div className="library-similar-actions">
        <Button size="sm" disabled={busy || !!indexing || empty} onClick={() => void run()}>
          {busy ? t("Comparing…") : t("Find similar sounds")}
        </Button>
        {(empty || !covered) && status && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!!indexing}
            title={`Analyze the sounds in ${folderOf(path)} so they can be compared and described`}
            onClick={() => void indexFolder()}
          >
            {indexing ? t("Indexing…") : t("Index this folder")}
          </Button>
        )}
      </div>
      {indexing && <p className="count-muted" role="status">{indexing}</p>}
      {empty && !indexing && (status?.skipped ?? 0) > 0 && (
        <p className="count-muted">
          {t("No usable sounds yet:")}{" "}{status!.skipped}{" "}{t("skipped (")}
          {Object.keys(status!.skip_reasons).join(", ") || "unreadable"}).
        </p>
      )}
      {empty && !indexing && !status?.skipped && (
        <p className="count-muted">
          {t("Sounds need to be indexed once before they can be compared. Index this folder, or choose folders in System → Automation → Sample finder.")}
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {rows && rows.length === 0 && <p className="count-muted">{t("No close matches in the index.")}</p>}
      {rows && rows.length > 0 && (
        <ul className="similar-results">
          {rows.map((r) => (
            <li key={r.path}>
              <span className="similar-score">{Math.round(Math.max(0, r.score) * 100)}%</span>
              {onPick ? (
                <button type="button" className="linkish-btn" title={r.path} onClick={() => onPick(r.path)}>
                  {r.name}
                </button>
              ) : (
                <PathLink path={r.path} />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
