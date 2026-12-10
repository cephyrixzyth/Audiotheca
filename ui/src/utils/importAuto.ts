import type { ImportAutoRun } from "../api/features";

export function describeInterval(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
  return `${seconds} seconds`;
}

export function describeAutoRun(run: ImportAutoRun): string {
  const when = new Date(run.at).toLocaleString();
  if (run.skipped) return `Last check ${when}: ${run.skipped}.`;
  const filed = run.applied
    ? `filed ${run.applied} item${run.applied === 1 ? "" : "s"}${run.items?.length ? ` (${run.items.slice(0, 5).join(", ")}${run.items.length > 5 ? ", …" : ""})` : ""}`
    : "nothing confident enough to file";
  const failed = run.failed ? `; ${run.failed} failed${run.first_error ? `: ${run.first_error}` : ""}` : "";
  return `Last check ${when}: ${filed}${failed}.`;
}
