import { tabForPath } from "../routes";
import { ALL_TABS } from "./navTabs";

/** Query parameters that only remember UI state and should not name a view. */
const IGNORED = new Set(["studioMode", "offset"]);

function lastSegment(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || value;
}

/** A readable default name for the view at this location, e.g. "Duplicates (confidence HIGH)". */
export function viewName(pathname: string, search: string): string {
  const tab = ALL_TABS.find((t) => t.id === tabForPath(pathname));
  const base = tab?.label ?? "View";
  const bits: string[] = [];
  new URLSearchParams(search).forEach((value, key) => {
    if (!value || IGNORED.has(key)) return;
    if (key === "run") bits.push(`run ${value}`);
    else if (key === "path") bits.push(lastSegment(value));
    else if (key === "q") bits.push(`“${value}”`);
    else bits.push(`${key} ${value}`);
  });
  const name = bits.length ? `${base} (${bits.join(", ")})` : base;
  return name.length > 80 ? `${name.slice(0, 79)}…` : name;
}

/** The in-app location to store for a pin: path plus the query that defines the view. */
export function viewRoute(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  for (const key of IGNORED) params.delete(key);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}
