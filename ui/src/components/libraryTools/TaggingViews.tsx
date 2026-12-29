import { useCallback, useEffect, useMemo, useState } from "react";
import {
  analyseFile,
  applyLookup,
  applyRename,
  cancelAnalysisJob,
  describeLookupFolder,
  fetchAnalysisJob,
  fetchLookupBatches,
  fetchLookupSettings,
  fetchRenameBatches,
  fetchRenamePresets,
  importUcsCategories,
  planLookup,
  planRename,
  readUcs,
  saveLookupSettings,
  searchReleases,
  startAnalysis,
  undoLookupBatch,
  undoRenameBatch,
  type AnalysisJob,
  type LookupFolder,
  type LookupOptions,
  type LookupPlan,
  type LookupResult,
  type MusicAnalysis,
  type RenameOptions,
  type RenameRow,
  type UcsRow,
  type UndoBatch,
} from "../../api/libraryTools";
import { browseDirectory, type BrowseEntry } from "../../api/browse";
import { postJson } from "../../api/client";
import { useAccount } from "../../account/AccountContext";
import { Badge, Button, type BadgeTone } from "../../ui";
import { count } from "../../utils/format";
import { FolderField } from "../FolderField";
import { PathLink } from "../PathLink";
import { useConfirm, WorkIssue, WorkScope } from "../ReviewWorkbench";
import { baseName, clock, ScoreBar, UndoList, useAction, useJob } from "./shared";

import { t } from "../../i18n";
const FIELD_LABELS: Record<string, string> = {
  title: "Title", artist: "Artist", album: "Album", albumartist: "Album artist", tracknumber: "Track", discnumber: "Disc",
  date: "Date", originaldate: "Original date", genre: "Genre", label: "Label", catalognumber: "Catalog no.",
  barcode: "Barcode", isrc: "ISRC", media: "Media", musicbrainz_trackid: "MusicBrainz recording",
  musicbrainz_albumid: "MusicBrainz release", musicbrainz_artistid: "MusicBrainz artist",
  musicbrainz_albumartistid: "MusicBrainz album artist", musicbrainz_releasegroupid: "MusicBrainz release group",
  discogs_release_id: "Discogs release",
};

// ── Album lookup ────────────────────────────────────────────────────────────

export function LookupView() {
  const { state } = useAccount();
  const admin = !state.accounts_enabled || state.user?.role === "admin";
  const [folder, setFolder] = useState("");
  const [info, setInfo] = useState<LookupFolder | null>(null);
  const [query, setQuery] = useState({ artist: "", album: "", barcode: "", catno: "" });
  const [sources, setSources] = useState<string[]>(["musicbrainz"]);
  const [discogs, setDiscogs] = useState<{ discogs: boolean; discogs_from_env: boolean } | null>(null);
  const [token, setToken] = useState("");
  const [results, setResults] = useState<LookupResult[]>([]);
  const [searchErrors, setSearchErrors] = useState<Record<string, string>>({});
  const [chosen, setChosen] = useState<LookupResult | null>(null);
  const [plan, setPlan] = useState<LookupPlan | null>(null);
  const [cover, setCover] = useState<LookupOptions["cover"]>("embed");
  const [keepExisting, setKeepExisting] = useState(false);
  const [skipFields, setSkipFields] = useState<Set<string>>(new Set());
  const [skipFiles, setSkipFiles] = useState<Set<string>>(new Set());
  const [pairs, setPairs] = useState<Record<string, number>>({});
  const [batches, setBatches] = useState<UndoBatch[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const { confirm, dialog } = useConfirm();

  const reload = useCallback(() => { fetchLookupBatches().then((r) => setBatches(r.batches)).catch(() => undefined); }, []);
  useEffect(() => {
    reload();
    fetchLookupSettings().then(setDiscogs).catch(() => undefined);
  }, [reload]);

  async function readFolder(path: string) {
    setFolder(path);
    setPlan(null);
    setResults([]);
    if (!path) { setInfo(null); return; }
    const found = await run(() => describeLookupFolder(path));
    if (found) {
      setInfo(found);
      setQuery((q) => ({ ...q, artist: found.artist, album: found.album }));
    }
  }

  async function search(fingerprint?: string) {
    const found = await run(() => searchReleases({ ...query, sources, fingerprint_path: fingerprint }));
    if (found) {
      setResults(found.results);
      setSearchErrors(found.errors);
    }
  }

  const options = useCallback((release: LookupResult): LookupOptions => ({
    folder, source: release.source, release_id: release.id, cover, keep_existing: keepExisting, pairs,
    fields: plan ? plan.fields.filter((f) => !skipFields.has(f)) : undefined, skip_paths: [...skipFiles],
  }), [folder, cover, keepExisting, pairs, plan, skipFields, skipFiles]);

  async function review(release: LookupResult, extra: Partial<LookupOptions> = {}) {
    setChosen(release);
    const planned = await run(() => planLookup({ ...options(release), ...extra }));
    if (planned) setPlan(planned);
  }

  const changed = plan?.rows.filter((r) => !skipFiles.has(r.path) && Object.keys(r.changes).some((f) => !skipFields.has(f))) ?? [];
  const weak = plan?.rows.filter((r) => r.track && r.score < 0.6) ?? [];
  const allFields = useMemo(() => [...new Set(plan?.rows.flatMap((r) => Object.keys(r.changes)) ?? [])], [plan]);

  function write() {
    if (!chosen) return;
    confirm({
      title: "Write these tags?",
      detail: `${count(changed.length, "file")} get new tags${cover !== "none" && plan?.release.cover ? " and the cover" : ""}. The audio is not changed, and you can undo this below.`,
      action: "Write tags",
      danger: true,
      run: async () => {
        const result = await applyLookup(options(chosen));
        setMsg(`Tagged ${count(result.written, "file")}.${result.cover_file ? ` Saved ${baseName(result.cover_file)}.` : ""}${result.cover_error ? ` Cover: ${result.cover_error}` : ""}${result.failed.length ? ` ${result.failed.length} failed: ${result.failed[0].error}` : ""}`);
        reload();
        await review(chosen);
      },
    });
  }

  return (
    <section className="health-view">
      {dialog}
      <WorkScope title={t("Album lookup")} detail={t("Find an album on MusicBrainz or Discogs from the folder's tags or name, a barcode, a catalog number or a fingerprint of one track. Review every tag that would change, then write them with the cover. Every write can be undone.")} />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      <div className="health-controls">
        <FolderField label={t("Album folder")} value={folder} placeholder={t("Choose an album folder")} onChange={setFolder} onPick={(v) => void readFolder(v)} />
        {info && <p className="tools-muted">{count(info.files.length, "audio file")}{" "}{t("in this folder.")}</p>}
        <div className="form-grid">
          <label className="form-field"><span>{t("Artist")}</span><input className="field-input" value={query.artist} onChange={(e) => setQuery({ ...query, artist: e.target.value })} /></label>
          <label className="form-field"><span>{t("Album")}</span><input className="field-input" value={query.album} onChange={(e) => setQuery({ ...query, album: e.target.value })} /></label>
          <label className="form-field"><span>{t("Barcode")}</span><input className="field-input" value={query.barcode} onChange={(e) => setQuery({ ...query, barcode: e.target.value })} /></label>
          <label className="form-field"><span>{t("Catalog number")}</span><input className="field-input" value={query.catno} onChange={(e) => setQuery({ ...query, catno: e.target.value })} /></label>
        </div>
        <p>
          {(["musicbrainz", "discogs"] as const).map((s) => (
            <label key={s} className="checkbox-label">
              <input type="checkbox" checked={sources.includes(s)}
                onChange={(e) => setSources(e.target.checked ? [...sources, s] : sources.filter((x) => x !== s))} />{" "}
              {s === "musicbrainz" ? t("MusicBrainz") : t("Discogs")}
            </label>
          ))}
        </p>
        {sources.includes("discogs") && discogs && !discogs.discogs && (
          admin ? (
            <div className="health-folder-row">
              <input className="field-input" type="password" placeholder={t("Discogs personal access token (discogs.com/settings/developers)")} value={token} onChange={(e) => setToken(e.target.value)} />
              <Button size="sm" variant="secondary" disabled={!token} onClick={() => void run(async () => { setDiscogs({ ...(await saveLookupSettings(token)), discogs_from_env: false }); setToken(""); })}>{t("Save token")}</Button>
            </div>
          ) : <p className="tools-muted">{t("Searching Discogs needs a token, which an admin adds here.")}</p>
        )}
        <div className="health-actions">
          <Button variant="primary" disabled={busy || (!query.album && !query.artist && !query.barcode && !query.catno)} onClick={() => void search()}>{t("Search")}</Button>
          {info?.files[0] && <Button variant="secondary" disabled={busy} onClick={() => void search(info.files[0].path)}>{t("Identify by fingerprint")}</Button>}
        </div>
      </div>
      {Object.entries(searchErrors).map(([s, e]) => <WorkIssue key={s} message={`${s === "discogs" ? "Discogs" : "MusicBrainz"}: ${e}`} />)}
      {results.length > 0 && (
        <table className="data-table tools-table">
          <thead><tr><th>{t("Release")}</th><th>{t("Date")}</th><th>{t("Country")}</th><th>{t("Format")}</th><th>{t("Label / cat. no.")}</th><th>{t("Tracks")}</th><th /></tr></thead>
          <tbody>
            {results.map((r) => (
              <tr key={`${r.source}:${r.id}`} className={chosen?.id === r.id ? "is-selected" : undefined}>
                <td><strong>{r.title}</strong><br /><span className="tools-muted">{r.artist} · {r.source === "musicbrainz" ? t("MusicBrainz") : t("Discogs")}{r.score !== undefined ? ` · match ${r.score}` : ""}</span></td>
                <td>{r.date}</td><td>{r.country}</td><td>{r.format}</td><td>{[r.label, r.catno].filter(Boolean).join(" · ")}</td><td>{r.tracks ?? ""}</td>
                <td><Button size="sm" variant="secondary" disabled={!folder || busy} onClick={() => void review(r)}>{t("Review")}</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {plan && chosen && (
        <div className="tools-card">
          <h4>{plan.release.albumartist} – {plan.release.album} {plan.release.date && <span className="tools-muted">({plan.release.date})</span>}</h4>
          <div className="form-grid">
            <label className="form-field">
              <span>{t("Cover")}</span>
              <select className="field-input" value={cover} onChange={(e) => setCover(e.target.value as LookupOptions["cover"])}>
                <option value="embed">{t("Embed in each file")}</option>
                <option value="file">{t("Save as cover.jpg")}</option>
                <option value="both">{t("Both")}</option>
                <option value="none">{t("Leave the cover")}</option>
              </select>
            </label>
          </div>
          {!plan.release.cover && <p className="tools-muted">{t("This release has no cover art online.")}</p>}
          <p><label className="checkbox-label"><input type="checkbox" checked={keepExisting} onChange={(e) => { setKeepExisting(e.target.checked); void review(chosen, { keep_existing: e.target.checked }); }} />{" "}{t("Keep tags the files already have, only fill empty ones")}</label></p>
          {allFields.length > 0 && (
            <fieldset className="health-checks">
              <legend>{t("Tags to write")}</legend>
              {allFields.map((f) => (
                <label key={f} className="checkbox-label">
                  <input type="checkbox" checked={!skipFields.has(f)} onChange={(e) => {
                    const next = new Set(skipFields);
                    if (e.target.checked) next.delete(f); else next.add(f);
                    setSkipFields(next);
                  }} /> {FIELD_LABELS[f] ?? f}
                </label>
              ))}
            </fieldset>
          )}
          {weak.length > 0 && <WorkIssue message={`${count(weak.length, "file")} match weakly. Check the pairing, or pick the right track for each.`} />}
          {plan.unmatched_tracks.length > 0 && <p className="tools-muted">{count(plan.unmatched_tracks.length, "track")}{" "}{t("on the release have no file here.")}</p>}
          <table className="data-table tools-table">
            <thead><tr><th /><th>{t("File")}</th><th>{t("Track")}</th><th>{t("Match")}</th><th>{t("Changes")}</th></tr></thead>
            <tbody>
              {plan.rows.map((row) => (
                <tr key={row.path}>
                  <td><input type="checkbox" aria-label={`Write ${row.name}`} checked={!skipFiles.has(row.path)} onChange={(e) => {
                    const next = new Set(skipFiles);
                    if (e.target.checked) next.delete(row.path); else next.add(row.path);
                    setSkipFiles(next);
                  }} /></td>
                  <td>{row.name}</td>
                  <td>
                    <select className="field-input" aria-label={`Track for ${row.name}`} value={row.track ? plan.tracks.findIndex((t) => t.disc === row.track?.disc && t.number === row.track?.number) : -1}
                      onChange={(e) => { const next = { ...pairs, [row.path]: Number(e.target.value) }; setPairs(next); void review(chosen, { pairs: next }); }}>
                      <option value={-1}>{t("No track")}</option>
                      {plan.tracks.map((t, i) => <option key={i} value={i}>{t.discs && t.discs > 1 ? `${t.disc}-` : ""}{t.number}. {t.title}</option>)}
                    </select>
                  </td>
                  <td><Badge tone={(row.score >= 0.8 ? "success" : row.score >= 0.6 ? "medium" : "high") as BadgeTone}>{Math.round(row.score * 100)}%</Badge> <span className="tools-muted">by {row.by}{row.length_gap ? `, ${row.length_gap}s off` : ""}</span></td>
                  <td className="tools-changes">
                    {Object.entries(row.changes).filter(([f]) => !skipFields.has(f)).map(([f, c]) => (
                      <div key={f}><span className="tools-muted">{FIELD_LABELS[f] ?? f}:</span> {c.from.length ? <del>{c.from.join("; ")}</del> : null} <ins>{c.to.join("; ")}</ins></div>
                    ))}
                    {!Object.keys(row.changes).length && <span className="tools-muted">{t("No changes")}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="health-actions">
            <Button variant="primary" disabled={busy || !changed.length} onClick={write}>{t("Write tags (")}{changed.length})</Button>
          </div>
        </div>
      )}
      <UndoList batches={batches} undo={async (b) => { const r = await undoLookupBatch(b); setMsg(`Restored ${count(r.restored, "file")}${r.conflicts.length ? `; ${r.conflicts.length} left as they are because they changed since` : ""}.`); reload(); }} />
    </section>
  );
}

// ── Rename by tags ──────────────────────────────────────────────────────────

const RENAME_TONE: Record<RenameRow["status"], BadgeTone> = { ok: "success", same: "neutral", missing: "medium", collision: "high", exists: "high" };
const RENAME_LABEL: Record<RenameRow["status"], string> = { ok: "Rename", same: "Already named", missing: "Missing tags", collision: "Two files, one name", exists: "Name taken" };

export function RenameView() {
  const [folder, setFolder] = useState("");
  const [destination, setDestination] = useState("");
  const [template, setTemplate] = useState("{albumartist}/{album}[ ({year})]/[{disc}-]{track} {title}");
  const [presets, setPresets] = useState<{ label: string; template: string }[]>([]);
  const [fields, setFields] = useState<string[]>([]);
  const [opts, setOpts] = useState<Pick<RenameOptions, "recursive" | "analyse" | "spaces" | "case">>({ recursive: true, analyse: false, spaces: " ", case: "keep" });
  const [plan, setPlan] = useState<{ rows: RenameRow[]; summary: Record<string, number>; total: number; needs_analysis: boolean } | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [batches, setBatches] = useState<UndoBatch[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const { confirm, dialog } = useConfirm();

  const reload = useCallback(() => { fetchRenameBatches().then((r) => setBatches(r.batches)).catch(() => undefined); }, []);
  useEffect(() => {
    reload();
    fetchRenamePresets().then((r) => { setPresets(r.presets); setFields(r.fields); }).catch(() => undefined);
  }, [reload]);

  const body = (): RenameOptions => ({ paths: [folder], template, destination: destination || undefined, ...opts, skip_paths: [...skip] });
  async function preview() {
    const planned = await run(() => planRename(body()));
    if (planned) setPlan(planned);
  }
  const ready = plan?.rows.filter((r) => r.status === "ok" && !skip.has(r.path)).length ?? 0;

  function apply() {
    confirm({
      title: "Rename these files?",
      detail: `${count(ready, "file")} move to their new names, with sidecar files that share their name. You can undo this below.`,
      action: "Rename",
      danger: true,
      run: async () => {
        const result = await applyRename(body());
        setMsg(`Renamed ${count(result.moved, "file")}${result.failed.length ? `; ${result.failed.length} failed: ${result.failed[0].error}` : ""}.`);
        reload();
        await preview();
      },
    });
  }

  return (
    <section className="health-view">
      {dialog}
      <WorkScope title={t("Rename from tags")} detail={t("Name and file audio from its tags, or stamp tempo and key into sample names. Text in [square brackets] is left out when a field in it is empty. Preview first; every rename can be undone.")} />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      <div className="health-controls">
        <FolderField label={t("Files to rename")} value={folder} placeholder={t("Choose a folder")} onChange={(v) => { setFolder(v); setPlan(null); }} />
        <FolderField label={t("Move into (optional)")} value={destination} placeholder={t("Rename in place")} onChange={(v) => { setDestination(v); setPlan(null); }} />
        <label className="form-field">
          <span>{t("Preset")}</span>
          <select className="field-input" value="" onChange={(e) => { if (e.target.value) { setTemplate(e.target.value); setPlan(null); } }}>
            <option value="">{t("Choose a preset…")}</option>
            {presets.map((p) => <option key={p.template} value={p.template}>{p.label}</option>)}
          </select>
        </label>
        <label className="form-field">
          <span>{t("Template")}</span>
          <input className="field-input tools-mono" value={template} onChange={(e) => { setTemplate(e.target.value); setPlan(null); }} />
        </label>
        <p className="tools-muted">{t("Fields:")}{" "}{fields.map((f) => <button key={f} type="button" className="tools-token" onClick={() => setTemplate((t) => `${t}{${f}}`)}>{`{${f}}`}</button>)}</p>
        <div className="form-grid">
          <label className="form-field">
            <span>{t("Spaces")}</span>
            <select className="field-input" value={opts.spaces} onChange={(e) => setOpts({ ...opts, spaces: e.target.value as RenameOptions["spaces"] })}>
              <option value=" ">{t("Keep spaces")}</option><option value="_">{t("Use _")}</option><option value="-">{t("Use -")}</option><option value="">{t("Remove")}</option>
            </select>
          </label>
          <label className="form-field">
            <span>{t("Letter case")}</span>
            <select className="field-input" value={opts.case} onChange={(e) => setOpts({ ...opts, case: e.target.value as RenameOptions["case"] })}>
              <option value="keep">{t("As tagged")}</option><option value="lower">{t("lower case")}</option><option value="title">{t("Title Case")}</option>
            </select>
          </label>
        </div>
        <p>
          <label className="checkbox-label"><input type="checkbox" checked={opts.recursive} onChange={(e) => setOpts({ ...opts, recursive: e.target.checked })} />{" "}{t("Include subfolders")}</label>{" "}
          <label className="checkbox-label"><input type="checkbox" checked={opts.analyse} onChange={(e) => setOpts({ ...opts, analyse: e.target.checked })} />{" "}{t("Detect tempo, key and loop or one-shot when the file has no tags for them (slower)")}</label>
        </p>
        <div className="health-actions">
          <Button variant="secondary" disabled={busy || !folder || !template} onClick={() => void preview()}>{busy ? t("Working…") : t("Preview")}</Button>
          <Button variant="primary" disabled={busy || !ready} onClick={apply}>{t("Rename (")}{ready})</Button>
        </div>
      </div>
      {plan && (
        <>
          <div className="health-stats">
            {Object.entries(plan.summary).map(([k, v]) => <span key={k}><strong>{v.toLocaleString()}</strong> {RENAME_LABEL[k as RenameRow["status"]] ?? k}</span>)}
            {plan.total > plan.rows.length && <span>{t("Showing the first")}{" "}{plan.rows.length.toLocaleString()}</span>}
          </div>
          {plan.needs_analysis && !opts.analyse && <p className="tools-muted">{t("The template uses tempo, key or kind. Files not analyzed yet leave those fields empty; tick detection above to fill them.")}</p>}
          <table className="data-table tools-table">
            <thead><tr><th /><th>{t("Now")}</th><th>{t("After")}</th><th>{t("Status")}</th></tr></thead>
            <tbody>
              {plan.rows.map((r) => (
                <tr key={r.path}>
                  <td>{r.status === "ok" && <input type="checkbox" aria-label={`Rename ${baseName(r.path)}`} checked={!skip.has(r.path)} onChange={(e) => { const next = new Set(skip); if (e.target.checked) next.delete(r.path); else next.add(r.path); setSkip(next); }} />}</td>
                  <td><PathLink path={r.path} /></td>
                  <td className="tools-mono">{r.target === r.path ? "—" : (destination ? r.target.replace(destination, "…") : baseName(r.target))}</td>
                  <td><Badge tone={RENAME_TONE[r.status]}>{RENAME_LABEL[r.status]}</Badge>{r.missing && <span className="tools-muted"> {r.missing.join(", ")}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <UndoList batches={batches} undo={async (b) => { const r = await undoRenameBatch(b); setMsg(`Moved ${count(r.restored, "file")} back${r.conflicts.length ? `; ${r.conflicts.length} left because they moved since` : ""}.`); reload(); }} />
    </section>
  );
}

// ── Music analysis ──────────────────────────────────────────────────────────

const PRESENCE_LABEL: Record<string, string> = { drums: "Drums", bass: "Bass", vocals: "Vocals", sustained: "Pads and held notes", other: "Other" };

/** Key, tempo, chords, sections, what plays and mood for one file. Used in this panel and in the Library inspector. */
export function MusicAnalysisCard({ path, auto = false }: { path: string; auto?: boolean }) {
  const [result, setResult] = useState<MusicAnalysis | null>(null);
  const { busy, error, run } = useAction();
  const load = useCallback((refresh = false) => { void run(async () => setResult(await analyseFile(path, refresh))); }, [path, run]);
  useEffect(() => { setResult(null); if (auto) load(); }, [path, auto, load]);
  if (!result) {
    return (
      <div className="tools-analysis">
        {error && <WorkIssue message={error} />}
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => load()}>{busy ? t("Listening…") : t("Find key, chords and sections")}</Button>
      </div>
    );
  }
  if (result.error) return <p className="tools-muted">{result.error}</p>;
  const d = result.description;
  return (
    <div className="tools-analysis">
      <div className="health-stats">
        <span>{t("Tempo")}{" "}<strong>{result.tempo.bpm ? `${result.tempo.bpm} BPM` : "none"}</strong>{result.tempo.bars ? ` (${result.tempo.bars} bars)` : ""}</span>
        <span>{t("Key")}{" "}<strong>{result.key.key ?? "none"}</strong>{result.key.camelot ? ` · ${result.key.camelot}` : ""}{result.key.alternative ? ` or ${result.key.alternative}` : ""}</span>
        <span>{t("Kind")}{" "}<strong>{result.kind.kind ?? "—"}</strong></span>
        {result.analysed_s && result.analysed_s < result.duration_s && <span>{t("First")}{" "}{clock(result.analysed_s)} analyzed</span>}
      </div>
      {result.kind.why && <p className="tools-muted">{result.kind.why}.</p>}
      {result.sections && result.sections.length > 1 && (
        <div className="tools-sections" aria-label={t("Sections")}>
          {result.sections.map((s, i) => (
            <span key={i} className={`tools-section tools-section-${s.label.charCodeAt(0) % 6}`} style={{ flexGrow: s.end - s.start }} title={`${s.label}: ${clock(s.start)}–${clock(s.end)}`}>{s.label}</span>
          ))}
        </div>
      )}
      {result.chords && result.chords.length > 0 && (
        <details>
          <summary>{t("Chords (")}{result.chords.filter((c) => c.chord !== "N").length})</summary>
          <p className="tools-chords">{result.chords.map((c, i) => <span key={i} title={clock(c.start)}>{c.chord === "N" ? "·" : c.chord}</span>)}</p>
        </details>
      )}
      {result.presence && (
        <div className="tools-presence">
          {Object.entries(result.presence).map(([k, v]) => <ScoreBar key={k} label={PRESENCE_LABEL[k] ?? k} value={v} />)}
          <p className="tools-muted">{result.presence_source === "stems" ? t("From this song's separated stems.") : result.presence_source === "extension" ? t("From the installed analysis extension.") : t("A guess from the spectrum; separate stems for a sure answer.")}</p>
        </div>
      )}
      {d && <p>{t("Feels")}{" "}<strong>{d.mood.join(", ")}</strong>{" "}{t("· energy")}{" "}{Math.round(d.energy * 100)}{t("% · brightness")}{" "}{Math.round(d.brightness * 100)}{t("% · danceability")}{" "}{Math.round(d.danceability * 100)}%</p>}
      {result.genre && <p>{t("Genre:")}{" "}{result.genre.map((g) => `${g.label} ${Math.round(g.score * 100)}%`).join(", ")}</p>}
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => load(true)}>{t("Analyze again")}</Button>
    </div>
  );
}

export function AnalysisView() {
  const [folder, setFolder] = useState("");
  const [file, setFile] = useState("");
  const [writeTags, setWriteTags] = useState(false);
  const { busy, error, run } = useAction();
  const { job, follow } = useJob<AnalysisJob>(fetchAnalysisJob);
  const { confirm, dialog } = useConfirm();
  const running = job?.state === "running";

  function start() {
    const go = async () => { const started = await run(() => startAnalysis([folder], writeTags)); if (started) follow(started); };
    if (!writeTags) { void go(); return; }
    confirm({ title: "Write tempo and key tags?", detail: "Files that have no BPM or key tag get one from the analysis. Existing tags are left alone.", action: "Analyze and tag", danger: true, run: go });
  }

  return (
    <section className="health-view">
      {dialog}
      <WorkScope title={t("Tempo and key")} detail={t("Tempo (snapped to whole bars for loops), key with Camelot number, chords per beat, sections and which repeat, loop or one-shot, what plays (drums, bass, vocals) and a mood description. Results are saved, so rename templates and the Library can use them.")} />
      {error && <WorkIssue message={error} />}
      <div className="health-controls">
        <FolderField label={t("Folder to analyze")} value={folder} placeholder={t("Choose a folder")} onChange={setFolder} />
        <p><label className="checkbox-label"><input type="checkbox" checked={writeTags} onChange={(e) => setWriteTags(e.target.checked)} />{" "}{t("Write BPM and key tags where files have none")}</label></p>
        <div className="health-actions">
          <Button variant="primary" disabled={busy || running || !folder} onClick={start}>{t("Analyze folder")}</Button>
          {running && job && <Button variant="secondary" onClick={() => void cancelAnalysisJob(job.id)}>{t("Stop")}</Button>}
        </div>
        {job && (
          <>
            <progress className="health-progress" max={job.total || 1} value={job.done} />
            <p className="tools-muted">{job.done.toLocaleString()} of {job.total.toLocaleString()} analyzed{job.tagged ? `, ${job.tagged.toLocaleString()} tagged` : ""}{job.failed ? `, ${job.failed} could not be read` : ""}{job.state !== "running" ? ` (${job.state})` : ""}.</p>
          </>
        )}
      </div>
      <div className="health-controls">
        <label className="form-field"><span>{t("One file")}</span><input className="field-input" value={file} placeholder={t("Paste a file path, or pick a sound in the Library")} onChange={(e) => setFile(e.target.value)} /></label>
        {file && <MusicAnalysisCard key={file} path={file} />}
      </div>
    </section>
  );
}

// ── UCS batch editor ────────────────────────────────────────────────────────

const UCS_COLUMNS: { key: keyof UcsRow; label: string; wide?: boolean }[] = [
  { key: "cat_id", label: "CatID" }, { key: "fx_name", label: "FX name", wide: true }, { key: "creator_id", label: "Creator" },
  { key: "source_id", label: "Source" }, { key: "user_data", label: "User data" }, { key: "description", label: "Description", wide: true },
  { key: "keywords", label: "Keywords", wide: true }, { key: "designer", label: "Designer" }, { key: "library", label: "Library" },
  { key: "microphone", label: "Microphone" }, { key: "location", label: "Location" },
];

export function UcsView() {
  const { state } = useAccount();
  const admin = !state.accounts_enabled || state.user?.role === "admin";
  const [folder, setFolder] = useState("");
  const [rows, setRows] = useState<UcsRow[]>([]);
  const [loaded, setLoaded] = useState(0);
  const [fill, setFill] = useState({ creator_id: "", source_id: "" });
  const [rename, setRename] = useState(true);
  const [metadata, setMetadata] = useState(true);
  const [preview, setPreview] = useState<Record<string, { new_name: string; error: string }>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const { confirm, dialog } = useConfirm();

  async function load() {
    const entries: BrowseEntry[] = [];
    let cursor = "";
    do {
      const page = await run(() => browseDirectory(folder, cursor));
      if (!page) return;
      entries.push(...page.entries);
      cursor = page.next_cursor ?? "";
    } while (cursor && entries.length < 5000);
    const paths = entries.filter((e) => !e.is_dir && /\.(wav|bwf|flac|aif|aiff|mp3|ogg)$/i.test(e.name)).map((e) => e.path).slice(0, 2000);
    if (!paths.length) { setRows([]); return; }
    const read = await run(() => readUcs(paths, folder));
    if (read) { setRows(read.rows); setLoaded(read.categories_loaded); setPreview({}); }
  }

  const edit = (i: number, key: keyof UcsRow, value: string) => setRows((r) => r.map((row, j) => (j === i ? { ...row, [key]: value } : row)));
  const body = () => ({
    paths: rows.map((r) => r.path),
    cat_id: "", creator_id: fill.creator_id, source_id: fill.source_id,
    rows: Object.fromEntries(rows.map((r) => [r.path, Object.fromEntries(UCS_COLUMNS.map((c) => [c.key, String(r[c.key] ?? "")]))])),
  });

  async function check() {
    const planned = await run(() => postJson<{ rows: { path: string; new_name: string; error: string }[] }>("/ucs/plan", body()));
    if (planned) setPreview(Object.fromEntries(planned.rows.map((r) => [r.path, r])));
  }

  function apply() {
    confirm({
      title: "Apply UCS names and metadata?",
      detail: `${count(rows.length, "file")}: ${[rename && "renamed", metadata && "iXML metadata written to WAV files (each file is backed up first)"].filter(Boolean).join(", ")}. Renames can be undone from the audit log, metadata from the UCS batches list.`,
      action: "Apply",
      danger: true,
      run: async () => {
        const result = await postJson<{ rename?: { renamed: number; failed: number }; metadata?: { written: number; failed: number } }>("/ucs/apply", { ...body(), rename, metadata, confirm_live: true });
        setMsg([result.rename && `Renamed ${result.rename.renamed}`, result.metadata && `wrote metadata to ${result.metadata.written}`].filter(Boolean).join(", ") + ".");
      },
    });
  }

  async function loadCategories(fileList: FileList | null) {
    const csv = await fileList?.[0]?.text();
    if (csv) await run(async () => { const r = await importUcsCategories(csv); setLoaded(r.categories); setMsg(`Loaded ${r.categories} UCS categories.`); });
  }

  return (
    <section className="health-view">
      {dialog}
      <WorkScope title={t("UCS editor")} detail={t("Edit CatID, FX name, creator, source and descriptive metadata per file in one grid, with category suggestions learnt from files already named the UCS way. Renames and iXML metadata are written together, and both can be undone.")} />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      <div className="health-controls">
        <FolderField label={t("Sound effects folder")} value={folder} placeholder={t("Choose a folder")} onChange={setFolder} />
        <div className="form-grid">
          <label className="form-field"><span>{t("Creator ID for every file")}</span><input className="field-input" value={fill.creator_id} onChange={(e) => setFill({ ...fill, creator_id: e.target.value })} /></label>
          <label className="form-field"><span>{t("Source ID for every file")}</span><input className="field-input" value={fill.source_id} onChange={(e) => setFill({ ...fill, source_id: e.target.value })} /></label>
        </div>
        <p className="tools-muted">
          {loaded ? `${loaded} UCS categories loaded for suggestions.` : t("Load the official UCS category list (its CSV export) for better suggestions.")}{" "}
          {admin && <label className="tools-file">{t("Load list…")}{" "}<input type="file" accept=".csv,text/csv" onChange={(e) => void loadCategories(e.target.files)} /></label>}
        </p>
        <div className="health-actions">
          <Button variant="secondary" disabled={busy || !folder} onClick={() => void load()}>{t("Load files")}</Button>
          <Button variant="secondary" disabled={busy || !rows.length} onClick={() => void check()}>{t("Preview names")}</Button>
          <label className="checkbox-label"><input type="checkbox" checked={rename} onChange={(e) => setRename(e.target.checked)} />{" "}{t("Rename")}</label>
          <label className="checkbox-label"><input type="checkbox" checked={metadata} onChange={(e) => setMetadata(e.target.checked)} />{" "}{t("Write iXML")}</label>
          <Button variant="primary" disabled={busy || !rows.length || (!rename && !metadata)} onClick={apply}>{t("Apply")}</Button>
        </div>
      </div>
      {rows.length > 0 && (
        <div className="tools-grid-wrap">
          <table className="data-table tools-table tools-grid">
            <thead><tr><th>{t("File")}</th>{UCS_COLUMNS.map((c) => <th key={c.key}>{c.label}</th>)}<th>{t("New name")}</th></tr></thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={row.path}>
                  <td title={row.path}>{row.name}</td>
                  {UCS_COLUMNS.map((c) => (
                    <td key={c.key} className={c.wide ? "is-wide" : undefined}>
                      <input className="field-input" aria-label={`${c.label} for ${row.name}`} value={String(row[c.key] ?? "")} list={c.key === "cat_id" ? `ucs-${i}` : undefined} onChange={(e) => edit(i, c.key, e.target.value)} />
                      {c.key === "cat_id" && row.suggestions && (
                        <datalist id={`ucs-${i}`}>{row.suggestions.map((s) => <option key={s.cat_id} value={s.cat_id}>{s.label}</option>)}</datalist>
                      )}
                      {c.key === "cat_id" && !row.cat_id && row.suggestions?.[0] && (
                        <button type="button" className="tools-token" onClick={() => edit(i, "cat_id", row.suggestions![0].cat_id)}>{row.suggestions[0].cat_id}?</button>
                      )}
                    </td>
                  ))}
                  <td className="tools-mono">{preview[row.path]?.error ? <span className="tools-error">{preview[row.path].error}</span> : preview[row.path]?.new_name ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
