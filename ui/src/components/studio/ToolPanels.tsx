import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { MASTER, formatBars, formatClock } from "../../studio/model";
import type { Session } from "../../studio/model";

/* ---------------- Markers ---------------- */

export function MarkersPanel({ session, cursor, seek, change, addMarker }: { session: Session; cursor: number; seek: (t: number) => void; change: (s: Session, label: string) => void; addMarker: () => void }) {
  const next = session.markers.findIndex((m) => m.time > cursor + 1e-3);
  const at = next < 0 ? session.markers.length - 1 : next - 1;
  return (
    <div className="daw-markers">
      <button type="button" className="daw-button" onClick={addMarker} title="Add marker at playhead (M)">
        Add marker at {formatBars(session, cursor)}
      </button>
      {session.markers.length === 0 ? (
        <p className="daw-hint">No markers yet. Press M during playback to drop one.</p>
      ) : (
        <ol>
          {session.markers.map((m, i) => (
            <li key={m.id} className={i === at ? "is-current" : ""}>
              <button type="button" className="daw-marker-time" onClick={() => seek(m.time)} title={`Go to ${formatClock(m.time)}`} aria-label={`Go to ${m.name || "marker " + (i + 1)}`}>
                {formatBars(session, m.time)}
              </button>
              <input
                aria-label={`Name of marker ${i + 1}`}
                defaultValue={m.name}
                key={m.name}
                maxLength={80}
                onBlur={(e) => {
                  const name = e.currentTarget.value.trim();
                  if (name !== m.name) change({ ...session, markers: session.markers.map((x) => (x.id === m.id ? { ...x, name } : x)) }, "Rename marker");
                }}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
              <button type="button" className="daw-button daw-icon-button" aria-label={`Remove marker ${m.name || i + 1}`} onClick={() => change({ ...session, markers: session.markers.filter((x) => x.id !== m.id) }, "Remove marker")}>
                ×
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/* ---------------- Meters ---------------- */

const toPct = (x: number) => Math.max(0, Math.min(100, ((20 * Math.log10(Math.max(1e-5, x)) + 60) / 60) * 100));

/** Horizontal peak meters for the master and every track, drawn without re-rendering React. */
export function MetersPanel({ session, level, playing }: { session: Session; level: (id: string) => [number, number]; playing: boolean }) {
  const rows = useRef(new Map<string, HTMLElement>());
  const peaks = useRef(new Map<string, { v: number; at: number; max: number }>());
  const [, reset] = useState(0);
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const now = performance.now();
      for (const [id, el] of rows.current) {
        const v = Math.max(...level(id));
        const p = peaks.current.get(id) ?? { v: 0, at: 0, max: 0 };
        if (v >= p.v || now - p.at > 1500) {
          p.v = v;
          p.at = now;
        }
        p.max = Math.max(p.max, v);
        peaks.current.set(id, p);
        el.style.setProperty("--level", toPct(v) + "%");
        el.style.setProperty("--hold", toPct(p.v) + "%");
        el.classList.toggle("is-clip", p.max >= 1);
        const label = el.querySelector("small");
        if (label) label.textContent = p.max > 1e-5 ? (20 * Math.log10(p.max)).toFixed(1) : "-∞";
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [level]);
  const strips = [{ id: MASTER, name: "Master", color: "var(--accent)" }, ...session.tracks.map((t) => ({ id: t.id, name: t.name, color: t.color }))];
  return (
    <div className="daw-meters">
      <ul aria-label="Levels">
        {strips.map((s) => (
          <li
            key={s.id}
            className={s.id === MASTER ? "is-master" : ""}
            ref={(el) => {
              if (el) rows.current.set(s.id, el);
              else rows.current.delete(s.id);
            }}
            style={{ "--strip": s.color } as CSSProperties}
          >
            <span>{s.name}</span>
            <i aria-hidden="true" />
            <small title="Highest peak (dBFS)">-∞</small>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="daw-button"
        onClick={() => {
          peaks.current.clear();
          reset((n) => n + 1);
        }}
        title="Clear the held peaks and clip lights"
      >
        Reset peaks
      </button>
      {!playing && <small className="daw-hint">Meters move during playback.</small>}
    </div>
  );
}

/* ---------------- History ---------------- */

export function HistoryPanel({ past, future, step }: { past: string[]; future: string[]; step: (by: number) => void }) {
  if (!past.length && !future.length) return <p className="daw-hint">Edits you make show up here. Click one to go back to it.</p>;
  return (
    <ol className="daw-history" reversed>
      {[...future].map((label, i) => (
        <li key={"f" + i} className="is-undone">
          <button type="button" onClick={() => step(future.length - i)} title="Redo to here">
            {label}
          </button>
        </li>
      ))}
      <li className="is-current" aria-current="step">
        <span>Now</span>
      </li>
      {[...past].reverse().map((label, i) => (
        <li key={"p" + i}>
          <button type="button" onClick={() => step(-(i + 1))} title="Undo back to before this edit">
            {label}
          </button>
        </li>
      ))}
    </ol>
  );
}
