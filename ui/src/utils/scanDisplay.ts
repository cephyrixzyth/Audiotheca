import { SCAN_FLOW_PHASES, type FlowPhase } from "../flows/scanFlow";
import type { ProgressEvent } from "../types";

export function dedupeLogLines<T extends { text: string; key?: string }>(lines: T[]): T[] {
  const out: T[] = [];
  let prev = "";
  for (const line of lines) {
    if (line.text === prev) continue;
    prev = line.text;
    out.push(line);
  }
  return out;
}

/** Human-readable duration — e.g. 45m 12s, 1h 23m 32s */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

export function formatEngineVersion(version?: string | null): string {
  if (!version) return "—";
  const trimmed = version.trim();
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

/** Short banner label — e.g. "Engine 10" from "10.0.0" */
export function formatEngineLabel(version?: string | null): string {
  if (!version) return "Engine";
  const major = version.trim().split(".")[0] || version;
  return `Engine ${major}`;
}

/** Phases that have started but not yet emitted progress or finish. */
export function phasesAwaitingProgress(
  events: { type: string; phase?: string }[],
): Set<string> {
  const awaiting = new Set<string>();
  for (const event of events) {
    if (event.type === "phase_start" && event.phase) {
      awaiting.add(event.phase);
    }
    if (event.type === "phase_progress" && event.phase) {
      awaiting.delete(event.phase);
    }
    if (event.type === "phase_finish" && event.phase) {
      awaiting.delete(event.phase);
    }
  }
  return awaiting;
}

/** Map a raw engine/job phase string onto one flow phase (most specific hit wins). */
export function matchesFlowPhase(raw: string, phase: FlowPhase): boolean {
  const norm = raw.toLowerCase();
  if (phase.id === "restructure_live" && norm.includes("restructure moves")) return true;
  if (norm.includes(phase.id.replace(/_/g, " "))) return true;
  if (phase.skipKey && (norm === phase.skipKey || norm.includes(phase.skipKey.replace(/_/g, " ")))) {
    return true;
  }
  if (norm.includes(phase.enginePhase.toLowerCase())) return true;
  if (norm.includes(phase.label.toLowerCase())) return true;
  if (phase.id === "quarantine" && /os[\s_-]*lane/.test(norm)) return true;
  return false;
}

function flowPhaseMatchScore(raw: string, phase: FlowPhase): number {
  const norm = raw.toLowerCase();
  if (phase.id === "restructure_live" && norm.includes("restructure moves")) return 200;
  const idSpaced = phase.id.replace(/_/g, " ");
  let score = 0;
  if (norm === phase.id || norm === phase.skipKey || norm === idSpaced) score += 200;
  if (norm.includes(idSpaced)) score += 100;
  if (phase.skipKey && (norm === phase.skipKey || norm.includes(phase.skipKey.replace(/_/g, " ")))) {
    score += 80;
  }
  if (phase.id === "quarantine" && /os[\s_-]*lane/.test(norm)) score += 90;
  if (norm.includes(phase.label.toLowerCase())) score += phase.label.length;
  if (norm.includes(phase.enginePhase.toLowerCase())) score += phase.enginePhase.length;
  return score;
}

/** Map raw engine phase string to canonical flow phase metadata. */
export function resolveFlowPhase(raw?: string | null) {
  if (!raw) return null;
  const hits = SCAN_FLOW_PHASES.filter((phase) => matchesFlowPhase(raw, phase));
  if (hits.length === 0) return null;
  if (hits.length === 1) return hits[0];
  return [...hits].sort((a, b) => flowPhaseMatchScore(raw, b) - flowPhaseMatchScore(raw, a))[0];
}

/** Standard label shown across panels: "Phase 1a · Resolve targets" */
export function formatPhaseLabel(raw?: string | null): string {
  if (!raw) return "—";
  const flow = resolveFlowPhase(raw);
  if (flow) return `${flow.enginePhase} · ${flow.label}`;
  return raw;
}

/** Short code only: "Phase 1a" */
export function formatPhaseCode(raw?: string | null): string {
  if (!raw) return "—";
  const flow = resolveFlowPhase(raw);
  return flow?.enginePhase ?? raw.split(" - ")[0]?.split(" · ")[0] ?? raw;
}

export function progressEventKey(event: ProgressEvent, index?: number): string {
  if (event.sequence != null) return `event-${event.sequence}`;
  const base = event.ts ?? "";
  switch (event.type) {
    case "phase_progress":
      if ((event as ProgressEvent).heartbeat) {
        return `pp-hb:${event.phase}:${event.done}:${event.total}:${base}:${event.detail ?? ""}`;
      }
      return `pp:${event.phase}:${event.done}:${event.total}:${event.pct}:${event.detail ?? ""}`;
    case "engine_log":
    case "step_log":
      return `log:${base}:${event.line ?? ""}:${event.step ?? ""}`;
    case "phase_start":
    case "phase_finish":
    case "phase_paused":
    case "phase_resumed":
    case "phase_stopped":
      return `${event.type}:${event.phase}:${base}:${event.note ?? ""}`;
    case "job_start":
    case "job_done":
    case "job_failed":
    case "job_stopped":
      return `${event.type}:${event.stamp ?? ""}:${base}:${event.error ?? ""}`;
    case "control_ack":
      return `ack:${event.action}:${base}:${event.note ?? ""}`;
    default:
      return `evt:${event.type}:${base}:${index ?? ""}:${JSON.stringify(event).slice(0, 120)}`;
  }
}

/** ISO timestamp of the most recent phase progress/start event. */
export function latestProgressTimestamp(events: { type: string; ts?: string }[]): string | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if ((event.type === "phase_progress" || event.type === "phase_start") && event.ts) {
      return event.ts;
    }
  }
  return null;
}

/** Seconds since last progress event; null if timestamp missing. */
export function progressStaleSeconds(ts: string | null | undefined, nowMs = Date.now()): number | null {
  if (!ts) return null;
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, (nowMs - parsed) / 1000);
}

const STALE_PROGRESS_THRESHOLD_S = 120;
const STALLED_PROGRESS_THRESHOLD_S = 600;

export function isProgressStale(ts: string | null | undefined, nowMs = Date.now()): boolean {
  const stale = progressStaleSeconds(ts, nowMs);
  return stale != null && stale >= STALE_PROGRESS_THRESHOLD_S;
}

export function isProgressStalled(ts: string | null | undefined, nowMs = Date.now()): boolean {
  const stale = progressStaleSeconds(ts, nowMs);
  return stale != null && stale >= STALLED_PROGRESS_THRESHOLD_S;
}

export function dedupeProgressEvents(events: ProgressEvent[]): ProgressEvent[] {
  const seen = new Set<string>();
  const out: ProgressEvent[] = [];
  events.forEach((event, index) => {
    const key = progressEventKey(event, index);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(event);
  });
  return out;
}

const EVENTS_CACHE_PREFIX = "audiotheca.jobEvents.v1.";

export function loadCachedJobEvents(jobId: string): ProgressEvent[] {
  try {
    const raw = sessionStorage.getItem(`${EVENTS_CACHE_PREFIX}${jobId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ProgressEvent[];
    return Array.isArray(parsed) ? dedupeProgressEvents(parsed) : [];
  } catch {
    return [];
  }
}

export function saveCachedJobEvents(jobId: string, events: ProgressEvent[]): void {
  try {
    sessionStorage.setItem(`${EVENTS_CACHE_PREFIX}${jobId}`, JSON.stringify(events.slice(-500)));
  } catch {
    /* quota */
  }
}

export function scanLabel(stamp: string): string {
  const parts = stamp.match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})/);
  if (!parts) return stamp;
  const [, year, month, day, hour, minute] = parts;
  const date = new Date(+year, +month - 1, +day, +hour, +minute);
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}
