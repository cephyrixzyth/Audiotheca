import type { KeyboardEvent } from "react";
import { MARK_COLORS, type LibraryMark, type MarkColor } from "../../api/library";

import { t } from "../../i18n";
export const COLOR_LABELS: Record<MarkColor, string> = {
  red: "Red", orange: "Orange", yellow: "Yellow", green: "Green", blue: "Blue", purple: "Purple", gray: "Gray",
};

/** Five clickable stars; clicking the current rating clears it. */
export function StarRating({ value, onChange, size = "sm", label }: {
  value: number; onChange: (rating: number) => void; size?: "sm" | "md"; label: string;
}) {
  return (
    <span className={`mark-stars mark-${size}`} role="radiogroup" aria-label={`Rating for ${label}`}
      onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
      {[1, 2, 3, 4, 5].map((star) => (
        <button key={star} type="button" role="radio" aria-checked={value === star}
          aria-label={`${star} star${star === 1 ? "" : "s"}`} title={value === star ? t("Clear rating (0)") : `Rate ${star} (${star})`}
          className={star <= value ? "is-on" : ""} tabIndex={star === Math.max(1, value) ? 0 : -1}
          onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
            if (event.key === "ArrowRight" || event.key === "ArrowUp") { event.preventDefault(); onChange(Math.min(5, value + 1)); }
            if (event.key === "ArrowLeft" || event.key === "ArrowDown") { event.preventDefault(); onChange(Math.max(0, value - 1)); }
          }}
          onClick={() => onChange(value === star ? 0 : star)}>
          ★
        </button>
      ))}
    </span>
  );
}

export function FavoriteToggle({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button type="button" className={`mark-favorite${on ? " is-on" : ""}`} aria-pressed={on}
      aria-label={on ? `Remove ${label} from favorites` : `Add ${label} to favorites`} title={t("Favorite (F)")}
      onClick={(event) => { event.stopPropagation(); onChange(!on); }}>
      {on ? "♥" : "♡"}
    </button>
  );
}

export function ColorPicker({ value, onChange }: { value: string; onChange: (color: MarkColor | "") => void }) {
  return (
    <span className="mark-colors" role="radiogroup" aria-label={t("Color label")}>
      <button type="button" role="radio" aria-checked={!value} className="mark-color mark-color-none" title={t("No color")}
        aria-label={t("No color")} onClick={() => onChange("")} />
      {MARK_COLORS.map((color) => (
        <button key={color} type="button" role="radio" aria-checked={value === color} title={COLOR_LABELS[color]}
          aria-label={COLOR_LABELS[color]} className={`mark-color mark-color-${color}`} onClick={() => onChange(color)} />
      ))}
    </span>
  );
}

/** Compact marks shown in a table row. */
export function RowMarks({ mark, label, rate, favorite }: {
  mark: LibraryMark | undefined; label: string; rate: (rating: number) => void; favorite: (on: boolean) => void;
}) {
  return (
    <span className="row-marks">
      {mark?.color && <i className={`mark-dot mark-color-${mark.color}`} title={COLOR_LABELS[mark.color as MarkColor]} aria-label={`${COLOR_LABELS[mark.color as MarkColor]} label`} />}
      <FavoriteToggle on={!!mark?.favorite} onChange={favorite} label={label} />
      <StarRating value={mark?.rating ?? 0} onChange={rate} label={label} />
    </span>
  );
}

/** 0-5 rate, F favorite, 6-9 color labels (red, yellow, green, blue), as in photo and sound libraries. */
export function markChangeForKey(key: string, mark: LibraryMark | undefined): Partial<{ rating: number; favorite: boolean; color: MarkColor | "" }> | null {
  if (/^[0-5]$/.test(key)) return { rating: Number(key) };
  if (key === "f" || key === "F") return { favorite: !mark?.favorite };
  const colors: Record<string, MarkColor> = { "6": "red", "7": "yellow", "8": "green", "9": "blue" };
  if (colors[key]) return { color: mark?.color === colors[key] ? "" : colors[key] };
  return null;
}
