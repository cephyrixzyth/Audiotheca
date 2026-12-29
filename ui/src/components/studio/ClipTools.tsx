/** Clip envelope, warp marker and script editors for the clip inspector. */
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { beatSecondsAt, editClip, formatClock, snapToGrid, sourceOf } from "../../studio/model";
import type { Clip, Session } from "../../studio/model";
import { CURVE_SHAPES, MAX_ENV, detectTransients, envelopeAt, sortPoints, toRoot, warpAnchors, warpForward } from "../../studio/shape";
import type { CurveShape, EnvPoint, Warp, WarpMarker } from "../../studio/shape";
import { waveformPeaks } from "../../studio/waveform";
import { MAX_SCRIPT, SCRIPT_EXAMPLES, SCRIPT_FUNCTIONS, SCRIPT_VARIABLES, ScriptError, compileScript } from "../../studio/clipScript";
import { Button } from "../../ui";

import { t } from "../../i18n";
const W = 1000;
const H = 100;

type EditApi = {
  session: Session;
  preview: (next: Session, label: string) => void;
  commit: () => void;
  change: (next: Session, label: string) => void;
};

const dbText = (v: number) => (v <= 0.0001 ? "-∞ dB" : (20 * Math.log10(v) > 0 ? "+" : "") + (20 * Math.log10(v)).toFixed(1) + " dB");

/** Draws peaks of [from, to) seconds of a buffer into a canvas. */
function Peaks({ buffer, from, to, color, className }: { buffer?: AudioBuffer; from: number; to: number; color: string; className: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current,
      ctx = canvas?.getContext("2d");
    if (!buffer || !canvas || !ctx) return;
    const draw = () => {
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * devicePixelRatio));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * devicePixelRatio));
      const { width, height } = canvas;
      const peaks = waveformPeaks(buffer, 2000);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.5;
      for (let x = 0; x < width; x++) {
        const t = from + ((x + 0.5) / width) * (to - from);
        const i = Math.floor((t / buffer.duration) * peaks.length);
        const y = Math.max(0.5, (peaks[i] ?? 0) * height * 0.46);
        ctx.fillRect(x, height / 2 - y, 1, y * 2);
      }
    };
    draw();
    const obs = new ResizeObserver(draw);
    obs.observe(canvas);
    return () => obs.disconnect();
  }, [buffer, from, to, color]);
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}

/**
 * Volume envelope over the clip. Click to add a point, drag to move it,
 * Alt-click or Delete to remove it; each point sets the curve to the next.
 */
export function EnvelopeEditor({ api, clip, buffer, color }: { api: EditApi; clip: Clip; buffer?: AudioBuffer; color: string }) {
  const s = api.session;
  const points = clip.envelope ?? [];
  const [picked, setPicked] = useState(-1);
  const drag = useRef<{ index: number; box: DOMRect } | null>(null);
  const a = clip.offset,
    b = clip.offset + clip.length;
  const toX = (t: number) => ((t - a) / (b - a)) * W;
  const toY = (v: number) => H - (v / MAX_ENV) * H;
  const write = (next: EnvPoint[], label: string, live = false) => {
    const sorted = sortPoints(next);
    const patched = editClip(s, clip.id, { envelope: sorted.length ? sorted : undefined });
    if (live) api.preview(patched, label);
    else api.change(patched, label);
  };
  const at = (e: { clientX: number; clientY: number }, box: DOMRect) => ({
    time: a + Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * (b - a),
    value: Math.round(Math.min(MAX_ENV, Math.max(0, (1 - (e.clientY - box.top) / box.height) * MAX_ENV)) * 1000) / 1000,
  });
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    const hit = (e.target as Element).getAttribute("data-point");
    if (hit !== null) {
      const index = Number(hit);
      if (e.altKey) {
        write(points.filter((_, i) => i !== index), "Remove envelope point");
        setPicked(-1);
        return;
      }
      setPicked(index);
      drag.current = { index, box };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    const p = at(e, box);
    const next = sortPoints([...points, { ...p }]);
    const index = next.findIndex((x) => x.time === p.time && x.value === p.value);
    write(next, "Add envelope point");
    setPicked(index);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const p = at(e, d.box);
    const lo = d.index > 0 ? points[d.index - 1].time + 0.001 : -Infinity;
    const hi = d.index < points.length - 1 ? points[d.index + 1].time - 0.001 : Infinity;
    const next = points.map((x, i) => (i === d.index ? { ...x, time: Math.min(hi, Math.max(lo, p.time)), value: p.value } : x));
    api.preview(editClip(s, clip.id, { envelope: next }), "Move envelope point");
  };
  const up = () => {
    if (drag.current) api.commit();
    drag.current = null;
  };
  const key = (e: ReactKeyboardEvent, index: number) => {
    const p = points[index];
    const step = e.shiftKey ? 0.2 : 0.05;
    let next: EnvPoint | null = null;
    if (e.key === "ArrowUp") next = { ...p, value: Math.min(MAX_ENV, p.value + step) };
    else if (e.key === "ArrowDown") next = { ...p, value: Math.max(0, p.value - step) };
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      // The first and last points stay inside the clip's window, where they can still be seen and picked.
      const lo = index > 0 ? points[index - 1].time + 0.001 : a;
      const hi = index < points.length - 1 ? points[index + 1].time - 0.001 : b;
      const dt = ((b - a) / 100) * (e.key === "ArrowLeft" ? -1 : 1);
      next = { ...p, time: Math.min(hi, Math.max(lo, p.time + dt)) };
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      write(points.filter((_, i) => i !== index), "Remove envelope point");
      setPicked(-1);
      return;
    }
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    write(points.map((x, i) => (i === index ? next! : x)), "Move envelope point");
  };
  // The line, sampled so curves show their shape.
  const steps = 240;
  const path = Array.from({ length: steps + 1 }, (_, i) => {
    const t = a + ((b - a) * i) / steps;
    return `${i ? "L" : "M"}${toX(t).toFixed(1)},${toY(envelopeAt(points, t)).toFixed(1)}`;
  }).join("");
  const sel = points[picked];
  return (
    <details className="daw-envelope" open={points.length > 0 || undefined}>
      <summary>{t("Volume envelope")}{points.length ? ` · ${points.length} points` : ""}</summary>
      <div
        className="daw-envelope-box"
        role="group"
        aria-label={`Volume envelope for ${clip.name}, ${points.length} points`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        {buffer && <Peaks buffer={buffer} from={a} to={b} color={color} className="daw-envelope-wave" />}
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <line x1={0} x2={W} y1={toY(1)} y2={toY(1)} className="daw-envelope-unity" />
          <path d={path} className="daw-envelope-line" vectorEffect="non-scaling-stroke" />
        </svg>
          {points.map((p, i) =>
            p.time >= a - 1e-9 && p.time <= b + 1e-9 ? (
              <i
                key={i}
                data-point={i}
                style={{ left: (toX(p.time) / W) * 100 + "%", top: (toY(p.value) / H) * 100 + "%" }}
                className={"daw-envelope-point" + (i === picked ? " is-picked" : "")}
                tabIndex={0}
                role="slider"
                aria-label={`Envelope point ${i + 1}`}
                aria-valuemin={0}
                aria-valuemax={MAX_ENV}
                aria-valuenow={p.value}
                aria-valuetext={`${dbText(p.value)} at ${formatClock(clip.start + p.time - a)}`}
                onFocus={() => setPicked(i)}
                onKeyDown={(e) => key(e, i)}
              />
            ) : null,
          )}
      </div>
      <div className="daw-envelope-tools">
        {sel ? (
          <>
            <small>
              {t("Point")}{" "}{picked + 1}: {dbText(sel.value)}
            </small>
            <label className="daw-field">
              <span>{t("Curve to next point")}</span>
              <select
                aria-label={t("Envelope curve")}
                value={sel.curve ?? "linear"}
                onChange={(e) =>
                  write(
                    points.map((x, i) => (i === picked ? { ...x, curve: e.target.value === "linear" ? undefined : (e.target.value as CurveShape) } : x)),
                    "Envelope curve",
                  )
                }
              >
                {CURVE_SHAPES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <small className="daw-hint">{t("Click to add a point. Drag points to shape the volume; Alt-click removes one. The middle line is unity gain.")}</small>
        )}
        {points.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => write([], "Clear envelope")}>
            {t("Clear envelope")}
          </Button>
        )}
      </div>
    </details>
  );
}

/* ---------------- Warp markers ---------------- */

export type WarpApi = EditApi & {
  bank: Map<string, AudioBuffer>;
  busy: boolean;
  /** Renders the clip's window [start, end) of its original with markers, or goes back to the original when `warp` is null. */
  warp: (warp: Warp | null) => void;
};

/**
 * Warp markers pin moments of the original audio to new places in time. The
 * top row is the original; drag a marker's lower handle to move where that
 * moment lands, then Apply renders the stretched audio.
 */
export function WarpEditor({ api, clip, color }: { api: WarpApi; clip: Clip; color: string }) {
  const s = api.session;
  const source = sourceOf(s, clip.sourceId);
  const root = (source?.origin && sourceOf(s, source.origin.from)) || source;
  const buffer = root ? api.bank.get(root.id) : undefined;
  // The window of the original that the clip plays, and the markers inside it in clip time.
  const winStart = source ? toRoot(source, clip.offset) : 0;
  const winEnd = source ? toRoot(source, clip.offset + clip.length) : clip.length;
  const saved = (): WarpMarker[] => {
    const w = source?.origin?.warp;
    if (!w) return [];
    return w.markers.filter((m) => m.src > winStart && m.src < winEnd).map((m) => ({ src: m.src, at: m.at - clip.offset }));
  };
  const key = clip.id + ":" + clip.sourceId + ":" + clip.offset.toFixed(4);
  const [shown, setShown] = useState(key);
  const [markers, setMarkers] = useState<WarpMarker[]>(saved);
  const [snap, setSnap] = useState(true);
  const drag = useRef<{ index: number; box: DOMRect } | null>(null);
  if (shown !== key) {
    setShown(key);
    setMarkers(saved());
  }
  if (!source || !root) return null;
  const draft: Warp = { start: winStart, end: winEnd, markers };
  const anchors = warpAnchors(draft);
  const length = anchors[anchors.length - 1].at;
  const total = Math.max(winEnd - winStart, length, 0.01);
  const x = (seconds: number) => (seconds / total) * W;
  const beat = beatSecondsAt(s, clip.start);
  const onBeat = (at: number) => snapToGrid(s, clip.start + at, "beat") - clip.start;
  const snapAt = (at: number) => (snap ? onBeat(at) : at);
  const place = (list: WarpMarker[], index: number, at: number) => {
    const sorted = [...list].sort((p, q) => p.src - q.src);
    const lo = index > 0 ? sorted[index - 1].at + 0.01 : 0.01;
    const hi = index < sorted.length - 1 ? sorted[index + 1].at - 0.01 : Infinity;
    return sorted.map((m, i) => (i === index ? { ...m, at: Math.min(hi, Math.max(lo, at)) } : m));
  };
  const add = (src: number) => {
    if (src <= winStart + 0.01 || src >= winEnd - 0.01 || markers.some((m) => Math.abs(m.src - src) < 0.01)) return;
    setMarkers([...markers, { src, at: warpForward(draft, src) }].sort((p, q) => p.src - q.src));
  };
  const source0 = source.origin?.warp ? saved() : [];
  const dirty = JSON.stringify(markers) !== JSON.stringify(source0);
  const quantize = () => {
    const out: WarpMarker[] = [];
    for (const m of [...markers].sort((p, q) => p.src - q.src)) {
      const at = onBeat(m.at);
      if (at > (out.at(-1)?.at ?? 0) + 0.01) out.push({ ...m, at });
    }
    setMarkers(out);
  };
  const transients = () => {
    const data = buffer?.getChannelData(0);
    if (!data || !buffer) return;
    const found = detectTransients(data, buffer.sampleRate, winStart, winEnd, Math.max(0.08, beat / 2)).filter((t) => t > winStart + 0.02 && t < winEnd - 0.02);
    const next = [...markers];
    for (const t of found) if (!next.some((m) => Math.abs(m.src - t) < 0.02)) next.push({ src: t, at: warpForward(draft, t) });
    setMarkers(next.sort((p, q) => p.src - q.src));
  };
  return (
    <details className="daw-warp" open={!!source.origin?.warp || undefined}>
      <summary>{t("Warp markers")}{markers.length ? ` · ${markers.length}` : ""}</summary>
      <div
        className="daw-warp-box"
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const at = snapAt(((e.clientX - d.box.left) / d.box.width) * total);
          setMarkers((list) => place(list, d.index, at));
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <div
          className="daw-warp-original"
          title={t("Click to add a warp marker here")}
          onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            add(winStart + ((e.clientX - r.left) / r.width) * total);
          }}
        >
          <Peaks buffer={buffer} from={winStart} to={winStart + total} color={color} className="daw-warp-wave" />
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" className="daw-warp-lines">
          {markers.map((m, i) => (
            <line key={i} x1={x(m.src - winStart)} y1={0} x2={x(m.at)} y2={H} vectorEffect="non-scaling-stroke" />
          ))}
          <line x1={x(winEnd - winStart)} y1={0} x2={x(length)} y2={H} className="is-end" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="daw-warp-row">
          {markers.map((m, i) => (
            <i
              key={i}
              className="daw-warp-handle"
              style={{ left: (m.at / total) * 100 + "%" }}
              role="slider"
              tabIndex={0}
              aria-label={`Warp marker ${i + 1}`}
              aria-valuemin={0}
              aria-valuemax={Math.round(total * 1000) / 1000}
              aria-valuenow={Math.round(m.at * 1000) / 1000}
              aria-valuetext={`${formatClock(m.src - winStart)} of the original plays at ${formatClock(m.at)}`}
              onPointerDown={(e) => {
                e.stopPropagation();
                if (e.altKey) {
                  setMarkers(markers.filter((_, k) => k !== i));
                  return;
                }
                const box = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
                drag.current = { index: i, box };
                (e.currentTarget.parentElement?.parentElement as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
              }}
              onKeyDown={(e) => {
                if (e.key === "Delete" || e.key === "Backspace") {
                  e.preventDefault();
                  setMarkers(markers.filter((_, k) => k !== i));
                  return;
                }
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                e.preventDefault();
                e.stopPropagation();
                const dir = e.key === "ArrowLeft" ? -1 : 1;
                const at = snap ? onBeat(m.at + dir * beatSecondsAt(s, clip.start + m.at)) : m.at + dir * 0.01;
                setMarkers(place(markers, i, at));
              }}
            />
          ))}
        </div>
      </div>
      <label className="daw-check">
        <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
        {t("Snap markers to beats")}
      </label>
      <div className="studio-switches">
        <Button size="sm" disabled={!buffer} onClick={transients} title={t("Add a marker at each attack in the audio")}>
          {t("Detect transients")}
        </Button>
        <Button size="sm" disabled={!markers.length} onClick={quantize} title={t("Move every marker to the nearest beat")}>
          {t("Quantize to beats")}
        </Button>
        <Button size="sm" variant="ghost" disabled={!markers.length} onClick={() => setMarkers([])}>
          {t("Clear markers")}
        </Button>
      </div>
      <div className="studio-switches">
        <Button size="sm" variant="primary" disabled={!dirty || !markers.length || api.busy} onClick={() => api.warp(draft)}>
          {t("Apply warp")}
        </Button>
        <Button size="sm" variant="ghost" disabled={!source.origin?.warp || api.busy} onClick={() => api.warp(null)}>
          {t("Remove warp")}
        </Button>
      </div>
      <p className="daw-hint">
        {t("Click the waveform to pin a moment of the original, then drag the handle below it to where it should land (arrow keys move by a beat). Apply renders the stretched audio; the original is kept.")}
      </p>
    </details>
  );
}

/* ---------------- Clip scripts ---------------- */

/**
 * Write a short script that reshapes the clip's audio sample by sample, then
 * run it. The result is new audio, so the original stays and the script can
 * be removed again.
 */
export function ScriptEditor({ api, clip }: { api: EditApi & { busy: boolean; script: (name: string, code: string | null) => Promise<string> }; clip: Clip }) {
  const source = sourceOf(api.session, clip.sourceId);
  const applied = source?.script;
  const [code, setCode] = useState(applied?.code ?? SCRIPT_EXAMPLES[0].code);
  const [name, setName] = useState(applied?.name ?? SCRIPT_EXAMPLES[0].name);
  const [problem, setProblem] = useState("");
  const key = clip.id + ":" + clip.sourceId;
  const [shown, setShown] = useState(key);
  if (shown !== key) {
    setShown(key);
    if (applied) {
      setCode(applied.code);
      setName(applied.name);
    }
    setProblem("");
  }
  // The clip shown now, so an error that arrives after another clip was picked is not shown on that one.
  const keyNow = useRef(key);
  keyNow.current = key;
  // Catch mistakes while typing, before anything runs.
  const check = (text: string) => {
    try {
      compileScript(text, { len: source?.duration ?? 1, rate: 48000, beat: beatSecondsAt(api.session, clip.start) });
      return "";
    } catch (e) {
      return e instanceof ScriptError ? e.message : String(e);
    }
  };
  const mistake = check(code);
  const run = async () => {
    setProblem("");
    const err = await api.script(name.trim() || "Script", code);
    if (keyNow.current === key) setProblem(err);
  };
  return (
    <details className="daw-script" open={!!applied || undefined}>
      <summary>{t("Clip script")}{applied ? ": " + applied.name : ""}</summary>
      <label className="daw-field">
        <span>{t("Example")}</span>
        <select
          aria-label={t("Script example")}
          value=""
          onChange={(e) => {
            const ex = SCRIPT_EXAMPLES.find((x) => x.name === e.target.value);
            if (!ex) return;
            setCode(ex.code);
            setName(ex.name);
            setProblem("");
          }}
        >
          <option value="">{t("Start from an example…")}</option>
          {SCRIPT_EXAMPLES.map((x) => (
            <option key={x.name} value={x.name}>
              {x.name}
            </option>
          ))}
        </select>
      </label>
      <label className="daw-field">
        <span>{t("Name")}</span>
        <input aria-label={t("Script name")} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      </label>
      <textarea
        aria-label={t("Script")}
        className="daw-script-code"
        spellCheck={false}
        rows={Math.min(12, Math.max(4, code.split("\n").length + 1))}
        maxLength={MAX_SCRIPT}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !mistake && !api.busy) void run();
        }}
      />
      {(mistake || problem) && (
        <p className="daw-script-error" role="alert">
          {mistake || problem}
        </p>
      )}
      <div className="studio-switches">
        <Button size="sm" disabled={!!mistake || api.busy} onClick={() => void run()} title={t("Render the script over this clip's audio (Ctrl+Enter)")}>
          {t("Run script")}
        </Button>
        <Button size="sm" variant="ghost" disabled={!applied || api.busy} onClick={() => void api.script("", null)} title={t("Go back to the audio before the script")}>
          {t("Remove script")}
        </Button>
      </div>
      <details className="daw-script-help">
        <summary>{t("How scripts work")}</summary>
        <p>
          {t("Each line is")}{" "}<code>{t("name = expression")}</code>{t(". The last line gives every output sample. Variables keep their value from one sample to the next. A line setting")}{" "}<code>length</code>{" "}{t("sets the output length in seconds. Lines starting with")}{" "}<code>#</code>{" "}{t("are notes.")}
        </p>
        <dl>
          {SCRIPT_VARIABLES.map(([k, v]) => (
            <div key={k}>
              <dt>
                <code>{k}</code>
              </dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <p>
          {t("Functions:")}{" "}<code>{SCRIPT_FUNCTIONS}</code>. <code>{t("input(seconds)")}</code>{" "}{t("reads this channel at any moment, which is how stutters, reverses and speed changes work. Scripts can only do arithmetic on the audio.")}
        </p>
      </details>
    </details>
  );
}
