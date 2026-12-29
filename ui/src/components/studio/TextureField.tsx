import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { noteName } from "../../studio/instrument";
import type { Session } from "../../studio/model";
import { FIELD_KINDS, FIELD_KIND_LABELS, couplingBetween, nodeAt, randomField, renderField } from "../../studio/textureField";
import type { FieldKind, FieldSpec } from "../../studio/textureField";
import { PITCH_NAMES, SCALES } from "../../studio/theory";
import "./sequencing.css";

import { t } from "../../i18n";
export type TextureFieldApi = {
  session: Session;
  rate: number;
  busy: boolean;
  /** Decoded audio for a session source, for grain nodes. */
  sample: (sourceId: string) => AudioBuffer | undefined;
  audition: (channels: Float32Array[] | null, rate: number) => void;
  /** Puts rendered audio on a new track at the playhead. */
  place: (channels: Float32Array[], name: string) => void;
};

const SIZE = 320;
const KIND_COLOR: Record<FieldKind, string> = { tone: "var(--accent)", voice: "var(--warning)", grain: "var(--ok, #4caf50)", noise: "var(--text-muted)" };
const seedOf = () => Math.floor(Math.random() * 1_000_000) + 1;

/** A field of sound nodes that bend each other by distance, previewed and recorded to the timeline. */
export function TextureField({ api }: { api: TextureFieldApi }) {
  const [kinds, setKinds] = useState<FieldKind[]>([...FIELD_KINDS]);
  const [count, setCount] = useState(7);
  const [field, setField] = useState<FieldSpec>(() => randomField(seedOf(), 7));
  const [seconds, setSeconds] = useState(12);
  const [sampleId, setSampleId] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [time, setTime] = useState(0);
  const drag = useRef<{ id: string; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const sources = api.session.sources.filter((s) => s.kind !== "video");

  // The picture shows the field moving at preview speed while it plays.
  const [started, setStarted] = useState<number | null>(null);
  useEffect(() => {
    if (started === null) return;
    let raf = 0;
    const tick = () => {
      const t = (performance.now() - started) / 1000;
      if (t > seconds) {
        setStarted(null);
        setTime(0);
        return;
      }
      setTime(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [started, seconds]);

  const positions = useMemo(() => field.nodes.map((n, i) => nodeAt(field, n, i, time)), [field, time]);
  const links = useMemo(() => {
    const out: { a: number; b: number; k: number }[] = [];
    field.nodes.forEach((a, i) => field.nodes.forEach((b, j) => {
      if (j <= i || !a.on || !b.on) return;
      const k = couplingBetween(field, positions[i], positions[j]);
      if (k > 0.001) out.push({ a: i, b: j, k });
    }));
    return out;
  }, [field, positions]);

  const reroll = (seed = seedOf(), n = count, k = kinds) =>
    setField((f) => ({ ...randomField(seed, n, { kinds: k, root: f.root, scale: f.scale, coupling: f.coupling, reach: f.reach, drift: f.drift }), frozen: f.frozen }));

  async function render(): Promise<Float32Array[] | null> {
    setError("");
    setWorking(true);
    try {
      const sample = sampleId ? api.sample(sampleId) : undefined;
      return await renderField(field, seconds, api.rate, sample);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setWorking(false);
    }
  }

  async function preview() {
    const channels = await render();
    if (!channels) return;
    setStarted(performance.now());
    api.audition(channels, api.rate);
  }

  async function record() {
    const channels = await render();
    if (channels) api.place(channels, `Texture field ${field.seed}`);
  }

  const local = (e: ReactPointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };

  return (
    <section className="seq-panel field-panel" aria-label={t("Texture field")}>
      <div className="field-body">
        <svg
          ref={svg}
          className="field-canvas"
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          role="group"
          aria-label={`Texture field, ${field.nodes.filter((n) => n.on).length} of ${field.nodes.length} nodes on. Drag a node to move it, click to switch it off or on.`}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            d.moved = true;
            const p = local(e);
            setField((f) => ({ ...f, nodes: f.nodes.map((n) => (n.id === d.id ? { ...n, x: p.x, y: p.y } : n)) }));
          }}
          onPointerUp={() => {
            const d = drag.current;
            drag.current = null;
            if (d && !d.moved) setField((f) => ({ ...f, nodes: f.nodes.map((n) => (n.id === d.id ? { ...n, on: !n.on } : n)) }));
          }}
        >
          <circle cx={SIZE / 2} cy={SIZE / 2} r={2} className="field-centre" />
          {links.map((l) => (
            <line
              key={l.a + "-" + l.b}
              x1={positions[l.a].x * SIZE}
              y1={positions[l.a].y * SIZE}
              x2={positions[l.b].x * SIZE}
              y2={positions[l.b].y * SIZE}
              className="field-link"
              style={{ opacity: Math.min(1, 0.15 + l.k * 1.5), strokeWidth: 1 + l.k * 4 }}
            />
          ))}
          {field.nodes.map((n, i) => (
            <g
              key={n.id}
              className={"field-node" + (n.on ? "" : " is-off")}
              transform={`translate(${positions[i].x * SIZE} ${positions[i].y * SIZE})`}
              onPointerDown={(e) => {
                e.stopPropagation();
                svg.current?.setPointerCapture(e.pointerId);
                drag.current = { id: n.id, moved: false };
              }}
            >
              <circle r={field.reach * SIZE * 0.5} className="field-reach" style={{ stroke: KIND_COLOR[n.kind] }} />
              <circle r={6 + n.level * 8} style={{ fill: KIND_COLOR[n.kind] }} />
              <text y={-14 - n.level * 8}>{noteName(n.pitch)}</text>
              <title>{`${FIELD_KIND_LABELS[n.kind]} · ${noteName(n.pitch)}${n.on ? "" : " (off)"}`}</title>
            </g>
          ))}
        </svg>
        <div className="field-controls">
          <div className="field-row">
            <button type="button" className="daw-button" disabled={working} onClick={() => reroll()}>
              {t("Randomize")}
            </button>
            <label className="daw-check">
              <input type="checkbox" checked={field.frozen} onChange={(e) => setField((f) => ({ ...f, frozen: e.currentTarget.checked }))} />
              {t("Freeze")}
            </label>
            <button type="button" className="daw-button" onClick={() => setField((f) => ({ ...f, nodes: f.nodes.map((n) => ({ ...n, on: true })) }))}>
              {t("All on")}
            </button>
          </div>
          <div className="field-row">
            {FIELD_KINDS.map((k) => (
              <label key={k} className={"daw-chip" + (kinds.includes(k) ? " is-on" : "")}>
                <input
                  type="checkbox"
                  checked={kinds.includes(k)}
                  onChange={(e) => {
                    const next = e.currentTarget.checked ? [...kinds, k] : kinds.filter((x) => x !== k);
                    if (!next.length) return;
                    setKinds(next);
                    reroll(field.seed, count, next);
                  }}
                />
                <i style={{ background: KIND_COLOR[k] }} className="field-swatch" />
                {FIELD_KIND_LABELS[k]}
              </label>
            ))}
          </div>
          <label className="daw-field">
            <span>{t("Nodes ·")}{" "}{count}</span>
            <input type="range" aria-label={t("Number of nodes")} min={2} max={16} value={count} onChange={(e) => { const n = e.currentTarget.valueAsNumber; setCount(n); reroll(field.seed, n); }} />
          </label>
          <label className="daw-field">
            <span>{t("Coupling ·")}{" "}{Math.round(field.coupling * 100)}%</span>
            <input type="range" aria-label={t("Coupling")} min={0} max={1} step={0.01} value={field.coupling} onChange={(e) => { const v = e.currentTarget.valueAsNumber; setField((f) => ({ ...f, coupling: v })); }} />
          </label>
          <label className="daw-field">
            <span>{t("Reach ·")}{" "}{Math.round(field.reach * 100)}%</span>
            <input type="range" aria-label={t("Reach")} min={0.05} max={1.4} step={0.01} value={field.reach} onChange={(e) => { const v = e.currentTarget.valueAsNumber; setField((f) => ({ ...f, reach: v })); }} />
          </label>
          <label className="daw-field">
            <span>{t("Drift ·")}{" "}{Math.round(field.drift * 100)}%</span>
            <input type="range" aria-label={t("Drift")} min={0} max={1} step={0.01} value={field.drift} onChange={(e) => { const v = e.currentTarget.valueAsNumber; setField((f) => ({ ...f, drift: v })); }} />
          </label>
          <div className="field-row">
            <label className="daw-field">
              <span>{t("Key")}</span>
              <select aria-label={t("Field key")} value={field.root % 12} onChange={(e) => { const root = 48 + Number(e.currentTarget.value); setField((f) => ({ ...randomField(f.seed, count, { kinds, root, scale: f.scale, coupling: f.coupling, reach: f.reach, drift: f.drift }), frozen: f.frozen })); }}>
                {PITCH_NAMES.map((p, i) => <option key={p} value={i}>{p}</option>)}
              </select>
            </label>
            <label className="daw-field">
              <span>{t("Scale")}</span>
              <select aria-label={t("Field scale")} value={field.scale} onChange={(e) => { const scale = e.currentTarget.value; setField((f) => ({ ...randomField(f.seed, count, { kinds, root: f.root, scale, coupling: f.coupling, reach: f.reach, drift: f.drift }), frozen: f.frozen })); }}>
                {SCALES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          </div>
          <label className="daw-field">
            <span>{t("Grains play")}</span>
            <select aria-label={t("Grain sample")} value={sampleId} onChange={(e) => setSampleId(e.currentTarget.value)}>
              <option value="">{t("No sample (grain nodes become pads)")}</option>
              {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <div className="field-row">
            <label className="daw-field">
              <span>{t("Length")}</span>
              <select aria-label={t("Field length")} value={seconds} onChange={(e) => setSeconds(Number(e.currentTarget.value))}>
                {[4, 8, 12, 20, 30, 60].map((s) => <option key={s} value={s}>{s} s</option>)}
              </select>
            </label>
            <button type="button" className="daw-button" disabled={working} onClick={() => void preview()}>
              {working ? t("Rendering…") : t("Preview")}
            </button>
            <button type="button" className="daw-button" onClick={() => { setStarted(null); setTime(0); api.audition(null, api.rate); }}>
              {t("Stop")}
            </button>
            <button type="button" className="daw-button daw-primary" disabled={working || api.busy} onClick={() => void record()}>
              {t("Add to timeline")}
            </button>
          </div>
          {error && <p className="daw-error" role="alert">{error}</p>}
        </div>
      </div>
      <p className="daw-hint">{t("Each node is a sound. Nodes closer than their reach bend each other's pitch and level, and drift slowly unless frozen. Drag a node to move it, click it to switch it off. Add to timeline records the field onto a new track at the playhead.")}</p>
    </section>
  );
}
