import { useCallback, useEffect, useMemo, useState } from "react";
import {
  applyNoctifluxJob,
  discardNoctifluxJob,
  fetchBlueprintStates,
  fetchNoctiflux,
  fetchNoctifluxJobs,
  installBlueprints,
  planRoutes,
  refreshNoctifluxJobs,
  retryNoctifluxJob,
  runNoctifluxAutomation,
  saveNoctifluxAutomation,
  saveNoctifluxSettings,
  saveRoutes,
  sendToNoctiflux,
  testNoctiflux,
  type AutoPassResult,
  type BlueprintState,
  type NoctifluxConfig,
  type NoctifluxJob,
  type NoctifluxRoute,
  type OutputMode,
  type PathMapping,
  type RoutePlan,
  type SendResult,
} from "../api/noctiflux";
import { errorText } from "../api/features";
import { Button, Dialog, Tabs } from "../ui";
import { count } from "../utils/format";
import { PathLink } from "./PathLink";
import { useConfirm, WorkIssue, WorkScope } from "./ReviewWorkbench";

import { t } from "../i18n";
export const MODE_LABEL: Record<OutputMode, string> = {
  review: "Ask me each time",
  beside: "Keep beside the original",
  replace: "Replace the original",
};

const STATE_LABEL: Record<string, string> = {
  sending: "Sending",
  sent: "Queued",
  processing: "Processing",
  done: "Checking",
  verified: "Ready for review",
  applied: "Applied",
  discarded: "Discarded",
  failed: "Failed",
  no_output: "No result",
  error: "Not sent",
  rejected: "Checks failed",
};

function bytes(n: number | null | undefined): string {
  if (n == null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function csv(text: string): string[] {
  return text.split(/[,\n]/).map((l) => l.trim()).filter(Boolean);
}

export function NoctifluxView() {
  const [view, setView] = useState("jobs");
  const [config, setConfig] = useState<NoctifluxConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    fetchNoctiflux().then(setConfig).catch((err) => setError(errorText(err)));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  return (
    <section>
      <WorkScope
        title={t("Noctiflux")}
        detail={t("Send files to a Noctiflux server to compress samples losslessly, repack archives, level loudness, tidy tags and more. Noctiflux writes results to an output folder; Audiotheca checks each result and then follows the output mode you chose for that kind of job.")}
      />
      {config?.air_gap && <div className="banner dry">{t("Air-gap mode is on, so Audiotheca does not contact Noctiflux.")}</div>}
      {error && <WorkIssue message={error} retry={reload} />}
      {config && !config.configured && (
        <div className="banner dry">{t("Add the Noctiflux address and API token under Connection to get started.")}</div>
      )}
      <Tabs
        value={view}
        onValueChange={setView}
        aria-label={t("Noctiflux views")}
        items={[
          { value: "jobs", label: "Jobs" },
          { value: "send", label: "Send" },
          { value: "routes", label: "Routing" },
          { value: "automatic", label: "Automatic" },
          { value: "blueprints", label: "Use cases" },
          { value: "connection", label: "Connection" },
        ]}
      />
      {config && view === "jobs" && <JobsView />}
      {config && view === "send" && <SendView config={config} />}
      {config && view === "routes" && <RoutesView config={config} onSaved={setConfig} />}
      {config && view === "automatic" && <AutomaticView config={config} onSaved={setConfig} />}
      {config && view === "blueprints" && <UseCasesView config={config} onSaved={setConfig} />}
      {config && view === "connection" && <ConnectionView config={config} onSaved={setConfig} />}
    </section>
  );
}

// ── Connection ───────────────────────────────────────────────────────────────

function ConnectionView({ config, onSaved }: { config: NoctifluxConfig; onSaved: (c: NoctifluxConfig) => void }) {
  const [url, setUrl] = useState(config.url);
  const [token, setToken] = useState("");
  const [verifyTls, setVerifyTls] = useState(config.verify_tls);
  const [outputDir, setOutputDir] = useState(config.output_dir);
  const [callbackUrl, setCallbackUrl] = useState(config.callback_url);
  const [autoRefresh, setAutoRefresh] = useState(config.auto_refresh);
  const [notifyBatches, setNotifyBatches] = useState(config.notify_batches);
  const [mappings, setMappings] = useState<PathMapping[]>(config.mappings);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    setMsg(null);
    try {
      const body: Parameters<typeof saveNoctifluxSettings>[0] = {
        url, verify_tls: verifyTls, output_dir: outputDir, callback_url: callbackUrl, auto_refresh: autoRefresh,
        notify_batches: notifyBatches,
        mappings: mappings.filter((m) => m.local.trim() && m.remote.trim()),
      };
      if (token.trim()) body.token = token.trim();
      onSaved({ ...(await saveNoctifluxSettings(body)), air_gap: config.air_gap });
      setToken("");
      setMsg("Saved.");
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function test() {
    setError(null);
    setMsg(null);
    try {
      const r = await testNoctiflux();
      if (r.ok) setMsg(`Connected in ${r.latency_ms} ms.`);
      else setError(r.error ?? "Could not connect.");
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="form-grid">
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry" role="status">{msg}</div>}
      {config.env_overrides.length > 0 && (
        <p className="count-muted">{t("Set by the environment, so these fields are read from there:")}{" "}{config.env_overrides.join(", ")}.</p>
      )}
      <label className="form-field">
        {t("Noctiflux address")}
        <input className="field-input" placeholder="http://192.168.1.10:8787" value={url} onChange={(e) => setUrl(e.target.value)} />
      </label>
      <label className="form-field">
        {t("API token")}{" "}{config.token_set && <span className="count-muted">{t("(saved")}{" "}{config.token_hint}{t("; leave empty to keep it)")}</span>}
        <input className="field-input" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
      </label>
      <label className="checkbox-label">
        <input type="checkbox" checked={verifyTls} onChange={(e) => setVerifyTls(e.target.checked)} />{" "}{t("Check the HTTPS certificate (turn off only for Noctiflux's own self-signed certificate on your network)")}
      </label>
      <label className="form-field">
        {t("Output folder, as Audiotheca sees it")}
        <input className="field-input" placeholder="/data/noctiflux-results" value={outputDir} onChange={(e) => setOutputDir(e.target.value)} />
      </label>
      <p className="count-muted">{t("Each job gets its own subfolder here. Noctiflux must be able to write to it, through a path mapping if it sees the disk under another name.")}</p>

      <h3>{t("Path mappings")}</h3>
      <p className="count-muted">{t("Use these when Noctiflux sees the same files under different paths, for example Z:\\Audio here and /mnt/user/Audio there. Leave empty when both run on the same machine.")}</p>
      {mappings.map((m, i) => (
        <div className="toolbar" key={i}>
          <input className="field-input" placeholder={t("Path here")} value={m.local}
            onChange={(e) => setMappings(mappings.map((x, j) => (j === i ? { ...x, local: e.target.value } : x)))} />
          <span aria-hidden>→</span>
          <input className="field-input" placeholder={t("Path on Noctiflux")} value={m.remote}
            onChange={(e) => setMappings(mappings.map((x, j) => (j === i ? { ...x, remote: e.target.value } : x)))} />
          <Button size="sm" variant="ghost" onClick={() => setMappings(mappings.filter((_, j) => j !== i))}>{t("Remove")}</Button>
        </div>
      ))}
      <div className="toolbar">
        <Button size="sm" variant="secondary" onClick={() => setMappings([...mappings, { local: "", remote: "" }])}>{t("Add mapping")}</Button>
      </div>

      <h3>{t("Updates from Noctiflux")}</h3>
      <label className="checkbox-label">
        <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />{" "}{t("Check running jobs in the background every 30 seconds")}
      </label>
      <label className="checkbox-label">
        <input type="checkbox" checked={notifyBatches} onChange={(e) => setNotifyBatches(e.target.checked)} />{" "}{t("Send a notification when a batch of jobs finishes (uses the targets under Notifications)")}
      </label>
      <label className="form-field">
        {t("Audiotheca address that Noctiflux can reach (optional, for instant updates)")}
        <input className="field-input" placeholder="https://192.168.1.20:4211" value={callbackUrl} onChange={(e) => setCallbackUrl(e.target.value)} />
      </label>
      <p className="count-muted">{t("With an address set, installed blueprints end with a step that tells Audiotheca a job finished. Reinstall the blueprints after changing it.")}</p>
      <div className="toolbar">
        <Button variant="primary" onClick={() => void save()}>{t("Save")}</Button>
        <Button variant="secondary" disabled={!config.configured} onClick={() => void test()}>{t("Test connection")}</Button>
      </div>
    </div>
  );
}

// ── Use cases and blueprints ─────────────────────────────────────────────────

function UseCasesView({ config, onSaved }: { config: NoctifluxConfig; onSaved: (c: NoctifluxConfig) => void }) {
  const [states, setStates] = useState<BlueprintState[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const reload = useCallback(() => {
    if (!config.configured) return;
    fetchBlueprintStates().then((r) => setStates(r.blueprints)).catch((err) => setError(errorText(err)));
  }, [config.configured]);
  useEffect(() => {
    reload();
  }, [reload]);

  async function install(useCases?: string[]) {
    setBusy(true);
    setError(null);
    try {
      const r = await installBlueprints(useCases);
      const failed = r.results.filter((x) => !x.ok);
      setMsg(`Installed ${count(r.installed, "blueprint")}.`);
      if (failed.length) setError(failed.map((f) => `${f.use_case}: ${f.error}`).join(" · "));
      onSaved({ ...(await fetchNoctiflux()) });
      reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function setMode(useCase: string, mode: OutputMode) {
    try {
      onSaved({ ...(await saveNoctifluxSettings({ modes: { [useCase]: mode } })), air_gap: config.air_gap });
    } catch (err) {
      setError(errorText(err));
    }
  }

  const byCase = useMemo(() => new Map((states ?? []).map((s) => [s.use_case, s])), [states]);

  return (
    <div>
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry" role="status">{msg}</div>}
      <div className="toolbar">
        <Button variant="primary" disabled={busy || !config.configured} onClick={() => void install()}>
          {t("Install or update all starter blueprints")}
        </Button>
        <span className="count-muted">{t("Starters only write to the output folder. Edit them in Noctiflux's blueprint editor; Audiotheca keeps using them by id.")}</span>
      </div>
      <table className="data-table">
        <thead>
          <tr><th>{t("Use case")}</th><th>{t("Files")}</th><th>{t("Blueprint")}</th><th>{t("When a result passes the checks")}</th></tr>
        </thead>
        <tbody>
          {config.use_cases.map((u) => {
            const state = byCase.get(u.id);
            return (
              <tr key={u.id}>
                <td><strong>{u.title}</strong><div className="count-muted">{u.summary}</div></td>
                <td className="count-muted">{u.extensions.join(" ")}</td>
                <td className="u-nowrap">
                  {state?.installed ? t("Installed") : config.blueprints[u.id] ? t("Missing on server") : t("Not installed")}
                  {!state?.installed && (
                    <div><Button size="sm" variant="ghost" disabled={busy || !config.configured} onClick={() => void install([u.id])}>{t("Install")}</Button></div>
                  )}
                </td>
                <td>
                  <select aria-label={`Output mode for ${u.title}`} value={config.modes[u.id] ?? "review"}
                    onChange={(e) => void setMode(u.id, e.target.value as OutputMode)}>
                    {config.output_modes.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="count-muted">{t("Replace moves the original to _delete-canidates through the transaction ledger, so it can be put back. Nothing is replaced unless Audiotheca's own checks pass.")}</p>
    </div>
  );
}

// ── Send ─────────────────────────────────────────────────────────────────────

function SendView({ config }: { config: NoctifluxConfig }) {
  const [pathsText, setPathsText] = useState("");
  const [useCase, setUseCase] = useState<string>("routed");
  const [mode, setMode] = useState<OutputMode | "">("");
  const [preview, setPreview] = useState<SendResult | null>(null);
  const [plan, setPlan] = useState<RoutePlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const paths = lines(pathsText);

  function body(dryRun: boolean) {
    return useCase === "routed"
      ? { paths, routed: true, dry_run: dryRun, confirm_live: !dryRun }
      : { paths, use_case: useCase, mode: mode || null, dry_run: dryRun, confirm_live: !dryRun };
  }

  async function runPreview() {
    setError(null);
    setMsg(null);
    try {
      setPlan(useCase === "routed" ? await planRoutes(paths) : null);
      setPreview(await sendToNoctiflux(body(true)));
    } catch (err) {
      setError(errorText(err));
    }
  }

  function send() {
    const files = preview?.files ?? paths.length;
    confirm({
      title: `Send ${count(files, "job")} to Noctiflux?`,
      detail: "Noctiflux writes results to the output folder. Originals change only when a result passes Audiotheca's checks and its output mode is Replace.",
      action: "Send",
      run: async () => {
        try {
          const r = await sendToNoctiflux(body(false));
          const failed = (r.results ?? []).filter((x) => !x.ok);
          setMsg(`Sent ${count(r.sent ?? 0, "job")}. Follow them under Jobs.`);
          if (failed.length) setError(failed.map((f) => `${baseName(f.path)}: ${f.error}`).join(" · "));
          setPreview(null);
        } catch (err) {
          setError(errorText(err));
        }
      },
    });
  }

  return (
    <div>
      {dialog}
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry" role="status">{msg}</div>}
      <label className="form-field">
        {t("Files, one path per line")}
        <textarea className="field-input" rows={6} value={pathsText} onChange={(e) => { setPathsText(e.target.value); setPreview(null); }} />
      </label>
      <div className="toolbar">
        <label>
          {t("Process with")}{" "}
          <select value={useCase} onChange={(e) => { setUseCase(e.target.value); setPreview(null); }}>
            <option value="routed">{t("My routing rules")}</option>
            {config.use_cases.map((u) => <option key={u.id} value={u.id}>{u.title}</option>)}
          </select>
        </label>
        {useCase !== "routed" && (
          <label>
            {t("Then")}{" "}
            <select value={mode} onChange={(e) => { setMode(e.target.value as OutputMode | ""); setPreview(null); }}>
              <option value="">{t("Use my saved choice (")}{MODE_LABEL[config.modes[useCase] ?? "review"]})</option>
              {config.output_modes.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
            </select>
          </label>
        )}
        <Button variant="secondary" disabled={!paths.length} onClick={() => void runPreview()}>{t("Preview")}</Button>
        <Button variant="primary" disabled={!preview || !preview.files || !config.configured} onClick={send}>{t("Send")}</Button>
      </div>
      {plan && plan.unmatched.length > 0 && (
        <p className="count-muted">{count(plan.unmatched.length, "file")}{" "}{t("match no routing rule and will be skipped.")}</p>
      )}
      {preview?.planned && (
        <>
          <p className="count-muted" role="status">
            {count(preview.files ?? 0, "job")}, {bytes(preview.original_bytes)} in
            {preview.estimated_saving ? `, about ${bytes(preview.estimated_saving)} saved if every result is kept` : ""}.
          </p>
          <table className="data-table">
            <thead><tr><th>{t("File")}</th><th>{t("Use case")}</th><th>{t("Then")}</th><th>{t("Size")}</th><th>{t("Estimate")}</th></tr></thead>
            <tbody>
              {preview.planned.slice(0, 200).map((p) => (
                <tr key={p.path + p.use_case}>
                  <td><PathLink path={p.path} /></td>
                  <td>{config.use_cases.find((u) => u.id === p.use_case)?.title ?? p.use_case}</td>
                  <td>{MODE_LABEL[p.mode]}</td>
                  <td className="u-nowrap">{bytes(p.original_bytes)}</td>
                  <td className="u-nowrap">{bytes(p.estimated_bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

// ── Routing rules ────────────────────────────────────────────────────────────

const EMPTY_ROUTE: NoctifluxRoute = {
  name: "",
  enabled: true,
  use_cases: [],
  match: { extensions: [], patterns: [], under: [], min_mb: null, max_mb: null },
  mode: null,
  worker: null,
  stop: true,
  auto: false,
};

function RoutesView({ config, onSaved }: { config: NoctifluxConfig; onSaved: (c: NoctifluxConfig) => void }) {
  const [routes, setRoutes] = useState<NoctifluxRoute[]>(config.routes);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  function edit(i: number, change: Partial<NoctifluxRoute>) {
    setRoutes(routes.map((r, j) => (j === i ? { ...r, ...change } : r)));
  }
  function editMatch(i: number, change: Partial<NoctifluxRoute["match"]>) {
    setRoutes(routes.map((r, j) => (j === i ? { ...r, match: { ...r.match, ...change } } : r)));
  }
  function move(i: number, by: number) {
    const next = [...routes];
    const [item] = next.splice(i, 1);
    next.splice(Math.max(0, Math.min(next.length, i + by)), 0, item);
    setRoutes(next);
  }
  async function save() {
    setError(null);
    try {
      onSaved({ ...(await saveRoutes(routes)), air_gap: config.air_gap });
      setMsg("Routing rules saved.");
    } catch (err) {
      setError(errorText(err));
    }
  }
  const mb = (v: string) => (v.trim() === "" ? null : Number(v));

  return (
    <div>
      <p className="count-muted">
        {t("Rules are checked from the top. A rule can send a file to several use cases at once (for example FLAC to keep and MP3 for the phone). With \"Stop here\" off, later rules can add more. Files that match no rule are skipped. Rules marked Automatic are also used for automatic sends from watch folders.")}
      </p>
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry" role="status">{msg}</div>}
      {routes.map((r, i) => (
        <fieldset key={r.id ?? i} className="form-grid">
          <legend>{r.name || `Rule ${i + 1}`}</legend>
          <div className="toolbar">
            <input className="field-input" placeholder={t("Name")} value={r.name} onChange={(e) => edit(i, { name: e.target.value })} />
            <label className="checkbox-label"><input type="checkbox" checked={r.enabled} onChange={(e) => edit(i, { enabled: e.target.checked })} />{" "}{t("On")}</label>
            <label className="checkbox-label"><input type="checkbox" checked={r.stop} onChange={(e) => edit(i, { stop: e.target.checked })} />{" "}{t("Stop here")}</label>
            <label className="checkbox-label" title={t("Used by automatic sends from watch folders")}>
              <input type="checkbox" checked={!!r.auto} onChange={(e) => edit(i, { auto: e.target.checked })} />{" "}{t("Automatic")}
            </label>
            <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)}>{t("Up")}</Button>
            <Button size="sm" variant="ghost" disabled={i === routes.length - 1} onClick={() => move(i, 1)}>{t("Down")}</Button>
            <Button size="sm" variant="danger" onClick={() => setRoutes(routes.filter((_, j) => j !== i))}>{t("Remove")}</Button>
          </div>
          <div className="toolbar">
            {config.use_cases.map((u) => (
              <label key={u.id} className="checkbox-label">
                <input type="checkbox" checked={r.use_cases.includes(u.id)}
                  onChange={(e) => edit(i, { use_cases: e.target.checked ? [...r.use_cases, u.id] : r.use_cases.filter((x) => x !== u.id) })} />{" "}
                {u.title}
              </label>
            ))}
          </div>
          <div className="toolbar">
            <label>{t("Extensions")}{" "}<input className="field-input" placeholder={t("wav, aiff")} value={r.match.extensions.join(", ")}
              onChange={(e) => editMatch(i, { extensions: csv(e.target.value) })} /></label>
            <label>{t("Name patterns")}{" "}<input className="field-input" placeholder={t("*loop*, *.stem.*")} value={r.match.patterns.join(", ")}
              onChange={(e) => editMatch(i, { patterns: csv(e.target.value) })} /></label>
            <label>{t("Min MB")}{" "}<input className="field-input" type="number" min={0} value={r.match.min_mb ?? ""}
              onChange={(e) => editMatch(i, { min_mb: mb(e.target.value) })} /></label>
            <label>{t("Max MB")}{" "}<input className="field-input" type="number" min={0} value={r.match.max_mb ?? ""}
              onChange={(e) => editMatch(i, { max_mb: mb(e.target.value) })} /></label>
          </div>
          <label className="form-field">{t("Only under these folders (one per line, empty for anywhere)")}
            <textarea className="field-input" rows={2} value={r.match.under.join("\n")} onChange={(e) => editMatch(i, { under: lines(e.target.value) })} />
          </label>
          <div className="toolbar">
            <label>{t("Then")}{" "}
              <select value={r.mode ?? ""} onChange={(e) => edit(i, { mode: (e.target.value || null) as OutputMode | null })}>
                <option value="">{t("Use each use case's saved choice")}</option>
                {config.output_modes.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
              </select>
            </label>
            <label>{t("Noctiflux worker id (optional)")}{" "}<input className="field-input" value={r.worker ?? ""} onChange={(e) => edit(i, { worker: e.target.value.trim() || null })} /></label>
          </div>
        </fieldset>
      ))}
      <div className="toolbar">
        <Button variant="secondary" onClick={() => setRoutes([...routes, { ...EMPTY_ROUTE, name: `Rule ${routes.length + 1}` }])}>{t("Add rule")}</Button>
        <Button variant="primary" onClick={() => void save()}>{t("Save rules")}</Button>
      </div>
    </div>
  );
}

// ── Automatic sends ──────────────────────────────────────────────────────────

function passSummary(r: AutoPassResult): string {
  if (r.skipped) return r.skipped;
  if (r.error) return r.error;
  const parts = [`${count(r.scanned ?? 0, "file")} checked`, `${r.matched ?? 0} matched an automatic rule`];
  if (r.dry_run) parts.push("nothing sent (preview)");
  else parts.push(`${r.sent ?? 0} sent`);
  if (r.held_for_next_pass) parts.push(`${r.held_for_next_pass} held for the next pass`);
  return parts.join(", ");
}

function AutomaticView({ config, onSaved }: { config: NoctifluxConfig; onSaved: (c: NoctifluxConfig) => void }) {
  const auto = config.automation;
  const [enabled, setEnabled] = useState(auto.enabled);
  const [folders, setFolders] = useState(auto.folders.join("\n"));
  const [intervalMinutes, setIntervalMinutes] = useState(String(auto.interval_minutes));
  const [windowStart, setWindowStart] = useState(auto.window_start);
  const [windowEnd, setWindowEnd] = useState(auto.window_end);
  const [settle, setSettle] = useState(String(Math.round(auto.settle_seconds / 60)));
  const [cap, setCap] = useState(String(auto.max_per_pass));
  const [preview, setPreview] = useState<AutoPassResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const autoRules = config.routes.filter((r) => r.auto && r.enabled);

  async function save() {
    setError(null);
    setMsg(null);
    try {
      const next = await saveNoctifluxAutomation({
        enabled, folders: lines(folders), interval_minutes: Number(intervalMinutes), window_start: windowStart,
        window_end: windowEnd, settle_seconds: Math.round(Number(settle) * 60), max_per_pass: Number(cap),
      });
      onSaved({ ...next, air_gap: config.air_gap });
      setMsg("Saved.");
    } catch (err) {
      setError(errorText(err));
    }
  }

  function run(dryRun: boolean) {
    setError(null);
    setMsg(null);
    if (dryRun) {
      void runPass(true);
      return;
    }
    confirm({
      title: "Send matching files now?",
      detail: "Files in the watch folders that an automatic rule matches, and that were not sent before, go to Noctiflux now. Results follow each rule's output mode.",
      action: "Send now",
      run: () => runPass(false),
    });
  }

  async function runPass(dryRun: boolean) {
    try {
      const r = await runNoctifluxAutomation(dryRun);
      setPreview(r);
      if (!dryRun) setMsg(passSummary(r));
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="form-grid">
      {dialog}
      <p className="count-muted">
        {t("Audiotheca checks the watch folders on a schedule and sends new files that an Automatic routing rule matches. Each file is sent once per use case; a file that changes is sent again. Results land in the output folder and follow each rule's output mode, so \"Ask me each time\" still waits for you.")}
      </p>
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry" role="status">{msg}</div>}
      {autoRules.length === 0 && (
        <div className="banner dry">{t("No routing rule is marked Automatic yet. Mark one under Routing, or nothing will be sent.")}</div>
      )}
      <label className="checkbox-label">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />{" "}{t("Send automatically")}
      </label>
      <label className="form-field">
        {t("Watch folders, one per line (must be inside a library folder; a downloads inbox works well)")}
        <textarea className="field-input" rows={3} value={folders} onChange={(e) => setFolders(e.target.value)} />
      </label>
      <div className="toolbar">
        <label>{t("Every")}{" "}<input className="field-input" type="number" min={5} value={intervalMinutes} onChange={(e) => setIntervalMinutes(e.target.value)} /> minutes</label>
        <label>{t("Only between")}{" "}<input className="field-input" type="time" value={windowStart} onChange={(e) => setWindowStart(e.target.value)} /></label>
        <label>and <input className="field-input" type="time" value={windowEnd} onChange={(e) => setWindowEnd(e.target.value)} /></label>
      </div>
      <div className="toolbar">
        <label>{t("Skip files changed in the last")}{" "}<input className="field-input" type="number" min={0} value={settle} onChange={(e) => setSettle(e.target.value)} /> minutes</label>
        <label>{t("At most")}{" "}<input className="field-input" type="number" min={1} value={cap} onChange={(e) => setCap(e.target.value)} />{" "}{t("files per pass")}</label>
      </div>
      <p className="count-muted">{t("Leave both times empty to run at any hour. The skip time keeps downloads that are still arriving out.")}</p>
      <div className="toolbar">
        <Button variant="primary" onClick={() => void save()}>{t("Save")}</Button>
        <Button variant="secondary" disabled={!config.configured || auto.folders.length === 0} onClick={() => run(true)}>{t("Preview a pass")}</Button>
        <Button variant="secondary" disabled={!config.configured || auto.folders.length === 0} onClick={() => run(false)}>{t("Run now")}</Button>
      </div>
      {auto.last_run && auto.last_result && (
        <p className="count-muted">{t("Last pass")}{" "}{new Date(auto.last_run).toLocaleString()}: {passSummary(auto.last_result)}.</p>
      )}
      {preview && (
        <div>
          <h3>{preview.dry_run ? t("Preview") : t("Sent")}</h3>
          <p className="count-muted">{passSummary(preview)}</p>
          {preview.planned && preview.planned.length > 0 && (
            <table className="data-table">
              <thead><tr><th>{t("File")}</th><th>{t("Use case")}</th><th>{t("Rule")}</th></tr></thead>
              <tbody>
                {preview.planned.map((p) => (
                  <tr key={`${p.path}:${p.use_case}`}>
                    <td><PathLink path={p.path} /></td>
                    <td>{config.use_cases.find((u) => u.id === p.use_case)?.title ?? p.use_case}</td>
                    <td>{p.route ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

// ── Jobs ─────────────────────────────────────────────────────────────────────

function JobsView() {
  const [data, setData] = useState<{ jobs: NoctifluxJob[]; counts: Record<string, number>; bytes_saved: number } | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  const reload = useCallback(() => {
    fetchNoctifluxJobs(filter || undefined).then(setData).catch((err) => setError(errorText(err)));
  }, [filter]);
  useEffect(() => {
    reload();
  }, [reload]);

  const active = (data?.counts.sent ?? 0) + (data?.counts.processing ?? 0);
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => {
      void refreshNoctifluxJobs().then(reload).catch(() => undefined);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [active, reload]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    }
    reload();
  }

  function replace(job: NoctifluxJob) {
    confirm({
      title: `Replace ${baseName(job.local_path)}?`,
      detail: "The original moves to _delete-canidates through the transaction ledger and the result takes its place.",
      action: "Replace original",
      danger: true,
      run: () => act(() => applyNoctifluxJob(job.id, "replace")),
    });
  }

  const counts = data?.counts ?? {};
  return (
    <div>
      {dialog}
      {error && <WorkIssue message={error} />}
      <div className="toolbar">
        <Button variant="secondary" onClick={() => void act(() => refreshNoctifluxJobs())}>{t("Check now")}</Button>
        <label>
          {t("Show")}{" "}
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">{t("Everything")}</option>
            <option value="verified">{t("Ready for review (")}{counts.verified ?? 0})</option>
            <option value="sent,processing">{t("Running (")}{active})</option>
            <option value="failed,error,rejected,no_output">{t("Problems (")}{(counts.failed ?? 0) + (counts.error ?? 0) + (counts.rejected ?? 0) + (counts.no_output ?? 0)})</option>
            <option value="applied">{t("Applied (")}{counts.applied ?? 0})</option>
          </select>
        </label>
        <span className="count-muted" role="status">{t("Saved so far by replacing originals:")}{" "}{bytes(data?.bytes_saved ?? 0)}</span>
      </div>
      {data && data.jobs.length === 0 && <p className="empty">{t("No jobs yet. Send files from the Send tab, or from Space recovery.")}</p>}
      {data && data.jobs.length > 0 && (
        <table className="data-table">
          <thead><tr><th>{t("File")}</th><th>{t("Use case")}</th><th>{t("State")}</th><th>{t("Before")}</th><th>{t("After")}</th><th>{t("Checks")}</th><th /></tr></thead>
          <tbody>
            {data.jobs.map((job) => (
              <tr key={job.id}>
                <td><PathLink path={job.local_path} /></td>
                <td>{job.use_case.replace(/_/g, " ")}<div className="count-muted">{MODE_LABEL[job.mode]}</div></td>
                <td className="u-nowrap">{STATE_LABEL[job.state] ?? job.state}{job.failure && <div className="count-muted">{job.failure}</div>}</td>
                <td className="u-nowrap">{bytes(job.original_bytes)}</td>
                <td className="u-nowrap">{bytes(job.final_bytes)}</td>
                <td>
                  {job.verify?.checks.map((c) => (
                    <div key={c.check} className="count-muted">{c.ok === true ? "✓" : c.ok === false ? "✗" : "?"} {c.detail}</div>
                  ))}
                </td>
                <td className="u-nowrap">
                  {job.state === "verified" && (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => void act(() => applyNoctifluxJob(job.id, "beside"))}>{t("Keep beside")}</Button>
                      <Button size="sm" variant="primary" onClick={() => replace(job)}>{t("Replace")}</Button>
                    </>
                  )}
                  {["verified", "rejected", "no_output", "failed", "error", "sent", "processing"].includes(job.state) && (
                    <Button size="sm" variant="ghost" onClick={() => void act(() => discardNoctifluxJob(job.id))}>{t("Discard")}</Button>
                  )}
                  {["failed", "error", "rejected", "no_output", "discarded"].includes(job.state) && (
                    <Button size="sm" variant="ghost" onClick={() => void act(() => retryNoctifluxJob(job.id))}>{t("Retry")}</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── Send selected Library items ──────────────────────────────────────────────

/** "Send to Noctiflux…" for a set of selected files. Renders nothing until a server is set up. */
export function SendToNoctifluxButton({ paths, onSent }: { paths: string[]; onSent?: (sent: number) => void }) {
  const [config, setConfig] = useState<NoctifluxConfig | null>(null);
  const [open, setOpen] = useState(false);
  const [useCase, setUseCase] = useState("routed");
  const [preview, setPreview] = useState<SendResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchNoctiflux().then(setConfig).catch(() => setConfig(null));
  }, []);

  const body = useCallback(
    (dryRun: boolean) =>
      useCase === "routed"
        ? { paths, routed: true, dry_run: dryRun, confirm_live: !dryRun }
        : { paths, use_case: useCase, dry_run: dryRun, confirm_live: !dryRun },
    [paths, useCase],
  );

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setError(null);
    sendToNoctiflux(body(true)).then(setPreview).catch((err) => setError(errorText(err)));
  }, [open, body]);

  if (!config?.configured || config.air_gap) return null;

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const r = await sendToNoctiflux(body(false));
      onSent?.(r.sent ?? 0);
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{t("Send to Noctiflux…")}</Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={`Send ${count(paths.length, "item")} to Noctiflux`}
        description={t("Results go to the Noctiflux output folder first. Follow them under Automation, Noctiflux.")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>{t("Cancel")}</Button>
            <Button variant="primary" disabled={busy || !preview?.files} onClick={() => void send()}>
              {t("Send")}{" "}{count(preview?.files ?? 0, "job")}
            </Button>
          </>
        }
      >
        <label className="form-field">
          {t("Process with")}{" "}
          <select value={useCase} onChange={(e) => setUseCase(e.target.value)}>
            <option value="routed">{t("My routing rules")}</option>
            {config.use_cases.map((u) => <option key={u.id} value={u.id}>{u.title}</option>)}
          </select>
        </label>
        {error && <WorkIssue message={error} />}
        {preview && (
          <p className="count-muted" role="status">
            {count(preview.files ?? 0, "job")}, {bytes(preview.original_bytes)} in
            {preview.estimated_saving ? `, about ${bytes(preview.estimated_saving)} saved if every result is kept` : ""}.
          </p>
        )}
      </Dialog>
    </>
  );
}
