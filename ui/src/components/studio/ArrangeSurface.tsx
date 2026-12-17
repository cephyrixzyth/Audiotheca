import { useRef, useState, type DragEvent, type ReactNode } from "react";
import {
  findGroup, mergeWithNext, moveGroup, moveItemToGroup, moveItemToSpot, nudgeGroup, nudgeItem, shiftGroupRow,
  ungroup, updateGroup, MAX_LAYOUT_ROWS, type LayoutGroup, type SurfaceLayout,
} from "../../studio/surfaceLayout";
import "./arrange.css";

type Dragged = { kind: "item" | "group"; id: string };
const DRAG_TYPE = "application/x-audiotheca-arrange";

/**
 * Shows a surface laid out in rows of groups. In arrange mode every block and
 * group can be dragged, or moved with its buttons, to another place, joined
 * into a group or split out, and groups can be named and folded.
 */
export function ArrangeSurface({ layout, onChange, editing, label, itemLabel, renderItem, itemClass, allowCompact, className }: {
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
  className?: string;
}) {
  const dragged = useRef<Dragged | null>(null);
  const [over, setOver] = useState<string | null>(null);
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
            const showHeader = editing || named || group.collapsed;
            return [
              <section key={group.id} className="arr-group" data-grouped={several || named || undefined}
                data-collapsed={group.collapsed || undefined} data-compact={group.compact || undefined}
                aria-label={named || several ? groupName(group) : undefined}
                {...(editing ? target(`group-${group.id}`, (what) => joinGroup(group, what)) : {})}>
                {showHeader && (
                  <header className="arr-group-head">
                    {editing && (
                      <span className="arr-handle" draggable title="Drag to move this group" aria-hidden="true"
                        onDragStart={(event) => start(event, { kind: "group", id: group.id })} onDragEnd={end}>⠿</span>
                    )}
                    {editing ? (
                      <input className="arr-name" value={group.name ?? ""} placeholder={several ? "Group name" : "Name"}
                        aria-label={`Name of ${groupName(group)}`} maxLength={40}
                        onChange={(event) => change(updateGroup(layout, group.id, { name: event.target.value }), "Name group")} />
                    ) : (
                      <b className="arr-title">{groupName(group)}</b>
                    )}
                    <button type="button" className="arr-btn" aria-expanded={!group.collapsed}
                      aria-label={`${group.collapsed ? "Show" : "Fold"} ${groupName(group)}`}
                      title={group.collapsed ? "Show" : "Fold"}
                      onClick={() => change(updateGroup(layout, group.id, { collapsed: !group.collapsed }), group.collapsed ? "Show group" : "Fold group")}>
                      {group.collapsed ? "▸" : "▾"}
                    </button>
                    {editing && <>
                      {allowCompact && (
                        <button type="button" className="arr-btn" aria-pressed={!!group.compact} title={allowCompact}
                          aria-label={`${allowCompact}: ${groupName(group)}`}
                          onClick={() => change(updateGroup(layout, group.id, { compact: !group.compact }), "Compact group")}>⇕</button>
                      )}
                      <button type="button" className="arr-btn" aria-label={`Move ${groupName(group)} left`} title="Move left"
                        disabled={groupIndex === 0} onClick={() => change(nudgeGroup(layout, group.id, -1), "Move")}>◀</button>
                      <button type="button" className="arr-btn" aria-label={`Move ${groupName(group)} right`} title="Move right"
                        disabled={groupIndex === row.groups.length - 1} onClick={() => change(nudgeGroup(layout, group.id, 1), "Move")}>▶</button>
                      <button type="button" className="arr-btn" aria-label={`Move ${groupName(group)} up a row`} title="Up a row (a new row at the top)"
                        disabled={(rowIndex === 0 && row.groups.length === 1) || (rowIndex === 0 && layout.rows.length >= MAX_LAYOUT_ROWS)}
                        onClick={() => change(shiftGroupRow(layout, group.id, -1), "Move")}>▲</button>
                      <button type="button" className="arr-btn" aria-label={`Move ${groupName(group)} down a row`} title="Down a row (a new row at the bottom)"
                        disabled={(rowIndex === layout.rows.length - 1 && row.groups.length === 1) || (rowIndex === layout.rows.length - 1 && layout.rows.length >= MAX_LAYOUT_ROWS)}
                        onClick={() => change(shiftGroupRow(layout, group.id, 1), "Move")}>▼</button>
                      <button type="button" className="arr-btn arr-text" aria-label={`Group ${groupName(group)} with the next block`}
                        title="Group with the block to the right" disabled={groupIndex === row.groups.length - 1}
                        onClick={() => change(mergeWithNext(layout, group.id, 1), "Group")}>Join</button>
                      {several && (
                        <button type="button" className="arr-btn arr-text" aria-label={`Ungroup ${groupName(group)}`} title="Split into separate blocks"
                          onClick={() => change(ungroup(layout, group.id), "Ungroup")}>Split</button>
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
                              title="Make this its own block"
                              onClick={() => change(moveItemToSpot(layout, item, { row: rowIndex, index: groupIndex + 1 }), "Ungroup")}>Out</button>
                          </div>
                        )}
                        {renderItem(item, group)}
                      </div>
                    ))}
                  </div>
                )}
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
          Drop here for a new row
        </div>
      )}
    </div>
  );
}
