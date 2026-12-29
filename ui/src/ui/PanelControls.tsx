import type { ReactNode } from "react";
import { DropdownMenu, type DropdownItem } from "./DropdownMenu";
import styles from "./PanelControls.module.css";

import { t } from "../i18n";
/**
 * The controls at the right of a panel title, shared by Studio and the dashboard so every
 * movable panel works the same way. Actions always appear in one order: move, width, fold,
 * own window, hide. On a narrow panel they fold into one menu, unless `collapse` is "never".
 */
export type PanelActionKind = "move-up" | "move-down" | "width" | "fold" | "window" | "hide";

export interface PanelAction {
  kind: PanelActionKind;
  /** Accessible name and tooltip, e.g. "Fold Markers". */
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** Fold only: whether the panel body is showing, and the body's id. */
  expanded?: boolean;
  controls?: string;
}

const ORDER: PanelActionKind[] = ["move-up", "move-down", "width", "fold", "window", "hide"];

export interface PanelControlsProps {
  title: string;
  actions: PanelAction[];
  /** Placed first: the drag grip or a dock picker, which belong to "move". */
  lead?: ReactNode;
  collapse?: "auto" | "never";
  className?: string;
}

export function PanelControls({ title, actions, lead, collapse = "auto", className = "" }: PanelControlsProps) {
  const sorted = [...actions].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const items: DropdownItem[] = sorted.map((action) => ({
    id: action.kind,
    label: action.label,
    disabled: action.disabled,
    onSelect: action.onSelect,
  }));
  return (
    <div data-panel-controls={title} data-collapse={collapse}
      className={`${styles.controls} ${className}`.trim()} onClick={(event) => event.stopPropagation()}>
      {lead}
      <span className={styles.inline}>
        {sorted.map((action) => (
          <button key={action.kind} type="button" className={`${styles.button} panel-control-${action.kind}`}
            aria-label={action.label} title={action.label} disabled={action.disabled}
            aria-expanded={action.kind === "fold" ? action.expanded : undefined}
            aria-controls={action.kind === "fold" ? action.controls : undefined}
            onClick={action.onSelect}>
            <span aria-hidden>{action.icon}</span>
          </button>
        ))}
      </span>
      {collapse === "auto" && (
        <span className={styles.menu}>
          <DropdownMenu align="end" ariaLabel={`${title} panel actions`} items={items}
            trigger={<button type="button" className={styles.button} aria-label={t("Panel actions for {title}", { title })} title={t("Panel actions")}>⋮</button>} />
        </span>
      )}
    </div>
  );
}
