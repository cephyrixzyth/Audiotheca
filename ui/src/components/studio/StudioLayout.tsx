import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  DEFAULT_LAYOUTS, PANEL_MAX_HEIGHT, PANEL_MIN_HEIGHT, STUDIO_DOCKS, STUDIO_LAYOUT_STORAGE, STUDIO_PANELS, STUDIO_PRESETS,
  SIDE_DOCK_DEFAULTS, SIDE_DOCK_MAX, SIDE_DOCK_MIN, exportStudioLayoutFile, panelHeight, parseStudioLayoutFile, readStudioLayouts, sideDockWidth, studioDocks, writeStudioLayouts,
  type Dock, type PanelId, type PanelPlacement, type SavedStudioLayout, type SideDock, type StudioLayout, type StudioLayouts, type StudioView,
} from "../../studio/layout";
import "./layout.css";
import { download } from "./studioPrefs";
import { PanelControls } from "../../ui/PanelControls";
import { PanelWindowSlot, usePanelWindow } from "../../ui/PanelWindow";
import { useToast } from "../../ui/Toast";

import { t } from "../../i18n";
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

  // Undo keeps the panels, dock widths and tips as they were before each change. Changes in a
  // quick run (dragging a dock edge) count as one; saved layouts are not part of it.
  const history = useRef<{ view: StudioView; layout: Omit<StudioLayouts, "saved"> }[]>([]);
  const lastChange = useRef(0);
  function remember(current: StudioLayouts) {
    const now = Date.now();
    const quick = now - lastChange.current < 400;
    lastChange.current = now;
    if (quick && history.current.length) return;
    const { saved: _saved, ...layout } = current;
    history.current = [...history.current.slice(-19), { view, layout }];
  }
  function persist(updater: (state: StudioLayouts) => StudioLayouts, layoutChange = true) {
    const before = unsaved.current ?? readStudioLayouts();
    const next = updater(before);
    if (layoutChange) remember(before);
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
  function load(saved: SavedStudioLayout) {
    persist((current) => ({
      ...current,
      sideWidths: saved.sideWidths ?? current.sideWidths,
      showTips: saved.showTips ?? current.showTips,
      views: { ...current.views, [saved.view]: saved.panels },
    }));
    setView(saved.view);
  }
  function reveal(id: PanelId, target = view) {
    edit((items) => items.map((panel) => panel.id === id ? { ...panel, hidden: false, folded: false } : panel), target);
    setView(target);
  }
  /** Puts back the layout from before the last change. Returns false when there is nothing to undo. */
  function undo() {
    const previous = history.current.pop();
    if (!previous) return false;
    lastChange.current = 0;
    persist((current) => ({ ...previous.layout, saved: current.saved }), false);
    setView(previous.view);
    return true;
  }
  return {
    panels, update, move, apply, load, reveal, undo, canUndo: history.current.length > 0,
    saved: state.saved, sideWidths: state.sideWidths ?? {},
    showTips: state.showTips !== false,
    setShowTips: (showTips: boolean) => persist((current) => ({ ...current, showTips })),
    resizeDock: (dock: SideDock, width: number) => persist((current) => ({
      ...current, sideWidths: { ...current.sideWidths, [dock]: sideDockWidth(width) },
    })),
    save: (name: string) => persist((current) => ({
      ...current,
      saved: [...current.saved.filter((item) => item.name !== name), {
        name, view, panels, sideWidths: current.sideWidths, showTips: current.showTips,
      }],
    }), false),
    remove: (name: string) => persist((current) => ({ ...current, saved: current.saved.filter((item) => item.name !== name) }), false),
    rename: (from: string, to: string) => persist((current) => ({
      ...current,
      saved: current.saved.filter((item) => item.name !== to).map((item) => item.name === from ? { ...item, name: to } : item),
    }), false),
    /** Imported layouts replace saved ones with the same name and keep the rest. */
    importSaved: (incoming: SavedStudioLayout[]) => persist((current) => ({
      ...current,
      saved: [...current.saved.filter((item) => !incoming.some((next) => next.name === item.name)), ...incoming],
    }), false),
  };
}

type Controller = ReturnType<typeof useStudioLayout>;

export function LayoutOptions({ layout }: { layout: Controller }) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState("");
  const importer = useRef<HTMLInputElement>(null);
  const saved = layout.saved.find((item) => item.name === selected);
  return (
    <details className="daw-layout-options">
      <summary>{t("Layouts")}</summary>
      <div className="daw-layout-fields">
        <label className="daw-field">
          <span>{t("Preset")}</span>
          <select aria-label={t("Studio layout preset")} value="" onChange={(event) => {
            const preset = STUDIO_PRESETS.find((item) => item.id === event.target.value);
            if (preset) layout.apply(preset.view, preset.panels);
          }}>
            <option value="">{t("Choose preset…")}</option>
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
            <span>{t("Layout name")}</span>
            <input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
          </label>
          <button type="submit" className="daw-button" disabled={!name.trim()}>{t("Save layout")}</button>
        </form>
        <label className="daw-field">
          <span>{t("Saved layouts")}</span>
          <select aria-label={t("Saved Studio layouts")} value={selected} onChange={(event) => setSelected(event.target.value)}>
            <option value="">{t("Choose saved layout…")}</option>
            {layout.saved.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
        </label>
        <button type="button" className="daw-button" disabled={!saved} onClick={() => saved && layout.load(saved)}>{t("Load layout")}</button>
        <button type="button" className="daw-button" disabled={!layout.canUndo} title={t("Puts the panels back the way they were before the last change")} onClick={() => {
          if (layout.undo()) setStatus("Last layout change undone.");
        }}>{t("Undo layout change")}</button>
        <button type="button" className="daw-button" disabled={!saved || !name.trim() || name.trim() === saved.name} title={t("Gives the chosen layout the name typed above")} onClick={() => {
          if (!saved) return;
          const to = name.trim();
          layout.rename(saved.name, to);
          setSelected(to);
          setStatus(`Renamed to ${to}.`);
        }}>{t("Rename layout")}</button>
        <button type="button" className="daw-button" disabled={!saved} onClick={() => {
          if (!saved) return;
          layout.remove(saved.name);
          setSelected("");
          setStatus("Layout deleted.");
        }}>{t("Delete layout")}</button>
        <button type="button" className="daw-button" disabled={!layout.saved.length} onClick={() => {
          download(new Blob([exportStudioLayoutFile(layout.saved)], { type: "application/json" }), "audiotheca-studio-layouts.json");
          setStatus(`Exported ${layout.saved.length === 1 ? "1 layout" : `${layout.saved.length} layouts`}.`);
        }}>{t("Export layouts")}</button>
        <button type="button" className="daw-button" onClick={() => importer.current?.click()}>{t("Import layouts")}</button>
        <input ref={importer} type="file" accept=".json,application/json" hidden aria-label={t("Studio layouts file")} onChange={async (event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file) return;
          try {
            const incoming = parseStudioLayoutFile(await file.text());
            layout.importSaved(incoming);
            setSelected(incoming[0].name);
            setStatus(`Imported ${incoming.length === 1 ? "1 layout" : `${incoming.length} layouts`}. Choose one and press Load layout.`);
          } catch (error) {
            setStatus(error instanceof Error ? error.message : String(error));
          }
        }} />
      </div>
      <fieldset className="daw-panel-visibility">
        <legend>{t("Show panels")}</legend>
        {layout.panels.map((panel) => (
          <label key={panel.id} className="daw-check">
            <input type="checkbox" checked={!panel.hidden} onChange={(event) => layout.update(panel.id, { hidden: !event.target.checked })} />
            {STUDIO_PANELS[panel.id]}
          </label>
        ))}
      </fieldset>
      <label className="daw-check">
        <input type="checkbox" checked={layout.showTips} onChange={(event) => layout.setShowTips(event.target.checked)} />
        {t("Show timeline editing tips")}
      </label>
      {status && <p role="status" className="daw-hint">{status}</p>}
    </details>
  );
}

function DockedPanel({ panel, layout, children, drag, drop, moveFocus, earlier, later }: {
  panel: PanelPlacement;
  layout: Controller;
  children: ReactNode;
  drag: (panel: PanelId | null) => void;
  drop: (dock: Dock, before: PanelId) => void;
  moveFocus: (id: PanelId, dock: Dock) => void;
  earlier?: () => void;
  later?: () => void;
}) {
  const { id, dock, folded, height } = panel;
  const title = STUDIO_PANELS[id];
  const body = useRef<HTMLDivElement>(null);
  const resize = useRef<{ y: number; height: number } | null>(null);
  const currentHeight = () => height ?? body.current?.clientHeight ?? PANEL_MIN_HEIGHT;
  const setHeight = (value: number) => layout.update(id, { height: panelHeight(value) });
  const ownWindow = usePanelWindow(`studio-${id}`, title);
  const toast = useToast();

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
        <PanelControls title={title} collapse="never" className="daw-panel-controls"
          lead={<select aria-label={`Dock ${title}`} value={dock} onChange={(event) => moveFocus(id, event.target.value as Dock)}>
            {studioDocks.map((item) => <option key={item} value={item}>{STUDIO_DOCKS[item]}</option>)}
          </select>}
          actions={[
            { kind: "move-up", label: `Move ${title} up`, icon: "↑", disabled: !earlier, onSelect: () => earlier?.() },
            { kind: "move-down", label: `Move ${title} down`, icon: "↓", disabled: !later, onSelect: () => later?.() },
            { kind: "fold", label: `${folded ? "Unfold" : "Fold"} ${title}`, icon: folded ? "+" : "−", expanded: !folded,
              controls: `studio-panel-${id}`, onSelect: () => layout.update(id, { folded: !folded }) },
            { kind: "window", label: ownWindow.isOpen ? `Bring ${title} back` : `Open ${title} in its own window`, icon: ownWindow.isOpen ? "⧈" : "⧉",
              onSelect: () => ownWindow.isOpen ? ownWindow.close() : ownWindow.open() },
            { kind: "hide", label: `Hide ${title}`, icon: "×", onSelect: () => {
              ownWindow.close();
              layout.update(id, { hidden: true });
              toast({ tone: "info", message: `${title} is hidden. Layouts brings it back.`, undo: () => { layout.undo(); } });
            } },
          ]} />
      </div>
      <div ref={body} className="daw-dock-body" id={`studio-panel-${id}`} hidden={folded} style={height ? { height } : undefined}>
        {!folded && <PanelWindowSlot window={ownWindow} title={title}>{children}</PanelWindowSlot>}
      </div>
      {!folded && (
        <div className="daw-dock-resize" role="separator" tabIndex={0} aria-orientation="horizontal"
          aria-label={`Resize ${title}`} title={t("Resize panel. Double-click for automatic height.")}
          aria-valuemin={PANEL_MIN_HEIGHT} aria-valuemax={PANEL_MAX_HEIGHT}
          aria-valuenow={Math.round(height ?? body.current?.offsetHeight ?? PANEL_MIN_HEIGHT)}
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

function DockWidthHandle({ dock, width, resize }: { dock: SideDock; width: number; resize: (width: number) => void }) {
  const origin = useRef<{ x: number; width: number } | null>(null);
  const direction = dock === "left" ? 1 : -1;
  return <div className="daw-dock-width" role="separator" tabIndex={0} aria-orientation="vertical"
    aria-label={`Resize ${dock} dock`} aria-valuemin={SIDE_DOCK_MIN} aria-valuemax={SIDE_DOCK_MAX} aria-valuenow={width}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      origin.current = { x: event.clientX, width };
    }}
    onPointerMove={(event) => {
      if (origin.current) resize(origin.current.width + (event.clientX - origin.current.x) * direction);
    }}
    onLostPointerCapture={() => { origin.current = null; }}
    onKeyDown={(event) => {
      const step = event.shiftKey ? 64 : 16;
      switch (event.key) {
        case "ArrowLeft": resize(width - step * direction); break;
        case "ArrowRight": resize(width + step * direction); break;
        case "Home": resize(SIDE_DOCK_MIN); break;
        case "End": resize(SIDE_DOCK_MAX); break;
        case "Delete": resize(SIDE_DOCK_DEFAULTS[dock]); break;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    }} />;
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
  const bothSides = visible.some((p) => p.dock === "left") && visible.some((p) => p.dock === "right");
  const leftWidth = layout.sideWidths.left ?? (bothSides ? 192 : SIDE_DOCK_DEFAULTS.left);
  const rightWidth = layout.sideWidths.right ?? (bothSides ? 272 : SIDE_DOCK_DEFAULTS.right);
  const drop = (dock: Dock, before?: PanelId) => {
    if (dragging) layout.move(dragging, dock, before);
    setDragging(null);
  };
  return (
    <div ref={workspace} className="daw-docks" style={{ "--left-dock-width": leftWidth + "px", "--right-dock-width": rightWidth + "px" } as CSSProperties} data-left={visible.some((p) => p.dock === "left") || !!dragging}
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
            {dragging && <div className="daw-dock-target">{t("Dock")}{" "}{STUDIO_DOCKS[dock].toLowerCase()}</div>}
            {panels.length > 0 && (dock === "left" || dock === "right") &&
              <DockWidthHandle dock={dock} width={dock === "left" ? leftWidth : rightWidth} resize={(width) => layout.resizeDock(dock, width)} />}
            {panels.map((panel, index) => (
              <DockedPanel key={panel.id} panel={panel} layout={layout} drag={setDragging} drop={drop}
                earlier={index > 0 ? () => layout.move(panel.id, dock, panels[index - 1].id) : undefined}
                later={index + 1 < panels.length ? () => layout.move(panel.id, dock, panels[index + 2]?.id) : undefined}
                moveFocus={(id, dock) => { focus.current = id; layout.move(id, dock); }}>{content[panel.id]}</DockedPanel>
            ))}
          </div>
        );
      })}
      {!visible.length && <p className="daw-hint daw-docks-empty">{t("Choose panels under Layouts to open them.")}</p>}
    </div>
  );
}
