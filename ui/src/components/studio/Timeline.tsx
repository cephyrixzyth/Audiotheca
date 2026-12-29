import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { patternNotes } from "../../studio/sequencer";
import { NameDialog } from "./NameDialog";
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { automatableParams, lane as findLane, laneRange, setLaneRange, setPoints, muteShown, staticValue, valueAt } from "../../studio/automation";
import type { ParamInfo } from "../../studio/automation";
import type { ControlPhase } from "./Mixer";
import { moveClips, shape, trimEnd, trimStart } from "../../studio/edit";
import { compRange, promoteTake, removeTake, usedRanges } from "../../studio/comp";
import { newMidiClip } from "../../studio/midi";
import { MAX_ENV, envelopeAt } from "../../studio/shape";
import type { AudioBank } from "../../studio/engine";
import {
  AUTOMATION_MODES,
  MIN_CLIP,
  MASTER,
  TRACK_ROW_MAX,
  TRACK_ROW_MIN,
  barAt,
  barTime,
  beatGrid,
  beatSecondsAt,
  clamp,
  clipEnd,
  editClip,
  editTrack,
  formatBars,
  formatClock,
  isMidi,
  faderGroups,
  groupStripId,
  mapStripAutomation,
  mapTrack,
  sessionLength,
  sourceOf,
  tempoSections,
  stripOf,
} from "../../studio/model";
import type { AutomationMode, Clip, Session, StripView, Take, Track } from "../../studio/model";
import { randomId } from "../../utils/randomId";
import { useFitHeight } from "./useFitHeight";

import { t as tl } from "../../i18n";
/** Fixed track heights; "fit" (0) sizes the rows so every track fits the timeline's height. */
export const TRACK_HEIGHTS = { fit: 0, compact: 60, standard: 76, large: 116, expanded: 164 } as const;
/** Bounds for fitted rows: small enough for big sessions, never taller than "expanded". */
export const FIT_ROW_MIN = 30;
export const FIT_ROW_MAX = 164;
export const LANE_ROW = 64;
export const TAKE_ROW = 46;
export const VIDEO_ROW = 34;
export const HEADER = 196;

/** What a right-click landed on in the arrange view. */
export type TimelineMenuTarget =
  | { kind: "clip"; track: string; clip: string; time: number }
  | { kind: "track"; track: string; height: number; rename: () => void }
  | { kind: "lane"; track: string; height: number; time: number }
  | { kind: "ruler"; time: number }
  | { kind: "marker"; marker: string; rename: () => void }
  | { kind: "master" }
  | { kind: "empty" };

/** A track's row height: the size someone dragged it to, or the Track height setting. */
export const rowHeightOf = (t: Pick<Track, "height">, fallback: number) => t.height ?? fallback;

/** Sets (or, with undefined, clears) the dragged row height of the given tracks. */
export function setTrackHeights(s: Session, ids: string[], height: number | undefined): Session {
  const h = height === undefined ? undefined : Math.round(clamp(height, TRACK_ROW_MIN, TRACK_ROW_MAX));
  let changed = false;
  const tracks = s.tracks.map((t) => {
    if (!ids.includes(t.id) || t.height === h) return t;
    changed = true;
    const next = { ...t };
    if (h === undefined) delete next.height;
    else next.height = h;
    return next;
  });
  return changed ? { ...s, tracks } : s;
}

export type TimelineApi = {
  session: Session;
  bank: AudioBank;
  selection: string[];
  track: string;
  cursor: number;
  playing: boolean;
  pps: number;
  snapStep: number;
  /** Snaps a time to the grid (following tempo changes); returns it unchanged when the grid is off. */
  snapTime: (t: number) => number;
  rulerMode: "bars" | "clock";
  /** Track row height in px; 0 fits every track into the height the window leaves. */
  rowHeight: number;
  showWaveforms: boolean;
  select: (trackId: string, clips: string[]) => void;
  seek: (time: number) => void;
  preview: (next: Session, label: string) => void;
  commit: () => void;
  change: (next: Session, label: string) => void;
  zoomBy: (factor: number, anchor?: number) => void;
  /** Opens a MIDI clip in the piano roll. */
  openClip: (clipId: string) => void;
  /** Opens the right-click menu for what was clicked. */
  menu?: (e: ReactMouseEvent, target: TimelineMenuTarget) => void;
  /** Mixer controls such as mute, so a press records into automation like the mixer's does. */
  control?: (stripId: string, param: string, value: number, phase: ControlPhase) => void;
  writing?: (stripId: string, param: string) => boolean;
  /** A modal tool that stays on until Escape: clicks slice clips, or stamp copies of the selection. */
  tool?: "slice" | "stamp" | null;
  applyTool?: (trackId: string, clipId: string | null, time: number) => void;
  /** Where the pointer is over the lanes (null when it leaves), and how far down its row (0 to 1). */
  hover?: (time: number | null, depth: number) => void;
  /** Widens a clip selection to whole clip groups. */
  expand?: (ids: string[]) => string[];
  /** Stretches a clip to a new length by changing its speed (Ctrl-drag of the end handle). */
  stretch?: (clipId: string, length: number) => void;
  /** The unprocessed audio under a clip whose source is a same-length render (repair, plugins, script). */
  original?: (clip: Clip) => AudioBuffer | undefined;
};

/* ---------- Waveform peaks, cached per decoded buffer ---------- */

const PEAK_RATE = 200;
const peakCache = new WeakMap<AudioBuffer, Float32Array>();
function peaks(buffer: AudioBuffer) {
  let p = peakCache.get(buffer);
  if (p) return p;
  const bins = Math.max(1, Math.ceil(buffer.duration * PEAK_RATE));
  p = new Float32Array(bins);
  const per = buffer.length / bins;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < bins; i++) {
      const a = Math.floor(i * per),
        b = Math.min(data.length, Math.floor((i + 1) * per));
      let m = p[i];
      for (let j = a; j < b; j += 2) m = Math.max(m, Math.abs(data[j]));
      p[i] = m;
    }
  }
  peakCache.set(buffer, p);
  return p;
}

function ClipWave({ clip, buffer, original, color, width, rowHeight }: { clip: Clip; buffer?: AudioBuffer; original?: AudioBuffer; color: string; width: number; rowHeight: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current,
      ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !buffer) return;
    const w = Math.max(1, Math.min(4096, Math.round(width * devicePixelRatio)));
    const h = Math.max(1, Math.round(canvas.clientHeight * devicePixelRatio) || 100);
    canvas.width = w;
    canvas.height = h;
    ctx.clearRect(0, 0, w, h);
    // The processed audio draws faintly over the unprocessed original, so a change shows.
    for (const [buf, alpha] of (original ? [[original, 0.28], [buffer, 0.7]] : [[buffer, 1]]) as [AudioBuffer, number][]) {
    ctx.globalAlpha = alpha;
    const p = peaks(buf);
    ctx.fillStyle = color;
    const from = clip.offset * PEAK_RATE,
      span = clip.length * PEAK_RATE;
    for (let x = 0; x < w; x++) {
      // A reversed clip shows its window back to front.
      const u = clip.reverse ? 1 - (x + 1) / w : x / w;
      const a = Math.floor(from + u * span),
        b = Math.max(a + 1, Math.floor(from + (u + 1 / w) * span));
      let m = 0;
      for (let i = a; i < b && i < p.length; i++) m = Math.max(m, p[i]);
      const t = (x / w) * clip.length;
      let g = clip.gain;
      if (clip.fadeIn > 0 && t < clip.fadeIn) g *= shape(clip.fadeInShape, t / clip.fadeIn);
      if (clip.fadeOut > 0 && clip.length - t < clip.fadeOut) g *= shape(clip.fadeOutShape, (clip.length - t) / clip.fadeOut);
      const y = Math.max(0.5, Math.min(1, m * g) * h * 0.46);
      ctx.fillRect(x, h / 2 - y, 1, y * 2);
    }
    }
    ctx.globalAlpha = 1;
  }, [buffer, original, clip.offset, clip.length, clip.gain, clip.fadeIn, clip.fadeOut, clip.fadeInShape, clip.fadeOutShape, clip.reverse, color, width, rowHeight]);
  return <canvas ref={ref} className="daw-clip-wave" aria-hidden="true" />;
}

/** Mini piano-roll drawing for a MIDI clip on the timeline. */
function ClipNotes({ clip, width, session }: { clip: Clip; width: number; session: Session }) {
  const all = clip.pattern ? [...(clip.notes ?? []), ...patternNotes(clip.pattern, clip, session).slice(0, 4000)] : (clip.notes ?? []);
  const notes = all.filter((n) => n.time + n.length > clip.offset && n.time < clip.offset + clip.length);
  if (!notes.length) return <span className="daw-clip-empty">{tl("Empty · double-click to edit")}</span>;
  const lo = Math.min(...notes.map((n) => n.pitch)),
    hi = Math.max(...notes.map((n) => n.pitch));
  const span = Math.max(12, hi - lo + 1);
  const mid = (lo + hi) / 2;
  const top = mid + span / 2;
  const scale = width / clip.length;
  return (
    <svg className="daw-clip-notes" viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" aria-hidden="true">
      {notes.map((n, i) => (
        <rect
          key={i}
          x={(n.time - clip.offset) * scale}
          y={10 + ((top - n.pitch - 1) / span) * 80}
          width={Math.max(1.5, n.length * scale)}
          height={Math.max(2, 80 / span)}
        />
      ))}
    </svg>
  );
}

function fadePath(c: Clip, w: number, h: number) {
  const pts: string[] = [];
  const steps = 16;
  if (c.fadeIn > 0) {
    const fw = (c.fadeIn / c.length) * w;
    pts.push(`M0,${h}`);
    for (let i = 0; i <= steps; i++) pts.push(`L${(fw * i) / steps},${h - h * shape(c.fadeInShape, i / steps)}`);
    pts.push(`L0,0Z`);
  }
  if (c.fadeOut > 0) {
    const fw = (c.fadeOut / c.length) * w;
    pts.push(`M${w},${h}`);
    for (let i = 0; i <= steps; i++) pts.push(`L${w - (fw * i) / steps},${h - h * shape(c.fadeOutShape, i / steps)}`);
    pts.push(`L${w},0Z`);
  }
  return pts.join("");
}

/* ---------- Ruler ---------- */

function niceStep(minSeconds: number) {
  const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  return steps.find((s) => s >= minSeconds) ?? 1200;
}

function Ruler({ api, width }: { api: TimelineApi; width: number }) {
  const { session: s, pps } = api;
  const [rename, setRename] = useState<{ id: string; trigger: HTMLButtonElement } | null>(null);
  const marker = s.markers.find(({ id }) => id === rename?.id);
  const drag = useRef<{ mode: "seek" | "loop"; from: number } | null>(null);
  const ticks = useMemo(() => {
    const out: { x: number; label: string; major: boolean }[] = [];
    const length = width / pps;
    if (api.rulerMode === "bars") {
      // Label every bar, or every 2nd, 4th… when bars are narrow, following tempo changes.
      const narrowest = Math.min(...tempoSections(s).map((x) => x.barLen));
      let every = 1;
      while (every * narrowest * pps < 56) every *= 2;
      const showBeats = Math.min(...tempoSections(s).map((x) => x.beat)) * pps >= 14 && every === 1;
      for (const g of beatGrid(s, 0, length)) {
        if (g.beat === 0) {
          if (g.bar % every === 0) out.push({ x: g.time * pps, label: String(g.bar + 1), major: true });
        } else if (showBeats) out.push({ x: g.time * pps, label: "", major: false });
      }
    } else {
      const step = niceStep(64 / pps);
      for (let t = 0; t <= length; t += step)
        out.push({ x: t * pps, label: step < 1 ? t.toFixed(step < 0.1 ? 2 : 1) : formatClock(t).replace(/\.000$/, ""), major: true });
    }
    return out;
  }, [s, pps, width, api.rulerMode]);
  const timeAt = (e: ReactPointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return Math.max(0, (e.clientX - r.left) / pps);
  };
  const loop = s.loop;
  return (
    <>
    <div
      className="daw-ruler"
      style={{ width }}
      role="slider"
      aria-label={tl("Timeline ruler")}
      aria-valuemin={0}
      aria-valuemax={Math.round(sessionLength(s) * 100) / 100}
      aria-valuenow={Math.round(api.cursor * 100) / 100}
      aria-valuetext={formatClock(api.cursor)}
      tabIndex={0}
      title={tl("Click to move the playhead. Shift-drag to set the loop range.")}
      onKeyDown={(e) => {
        const step = api.snapStep || beatSecondsAt(s, api.cursor);
        if (e.key === "ArrowRight") api.seek(api.cursor + step);
        else if (e.key === "ArrowLeft") api.seek(Math.max(0, api.cursor - step));
        else return;
        e.preventDefault();
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        const t = api.snapStep ? api.snapTime(timeAt(e)) : timeAt(e);
        drag.current = { mode: e.shiftKey ? "loop" : "seek", from: t };
        if (!e.shiftKey) api.seek(t);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const t = api.snapStep ? api.snapTime(timeAt(e)) : timeAt(e);
        if (d.mode === "seek") api.seek(t);
        else if (Math.abs(t - d.from) > 0.02)
          api.preview({ ...s, loop: { start: Math.min(d.from, t), end: Math.max(d.from, t), enabled: true } }, "Set loop range");
      }}
      onPointerUp={() => {
        if (drag.current?.mode === "loop") api.commit();
        drag.current = null;
      }}
      onPointerCancel={() => {
        if (drag.current?.mode === "loop") api.commit();
        drag.current = null;
      }}
      onContextMenu={(e) => {
        if (!api.menu) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        const raw = e.clientX ? Math.max(0, (e.clientX - r.left) / pps) : api.cursor;
        api.menu(e, { kind: "ruler", time: api.snapStep ? api.snapTime(raw) : raw });
      }}
    >
      {loop.end > loop.start && (
        <div
          className={"daw-loop" + (loop.enabled ? " is-on" : "")}
          style={{ left: loop.start * pps, width: (loop.end - loop.start) * pps }}
        />
      )}
      {ticks.map((t, i) => (
        <span key={i} className={t.major ? "daw-tick is-major" : "daw-tick"} style={{ left: t.x }}>
          {t.label}
        </span>
      ))}
      {tempoSections(s)
        .slice(1)
        .map((x) => (
          <span key={"tempo" + x.bar} className="daw-tempo-mark" style={{ left: x.time * pps }} title={`Bar ${x.bar + 1}: ${x.tempo} BPM, ${x.meter.join("/")}`}>
            ♩{Math.round(x.tempo * 10) / 10} {x.meter.join("/")}
          </span>
        ))}
      {(s.regions ?? []).map((r) => (
        <span
          key={"region" + r.id}
          className={"daw-region is-" + r.kind}
          style={{ left: r.start * pps, width: r.kind === "start" ? undefined : Math.max(2, (r.end - r.start) * pps) }}
          title={(r.name ? r.name + " · " : "") + (r.kind === "loop" ? `Loop region: repeats ${formatClock(r.span ?? r.end - r.start)} to ${formatClock(r.end)}` : r.kind === "choke" ? `Choke region to ${formatClock(r.end)}` : "Restart point")}
        >
          {r.kind === "start" ? "▶" : r.kind === "loop" ? "⟲" : "✕"}
        </span>
      ))}
      {(s.tempoGuides ?? []).map((g, i) => (
        <span key={"guide" + i} className="daw-guide-mark" style={{ left: g * pps }} title={`Tempo guide ${i + 1} at ${formatClock(g)}`} aria-hidden="true" />
      ))}
      {(s.comments ?? []).map((c) => (
        <button
          type="button"
          key={"note" + c.id}
          className={"daw-comment-pin" + (c.resolved ? " is-resolved" : "")}
          style={{ left: c.time * pps }}
          title={`${c.author ? c.author + ": " : ""}${c.text}${c.replies?.length ? ` (${c.replies.length} replies)` : ""}`}
          aria-label={"Comment at " + formatClock(c.time)}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => api.seek(c.time)}
        >
          ✎
        </button>
      ))}
      {s.markers.map((m) => (
        <button
          type="button"
          key={m.id}
          className="daw-marker"
          style={{ left: m.time * pps }}
          title={(m.name || "Marker") + " · " + formatBars(s, m.time) + ". Double-click or F2 to rename. Alt-click to remove."}
          aria-label={"Marker " + (m.name || formatClock(m.time))}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (e.altKey) api.change({ ...s, markers: s.markers.filter((x) => x.id !== m.id) }, "Remove marker");
            else api.seek(m.time);
          }}
          onDoubleClick={(event) => setRename({ id: m.id, trigger: event.currentTarget })}
          onContextMenu={(event) => {
            if (!api.menu) return;
            event.preventDefault();
            event.stopPropagation();
            const trigger = event.currentTarget;
            api.menu(event, { kind: "marker", marker: m.id, rename: () => setRename({ id: m.id, trigger }) });
          }}
          onKeyDown={(event) => {
            if (event.key !== "F2") return;
            event.preventDefault();
            setRename({ id: m.id, trigger: event.currentTarget });
          }}
        >
          {m.name || "◆"}
        </button>
      ))}
    </div>
    {rename && marker && <NameDialog title={tl("Rename marker")} label={tl("Marker name")} action={tl("Rename marker")}
      initial={marker.name} limit={100}
      close={() => {
        setRename(null);
        requestAnimationFrame(() => rename.trigger.focus());
      }}
      save={(name) => {
        if (name !== marker.name)
          api.change({ ...s, markers: s.markers.map((item) => item.id === marker.id ? { ...item, name } : item) }, "Rename marker");
      }} />}
    </>
  );
}

/* ---------- Clips ---------- */

/**
 * How many tracks of the clip's kind a dragged clip has moved down (or up),
 * from the track row under the pointer, so rows of any height line up.
 */
function rowShift(now: Session, origin: Session, anchor: Clip, x: number, y: number): number {
  const from = origin.tracks.find((t) => t.clips.some((c) => c.id === anchor.id));
  if (!from) return 0;
  const lanes = now.tracks.filter((t) => t.kind === from.kind).map((t) => t.id);
  const under = (document.elementFromPoint?.(x, y) as HTMLElement | null)?.closest<HTMLElement>("[data-track]")?.dataset.track;
  const to = under ? lanes.indexOf(under) : -1;
  if (to < 0) {
    // Over a track of another kind, the ruler or empty space: stay on the nearest lane we know.
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".daw-row-group[data-track]")).filter((el) => lanes.includes(el.dataset.track!));
    if (!rows.length) return 0;
    let best = rows[0];
    for (const el of rows) {
      const r = el.getBoundingClientRect();
      if (y >= r.top) best = el;
    }
    return lanes.indexOf(best.dataset.track!) - lanes.indexOf(from.id);
  }
  return to - lanes.indexOf(from.id);
}

type Drag =
  | { kind: "move"; origin: Session; x: number; y: number; ids: string[]; anchor: Clip; moved?: boolean }
  | { kind: "trimStart" | "trimEnd" | "stretch" | "fadeIn" | "fadeOut" | "gain"; origin: Session; x: number; y: number; clip: Clip };

function ClipView({ api, track, clip, drag }: { api: TimelineApi; track: Track; clip: Clip; drag: React.MutableRefObject<Drag | null> }) {
  const { pps } = api;
  const selected = api.selection.includes(clip.id);
  const width = Math.max(2, clip.length * pps);
  const midi = isMidi(clip);
  const begin = (e: ReactPointerEvent, kind: Drag["kind"]) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (api.tool && api.applyTool) {
      const r = (e.currentTarget as HTMLElement).closest(".daw-clip")!.getBoundingClientRect();
      const raw = clip.start + clamp((e.clientX - r.left) / pps, 0, clip.length);
      api.applyTool(track.id, clip.id, api.snapStep && !e.altKey ? api.snapTime(raw) : raw);
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (kind === "trimEnd" && (e.ctrlKey || e.metaKey) && api.stretch && !midi) kind = "stretch";
    if (kind === "move") {
      let ids = api.selection;
      if (e.shiftKey || e.metaKey || e.ctrlKey)
        ids = selected ? ids.filter((x) => x !== clip.id) : [...ids, clip.id];
      else if (!selected) ids = [clip.id];
      if (api.expand && !e.altKey) ids = api.expand(ids);
      api.select(track.id, ids);
      drag.current = { kind, origin: api.session, x: e.clientX, y: e.clientY, ids, anchor: clip };
    } else {
      if (!selected) api.select(track.id, [clip.id]);
      drag.current = { kind, origin: api.session, x: e.clientX, y: e.clientY, clip };
    }
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dt = (e.clientX - d.x) / pps;
    const step = api.snapStep;
    if (d.kind === "move") {
      if (!d.ids.length) return;
      let delta = dt;
      if (step && !e.altKey) delta = api.snapTime(d.anchor.start + dt) - d.anchor.start;
      const rows = rowShift(api.session, d.origin, d.anchor, e.clientX, e.clientY);
      // A small wobble on a click moves nothing; once a drag is under way it follows all the way back.
      if (Math.abs(e.clientX - d.x) < 3 && !rows && !d.moved) return;
      d.moved = true;
      api.preview(moveClips(d.origin, d.ids, delta, rows), "Move clips");
      return;
    }
    const c = d.clip;
    const s = d.origin;
    const sn = (t: number) => (step && !e.altKey ? api.snapTime(t) : t);
    if (d.kind === "trimStart") api.preview(trimStart(s, c.id, sn(c.start + dt)), "Trim clip start");
    else if (d.kind === "trimEnd") api.preview(trimEnd(s, c.id, sn(clipEnd(c) + dt)), "Trim clip end");
    else if (d.kind === "stretch") api.preview(editClip(s, c.id, { length: Math.max(MIN_CLIP, sn(clipEnd(c) + dt) - c.start) }), "Stretch clip");
    else if (d.kind === "fadeIn") api.preview(editClip(s, c.id, { fadeIn: Math.max(0, c.fadeIn + dt) }), "Fade in");
    else if (d.kind === "fadeOut") api.preview(editClip(s, c.id, { fadeOut: Math.max(0, c.fadeOut - dt) }), "Fade out");
    else if (d.kind === "gain") {
      const db = 20 * Math.log10(Math.max(1e-4, c.gain)) - (e.clientY - d.y) / 4;
      api.preview(editClip(s, c.id, { gain: db < -48 ? 0 : 10 ** (db / 20) }), "Clip gain");
    }
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === "stretch" && api.stretch) {
      const now = api.session.tracks.flatMap((t) => t.clips).find((x) => x.id === d.clip.id);
      // The preview only showed the new length; the stretch renders from the clip as it was.
      api.preview(d.origin, "Stretch clip");
      api.commit();
      if (now && Math.abs(now.length - d.clip.length) > 1e-3) api.stretch(d.clip.id, now.length);
      return;
    }
    if (d) api.commit();
  };
  const path = midi ? "" : fadePath(clip, width, 100);
  return (
    <div
      className={"daw-clip" + (selected ? " is-selected" : "") + (clip.mute ? " is-muted" : "") + (midi ? " is-midi" : "") + (clip.reverse ? " is-reversed" : "") + (clip.link ? " is-linked" : "")}
      onDoubleClick={(e) => {
        if (midi) {
          e.stopPropagation();
          api.openClip(clip.id);
        }
      }}
      style={{ left: clip.start * pps, width, "--clip-color": track.color } as CSSProperties}
      role="button"
      tabIndex={-1}
      aria-label={`${midi ? "MIDI clip" : "Clip"} ${clip.name}, ${formatClock(clip.start)} to ${formatClock(clipEnd(clip))}${clip.reverse ? ", reversed" : ""}${clip.link ? ", linked" : ""}`}
      aria-pressed={selected}
      onPointerDown={(e) => begin(e, "move")}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onContextMenu={(e) => {
        if (!api.menu) return;
        e.preventDefault();
        e.stopPropagation();
        // Right-clicking a clip outside the selection selects just that clip, as in other DAWs.
        if (!selected) api.select(track.id, [clip.id]);
        const r = e.currentTarget.getBoundingClientRect();
        const time = e.clientX ? clip.start + clamp((e.clientX - r.left) / pps, 0, clip.length) : clip.start;
        api.menu(e, { kind: "clip", track: track.id, clip: clip.id, time });
      }}
    >
      {midi ? <ClipNotes session={api.session} clip={clip} width={width} /> : api.showWaveforms &&
        <ClipWave clip={clip} buffer={api.bank.get(clip.sourceId)} original={api.original?.(clip)} color={track.color} width={width} rowHeight={api.rowHeight} />}
      {path && (
        <svg className="daw-clip-fades" viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" aria-hidden="true">
          <path d={path} />
        </svg>
      )}
      {clip.envelope?.length ? (
        <svg className="daw-clip-envelope" viewBox="0 0 200 100" preserveAspectRatio="none" aria-hidden="true">
          <polyline
            vectorEffect="non-scaling-stroke"
            points={Array.from({ length: 101 }, (_, i) => `${i * 2},${(100 - (envelopeAt(clip.envelope, clip.offset + (clip.length * i) / 100) / MAX_ENV) * 100).toFixed(1)}`).join(" ")}
          />
        </svg>
      ) : null}
      <span className="daw-clip-name">
        {clip.link && <b className="daw-clip-badge" title={tl("Linked copy")}>⧉</b>}
        {clip.reverse && <b className="daw-clip-badge" title={tl("Reversed")}>◀</b>}
        {clip.name}
        {Math.abs(clip.gain - 1) > 0.001 && <small> {(20 * Math.log10(Math.max(1e-5, clip.gain))).toFixed(1)}{" "}{tl("dB")}</small>}
      </span>
      {width > 14 && (
        <>
          <i className="daw-handle daw-trim-l" title={tl("Trim start")} onPointerDown={(e) => begin(e, "trimStart")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
          <i className="daw-handle daw-trim-r" title={tl("Trim end (Ctrl-drag to stretch)")} onPointerDown={(e) => begin(e, "trimEnd")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
          {!midi && (
          <>
          <i
            className="daw-handle daw-fade-l"
            style={{ left: Math.min(width - 8, (clip.fadeIn / clip.length) * width) }}
            title={tl("Drag to fade in")}
            onPointerDown={(e) => begin(e, "fadeIn")}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
          />
          <i
            className="daw-handle daw-fade-r"
            style={{ right: Math.min(width - 8, (clip.fadeOut / clip.length) * width) }}
            title={tl("Drag to fade out")}
            onPointerDown={(e) => begin(e, "fadeOut")}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
          />
          </>
          )}
          <i className="daw-handle daw-gain" title={tl("Drag up or down for clip gain")} onPointerDown={(e) => begin(e, "gain")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
        </>
      )}
    </div>
  );
}

/* ---------- Automation lanes ---------- */

function AutomationRow({ api, strip, info, width }: { api: TimelineApi; strip: StripView; info: ParamInfo; width: number }) {
  const track = strip;
  const { session: s, pps } = api;
  const l = findLane(track, info.param);
  const points = l?.points ?? [];
  const h = LANE_ROW - 8;
  // The lane is drawn across its own range when it has one.
  const r = laneRange(info, l);
  const y = (v: number) => 4 + (1 - (clamp(v, r.min, r.max) - r.min) / (r.max - r.min)) * h;
  const v = (py: number) => clamp(r.min + (1 - (py - 4) / h) * (r.max - r.min), r.min, r.max);
  const [rangeOpen, setRangeOpen] = useState(false);
  const setRange = (range: { min: number; max: number } | undefined, rescale: boolean) =>
    api.change(mapStripAutomation(s, strip.id, (t) => ({ ...t, automation: setLaneRange(t.automation, info.param, info, range, rescale) })), "Automation lane range");
  const drag = useRef<{ index: number; origin: Session } | null>(null);
  const write = (base: Session, pts: { time: number; value: number }[], label: string, gesture: boolean) => {
    const next = mapStripAutomation(base, strip.id, (t) => ({
      ...t,
      automation: setPoints(t.automation, info.param, pts, randomId(), r.min, r.max),
    }));
    if (gesture) api.preview(next, label);
    else api.change(next, label);
  };
  const local = (e: ReactPointerEvent) => {
    const r = (e.currentTarget as SVGElement).closest("svg")!.getBoundingClientRect();
    return { time: Math.max(0, (e.clientX - r.left) / pps), py: e.clientY - r.top };
  };
  const fallback = staticValue(track, info.param);
  const line =
    points.length === 0
      ? `M0,${y(fallback)}L${width},${y(fallback)}`
      : `M0,${y(points[0].value)}` +
        points
          .map((p, i) =>
            info.step && i > 0 ? `L${p.time * pps},${y(points[i - 1].value)}L${p.time * pps},${y(p.value)}` : `L${p.time * pps},${y(p.value)}`,
          )
          .join("") +
        `L${width},${y(points[points.length - 1].value)}`;
  return (
    <div className="daw-lane-row" style={{ height: LANE_ROW }}>
      <div className="daw-lane-head">
        <select
          aria-label={"Automation parameter for " + track.name}
          value={info.param}
          onChange={(e) =>
            api.change(
              mapStripAutomation(s, strip.id, (t) => {
                const exists = t.automation.some((x) => x.param === e.target.value);
                const auto = t.automation.map((x) => ({ ...x, show: x.param === e.target.value }));
                return {
                  ...t,
                  automation: exists ? auto : [...auto, { id: randomId(), param: e.target.value, points: [], show: true }],
                };
              }),
              "Show automation lane",
            )
          }
        >
          {automatableParams(strip, s, strip.master).map((p) => (
            <option key={p.param} value={p.param}>
              {p.label}
              {findLane(track, p.param)?.points.length ? " •" : ""}
            </option>
          ))}
        </select>
        <div>
          <select
            aria-label={"Automation mode for " + track.name}
            value={track.automationMode}
            onChange={(e) => api.change(mapStripAutomation(s, strip.id, (t) => ({ ...t, automationMode: e.target.value as AutomationMode })), "Automation mode")}
          >
            {AUTOMATION_MODES.map((m) => (
              <option key={m} value={m}>
                {m[0].toUpperCase() + m.slice(1)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="daw-mini"
            disabled={!points.length}
            onClick={() => write(s, [], "Clear automation", false)}
            title={tl("Clear this lane")}
          >
            {tl("Clear")}
          </button>
          {!info.step && (
            <button
              type="button"
              className={"daw-mini" + (l?.range ? " is-on" : "")}
              aria-expanded={rangeOpen}
              disabled={!l}
              onClick={() => setRangeOpen((o) => !o)}
              title={tl("Set the lowest and highest value this lane uses")}
            >
              {tl("Range")}
            </button>
          )}
        </div>
        <small>{info.format(points.length ? clamp(valueAt(points, api.cursor, info.step), r.min, r.max) : fallback)}</small>
        {rangeOpen && l && (
          <LaneRange info={info} range={r} set={setRange} close={() => setRangeOpen(false)} />
        )}
      </div>
      <svg
        className="daw-lane"
        width={width}
        height={LANE_ROW}
        role="img"
        aria-label={`${info.label} automation for ${track.name}, ${points.length} points`}
        onPointerDown={(e) => {
          if (e.button !== 0 || e.target !== e.currentTarget) return;
          const { time, py } = local(e);
          const t = api.snapStep && !e.altKey ? api.snapTime(time) : time;
          const value = info.step ? (v(py) >= (info.min + info.max) / 2 ? info.max : info.min) : v(py);
          const pts = [...points, { time: t, value }].sort((a, b) => a.time - b.time);
          write(s, pts, "Add automation point", false);
        }}
      >
        <path d={line} className="daw-lane-line" />
        {points.map((p, i) => (
          <circle
            key={i}
            cx={p.time * pps}
            cy={y(p.value)}
            r={5}
            className="daw-lane-point"
            onPointerDown={(e) => {
              e.stopPropagation();
              if (e.altKey || e.detail === 2) {
                write(s, points.filter((_, j) => j !== i), "Delete automation point", false);
                return;
              }
              (e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
              drag.current = { index: i, origin: s };
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d) return;
              const { time, py } = local(e);
              const t = api.snapStep && !e.altKey ? api.snapTime(time) : time;
              const value = info.step ? (v(py) >= (info.min + info.max) / 2 ? info.max : info.min) : v(py);
              const origin = stripOf(d.origin, strip.id);
              const base = (origin && findLane(origin, info.param)?.points) ?? [];
              write(d.origin, base.map((q, j) => (j === d.index ? { time: t, value } : q)), "Move automation point", true);
            }}
            onPointerUp={() => {
              if (drag.current) api.commit();
              drag.current = null;
            }}
            onPointerCancel={() => {
              if (drag.current) api.commit();
              drag.current = null;
            }}
          >
            <title>{`${formatClock(p.time)} · ${info.format(p.value)}. Alt-click to delete.`}</title>
          </circle>
        ))}
      </svg>
    </div>
  );
}

/** The lowest and highest value an automation lane uses, typed in the parameter's own units. */
function LaneRange({ info, range, set, close }: {
  info: ParamInfo;
  range: { min: number; max: number };
  set: (range: { min: number; max: number } | undefined, rescale: boolean) => void;
  close: () => void;
}) {
  const [lo, setLo] = useState(range.min);
  const [hi, setHi] = useState(range.max);
  const [rescale, setRescale] = useState(true);
  const valid = hi > lo;
  const step = (info.max - info.min) / 1000;
  return (
    <div className="daw-lane-range" role="dialog" aria-label={info.label + " lane range"}>
      <label>
        <span>{tl("Lowest")}</span>
        <input type="number" aria-label={tl("Lane lowest value")} value={+lo.toFixed(4)} min={info.min} max={info.max} step={step} onChange={(e) => setLo(clamp(e.currentTarget.valueAsNumber || 0, info.min, info.max))} />
        <small>{info.format(lo)}</small>
      </label>
      <label>
        <span>{tl("Highest")}</span>
        <input type="number" aria-label={tl("Lane highest value")} value={+hi.toFixed(4)} min={info.min} max={info.max} step={step} onChange={(e) => setHi(clamp(e.currentTarget.valueAsNumber || 0, info.min, info.max))} />
        <small>{info.format(hi)}</small>
      </label>
      <label className="daw-check">
        <input type="checkbox" checked={rescale} onChange={(e) => setRescale(e.currentTarget.checked)} />
        {tl("Fit the curve into the new range")}
      </label>
      <div>
        <button type="button" className="daw-mini" disabled={!valid} onClick={() => { set({ min: lo, max: hi }, rescale); close(); }}>
          {tl("Apply")}
        </button>
        <button type="button" className="daw-mini" onClick={() => { set(undefined, rescale); close(); }}>
          {tl("Full range")}
        </button>
        <button type="button" className="daw-mini" onClick={close}>
          {tl("Cancel")}
        </button>
      </div>
    </div>
  );
}

/* ---------- Track rows ---------- */

/**
 * The bottom edge of a track header: drag it to size the row. Shift or Alt
 * sizes every track together; double-click goes back to the Track height
 * setting. Arrow keys resize from the keyboard.
 */
function RowResizer({ api, track, height }: { api: TimelineApi; track: Track; height: number }) {
  const drag = useRef<{ y: number; h: number; ids: string[]; origin: Session } | null>(null);
  const [active, setActive] = useState(false);
  const all = (e: { shiftKey: boolean; altKey: boolean }) => (e.shiftKey || e.altKey ? api.session.tracks.map((t) => t.id) : [track.id]);
  return (
    <i
      className={"daw-row-resize" + (active ? " is-active" : "")}
      role="separator"
      aria-orientation="horizontal"
      aria-label={"Height of " + track.name}
      aria-valuemin={TRACK_ROW_MIN}
      aria-valuemax={TRACK_ROW_MAX}
      aria-valuenow={height}
      tabIndex={0}
      title={tl("Drag to size this track (Shift: all tracks). Double-click to reset.")}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, h: height, ids: all(e), origin: api.session };
        setActive(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const h = clamp(d.h + e.clientY - d.y, TRACK_ROW_MIN, TRACK_ROW_MAX);
        api.preview(setTrackHeights(d.origin, d.ids, h), d.ids.length > 1 ? "Resize tracks" : "Resize track");
      }}
      onPointerUp={() => {
        if (drag.current) api.commit();
        drag.current = null;
        setActive(false);
      }}
      onPointerCancel={() => {
        if (drag.current) api.commit();
        drag.current = null;
        setActive(false);
      }}
      onDoubleClick={(e) => api.change(setTrackHeights(api.session, all(e), undefined), "Reset track height")}
      onKeyDown={(e) => {
        const step = e.key === "ArrowDown" ? 8 : e.key === "ArrowUp" ? -8 : 0;
        if (!step) return;
        e.preventDefault();
        e.stopPropagation();
        api.change(setTrackHeights(api.session, all(e), height + step), "Resize track");
      }}
    />
  );
}

function TrackHeader({ api, track, height }: { api: TimelineApi; track: Track; height: number }) {
  const s = api.session;
  const [renaming, setRenaming] = useState(false);
  const shown = track.automation.find((l) => l.show);
  const set = (patch: Partial<Track>, label: string) => api.change(editTrack(s, track.id, patch), label);
  const muted = muteShown(track, api.cursor, api.writing?.(track.id, "mute"));
  return (
    <div
      className={"daw-track-head" + (api.track === track.id ? " is-selected" : "")}
      style={{ "--clip-color": track.color } as CSSProperties}
      onContextMenu={(e) => {
        if (!api.menu || (e.target as HTMLElement).closest("input")) return;
        e.preventDefault();
        e.stopPropagation();
        if (api.track !== track.id) api.select(track.id, []);
        api.menu(e, { kind: "track", track: track.id, height, rename: () => setRenaming(true) });
      }}
    >
      {renaming ? (
        <input
          autoFocus
          aria-label={tl("Track name")}
          defaultValue={track.name}
          maxLength={100}
          onBlur={(e) => {
            setRenaming(false);
            const name = e.target.value.trim();
            if (name && name !== track.name) set({ name }, "Rename track");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setRenaming(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="daw-track-name"
          aria-label={`${track.name} · ${track.kind === "bus" ? "bus" : track.clips.length + (track.kind === "midi" ? " MIDI clips" : " clips")} · ${Math.round(track.volume * 100)}%`}
          aria-pressed={api.track === track.id}
          onClick={() => api.select(track.id, track.clips[0] ? [track.clips[0].id] : [])}
          onDoubleClick={() => setRenaming(true)}
          title={tl("Click to select, double-click to rename")}
        >
          <b>{track.name}</b>
          <small>{track.kind === "bus" ? tl("Bus") : muted ? tl("Muted") : track.solo ? tl("Solo") : (track.kind === "midi" ? (track.instrument?.preset || "MIDI") + " · " : "") + Math.round(track.volume * 100) + "%"}</small>
        </button>
      )}
      <div className="daw-track-buttons">
        <button type="button" className={"daw-mini" + (muted ? " is-on is-mute" : "")} aria-pressed={muted} aria-label={"Mute " + track.name}
          onClick={() => (api.control ? api.control(track.id, "mute", muted ? 0 : 1, "switch") : set({ mute: !muted }, "Mute"))}>
          M
        </button>
        <button type="button" className={"daw-mini" + (track.solo ? " is-on is-solo" : "")} aria-pressed={track.solo} aria-label={"Solo " + track.name} onClick={() => set({ solo: !track.solo }, "Solo")}>
          S
        </button>
        {track.kind !== "bus" && (
          <button type="button" className={"daw-mini" + (track.armed ? " is-on is-arm" : "")} aria-pressed={track.armed} aria-label={"Record-arm " + track.name} onClick={() => set({ armed: !track.armed }, "Record arm")}>
            R
          </button>
        )}
        {!!track.takes?.length && (
          <button
            type="button"
            className={"daw-mini" + (track.showTakes ? " is-on" : "")}
            aria-pressed={!!track.showTakes}
            aria-label={"Show takes for " + track.name}
            title={track.takes.length + " takes. Swipe across a take to comp it."}
            onClick={() => set({ showTakes: !track.showTakes }, track.showTakes ? "Hide takes" : "Show takes")}
          >
            T
          </button>
        )}
        <button
          type="button"
          className={"daw-mini" + (shown ? " is-on" : "")}
          aria-pressed={!!shown}
          aria-label={"Show automation for " + track.name}
          title={tl("Automation lane")}
          onClick={() =>
            api.change(
              mapTrack(s, track.id, (t) =>
                shown
                  ? { ...t, automation: t.automation.map((l) => ({ ...l, show: false })) }
                  : {
                      ...t,
                      automation: t.automation.length
                        ? t.automation.map((l, i) => ({ ...l, show: i === Math.max(0, t.automation.findIndex((x) => x.points.length)) }))
                        : [{ id: randomId(), param: "volume", points: [], show: true }],
                    },
              ),
              shown ? "Hide automation" : "Show automation",
            )
          }
        >
          A
        </button>
      </div>
      <RowResizer api={api} track={track} height={height} />
    </div>
  );
}

/* ---------- Take lanes (comping) ---------- */

function TakeRow({ api, track, take, index, width }: { api: TimelineApi; track: Track; take: Take; index: number; width: number }) {
  const { session: s, pps } = api;
  const [swipe, setSwipe] = useState<{ from: number; to: number } | null>(null);
  const drag = useRef<{ x: number; from: number } | null>(null);
  const timeAt = (e: ReactPointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = Math.max(0, (e.clientX - r.left) / pps);
    return api.snapStep && !e.altKey ? api.snapTime(t) : t;
  };
  const apply = (from: number, to: number) => api.change(compRange(s, track.id, take.id, from, to, randomId), "Comp take");
  return (
    <div className="daw-take-row" style={{ height: TAKE_ROW }}>
      <div className="daw-take-head">
        <b title={take.name}>{take.name}</b>
        <span>
          <button type="button" className="daw-mini" title={tl("Use this whole take in the comp")} aria-label={"Use " + take.name} onClick={() => api.change(promoteTake(s, track.id, take.id, randomId), "Use take")}>
            {tl("Use")}
          </button>
          <button type="button" className="daw-mini" title={tl("Delete this take")} aria-label={"Delete " + take.name} onClick={() => api.change(removeTake(s, track.id, take.id), "Delete take")}>
            ×
          </button>
        </span>
      </div>
      <div
        className="daw-take-lane"
        style={{ width }}
        role="group"
        aria-label={`${take.name} on ${track.name}. Drag across it to use that range in the comp.`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          const t = timeAt(e);
          drag.current = { x: e.clientX, from: t };
          setSwipe({ from: t, to: t });
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          setSwipe({ from: drag.current.from, to: timeAt(e) });
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          setSwipe(null);
          if (!d) return;
          if (Math.abs(e.clientX - d.x) < 4) {
            // A click uses the take clip under the pointer.
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const at = (e.clientX - r.left) / pps;
            const hit = take.clips.find((c) => c.start <= at && clipEnd(c) > at);
            if (hit) apply(hit.start, clipEnd(hit));
            return;
          }
          apply(d.from, timeAt(e));
        }}
        onPointerCancel={() => {
          drag.current = null;
          setSwipe(null);
        }}
      >
        {take.clips.map((c) => (
          <div key={c.id} className="daw-take-clip" style={{ left: c.start * pps, width: Math.max(2, c.length * pps), "--clip-color": track.color } as CSSProperties}>
            {api.showWaveforms && <ClipWave clip={c} buffer={api.bank.get(c.sourceId)} color={track.color} width={Math.max(2, c.length * pps)} rowHeight={TAKE_ROW} />}
            {usedRanges(track, c).map(([a, b], i) => (
              <i key={i} className="daw-take-used" style={{ left: (a - c.start) * pps, width: (b - a) * pps }} />
            ))}
            <span className="daw-clip-name">{index + 1}</span>
          </div>
        ))}
        {swipe && <i className="daw-take-swipe" style={{ left: Math.min(swipe.from, swipe.to) * pps, width: Math.abs(swipe.to - swipe.from) * pps }} />}
      </div>
    </div>
  );
}

/* ---------- Video ---------- */

function VideoRow({ api, width }: { api: TimelineApi; width: number }) {
  const { session: s, pps } = api;
  const v = s.video;
  const src = v && sourceOf(s, v.sourceId);
  const drag = useRef<{ x: number; start: number; origin: Session } | null>(null);
  if (!v || !src) return null;
  return (
    <div className="daw-row daw-video-row" style={{ height: VIDEO_ROW }}>
      <div className="daw-track-head daw-video-head">
        <b>{tl("Video")}</b>
        <small title={src.name}>{src.name}</small>
      </div>
      <div className="daw-lane-area is-video" style={{ width }}>
        <div
          className="daw-video-clip"
          role="slider"
          tabIndex={0}
          aria-label={"Video " + src.name + " start"}
          aria-valuemin={0}
          aria-valuemax={3600}
          aria-valuenow={Math.round(v.start * 1000) / 1000}
          aria-valuetext={formatClock(v.start)}
          title={tl("Drag to line the video up with the audio")}
          style={{ left: v.start * pps, width: Math.max(4, src.duration * pps) }}
          onKeyDown={(e) => {
            const step = api.snapStep || 0.1;
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            e.stopPropagation();
            api.change({ ...s, video: { ...v, start: Math.max(0, v.start + (e.key === "ArrowLeft" ? -step : step)) } }, "Move video");
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, start: v.start, origin: s };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const raw = d.start + (e.clientX - d.x) / pps;
            const start = Math.max(0, api.snapStep && !e.altKey ? api.snapTime(raw) : raw);
            api.preview({ ...d.origin, video: { ...v, start } }, "Move video");
          }}
          onPointerUp={() => {
            if (drag.current) api.commit();
            drag.current = null;
          }}
          onPointerCancel={() => {
            if (drag.current) api.commit();
            drag.current = null;
          }}
        >
          <span>🎞 {src.name}</span>
        </div>
      </div>
    </div>
  );
}

/* ---------- Master and group fader automation ---------- */

/** The master's row, or the row of a mixer group's fader: a header and its automation lane. */
function MasterRow({ api, width, id = MASTER }: { api: TimelineApi; width: number; id?: string }) {
  const s = api.session;
  const strip = stripOf(s, id);
  if (!strip) return null;
  const master = id === MASTER;
  const title = master ? "Master" : strip.name;
  const shown = strip.automation.find((l) => l.show);
  const info = shown && automatableParams(strip, s, master).find((p) => p.param === shown.param);
  return (
    <div className="daw-row-group daw-master-group" data-track={id}>
      <div className="daw-row" style={{ height: 40 }}>
        <div
          className="daw-track-head is-master"
          onContextMenu={(e) => {
            if (!api.menu || !master) return;
            e.preventDefault();
            api.menu(e, { kind: "master" });
          }}
        >
          <span className="daw-track-name">
            <b title={title}>{title}</b>
            <small>{strip.automation.some((l) => l.points.length) ? tl("Automated") : master ? tl("Mix bus") : tl("Group fader")}</small>
          </span>
          <div className="daw-track-buttons">
            <button
              type="button"
              className={"daw-mini" + (shown ? " is-on" : "")}
              aria-pressed={!!shown}
              aria-label={"Show automation for " + (master ? "Master" : "group " + title)}
              title={master ? tl("Master automation lane") : tl("Group fader automation lane")}
              onClick={() =>
                api.change(
                  mapStripAutomation(s, id, (m) =>
                    shown
                      ? { ...m, automation: m.automation.map((l) => ({ ...l, show: false })) }
                      : {
                          ...m,
                          automation: m.automation.length
                            ? m.automation.map((l, i) => ({ ...l, show: i === Math.max(0, m.automation.findIndex((x) => x.points.length)) }))
                            : [{ id: randomId(), param: "volume", points: [], show: true }],
                        },
                  ),
                  shown ? "Hide automation" : "Show automation",
                )
              }
            >
              A
            </button>
          </div>
        </div>
        <div className="daw-lane-area is-bus" style={{ width }}>
          <span className="daw-bus-note">{master ? tl("Master · everything you hear") : tl("Group fader · scales every strip in the group")}</span>
        </div>
      </div>
      {info && <AutomationRow api={api} strip={strip} info={info} width={width} />}
    </div>
  );
}

/**
 * An overview of the whole session: every clip as a thin bar, with the part
 * the timeline shows outlined. Click or drag to jump; arrow keys scroll.
 */
function SessionMap({ api, scroller, total }: { api: TimelineApi; scroller: RefObject<HTMLDivElement | null>; total: number }) {
  const { session: s, pps } = api;
  const [win, setWin] = useState({ left: 0, span: 10 });
  const dragging = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const sync = () => setWin({ left: el.scrollLeft / pps, span: Math.max(0.1, (el.clientWidth - HEADER) / pps) });
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const obs = new ResizeObserver(sync);
    obs.observe(el);
    return () => {
      el.removeEventListener("scroll", sync);
      obs.disconnect();
    };
  }, [scroller, pps]);
  const lanes = s.tracks.filter((t) => t.kind !== "bus");
  const rows = Math.max(1, lanes.length);
  const go = (time: number) => {
    const el = scroller.current;
    if (el) el.scrollLeft = Math.max(0, (time - win.span / 2) * pps);
  };
  const at = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return ((e.clientX - r.left) / Math.max(1, r.width)) * total;
  };
  return (
    <div
      className="daw-map"
      role="slider"
      tabIndex={0}
      aria-label={tl("Session map")}
      aria-valuemin={0}
      aria-valuemax={Math.round(total)}
      aria-valuenow={Math.round(win.left * 10) / 10}
      aria-valuetext={"Showing " + formatClock(win.left) + " to " + formatClock(win.left + win.span)}
      onPointerDown={(e) => {
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        go(at(e));
      }}
      onPointerMove={(e) => dragging.current && go(at(e))}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : e.key === "Home" ? -Infinity : 0;
        if (!step) return;
        e.preventDefault();
        const el = scroller.current;
        if (el) el.scrollLeft = step === -Infinity ? 0 : Math.max(0, el.scrollLeft + step * win.span * 0.5 * pps);
      }}
    >
      <svg viewBox={`0 0 ${total} ${rows}`} preserveAspectRatio="none" aria-hidden="true">
        {lanes.map((t, i) =>
          t.clips.map((c) => <rect key={c.id} x={c.start} y={i + 0.15} width={Math.max(total / 400, c.length)} height={0.7} fill={t.color} opacity={c.mute ? 0.3 : 0.85} />),
        )}
        {s.markers.map((m) => (
          <rect key={m.id} x={m.time} y={0} width={total / 600} height={rows} className="daw-map-marker" />
        ))}
        <rect x={api.cursor} y={0} width={total / 500} height={rows} className="daw-map-cursor" />
      </svg>
      <i className="daw-map-window" style={{ left: (win.left / total) * 100 + "%", width: Math.min(100, (win.span / total) * 100) + "%" }} />
    </div>
  );
}

const RULER_ROW = 30;
const MASTER_ROW = 40;
/** Room for a horizontal scrollbar and the row borders, so fitted rows never force a vertical one. */
const FIT_SLACK = 14;

/** Row height that fits every track (plus the rows that don't scale) into `height`. */
export function fittedRowHeight(s: Session, height: number) {
  // Tracks someone sized by hand keep their height; the rest share what is left.
  const sized = s.tracks.filter((t) => t.height !== undefined);
  const free = s.tracks.length - sized.length;
  if (!free) return FIT_ROW_MAX;
  const fixed =
    RULER_ROW +
    (s.video ? VIDEO_ROW : 0) +
    MASTER_ROW +
    (s.master.automation.some((l) => l.show) ? LANE_ROW : 0) +
    faderGroups(s).reduce((sum, g) => sum + MASTER_ROW + (stripOf(s, groupStripId(g.id))?.automation.some((l) => l.show) ? LANE_ROW : 0), 0) +
    s.tracks.reduce((sum, t) => sum + (t.showTakes ? (t.takes?.length ?? 0) * TAKE_ROW : 0) + (t.automation.some((l) => l.show) ? LANE_ROW : 0), 0) +
    sized.reduce((sum, t) => sum + (t.height ?? 0), 0) +
    s.tracks.length +
    FIT_SLACK;
  return clamp(Math.floor((height - fixed) / free), FIT_ROW_MIN, FIT_ROW_MAX);
}

export function Timeline({ api: given }: { api: TimelineApi }) {
  const { session: s, pps } = given;
  const scroller = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const fitted = given.rowHeight === 0;
  const height = useFitHeight(box, { min: fitted ? 200 : 240 });
  const rowHeight = fitted ? fittedRowHeight(s, height ?? 480) : given.rowHeight;
  const api = useMemo(() => (rowHeight === given.rowHeight ? given : { ...given, rowHeight }), [given, rowHeight]);
  const drag = useRef<Drag | null>(null);
  const [view, setView] = useState(800);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const obs = new ResizeObserver(() => setView(el.clientWidth - HEADER));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  const length = Math.max(sessionLength(s), s.loop.enabled ? s.loop.end : 0, api.cursor, ...s.markers.map((m) => m.time));
  const width = Math.max(view, (length + 8) * pps);
  const zoomAnchor = useRef<{ time: number; x: number; at: number } | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current,
      a = zoomAnchor.current;
    zoomAnchor.current = null;
    // An anchor left by a wheel turn that could not zoom any further is not used by a later zoom.
    if (el && a && performance.now() - a.at < 500) el.scrollLeft = Math.max(0, a.time * pps - a.x);
  }, [pps]);
  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !api.playing) return;
    const x = api.cursor * pps;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - HEADER - 40) el.scrollLeft = Math.max(0, x - 40);
  }, [api.cursor, api.playing, pps]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left - HEADER;
      // Keep the time under the pointer where it is while the zoom changes.
      zoomAnchor.current = { time: Math.max(0, (el.scrollLeft + x) / pps), x, at: performance.now() };
      api.zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, zoomAnchor.current.time);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    // Two-finger pinch zooms on touch screens, around the point between the fingers.
    const touches = new Map<number, number>();
    let spread = 0;
    const down = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      touches.set(e.pointerId, e.clientX);
      if (touches.size === 2) {
        const [a, b] = [...touches.values()];
        spread = Math.abs(a - b);
      }
    };
    const moved = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !touches.has(e.pointerId)) return;
      touches.set(e.pointerId, e.clientX);
      if (touches.size !== 2 || spread < 20) return;
      const [a, b] = [...touches.values()];
      const now = Math.abs(a - b);
      if (Math.abs(now - spread) < 12) return;
      const r = el.getBoundingClientRect();
      const x = (a + b) / 2 - r.left - HEADER;
      zoomAnchor.current = { time: Math.max(0, (el.scrollLeft + x) / pps), x, at: performance.now() };
      api.zoomBy(now / spread, zoomAnchor.current.time);
      spread = now;
    };
    const up = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      if (touches.size < 2) spread = 0;
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", moved);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", moved);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  });
  return (
    <>
    {s.tracks.length > 0 && <SessionMap api={api} scroller={scroller} total={width / pps} />}
    <div
      className="daw-timeline"
      ref={(el) => {
        scroller.current = el;
        setBox(el);
      }}
      data-fit={fitted || undefined}
      onContextMenu={(e) => {
        // Anything that has its own menu has already handled the event.
        if (!api.menu || e.defaultPrevented || (e.target as HTMLElement).closest("input, select, textarea")) return;
        e.preventDefault();
        api.menu(e, { kind: "empty" });
      }}
      style={{ "--header": HEADER + "px", ...(height ? { maxHeight: height, ...(fitted ? { height } : {}) } : {}) } as CSSProperties}
    >
      <div className="daw-canvas" style={{ width: width + HEADER }}>
        <div className="daw-ruler-row">
          <div className="daw-corner">
            <span>{api.rulerMode === "bars" ? tl("Bars") : tl("Min:Sec")}</span>
          </div>
          <Ruler api={api} width={width} />
        </div>
        <VideoRow api={api} width={width} />
        {s.tracks.map((t) => {
          const shown = t.automation.find((l) => l.show);
          const info = shown && automatableParams(t, s).find((p) => p.param === shown.param);
          const strip = stripOf(s, t.id)!;
          const h = rowHeightOf(t, api.rowHeight);
          return (
            <div key={t.id} className="daw-row-group" data-track={t.id}>
              <div className="daw-row" style={{ height: h }} data-density={h < 44 ? "tight" : h < 60 ? "compact" : undefined} data-sized={t.height !== undefined || undefined}>
                <TrackHeader api={api} track={t} height={h} />
                <div
                  data-tool={api.tool || undefined}
                  className={"daw-lane-area" + (t.kind === "bus" ? " is-bus" : t.kind === "midi" ? " is-midi" : "")}
                  style={{ width }}
                  onDoubleClick={(e) => {
                    if (t.kind !== "midi" || e.target !== e.currentTarget) return;
                    const r = e.currentTarget.getBoundingClientRect();
                    const raw = (e.clientX - r.left) / pps;
                    const { bar } = barAt(s, raw);
                    const start = barTime(s, bar);
                    const clip = newMidiClip(randomId(), start, barTime(s, bar + 1) - start, "MIDI clip");
                    api.change(mapTrack(s, t.id, (x) => ({ ...x, clips: [...x.clips, clip].sort((a, b) => a.start - b.start) })), "New MIDI clip");
                    api.select(t.id, [clip.id]);
                    api.openClip(clip.id);
                  }}
                  onPointerMove={(e) => {
                    if (!api.hover) return;
                    const r = e.currentTarget.getBoundingClientRect();
                    api.hover(Math.max(0, (e.clientX - r.left) / pps), clamp((e.clientY - r.top) / Math.max(1, r.height), 0, 1));
                  }}
                  onPointerLeave={() => api.hover?.(null, 0)}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || e.target !== e.currentTarget) return;
                    const r = e.currentTarget.getBoundingClientRect();
                    const time = (e.clientX - r.left) / pps;
                    if (api.tool && api.applyTool) {
                      api.applyTool(t.id, null, api.snapStep && !e.altKey ? api.snapTime(time) : time);
                      return;
                    }
                    api.select(t.id, []);
                    api.seek(api.snapStep ? api.snapTime(time) : time);
                  }}
                  onContextMenu={(e) => {
                    if (!api.menu) return;
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    const raw = e.clientX ? Math.max(0, (e.clientX - r.left) / pps) : api.cursor;
                    if (api.track !== t.id || api.selection.length) api.select(t.id, []);
                    api.menu(e, { kind: "lane", track: t.id, height: h, time: api.snapStep ? api.snapTime(raw) : raw });
                  }}
                >
                  {t.kind === "bus" && <span className="daw-bus-note">{tl("Bus · fed by sends and track outputs")}</span>}
                  {t.kind === "midi" && !t.clips.length && <span className="daw-bus-note">{tl("MIDI · double-click to add a clip")}</span>}
                  {t.clips.map((c) => (
                    <ClipView key={c.id} api={api} track={t} clip={c} drag={drag} />
                  ))}
                </div>
              </div>
              {t.showTakes && t.takes?.map((k, i) => <TakeRow key={k.id} api={api} track={t} take={k} index={i} width={width} />)}
              {info && <AutomationRow api={api} strip={strip} info={info} width={width} />}
            </div>
          );
        })}
        {faderGroups(s).map((g) => <MasterRow key={g.id} api={api} width={width} id={groupStripId(g.id)} />)}
        {s.tracks.length > 0 && <MasterRow api={api} width={width} />}
        <i className="daw-playhead" style={{ left: HEADER + api.cursor * pps }} aria-hidden="true" />
        {s.loop.enabled && (
          <>
            <i className="daw-loop-edge" style={{ left: HEADER + s.loop.start * pps }} aria-hidden="true" />
            <i className="daw-loop-edge" style={{ left: HEADER + s.loop.end * pps }} aria-hidden="true" />
          </>
        )}
      </div>
      {!s.tracks.length && <p className="daw-empty">{tl("Import audio, add a track, or record to start.")}</p>}
    </div>
    </>
  );
}
