import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { automatableParams, lane as findLane, setPoints, staticValue, valueAt } from "../../studio/automation";
import type { ParamInfo } from "../../studio/automation";
import { moveClips, shape, trimEnd, trimStart } from "../../studio/edit";
import type { AudioBank } from "../../studio/engine";
import {
  AUTOMATION_MODES,
  barSeconds,
  beatSeconds,
  clamp,
  clipEnd,
  editClip,
  editTrack,
  formatBars,
  formatClock,
  mapTrack,
  sessionLength,
  snap,
} from "../../studio/model";
import type { AutomationMode, Clip, Session, Track } from "../../studio/model";
import { randomId } from "../../utils/randomId";

export const ROW = 76;
export const LANE_ROW = 64;
export const HEADER = 196;

export type TimelineApi = {
  session: Session;
  bank: AudioBank;
  selection: string[];
  track: string;
  cursor: number;
  playing: boolean;
  pps: number;
  snapStep: number;
  rulerMode: "bars" | "clock";
  select: (trackId: string, clips: string[]) => void;
  seek: (time: number) => void;
  preview: (next: Session, label: string) => void;
  commit: () => void;
  change: (next: Session, label: string) => void;
  zoomBy: (factor: number, anchor?: number) => void;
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

function ClipWave({ clip, buffer, color, width }: { clip: Clip; buffer?: AudioBuffer; color: string; width: number }) {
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
    const p = peaks(buffer);
    ctx.fillStyle = color;
    const from = clip.offset * PEAK_RATE,
      span = clip.length * PEAK_RATE;
    for (let x = 0; x < w; x++) {
      const a = Math.floor(from + (x / w) * span),
        b = Math.max(a + 1, Math.floor(from + ((x + 1) / w) * span));
      let m = 0;
      for (let i = a; i < b && i < p.length; i++) m = Math.max(m, p[i]);
      const t = (x / w) * clip.length;
      let g = clip.gain;
      if (clip.fadeIn > 0 && t < clip.fadeIn) g *= shape(clip.fadeInShape, t / clip.fadeIn);
      if (clip.fadeOut > 0 && clip.length - t < clip.fadeOut) g *= shape(clip.fadeOutShape, (clip.length - t) / clip.fadeOut);
      const y = Math.max(0.5, Math.min(1, m * g) * h * 0.46);
      ctx.fillRect(x, h / 2 - y, 1, y * 2);
    }
  }, [buffer, clip.offset, clip.length, clip.gain, clip.fadeIn, clip.fadeOut, clip.fadeInShape, clip.fadeOutShape, color, width]);
  return <canvas ref={ref} className="daw-clip-wave" aria-hidden="true" />;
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
  const drag = useRef<{ mode: "seek" | "loop"; from: number } | null>(null);
  const ticks = useMemo(() => {
    const out: { x: number; label: string; major: boolean }[] = [];
    const length = width / pps;
    if (api.rulerMode === "bars") {
      const bar = barSeconds(s),
        beat = beatSeconds(s);
      let every = 1;
      while (every * bar * pps < 56) every *= 2;
      const showBeats = beat * pps >= 14 && every === 1;
      for (let b = 0; b * bar <= length; b++) {
        if (b % every === 0) out.push({ x: b * bar * pps, label: String(b + 1), major: true });
        if (showBeats)
          for (let k = 1; k < s.meter[0]; k++) out.push({ x: (b * bar + k * beat) * pps, label: "", major: false });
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
    <div
      className="daw-ruler"
      style={{ width }}
      role="slider"
      aria-label="Timeline ruler"
      aria-valuemin={0}
      aria-valuemax={Math.round(sessionLength(s) * 100) / 100}
      aria-valuenow={Math.round(api.cursor * 100) / 100}
      aria-valuetext={formatClock(api.cursor)}
      tabIndex={0}
      title="Click to move the playhead. Shift-drag to set the loop range."
      onKeyDown={(e) => {
        const step = api.snapStep || beatSeconds(s);
        if (e.key === "ArrowRight") api.seek(api.cursor + step);
        else if (e.key === "ArrowLeft") api.seek(Math.max(0, api.cursor - step));
        else return;
        e.preventDefault();
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        const t = api.snapStep ? snap(timeAt(e), api.snapStep) : timeAt(e);
        drag.current = { mode: e.shiftKey ? "loop" : "seek", from: t };
        if (!e.shiftKey) api.seek(t);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const t = api.snapStep ? snap(timeAt(e), api.snapStep) : timeAt(e);
        if (d.mode === "seek") api.seek(t);
        else if (Math.abs(t - d.from) > 0.02)
          api.preview({ ...s, loop: { start: Math.min(d.from, t), end: Math.max(d.from, t), enabled: true } }, "Set loop range");
      }}
      onPointerUp={() => {
        if (drag.current?.mode === "loop") api.commit();
        drag.current = null;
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
      {s.markers.map((m) => (
        <button
          type="button"
          key={m.id}
          className="daw-marker"
          style={{ left: m.time * pps }}
          title={(m.name || "Marker") + " · " + formatBars(s, m.time) + ". Alt-click to remove."}
          aria-label={"Marker " + (m.name || formatClock(m.time))}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (e.altKey) api.change({ ...s, markers: s.markers.filter((x) => x.id !== m.id) }, "Remove marker");
            else api.seek(m.time);
          }}
          onDoubleClick={() => {
            const name = window.prompt("Marker name", m.name);
            if (name !== null)
              api.change({ ...s, markers: s.markers.map((x) => (x.id === m.id ? { ...x, name: name.slice(0, 100) } : x)) }, "Rename marker");
          }}
        >
          {m.name || "◆"}
        </button>
      ))}
    </div>
  );
}

/* ---------- Clips ---------- */

type Drag =
  | { kind: "move"; origin: Session; x: number; y: number; ids: string[]; anchor: Clip }
  | { kind: "trimStart" | "trimEnd" | "fadeIn" | "fadeOut" | "gain"; origin: Session; x: number; y: number; clip: Clip };

function ClipView({ api, track, clip, drag }: { api: TimelineApi; track: Track; clip: Clip; drag: React.MutableRefObject<Drag | null> }) {
  const { pps } = api;
  const selected = api.selection.includes(clip.id);
  const width = Math.max(2, clip.length * pps);
  const begin = (e: ReactPointerEvent, kind: Drag["kind"]) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (kind === "move") {
      let ids = api.selection;
      if (e.shiftKey || e.metaKey || e.ctrlKey)
        ids = selected ? ids.filter((x) => x !== clip.id) : [...ids, clip.id];
      else if (!selected) ids = [clip.id];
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
      if (step && !e.altKey) delta = snap(d.anchor.start + dt, step) - d.anchor.start;
      const rows = Math.round((e.clientY - d.y) / ROW);
      if (Math.abs(e.clientX - d.x) < 3 && !rows) return;
      api.preview(moveClips(d.origin, d.ids, delta, rows), "Move clips");
      return;
    }
    const c = d.clip;
    const s = d.origin;
    const sn = (t: number) => (step && !e.altKey ? snap(t, step) : t);
    if (d.kind === "trimStart") api.preview(trimStart(s, c.id, sn(c.start + dt)), "Trim clip start");
    else if (d.kind === "trimEnd") api.preview(trimEnd(s, c.id, sn(clipEnd(c) + dt)), "Trim clip end");
    else if (d.kind === "fadeIn") api.preview(editClip(s, c.id, { fadeIn: Math.max(0, c.fadeIn + dt) }), "Fade in");
    else if (d.kind === "fadeOut") api.preview(editClip(s, c.id, { fadeOut: Math.max(0, c.fadeOut - dt) }), "Fade out");
    else if (d.kind === "gain") {
      const db = 20 * Math.log10(Math.max(1e-4, c.gain)) - (e.clientY - d.y) / 4;
      api.preview(editClip(s, c.id, { gain: db < -48 ? 0 : 10 ** (db / 20) }), "Clip gain");
    }
  };
  const end = () => {
    if (drag.current) api.commit();
    drag.current = null;
  };
  const path = fadePath(clip, width, 100);
  return (
    <div
      className={"daw-clip" + (selected ? " is-selected" : "") + (clip.mute ? " is-muted" : "")}
      style={{ left: clip.start * pps, width, "--clip-color": track.color } as CSSProperties}
      role="button"
      tabIndex={-1}
      aria-label={`Clip ${clip.name}, ${formatClock(clip.start)} to ${formatClock(clipEnd(clip))}`}
      aria-pressed={selected}
      onPointerDown={(e) => begin(e, "move")}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <ClipWave clip={clip} buffer={api.bank.get(clip.sourceId)} color={track.color} width={width} />
      {path && (
        <svg className="daw-clip-fades" viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" aria-hidden="true">
          <path d={path} />
        </svg>
      )}
      <span className="daw-clip-name">
        {clip.name}
        {Math.abs(clip.gain - 1) > 0.001 && <small> {(20 * Math.log10(Math.max(1e-5, clip.gain))).toFixed(1)} dB</small>}
      </span>
      {width > 14 && (
        <>
          <i className="daw-handle daw-trim-l" title="Trim start" onPointerDown={(e) => begin(e, "trimStart")} onPointerMove={move} onPointerUp={end} />
          <i className="daw-handle daw-trim-r" title="Trim end" onPointerDown={(e) => begin(e, "trimEnd")} onPointerMove={move} onPointerUp={end} />
          <i
            className="daw-handle daw-fade-l"
            style={{ left: Math.min(width - 8, (clip.fadeIn / clip.length) * width) }}
            title="Drag to fade in"
            onPointerDown={(e) => begin(e, "fadeIn")}
            onPointerMove={move}
            onPointerUp={end}
          />
          <i
            className="daw-handle daw-fade-r"
            style={{ right: Math.min(width - 8, (clip.fadeOut / clip.length) * width) }}
            title="Drag to fade out"
            onPointerDown={(e) => begin(e, "fadeOut")}
            onPointerMove={move}
            onPointerUp={end}
          />
          <i className="daw-handle daw-gain" title="Drag up or down for clip gain" onPointerDown={(e) => begin(e, "gain")} onPointerMove={move} onPointerUp={end} />
        </>
      )}
    </div>
  );
}

/* ---------- Automation lanes ---------- */

function AutomationRow({ api, track, info, width }: { api: TimelineApi; track: Track; info: ParamInfo; width: number }) {
  const { session: s, pps } = api;
  const l = findLane(track, info.param);
  const points = l?.points ?? [];
  const h = LANE_ROW - 8;
  const y = (v: number) => 4 + (1 - (v - info.min) / (info.max - info.min)) * h;
  const v = (py: number) => clamp(info.min + (1 - (py - 4) / h) * (info.max - info.min), info.min, info.max);
  const drag = useRef<{ index: number; origin: Session } | null>(null);
  const write = (base: Session, pts: { time: number; value: number }[], label: string, gesture: boolean) => {
    const next = mapTrack(base, track.id, (t) => ({
      ...t,
      automation: setPoints(t.automation, info.param, pts, randomId(), info.min, info.max),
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
              mapTrack(s, track.id, (t) => {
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
          {automatableParams(track, s).map((p) => (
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
            onChange={(e) => api.change(editTrack(s, track.id, { automationMode: e.target.value as AutomationMode }), "Automation mode")}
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
            title="Clear this lane"
          >
            Clear
          </button>
        </div>
        <small>{info.format(points.length ? valueAt(points, api.cursor, info.step) : fallback)}</small>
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
          const t = api.snapStep && !e.altKey ? snap(time, api.snapStep) : time;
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
              const t = api.snapStep && !e.altKey ? snap(time, api.snapStep) : time;
              const value = info.step ? (v(py) >= (info.min + info.max) / 2 ? info.max : info.min) : v(py);
              const base = findLane(d.origin.tracks.find((x) => x.id === track.id)!, info.param)?.points ?? [];
              write(d.origin, base.map((q, j) => (j === d.index ? { time: t, value } : q)), "Move automation point", true);
            }}
            onPointerUp={() => {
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

/* ---------- Track rows ---------- */

function TrackHeader({ api, track }: { api: TimelineApi; track: Track }) {
  const s = api.session;
  const [renaming, setRenaming] = useState(false);
  const shown = track.automation.find((l) => l.show);
  const set = (patch: Partial<Track>, label: string) => api.change(editTrack(s, track.id, patch), label);
  return (
    <div className={"daw-track-head" + (api.track === track.id ? " is-selected" : "")} style={{ "--clip-color": track.color } as CSSProperties}>
      {renaming ? (
        <input
          autoFocus
          aria-label="Track name"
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
          aria-label={`${track.name} · ${track.kind === "bus" ? "bus" : track.clips.length + " clips"} · ${Math.round(track.volume * 100)}%`}
          aria-pressed={api.track === track.id}
          onClick={() => api.select(track.id, track.clips[0] ? [track.clips[0].id] : [])}
          onDoubleClick={() => setRenaming(true)}
          title="Click to select, double-click to rename"
        >
          <b>{track.name}</b>
          <small>{track.kind === "bus" ? "Bus" : track.mute ? "Muted" : track.solo ? "Solo" : Math.round(track.volume * 100) + "%"}</small>
        </button>
      )}
      <div className="daw-track-buttons">
        <button type="button" className={"daw-mini" + (track.mute ? " is-on is-mute" : "")} aria-pressed={track.mute} aria-label={"Mute " + track.name} onClick={() => set({ mute: !track.mute }, "Mute")}>
          M
        </button>
        <button type="button" className={"daw-mini" + (track.solo ? " is-on is-solo" : "")} aria-pressed={track.solo} aria-label={"Solo " + track.name} onClick={() => set({ solo: !track.solo }, "Solo")}>
          S
        </button>
        {track.kind === "audio" && (
          <button type="button" className={"daw-mini" + (track.armed ? " is-on is-arm" : "")} aria-pressed={track.armed} aria-label={"Record-arm " + track.name} onClick={() => set({ armed: !track.armed }, "Record arm")}>
            R
          </button>
        )}
        <button
          type="button"
          className={"daw-mini" + (shown ? " is-on" : "")}
          aria-pressed={!!shown}
          aria-label={"Show automation for " + track.name}
          title="Automation lane"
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
    </div>
  );
}

export function Timeline({ api }: { api: TimelineApi }) {
  const { session: s, pps } = api;
  const scroller = useRef<HTMLDivElement>(null);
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
      const anchor = (el.scrollLeft + e.clientX - r.left - HEADER) / pps;
      api.zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, anchor);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  return (
    <div className="daw-timeline" ref={scroller} style={{ "--header": HEADER + "px" } as CSSProperties}>
      <div className="daw-canvas" style={{ width: width + HEADER }}>
        <div className="daw-ruler-row">
          <div className="daw-corner">
            <span>{api.rulerMode === "bars" ? "Bars" : "Min:Sec"}</span>
          </div>
          <Ruler api={api} width={width} />
        </div>
        {s.tracks.map((t) => {
          const shown = t.automation.find((l) => l.show);
          const info = shown && automatableParams(t, s).find((p) => p.param === shown.param);
          return (
            <div key={t.id} className="daw-row-group" data-track={t.id}>
              <div className="daw-row" style={{ height: ROW }}>
                <TrackHeader api={api} track={t} />
                <div
                  className={"daw-lane-area" + (t.kind === "bus" ? " is-bus" : "")}
                  style={{ width }}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || e.target !== e.currentTarget) return;
                    const r = e.currentTarget.getBoundingClientRect();
                    const time = (e.clientX - r.left) / pps;
                    api.select(t.id, []);
                    api.seek(api.snapStep ? snap(time, api.snapStep) : time);
                  }}
                >
                  {t.kind === "bus" && <span className="daw-bus-note">Bus · fed by sends and track outputs</span>}
                  {t.clips.map((c) => (
                    <ClipView key={c.id} api={api} track={t} clip={c} drag={drag} />
                  ))}
                </div>
              </div>
              {info && <AutomationRow api={api} track={t} info={info} width={width} />}
            </div>
          );
        })}
        <i className="daw-playhead" style={{ left: HEADER + api.cursor * pps }} aria-hidden="true" />
        {s.loop.enabled && (
          <>
            <i className="daw-loop-edge" style={{ left: HEADER + s.loop.start * pps }} aria-hidden="true" />
            <i className="daw-loop-edge" style={{ left: HEADER + s.loop.end * pps }} aria-hidden="true" />
          </>
        )}
      </div>
      {!s.tracks.length && <p className="daw-empty">Import audio, add a track, or record to start.</p>}
    </div>
  );
}
