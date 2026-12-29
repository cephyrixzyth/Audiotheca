import { useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import {
  findGroup, mergeWithNext, moveGroup, moveItemToGroup, moveItemToSpot, nudgeGroup, nudgeItem, setGroupFader, shiftGroupRow,
  ungroup, updateGroup, GROUP_COLORS, MAX_LAYOUT_ROWS, MIN_GROUP_WIDTH, type LayoutGroup, type SurfaceLayout,
} from "../../studio/surfaceLayout";
import "./arrange.css";

import { t } from "../../i18n";
type Dragged = { kind: "item" | "group"; id: string };
const DRAG_TYPE = "application/x-audiotheca-arrange";

/**
 * Shows a surface laid out in rows of groups. In arrange mode every block and
 * group can be dragged, or moved with its buttons, to another place, joined
 * into a group or split out, and groups can be named and folded.
 */
export function ArrangeSurface({ layout, onChange, editing, label, itemLabel, renderItem, itemClass, allowCompact, allowFader, groupHead, groupExtra, className }: {
  layout: SurfaceLayout;
  onChange: (next: SurfaceLayout, what: string) => void;
  editing: boolean;
  /** Accessible name of the whole surface. */
  label: string;
  itemLabel: (item: string) => string;
  renderItem: (item: string, group: LayoutGroup) => ReactNode;
  itemClass?: (item: string) => string | undefined;
  /** Offers a compact switch on each group. */
  allowCompact?: string;
  /** Offers a group fader switch on each group; the text is its tooltip. */
  allowFader?: string;
  /** Controls shown in a group's header, e.g. group mute and solo. */
  groupHead?: (group: LayoutGroup) => ReactNode;
  /** A control shown after a group's items, e.g. its group fader. */
  groupExtra?: (group: LayoutGroup) => ReactNode;
  className?: string;
}) {
  const dragged = useRef<Dragged | null>(null);
  const [over, setOver] = useState<string | null>(null);
  /** The width being dragged, shown before it is saved on release. */
  const [sizing, setSizing] = useState<{ id: string; width: number } | null>(null);
  const measure = (handle: HTMLElement) => {
    const group = handle.closest<HTMLElement>(".arr-group");
    const row = handle.closest<HTMLElement>(".arr-row");
    if (!group || !row) return null;
    const box = group.getBoundingClientRect();
    return { left: box.left, row: row.getBoundingClientRect().width || 1, width: box.width };
  };
  const clampWidth = (width: number) => Math.round(Math.max(MIN_GROUP_WIDTH, Math.min(100, width)));
  const resize = (group: LayoutGroup, name: string) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      setSizing({ id: group.id, width: group.width ?? 0 });
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (sizing?.id !== group.id || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const box = measure(event.currentTarget);
      if (box) setSizing({ id: group.id, width: clampWidth(((event.clientX - box.left) / box.row) * 100) });
    },
    onPointerUp: () => {
      if (sizing?.id !== group.id) return;
      setSizing(null);
      if (sizing.width && sizing.width !== group.width) change(updateGroup(layout, group.id, { width: sizing.width }), "Resize");
    },
    onPointerCancel: () => setSizing(null),
    onDoubleClick: () => change(updateGroup(layout, group.id, { width: undefined }), "Automatic width"),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "Home" || event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        return change(updateGroup(layout, group.id, { width: undefined }), "Automatic width");
      }
      const step = event.key === "ArrowLeft" ? -2 : event.key === "ArrowRight" ? 2 : 0;
      if (!step) return;
      event.preventDefault();
      const box = measure(event.currentTarget);
      const from = group.width ?? (box ? (box.width / box.row) * 100 : 50);
      change(updateGroup(layout, group.id, { width: clampWidth(from + step) }), "Resize");
    },
    role: "separator" as const,
    "aria-orientation": "vertical" as const,
    "aria-label": `Width of ${name}`,
    "aria-valuemin": MIN_GROUP_WIDTH,
    "aria-valuemax": 100,
    "aria-valuenow": Math.round(group.width ?? 0) || undefined,
    "aria-valuetext": group.width ? `${Math.round(group.width)}% of the row` : "Automatic",
    tabIndex: 0,
    title: "Drag to set the width, or use the left and right arrow keys. Double-click or press Home for automatic width.",
  });
  const change = (next: SurfaceLayout, what: string) => { if (next !== layout) onChange(next, what); };

  const start = (event: DragEvent, payload: Dragged) => {
    dragged.current = payload;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload));
    event.dataTransfer.setData("text/plain", payload.kind === "item" ? itemLabel(payload.id) : "Group");
    event.stopPropagation();
  };
  const end = () => {
    dragged.current = null;
    setOver(null);
  };
  const payload = (event: DragEvent): Dragged | null => {
    if (dragged.current) return dragged.current;
    try {
      const value = JSON.parse(event.dataTransfer.getData(DRAG_TYPE));
      return value && (value.kind === "item" || value.kind === "group") && typeof value.id === "string" ? value : null;
    } catch {
      return null;
    }
  };
  const target = (key: string, drop: (what: Dragged) => void) => ({
    onDragOver: (event: DragEvent) => {
      if (!dragged.current && !event.dataTransfer.types.includes(DRAG_TYPE)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      if (over !== key) setOver(key);
    },
    onDragLeave: (event: DragEvent) => {
      if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null) && over === key) setOver(null);
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const what = payload(event);
      end();
      if (what) drop(what);
    },
    "data-over": over === key || undefined,
  });
  /** Drop between groups: the dragged block or group goes there on its own. */
  const gap = (row: number, index: number) => (
    <div key={`gap-${row}-${index}`} className="arr-gap" aria-hidden="true"
      {...target(`gap-${row}-${index}`, (what) => change(what.kind === "group"
        ? moveGroup(layout, what.id, { row, index })
        : moveItemToSpot(layout, what.id, { row, index }), "Move"))} />
  );
  /** Drop onto a group: the dragged block, or every block of the dragged group, joins it. */
  const joinGroup = (group: LayoutGroup, what: Dragged) => {
    if (what.kind === "item") return change(moveItemToGroup(layout, what.id, group.id), "Group");
    if (what.id === group.id) return;
    const source = findGroup(layout, what.id);
    if (!source) return;
    let next = layout;
    for (const item of layout.rows[source.row].groups[source.group].items) next = moveItemToGroup(next, item, group.id);
    change(next, "Group");
  };

  const groupName = (group: LayoutGroup) => group.name || (group.items.length === 1 ? itemLabel(group.items[0]) : group.items.map(itemLabel).join(", "));

  return (
    <div className={"arr-surface" + (className ? " " + className : "")} data-editing={editing || undefined} role="group" aria-label={label}>
      {layout.rows.map((row, rowIndex) => (
        <div key={row.id} className="arr-row" role="group" aria-label={layout.rows.length > 1 ? `Row ${rowIndex + 1}` : undefined}>
          {editing && gap(rowIndex, 0)}
          {row.groups.map((group, groupIndex) => {
            const named = !!group.name;
            const several = group.items.length > 1;
            const showHeader = editing || named || group.collapsed || group.gain !== undefined;
            const width = sizing?.id === group.id && sizing.width ? sizing.width : group.width;
            const style = {
              ...(group.color ? { "--arr-color": group.color } : {}),
              ...(width ? { flex: `0 1 calc(${width}% - 0.6rem)`, width: `calc(${width}% - 0.6rem)` } : {}),
            } as CSSProperties;
            return [
              <section key={group.id} className="arr-group" data-grouped={several || named || undefined}
                data-collapsed={group.collapsed || undefined} data-compact={group.compact || undefined}
                data-color={group.color ? "" : undefined} data-sized={width ? "" : undefined} style={style}
                aria-label={named || several ? groupName(group) : undefined}
                {...(editing ? target(`group-${group.id}`, (what) => joinGroup(group, what)) : {})}>
                {showHeader && (
                  <header className="arr-group-head">
                    {editing && (
                      <span className="arr-handle" draggable title={t("Drag to move this group")} aria-hidden="true"
                        onDragStart={(event) => start(event, { kind: "group", id: group.id })} onDragEnd={end}>⠿</span>
                    )}
                    {editing ? (
                      <input className="arr-name" value={group.name ?? ""} placeholder={several ? t("Group name") : t("Name")}
                        aria-label={`Name of ${groupName(group)}`} maxLength={40}
                        onChange={(event) => change(updateGroup(layout, group.id, { name: event.target.value }), "Name group")} />
                    ) : (
                      <b className="arr-title">{groupName(group)}</b>
                    )}
                    <button type="button" className="arr-btn" aria-expanded={!group.collapsed}
                      aria-label={`${group.collapsed ? "Show" : "Fold"} ${groupName(group)}`}
                      title={group.collapsed ? t("Show") : t("Fold")}
                      onClick={() => change(updateGroup(layout, group.id, { collapsed: !group.collapsed }), group.collapsed ? "Show group" : "Fold group")}>
                      {group.collapsed ? "▸" : "▾"}
                    </button>
                    {groupHead?.(group)}
                    {editing && <>
                      <select className="arr-color" aria-label={`Color of ${groupName(group)}`} title={t("Group color")} value={group.color ?? ""}
                        onChange={(event) => change(updateGroup(layout, group.id, { color: event.target.value || undefined }), "Group color")}>
                        <option value="">{t("No color")}</option>
                        {GROUP_COLORS.map((color) => <option key={color.id} value={color.id}>{color.name}</option>)}
                      </select>
                      {allowFader && (
                        <button type="button" className="arr-btn arr-text" aria-pressed={group.gain !== undefined} title={allowFader}
                          aria-label={`Group fader: ${groupName(group)}`}
                          onClick={() => change(setGroupFader(layout, group.id, group.gain === undefined), group.gain === undefined ? "Add group fader" : "Remove group fader")}>{t("Fader")}</button>
                      )}
                      {allowCompact && (
                        <button type="button" className="arr-btn" aria-pressed={!!group.compact} title={allowCompact}
                          aria-label={`${allowCompact}: ${groupName(group)}`}
                          onClick={() => change(updateGroup(layout, group.id, { compact: !group.compact }), "Compact group")}>⇕</button>
                      )}
                      <button type="button" className="arr-btn" aria-label={`Move ${groupName(group)} left`} title={t("Move left")}
                        disabled={groupIndex === 0} onClick={() => change(nudgeGroup(layout, group.id, -1), "Move")}>◀</button>
                      <button type="button" className="arr-btn" aria-label={`Move ${groupName(group)} right`} title={t("Move right")}
                        disabled={groupIndex === row.groups.length - 1} onClick={() => change(nudgeGroup(layout, group.id, 1), "Move")}>▶</button>
                      <button type="button" className="arr-btn" aria-label={`Move ${groupName(group)} up a row`} title={t("Up a row (a new row at the top)")}
                        disabled={(rowIndex === 0 && row.groups.length === 1) || (rowIndex === 0 && layout.rows.length >= MAX_LAYOUT_ROWS)}
                        onClick={() => change(shiftGroupRow(layout, group.id, -1), "Move")}>▲</button>
                      <button type="button" className="arr-btn" aria-label={`Move ${groupName(group)} down a row`} title={t("Down a row (a new row at the bottom)")}
                        disabled={(rowIndex === layout.rows.length - 1 && row.groups.length === 1) || (rowIndex === layout.rows.length - 1 && layout.rows.length >= MAX_LAYOUT_ROWS)}
                        onClick={() => change(shiftGroupRow(layout, group.id, 1), "Move")}>▼</button>
                      <button type="button" className="arr-btn arr-text" aria-label={`Group ${groupName(group)} with the next block`}
                        title={t("Group with the block to the right")} disabled={groupIndex === row.groups.length - 1}
                        onClick={() => change(mergeWithNext(layout, group.id, 1), "Group")}>{t("Join")}</button>
                      {several && (
                        <button type="button" className="arr-btn arr-text" aria-label={`Ungroup ${groupName(group)}`} title={t("Split into separate blocks")}
                          onClick={() => change(ungroup(layout, group.id), "Ungroup")}>{t("Split")}</button>
                      )}
                    </>}
                  </header>
                )}
                {!group.collapsed && (
                  <div className="arr-items">
                    {group.items.map((item) => (
                      <div key={item} className={"arr-item" + (itemClass?.(item) ? " " + itemClass(item) : "")} data-item={item}>
                        {editing && several && (
                          <div className="arr-item-tools">
                            <span className="arr-handle" draggable title={`Drag ${itemLabel(item)}`} aria-hidden="true"
                              onDragStart={(event) => start(event, { kind: "item", id: item })} onDragEnd={end}>⠿</span>
                            <span className="arr-item-name">{itemLabel(item)}</span>
                            <button type="button" className="arr-btn" aria-label={`Move ${itemLabel(item)} left`}
                              onClick={() => change(nudgeItem(layout, item, -1), "Move")}>◀</button>
                            <button type="button" className="arr-btn" aria-label={`Move ${itemLabel(item)} right`}
                              onClick={() => change(nudgeItem(layout, item, 1), "Move")}>▶</button>
                            <button type="button" className="arr-btn arr-text" aria-label={`Take ${itemLabel(item)} out of the group`}
                              title={t("Make this its own block")}
                              onClick={() => change(moveItemToSpot(layout, item, { row: rowIndex, index: groupIndex + 1 }), "Ungroup")}>{t("Out")}</button>
                          </div>
                        )}
                        {renderItem(item, group)}
                      </div>
                    ))}
                    {groupExtra?.(group)}
                  </div>
                )}
                {editing && !group.collapsed && <span className="arr-resize" {...resize(group, groupName(group))} />}
              </section>,
              editing ? gap(rowIndex, groupIndex + 1) : null,
            ];
          })}
        </div>
      ))}
      {editing && layout.rows.length < MAX_LAYOUT_ROWS && (
        <div className="arr-new-row" {...target("new-row", (what) => change(what.kind === "group"
          ? moveGroup(layout, what.id, { row: layout.rows.length, index: 0 })
          : moveItemToSpot(layout, what.id, { row: layout.rows.length, index: 0 }), "New row"))}>
          {t("Drop here for a new row")}
        </div>
      )}
    </div>
  );
}
