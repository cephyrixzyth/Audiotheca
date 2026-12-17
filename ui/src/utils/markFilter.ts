import type { LibraryMark, MarkColor } from "../api/library";

/** Filters over Library marks; every set field must match. */
export interface MarkFilter {
  favorite?: boolean;
  minRating?: number;
  color?: MarkColor;
  tag?: string;
}

const COLOR_NAMES: Record<MarkColor, string> = {
  red: "Red", orange: "Orange", yellow: "Yellow", green: "Green", blue: "Blue", purple: "Purple", gray: "Gray",
};

export function isActive(filter: MarkFilter): boolean {
  return !!(filter.favorite || filter.minRating || filter.color || filter.tag);
}

export function matchesMark(mark: LibraryMark | undefined, filter: MarkFilter): boolean {
  if (!isActive(filter)) return true;
  if (!mark) return false;
  if (filter.favorite && !mark.favorite) return false;
  if (filter.minRating && mark.rating < filter.minRating) return false;
  if (filter.color && mark.color !== filter.color) return false;
  if (filter.tag && !mark.tags.some((t) => t.toLowerCase() === filter.tag!.toLowerCase())) return false;
  return true;
}

export type FilterKey = keyof MarkFilter;

/** One removable chip per active filter, in a stable order. */
export function filterChips(filter: MarkFilter): { key: FilterKey; label: string }[] {
  const chips: { key: FilterKey; label: string }[] = [];
  if (filter.favorite) chips.push({ key: "favorite", label: "Favorites" });
  if (filter.minRating) chips.push({ key: "minRating", label: filter.minRating === 5 ? "5 stars" : `${filter.minRating}+ stars` });
  if (filter.color) chips.push({ key: "color", label: `${COLOR_NAMES[filter.color]} label` });
  if (filter.tag) chips.push({ key: "tag", label: `Tag: ${filter.tag}` });
  return chips;
}

export function without(filter: MarkFilter, key: FilterKey): MarkFilter {
  const next = { ...filter };
  delete next[key];
  return next;
}

/** A short description, used to name a smart playlist. */
export function describeFilter(filter: MarkFilter): string {
  return filterChips(filter).map((chip) => chip.label).join(", ");
}

/** Reads a stored filter back, dropping anything unexpected. */
export function cleanFilter(raw: unknown): MarkFilter {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: MarkFilter = {};
  if (r.favorite === true) out.favorite = true;
  if (typeof r.minRating === "number" && r.minRating >= 1 && r.minRating <= 5) out.minRating = Math.round(r.minRating);
  if (typeof r.color === "string" && r.color in COLOR_NAMES) out.color = r.color as MarkColor;
  if (typeof r.tag === "string" && r.tag.trim()) out.tag = r.tag.trim().slice(0, 64);
  return out;
}
