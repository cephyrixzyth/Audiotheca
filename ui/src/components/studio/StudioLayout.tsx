import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  DEFAULT_LAYOUTS, PANEL_MAX_HEIGHT, PANEL_MIN_HEIGHT, STUDIO_DOCKS, STUDIO_LAYOUT_STORAGE, STUDIO_PANELS, STUDIO_PRESETS,
  panelHeight, readStudioLayouts, studioDocks, writeStudioLayouts,
  type Dock, type PanelId, type PanelPlacement, type StudioLayout, type StudioLayouts, type StudioView,
} from "../../studio/layout";
import "./layout.css";

export function useStudioLayout(view: StudioView, setView: (view: StudioView) => void) {
  const [state, setState] = useState(readStudioLayouts);
  const unsaved = useRef<StudioLayouts | null>(null);
  const panels = state.views[view] ?? DEFAULT_LAYOUTS[view];
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!unsaved.current && (event.key === STUDIO_LAYOUT_STORAGE || event.key === null)) setState(readStudioLayouts());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  function persist(updater: (state: StudioLayouts) => StudioLayouts) {
    const next = updater(unsaved.current ?? readStudioLayouts());
    const stored = writeStudioLayouts(next);
    unsaved.current = stored ? null : next;
    setState(next);
    return stored;
  }
  function edit(updater: (panels: StudioLayout) => StudioLayout, target = view) {
    persist((current) => ({
      ...current,
      views: { ...current.views, [target]: updater(current.views[target] ?? DEFAULT_LAYOUTS[target]) },
    }));
  }
  function update(id: PanelId, patch: Partial<Omit<PanelPlacement, "id">>) {
    edit((layout) => layout.map((panel) => panel.id === id ? { ...panel, ...patch } : panel));
  }
  function move(id: PanelId, dock: Dock, before?: PanelId) {
    edit((layout) => {
      const panel = layout.find((item) => item.id === id);
      if (!panel || before === id) return layout;
      const next = layout.filter((item) => item.id !== id);
      const index = next.findIndex((item) => item.id === before);
      next.splice(index < 0 ? next.length : index, 0, { ...panel, dock });
      return next;
    });
  }
  function apply(nextView: StudioView, next: StudioLayout) {
    edit(() => next, nextView);
    setView(nextView);
  }
  function reveal(id: PanelId, target = view) {
    edit((items) => items.map((panel) => panel.id === id ? { ...panel, hidden: false, folded: false } : panel), target);
    setView(target);
  }
  return {
    panels, update, move, apply, reveal, saved: state.saved,
    save: (name: string) => persist((current) => ({
      ...current,
      saved: [...current.saved.filter((item) => item.name !== name), { name, view, panels }],
    })),
    remove: (name: string) => persist((current) => ({ ...current, saved: current.saved.filter((item) => item.name !== name) })),
  };
}

type Controller = ReturnType<typeof useStudioLayout>;

export function LayoutOptions({ layout }: { layout: Controller }) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState("");
  const saved = layout.saved.find((item) => item.name === selected);
  return (
    <details className="daw-layout-options">
      <summary>Layouts</summary>
      <div className="daw-layout-fields">
        <label className="daw-field">
          <span>Preset</span>
          <select aria-label="Studio layout preset" value="" onChange={(event) => {
            const preset = STUDIO_PRESETS.find((item) => item.id === event.target.value);
            if (preset) layout.apply(preset.view, preset.panels);
          }}>
            <option value="">Choose preset…</option>
            {STUDIO_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
          </select>
        </label>
        <form onSubmit={(event) => {
          event.preventDefault();
          const trimmed = name.trim();
          if (!trimmed) return;
          const stored = layout.save(trimmed);
          setSelected(trimmed);
          setStatus(stored ? "Layout saved." : "Layout saved for this visit. Browser storage is unavailable.");
        }}>
          <label className="daw-field">
            <span>Layout name</span>
            <input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
          </label>
          <button type="submit" className="daw-button" disabled={!name.trim()}>Save layout</button>
        </form>
        <label className="daw-field">
          <span>Saved layouts</span>
          <select aria-label="Saved Studio layouts" value={selected} onChange={(event) => setSelected(event.target.value)}>
            <option value="">Choose saved layout…</option>
            {layout.saved.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
        </label>
        <button type="button" className="daw-button" disabled={!saved} onClick={() => saved && layout.apply(saved.view, saved.panels)}>Load layout</button>
        <button type="button" className="daw-button" disabled={!saved} onClick={() => {
          if (!saved) return;
          layout.remove(saved.name);
          setSelected("");
          setStatus("Layout deleted.");
        }}>Delete layout</button>
      </div>
      <fieldset className="daw-panel-visibility">
        <legend>Show panels</legend>
        {layout.panels.map((panel) => (
          <label key={panel.id} className="daw-check">
            <input type="checkbox" checked={!panel.hidden} onChange={(event) => layout.update(panel.id, { hidden: !event.target.checked })} />
            {STUDIO_PANELS[panel.id]}
          </label>
        ))}
      </fieldset>
      {status && <p role="status" className="daw-hint">{status}</p>}
    </details>
  );
}

function DockedPanel({ panel, layout, children, drag, drop, moveFocus }: {
  panel: PanelPlacement;
  layout: Controller;
  children: ReactNode;
  drag: (panel: PanelId | null) => void;
  drop: (dock: Dock, before: PanelId) => void;
  moveFocus: (id: PanelId, dock: Dock) => void;
}) {
  const { id, dock, folded, height } = panel;
  const title = STUDIO_PANELS[id];
  const body = useRef<HTMLDivElement>(null);
  const resize = useRef<{ y: number; height: number } | null>(null);
  const currentHeight = () => height ?? body.current?.clientHeight ?? PANEL_MIN_HEIGHT;
  const setHeight = (value: number) => layout.update(id, { height: panelHeight(value) });

  return (
    <div className="daw-docked-panel" data-studio-panel={id} onDrop={(event) => {
      if (!event.dataTransfer.types.includes("application/x-audiotheca-dock")) return;
      event.preventDefault();
      event.stopPropagation();
      drop(dock, id);
    }}>
      <div className="daw-dock-header">
        <span className="daw-dock-grip" draggable title={`Drag ${title} to a dock`} onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-audiotheca-dock", id);
          drag(id);
        }} onDragEnd={() => drag(null)}>{title}</span>
        <select aria-label={`Dock ${title}`} value={dock} onChange={(event) => moveFocus(id, event.target.value as Dock)}>
          {studioDocks.map((item) => <option key={item} value={item}>{STUDIO_DOCKS[item]}</option>)}
        </select>
        <button type="button" className="daw-mini" aria-label={`${folded ? "Unfold" : "Fold"} ${title}`} aria-expanded={!folded}
          aria-controls={`studio-panel-${id}`} onClick={() => layout.update(id, { folded: !folded })}>{folded ? "+" : "−"}</button>
      </div>
      <div ref={body} className="daw-dock-body" id={`studio-panel-${id}`} hidden={folded} style={height ? { height } : undefined}>
        {!folded && children}
      </div>
      {!folded && (
        <div className="daw-dock-resize" role="separator" tabIndex={0} aria-orientation="horizontal"
          aria-label={`Resize ${title}`} title="Resize panel. Double-click for automatic height."
          aria-valuemin={PANEL_MIN_HEIGHT} aria-valuemax={PANEL_MAX_HEIGHT} aria-valuenow={height}
          onDoubleClick={() => layout.update(id, { height: undefined })}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            resize.current = { y: event.clientY, height: currentHeight() };
          }}
          onPointerMove={(event) => {
            if (resize.current) setHeight(resize.current.height + event.clientY - resize.current.y);
          }}
          onLostPointerCapture={() => { resize.current = null; }}
          onKeyDown={(event) => {
            if (!["ArrowUp", "ArrowDown", "Home", "End", "Delete"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Delete") layout.update(id, { height: undefined });
            else if (event.key === "Home") setHeight(PANEL_MIN_HEIGHT);
            else if (event.key === "End") setHeight(PANEL_MAX_HEIGHT);
            else setHeight(currentHeight() + (event.key === "ArrowDown" ? 24 : -24));
          }}
        />
      )}
    </div>
  );
}

export function StudioDocks({ layout, content }: { layout: Controller; content: Record<PanelId, ReactNode> }) {
  const [dragging, setDragging] = useState<PanelId | null>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const focus = useRef<PanelId | null>(null);
  useEffect(() => {
    if (!focus.current) return;
    workspace.current?.querySelector<HTMLSelectElement>(`[data-studio-panel="${focus.current}"] .daw-dock-header select`)?.focus();
    focus.current = null;
  }, [layout.panels]);
  const visible = layout.panels.filter(({ hidden, id }) => !hidden && content[id] != null);
  const drop = (dock: Dock, before?: PanelId) => {
    if (dragging) layout.move(dragging, dock, before);
    setDragging(null);
  };
  return (
    <div ref={workspace} className="daw-docks" data-left={visible.some((p) => p.dock === "left") || !!dragging}
      data-right={visible.some((p) => p.dock === "right") || !!dragging}>
      {(["center", "left", "right", "bottom"] as const).map((dock) => {
        const panels = visible.filter((panel) => panel.dock === dock);
        if (!panels.length && !dragging) return null;
        return (
          <div key={dock} className="daw-dock-column" data-studio-dock={dock}
            onDragOver={(event) => {
              if (!dragging || !event.dataTransfer.types.includes("application/x-audiotheca-dock")) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }}
            onDrop={(event) => {
              if (!dragging || !event.dataTransfer.types.includes("application/x-audiotheca-dock")) return;
              event.preventDefault();
              drop(dock);
            }}>
            {dragging && <div className="daw-dock-target">Dock {STUDIO_DOCKS[dock].toLowerCase()}</div>}
            {panels.map((panel) => (
              <DockedPanel key={panel.id} panel={panel} layout={layout} drag={setDragging} drop={drop}
                moveFocus={(id, dock) => { focus.current = id; layout.move(id, dock); }}>{content[panel.id]}</DockedPanel>
            ))}
          </div>
        );
      })}
      {!visible.length && <p className="daw-hint daw-docks-empty">Choose panels under Layouts to open them.</p>}
    </div>
  );
}
