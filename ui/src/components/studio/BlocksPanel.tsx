/**
 * Timeline blocks: effects that run over the tracks above them for a stretch
 * of time, automation that moves one control on several tracks at once, and
 * sends placed in time. Each block shows a live trace of what it outputs.
 */
import { useEffect, useRef, useState } from "react";
import { EFFECTS, EFFECT_TYPES, PRESETS, clampParam, defaultEffect } from "../../studio/effects";
import type { EffectType } from "../../studio/effects";
import { blockParamRange, blockTracks, emptyBlocks } from "../../studio/blocks";
import { bakeBlocked, bakeState, unbake } from "../../studio/bake";
import type { AutomationBlock, BlockScope, FxBlock, SendBlock, TimelineBlocks } from "../../studio/blocks";
import type { Session } from "../../studio/model";
import type { StudioTapSource } from "../../studio/engine";

import { t as tl } from "../../i18n";
export type BlocksApi = {
  session: Session;
  cursor: number;
  change: (next: Session, label: string) => void;
  newId: () => string;
  tap?: (source: StudioTapSource, target: AudioNode) => () => void;
  audioContext?: BaseAudioContext;
  /** Renders an effect block to audio that plays in its place. */
  bake?: (blockId: string) => void;
};

type Kind = "fx" | "automation" | "sends";
type AnyBlock = FxBlock | AutomationBlock | SendBlock;

const SHAPES = { ramp: "Ramp", fall: "Fall", swell: "Rise and fall", dip: "Dip", steps: "Steps (4)", wobble: "Wobble" } as const;
type Shape = keyof typeof SHAPES;

/** Points for a block's automation between two values. */
export function shapePoints(shape: Shape, start: number, end: number, low: number, high: number): { time: number; value: number }[] {
  const len = end - start;
  const at = (f: number, v: number) => ({ time: start + len * f, value: low + (high - low) * v });
  switch (shape) {
    case "ramp":
      return [at(0, 0), at(1, 1)];
    case "fall":
      return [at(0, 1), at(1, 0)];
    case "swell":
      return [at(0, 0), at(0.5, 1), at(1, 0)];
    case "dip":
      return [at(0, 1), at(0.5, 0), at(1, 1)];
    case "steps":
      return [0, 1, 2, 3].flatMap((i) => [at(i / 4, i / 3), at((i + 1) / 4 - 0.001, i / 3)]);
    case "wobble":
      return Array.from({ length: 17 }, (_, i) => at(i / 16, i % 2 ? 1 : 0));
  }
}

function scopeLabel(s: Session, b: BlockScope) {
  const names = blockTracks(s, b).map((t) => t.name);
  if (b.scope === "above") return names.length ? `${names[0]} … ${names[names.length - 1]} (${names.length})` : "no tracks";
  return names.join(", ") || "no tracks";
}

export function BlocksPanel({ api }: { api: BlocksApi }) {
  const s = api.session;
  const blocks = s.blocks ?? emptyBlocks();
  const [open, setOpen] = useState("");
  const [addType, setAddType] = useState<EffectType>("filter");
  const set = (next: TimelineBlocks, label: string) => api.change({ ...s, blocks: next }, label);
  const patch = <K extends Kind>(kind: K, id: string, p: Partial<TimelineBlocks[K][number]>, label: string) =>
    set({ ...blocks, [kind]: (blocks[kind] as AnyBlock[]).map((b) => (b.id === id ? { ...b, ...p } : b)) }, label);
  const remove = (kind: Kind, id: string) => set({ ...blocks, [kind]: (blocks[kind] as AnyBlock[]).filter((b) => b.id !== id) }, "Delete block");
  const tracks = s.tracks;
  const under = tracks.find((t) => t.kind !== "bus")?.id ?? tracks[0]?.id;
  const span = () => {
    const beat = 60 / s.tempo;
    const loop = s.loop.enabled && s.loop.end > s.loop.start ? s.loop : null;
    return loop ? { start: loop.start, end: loop.end } : { start: api.cursor, end: api.cursor + beat * 8 };
  };
  const add = (kind: Kind) => {
    if (!under) return;
    const id = api.newId();
    const base = { id, scope: "above" as const, under: tracks[tracks.length - 1].id, ...span() };
    if (kind === "fx") set({ ...blocks, fx: [...blocks.fx, { ...base, effect: defaultEffect(addType, api.newId()) }] }, "Add effect block");
    if (kind === "automation")
      set({ ...blocks, automation: [...blocks.automation, { ...base, param: "volume", points: shapePoints("swell", base.start, base.end, 0, 1) }] }, "Add automation block");
    if (kind === "sends") {
      const bus = tracks.find((t) => t.kind === "bus");
      if (!bus) return;
      set({ ...blocks, sends: [...blocks.sends, { ...base, scope: "tracks", under: undefined, tracks: [under], target: bus.id, level: 0.8, pre: false, offset: 0.25 }] }, "Add send block");
    }
    setOpen(id);
  };
  const busses = tracks.filter((t) => t.kind === "bus");
  return (
    <section className="daw-blocks" aria-label={tl("Timeline blocks")}>
      <header className="daw-fx-row">
        <select aria-label={tl("Effect for a new block")} value={addType} onChange={(e) => setAddType(e.target.value as EffectType)}>
          {EFFECT_TYPES.map((t) => (
            <option key={t} value={t}>
              {EFFECTS[t].label}
            </option>
          ))}
        </select>
        <button type="button" className="daw-mini" disabled={!tracks.length} onClick={() => add("fx")}>
          {tl("Add effect block")}
        </button>
        <button type="button" className="daw-mini" disabled={!tracks.length} onClick={() => add("automation")}>
          {tl("Add automation block")}
        </button>
        <button type="button" className="daw-mini" disabled={!busses.length || !under} title={busses.length ? "" : tl("Add a bus to send to")} onClick={() => add("sends")}>
          {tl("Add send block")}
        </button>
        <small>{tl("New blocks cover the loop, or eight beats from the playhead.")}</small>
      </header>
      {!blocks.fx.length && !blocks.automation.length && !blocks.sends.length && (
        <p className="daw-empty">{tl("No blocks yet. An effect block processes every track above it for its span; an automation block moves one control on several tracks; a send block routes audio between tracks in time.")}</p>
      )}
      <ul className="daw-block-list">
        {blocks.fx.map((b) => (
          <li key={b.id} className="daw-block" data-kind="fx">
            <TimelineBlockTitle api={api} block={b} open={open === b.id} toggle={() => setOpen(open === b.id ? "" : b.id)} title={b.name || EFFECTS[b.effect.type].label} remove={() => remove("fx", b.id)} />
            <Trace api={api} source={lowest(s, b) ? { track: lowest(s, b)!, point: "fx", fx: b.id + "@" + lowest(s, b)! } : null} />
            <BakeRow api={api} block={b} />
            {open === b.id && (
              <div className="daw-block-body">
                <SpanScope api={api} block={b} onChange={(p, label) => patch("fx", b.id, p, label)} />
                <label className="daw-param">
                  <span>{tl("Effect")}</span>
                  <select aria-label={tl("Swap effect")} value={b.effect.type} onChange={(e) => patch("fx", b.id, { effect: defaultEffect(e.target.value as EffectType, b.effect.id) }, "Swap block effect")}>
                    {EFFECT_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {EFFECTS[t].label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="daw-param">
                  <span>{tl("Preset")}</span>
                  <select aria-label={tl("Block preset")} value="" onChange={(e) => {
                    const preset = PRESETS[b.effect.type][Number(e.target.value)];
                    if (!preset) return;
                    const params = { ...b.effect.params };
                    for (const [k, v] of Object.entries(preset.params)) params[k] = clampParam(b.effect.type, k, v);
                    patch("fx", b.id, { effect: { ...b.effect, params } }, "Load block preset");
                  }}>
                    <option value="">{tl("Presets…")}</option>
                    {PRESETS[b.effect.type].map((p, i) => (
                      <option key={i} value={i}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                {EFFECTS[b.effect.type].params.map((spec) => (
                  <label key={spec.key} className="daw-param">
                    <span>{spec.label}</span>
                    <input type="range" aria-label={"Block " + spec.label} min={spec.min} max={spec.max} step={spec.step} value={b.effect.params[spec.key] ?? spec.value}
                      onChange={(e) => patch("fx", b.id, { effect: { ...b.effect, params: { ...b.effect.params, [spec.key]: clampParam(b.effect.type, spec.key, e.target.valueAsNumber) } } }, "Block setting")} />
                    <output>{(b.effect.params[spec.key] ?? spec.value).toFixed(spec.step < 1 ? 2 : 0)} {spec.unit}</output>
                  </label>
                ))}
                {EFFECTS[b.effect.type].params.some((p) => p.key === "mix") && (
                  <label className="daw-param">
                    <span>{tl("Mix curve")}</span>
                    <select aria-label={tl("Mix curve")} value="" onChange={(e) => {
                      const v = e.target.value as Shape | "none";
                      patch("fx", b.id, { mix: v === "none" ? undefined : shapePoints(v, b.start, b.end, 0, 1) }, "Block mix curve");
                    }}>
                      <option value="">{b.mix?.length ? tl("Curve set") : tl("Flat (uses Mix)")}</option>
                      <option value="none">{tl("Flat (uses Mix)")}</option>
                      {Object.entries(SHAPES).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
          </li>
        ))}
        {blocks.automation.map((b) => {
          const options = blockParams(s, b);
          const range = blockParamRange(b.param);
          return (
            <li key={b.id} className="daw-block" data-kind="automation">
              <TimelineBlockTitle api={api} block={b} open={open === b.id} toggle={() => setOpen(open === b.id ? "" : b.id)} title={b.name || "Moves " + (options.find((o) => o.param === b.param)?.label ?? b.param)} remove={() => remove("automation", b.id)} />
              <Curve block={b} />
              {open === b.id && (
                <div className="daw-block-body">
                  <SpanScope api={api} block={b} onChange={(p, label) => {
                    // Moving the span carries the curve along with it.
                    const start = p.start ?? b.start, end = p.end ?? b.end;
                    const points = b.points.map((x) => ({ time: start + ((x.time - b.start) / (b.end - b.start)) * (end - start), value: x.value }));
                    patch("automation", b.id, { ...p, points }, label);
                  }} />
                  <label className="daw-param">
                    <span>{tl("Control")}</span>
                    <select aria-label={tl("Automated control")} value={b.param} onChange={(e) => {
                      const r = blockParamRange(e.target.value);
                      patch("automation", b.id, { param: e.target.value, points: shapePoints("swell", b.start, b.end, r.min, r.max) }, "Block control");
                    }}>
                      {options.map((o) => (
                        <option key={o.param} value={o.param}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="daw-param">
                    <span>{tl("Shape")}</span>
                    <select aria-label={tl("Automation shape")} value="" onChange={(e) => patch("automation", b.id, { points: shapePoints(e.target.value as Shape, b.start, b.end, range.min, range.max) }, "Block shape")}>
                      <option value="">{tl("Pick a shape…")}</option>
                      {Object.entries(SHAPES).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="daw-check">
                    <input type="checkbox" checked={!!b.reverse} onChange={(e) => patch("automation", b.id, { reverse: e.target.checked || undefined }, "Reverse block")} />
                    {tl("Reverse")}
                  </label>
                </div>
              )}
            </li>
          );
        })}
        {blocks.sends.map((b) => (
          <li key={b.id} className="daw-block" data-kind="send">
            <TimelineBlockTitle api={api} block={b} open={open === b.id} toggle={() => setOpen(open === b.id ? "" : b.id)}
              title={b.name || `Send to ${tracks.find((t) => t.id === b.target)?.name ?? "bus"} ${b.offset > 0 ? `+${b.offset.toFixed(2)} s` : b.offset < 0 ? `${b.offset.toFixed(2)} s, reversed` : ""}`}
              remove={() => remove("sends", b.id)} />
            <Trace api={api} source={{ track: b.target, point: "post" }} />
            {open === b.id && (
              <div className="daw-block-body">
                <SpanScope api={api} block={b} onChange={(p, label) => patch("sends", b.id, p, label)} />
                <label className="daw-param">
                  <span>{tl("Receive on")}</span>
                  <select aria-label={tl("Receive bus")} value={b.target} onChange={(e) => patch("sends", b.id, { target: e.target.value }, "Send block target")}>
                    {busses.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="daw-param">
                  <span>{tl("Amount")}</span>
                  <input type="range" aria-label={tl("Send amount")} min={0} max={1.5} step={0.01} value={b.level} onChange={(e) => patch("sends", b.id, { level: e.target.valueAsNumber }, "Send block amount")} />
                  <output>{Math.round(b.level * 100)}%</output>
                </label>
                <label className="daw-param">
                  <span>{tl("Receive offset")}</span>
                  <input type="range" aria-label={tl("Receive offset")} min={-2} max={4} step={0.01} value={b.offset} onChange={(e) => patch("sends", b.id, { offset: e.target.valueAsNumber }, "Send block offset")} />
                  <output>{b.offset > 0 ? `${b.offset.toFixed(2)} s later` : b.offset < 0 ? `${(-b.offset).toFixed(2)} s earlier (reversed)` : tl("same time")}</output>
                </label>
                <label className="daw-check">
                  <input type="checkbox" checked={b.pre} onChange={(e) => patch("sends", b.id, { pre: e.target.checked }, "Send block pre-fader")} />
                  {tl("Before the fader")}
                </label>
                <small>{tl("Send a bus into itself with an offset to make a feedback echo; Amount sets the repeats.")}</small>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function lowest(s: Session, b: BlockScope) {
  const t = blockTracks(s, b);
  return t.length ? t[t.length - 1].id : null;
}

function blockParams(s: Session, b: AutomationBlock) {
  const out = [
    { param: "volume", label: "Volume" },
    { param: "pan", label: "Pan" },
    { param: "mute", label: "Mute" },
  ];
  const seen = new Set<string>();
  for (const t of blockTracks(s, b))
    for (const e of t.inserts)
      for (const spec of EFFECTS[e.type].params) {
        const param = `fx:${e.type}:${spec.key}`;
        if (spec.automatable === false || seen.has(param)) continue;
        seen.add(param);
        out.push({ param, label: `${EFFECTS[e.type].label} · ${spec.label}` });
      }
  if (!out.some((o) => o.param === b.param)) out.push({ param: b.param, label: b.param });
  return out;
}

function TimelineBlockTitle({ api, block, open, toggle, title, remove }: { api: BlocksApi; block: AnyBlock; open: boolean; toggle: () => void; title: string; remove: () => void }) {
  return (
    <div className="daw-block-head">
      <button type="button" className="daw-mini" aria-expanded={open} onClick={toggle}>
        {open ? "▾" : "▸"} {title}
      </button>
      <small>
        {block.start.toFixed(2)}–{block.end.toFixed(2)} s · {scopeLabel(api.session, block)}
      </small>
      <button type="button" className="daw-mini" aria-label={"Delete " + title} onClick={remove}>
        ×
      </button>
    </div>
  );
}

function BakeRow({ api, block }: { api: BlocksApi; block: FxBlock }) {
  const s = api.session;
  const state = bakeState(s, block);
  const blocked = bakeBlocked(s, block);
  if (!api.bake) return null;
  return (
    <div className="daw-fx-row daw-block-bake" data-state={state}>
      <span>{state === "baked" ? tl("Baked: plays as audio") : state === "stale" ? tl("Bake out of date: running live") : tl("Running live")}</span>
      <button type="button" className="daw-mini" disabled={!!blocked} title={blocked ?? tl("Render this block to audio so its effect stops using processing")} onClick={() => api.bake!(block.id)}>
        {state === "none" ? tl("Bake") : tl("Bake again")}
      </button>
      {state !== "none" && (
        <button type="button" className="daw-mini" onClick={() => api.change(unbake(s, block.id), "Unbake block")}>
          {tl("Unbake")}
        </button>
      )}
    </div>
  );
}

function SpanScope({ api, block, onChange }: { api: BlocksApi; block: AnyBlock; onChange: (p: Partial<BlockScope & { start: number; end: number; name?: string }>, label: string) => void }) {
  const s = api.session;
  return (
    <>
      <label className="daw-param">
        <span>{tl("Name")}</span>
        <input type="text" aria-label={tl("Block name")} maxLength={100} value={block.name ?? ""} onChange={(e) => onChange({ name: e.target.value || undefined }, "Rename block")} />
      </label>
      <span className="daw-fx-row">
        <label>
          {tl("Start")}{" "}
          <input type="number" aria-label={tl("Block start")} min={0} step={0.01} value={+block.start.toFixed(3)} onChange={(e) => onChange({ start: Math.max(0, Math.min(block.end - 0.01, e.target.valueAsNumber || 0)) }, "Move block")} />
        </label>
        <label>
          {tl("End")}{" "}
          <input type="number" aria-label={tl("Block end")} min={0} step={0.01} value={+block.end.toFixed(3)} onChange={(e) => onChange({ end: Math.max(block.start + 0.01, e.target.valueAsNumber || 0) }, "Move block")} />
        </label>
        <button type="button" className="daw-mini" onClick={() => onChange({ start: api.cursor, end: api.cursor + (block.end - block.start) }, "Move block")}>
          {tl("Move to playhead")}
        </button>
      </span>
      <label className="daw-param">
        <span>{tl("Acts on")}</span>
        <select aria-label={tl("Block reach")} value={block.scope === "above" ? "above:" + block.under : "tracks"}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "tracks") onChange({ scope: "tracks", tracks: blockTracks(s, block).map((t) => t.id), under: undefined }, "Block tracks");
            else onChange({ scope: "above", under: v.slice(6), tracks: undefined }, "Block tracks");
          }}>
          {s.tracks.map((t) => (
            <option key={t.id} value={"above:" + t.id}>
              {t.name}{" "}{tl("and every track above")}
            </option>
          ))}
          <option value="tracks">{tl("Chosen tracks…")}</option>
        </select>
      </label>
      {block.scope === "tracks" && (
        <fieldset className="daw-block-tracks">
          <legend>{tl("Tracks")}</legend>
          {s.tracks.map((t) => (
            <label key={t.id} className="daw-check">
              <input type="checkbox" checked={!!block.tracks?.includes(t.id)} onChange={(e) => {
                const set = new Set(block.tracks ?? []);
                if (e.target.checked) set.add(t.id);
                else set.delete(t.id);
                onChange({ tracks: s.tracks.filter((x) => set.has(x.id)).map((x) => x.id) }, "Block tracks");
              }} />
              {t.name}
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}

/** The block's automation curve, drawn across its span. */
function Curve({ block }: { block: AutomationBlock }) {
  const range = blockParamRange(block.param);
  const len = block.end - block.start || 1;
  const pts = block.points.map((p) => {
    const t = block.reverse ? block.start + block.end - p.time : p.time;
    return `${(((t - block.start) / len) * 100).toFixed(2)},${(30 - ((p.value - range.min) / (range.max - range.min || 1)) * 28 - 1).toFixed(2)}`;
  });
  const sorted = pts.map((p) => p.split(",").map(Number)).sort((a, b) => a[0] - b[0]).map((p) => p.join(",")).join(" ");
  return (
    <svg className="daw-block-trace" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label={tl("Automation curve")}>
      <polyline points={sorted} fill="none" stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A live waveform of what the block puts out, while the transport plays. */
function Trace({ api, source }: { api: BlocksApi; source: StudioTapSource | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const key = source ? JSON.stringify(source) : "";
  const { tap, audioContext } = api;
  useEffect(() => {
    if (!key || !tap || !audioContext) return;
    const analyser = new AnalyserNode(audioContext, { fftSize: 2048 });
    const off = tap(JSON.parse(key) as StudioTapSource, analyser);
    const data = new Float32Array(analyser.fftSize);
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const c = canvas.current;
      const g = c?.getContext("2d");
      if (!c || !g) return;
      analyser.getFloatTimeDomainData(data);
      g.clearRect(0, 0, c.width, c.height);
      g.strokeStyle = getComputedStyle(c).color;
      g.beginPath();
      for (let i = 0; i < data.length; i += 4) g.lineTo((i / data.length) * c.width, c.height / 2 - data[i] * (c.height / 2));
      g.stroke();
    };
    draw();
    return () => {
      cancelAnimationFrame(frame);
      off();
      analyser.disconnect();
    };
  }, [key, tap, audioContext]);
  if (!source) return null;
  return <canvas ref={canvas} className="daw-block-trace" width={320} height={30} role="img" aria-label={tl("Live output")} />;
}
