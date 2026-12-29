import { useEffect, useState } from "react";
import { fetchMarkTags, MARK_COLORS, type MarkColor } from "../../api/library";
import { Button } from "../../ui";
import { describeFilter, filterChips, isActive, without, type MarkFilter } from "../../utils/markFilter";
import { COLOR_LABELS } from "./MarkControls";

import { t } from "../../i18n";
/**
 * Narrow the listing by marks (favorite, rating, color, tag). Active filters
 * show as chips that remove themselves; a filter can be kept as a smart
 * playlist that always lists whatever matches under this folder.
 */
export function FilterChips({
  filter,
  onChange,
  shown,
  total,
  onSaveSmart,
}: {
  filter: MarkFilter;
  onChange: (next: MarkFilter) => void;
  shown: number;
  total: number;
  onSaveSmart?: (name: string) => Promise<void> | void;
}) {
  const [tags, setTags] = useState<string[]>([]);
  const [naming, setNaming] = useState<string | null>(null);
  const active = isActive(filter);

  useEffect(() => {
    fetchMarkTags()
      .then((res) => setTags(res.tags.map((t) => t.tag)))
      .catch(() => setTags([]));
  }, []);

  return (
    <div className="library-filter-chips" role="group" aria-label={t("Filter by marks")}>
      <button type="button" className="bucket-chip" aria-pressed={!!filter.favorite}
        onClick={() => onChange(filter.favorite ? without(filter, "favorite") : { ...filter, favorite: true })}>
        {t("Favorites")}
      </button>
      <label>
        <span className="visually-hidden">{t("Minimum rating")}</span>
        <select value={filter.minRating ?? 0}
          onChange={(e) => onChange(Number(e.target.value) ? { ...filter, minRating: Number(e.target.value) } : without(filter, "minRating"))}>
          <option value={0}>{t("Any rating")}</option>
          {[1, 2, 3, 4].map((n) => (
            <option key={n} value={n}>{n}{t("+ stars")}</option>
          ))}
          <option value={5}>{t("5 stars")}</option>
        </select>
      </label>
      <label>
        <span className="visually-hidden">{t("Color label")}</span>
        <select value={filter.color ?? ""}
          onChange={(e) => onChange(e.target.value ? { ...filter, color: e.target.value as MarkColor } : without(filter, "color"))}>
          <option value="">{t("Any color")}</option>
          {MARK_COLORS.map((c) => (
            <option key={c} value={c}>{COLOR_LABELS[c]}</option>
          ))}
        </select>
      </label>
      {tags.length > 0 && (
        <label>
          <span className="visually-hidden">{t("Tag")}</span>
          <select value={filter.tag ?? ""} onChange={(e) => onChange(e.target.value ? { ...filter, tag: e.target.value } : without(filter, "tag"))}>
            <option value="">{t("Any tag")}</option>
            {tags.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </label>
      )}
      {active && (
        <>
          <span className="library-filter-active" aria-label={t("Active filters")}>
            {filterChips(filter).map((chip) => (
              <button key={chip.key} type="button" className="bucket-chip active" aria-label={`Remove filter ${chip.label}`}
                onClick={() => onChange(without(filter, chip.key))}>
                {chip.label} <span aria-hidden="true">×</span>
              </button>
            ))}
          </span>
          <span className="count-muted" role="status">
            {shown} of {total} match
          </span>
          <Button size="sm" variant="ghost" onClick={() => onChange({})}>
            {t("Clear filters")}
          </Button>
          {onSaveSmart && naming === null && (
            <Button size="sm" variant="secondary" title={t("Keep this filter as a playlist that updates itself")} onClick={() => setNaming(describeFilter(filter))}>
              {t("Save as smart playlist…")}
            </Button>
          )}
          {onSaveSmart && naming !== null && (
            <form className="library-filter-save" onSubmit={(e) => {
              e.preventDefault();
              if (!naming.trim()) return;
              void Promise.resolve(onSaveSmart(naming.trim())).then(() => setNaming(null));
            }}>
              <label>
                <span className="visually-hidden">{t("Smart playlist name")}</span>
                <input autoFocus value={naming} maxLength={80} onChange={(e) => setNaming(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && setNaming(null)} />
              </label>
              <Button size="sm" variant="primary" type="submit" disabled={!naming.trim()}>{t("Save")}</Button>
              <Button size="sm" variant="ghost" onClick={() => setNaming(null)}>{t("Cancel")}</Button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
