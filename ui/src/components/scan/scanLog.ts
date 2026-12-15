import type { ProgressEvent } from "../../types";
import { formatDuration, formatPhaseLabel, progressEventKey } from "../../utils/scanDisplay";

export type LogLevel = "info" | "warn" | "error" | "detail";

export type LogKind =
  | "phase-start"
  | "phase-finish"
  | "phase-progress"
  | "phase-control"
  | "job"
  | "control"
  | "step"
  | "engine"
  | "malware"
  | "ai"
  | "generic";

export interface LogLine {
  text: string;
  level: LogLevel;
  kind: LogKind;
  key?: string;
  initializing?: boolean;
}

export type LogLevelFilter = "all" | "error" | "warn" | "scanner";

export const LOG_LEVEL_FILTERS: { id: LogLevelFilter; label: string; title: string }[] = [
  { id: "all", label: "ALL", title: "Show every log line" },
  { id: "error", label: "ERROR", title: "Errors only" },
  { id: "warn", label: "WARNING", title: "Warnings and errors" },
  { id: "scanner", label: "SCANNER", title: "Scanner phase events" },
];

export function applyLogLevelFilter(lines: LogLine[], filter: LogLevelFilter): LogLine[] {
  switch (filter) {
    case "all":
      return lines;
    case "error":
      return lines.filter((line) => line.level === "error");
    case "warn":
      return lines.filter((line) => line.level === "warn" || line.level === "error");
    case "scanner":
      return lines.filter(
        (line) =>
          line.kind === "phase-progress" ||
          line.kind === "phase-start" ||
          line.kind === "phase-finish" ||
          /phase|scan|identify|dedupe|route/i.test(line.text),
      );
    default: {
      const _exhaustive: never = filter;
      return _exhaustive;
    }
  }
}

export function inferEngineLog(line: string, level: LogLevel): { kind: LogKind; level: LogLevel } {
  const lower = line.toLowerCase();
  if (/malware|suspicious|keygen|crack|trojan|threat|quarantine/.test(lower)) {
    return { kind: "malware", level: level === "detail" ? "warn" : level };
  }
  if (/\[skip\]/i.test(line)) return { kind: "phase-control", level: "warn" };
  if (/>>> start/i.test(line)) return { kind: "phase-start", level: "info" };
  if (/\[ok\]/i.test(line)) return { kind: "phase-finish", level: "info" };
  if (/\[paused\]|\[stopped\]/i.test(line)) return { kind: "phase-control", level: "warn" };
  if (/error|failed/i.test(lower)) return { kind: "engine", level: "error" };
  return { kind: "engine", level };
}

export function isLogEvent(e: ProgressEvent): boolean {
  return (
    e.type.startsWith("phase") ||
    e.type.startsWith("job") ||
    e.type.startsWith("ai_lookup") ||
    e.type === "control_ack" ||
    e.type === "live_action" ||
    e.type === "engine_log" ||
    e.type === "step_log"
  );
}

export function formatLogEvent(e: ProgressEvent): LogLine {
  const ts = e.ts ? new Date(e.ts).toLocaleTimeString() : "";
  const prefix = ts ? `[${ts}] ` : "";
  const key = progressEventKey(e);
  if (e.type === "live_action") {
    return { text: prefix + (e.line ?? ""), level: e.level ?? "info", kind: "job", key };
  }
  if (e.type === "engine_log") {
    const level = e.level ?? "detail";
    const inferred = inferEngineLog(e.line ?? "", level);
    return { text: `${prefix}${e.line ?? ""}`, ...inferred, key };
  }
  if (e.type === "step_log") {
    const level = e.level ?? "detail";
    return {
      text: `${prefix}[${e.step ?? "step"}] ${e.line ?? ""}`,
      level,
      kind: "step",
      key,
    };
  }
  if (e.type === "phase_progress") {
    const rate =
      e.elapsed_s != null && e.done != null && e.done > 0
        ? ` · ${(e.done / Math.max(e.elapsed_s, 0.1)).toFixed(1)} ${e.unit ?? "items"}/s`
        : "";
    const eta = e.eta_s != null ? ` · ETA ${formatDuration(e.eta_s)}` : "";
    return {
      text: `${prefix}${formatPhaseLabel(e.phase)}: ${e.done?.toLocaleString() ?? "?"}/${e.total?.toLocaleString() ?? "?"} (${e.pct ?? "?"}%)${rate}${eta}${e.detail ? ` — ${e.detail}` : ""}`,
      level: "detail",
      kind: "phase-progress",
      key,
    };
  }
  if (e.type === "phase_start") {
    return {
      text: `${prefix}>>> START ${formatPhaseLabel(e.phase)}${e.note ? ` — ${e.note}` : ""}`,
      level: "info",
      kind: "phase-start",
      key: progressEventKey(e),
      initializing: true,
    };
  }
  if (e.type === "phase_finish") {
    return {
      text: `${prefix}[OK] ${formatPhaseLabel(e.phase)}${e.note ? ` — ${e.note}` : ""}${e.elapsed_s != null ? ` (${formatDuration(e.elapsed_s)})` : ""}`,
      level: "info",
      kind: "phase-finish",
      key,
    };
  }
  if (e.type === "phase_paused") {
    return {
      text: `${prefix}[PAUSED] ${formatPhaseLabel(e.phase)} — waiting for continue`,
      level: "warn",
      kind: "phase-control",
      key,
    };
  }
  if (e.type === "phase_skipped") {
    return { text: `${prefix}[SKIP] ${formatPhaseLabel(e.phase)} — ${e.note ?? "Disabled by scan options"}`,
      level: "info", kind: "phase-control", key };
  }
  if (e.type === "phase_resumed") {
    return { text: `${prefix}[RESUMED] ${formatPhaseLabel(e.phase)}`, level: "info", kind: "phase-control", key };
  }
  if (e.type === "phase_stopped") {
    return {
      text: `${prefix}[STOPPED] ${formatPhaseLabel(e.phase)}${e.note ? ` — ${e.note}` : ""}`,
      level: "warn",
      kind: "phase-control",
      key,
    };
  }
  if (e.type === "job_start") {
    const dry = (e as { dry_run?: boolean }).dry_run;
    return {
      text: `${prefix}[JOB START] dry_run=${String(dry)} root=${(e as { root?: string }).root ?? "?"}`,
      level: "info",
      kind: "job",
      key,
    };
  }
  if (e.type === "job_done") {
    return {
      text: `${prefix}[JOB DONE] stamp=${e.stamp ?? "?"}${e.elapsed_s != null ? ` elapsed=${formatDuration(e.elapsed_s)}` : ""}`,
      level: "info",
      kind: "job",
      key,
    };
  }
  if (e.type === "job_stopped") {
    return { text: `${prefix}[JOB STOPPED] ${e.error ?? "user stop"}${e.stamp ? ` stamp=${e.stamp}` : ""}`, level: "warn", kind: "job", key };
  }
  if (e.type === "job_failed") {
    return { text: `${prefix}[JOB FAILED] ${e.error ?? "error"}${e.stamp ? ` stamp=${e.stamp}` : ""}`, level: "error", kind: "job", key };
  }
  if (e.type === "control_ack") {
    return { text: `${prefix}[CONTROL] ${e.action ?? ""}${e.note ? ` — ${e.note}` : ""}`, level: "info", kind: "control", key };
  }
  if (e.type === "ai_lookup_start") {
    return {
      text: `${prefix}[AI] START ${(e as { target?: string }).target ?? e.detail ?? "unknown target"}`,
      level: "info",
      kind: "ai",
      key,
      initializing: true,
    };
  }
  if (e.type === "ai_lookup_progress") {
    return {
      text: `${prefix}[AI] ${e.detail ?? "processing…"}`,
      level: "detail",
      kind: "ai",
      key,
    };
  }
  if (e.type === "ai_lookup_done") {
    return {
      text: `${prefix}[AI] DONE ${(e as { vendor?: string }).vendor ?? e.detail ?? ""}`,
      level: "info",
      kind: "ai",
      key,
    };
  }
  if (e.type === "ai_lookup_pending") {
    return {
      text: `${prefix}[AI] PENDING ${e.detail ?? "needs verification"}`,
      level: "warn",
      kind: "ai",
      key,
    };
  }
  return { text: `${prefix}${e.type}: ${JSON.stringify(e)}`, level: "detail", kind: "generic", key };
}
