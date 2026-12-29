import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  controlScanJob,
  fetchJob,
  fetchJobEvents,
  fetchJobs,
  fetchRun,
  fetchSystemMetrics,
  jobEventsUrl,
  startScan,
} from "../api/client";
import { useLibraryRoot } from "../hooks/useLibraryRoot";
import { formatDiskFree, formatGb, formatPct } from "../utils/format";
import {
  dedupeProgressEvents,
  formatDuration,
  formatPhaseLabel,
  loadCachedJobEvents,
  progressEventKey,
  saveCachedJobEvents,
  dedupeLogLines,
} from "../utils/scanDisplay";
import type { JobHistoryEntry, JobSnapshot, ProgressEvent, RunSummary, SystemMetrics } from "../types";
import { Button } from "../ui";
import { AiAnalyzer } from "./AiAnalyzer";
import { FlowEditor } from "./FlowEditor";
import { PhaseProgressBar, latestPhaseProgress, phasesFromEvents } from "./PhaseProgressBar";
import { ScanHistory } from "./ScanHistory";
import { ProcessDiagnostics, type LogLine as ImportedLogLine } from "./ProcessDiagnostics";
import { ReorderableSections } from "./ReorderableSections";
import { useContextSidebar } from "./ContextSidebar";
import { FolderPicker } from "./FolderPicker";
import { PathField } from "./scan/PathField";
import { LOG_LEVEL_FILTERS, applyLogLevelFilter, formatLogEvent, isLogEvent, type LogLevelFilter, type LogLine } from "./scan/scanLog";
import {
  REFERENCE_MODE_STORAGE,
  REFERENCE_ROOTS_STORAGE,
  loadInitialPauseBetweenPhases,
  loadInitialReferenceMode,
  loadInitialReferenceRoots,
  loadInitialSkipPhases,
} from "./scan/scanSetupStorage";
import { appendPathLine } from "../utils/folderPicker";
import { count } from "../utils/format";


import { t } from "../i18n";
type PickerTarget = { field: "root" | "staging" | "extra" | "reference"; title: string };

interface Props {
  onRunComplete?: (stamp: string) => void;
}

const ACTIVE_STATUSES = ["running", "paused", "pause_pending", "stop_pending"];



export function ScanPanel({ onRunComplete }: Props) {
  const [workspace, setWorkspace] = useState<"setup" | "monitor" | "diagnostics" | "all">("setup");
  const libraryRoot = useLibraryRoot();
  const { query: sidebarQuery } = useContextSidebar();
  const [root, setRoot] = useState(libraryRoot);
  const [stagingRoot, setStagingRoot] = useState("");
  const [extraRoots, setExtraRoots] = useState("");
  const [referenceRoots, setReferenceRoots] = useState(loadInitialReferenceRoots);
  const [picker, setPicker] = useState<PickerTarget | null>(null);
  const [referenceDedupe, setReferenceDedupe] = useState(loadInitialReferenceMode);
  const [pauseBetweenPhases, setPauseBetweenPhases] = useState(loadInitialPauseBetweenPhases);
  const [skipPhases, setSkipPhases] = useState<string[]>(loadInitialSkipPhases);
  useEffect(() => {
    try {
      localStorage.setItem("audiotheca.scanFlowDraft.v1", JSON.stringify({ skipPhases, pauseBetweenPhases }));
    } catch { /* The scan draft still works for the current tab. */ }
  }, [skipPhases, pauseBetweenPhases]);
  const [job, setJob] = useState<JobSnapshot | null>(null);
  const [events, setEvents] = useState<ProgressEvent[]>([]);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [completedSummary, setCompletedSummary] = useState<RunSummary | null>(null);
  const [logLevelFilter, setLogLevelFilter] = useState<LogLevelFilter>("all");
  const [logSearch, setLogSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [stagingDay, setStagingDay] = useState(false);
  const [liveConfirmOpen, setLiveConfirmOpen] = useState(false);
  const [liveConfirmText, setLiveConfirmText] = useState("");
  const [retry, setRetry] = useState<{ id: string; root: string; live: boolean; options: Record<string, unknown> } | null>(null);
  const [verboseLog, setVerboseLog] = useState(false);
  const [importedLogLines, setImportedLogLines] = useState<ImportedLogLine[]>([]);
  const logRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsLiveRef = useRef(false);
  const activeStream = useRef("");
  const eventsOffsetRef = useRef(0);

  useEffect(() => {
    setRoot(libraryRoot);
  }, [libraryRoot]);

  useEffect(() => {
    try {
      localStorage.setItem(REFERENCE_ROOTS_STORAGE, referenceRoots);
      localStorage.setItem(
        REFERENCE_MODE_STORAGE,
        referenceDedupe ? "keep_reference" : "",
      );
    } catch {
      /* ignore */
    }
  }, [referenceRoots, referenceDedupe]);

  const applyEvent = useCallback(
    (event: ProgressEvent) => {
      if (event.type === "system_metrics") {
        setMetrics(event as SystemMetrics);
        return;
      }
      setEvents((prev) => {
        const key = progressEventKey(event);
        if (prev.some((e) => progressEventKey(e) === key)) return prev;
        return dedupeProgressEvents([...prev, event].slice(-500));
      });
      if (event.type === "phase_start") {
        setJob((j) => (j ? { ...j, current_phase: event.phase ?? j.current_phase } : j));
      }
      if (event.type === "phase_finish" && event.phase) {
        setJob((j) => j ? { ...j, last_completed_phase: event.phase } : j);
      }
      if (event.type === "phase_paused") {
        setJob((j) => (j ? { ...j, status: j.status === "stop_pending" ? j.status : "paused", current_phase: event.phase ?? null } : j));
      }
      if (event.type === "phase_resumed") {
        setJob((j) => (j && j.status !== "stop_pending" ? { ...j, status: "running" } : j));
      }
      if (event.type === "live_preflight" || event.type === "live_actions_started" || event.type === "live_actions_finished") {
        const live_actions = event.type === "live_preflight" ? "awaiting_approval"
          : event.type === "live_actions_started" ? "applying" : "finished";
        setJob((j) => j ? { ...j, live_actions } : j);
      }
      if (event.type === "control_ack" && event.action === "continue") {
        setJob((j) => (j && j.status !== "stop_pending" ? { ...j, status: "running" } : j));
      }
      if (event.type === "job_done" && event.stamp) {
        setJob((j) =>
          j ? { ...j, status: "done", stamp: event.stamp ?? null, current_phase: null } : j,
        );
        void fetchRun(event.stamp).then(setCompletedSummary).catch(() => setCompletedSummary(null));
        void onRunComplete?.(event.stamp);
      }
      if (event.type === "job_failed" || event.type === "job_stopped") {
        setJob((j) =>
          j
            ? {
                ...j,
                status: event.type === "job_stopped" ? "stopped" : "failed",
                error: event.error ?? "Scan ended",
                stamp: event.stamp ?? j.stamp,
              }
            : j,
        );
        if (event.stamp) {
          void fetchRun(event.stamp).then(setCompletedSummary).catch(() => setCompletedSummary(null));
          void onRunComplete?.(event.stamp);
        }
        setError(event.error ?? null);
      }
    },
    [onRunComplete],
  );

  const pullEvents = useCallback(
    async (jobId: string, reset = false) => {
      const after = reset ? 0 : eventsOffsetRef.current;
      try {
        const res = await fetchJobEvents(jobId, after);
        if (activeStream.current !== jobId) return;
        if (res.missed && eventsOffsetRef.current < (res.oldest ?? 0)) {
          setError("Earlier log events expired. Showing the retained history.");
          eventsOffsetRef.current = res.oldest ?? 0;
        }
        for (const event of res.events) {
          if (event.sequence != null) {
            if (event.sequence < eventsOffsetRef.current) continue;
            eventsOffsetRef.current = event.sequence + 1;
          }
          applyEvent(event);
        }
        eventsOffsetRef.current = Math.max(eventsOffsetRef.current, res.next_cursor ?? res.total);
      } catch {
        // The next poll can retry from the last delivered event.
      }
    },
    [applyEvent],
  );

  const connectWs = useCallback(
    (jobId: string) => {
      activeStream.current = jobId;
      wsRef.current?.close();
      void (async () => {
        const url = await jobEventsUrl(jobId);
        if (activeStream.current !== jobId) return;
        const ws = new WebSocket(url);
        wsRef.current = ws;
        ws.onopen = () => {
          if (wsRef.current !== ws || activeStream.current !== jobId) return;
          setError(null);
          wsLiveRef.current = true;
          void pullEvents(jobId, eventsOffsetRef.current === 0);
        };
        ws.onmessage = (msg) => {
          if (wsRef.current !== ws || activeStream.current !== jobId) return;
          const event = JSON.parse(msg.data) as ProgressEvent;
          if (event.sequence != null) {
            if (event.sequence < eventsOffsetRef.current) return;
            if (event.sequence > eventsOffsetRef.current) {
              void pullEvents(jobId);
              return;
            }
            eventsOffsetRef.current = event.sequence + 1;
          }
          applyEvent(event);
        };
        ws.onerror = () => {
          if (wsRef.current !== ws) return;
          wsLiveRef.current = false;
          setError("WebSocket disconnected — polling progress via API");
        };
        ws.onclose = () => {
          if (wsRef.current !== ws) return;
          wsLiveRef.current = false;
        };
      })().catch(() => { if (activeStream.current === jobId) wsLiveRef.current = false; });
    },
    [applyEvent, pullEvents],
  );

  const attachActiveJob = useCallback(
    async (active: JobSnapshot, resetEvents = true) => {
      setJob(active);
      if (resetEvents || activeStream.current !== active.job_id) {
        const cached = loadCachedJobEvents(active.job_id);
        eventsOffsetRef.current = 0;
        setEvents(cached);
      }
      connectWs(active.job_id);
    },
    [connectWs],
  );

  useEffect(() => {
    if (!job?.job_id || !ACTIVE_STATUSES.includes(job.status)) return;
    let current = true;
    const timer = setInterval(() => {
      void fetchSystemMetrics(job.root).then((next) => { if (current) setMetrics(next); }).catch(() => undefined);
    }, 3000);
    return () => { current = false; clearInterval(timer); };
  }, [job?.status, job?.job_id, job?.root]);

  useEffect(() => {
    if (!job?.job_id || !ACTIVE_STATUSES.includes(job.status)) return;
    const timer = setInterval(() => {
      void fetchJob(job.job_id)
        .then((snap) => setJob((prev) => prev?.job_id === snap.job_id ? { ...prev, ...snap } : prev))
        .catch(async () => {
          // A failed list is "unknown", not "no scan": keep the view and try again next tick.
          const jobs = await fetchJobs().catch(() => null);
          if (!jobs) return;
          const active = jobs.find((j) => ACTIVE_STATUSES.includes(j.status));
          if (active) {
            await attachActiveJob(active, false);
          } else if (!wsLiveRef.current) {
            setJob(null);
            setEvents([]);
            setError("Scan session ended (API restarted). Start a new scan.");
          }
        });
      if (!wsLiveRef.current || wsRef.current?.readyState !== WebSocket.OPEN) {
        void pullEvents(job.job_id);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [job?.job_id, job?.status, attachActiveJob, pullEvents]);

  useEffect(() => {
    fetchJobs()
      .then((jobs) => {
        const active = jobs.find((j) => ACTIVE_STATUSES.includes(j.status));
        if (!active) return;
        void attachActiveJob(active, true);
      })
      .catch(() => undefined);
  }, [attachActiveJob]);

  useEffect(() => () => { activeStream.current = ""; wsRef.current?.close(); wsRef.current = null; }, []);

  // Events can arrive many times a second; write the session cache once they settle,
  // and once more when the panel closes so the last few are not lost.
  const cacheState = useRef<{ jobId: string; events: ProgressEvent[] } | null>(null);
  useEffect(() => {
    const jobId = job?.job_id;
    if (!jobId) return;
    cacheState.current = { jobId, events };
    const timer = window.setTimeout(() => saveCachedJobEvents(jobId, events), 750);
    return () => window.clearTimeout(timer);
  }, [job?.job_id, events]);
  useEffect(
    () => () => {
      const pending = cacheState.current;
      if (pending) saveCachedJobEvents(pending.jobId, pending.events);
    },
    [],
  );

  const splitRoots = (value: string) => value.split(/[\n,;]+/).map((item) => item.trim()).filter(Boolean);
  const selectedReferenceRoots = referenceDedupe ? splitRoots(referenceRoots) : [];
  const launchRoot = retry?.root ?? root;
  const launchOptions = retry?.options ?? {
    pause_between_phases: pauseBetweenPhases,
    skip_phases: skipPhases,
    staging_root: stagingRoot.trim(),
    extra_scan_roots: splitRoots(extraRoots),
    verbose_log: verboseLog,
    ...(selectedReferenceRoots.length ? {
      reference_roots: selectedReferenceRoots, reference_mode: "keep_reference" as const,
    } : {}),
  };
  const launchSkipped = Array.isArray(launchOptions.skip_phases) ? launchOptions.skip_phases : [];

  async function handleStart(live = false) {
    if (live && liveConfirmText.trim().toUpperCase() !== "STAGE LIVE") {
      setError('Type STAGE LIVE in the confirmation box to proceed');
      return;
    }
    setStarting(true);
    setError(null);
    setEvents([]);
    setMetrics(null);
    try {
      const snapshot = await startScan({
        dry_run: !live,
        confirm_live: live || undefined,
        root: launchRoot,
        scan_options: { ...launchOptions, approve_live_actions: live },
      });
      setJob(snapshot);
      setWorkspace("monitor");
      setLiveConfirmOpen(false);
      setLiveConfirmText("");
      setRetry(null);
      eventsOffsetRef.current = 0;
      setEvents([]);
      connectWs(snapshot.job_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start scan");
    } finally {
      setStarting(false);
    }
  }

  function prepareRetry(record: JobHistoryEntry) {
    if (!record.root || !record.scan_options_json) return;
    try {
      const options: unknown = JSON.parse(record.scan_options_json);
      if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("Invalid scan settings");
      setRetry({ id: record.job_id, root: record.root, live: !record.dry_run, options: options as Record<string, unknown> });
      setLiveConfirmOpen(false);
      setLiveConfirmText("");
      setWorkspace("setup");
    } catch {
      setError("Saved scan settings could not be read.");
    }
  }

  async function handleControl(action: "pause" | "stop" | "continue") {
    if (!job) return;
    try {
      const snap = await controlScanJob(job.job_id, action);
      setJob((j) => (j ? { ...j, ...snap } : j));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Control failed");
    }
  }

  const activePhase =
    job?.current_phase ??
    [...events].reverse().find((e) => e.type === "phase_start")?.phase;
  const latestProgress = latestPhaseProgress(events, activePhase);
  const isActive = job != null && ACTIVE_STATUSES.includes(job.status);
  const paused = job?.status === "paused";
  const pausePending = job?.status === "pause_pending";
  const stopPending = job?.status === "stop_pending";
  const showContinue = paused;
  const livePreflight = [...events].reverse().find((event) => event.type === "live_preflight");
  const phaseState = useMemo(() => phasesFromEvents(events), [events]);
  const logLines = useMemo(() => {
    const lines = events.filter(isLogEvent).map(formatLogEvent);
    const merged: LogLine[] = importedLogLines.length
      ? [
          ...importedLogLines.map((line, i) => ({
            text: line.text,
            level: line.level,
            kind: "generic" as const,
            key: `import-${i}-${line.text.slice(0, 40)}`,
          })),
          ...lines,
        ]
      : lines;
    const q = (logSearch || sidebarQuery).trim().toLowerCase();
    const searched = q ? merged.filter((line) => line.text.toLowerCase().includes(q)) : merged;
    return dedupeLogLines(applyLogLevelFilter(searched, logLevelFilter).slice(-400));
  }, [events, importedLogLines, sidebarQuery, logSearch, logLevelFilter]);

  useEffect(() => {
    if (!autoScroll || !logRef.current) return;
    logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logLines, autoScroll]);

  function handleCopyLog() {
    const text = logLines.map((l) => l.text).join("\n");
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }

  function handleDownloadLog() {
    const header = job ? [
      `Job ${job.job_id} · ${job.status}`,
      job.error ?? "",
      `Last completed phase: ${job.last_completed_phase ?? "Unavailable"}`,
      `Report: ${job.stamp ?? "Unavailable"}`,
      "",
    ] : [];
    const text = [...header, ...logLines.map((l) => l.text)].join("\n");
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audiotheca-scan-log-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function buildScanSections() {
    return [
      {
        id: "flow",
        title: "Processing flow",
        subtitle: "Toggle phases — restructure ON/OFF controls route planning",
        group: "pipeline",
        groupTitle: "Pipeline setup",
        content: (
          <FlowEditor
            skipPhases={skipPhases}
            pauseBetweenPhases={pauseBetweenPhases}
            onSkipPhasesChange={setSkipPhases}
            onPauseChange={setPauseBetweenPhases}
            activePhase={activePhase}
          />
        ),
      },
      {
        id: "paths",
        title: "Library paths",
        subtitle: "Root, staging, and extra scan trees",
        group: "pipeline",
        content: (
          <div className="field-stack">
            <PathField
              label={t("Library root")}
              value={root}
              onChange={setRoot}
              browseLabel="Choose library root folder"
              onBrowse={() => setPicker({ field: "root", title: "Choose library root" })}
            />
            <PathField
              label={t("Alternate staging root")}
              placeholder={t("e.g. D:\\audiotheca_staging")}
              value={stagingRoot}
              onChange={setStagingRoot}
              browseLabel="Choose alternate staging root folder"
              onBrowse={() => setPicker({ field: "staging", title: "Choose alternate staging root" })}
            />
            <PathField
              label={t("Extra scan roots")}
              multiline
              placeholder={t("Z:\\other_library")}
              value={extraRoots}
              onChange={setExtraRoots}
              browseLabel="Add extra scan root folder"
              onBrowse={() => setPicker({ field: "extra", title: "Add extra scan root" })}
            />
            <label className="checkbox-inline" title={t("Compare scan library against canonical reference trees (Phase 2b)")}>
              <input
                type="checkbox"
                checked={referenceDedupe}
                onChange={(e) => setReferenceDedupe(e.target.checked)}
              />
              {t("Reference dedupe (keep reference copies)")}
            </label>
            {referenceDedupe && (
              <PathField
                label={t("Reference library roots")}
                multiline
                placeholder={t("Z:\\canonical_library")}
                value={referenceRoots}
                onChange={setReferenceRoots}
                browseLabel="Add reference library root folder"
                onBrowse={() => setPicker({ field: "reference", title: "Add reference library root" })}
              />
            )}
          </div>
        ),
      },
      {
        id: "controls",
        title: "Run controls",
        subtitle: "Start, pause, stop",
        group: "run",
        groupTitle: "Scan execution",
        content: (
          <>
            <p>
              <strong>{t("Next run")}</strong> · {root || t("Default library")}{" "}{t("· Malware heuristics")}{" "}{skipPhases.includes("malware_scan") ? "off" : "on"}
              {" · "}{pauseBetweenPhases ? t("Pause after phases") : t("Scan continuously")}
              {t(" · Staging: ")}{stagingRoot.trim() || t("Library default")}
            </p>
            <details>
              <summary>{t("Next-run settings")}</summary>
              <dl>
                <dt>{t("Additional roots")}</dt><dd>{extraRoots.trim() || t("None")}</dd>
                <dt>{t("Reference roots")}</dt><dd>{referenceDedupe ? referenceRoots.trim() || t("None selected") : t("Off")}</dd>
                <dt>{t("Skipped phases")}</dt><dd>{skipPhases.length ? skipPhases.map(formatPhaseLabel).join(", ") : t("None")}</dd>
                <dt>{t("File actions")}</dt><dd>{t("Dry runs write reports. Live runs require approval before staging, moves, or purge.")}</dd>
              </dl>
            </details>
            {retry && (
              <div className="banner dry">
                <strong>{t("Retry")}{" "}{retry.id}</strong> · {retry.root} · {retry.live ? t("Live") : t("Dry run")}
                <details><summary>{t("Saved options")}</summary><pre>{JSON.stringify(retry.options, null, 2)}</pre></details>
                <Button variant="ghost" onClick={() => { setRetry(null); setLiveConfirmOpen(false); }}>{t("Use next-run draft")}</Button>
              </div>
            )}
            <div className="toolbar">
              <Button
                variant="primary"
                disabled={starting || isActive || retry?.live === true}
                title={t("Queue a dry-run scan — no files moved; reports written to dedupe_reports")}
                onClick={() => void handleStart(false)}
              >
                {starting && !liveConfirmOpen ? t("Starting…") : t("Start dry-run scan")}
              </Button>
              <label className="checkbox-inline staging-day-toggle" title={t("Enable live staging with extra safety checkpoints")}>
                <input type="checkbox" checked={stagingDay} onChange={(e) => setStagingDay(e.target.checked)} />
                {t("Staging day (live)")}
              </label>
              <label
                className="checkbox-inline"
                title={t("Emit step-level events (function/sub-step) into the progress log")}
              >
                <input type="checkbox" checked={verboseLog} onChange={(e) => setVerboseLog(e.target.checked)} />
                {t("Verbose step log")}
              </label>
              {(stagingDay || retry?.live) && retry?.live !== false && (
                <Button
                  variant="danger"
                  disabled={starting || isActive}
                  title={t("Filesystem changes — moves, quarantine, duplicate staging")}
                  onClick={() => setLiveConfirmOpen(true)}
                >
                  {t("Start LIVE staging run")}
                </Button>
              )}
              {isActive && (
                <>
                  <Button
                    variant="secondary"
                    disabled={pausePending || paused}
                    title={t("Finish the current phase, then wait for you to continue")}
                    onClick={() => void handleControl("pause")}
                  >
                    {pausePending ? t("Pause pending…") : t("Pause at next checkpoint")}
                  </Button>
                  <Button
                    variant="danger"
                    disabled={stopPending}
                    title={t("Finish the current phase, then stop the scan job")}
                    onClick={() => void handleControl("stop")}
                  >
                    {stopPending ? t("Stop pending…") : t("Stop at next checkpoint")}
                  </Button>
                  {(paused || showContinue) && (
                    <Button variant="primary" onClick={() => void handleControl("continue")}>
                      {activePhase === "Approve live file actions" ? t("Approve live file actions") : t("Continue scan")}
                    </Button>
                  )}
                </>
              )}
            </div>
            {error && <div className="error">{error}</div>}
            {pausePending && !paused && (
              <div className="banner dry">
                {t("Pause requested — finishing current item/phase (")}<strong>{formatPhaseLabel(activePhase)}</strong>).
              </div>
            )}
            {stopPending && !paused && (
              <div className="banner live">
                {t("Stop requested — run will end after the current checkpoint (")}<strong>{formatPhaseLabel(activePhase)}</strong>).
              </div>
            )}
            {paused && (
              <div className="banner dry">
                {activePhase === "Approve live file actions"
                  ? t("Discovery finished. Inspect the live preflight in the log and approve file actions, or stop to keep the library unchanged.")
                  : <>{t("Paused at")}{" "}<strong>{formatPhaseLabel(activePhase)}</strong>{t(". Review progress, then continue or stop.")}</>}
                {activePhase === "Approve live file actions" && livePreflight && (
                  <p>{count(livePreflight.duplicate_groups, "duplicate group")} · {count(livePreflight.staging_candidates, "staging candidate")} · {count(livePreflight.restructure_routes, "planned route")}{" "}{t("· Empty-folder purge")}{" "}{livePreflight.purge_enabled ? "on" : "off"}</p>
                )}
              </div>
            )}
            {stagingDay && !isActive && (
              <div className="banner live staging-banner">
                <strong>{t("Staging day mode")}</strong>{" "}{t("— live runs will move files, stage duplicates, and apply restructure when enabled. Always dry-run first and review CSV reports.")}
              </div>
            )}
            {liveConfirmOpen && (
              <div className="live-confirm-panel">
                <h4>{t("Confirm LIVE staging run")}</h4>
                <ul className="live-warn-list">
                  <li>{t("Library:")}{" "}{launchRoot || t("Default library")}</li>
                  <li>{t("Staging:")}{" "}{String(launchOptions.staging_root || "Library default")}</li>
                  <li>{t("Files will be moved on disk — not reversible without backups.")}</li>
                  {!launchSkipped.includes("duplicates") && <li>{t("Duplicates may be staged to")}{" "}<code>_delete-canidates</code>.</li>}
                  {!launchSkipped.includes("quarantine") && !launchSkipped.includes("restructure") && !launchSkipped.includes("restructure_live") && (
                    <li>{t("OS-lane items route to")}{" "}<code>_mac</code> / <code>_linux</code> / <code>_windows</code>.</li>
                  )}
                  <li>{t("Discovery pauses for a separate approval before any live file actions.")}</li>
                  <li>{t("Malware heuristics")}{" "}{launchSkipped.includes("malware_scan") ? "off" : "on"} · {launchOptions.pause_between_phases ? t("Pause after phases") : t("Scan continuously")}</li>
                  {launchSkipped.length > 0 && <li>{t("Skipped phases:")}{" "}{launchSkipped.map(formatPhaseLabel).join(", ")}</li>}
                </ul>
                <label className="context-field">
                  <span className="context-label">{t("Type STAGE LIVE to confirm")}</span>
                  <input
                    type="text"
                    className="field-input"
                    value={liveConfirmText}
                    onChange={(e) => setLiveConfirmText(e.target.value)}
                    autoComplete="off"
                  />
                </label>
                <div className="toolbar">
                  <Button variant="danger" disabled={starting} onClick={() => void handleStart(true)}>
                    {starting ? t("Starting…") : t("Execute LIVE run")}
                  </Button>
                  <Button variant="ghost" onClick={() => setLiveConfirmOpen(false)}>
                    {t("Cancel")}
                  </Button>
                </div>
              </div>
            )}
          </>
        ),
      },
      {
        id: "process-diagnostics",
        title: "Process diagnostics",
        subtitle: "Hard-reset rogue engines, inspect listeners, load past session logs",
        group: "run",
        content: (
          <ProcessDiagnostics
            onLoadPastLog={(lines) => {
              setImportedLogLines(lines);
            }}
          />
        ),
      },
      {
        id: "phase-progress",
        title: "Pipeline progress",
        subtitle: "Phase indicators for the active scan",
        group: "run",
        hidden: !job,
        content: (
          <PhaseProgressBar
            key={job?.job_id}
            activePhase={activePhase ?? phaseState.active}
            completedPhases={phaseState.completed}
            isActive={isActive}
            status={job?.status}
            phaseStates={job?.phase_states}
            progress={isActive && !paused ? latestProgress : null}
            events={events}
          />
        ),
      },
      {
        id: "status",
        title: "Live status",
        subtitle: "Job progress and host metrics",
        group: "run",
        hidden: !job,
        content: job ? (
          <div className="scan-status">
            <p><strong>{isActive ? t("Running now") : t("Selected run")}</strong> · {job.dry_run ? t("Dry run") : t("Live")} · {job.root}
              {Array.isArray(job.scan_options?.skip_phases) && ` · Malware heuristics ${job.scan_options.skip_phases.includes("malware_scan") ? "off" : "on"}`}
            </p>
            {job.status === "failed" && (
              <div className="banner review" role="alert">
                <strong>{job.error ?? t("Scan failed")}</strong>
                {job.current_phase && <div>{t("Last phase ·")}{" "}{formatPhaseLabel(job.current_phase)}</div>}
                {job.last_completed_phase && <div>{t("Last completed ·")}{" "}{formatPhaseLabel(job.last_completed_phase)}</div>}
                <div>{job.stamp ? `Report reference · ${job.stamp}` : t("No report reference was recorded.")}</div>
                <div>{job.dry_run ? t("Dry run. No live file actions requested.")
                  : job.scan_options?.approve_live_actions && (!job.live_actions || job.live_actions === "awaiting_approval")
                    ? t("The engine did not reach live file execution.")
                    : t("File actions may have taken effect. Check the transaction ledger before retrying.")}</div>
                <Button variant="secondary" onClick={handleDownloadLog}>{t("Download diagnostics")}</Button>
              </div>
            )}
            {job.stamp && !isActive && (
              <div className="toolbar">
                <a href={`#/review/restructure?run=${encodeURIComponent(job.stamp)}`}>{t("Review restructure")}</a>
                <a href={`#/review/duplicates?run=${encodeURIComponent(job.stamp)}`}>{t("Review duplicates")}</a>
                <a href={`#/review/scene-renames?run=${encodeURIComponent(job.stamp)}`}>{t("Review scene renames")}</a>
                {!job.dry_run && <a href="#/system/environment?workspace=recovery">{t("Transaction history and recovery")}</a>}
              </div>
            )}
            {job.active_seconds != null && job.runtime_limit_seconds != null && (
              <p className="count-muted">
                {t("Active")}{" "}{formatDuration(job.active_seconds)}{" "}{t("· Paused")}{" "}{formatDuration(job.paused_seconds ?? 0)}
                {isActive && ` · Active budget remaining ${formatDuration(Math.max(0, job.runtime_limit_seconds - job.active_seconds))}`}
              </p>
            )}
            {isActive && job.worker_seen_at != null && (
              <p className="count-muted">{t("Worker last seen")}{" "}{formatDuration(Math.max(0, Date.now() / 1000 - job.worker_seen_at))} ago</p>
            )}
            <div className="kpi-grid">
              <div className="kpi">
                <div className="label">{t("Job")}</div>
                <div className="value kpi-mono" style={{ fontSize: "0.85rem" }}>
                  {job.job_id}
                </div>
              </div>
              <div className="kpi">
                <div className="label">{t("Status")}</div>
                <div className="value" style={{ fontSize: "1.1rem" }}>
                  {job.status}
                </div>
              </div>
              {activePhase && (
                <div className="kpi kpi-compact">
                  <div className="label">{t("Phase")}</div>
                  <div className="value" title={activePhase}>
                    {formatPhaseLabel(activePhase)}
                  </div>
                </div>
              )}
              {latestProgress && (
                <div className="kpi">
                  <div className="label">{t("Progress")}</div>
                  <div className="value" style={{ fontSize: "1rem" }}>
                    {latestProgress.done?.toLocaleString()} / {latestProgress.total?.toLocaleString()}
                    {latestProgress.pct != null ? ` (${latestProgress.pct}%)` : ""}
                  </div>
                </div>
              )}
            </div>
            {metrics && (
              <div className="kpi-grid metrics-grid u-mt-3" >
                {metrics.cpu_percent != null && (
                  <div className="kpi kpi-compact">
                    <div className="label">CPU{metrics.cpu_count ? ` (${metrics.cpu_count}c)` : ""}</div>
                    <div className="value">{formatPct(metrics.cpu_percent, 0)}</div>
                  </div>
                )}
                {metrics.ram_used_pct != null && (
                  <div className="kpi kpi-compact">
                    <div className="label">RAM</div>
                    <div className="value" title={`${formatGb(metrics.ram_used_gb)} / ${formatGb(metrics.ram_total_gb)}`}>
                      {formatPct(metrics.ram_used_pct, 0)}
                    </div>
                  </div>
                )}
                <div className="kpi kpi-compact">
                  <div className="label">{t("Disk free")}</div>
                  <div className="value" title={formatDiskFree(metrics)}>
                    {formatDiskFree(metrics)}
                  </div>
                </div>
                {metrics.disk_read_mb != null && (
                  <div className="kpi kpi-compact">
                    <div className="label">{t("Disk read")}</div>
                    <div className="value">{formatGb(metrics.disk_read_mb / 1024, 1)}</div>
                  </div>
                )}
                {metrics.disk_write_mb != null && (
                  <div className="kpi kpi-compact">
                    <div className="label">{t("Disk write")}</div>
                    <div className="value">{formatGb(metrics.disk_write_mb / 1024, 1)}</div>
                  </div>
                )}
                {metrics.network_latency_ms != null && (
                  <div className="kpi kpi-compact">
                    <div className="label">{t("NAS latency")}</div>
                    <div className="value">{Math.round(metrics.network_latency_ms)} ms</div>
                  </div>
                )}
              </div>
            )}
            {metrics?.bottleneck_hints && metrics.bottleneck_hints.length > 0 && (
              <ul className="metrics-warnings">
                {metrics.bottleneck_hints.map((hint) => (
                  <li key={hint}>{hint}</li>
                ))}
              </ul>
            )}
            {metrics?.volumes && metrics.volumes.length > 1 && (
              <div className="metrics-volumes count-muted" style={{ marginTop: "0.5rem", fontSize: "0.72rem" }}>
                {metrics.volumes.slice(0, 4).map((vol) => (
                  <div key={vol.mount}>
                    {vol.mount}: {formatGb(vol.free_gb, 1)}{" "}{t("free (")}{formatPct(vol.free_pct, 0)})
                  </div>
                ))}
              </div>
            )}
            {latestProgress?.detail && <p className="count-muted">{t("Current:")}{" "}{latestProgress.detail}</p>}
            {(job.status === "done" || job.status === "stopped") && job.stamp && (
              <p className="scan-done">
                {t("Run")}{" "}<code>{job.stamp}</code>{" "}{t("ready — open")}{" "}<strong>{t("Scan Audit")}</strong>{" "}{t("to review every target.")}
              </p>
            )}
          </div>
        ) : null,
      },
      {
        id: "ai-analyzer",
        title: "AI analyzer",
        subtitle: "Contextual lookup for unknown targets",
        group: "run",
        minBodyHeight: 220,
        content: <AiAnalyzer libraryRoot={root} events={events} />,
      },
      {
        id: "history",
        title: "Scan history",
        subtitle: "Every recorded scan job, including runs from before the last restart",
        group: "run",
        minBodyHeight: 200,
        content: <ScanHistory refreshKey={job?.status} onRetry={prepareRetry} />,
      },
      {
        id: "log",
        title: "Progress log",
        subtitle: "Full engine output — phase events, warnings, and detail lines",
        fullWidth: true,
        minBodyHeight: 320,
        hidden: !isActive && logLines.length === 0,
        content: (
          <div className="log-panel log-panel-full">
            <div className="log-toolbar">
              <div className="log-level-filters" role="group" aria-label={t("Log level")}>
                {LOG_LEVEL_FILTERS.map((level) => (
                  <button
                    key={level.id}
                    type="button"
                    className={`log-level-btn ${logLevelFilter === level.id ? "active" : ""}`}
                    title={level.title}
                    aria-pressed={logLevelFilter === level.id}
                    aria-label={level.title}
                    onClick={() => setLogLevelFilter(level.id)}
                  >
                    {level.label}
                  </button>
                ))}
              </div>
              <input
                className="field-input log-search-input"
                type="search"
                placeholder={t("Search log…")}
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                aria-label={t("Search progress log")}
              />
              <label className="checkbox-label" title={t("Keep the log pinned to the newest line")}>
                <input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} />
                {t("Auto-scroll")}
              </label>
              <Button variant="ghost" size="sm" title={t("Copy visible log lines")} onClick={handleCopyLog}>
                {copied ? t("Copied") : t("Copy")}
              </Button>
              <Button variant="ghost" size="sm" title={t("Download visible log lines as .txt")} onClick={handleDownloadLog}>
                {t("Download")}
              </Button>
              <span className="count-muted">{logLines.length} lines</span>
            </div>
            <div className="log-lines log-lines-fixed" ref={logRef}>
              {logLines.length > 0 ? (
                logLines.map((line) => (
                  <div
                    key={line.key ?? line.text}
                    className={`log-line log-${line.level} log-kind-${"kind" in line && line.kind ? line.kind : "generic"}${line.initializing ? " log-initializing" : ""}`}
                  >
                    {line.initializing && <span className="phase-init-spinner phase-init-spinner-inline" aria-hidden />}
                    {line.text}
                  </div>
                ))
              ) : (
                <div className="log-line log-detail">{t("Waiting for progress events…")}</div>
              )}
            </div>
          </div>
        ),
      },
    ];
  }

  const scanSections = buildScanSections();
  const groups = {
    setup: ["paths", "flow", "controls"],
    monitor: ["controls", "phase-progress", "status", "log"],
    diagnostics: ["history", "process-diagnostics", "ai-analyzer"],
  };
  const panels = workspace === "all" ? scanSections : groups[workspace].flatMap(id => scanSections.filter(section => section.id === id));

  return (
    <div className="scan-workspace">
      <nav className="home-switch" aria-label={t("Scan workspaces")}>
        {([["setup", "Setup"], ["monitor", "Activity"], ["diagnostics", "Diagnostics"], ["all", "All panels"]] as const).map(([id, label]) =>
          <button key={id} aria-pressed={workspace === id} onClick={() => setWorkspace(id)}>{label}</button>)}
      </nav>
      {workspace === "setup" && <div className="scan-mode-note">
        <strong>{t("Dry run by default")}</strong><span>{t("Scans write a local report. Staging day requires confirmation before moving library files.")}</span>
      </div>}

      {completedSummary && (
        <div className="banner u-mb-3" >
          {t("Run")}{" "}<code>{completedSummary.stamp}</code> {job?.status === "failed" || job?.status === "stopped" ? "partial" : "complete"} —{" "}
          {(completedSummary.scan_failures ?? 0) > 0 && (
            <span>{count(completedSummary.scan_failures, "scan failure")} · </span>
          )}
          {completedSummary.cache_hits > 0 && <span>{completedSummary.cache_hits}{" "}{t("cache hits ·")}{" "}</span>}
          {(completedSummary.coverage_gaps ?? 0) > 0 && (
            <span>{count(completedSummary.coverage_gaps, "coverage gap")} · </span>
          )}
          {t("Open the")}{" "}<strong>{t("Skipped files")}</strong>{" "}{t("tab to review and rescan selected paths.")}
        </div>
      )}

      <FolderPicker
        open={picker !== null}
        onOpenChange={(open) => { if (!open) setPicker(null); }}
        title={picker?.title ?? t("Choose folder")}
        initialPath={picker?.field === "root" ? root : picker?.field === "staging" ? stagingRoot : ""}
        onSelect={(path) => {
          if (picker?.field === "root") setRoot(path);
          else if (picker?.field === "staging") setStagingRoot(path);
          else if (picker?.field === "extra") setExtraRoots((prev) => appendPathLine(prev, path));
          else if (picker?.field === "reference") setReferenceRoots((prev) => appendPathLine(prev, path));
        }}
      />
      <ReorderableSections key={workspace} layoutId={workspace === "all" ? "scan" : `scan-${workspace}`} layout="stack" sections={panels} />
    </div>
  );
}
