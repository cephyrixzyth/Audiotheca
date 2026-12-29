import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sendStudioCommand } from "../studio/events";
import * as RadixDialog from "@radix-ui/react-dialog";
import { useLocation, useNavigate } from "react-router-dom";
import { fetchSpecCatalog, pinView, unpinView } from "../api/client";
import { useFileExplorer } from "../contexts/FileExplorerContext";
import { useTheme } from "../contexts/ThemeContext";
import { pathForTab, workspaceLocation } from "../routes";
import type { TabId } from "../types";
import { WorkspaceIcon } from "../ui/WorkspaceIcon";
import { ALL_TABS } from "./NavTabs";
import { STUDIO_PRESETS, readStudioLayouts } from "../studio/layout";
import { requestNavMode } from "../utils/navMode";
import { LABEL_MODES, setLabelMode } from "../utils/labelMode";
import { DENSITIES, MOTIONS, TEXT_SIZES, setDensity, setMotion, setTextSize } from "../utils/lookPrefs";
import { viewName, viewRoute } from "../utils/pinnedViews";
import { useToast } from "../ui";
import { openWalkthrough } from "./walkthrough/steps";
import styles from "./CommandPalette.module.css";

/** Event other components (e.g. a topbar button) dispatch to open the palette. */
export const OPEN_COMMAND_PALETTE_EVENT = "audiotheca:command-palette";

interface Command {
  id: string;
  label: string;
  hint?: string;
  keywords: string;
  run: () => void;
}

type SpecEntry = { code: string; title: string; section: string };

/**
 * ⌘K / Ctrl+K command palette. Surfaces the app's full depth — every tab, key
 * actions, and all 91 architecture spec codes — behind a single fuzzy search,
 * so the dense feature set is discoverable without cluttering the nav.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [specs, setSpecs] = useState<SpecEntry[]>([]);
  const navigate = useNavigate();
  const location = useLocation();
  const { openAtRoots } = useFileExplorer();
  const { themes, activeTheme, setActiveTheme } = useTheme();
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    function show() {
      if (open) return;
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
    }
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      if (e.repeat) return;
      if (open) setOpen(false);
      else show();
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, show);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, show);
    };
  }, [open]);

  useEffect(() => {
    if (!open || specs.length) return;
    void fetchSpecCatalog()
      .then((payload) => {
        const entries = (payload.entries ?? []) as SpecEntry[];
        setSpecs(entries.map((e) => ({ code: e.code, title: e.title, section: e.section })));
      })
      .catch(() => undefined);
  }, [open, specs.length]);

  const goTab = useCallback(
    (tab: TabId) => {
      const params = new URLSearchParams(location.search);
      params.delete("studioMode");
      navigate(workspaceLocation(pathForTab(tab), params.toString()));
    },
    [navigate, location.search],
  );

  const commands = useMemo<Command[]>(() => {
    // Saved Studio layouts can change while the palette is closed.
    if (!open) return [];
    const list: Command[] = ALL_TABS.map((t) => ({
      id: `tab-${t.id}`,
      label: t.label,
      hint: "Tab",
      keywords: `${t.label} ${t.title}`,
      run: () => goTab(t.id),
    }));
    const duplicatesTab = list.find((c) => c.id === "tab-duplicates");
    if (duplicatesTab) {
      duplicatesTab.keywords =
        "duplicates keeper chromaprint sononym acoustic near dupe fingerprint fpcalc fuzzy pack ssdeep tlsh";
    }
    const securityTab = list.find((c) => c.id === "tab-security");
    if (securityTab) {
      securityTab.keywords = "security malware pe capa capabilities pefile quarantine shred";
    }
    const environmentTab = list.find((c) => c.id === "tab-environment");
    if (environmentTab) {
      environmentTab.keywords =
        "environment installs license reconcile native access ilok plugin alliance themes orchestration net-safe sig-cap cooldown tag-prop storage tier";
    }
    list.push({
      id: "act-walkthrough",
      label: "Take the app tour",
      hint: "Help",
      keywords: "tour walkthrough tutorial onboarding introduction guide first run getting started",
      run: () => window.setTimeout(openWalkthrough, 0),
    });
    list.push({
      id: "act-library",
      label: "Library explorer",
      hint: "Open",
      keywords: "library explorer browse files roots search facets spot preview bpm key",
      run: () => openAtRoots(opener.current),
    });
    list.push({
      id: "act-near-dupes",
      label: "Acoustic near-dupes",
      hint: "Duplicates",
      keywords: "chromaprint sononym acoustic near dupe fingerprint fpcalc",
      run: () => goTab("duplicates"),
    });
    list.push({
      id: "act-fuzzy-pack",
      label: "Fuzzy pack dupes",
      hint: "Duplicates",
      keywords: "ssdeep tlsh fuzzy installer pack similarity",
      run: () => goTab("duplicates"),
    });
    list.push({
      id: "act-license-reconcile",
      label: "License reconcile",
      hint: "Environment",
      keywords: "native access ilok plugin alliance licensed orphaned install",
      run: () => goTab("environment"),
    });
    list.push({
      id: "act-orchestration",
      label: "Orchestration tools",
      hint: "Environment",
      keywords: "net-safe cln-sweep sig-cap drv-cooldwn tag-prop strg-tier cue-log dist-scan path-rloc",
      run: () => goTab("environment"),
    });
    list.push({
      id: "act-pe-caps",
      label: "PE capability hints",
      hint: "Security · Explorer",
      keywords: "pefile capa pe capabilities malware security explorer",
      run: () => goTab("security"),
    });
    list.push({
      id: "act-acoustid",
      label: "AcoustID lookup",
      hint: "Library",
      keywords: "acoustid musicbrainz fingerprint chromaprint lookup",
      run: () => openAtRoots(opener.current),
    });
    list.push({
      id: "act-library-health",
      label: "Check library health",
      hint: "Library health",
      keywords: "corrupt damaged clipping loudness lufs replaygain r128 fake lossless transcode upsampled checksum bit rot md5 dr",
      run: () => goTab("library-health"),
    });
    list.push({
      id: "act-library-tools",
      label: "Tag, analyze and organize the library",
      hint: "Library tools",
      keywords: "musicbrainz discogs cover art tag lookup bpm tempo key camelot chords sections rename cue split ucs sample pack license midi preset scrobble listenbrainz last.fm rclone offsite plugin update",
      run: () => goTab("library-tools"),
    });
    list.push({
      id: "act-vendor-research",
      label: "Vendor research plan",
      hint: "Vendors",
      keywords: "kvr vi-control research harvest searx vendor",
      run: () => goTab("vendors"),
    });
    const studio: [string, string, string][] = [
      ["split", "Split clips at the playhead", "cut razor separate"],
      ["duplicate", "Duplicate clips", "copy repeat"],
      ["duplicateLinked", "Make a linked copy of the clips", "instance alias ghost shared pattern"],
      ["unlink", "Unlink clips from their copies", "instance independent"],
      ["reverse", "Reverse clips", "backwards flip"],
      ["bounceTrack", "Bounce track in place", "freeze bake render print audio"],
      ["sampleClip", "Play the selected clip on a sampler", "instrument keys chop pitch granular midi"],
      ["insertBar", "Insert a bar at the playhead on every track", "gap time space shift"],
      ["removeRange", "Remove the loop range (or the bar at the playhead) and close the gap", "delete time cut gap ripple"],
      ["crossfade", "Crossfade touching clips", "fade join"],
      ["marker", "Add marker at the playhead", "locator memory location"],
      ["loop", "Toggle loop playback", "cycle repeat"],
      ["record", "Record onto the armed track", "microphone take input"],
      ["addTrack", "Add audio track", "new track"],
      ["addBus", "Add bus", "aux return group"],
      ["addMidi", "Add MIDI track", "instrument synth piano roll keyboard"],
      ["importVideo", "Import video to score", "film picture sync movie"],
      ["takes", "Show or hide takes for comping", "comp playlist lanes"],
      ["view:arrange", "Show the arrangement", "timeline edit window"],
      ["view:mix", "Show the mixer", "mix window faders inserts sends effects"],
      ["view:room", "Show the 3D listening room", "spatial vr webxr speakers"],
      ["bounce", "Bounce mix or stems", "export render wav flac stems lufs"],
      ["newProject", "New studio project", "empty blank session start"],
      ["openProject", "Open a studio project", "load file audiotheca session"],
      ["importProject", "Import a studio project into this session", "merge combine add tracks audiotheca"],
      ["importDaw", "Import a project from another DAW", "dawproject aaf omf reaper ableton als pro tools ptx logic cubase fl studio ardour lmms otio edl audition open"],
      ["saveProject", "Save the studio project", "write file audiotheca"],
      ["saveAs", "Save the studio project as", "copy file audiotheca rename"],
      ["undo", "Undo the last studio edit", "history"],
      ["redo", "Redo the studio edit", "history"],
      ["layoutUndo", "Studio layout: Undo the last layout change", "panels arrangement workspace revert back"],
    ];
    for (const preset of STUDIO_PRESETS)
      studio.push([`layout:${preset.id}`, `Studio layout: ${preset.label}`, "layout preset panels arrangement workspace"]);
    for (const saved of readStudioLayouts().saved)
      studio.push([`layout:saved:${saved.name}`, `Studio layout: ${saved.name} (saved)`, "layout saved panels arrangement workspace"]);
    for (const [action, label, keywords] of studio)
      list.push({
        id: "studio-" + action,
        label,
        hint: "Studio",
        keywords: "studio daw " + keywords,
        run: () => {
          goTab("studio");
          sendStudioCommand(action);
        },
      });
    const navModes: [string, string, string, Parameters<typeof requestNavMode>[0]][] = [
      ["nav-expanded", "Show the full navigation", "sidebar expand labels menu left", "expanded"],
      ["nav-icons", "Shrink the navigation to icons", "sidebar collapse narrow rail menu left", "icons"],
      ["nav-hidden", "Hide or show the navigation", "sidebar hide focus full screen more room space menu left", "toggle-hidden"],
    ];
    for (const mode of LABEL_MODES)
      list.push({ id: `labels-${mode.id}`, label: `Labels: ${mode.name}`, hint: "View", keywords: "labels text names descriptions subtitles clean minimal icons hover", run: () => setLabelMode(mode.id) });
    for (const [id, label, keywords, mode] of navModes)
      list.push({ id, label, hint: "View", keywords, run: () => requestNavMode(mode) });
    list.push({
      id: "look-settings", label: "Open Look and density settings", hint: "View",
      keywords: "appearance theme accent color text size font density spacing motion animation menu labels preferences",
      run: () => navigate(workspaceLocation("/system/environment", "workspace=workspace")),
    });
    for (const size of TEXT_SIZES)
      list.push({ id: `text-size-${size.id}`, label: `Text size: ${size.name}`, hint: "View", keywords: "font zoom bigger smaller larger readable", run: () => setTextSize(size.id) });
    for (const density of DENSITIES)
      list.push({ id: `density-${density.id}`, label: `Density: ${density.name}`, hint: "View", keywords: "spacing compact comfortable tight padding", run: () => setDensity(density.id) });
    for (const motion of MOTIONS)
      list.push({ id: `motion-${motion.id}`, label: `Motion: ${motion.name}`, hint: "View", keywords: "animation reduce reduced transitions", run: () => setMotion(motion.id) });
    for (const theme of themes)
      list.push({
        id: `theme-${theme.id}`,
        label: theme.id === activeTheme.id ? `Theme: ${theme.name} (current)` : `Theme: ${theme.name}`,
        hint: "Theme",
        keywords: `theme appearance colors palette look ${theme.name} ${theme.description ?? ""}`,
        run: () => setActiveTheme(theme.id),
      });
    list.push({
      id: "act-pin-view",
      label: "Pin this view to the dashboard",
      hint: "View",
      keywords: "pin dashboard save view favorite bookmark shortcut filter",
      run: () => {
        const name = viewName(location.pathname, location.search);
        void pinView(name, viewRoute(location.pathname, location.search))
          .then((pin) =>
            toast({
              tone: "success",
              message: `Pinned “${pin.name}” to the dashboard.`,
              undo: async () => {
                await unpinView(pin.id);
              },
            }),
          )
          .catch((err: Error) => toast({ tone: "error", message: err.message }));
      },
    });
    list.push({
      id: "act-uikit",
      label: "UI kit gallery",
      hint: "Open",
      keywords: "ui kit gallery primitives components design system",
      run: () => navigate(workspaceLocation("/ui-kit", location.search)),
    });
    for (const s of specs) {
      list.push({
        id: `spec-${s.code}`,
        label: `${s.code} — ${s.title}`,
        hint: s.section,
        keywords: `${s.code} ${s.title} ${s.section} spec catalog`,
        run: () => goTab("environment"),
      });
    }
    return list;
  }, [goTab, navigate, location.pathname, location.search, openAtRoots, specs, toast, themes, activeTheme.id, setActiveTheme, open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const source = q
      ? commands.filter((c) => `${c.label} ${c.keywords} ${c.hint ?? ""}`.toLowerCase().includes(q))
      : commands;
    return source.slice(0, 80);
  }, [commands, query]);

  useEffect(() => {
    setActive(0);
  }, [query, open]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const runAt = useCallback(
    (index: number) => {
      const cmd = filtered[index];
      if (!cmd) return;
      cmd.run();
      setOpen(false);
      setQuery("");
    },
    [filtered],
  );

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      runAt(active);
    }
  }

  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={styles.overlay} />
        <RadixDialog.Content
          className={styles.panel}
          aria-label="Command palette"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            inputRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            if (!opener.current?.isConnected) return;
            e.preventDefault();
            opener.current.focus();
          }}
        >
          <RadixDialog.Title style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
            Command palette
          </RadixDialog.Title>
          <div className={styles.queryRow}><WorkspaceIcon name="search" size={20} />
          <input
            ref={inputRef}
            className={styles.input}
            placeholder="Search tabs, actions, and spec codes…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            aria-label="Command search"
            role="combobox"
            aria-controls="workspace-commands"
            aria-expanded={open}
            aria-autocomplete="list"
            aria-activedescendant={filtered[active] ? "command-" + filtered[active].id : undefined}
          /></div>
          <ul id="workspace-commands" ref={listRef} className={styles.list} role="listbox" aria-label="Commands">
            {filtered.length === 0 ? (
              <li className={styles.empty}>No matches</li>
            ) : (
              filtered.map((cmd, index) => (
                <li
                  id={"command-" + cmd.id}
                  key={cmd.id}
                  role="option"
                  aria-selected={index === active}
                  data-index={index}
                  className={`${styles.item} ${index === active ? styles.active : ""}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => runAt(index)}
                >
                  <span className={styles.label}>{cmd.label}</span>
                  {cmd.hint ? <span className={styles.hint}>{cmd.hint}</span> : null}
                </li>
              ))
            )}
          </ul>
          <div className={styles.footer}>↑↓ navigate · ↵ select · esc close</div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
