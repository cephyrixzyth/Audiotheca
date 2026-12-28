import { useCallback, useEffect, useState } from "react";
import {
  addNotifyTarget,
  addReleaseFeed,
  applyImport,
  applyUcs,
  checkReleaseFeeds,
  createSchedule,
  deleteBackup,
  deleteNotifyTarget,
  deleteReleaseFeed,
  deleteSchedule,
  downloadBackup,
  errorText,
  fetchBackups,
  fetchExtensions,
  fetchImport,
  fetchNamingTemplate,
  fetchNotifications,
  fetchReleases,
  fetchSchedules,
  fetchUcsBatches,
  markReleaseEntry,
  planUcs,
  previewCron,
  previewNamingTemplate,
  runBackupNow,
  verifyBackup,
  runImportAuto,
  runScheduleNow,
  saveBackupSettings,
  saveImportSettings,
  saveNamingTemplate,
  saveNotificationSettings,
  testNotifications,
  undoUcsBatch,
  updateNotifyTarget,
  updateSchedule,
  type BackupStatus,
  type ImportAutoRun,
  type ImportProposal,
  type NamingConfig,
  type NamingPreview,
  type NotificationConfig,
  type Schedule,
  type UcsPlanRow,
} from "../api/features";
import { useAccount } from "../account/AccountContext";
import { Button, Tabs } from "../ui";
import { count } from "../utils/format";
import { useReviewDecision, WorkIssue, WorkScope } from "./ReviewWorkbench";
import { describeAutoRun, describeInterval } from "../utils/importAuto";
import { NoctifluxView } from "./NoctifluxPanel";
import { PathLink } from "./PathLink";
import { SampleFinderView } from "./SampleFinder";
import { SharedCatalogView } from "./SharedCatalog";
import "./BackupsView.css";

interface Props {
  stamp?: string;
}

export function AutomationPanel({ stamp }: Props) {
  const [view, setView] = useState("schedules");
  const { state } = useAccount();
  // Backups hold password hashes and keys, so only admins see them (the server checks too).
  const admin = !state.accounts_enabled || state.user?.role === "admin";
  return (
    <div className="review-workspace">
      <Tabs
        value={view}
        onValueChange={setView}
        aria-label="Automation views"
        items={[
          { value: "schedules", label: "Scheduled scans" },
          ...(admin ? [{ value: "backups", label: "Backups" }] : []),
          { value: "notifications", label: "Notifications" },
          { value: "import", label: "Import" },
          { value: "naming", label: "Naming template" },
          { value: "releases", label: "Wanted list" },
          { value: "ucs", label: "UCS rename" },
          { value: "samples", label: "Sample finder" },
          { value: "catalog", label: "Shared catalog" },
          { value: "extensions", label: "Extensions" },
          { value: "noctiflux", label: "Noctiflux" },
        ]}
      />
      {view === "schedules" && <SchedulesView />}
      {view === "backups" && admin && <BackupsView />}
      {view === "notifications" && <NotificationsView />}
      {view === "import" && <ImportView />}
      {view === "naming" && <NamingView stamp={stamp} />}
      {view === "releases" && <ReleasesView />}
      {view === "ucs" && <UcsView />}
      {view === "samples" && <SampleFinderView />}
      {view === "catalog" && <SharedCatalogView />}
      {view === "noctiflux" && <NoctifluxView />}
      {view === "extensions" && <ExtensionsView />}
    </div>
  );
}

function when(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

// ── Scheduled scans ──────────────────────────────────────────────────────────

function SchedulesView() {
  const [data, setData] = useState<{ enabled: boolean; schedules: Schedule[]; aliases: string[] } | null>(null);
  const [name, setName] = useState("Nightly dry run");
  const [cron, setCron] = useState("@nightly");
  const [root, setRoot] = useState("");
  const [preview, setPreview] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const reload = useCallback(() => {
    fetchSchedules()
      .then(setData)
      .catch((err) => setError(errorText(err)));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    // An answer for text typed earlier must not replace the one for the current text.
    let current = true;
    const handle = window.setTimeout(() => {
      previewCron(cron)
        .then((r) => { if (current) setPreview(r.next_runs); })
        .catch(() => { if (current) setPreview([]); });
    }, 300);
    return () => { current = false; window.clearTimeout(handle); };
  }, [cron]);

  async function add() {
    setError(null);
    try {
      await createSchedule({ name, cron, root: root.trim() || undefined } as Partial<Schedule>);
      setMsg(`Added "${name}".`);
      reload();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    try {
      await fn();
      if (done) setMsg(done);
      reload();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <section>
      <WorkScope
        title="Scheduled scans"
        detail="Schedules always run as dry runs: they find new duplicates, unknown vendors and recoverable space, then send a notification. Nothing moves until you review it. A slot is skipped when another scan is already running."
      />
      {data && !data.enabled && (
        <div className="banner dry">The scheduler is turned off on this server (AUDIOTHECA_SCHEDULER=0).</div>
      )}
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      {data && data.schedules.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>When</th>
              <th>Next run</th>
              <th>Last run</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.schedules.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.name}
                  {s.root && <div className="count-muted">{s.root}</div>}
                </td>
                <td><code>{s.cron}</code></td>
                <td>{s.enabled ? when(s.next_run) : <span className="count-muted">paused</span>}</td>
                <td>
                  {s.last_run ? (
                    <>
                      {when(s.last_run.at)} · {s.last_run.outcome}
                      {s.last_run.detail && <div className="count-muted">{s.last_run.detail}</div>}
                    </>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="u-nowrap">
                  <Button size="sm" variant="ghost" onClick={() => void act(() => runScheduleNow(s.id), `Started "${s.name}".`)}>
                    Run now
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void act(() => updateSchedule(s.id, { enabled: !s.enabled }))}>
                    {s.enabled ? "Pause" : "Resume"}
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => void act(() => deleteSchedule(s.id))}>
                    Delete
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>New schedule</h3>
      <div className="form-grid">
        <label className="form-field">
          <span>Schedule name</span>
          <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="form-field">
          <span>When to run</span>
          <input className="field-input" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="@nightly or 0 2 * * *" />
        </label>
        <label className="form-field">
          <span>Folder to scan</span>
          <input className="field-input" value={root} onChange={(e) => setRoot(e.target.value)} placeholder="Library root (default)" />
        </label>
        <Button variant="primary" onClick={() => void add()}>Add schedule</Button>
      </div>
      <p className="count-muted">
        Five-field cron (minute hour day month weekday) or {data?.aliases.join(", ") ?? "@nightly"}.{" "}
        {preview.length > 0 ? `Next: ${preview.slice(0, 3).map((p) => new Date(p).toLocaleString()).join(" · ")}` : "Invalid expression."}
      </p>
    </section>
  );
}

// ── Backups ──────────────────────────────────────────────────────────────────

function megabytes(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function BackupsView() {
  const [data, setData] = useState<BackupStatus | null>(null);
  const [cron, setCron] = useState("");
  const [folder, setFolder] = useState("");
  const [keep, setKeep] = useState("7");
  const [preview, setPreview] = useState<{ cron: string; runs: string[] } | null>(null);
  const { ask, dialog } = useReviewDecision();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback((fill: boolean) => {
    return fetchBackups()
      .then((d) => {
        setData(d);
        if (fill) {
          setCron(d.cron);
          setFolder(d.folder);
          setKeep(String(d.keep));
        }
      })
      .catch((err) => setError(errorText(err)));
  }, []);
  useEffect(() => {
    load(true);
  }, [load]);

  useEffect(() => {
    if (!cron) return;
    let current = true;
    const handle = window.setTimeout(() => {
      previewCron(cron)
        .then((r) => { if (current) setPreview({ cron, runs: r.next_runs }); })
        .catch(() => { if (current) setPreview({ cron, runs: [] }); });
    }, 300);
    return () => { current = false; window.clearTimeout(handle); };
  }, [cron]);

  async function act(fn: () => Promise<unknown>, done?: string, fill = false) {
    setError(null);
    setMsg(null);
    setBusy(true);
    try {
      await fn();
      if (done) setMsg(done);
      await load(fill);
    } catch (err) {
      setError(errorText(err));
      await load(false);
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    act(() => saveBackupSettings({ cron: cron.trim(), folder: folder.trim(), keep: Number(keep) }), "Backup settings saved.", true);

  const last = data?.last_run;
  const verified = data?.last_verification;
  const restore = data?.last_restore;
  const dirty = data && (data.cron !== cron.trim() || data.folder !== folder.trim() || data.keep !== Number(keep));
  const scheduled = data?.scheduler_enabled && data.enabled;
  const componentNames: Record<string, string> = {
    dedupe_reports: "Reports and settings", accounts: "Accounts and projects", extensions: "Extensions", marks: "Library marks",
  };
  return (
    <section className="backup-view">
      {dialog}
      <WorkScope
        title="Backups"
        detail="Backups include accounts, settings, library marks, extensions, decisions, schedules and scan history. Saved Studio projects can contain audio, and UCS undo files can include original recordings. Store these ZIPs on a separate, private disk because they also contain password hashes and keys."
      />
      {data && !data.scheduler_enabled && (
        <div className="banner dry">The scheduler is turned off on this server (AUDIOTHECA_SCHEDULER=0), so backups only run when you start one.</div>
      )}
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      {data && (
        <>
          <p>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={data.enabled}
                disabled={busy}
                onChange={(e) => void act(() => saveBackupSettings({ enabled: e.target.checked }),
                  e.target.checked ? "Automatic backups are on." : "Automatic backups are off.")}
              />{" "}
              Back up automatically
            </label>{" "}
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={data.notify_on_failure}
                disabled={busy}
                onChange={(e) => void act(() => saveBackupSettings({ notify_on_failure: e.target.checked }))}
              />{" "}
              Send a notification if a backup fails
            </label>
          </p>
          <p className="count-muted">
            {scheduled && data.next_run ? `Next backup: ${when(data.next_run)}.` : "No automatic backup is planned."}{" "}
            {last
              ? `Last backup: ${when(last.at)}, ${last.outcome === "ok" ? "done" : "failed"}${last.detail ? ` (${last.detail})` : ""}.`
              : "No backup has run yet."}
          </p>
          <p className="count-muted">Schedules use server time ({data.server_zone}). Dates below use your device time.</p>
          <div className="form-grid">
            <label className="form-field">
              <span>When to back up</span>
              <input className="field-input" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="30 3 * * * or @daily" />
            </label>
            <label className="form-field">
              <span>Backup folder</span>
              <input className="field-input" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={data.default_folder} />
            </label>
            <label className="form-field">
              <span>Backups to keep</span>
              <input className="field-input" type="number" min={1} max={365} value={keep} onChange={(e) => setKeep(e.target.value)} />
            </label>
            <Button variant="primary" disabled={busy || !cron.trim()} onClick={() => void save()}>Save</Button>
          </div>
          <p className="count-muted">
            {dirty && <strong>Unsaved settings. </strong>}
            Use five cron fields or @daily, @weekly.{" "}
            {preview?.cron === cron && (preview.runs.length
              ? <>{!scheduled ? "If enabled" : dirty ? "If saved" : "Schedule preview"}: {preview.runs.slice(0, 3).map(when).join(" · ")}. </>
              : "Invalid expression. ")}
            Leave the folder empty to use {data.default_folder}. Only successful backups trigger retention.
          </p>
          <h3>Saved backups</h3>
          <p className="count-muted">Active destination <code>{data.folder_in_use}</code> · Keep {data.keep}</p>
          <p>
            <Button disabled={busy} onClick={() => void act(async () => {
              const r = await runBackupNow();
              setMsg(`Saved ${r.name} (${megabytes(r.size)}, ${count(r.files, "file")}).`);
            })}>
              {busy ? "Working…" : "Back up now"}
            </Button>
          </p>
          {verified && (
            <article className="work-record">
              <strong>Last successful rehearsal · {when(verified.at)}</strong>
              <p><code>{verified.name}</code></p>
              <p>
                Manifest complete · {count(verified.files, "file")} ·{" "}
                {verified.sqlite_checked ? `SQLite checks passed (${verified.sqlite_checked})` : "No SQLite databases in this archive"}
              </p>
              {Object.entries(verified.components).map(([key, item]) => (
                <p key={key}>{componentNames[key] ?? key} · {megabytes(item.bytes)} · <code>{verified.destinations[key]}</code></p>
              ))}
            </article>
          )}
          {data.backups.length === 0 ? (
            <p className="count-muted">No backups in this folder yet.</p>
          ) : (
            <>
              <p className="count-muted">Verify extracts a temporary copy, checks the manifest and SQLite databases, and previews restore paths. Live files stay in place.</p>
              <table className="data-table backup-list">
                <thead>
                  <tr><th>Backup</th><th>Made</th><th>Size</th><th>Actions</th><th aria-label="Remove" /></tr>
                </thead>
                <tbody>
                  {data.backups.map((b) => (
                    <tr key={b.name}>
                      <td><code>{b.name}</code></td>
                      <td>{when(b.created_at)}</td>
                      <td>{megabytes(b.size)}</td>
                      <td>
                        <div className="backup-actions">
                          <Button size="sm" variant="ghost" onClick={() => void downloadBackup(b.name).catch((err) => setError(errorText(err)))}>
                            Download
                          </Button>
                          <Button size="sm" disabled={busy} onClick={() => void act(() => verifyBackup(b.name), "Backup verified.")}>Verify</Button>
                        </div>
                      </td>
                      <td>
                        <Button size="sm" variant="danger" disabled={busy} onClick={() => ask({
                          title: "Delete backup?",
                          detail: data.backups.length === 1 ? "This is the last backup in this folder. Deletion cannot be undone." : "Deletion cannot be undone.",
                          scope: <code>{b.name}</code>,
                          writesFiles: true,
                          action: "Delete backup",
                          accept: async () => {
                            await deleteBackup(b.name);
                            setMsg("Deleted " + b.name + ".");
                            setError(null);
                            await load(false);
                          },
                        })}>Delete</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {restore && <p>Last queued restore · {when(restore.at)} · {restore.outcome === "ok" ? "Succeeded" : "Failed"} · <code>{restore.restored_from}</code> {restore.detail}</p>}
          <details className="work-disclosure u-mt-3">
            <summary>How to restore a backup</summary>
            <p>Choose a trusted ZIP from <code>{data.folder_in_use}</code>. Verify it first. Use its full path in place of <code>&lt;backup.zip&gt;</code>.</p>
            {data.deployment === "split" ? (
              <p>Run <code>docker compose exec api run-as-user python -m audiotheca.backups restore --next-start &quot;&lt;backup.zip&gt;&quot;</code> using the path inside the API container, then run <code>docker compose restart api</code>.</p>
            ) : data.deployment === "all-in-one" ? (
              <p>Use your container name and its internal ZIP path. Run <code>docker exec &lt;container&gt; run-as-user python -m audiotheca.backups restore --next-start &quot;&lt;backup.zip&gt;&quot;</code>, then restart that container.</p>
            ) : (
              <p>Stop Audiotheca, run <code>python -m audiotheca.backups restore &quot;&lt;backup.zip&gt;&quot;</code> with the same storage settings, then restart Audiotheca.</p>
            )}
            <p>Restore stages every component before moving the current files aside. Keep enough free space for both copies.</p>
          </details>
        </>
      )}
    </section>
  );
}

// ── Notifications ────────────────────────────────────────────────────────────

const URL_EXAMPLES = [
  ["ntfy", "ntfys://ntfy.sh/your-topic"],
  ["Discord", "https://discord.com/api/webhooks/…"],
  ["Gotify", "gotifys://gotify.local/APP_TOKEN"],
  ["Pushover", "pover://USER_KEY@APP_TOKEN"],
  ["Email", "mailtos://user:pass@smtp.example.com?to=you@example.com"],
  ["Webhook", "jsons://hooks.example.com/audiotheca"],
];

function NotificationsView() {
  const [data, setData] = useState<NotificationConfig | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const reload = useCallback(() => {
    fetchNotifications()
      .then(setData)
      .catch((err) => setError(errorText(err)));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    try {
      await fn();
      if (done) setMsg(done);
      reload();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function test() {
    setError(null);
    try {
      const r = await testNotifications();
      setMsg(r.skipped === "air_gap" ? "Air-gap mode is on, so nothing was sent." : `Sent ${r.sent}, failed ${r.failed}.`);
      reload();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <section>
      <WorkScope
        title="Notifications"
        detail="Get a one-line digest when a scan finishes, such as '12 new duplicate groups, 3 new unknown vendors, 4.1 GB recoverable'. Targets use Apprise-style URLs; tokens are never shown again after you save them."
      >
        <Button onClick={() => void test()} disabled={!data?.targets.length}>Send test</Button>
      </WorkScope>
      {data?.air_gap && <div className="banner dry">Air-gap mode is on. Notifications are not sent.</div>}
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      {data && (
        <div className="toolbar">
          <label>
            Notify after{" "}
            <select
              value={data.notify_on}
              onChange={(e) => void act(() => saveNotificationSettings({ notify_on: e.target.value }))}
            >
              <option value="scheduled">Scheduled scans</option>
              <option value="all">Every scan</option>
              <option value="never">Never</option>
            </select>
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={data.only_when_changed}
              onChange={(e) => void act(() => saveNotificationSettings({ only_when_changed: e.target.checked }))}
            />{" "}
            Only when something changed
          </label>
        </div>
      )}
      {data && data.targets.length > 0 && (
        <table className="data-table">
          <tbody>
            {data.targets.map((t) => (
              <tr key={t.id}>
                <td>{t.name}</td>
                <td><code>{t.url_masked}</code></td>
                <td className="u-nowrap">
                  <Button size="sm" variant="ghost" onClick={() => void act(() => updateNotifyTarget(t.id, { enabled: !t.enabled }))}>
                    {t.enabled ? "Disable" : "Enable"}
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => void act(() => deleteNotifyTarget(t.id))}>Delete</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>Add a target</h3>
      <div className="toolbar">
        <input className="field-input" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="field-input" placeholder="URL" value={url} onChange={(e) => setUrl(e.target.value)} style={{ minWidth: "22rem" }} />
        <Button
          variant="primary"
          disabled={!url.trim()}
          onClick={() =>
            void act(async () => {
              await addNotifyTarget(name, url);
              setName("");
              setUrl("");
            }, "Target added.")
          }
        >
          Add
        </Button>
      </div>
      <ul className="count-muted">
        {URL_EXAMPLES.map(([label, example]) => (
          <li key={label}>
            {label}: <code>{example}</code>
          </li>
        ))}
        {data?.apprise_available && <li>Apprise is installed, so any other Apprise URL works too.</li>}
      </ul>
      {data && data.history.length > 0 && (
        <>
          <h3>Recent</h3>
          <ul className="count-muted">
            {data.history.slice(0, 8).map((h) => (
              <li key={h.ts + h.title}>
                {when(h.ts)} · {h.title} · {h.results.filter((r) => r.ok).length}/{h.results.length} delivered
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// ── Import pipeline ──────────────────────────────────────────────────────────

const STATUS_TEXT: Record<ImportProposal["library_status"], string> = {
  new: "New",
  newer_version: "Newer version",
  older_version: "Older than library",
  duplicate: "Already in library",
  unidentified: "Vendor unknown",
};

function AutoApplyStatus({ settings, busy, onRun }: {
  settings: { auto_apply_threshold: number | null; incoming: string; auto_interval_s?: number; last_auto?: ImportAutoRun | null };
  busy: boolean;
  onRun: () => void;
}) {
  const threshold = settings.auto_apply_threshold;
  if (threshold == null) {
    return <p className="count-muted">Auto-apply is off. Set a threshold to file confident new items and newer versions without asking.</p>;
  }
  const interval = settings.auto_interval_s ?? 0;
  return (
    <div className="toolbar">
      <span className="count-muted" role="status">
        Auto-apply is on for new items and newer versions at {Math.round(threshold * 100)}% confidence or higher
        {interval ? `, checked every ${describeInterval(interval)}` : ", run by hand only"}.
        Duplicates and older versions always wait for you.
        {settings.last_auto ? ` ${describeAutoRun(settings.last_auto)}` : ""}
      </span>
      <Button variant="secondary" disabled={busy || !settings.incoming} onClick={onRun}>
        File confident items now
      </Button>
    </div>
  );
}

function importChoiceKey(item: ImportProposal) {
  return JSON.stringify([item.path, item.revision, item.restored, item.destination, item.as_is_destination]);
}

function ImportView() {
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchImport>> | null>(null);
  const [offset, setOffset] = useState(0);
  const [failures, setFailures] = useState<Array<{ path: string; error?: string }>>([]);
  const pageSize = 500;
  const page = data?.items.slice(offset, offset + pageSize) ?? [];
  const [incoming, setIncoming] = useState("");
  const [libraryRoot, setLibraryRoot] = useState("");
  const [defaultBin, setDefaultBin] = useState("");
  const [threshold, setThreshold] = useState("");
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    fetchImport()
      .then((d) => {
        setData(d);
        setIncoming(d.settings.incoming);
        setLibraryRoot(d.settings.library_root);
        setDefaultBin(d.settings.default_bin);
        setThreshold(d.settings.auto_apply_threshold == null ? "" : String(d.settings.auto_apply_threshold));
        setOffset(0);
        setChoices(previous => Object.fromEntries(d.items.map((i) => {
          const key = importChoiceKey(i);
          return [key, previous[key] ?? (i.restored ? "pending" : i.recommended)];
        })));
      })
      .catch((err) => setError(errorText(err)));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  async function saveSettings() {
    setError(null);
    try {
      const value = threshold.trim() === "" ? null : Number(threshold);
      const changingThreshold = value !== (data?.settings.auto_apply_threshold ?? null);
      await saveImportSettings({
        incoming,
        library_root: libraryRoot,
        default_bin: defaultBin,
        ...(changingThreshold ? { auto_apply_threshold: value, confirm_live: true } : {}),
      });
      setMsg("Import settings saved.");
      reload();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function runAutoNow() {
    setBusy(true);
    setError(null);
    try {
      const result = await runImportAuto();
      setMsg(
        result.skipped
          ? `Nothing filed: ${result.skipped}.`
          : !result.applied && !result.errors?.length
            ? "Nothing in the Incoming folder is confident enough to file. Choose the rest below."
            : `Filed ${result.applied} confident item${result.applied === 1 ? "" : "s"}` +
              (result.errors?.length ? `, ${result.errors.length} failed (${result.errors[0].error})` : "") +
              ". Undo from the audit log.",
      );
      reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function run(live: boolean) {
    if (!data) return;
    setBusy(true);
    setError(null);
    try {
      const items = page.filter(i => choices[importChoiceKey(i)] !== "pending").map((i) => {
        const action = choices[importChoiceKey(i)] || i.recommended;
        const destination = action === "as_is" ? i.as_is_destination : i.destination;
        return { path: i.path, action, revision: i.revision, destination: action === "skip" ? undefined : destination };
      });
      const pending = data.items.length - items.length;
      setFailures([]);
      if (!items.length) {
        setMsg(`No decisions selected. ${pending} pending.`);
        return;
      }
      const result = await applyImport(items, live);
      setFailures(result.results.filter((r) => !r.ok));
      setMsg(
        (live ? `Filed ${result.moves}, skipped ${result.skipped}` : `Preview would file ${result.moves} and skip ${result.skipped}`) +
          `, ${result.failed} failed, ${pending} pending` +
          (result.batch_id ? `. Undo from the audit log (batch ${result.batch_id}).` : "."),
      );
      if (live) reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <WorkScope
        title="Import new downloads"
        detail="Point Audiotheca at an Incoming folder. Each new item is identified, compared with your library and given a destination from the naming template. Choose apply, as-is or skip; every move can be undone from the audit log."
      />
      {error && <WorkIssue message={error} retry={reload} />}
      {msg && <div className="banner dry">{msg}</div>}
      <div className="toolbar">
        <input className="field-input" placeholder="Incoming folder (inside a library root)" value={incoming} onChange={(e) => setIncoming(e.target.value)} />
        <input className="field-input" placeholder="Library root (default: first root)" value={libraryRoot} onChange={(e) => setLibraryRoot(e.target.value)} />
        <input className="field-input" placeholder="Default bin, e.g. a" value={defaultBin} onChange={(e) => setDefaultBin(e.target.value)} style={{ width: "9rem" }} />
        <input
          className="field-input"
          placeholder="Auto-apply ≥ (0.5–1.0, blank = off)"
          value={threshold}
          onChange={(e) => setThreshold(e.target.value)}
          style={{ width: "15rem" }}
        />
        <Button onClick={() => void saveSettings()}>Save</Button>
      </div>
      {data && <AutoApplyStatus settings={data.settings} busy={busy} onRun={() => void runAutoNow()} />}
      {failures.length > 0 && <details open>
        <summary>Failed decisions ({failures.length})</summary>
        <ul>{failures.map((row, i) => <li key={i}>{row.path} — {row.error}</li>)}</ul>
      </details>}
      {data?.error && <WorkIssue message={data.error} />}
      {data && data.configured && data.items.length === 0 && !data.error && (
        <p className="empty">Nothing new in the Incoming folder.</p>
      )}
      {data && data.waiting.length > 0 && (
        <details>
          <summary>Waiting for downloads ({data.waiting.length})</summary>
          <ul>{data.waiting.map(name => <li key={name}>{name} — {data.waiting_reasons?.[name] ?? "Recently changed"}</li>)}</ul>
        </details>
      )}
      {data && data.items.length > 0 && (
        <>
          {data.items.length > pageSize && <div className="toolbar">
            <Button disabled={busy || offset === 0} onClick={() => setOffset(offset - pageSize)}>Previous</Button>
            <span>Only items {offset + 1}–{offset + page.length} of {data.items.length} are in this batch.</span>
            <Button disabled={busy || offset + pageSize >= data.items.length} onClick={() => setOffset(offset + pageSize)}>Next</Button>
          </div>}
          <table className="data-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Vendor</th>
                <th>Library</th>
                <th>Destination</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {page.map((item) => (
                <tr key={item.path}>
                  <td>
                    {item.name}
                    {item.restored && <div className="count-muted">Restored by undo. Choose an action to file it again.</div>}
                    <div className="count-muted">{item.size_mb.toLocaleString()} MB</div>
                  </td>
                  <td>
                    {item.vendor || "—"}
                    {item.vendor && <div className="count-muted">{Math.round(item.confidence * 100)}% · {item.method}</div>}
                  </td>
                  <td>
                    {STATUS_TEXT[item.library_status]}
                    {item.match && (
                      <div className="count-muted">
                        <PathLink path={item.match.path} /> {item.match.version && `v${item.match.version}`}
                      </div>
                    )}
                  </td>
                  <td>
                    <code>{(choices[importChoiceKey(item)] || item.recommended) === "as_is" ? item.as_is_destination : item.destination || "—"}</code>
                  </td>
                  <td>
                    <select
                      aria-label={`Decision for ${item.name}`}
                      value={choices[importChoiceKey(item)] || item.recommended}
                      onChange={(e) => setChoices((prev) => ({ ...prev, [importChoiceKey(item)]: e.target.value }))}
                    >
                      <option value="pending">Keep pending</option>
                      <option value="apply" disabled={!item.destination}>Apply</option>
                      <option value="as_is">As-is</option>
                      <option value="skip">Skip</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="toolbar">
            <Button onClick={() => void run(false)} disabled={busy}>Preview</Button>
            <Button variant="primary" onClick={() => void run(true)} disabled={busy}>{data.items.length > pageSize ? "File this page" : "File these items"}</Button>
          </div>
        </>
      )}
    </section>
  );
}

// ── Naming template ──────────────────────────────────────────────────────────

function NamingView({ stamp }: Props) {
  const [config, setConfig] = useState<NamingConfig | null>(null);
  const [template, setTemplate] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [preview, setPreview] = useState<NamingPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    fetchNamingTemplate()
      .then((c) => {
        setConfig(c);
        setTemplate(c.template);
        setEnabled(c.enabled);
      })
      .catch((err) => setError(errorText(err)));
  }, []);

  useEffect(() => {
    if (!template) return;
    let current = true;
    const handle = window.setTimeout(() => {
      previewNamingTemplate(template, stamp)
        .then((p) => {
          if (!current) return;
          setPreview(p);
          setError(null);
        })
        .catch((err) => {
          if (!current) return;
          setPreview(null);
          setError(errorText(err));
        });
    }, 300);
    return () => { current = false; window.clearTimeout(handle); };
  }, [template, stamp]);

  async function save() {
    try {
      await saveNamingTemplate(template, enabled);
      setMsg(enabled ? "Saved. The next scan plans restructure moves with this template." : "Saved (not active).");
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <section>
      <WorkScope
        title="Restructure naming template"
        detail="Choose the folder scheme restructure uses for identified items. Brackets mark optional parts that disappear when a field is empty. Items that need investigation still go to _requiresinvestigation."
      />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      <div className="toolbar">
        <select
          value=""
          onChange={(e) => e.target.value && setTemplate(e.target.value)}
          aria-label="Template presets"
        >
          <option value="">Presets…</option>
          {config?.presets.map((p) => (
            <option key={p.template} value={p.template}>
              {p.label}
            </option>
          ))}
        </select>
        <input
          className="field-input"
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          style={{ minWidth: "24rem", fontFamily: "var(--font-mono, monospace)" }}
          aria-label="Naming template"
        />
        <label className="checkbox-label">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Use for restructure
        </label>
        <Button variant="primary" onClick={() => void save()}>Save</Button>
      </div>
      <p className="count-muted">Fields: {config?.fields.map((f) => `{${f}}`).join(" ")}</p>
      {preview && (
        <>
          <p className="count-muted">
            {preview.routed_items} routed items in run {preview.stamp ?? "—"} → {preview.distinct_folders} folders.
            {preview.collisions > 0 && ` ${preview.collisions} items share a destination with another item and will merge.`}
          </p>
          <table className="data-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Current plan</th>
                <th>With this template</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.slice(0, 60).map((row, i) => (
                <tr key={`${row.item_name}-${i}`}>
                  <td>{row.item_name}</td>
                  <td className="count-muted">{row.planned_destination || "—"}</td>
                  <td>
                    <code>{row.template_destination}</code>
                    {row.collision && <span className="env-degraded"> shared</span>}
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

// ── Wanted list ──────────────────────────────────────────────────────────────

function ReleasesView() {
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchReleases>> | null>(null);
  const [vendor, setVendor] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    fetchReleases()
      .then(setData)
      .catch((err) => setError(errorText(err)));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    try {
      await fn();
      if (done) setMsg(done);
      reload();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function check() {
    setBusy(true);
    await act(async () => {
      const r = await checkReleaseFeeds();
      setMsg(`Checked ${r.checked} feeds, ${r.new_entries} new entries${r.errors.length ? `, ${r.errors.length} failed` : ""}.`);
    });
    setBusy(false);
  }

  return (
    <section>
      <WorkScope
        title="Wanted list"
        detail="Add news or changelog feeds (RSS or Atom) for vendors you own. Each check flags newer versions of products you have and products you do not own yet. Feeds are fetched over HTTPS only and never in air-gap mode."
      >
        <Button variant="primary" onClick={() => void check()} disabled={busy || !data?.feeds.length}>
          {busy ? "Checking…" : "Check feeds"}
        </Button>
      </WorkScope>
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      {data && data.entries.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Vendor</th>
              <th>Entry</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.entries.map((e) => (
              <tr key={e.id}>
                <td>{e.vendor}</td>
                <td>
                  {e.link ? (
                    <a href={e.link} target="_blank" rel="noreferrer noopener">
                      {e.title}
                    </a>
                  ) : (
                    e.title
                  )}
                </td>
                <td>
                  {e.kind === "update" ? (
                    <span className="env-degraded">
                      Update: you have v{e.owned_version}, v{e.version} is out
                    </span>
                  ) : e.kind === "not_owned" ? (
                    <span>Not in your library</span>
                  ) : (
                    <span className="env-ok">Owned</span>
                  )}
                  {e.user_state === "wanted" && <strong> · wanted</strong>}
                </td>
                <td className="u-nowrap">
                  <Button size="sm" variant="ghost" onClick={() => void act(() => markReleaseEntry(e.id, e.user_state === "wanted" ? "" : "wanted"))}>
                    {e.user_state === "wanted" ? "Unmark" : "Want"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void act(() => markReleaseEntry(e.id, "dismissed"))}>
                    Dismiss
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && data.entries.length === 0 && <p className="empty">No open entries. Add a feed and check it.</p>}
      <h3>Feeds</h3>
      {data?.feeds.map((f) => (
        <div className="toolbar" key={f.id}>
          <strong>{f.vendor}</strong>
          <code>{f.url}</code>
          <span className="count-muted">{f.last_error ? `error: ${f.last_error}` : `checked ${when(f.last_checked)}`}</span>
          <Button size="sm" variant="ghost" onClick={() => void act(() => deleteReleaseFeed(f.id))}>Remove</Button>
        </div>
      ))}
      <div className="toolbar">
        <input className="field-input" placeholder="Vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} />
        <input className="field-input" placeholder="https://… feed URL" value={url} onChange={(e) => setUrl(e.target.value)} style={{ minWidth: "22rem" }} />
        <Button
          variant="primary"
          disabled={!vendor.trim() || !url.trim()}
          onClick={() =>
            void act(async () => {
              await addReleaseFeed(vendor, url);
              setVendor("");
              setUrl("");
            }, "Feed added.")
          }
        >
          Add feed
        </Button>
      </div>
    </section>
  );
}

// ── UCS rename ───────────────────────────────────────────────────────────────

function UcsView() {
  const [paths, setPaths] = useState("");
  const [catId, setCatId] = useState("");
  const [creator, setCreator] = useState("");
  const [source, setSource] = useState("");
  const [rows, setRows] = useState<UcsPlanRow[]>([]);
  const [metadata, setMetadata] = useState(true);
  const [batches, setBatches] = useState<Awaited<ReturnType<typeof fetchUcsBatches>>["batches"]>([]);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const reloadBatches = useCallback(() => {
    fetchUcsBatches()
      .then((r) => setBatches(r.batches))
      .catch(() => setBatches([]));
  }, []);
  useEffect(() => {
    reloadBatches();
  }, [reloadBatches]);

  const body = () => ({
    paths: paths.split("\n").map((p) => p.trim()).filter(Boolean),
    cat_id: catId.trim(),
    creator_id: creator.trim(),
    source_id: source.trim(),
  });

  async function plan() {
    setError(null);
    try {
      setRows((await planUcs(body())).rows);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function apply() {
    setError(null);
    try {
      const r = await applyUcs({ ...body(), rename: true, metadata });
      setMsg(
        `Renamed ${r.rename?.renamed ?? 0}` +
          (r.metadata ? `, tagged ${r.metadata.written}` : "") +
          ". Undo renames from the audit log; undo tags below.",
      );
      setRows([]);
      reloadBatches();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function undoTags(batch: string) {
    setError(null);
    try {
      const r = await undoUcsBatch(batch);
      const kept = r.conflicts ?? [];
      setMsg(
        `Restored ${r.restored} file${r.restored === 1 ? "" : "s"}.` +
          (kept.length
            ? ` Kept ${kept.length} that changed, moved or could not be verified since tagging; their backups stay in the batch folder: ` +
              kept.map((c) => `${c.path} (${c.reason})`).join("; ")
            : ""),
      );
    } catch (err) {
      setError(errorText(err));
    }
    reloadBatches();
  }

  return (
    <section>
      <WorkScope
        title="UCS rename and tagging"
        detail="Rename sound effects to the Universal Category System (CatID_FXName_CreatorID_SourceID) and write the same fields into each WAV's iXML chunk. Renames go through the transaction ledger; tagging keeps a backup copy of every file so it can be undone."
      />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      <label className="field-stack">
        <span className="context-label">Files (one path per line)</span>
        <textarea className="field-input" rows={4} value={paths} onChange={(e) => setPaths(e.target.value)} />
      </label>
      <div className="toolbar">
        <input className="field-input" placeholder="CatID, e.g. DOORWood" value={catId} onChange={(e) => setCatId(e.target.value)} />
        <input className="field-input" placeholder="Creator ID" value={creator} onChange={(e) => setCreator(e.target.value)} />
        <input className="field-input" placeholder="Source ID (library)" value={source} onChange={(e) => setSource(e.target.value)} />
        <label className="checkbox-label">
          <input type="checkbox" checked={metadata} onChange={(e) => setMetadata(e.target.checked)} /> Write iXML tags
        </label>
        <Button onClick={() => void plan()}>Preview</Button>
        <Button variant="primary" disabled={!rows.length || rows.some((r) => r.error)} onClick={() => void apply()}>
          Apply
        </Button>
      </div>
      {rows.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Current</th>
              <th>New name</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.path}>
                <td>{r.name}</td>
                <td>{r.error ? <span className="error-text">{r.error}</span> : <code>{r.new_name}</code>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {batches.length > 0 && (
        <>
          <h3>Tagging batches</h3>
          {batches.map((b) => (
            <div className="toolbar" key={b.batch}>
              <span>
                {when(b.created)} · {count(b.files, "file")}
                {b.conflicts ? ` · ${b.conflicts} kept (changed since tagging)` : ""}
              </span>
              {b.restored ? (
                <span className="count-muted">restored</span>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => void undoTags(b.batch)}>
                  {b.conflicts ? "Retry undo" : "Undo tags"}
                </Button>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

// ── Extensions ───────────────────────────────────────────────────────────────

function ExtensionsView() {
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchExtensions>> | null>(null);
  useEffect(() => {
    fetchExtensions().then(setData).catch(() => setData(null));
  }, []);
  return (
    <section>
      <WorkScope
        title="Extensions"
        detail="Python files in the extensions folder can add vendor rules, notifiers, run exporters and an audio embedding model for the sample finder. They run with Audiotheca's permissions, so they load only when AUDIOTHECA_EXTENSIONS=1 is set. See docs/EXTENSIONS.md."
      />
      {data && (
        <p className="count-muted">
          {data.enabled ? "Enabled" : "Disabled"} · folder <code>{data.folder}</code>
        </p>
      )}
      {data && data.extensions.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Extension</th>
              <th>Vendor rules</th>
              <th>Notifier</th>
              <th>Exporter</th>
              <th>Audio embedding</th>
            </tr>
          </thead>
          <tbody>
            {data.extensions.map((x) => (
              <tr key={x.file}>
                <td>
                  {x.name}
                  <div className="count-muted">{x.file}</div>
                </td>
                <td>{x.vendor_rules}</td>
                <td>{x.notifier ? "yes" : "—"}</td>
                <td>{x.exporter ? "yes" : "—"}</td>
                <td>{x.embedder ? "yes" : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data?.errors.map((e) => (
        <p className="error" key={e.file}>
          {e.file}: {e.error}
        </p>
      ))}
    </section>
  );
}
