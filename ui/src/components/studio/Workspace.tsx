import { useRef, useState } from "react";
import type { CSSProperties, DragEvent, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { DropdownMenu } from "../../ui/DropdownMenu";
import type { DropdownItem } from "../../ui/DropdownMenu";
import { PANELS, PANEL_IDS, PRESETS, SIDE_MAX, SIDE_MIN, dockOf, hidePanel, movePanel, sameLayout, shiftPanel, showPanel, toggleCollapsed } from "../../studio/layout";
import type { Dock, Layout, NamedLayout, PanelId } from "../../studio/layout";

/** What Studio supplies for each panel. `null` content means the panel has nothing to show now. */
export type PanelContent = Partial<Record<PanelId, ReactNode | null>>;

const DRAG_TYPE = "application/x-audiotheca-panel";
const DOCK_LABEL: Record<Dock, string> = { left: "left", right: "right", bottom: "bottom", center: "centre tabs" };

type WorkspaceProps = {
  layout: Layout;
  setLayout: (next: Layout) => void;
  panels: PanelContent;
  /** The centre tab on show. */
  active: PanelId;
  /** Panels kept open whatever the layout says (Recording while recording). */
  forceOpen?: PanelId[];
};

/** Panels in their docks: tabs in the centre, stacks at the sides and bottom, resizable side docks. */
export function Workspace({ layout, setLayout, panels, active, forceOpen = [] }: WorkspaceProps) {
  const [dragging, setDraggingState] = useState<PanelId | null>(null);
  // Drag events can arrive before React re-renders, so the dragged panel is also kept in a ref.
  const dragRef = useRef<PanelId | null>(null);
  const setDragging = (id: PanelId | null) => {
    dragRef.current = id;
    setDraggingState(id);
  };
  const [target, setTarget] = useState<string>("");
  const shown = (id: PanelId) => panels[id] !== undefined && panels[id] !== null;
  const list = (dock: Dock) => layout.docks[dock].filter(shown);

  const dropOn = (dock: Dock, before?: PanelId) => ({
    onDragOver: (e: DragEvent) => {
      const id = dragRef.current;
      if (!id || !PANELS[id].docks.includes(dock)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      setTarget(dock + ":" + (before ?? ""));
    },
    onDrop: (e: DragEvent) => {
      const id = (e.dataTransfer.getData(DRAG_TYPE) || dragRef.current) as PanelId | null;
      if (!id || !(id in PANELS) || !PANELS[id].docks.includes(dock)) return;
      e.preventDefault();
      e.stopPropagation();
      const order = layout.docks[dock].filter((p) => p !== id);
      const index = before ? order.indexOf(before) : order.length;
      setLayout(movePanel(layout, id, dock, index < 0 ? order.length : index));
      setDragging(null);
      setTarget("");
    },
  });
  const grip = (id: PanelId) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.setData(DRAG_TYPE, id);
      e.dataTransfer.effectAllowed = "move";
      setDragging(id);
    },
    onDragEnd: () => {
      setDragging(null);
      setTarget("");
    },
  });

  const panel = (id: PanelId, dock: Dock) => {
    const collapsed = layout.collapsed.includes(id) && !forceOpen.includes(id);
    const info = PANELS[id];
    const order = layout.docks[dock];
    const i = order.indexOf(id);
    const items: DropdownItem[] = [
      { id: "up", label: "Move up", disabled: i <= 0, onSelect: () => setLayout(shiftPanel(layout, id, -1)) },
      { id: "down", label: "Move down", disabled: i >= order.length - 1, onSelect: () => setLayout(shiftPanel(layout, id, 1)) },
      ...info.docks.filter((d) => d !== dock).map((d) => ({ id: "to-" + d, label: d === "center" ? "Show as a tab" : `Dock ${DOCK_LABEL[d]}`, onSelect: () => setLayout(movePanel(layout, id, d)) })),
      { id: "hide", label: "Hide panel", onSelect: () => setLayout(hidePanel(layout, id)) },
    ];
    return (
      <div key={id} className={"daw-panel" + (collapsed ? " is-collapsed" : "") + (target === dock + ":" + id ? " is-drop-before" : "")} data-panel={id} {...dropOn(dock, id)}>
        <div className="daw-panel-head">
          <span className="daw-panel-grip" title={`Drag to move ${info.title}`} aria-hidden="true" {...grip(id)}>
            ⠿
          </span>
          <button type="button" className="daw-panel-title" aria-expanded={!collapsed} onClick={() => setLayout(toggleCollapsed(layout, id))} title={info.description}>
            <i className="daw-panel-caret" aria-hidden="true" />
            <span>{info.title}</span>
          </button>
          <DropdownMenu
            align="end"
            ariaLabel={`${info.title} panel`}
            trigger={
              <button type="button" className="daw-panel-menu" aria-label={`${info.title} panel options`}>
                ⋯
              </button>
            }
            items={items}
          />
        </div>
        {!collapsed && <div className="daw-panel-body">{panels[id]}</div>}
      </div>
    );
  };

  const stack = (dock: Exclude<Dock, "center">) => {
    const ids = list(dock);
    if (!ids.length && !dragging) return null;
    const canTake = !!dragging && PANELS[dragging].docks.includes(dock);
    // An empty side dock appears over the edge while dragging, so nothing reflows under the pointer.
    if (!ids.length && dock !== "bottom")
      return canTake ? (
        <div className={`daw-dock-ghost daw-dock-ghost-${dock}` + (target === dock + ":" ? " is-drop" : "")} {...dropOn(dock)}>
          Drop to dock {DOCK_LABEL[dock]}
        </div>
      ) : null;
    return (
      <div className={`daw-dock daw-dock-${dock}` + (target === dock + ":" ? " is-drop" : "") + (!ids.length ? " is-empty" : "")} aria-label={`${dock[0].toUpperCase() + dock.slice(1)} panels`} role="group" {...dropOn(dock)}>
        {ids.map((id) => panel(id, dock))}
        {canTake && <div className="daw-dock-drop">Drop to dock {DOCK_LABEL[dock]}</div>}
      </div>
    );
  };

  const left = stack("left");
  const right = stack("right");
  const bottom = stack("bottom");
  const hasLeft = list("left").length > 0;
  const hasRight = list("right").length > 0;
  const columns = [hasLeft ? `${layout.left}px 6px` : "", "minmax(0, 1fr)", hasRight ? `6px ${layout.right}px` : ""].filter(Boolean).join(" ");
  const center = list("center").includes(active) ? active : list("center")[0];
  return (
    <div className={"daw-workspace" + (dragging ? " is-dragging" : "")} style={{ "--daw-columns": columns } as CSSProperties}>
      {left}
      {hasLeft && <Splitter side="left" layout={layout} setLayout={setLayout} />}
      <div className="daw-dock daw-dock-center" {...dropOn("center")}>
        {center && panels[center]}
      </div>
      {hasRight && <Splitter side="right" layout={layout} setLayout={setLayout} />}
      {right}
      {bottom}
    </div>
  );
}

function Splitter({ side, layout, setLayout }: { side: "left" | "right"; layout: Layout; setLayout: (l: Layout) => void }) {
  const start = useRef<{ x: number; width: number } | null>(null);
  const width = layout[side];
  const set = (w: number) => setLayout({ ...layout, [side]: Math.round(Math.max(SIDE_MIN, Math.min(SIDE_MAX, w))) });
  const sign = side === "left" ? 1 : -1;
  return (
    <div
      className="daw-splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${side} panels`}
      aria-valuemin={SIDE_MIN}
      aria-valuemax={SIDE_MAX}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(e: ReactPointerEvent) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, width };
      }}
      onPointerMove={(e: ReactPointerEvent) => {
        if (start.current) set(start.current.width + sign * (e.clientX - start.current.x));
      }}
      onPointerUp={() => (start.current = null)}
      onPointerCancel={() => (start.current = null)}
      onKeyDown={(e: ReactKeyboardEvent) => {
        const step = e.shiftKey ? 64 : 16;
        if (e.key === "ArrowLeft") set(width - sign * step);
        else if (e.key === "ArrowRight") set(width + sign * step);
        else if (e.key === "Home") set(SIDE_MIN);
        else if (e.key === "End") set(SIDE_MAX);
        else return;
        e.preventDefault();
      }}
    />
  );
}

/** The Layout menu: built-in layouts, saved layouts, panel visibility and saving the current arrangement. */
export function LayoutMenu({
  layout,
  setLayout,
  saved,
  setSaved,
  apply = setLayout,
}: {
  layout: Layout;
  setLayout: (l: Layout) => void;
  /** Switches to a whole layout (a preset or a saved one). */
  apply?: (l: Layout) => void;
  saved: NamedLayout[];
  setSaved: (list: NamedLayout[]) => void;
}) {
  const [naming, setNaming] = useState<string | null>(null);
  const match = [...PRESETS, ...saved].find((p) => sameLayout(p.layout, layout));
  const items: DropdownItem[] = [
    { id: "presets", label: <small className="daw-menu-label">Layouts</small>, disabled: true },
    ...PRESETS.map((p) => ({ id: "preset-" + p.id, label: p.name, title: p.description, active: match?.id === p.id, onSelect: () => apply(p.layout) })),
    ...(saved.length ? [{ id: "saved", label: <small className="daw-menu-label">Your layouts</small>, disabled: true }] : []),
    ...saved.map((p) => ({ id: "saved-" + p.id, label: p.name, active: match?.id === p.id, onSelect: () => apply(p.layout) })),
    { id: "save", label: "Save layout…", title: "Keep this arrangement of panels under a name", onSelect: () => setNaming(match && saved.includes(match as NamedLayout) ? match.name : "") },
    ...(match && saved.some((s) => s.id === match.id) ? [{ id: "delete", label: `Delete “${match.name}”`, tone: "danger" as const, onSelect: () => setSaved(saved.filter((s) => s.id !== match.id)) }] : []),
    { id: "panels", label: <small className="daw-menu-label">Panels</small>, disabled: true },
    ...PANEL_IDS.filter((id) => id !== "arrange").map((id) => {
      const on = dockOf(layout, id) !== null;
      return {
        id: "panel-" + id,
        label: (on ? "✓ " : "   ") + PANELS[id].title,
        title: PANELS[id].description,
        onSelect: () => setLayout(on ? hidePanel(layout, id) : showPanel(layout, id)),
      };
    }),
    { id: "compact", label: (layout.compact ? "✓ " : "   ") + "Hide help text", onSelect: () => setLayout({ ...layout, compact: !layout.compact }) },
  ];
  return (
    <span className="daw-layout-menu">
      <DropdownMenu
        align="end"
        ariaLabel="Studio layout"
        trigger={
          <button type="button" className="daw-button" aria-label="Studio layout" title="Arrange panels and switch layouts">
            Layout: {match?.name ?? "Custom"} ▾
          </button>
        }
        items={items}
      />
      {naming !== null && (
        <form
          className="daw-layout-save"
          onSubmit={(e) => {
            e.preventDefault();
            const name = naming.trim().slice(0, 60);
            if (!name) return;
            const existing = saved.find((s) => s.name.toLowerCase() === name.toLowerCase());
            const entry: NamedLayout = { id: existing?.id ?? "u" + Date.now().toString(36), name, layout };
            setSaved(existing ? saved.map((s) => (s.id === existing.id ? entry : s)) : [...saved, entry]);
            setNaming(null);
          }}
        >
          <input autoFocus aria-label="Layout name" placeholder="Layout name" value={naming} maxLength={60} onChange={(e) => setNaming(e.currentTarget.value)} onKeyDown={(e) => e.key === "Escape" && setNaming(null)} />
          <button type="submit" className="daw-button" disabled={!naming.trim()}>
            Save layout
          </button>
          <button type="button" className="daw-button" onClick={() => setNaming(null)}>
            Cancel
          </button>
        </form>
      )}
    </span>
  );
}
