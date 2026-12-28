import { Fragment, useCallback, useEffect, useState } from "react";
import {
  cancelOffsite,
  checkProductUpdates,
  connectListenBrainz,
  deleteOffsiteTarget,
  disconnectScrobble,
  fetchOffsite,
  fetchOffsiteJob,
  fetchPlays,
  fetchProductUpdates,
  fetchScrobble,
  finishLastfm,
  flushScrobbles,
  runOffsite,
  saveOffsiteTarget,
  saveUpdateSchedule,
  saveUpdateSource,
  startLastfm,
  type OffsiteJob,
  type OffsiteStatus,
  type OffsiteTarget,
  type ProductUpdateRow,
  type ScrobbleStatus,
  type UpdateSource,
} from "../../api/libraryTools";
import { Badge, Button, type BadgeTone } from "../../ui";
import { count } from "../../utils/format";
import { FolderField } from "../FolderField";
import { PathLink } from "../PathLink";
import { useConfirm, WorkIssue, WorkScope } from "../ReviewWorkbench";
import { size, when, useAction, useJob } from "./shared";

// ── Listening ───────────────────────────────────────────────────────────────

export function ListeningView() {
  const [status, setStatus] = useState<ScrobbleStatus | null>(null);
  const [token, setToken] = useState("");
  const [key, setKey] = useState({ api_key: "", api_secret: "" });
  const [approveUrl, setApproveUrl] = useState<string | null>(null);
  const [order, setOrder] = useState<"recent" | "most">("recent");
  const [plays, setPlays] = useState<{ path: string; count: number; last_played: number }[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const load = useCallback(() => { void run(async () => setStatus(await fetchScrobble())); }, [run]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { fetchPlays(order).then((r) => setPlays(r.plays)).catch(() => undefined); }, [order]);
  const queued = Object.values(status?.queued ?? {}).reduce((n, q) => n + q.count, 0);

  return (
    <section className="health-view">
      <WorkScope title="Listening" detail="Your play counts, and listens sent to ListenBrainz or Last.fm. A play counts after half the track or four minutes, for tracks over 30 seconds. Listens that cannot be sent wait and go out later." />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      {status && !status.encryption && <WorkIssue message="Connecting a service needs the cryptography package, so tokens are stored encrypted." />}
      {status && (
        <div className="tools-cards">
          <div className="tools-card">
            <h4>ListenBrainz {status.services.listenbrainz && <Badge tone="success">connected</Badge>}</h4>
            {status.services.listenbrainz ? (
              <Button size="sm" variant="secondary" onClick={() => void run(async () => setStatus(await disconnectScrobble("listenbrainz")))}>Disconnect</Button>
            ) : (
              <div className="health-folder-row">
                <input className="field-input" type="password" placeholder="User token from listenbrainz.org/settings" value={token} onChange={(e) => setToken(e.target.value)} />
                <Button size="sm" variant="primary" disabled={!token || busy} onClick={() => void run(async () => { setStatus(await connectListenBrainz(token)); setToken(""); })}>Connect</Button>
              </div>
            )}
          </div>
          <div className="tools-card">
            <h4>Last.fm {status.services.lastfm && <Badge tone="success">{status.services.lastfm.user || "connected"}</Badge>}</h4>
            {status.services.lastfm ? (
              <Button size="sm" variant="secondary" onClick={() => void run(async () => setStatus(await disconnectScrobble("lastfm")))}>Disconnect</Button>
            ) : status.pending_lastfm || approveUrl ? (
              <>
                <p>Approve Audiotheca on Last.fm, then come back and finish.</p>
                <div className="health-actions">
                  {approveUrl && <a className="btn btn-secondary btn-sm" href={approveUrl} target="_blank" rel="noopener noreferrer">Open Last.fm</a>}
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(async () => { setStatus(await finishLastfm()); setApproveUrl(null); })}>Finish</Button>
                  <Button size="sm" variant="ghost" onClick={() => void run(async () => { setStatus(await disconnectScrobble("lastfm_pending")); setApproveUrl(null); })}>Cancel</Button>
                </div>
              </>
            ) : (
              <>
                <p className="tools-muted">Needs your own API account from last.fm/api (free).</p>
                <div className="form-grid">
                  <label className="form-field"><span>API key</span><input className="field-input" value={key.api_key} onChange={(e) => setKey({ ...key, api_key: e.target.value })} /></label>
                  <label className="form-field"><span>Shared secret</span><input className="field-input" type="password" value={key.api_secret} onChange={(e) => setKey({ ...key, api_secret: e.target.value })} /></label>
                </div>
                <Button size="sm" variant="primary" disabled={busy || !key.api_key || !key.api_secret} onClick={() => void run(async () => { const r = await startLastfm(key.api_key, key.api_secret); setApproveUrl(r.approve_url); window.open(r.approve_url, "_blank", "noopener"); })}>Connect</Button>
              </>
            )}
          </div>
        </div>
      )}
      {queued > 0 && (
        <div className="health-actions">
          <span>{count(queued, "listen")} waiting to be sent{Object.values(status?.queued ?? {})[0]?.last_error ? ` (${Object.values(status!.queued)[0].last_error})` : ""}.</span>
          <Button size="sm" variant="secondary" onClick={() => void run(async () => { const r = await flushScrobbles(); setMsg(Object.entries(r).map(([s, v]) => `${s}: ${v.sent ? `sent ${v.sent}` : v.error}`).join("; ")); load(); })}>Send now</Button>
        </div>
      )}
      <div className="health-actions">
        <strong>Plays</strong>
        <select className="field-input tools-export" value={order} onChange={(e) => setOrder(e.target.value as "recent" | "most")} aria-label="Order plays">
          <option value="recent">Recently played</option><option value="most">Most played</option>
        </select>
      </div>
      {plays.length ? (
        <table className="data-table tools-table">
          <thead><tr><th>File</th><th>Plays</th><th>Last played</th></tr></thead>
          <tbody>{plays.map((p) => <tr key={p.path}><td><PathLink path={p.path} /></td><td className="tools-num">{p.count}</td><td>{when(p.last_played)}</td></tr>)}</tbody>
        </table>
      ) : <p className="tools-muted">Nothing played yet.</p>}
    </section>
  );
}

// ── Offsite copies ──────────────────────────────────────────────────────────

const BLANK: Partial<OffsiteTarget> = { name: "", source: "", dest: "", mode: "copy", check: "size", keep_deleted: true, bwlimit: "", excludes: [], cron: "0 2 * * *", enabled: false, notify: true };
const STATE_TONE: Record<string, BadgeTone> = { done: "success", failed: "high", cancelled: "neutral", running: "accent", checking: "accent" };

export function OffsiteView() {
  const [status, setStatus] = useState<OffsiteStatus | null>(null);
  const [draft, setDraft] = useState<Partial<OffsiteTarget> | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const { confirm, dialog } = useConfirm();
  const load = useCallback(() => { void run(async () => setStatus(await fetchOffsite())); }, [run]);
  const { job, follow } = useJob<OffsiteJob>(fetchOffsiteJob, (j) => {
    const r = j.result ?? {};
    setMsg(j.dry_run
      ? `A run would copy ${count(r.copied ?? 0, "file")}${r.deleted ? ` and remove ${r.deleted}` : ""}.`
      : `${j.state === "done" ? "Done" : "Finished with problems"}: copied ${count(r.copied ?? 0, "file")}${r.check ? `, check ${r.check.ok ? "passed" : `found ${r.check.differences.length} difference(s)`}` : ""}${r.errors?.length ? `; ${r.errors[0]}` : ""}.`);
    load();
  });
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (status?.running[0]) follow(status.running[0]); }, [status?.running, follow]);

  async function save() {
    if (!draft) return;
    await run(async () => { await saveOffsiteTarget(draft); setDraft(null); load(); });
  }
  function runNow(target: OffsiteTarget) {
    confirm({
      title: `Copy ${target.name} now?`,
      detail: target.mode === "sync" ? `Files deleted from ${target.source} are removed at ${target.dest}${target.keep_deleted ? " (kept in a dated .audiotheca-deleted folder there)" : ""}.` : `New and changed files are copied to ${target.dest}. Nothing is deleted there.`,
      action: "Copy now",
      danger: target.mode === "sync",
      run: async () => follow(await runOffsite(target.id, false)),
    });
  }

  return (
    <section className="health-view">
      {dialog}
      <WorkScope title="Offsite copies" detail="Copy library folders to cloud storage or another server with rclone, on a schedule, and check the copy afterwards. Set up remotes with rclone config; the Docker image includes rclone." />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      {status && !status.rclone && <WorkIssue message="rclone is not installed here. Install it (rclone.org/install) or use the Docker image, which includes it." />}
      {status?.version && <p className="tools-muted">{status.version}{status.remotes ? ` · remotes: ${status.remotes.join(" ") || "none set up yet"}` : ""}</p>}
      {job && (job.state === "running" || job.state === "checking") && (
        <div className="health-actions">
          <span>{job.state === "checking" ? "Checking the copy…" : `Copying${job.progress.totalBytes ? `: ${size(job.progress.bytes ?? 0)} of ${size(job.progress.totalBytes)}` : "…"}`}</span>
          <Button size="sm" variant="secondary" onClick={() => void cancelOffsite(job.id)}>Stop</Button>
        </div>
      )}
      {status?.targets.map((t) => (
        <div key={t.id} className="tools-card">
          <h4>{t.name} {t.enabled ? <Badge tone="accent">scheduled</Badge> : <Badge tone="neutral">manual</Badge>} {t.last_run && <Badge tone={STATE_TONE[t.last_run.state] ?? "neutral"}>{t.last_run.state}</Badge>}</h4>
          <p className="tools-mono">{t.source} → {t.dest}</p>
          <p className="tools-muted">{t.mode === "sync" ? "Mirror, deletions included" : "Copy, never deletes"} · check {t.check} {t.bwlimit && `· limit ${t.bwlimit}/s`} {t.next_run && `· next ${new Date(t.next_run).toLocaleString()}`}</p>
          <div className="health-actions">
            <Button size="sm" variant="secondary" disabled={busy || !!job && job.state === "running"} onClick={() => void run(async () => follow(await runOffsite(t.id, true)))}>Dry run</Button>
            <Button size="sm" variant="primary" disabled={busy || !!job && job.state === "running"} onClick={() => runNow(t)}>Copy now</Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(t)}>Edit</Button>
            <Button size="sm" variant="ghost" onClick={() => confirm({ title: "Remove this target?", detail: "Only the setting is removed; nothing is deleted at the destination.", action: "Remove", run: async () => { await deleteOffsiteTarget(t.id); load(); } })}>Remove</Button>
          </div>
        </div>
      ))}
      {draft ? (
        <div className="tools-card">
          <FolderField label="Library folder" value={draft.source ?? ""} placeholder="Choose a folder" onChange={(v) => setDraft({ ...draft, source: v })} />
          <div className="form-grid">
            <label className="form-field"><span>Destination</span><input className="field-input tools-mono" placeholder="remote:bucket/path" value={draft.dest ?? ""} onChange={(e) => setDraft({ ...draft, dest: e.target.value })} list="offsite-remotes" /></label>
            <datalist id="offsite-remotes">{status?.remotes?.map((r) => <option key={r} value={r} />)}</datalist>
            <label className="form-field"><span>Name</span><input className="field-input" value={draft.name ?? ""} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            <label className="form-field"><span>Mode</span>
              <select className="field-input" value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as OffsiteTarget["mode"] })}>
                <option value="copy">Copy (never delete there)</option><option value="sync">Mirror (delete there too)</option>
              </select>
            </label>
            <label className="form-field"><span>Check after copying</span>
              <select className="field-input" value={draft.check} onChange={(e) => setDraft({ ...draft, check: e.target.value as OffsiteTarget["check"] })}>
                <option value="size">Sizes (fast)</option><option value="checksum">Checksums (where the remote has them)</option><option value="download">Read every file back (slow)</option><option value="none">Don't check</option>
              </select>
            </label>
            <label className="form-field"><span>Bandwidth limit</span><input className="field-input" placeholder="for example 10M" value={draft.bwlimit ?? ""} onChange={(e) => setDraft({ ...draft, bwlimit: e.target.value })} /></label>
            <label className="form-field"><span>Schedule (cron)</span><input className="field-input tools-mono" value={draft.cron ?? ""} onChange={(e) => setDraft({ ...draft, cron: e.target.value })} /></label>
          </div>
          <label className="form-field"><span>Leave out (one pattern a line)</span>
            <textarea className="field-input tools-mono" rows={2} value={(draft.excludes ?? []).join("\n")} onChange={(e) => setDraft({ ...draft, excludes: e.target.value.split("\n") })} />
          </label>
          <p>
            <label className="checkbox-label"><input type="checkbox" checked={!!draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} /> Run on the schedule</label>{" "}
            {draft.mode === "sync" && <label className="checkbox-label"><input type="checkbox" checked={draft.keep_deleted !== false} onChange={(e) => setDraft({ ...draft, keep_deleted: e.target.checked })} /> Keep deleted and replaced files in a dated folder at the destination</label>}{" "}
            <label className="checkbox-label"><input type="checkbox" checked={draft.notify !== false} onChange={(e) => setDraft({ ...draft, notify: e.target.checked })} /> Notify when a run fails</label>
          </p>
          <div className="health-actions">
            <Button variant="primary" disabled={busy || !draft.source || !draft.dest} onClick={() => void save()}>Save</Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <Button variant="secondary" disabled={!status?.rclone} onClick={() => setDraft({ ...BLANK })}>Add a target</Button>
      )}
      {status && status.runs.length > 0 && (
        <details className="tools-undo">
          <summary>Run history ({status.runs.length})</summary>
          <table className="data-table tools-table">
            <thead><tr><th>When</th><th>Target</th><th>Result</th><th>Copied</th><th>Check</th></tr></thead>
            <tbody>{status.runs.map((r, i) => (
              <tr key={i}><td>{when(r.started)}</td><td>{r.name}</td><td><Badge tone={STATE_TONE[r.state] ?? "neutral"}>{r.state}</Badge>{r.errors[0] && <span className="tools-muted"> {r.errors[0]}</span>}</td><td className="tools-num">{r.copied ?? ""}</td><td>{r.check ? (r.check.ok ? "passed" : "differences") : ""}</td></tr>
            ))}</tbody>
          </table>
        </details>
      )}
    </section>
  );
}

// ── Plugin updates ──────────────────────────────────────────────────────────

const UPDATE_TONE: Record<string, BadgeTone> = { update: "high", current: "success", unknown: "neutral", error: "medium" };
const UPDATE_LABEL: Record<string, string> = { update: "Update", current: "Up to date", unknown: "No installed version", error: "Check failed" };

function SourceEditor({ row, saved }: { row: ProductUpdateRow; saved: () => void }) {
  const [source, setSource] = useState<UpdateSource>(row.source ?? row.suggestion ?? { kind: "page", ref: "" });
  const { busy, error, run } = useAction();
  return (
    <div className="tools-card">
      {error && <WorkIssue message={error} />}
      <div className="form-grid">
        <label className="form-field"><span>Where to look</span>
          <select className="field-input" value={source.kind} onChange={(e) => setSource({ kind: e.target.value as UpdateSource["kind"], ref: "" })}>
            <option value="github">GitHub releases</option><option value="page">A web page</option><option value="feed">An RSS or Atom feed</option><option value="manual">I'll type the latest version</option>
          </select>
        </label>
        {source.kind === "manual" ? (
          <label className="form-field"><span>Latest version</span><input className="field-input" value={source.version ?? ""} onChange={(e) => setSource({ ...source, version: e.target.value })} /></label>
        ) : (
          <label className="form-field is-wide"><span>{source.kind === "github" ? "owner/repo" : "Address (https://…)"}</span><input className="field-input tools-mono" value={source.ref ?? ""} onChange={(e) => setSource({ ...source, ref: e.target.value })} /></label>
        )}
        {source.kind === "page" && (
          <label className="form-field is-wide"><span>Pattern (optional; one group around the version)</span><input className="field-input tools-mono" placeholder="Version (\d+\.\d+\.\d+)" value={source.pattern ?? ""} onChange={(e) => setSource({ ...source, pattern: e.target.value })} /></label>
        )}
      </div>
      {source.kind === "github" && <p><label className="checkbox-label"><input type="checkbox" checked={!!source.prerelease} onChange={(e) => setSource({ ...source, prerelease: e.target.checked })} /> Include pre-releases</label></p>}
      <div className="health-actions">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(async () => { await saveUpdateSource(row.key, source); await checkProductUpdates([row.key]); saved(); })}>Save and check</Button>
        {row.source && <Button size="sm" variant="ghost" onClick={() => void run(async () => { await saveUpdateSource(row.key, null); saved(); })}>Stop checking</Button>}
      </div>
    </div>
  );
}

export function UpdatesView() {
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchProductUpdates>> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [onlyTracked, setOnlyTracked] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const load = useCallback(() => { void run(async () => setData(await fetchProductUpdates())); }, [run]);
  useEffect(() => { load(); }, [load]);
  const rows = (data?.products ?? []).filter((r) => !onlyTracked || r.source);

  return (
    <section className="health-view">
      <WorkScope title="Plugin updates" detail="Tell Audiotheca where each plugin's newest version is published (GitHub releases, a download or changelog page, a feed, or by hand) and it compares that with the version you have installed, from the Plugin ledger." />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      {data && (
        <div className="health-actions">
          <Button variant="primary" disabled={busy} onClick={() => void run(async () => { const r = await checkProductUpdates(); setMsg(`Checked ${count(r.checked, "product")}: ${count(r.updates, "update")} available.`); load(); })}>Check now</Button>
          <label className="checkbox-label"><input type="checkbox" checked={data.enabled} onChange={(e) => void run(async () => { await saveUpdateSchedule(e.target.checked, data.cron); load(); })} /> Check every week</label>
          <label className="checkbox-label"><input type="checkbox" checked={onlyTracked} onChange={(e) => setOnlyTracked(e.target.checked)} /> Only products being checked</label>
          <span className="tools-muted">{data.updates ? `${count(data.updates, "update")} available.` : ""} Last checked {when(data.checked_at)}.</span>
        </div>
      )}
      {data && !data.products.length && <p className="tools-muted">The Plugin ledger is empty. Scan your plugins there first.</p>}
      {rows.length > 0 && (
        <table className="data-table tools-table">
          <thead><tr><th>Product</th><th>Installed</th><th>Latest</th><th>Status</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.key}>
                <tr>
                  <td><strong>{r.product}</strong><br /><span className="tools-muted">{r.vendor} · {r.formats.join(", ")}</span></td>
                  <td>{r.version || "—"}</td>
                  <td>{r.result?.version ? (r.result.url ? <a href={r.result.url} target="_blank" rel="noopener noreferrer">{r.result.version}</a> : r.result.version) : "—"}</td>
                  <td>{r.result ? <Badge tone={UPDATE_TONE[r.result.status]}>{UPDATE_LABEL[r.result.status]}</Badge> : r.suggestion ? <span className="tools-muted">Known source available</span> : ""}{r.result?.error && <span className="tools-muted"> {r.result.error}</span>}</td>
                  <td><Button size="sm" variant="ghost" onClick={() => setOpen(open === r.key ? null : r.key)}>{r.source ? "Edit" : "Set up"}</Button></td>
                </tr>
                {open === r.key && <tr><td colSpan={5}><SourceEditor row={r} saved={() => { setOpen(null); load(); }} /></td></tr>}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
