import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { DRUM_NAMES, isBlackKey, noteName } from "../../studio/instrument";
import { MIN_NOTE, cleanNote, quantize, sortNotes, transpose } from "../../studio/midi";
import { beatGrid, beatSecondsAt, clamp, editClip, formatBars } from "../../studio/model";
import type { Clip, Note, Session, Track } from "../../studio/model";

export type PianoRollApi = {
  session: Session;
  track: Track;
  clip: Clip;
  /** Grid step in seconds (0 when snapping is off). */
  snapStep: number;
  /** Snaps a timeline time to the grid, following tempo changes. */
  snapTime: (t: number) => number;
  cursor: number;
  preview: (next: Session, label: string) => void;
  commit: () => void;
  change: (next: Session, label: string) => void;
  /** The grid step at a timeline time, in seconds; 0 when snapping is off. */
  gridStep?: (time: number) => number;
  audition: (pitch: number, velocity: number, on: boolean) => void;
  exportMidi: () => void;
};

const ROW = 12;
const KEYS = 52;
const VEL = 56;
const key = (n: Note) => n.pitch + ":" + n.time.toFixed(5);

type Drag = {
  mode: "move" | "resize" | "velocity";
  x: number;
  y: number;
  origin: Note[];
  picked: Set<string>;
  base: Session;
  moved: boolean;
  lastPitch?: number;
};

export function PianoRoll({ api }: { api: PianoRollApi }) {
  const { session: s, clip: c, track: t } = api;
  const notes = useMemo(() => c.notes ?? [], [c.notes]);
  const [pps, setPps] = useState(120);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [scrollX, setScrollX] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const drums = t.instrument?.type === "drums";
  const beat = beatSecondsAt(s, c.start);
  const step = api.snapStep || beat / 4;
  const origin = c.start - c.offset; // timeline time of content zero
  const contentEnd = Math.max(c.offset + c.length, ...notes.map((n) => n.time + n.length)) + beat;
  const width = Math.max(400, contentEnd * pps);
  const height = 128 * ROW;
  const snapT = (time: number, free = false) => (free || !api.snapStep ? time : api.snapTime(origin + time) - origin);

  // Scroll to the notes (or middle C) when a clip opens.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const pitches = (c.notes ?? []).map((n) => n.pitch);
    const centre = pitches.length ? (Math.max(...pitches) + Math.min(...pitches)) / 2 : drums ? 40 : 60;
    el.scrollTop = Math.max(0, (127 - centre) * ROW - el.clientHeight / 2);
    el.scrollLeft = Math.max(0, c.offset * pps - 20);
    setSelected(new Set());
    // Only when the clip changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id]);

  const write = (base: Session, next: Note[], label: string, gesture: boolean) => {
    const clean = sortNotes(next.map(cleanNote));
    const session = editClip(base, c.id, { notes: clean });
    if (gesture) api.preview(session, label);
    else api.change(session, label);
  };

  const local = (e: { clientX: number; clientY: number }) => {
    const svg = scroller.current!.querySelector("svg.daw-roll-grid") as SVGSVGElement;
    const r = svg.getBoundingClientRect();
    return { time: Math.max(0, (e.clientX - r.left) / pps), pitch: clamp(127 - Math.floor((e.clientY - r.top) / ROW), 0, 127) };
  };

  const targets = () => (selected.size ? notes.filter((n) => selected.has(key(n))) : notes);
  const replaceTargets = (fn: (list: Note[]) => Note[], label: string) => {
    const picked = targets();
    if (!picked.length) return;
    const set = new Set(picked.map(key));
    const changed = fn(picked);
    write(s, [...notes.filter((n) => !set.has(key(n))), ...changed], label, false);
    if (selected.size) setSelected(new Set(changed.map((n) => key(cleanNote(n)))));
  };

  function down(e: ReactPointerEvent<SVGElement>, note?: Note) {
    if (e.button !== 0) return;
    e.stopPropagation();
    // Captured on the grid, not the note: a moved note is drawn as a new element, which would drop the capture.
    (e.currentTarget.ownerSVGElement ?? e.currentTarget).setPointerCapture(e.pointerId);
    scroller.current?.focus({ preventScroll: true });
    const at = local(e);
    if (note) {
      if (e.altKey || e.detail === 2) {
        write(s, notes.filter((n) => n !== note), "Delete note", false);
        return;
      }
      let picked = selected;
      const k = key(note);
      if (e.shiftKey) {
        picked = new Set(selected);
        if (picked.has(k)) picked.delete(k);
        else picked.add(k);
      } else if (!selected.has(k)) picked = new Set([k]);
      setSelected(picked);
      const r = (e.currentTarget as Element).getBoundingClientRect();
      const resize = e.clientX > r.right - 7;
      drag.current = { mode: resize ? "resize" : "move", x: e.clientX, y: e.clientY, origin: notes, picked, base: s, moved: false, lastPitch: note.pitch };
      api.audition(note.pitch, note.velocity, true);
      return;
    }
    // Empty grid: draw a new note and drag out its length.
    // The grid cell under the pointer, on the session's grid at that time (it changes with the tempo).
    const cellStep = (api.snapStep && api.gridStep?.(origin + at.time)) || step;
    let cell = at.time;
    if (!e.altKey) {
      cell = api.snapStep ? snapT(at.time) : Math.floor((origin + at.time) / step + 1e-9) * step - origin;
      if (cell > at.time + 1e-9) cell -= cellStep;
    }
    const fresh = cleanNote({ pitch: at.pitch, velocity: 0.8, time: Math.max(0, cell), length: cellStep });
    const next = [...notes, fresh];
    const picked = new Set([key(fresh)]);
    setSelected(picked);
    write(s, next, "Add note", true);
    drag.current = { mode: "resize", x: e.clientX, y: e.clientY, origin: sortNotes(next), picked, base: s, moved: true, lastPitch: fresh.pitch };
    api.audition(fresh.pitch, fresh.velocity, true);
  }

  function move(e: ReactPointerEvent) {
    const d = drag.current;
    if (!d) return;
    // The button came up somewhere that did not tell us: end the drag instead of following a bare pointer.
    if (e.buttons === 0) return up();
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    d.moved = true;
    const dt = dx / pps;
    if (d.mode === "velocity") {
      const dv = -dy / VEL;
      write(d.base, d.origin.map((n) => (d.picked.has(key(n)) ? { ...n, velocity: clamp(n.velocity + dv, 0.01, 1) } : n)), "Note velocity", true);
      return;
    }
    if (d.mode === "resize") {
      write(
        d.base,
        d.origin.map((n) => {
          if (!d.picked.has(key(n))) return n;
          const end = snapT(n.time + n.length + dt, e.altKey);
          return { ...n, length: Math.max(MIN_NOTE, end - n.time) };
        }),
        "Note length",
        true,
      );
      return;
    }
    const dp = -Math.round(dy / ROW);
    const anchor = d.origin.find((n) => d.picked.has(key(n)));
    const shift = anchor ? snapT(anchor.time + dt, e.altKey) - anchor.time : dt;
    const moved = d.origin.map((n) => (d.picked.has(key(n)) ? { ...n, time: Math.max(0, n.time + shift), pitch: clamp(n.pitch + dp, 0, 127) } : n));
    write(d.base, moved, "Move notes", true);
    if (anchor && anchor.pitch + dp !== d.lastPitch) {
      if (d.lastPitch !== undefined) api.audition(d.lastPitch, 0, false);
      d.lastPitch = clamp(anchor.pitch + dp, 0, 127);
      api.audition(d.lastPitch, anchor.velocity, true);
    }
    setSelected(new Set(moved.filter((_, i) => d.picked.has(key(d.origin[i]))).map((n) => key(cleanNote(n)))));
  }

  function up() {
    const d = drag.current;
    drag.current = null;
    if (d?.lastPitch !== undefined) api.audition(d.lastPitch, 0, false);
    if (d) api.commit();
  }

  /** Note starts go to the grid lines the roll draws, which follow the clip's place and the tempo map. */
  const toGrid = (list: Note[]) =>
    api.snapStep ? sortNotes(list.map((n) => cleanNote({ ...n, time: Math.max(0, api.snapTime(origin + n.time) - origin) }))) : quantize(list, step);

  function keys(e: ReactKeyboardEvent) {
    const mod = e.ctrlKey || e.metaKey;
    let handled = true;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (selected.size) write(s, notes.filter((n) => !selected.has(key(n))), "Delete notes", false);
      setSelected(new Set());
    } else if (mod && e.key.toLowerCase() === "a") setSelected(new Set(notes.map(key)));
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") replaceTargets((list) => transpose(list, (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 12 : 1)), "Transpose");
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") replaceTargets((list) => list.map((n) => ({ ...n, time: Math.max(0, n.time + (e.key === "ArrowLeft" ? -step : step)) })), "Nudge notes");
    else if (e.key === "q" || e.key === "Q") replaceTargets(toGrid, "Quantize");
    else if (e.key === "Escape") setSelected(new Set());
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  // Grid lines aligned to the session's beats.
  const lines = useMemo(() => {
    const out: { x: number; bar: boolean }[] = [];
    for (const g of beatGrid(s, Math.max(0, origin), origin + width / pps)) out.push({ x: (g.time - origin) * pps, bar: g.beat === 0 });
    return out;
  }, [origin, pps, width, s]);

  const sel = targets();
  const avgVelocity = sel.length ? sel.reduce((a, n) => a + n.velocity, 0) / sel.length : 0.8;
  const playhead = (api.cursor - origin) * pps;

  return (
    <section className="daw-piano-roll" aria-label={"Piano roll · " + c.name} style={{ "--clip-color": t.color } as CSSProperties}>
      <header className="daw-roll-bar">
        <b>{c.name}</b>
        <small>
          {notes.length} notes · {formatBars(s, c.start)}
          {selected.size ? ` · ${selected.size} selected` : ""}
        </small>
        <span className="daw-edit-buttons">
          <button type="button" className="daw-button" onClick={() => replaceTargets(toGrid, "Quantize")} title="Snap note starts to the grid (Q)">
            Quantize
          </button>
          {[-12, -1, 1, 12].map((n) => (
            <button key={n} type="button" className="daw-button" aria-label={`Transpose ${n > 0 ? "up" : "down"} ${Math.abs(n) === 12 ? "an octave" : "a semitone"}`} onClick={() => replaceTargets((list) => transpose(list, n), "Transpose")}>
              {n > 0 ? "+" + n : n}
            </button>
          ))}
          <label className="daw-field daw-roll-velocity">
            <span>Velocity</span>
            <input
              type="range"
              aria-label="Note velocity"
              min={1}
              max={127}
              value={Math.round(avgVelocity * 127)}
              disabled={!sel.length}
              onChange={(e) => {
                const v = e.currentTarget.valueAsNumber / 127;
                const set = new Set(sel.map(key));
                write(s, notes.map((n) => (set.has(key(n)) ? { ...n, velocity: v } : n)), "Note velocity", true);
              }}
              onPointerUp={api.commit}
              onKeyUp={api.commit}
            />
          </label>
          <button type="button" className="daw-button" onClick={() => setSelected(new Set(notes.map(key)))}>
            Select all
          </button>
          <button type="button" className="daw-button" disabled={!selected.size} onClick={() => keys({ key: "Delete", preventDefault() {}, stopPropagation() {} } as ReactKeyboardEvent)}>
            Delete notes
          </button>
          <button type="button" className="daw-button" onClick={api.exportMidi} title="Save this clip as a Standard MIDI File">
            Export .mid
          </button>
          <span className="daw-zoom">
            <button type="button" className="daw-button" aria-label="Piano roll zoom out" onClick={() => setPps((p) => clamp(p / 1.5, 10, 2000))}>
              −
            </button>
            <button type="button" className="daw-button" aria-label="Piano roll zoom in" onClick={() => setPps((p) => clamp(p * 1.5, 10, 2000))}>
              +
            </button>
          </span>
        </span>
      </header>
      <div className="daw-roll-scroll" ref={scroller} tabIndex={0} onKeyDown={keys} onScroll={(e) => setScrollX(e.currentTarget.scrollLeft)} aria-label="Notes. Click to add, drag to move, drag the right edge to resize, Alt-click to delete.">
        <div className="daw-roll-body" style={{ width: width + KEYS, height }}>
          <div className="daw-roll-keys" style={{ height }}>
            {Array.from({ length: 128 }, (_, i) => 127 - i).map((p) => (
              <button
                key={p}
                type="button"
                tabIndex={-1}
                className={"daw-roll-key" + (isBlackKey(p) ? " is-black" : "") + (p % 12 === 0 ? " is-c" : "")}
                style={{ height: ROW }}
                aria-label={(drums && DRUM_NAMES[p]) || noteName(p)}
                onPointerDown={() => api.audition(p, 0.8, true)}
                onPointerUp={() => api.audition(p, 0, false)}
                onPointerCancel={() => api.audition(p, 0, false)}
                onPointerLeave={(e) => e.buttons && api.audition(p, 0, false)}
              >
                {drums ? DRUM_NAMES[p] ?? "" : p % 12 === 0 ? noteName(p) : ""}
              </button>
            ))}
          </div>
          <svg className="daw-roll-grid" width={width} height={height} style={{ left: KEYS }} onPointerDown={(e) => down(e)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}>
            {Array.from({ length: 128 }, (_, i) => 127 - i)
              .filter(isBlackKey)
              .map((p) => (
                <rect key={p} x={0} y={(127 - p) * ROW} width={width} height={ROW} className="daw-roll-black" />
              ))}
            {lines.map((l, i) => (
              <line key={i} x1={l.x} x2={l.x} y1={0} y2={height} className={l.bar ? "daw-roll-bar-line" : "daw-roll-beat"} />
            ))}
            <rect x={0} y={0} width={Math.max(0, c.offset * pps)} height={height} className="daw-roll-outside" />
            <rect x={(c.offset + c.length) * pps} y={0} width={Math.max(0, width - (c.offset + c.length) * pps)} height={height} className="daw-roll-outside" />
            {notes.map((n) => (
              <rect
                key={key(n)}
                x={n.time * pps}
                y={(127 - n.pitch) * ROW + 1}
                width={Math.max(3, n.length * pps)}
                height={ROW - 2}
                rx={2}
                className={"daw-roll-note" + (selected.has(key(n)) ? " is-selected" : "")}
                style={{ opacity: 0.45 + 0.55 * n.velocity }}
                onPointerDown={(e) => down(e, n)}
              >
                <title>{`${(drums && DRUM_NAMES[n.pitch]) || noteName(n.pitch)} · velocity ${Math.round(n.velocity * 127)}`}</title>
              </rect>
            ))}
            {playhead >= 0 && playhead <= width && <line x1={playhead} x2={playhead} y1={0} y2={height} className="daw-roll-playhead" />}
          </svg>
        </div>
      </div>
      <div className="daw-roll-velocity-lane" style={{ marginLeft: KEYS }}>
        <svg width={width} height={VEL} style={{ transform: `translateX(${-scrollX}px)` }} aria-label="Velocity lane" role="img">
          {notes.map((n) => (
            <rect
              key={key(n)}
              x={n.time * pps}
              y={VEL - n.velocity * (VEL - 4)}
              width={4}
              height={n.velocity * (VEL - 4)}
              className={"daw-roll-vel" + (selected.has(key(n)) ? " is-selected" : "")}
              onPointerDown={(e) => {
                e.stopPropagation();
                (e.currentTarget as Element).setPointerCapture(e.pointerId);
                const k = key(n);
                const picked = selected.has(k) ? selected : new Set([k]);
                setSelected(picked);
                drag.current = { mode: "velocity", x: e.clientX, y: e.clientY, origin: notes, picked, base: s, moved: false };
              }}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
            />
          ))}
        </svg>
      </div>
      <p className="daw-hint">Click the grid to add a note and drag to set its length. Drag notes to move them, their right edge to resize. Alt-click deletes. Arrow keys transpose and nudge, Q quantizes. Drag a bar in the velocity lane up or down.</p>
    </section>
  );
}
