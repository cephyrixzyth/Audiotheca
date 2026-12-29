import { useEffect, useState } from "react";

import { SCAN_FLOW_PHASES } from "../flows/scanFlow";

import {
  formatDuration,
  formatPhaseLabel,
  isProgressStale,
  phasesAwaitingProgress,
  progressStaleSeconds,
  resolveFlowPhase,
} from "../utils/scanDisplay";



import { t } from "../i18n";
export interface PhaseProgressState {

  done?: number;

  total?: number;

  pct?: number;

  detail?: string;

  phase?: string;

  unit?: string;

  eta_s?: number | null;

  ts?: string;

  heartbeat?: boolean;
  workers_busy?: number | null;

}



interface Props {

  activePhase?: string | null;

  completedPhases?: string[];

  isActive?: boolean;
  status?: string;
  phaseStates?: Record<string, string>;

  progress?: PhaseProgressState | null;

  events?: { type: string; phase?: string; ts?: string; heartbeat?: boolean }[];

}



/** Numeric progress within the active phase (done/total bar). */

export function PhaseLinearProgress({

  progress,

  initializing,

  phaseLabel,

  lastProgressTs,

  nowMs,

}: {

  progress?: PhaseProgressState | null;

  initializing?: boolean;

  phaseLabel?: string | null;

  lastProgressTs?: string | null;

  nowMs?: number;

}) {

  if (!progress?.total && initializing) {

    const label = phaseLabel ? formatPhaseLabel(phaseLabel) : "Initializing…";

    return (

      <div className="phase-linear-progress phase-linear-init" role="status" aria-busy="true">

        <div className="phase-linear-header">

          <span className="phase-linear-phase">

            <span className="phase-init-spinner" aria-hidden />

            {label}

          </span>

          <span className="phase-linear-pct count-muted">starting</span>

        </div>

        <div className="phase-linear-track indeterminate">

          <div className="phase-linear-fill phase-linear-fill-indeterminate" />

        </div>

      </div>

    );

  }

  if (!progress?.total) return null;

  const reported =

    progress.pct ??

    (progress.done != null && progress.total ? (100 * progress.done) / progress.total : 0);

  const capped = resolveFlowPhase(progress.phase)?.id === "malware_scan";
  const outstanding = Math.max(0, progress.total - (progress.done ?? 0));
  const pct = outstanding ? Math.min(99, Math.round(reported)) : Math.min(100, Math.round(reported));
  const label = capped
    ? `${progress.done?.toLocaleString() ?? 0} files checked · limit ${progress.total.toLocaleString()}`
    : `${progress.done?.toLocaleString() ?? 0} / ${progress.total.toLocaleString()} · ${outstanding.toLocaleString()} remaining`;

  const stale = isProgressStale(lastProgressTs ?? progress.ts, nowMs);

  const staleSec = progressStaleSeconds(lastProgressTs ?? progress.ts, nowMs);

  const staleLabel =

    stale && staleSec != null

      ? ` · no counter update for ${formatDuration(staleSec)}`

      : "";

  const etaLabel =

    progress.eta_s != null && !stale && !capped && outstanding > 4 ? ` · ETA ${formatDuration(progress.eta_s)}` : "";

  if (capped) {
    return <div className="phase-linear-progress" role="status">
      <span className="phase-linear-phase">{formatPhaseLabel(progress.phase)}</span>
      <div className="phase-linear-detail count-muted">{label}{staleLabel}</div>
    </div>;
  }

  return (

    <div className="phase-linear-progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>

      <div className="phase-linear-header">

        <span className="phase-linear-phase">{formatPhaseLabel(progress.phase) ?? t("Current step")}</span>

        <span className="phase-linear-pct">{Math.round(pct)}%</span>

      </div>

      <div className="phase-linear-track">

        <div className="phase-linear-fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />

      </div>

      <div className={`phase-linear-detail count-muted${stale ? " phase-linear-stale" : ""}`}>

        {label}

        {etaLabel}

        {staleLabel}
        {progress.workers_busy != null && ` · ${progress.workers_busy} workers busy at last check`}

      </div>

    </div>

  );

}



type PhaseVisualState = "active" | "done" | "starting" | "pending" | "skipped" | "paused" | "failed";



/** Visual pipeline progress — mirrors scan phase banners in the progress log. */

export function PhaseProgressBar({ activePhase, completedPhases = [], isActive, status, phaseStates = {}, progress, events = [] }: Props) {
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isActive) return undefined;
    const id = window.setInterval(() => setNowMs(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, [isActive]);

  const lastProgressTs = [...events].reverse()
    .find((event) => event.phase === progress?.phase && event.type === "phase_progress" && !event.heartbeat)?.ts
    ?? progress?.ts;
  const completed = new Set([...completedPhases, ...Object.keys(phaseStates).filter((phase) => phaseStates[phase] === "done")]);

  const awaiting = phasesAwaitingProgress(events);

  const initializing =

    isActive &&

    !!activePhase &&

    awaiting.has(activePhase) &&

    (!progress?.total || progress.phase !== activePhase);



  const nodes = SCAN_FLOW_PHASES.map((phase) => {

    const code = phase.enginePhase;

    const matchActive = resolveFlowPhase(activePhase)?.id === phase.id;

    const done =

      completed.has(phase.id) ||

      completed.has(code) ||

      [...completed].some((c) => resolveFlowPhase(c)?.id === phase.id);

    const starting =

      isActive &&

      [...awaiting].some((raw) => resolveFlowPhase(raw)?.id === phase.id) &&

      !matchActive &&

      !done;

    const state: PhaseVisualState =

      (events.some((event) => event.type === "phase_skipped" && resolveFlowPhase(event.phase)?.id === phase.id) ||
        Object.keys(phaseStates).some((raw) => phaseStates[raw] === "skipped" && resolveFlowPhase(raw)?.id === phase.id)) ? "skipped"
        : matchActive && status === "failed" ? "failed"
        : matchActive && status === "paused" ? "paused"
        : matchActive && isActive ? "active" : done ? "done" : starting ? "starting" : "pending";

    return { phase, code, state };

  });



  const hasCollapsedPending = nodes.some((n) => n.state === "pending");



  return (
    <div
      className={`phase-progress-wrap${hasCollapsedPending ? " is-compact" : ""}`}
    >
      <PhaseLinearProgress
        progress={progress}
        initializing={initializing}
        phaseLabel={activePhase}
        lastProgressTs={lastProgressTs}
        nowMs={nowMs}
      />
      <div className="phase-progress-bar" role="list" aria-label={t("Scan pipeline progress")}>
        {nodes.map(({ phase, code, state }) => {
          const isHovered = hoveredId === phase.id;
          const compact = !["active", "paused", "failed"].includes(state) && !isHovered && pinnedId !== phase.id;
          return (
            <div
              key={phase.id}
              className={`phase-progress-node state-${state}${compact ? " is-collapsed" : ""}${isHovered ? " is-hovered" : ""}`}
              role="listitem"
              title={`${code} · ${phase.label} — ${phase.description}`}
              onMouseEnter={() => setHoveredId(phase.id)}
              onMouseLeave={() => setHoveredId((id) => (id === phase.id ? null : id))}
            >

              <button type="button" className="phase-progress-dot"
                aria-label={phase.label + " · " + state}
                aria-expanded={pinnedId === phase.id}
                onFocus={() => setHoveredId(phase.id)}
                onBlur={() => setHoveredId((id) => id === phase.id ? null : id)}
                onClick={() => setPinnedId((id) => id === phase.id ? null : phase.id)}
              />
              {pinnedId === phase.id && <span className="count-muted">{state} · {phase.description}</span>}

              {!compact && (

                <span className="phase-progress-label">

                  {state === "starting" && (

                    <span className="phase-init-spinner phase-init-spinner-inline" aria-hidden />

                  )}

                  <span className="phase-progress-code">{code}</span>

                  <span className="phase-progress-sep" aria-hidden>

                    ·

                  </span>

                  <span className="phase-progress-name">{phase.label}</span>

                </span>

              )}

            </div>

          );

        })}

      </div>

    </div>

  );

}



export function phasesFromEvents(

  events: { type: string; phase?: string }[],

): { active: string | null; completed: string[] } {

  const completed: string[] = [];

  let active: string | null = null;

  for (const event of events) {

    if (event.type === "phase_start" && event.phase) {

      active = event.phase;

    }

    if (event.type === "phase_finish" && event.phase) {

      completed.push(event.phase);

      if (active === event.phase) active = null;

    }

  }

  return { active, completed };

}



export function latestPhaseProgress(

  events: {

    type: string;

    phase?: string;

    done?: number;

    total?: number;

    pct?: number;

    detail?: string;

    unit?: string;

    eta_s?: number | null;

    ts?: string;

    heartbeat?: boolean;
    workers_busy?: number | null;

  }[],

  activePhase?: string | null,
): PhaseProgressState | null {

  for (let i = events.length - 1; i >= 0; i -= 1) {

    const event = events[i];
    if (event.phase && (!activePhase || event.phase === activePhase) &&
        ["phase_start", "phase_finish", "phase_skipped"].includes(event.type)) return null;

    if (event.type === "phase_progress" && (!activePhase || event.phase === activePhase)) {

      return {

        done: event.done,

        total: event.total,

        pct: event.pct,

        detail: event.detail,

        phase: event.phase,

        unit: event.unit,

        eta_s: event.eta_s,

        ts: event.ts,

        heartbeat: event.heartbeat,
        workers_busy: event.workers_busy,

      };

    }

  }

  return null;

}


