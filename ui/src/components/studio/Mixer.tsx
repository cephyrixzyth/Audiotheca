import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { freshSeed, mutateParams } from "../../studio/mutate";
import { NameDialog } from "./NameDialog";
import { useFitHeight } from "./useFitHeight";
import type { CSSProperties, MouseEvent as ReactMouseEvent } from "react";
import { lane, laneActive, muteShown, valueAt } from "../../studio/automation";
import {
  DELAY_SYNC_LABELS,
  EFFECTS,
  EFFECT_TYPES,
  BUILTIN_RACKS,
  MAX_RACK_EFFECTS,
  PRESETS,
  clampParam,
  defaultEffect,
  graphEffectId,
  readRacks,
  readUserPresets,
  writeRacks,
  writeUserPresets,
} from "../../studio/effects";
import type { EffectRack } from "../../studio/effects";
import type { Effect, EffectType, ParamSpec } from "../../studio/effects";
import {
  AUTOMATION_MODES,
  MASTER,
  allowedOutputs,
  audibleTracks,
  editTrack,
  formatDb,
  fromDb,
  groupStripId,
  mapStripAutomation,
  mapTrack,
  newTrack,
  stripOf as stripView,
  toDb,
} from "../../studio/model";
import type { AutomationMode, MasterStrip, Session, Track } from "../../studio/model";
import { randomId } from "../../utils/randomId";
import { isPlainMixer, mixerLayoutOf } from "../../studio/mixerLayout";
import { updateGroup } from "../../studio/surfaceLayout";
import type { LayoutGroup, SurfaceLayout } from "../../studio/surfaceLayout";
import { ArrangeSurface } from "./ArrangeSurface";
import { EffectExtras } from "./EffectExtras";
import type { ExtrasApi } from "./EffectExtras";
import { EffectBuilder } from "./EffectBuilder";
import { cleanGraph } from "../../studio/effectGraph";

import { t as tl } from "../../i18n";
/**
 * "switch" is a button such as mute: one press, no hold. During playback in
 * Touch, Latch or Write it starts a pass that keeps the new state until the
 * transport stops.
 */
export type ControlPhase = "start" | "move" | "end" | "switch";

export type MixerApi = {
  session: Session;
  cursor: number;
  playing: boolean;
  track: string;
  select: (trackId: string) => void;
  change: (next: Session, label: string) => void;
  /** Shows a change while a control is held; `commit` files the whole gesture as one undo step. */
  preview?: (next: Session, label: string) => void;
  commit?: () => void;
  /** A continuous control gesture; the controller decides between plain edits and automation writes. */
  control: (stripId: string, param: string, value: number, phase: ControlPhase) => void;
  level: (id: string) => [number, number];
  /** Whether a live automation pass is writing this control right now. */
  writing?: (stripId: string, param: string) => boolean;
  /** Opens the right-click menu for a strip; `openEffect` shows an insert's settings. */
  menu?: (e: ReactMouseEvent, stripId: string, openEffect: (id: string) => void) => void;
} & Omit<ExtrasApi, "session" | "cursor">;

/**
 * The value a slider gesture ends on: the last one it sent while moving, or the
 * control's own value when it never moved. A slider's position is rounded to
 * its step, so reading it back on a plain click or on tabbing past would nudge
 * the control (and leave an undo step) without anyone touching it.
 */
let moved: { key: string; value: number } | null = null;
function sliderMove(api: MixerApi, strip: string, param: string, value: number) {
  moved = { key: strip + "\n" + param, value };
  api.control(strip, param, value, "move");
}
function sliderEnd(api: MixerApi, strip: string, param: string, current: number) {
  const value = moved?.key === strip + "\n" + param ? moved.value : current;
  moved = null;
  api.control(strip, param, value, "end");
}

/**
 * Whether a control shows its lane's value at the playhead. While a live pass
 * writes the control it shows the hand instead, so the fader does not pull away.
 */
function followsLane(api: MixerApi, strip: Pick<Track, "automation" | "automationMode">, stripId: string, param: string) {
  return laneActive(strip.automationMode, lane(strip, param)) && !api.writing?.(stripId, param);
}

const FADER_MIN = -60;
const FADER_MAX = 6;
const SCALE = [6, 0, -12, -24, -40, -60];

/** dB marks beside a fader, placed where the fader's thumb sits at that level. */
function FaderScale() {
  return (
    <div className="daw-scale" aria-hidden="true">
      {SCALE.map((db) => (
        <span key={db} data-zero={db === 0 || undefined} style={{ bottom: `${((db - FADER_MIN) / (FADER_MAX - FADER_MIN)) * 100}%` }}>
          {db > 0 ? "+" + db : db === FADER_MIN ? "∞" : db}
        </span>
      ))}
    </div>
  );
}

export function Meter({ id, level }: { id: string; level: MixerApi["level"] }) {
  const bars = useRef<(HTMLElement | null)[]>([]);
  const hold = useRef([0, 0]);
  const holdAt = useRef([0, 0]);
  const peakLabel = useRef<HTMLElement | null>(null);
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const now = performance.now();
      const lv = level(id);
      lv.forEach((v, i) => {
        if (v >= hold.current[i] || now - holdAt.current[i] > 1500) {
          hold.current[i] = v;
          holdAt.current[i] = now;
        }
        const pct = (x: number) => Math.max(0, Math.min(100, ((20 * Math.log10(Math.max(1e-5, x)) + 60) / 66) * 100));
        const el = bars.current[i];
        if (el) {
          el.style.setProperty("--level", pct(v) + "%");
          el.style.setProperty("--hold", pct(hold.current[i]) + "%");
          el.classList.toggle("is-clip", hold.current[i] >= 1);
        }
      });
      if (peakLabel.current) {
        const p = Math.max(...hold.current);
        peakLabel.current.textContent = p > 1e-5 ? (20 * Math.log10(p)).toFixed(1) : "-∞";
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [id, level]);
  return (
    <div className="daw-meter" aria-hidden="true">
      <i ref={(el) => void (bars.current[0] = el)} />
      <i ref={(el) => void (bars.current[1] = el)} />
      <small ref={peakLabel}>-∞</small>
    </div>
  );
}

/** Slider position for a parameter (log-scaled where the spec asks). */
export function toSlider(spec: ParamSpec, v: number) {
  if (!spec.log) return v;
  return Math.log(v / spec.min) / Math.log(spec.max / spec.min);
}
export function fromSlider(spec: ParamSpec, x: number) {
  if (!spec.log) return x;
  return spec.min * (spec.max / spec.min) ** x;
}
export function formatParam(spec: ParamSpec, v: number) {
  if (spec.key === "sync") return DELAY_SYNC_LABELS[Math.round(v)] ?? "Off";
  if (spec.choices) return spec.choices[Math.round(v)] ?? spec.choices[0];
  if (spec.unit === "%") return Math.round(v * 100) + "%";
  if (spec.unit === "s") return v < 1 ? (v * 1000).toFixed(v < 0.01 ? 1 : 0) + " ms" : v.toFixed(2) + " s";
  if (spec.unit === "Hz") return v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + " kHz" : Math.round(v) + " Hz";
  return (spec.step >= 1 ? Math.round(v) : v.toFixed(spec.step < 0.1 ? 2 : 1)) + (spec.unit.startsWith(" ") ? "" : " " + spec.unit);
}

type Strip = { id: string; name: string; color: string; track?: Track; master?: MasterStrip };

function stripOf(s: Session, id: string): { inserts: Effect[] } | undefined {
  return id === MASTER ? s.master : s.tracks.find((t) => t.id === id);
}

/** Saved racks, shared by every strip so a rack saved on one shows on all of them. */
const rackListeners = new Set<() => void>();
let rackCache: EffectRack[] | null = null;
const rackStore = {
  subscribe(fn: () => void) {
    rackListeners.add(fn);
    return () => void rackListeners.delete(fn);
  },
  get: () => (rackCache ??= readRacks()),
  set(next: EffectRack[]) {
    writeRacks(next);
    rackCache = next;
    for (const fn of rackListeners) fn();
  },
};

function withInserts(s: Session, id: string, inserts: Effect[]): Session {
  if (id === MASTER) return { ...s, master: { ...s.master, inserts } };
  return mapTrack(s, id, (t) => ({ ...t, inserts }));
}

export function EffectEditor({ api, stripId, effect }: { api: MixerApi; stripId: string; effect: Effect }) {
  const s = api.session;
  const strip = stripId === MASTER ? s.master : s.tracks.find((t) => t.id === stripId);
  const [presets, setPresets] = useState(readUserPresets);
  const [savePreset, setSavePreset] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  if (!strip) return null;
  const def = EFFECTS[effect.type];
  const update = (patch: Partial<Effect>, label: string) =>
    api.change(withInserts(s, stripId, strip.inserts.map((e) => (e.id === effect.id ? { ...e, ...patch } : e))), label);
  const mine = presets.filter((p) => p.type === effect.type);
  return (
    <section className="daw-fx-editor" aria-label={def.label + " settings"}>
      <header>
        <h4>
          {def.label} <small>on {stripId === MASTER ? tl("Master") : (strip as Track).name}</small>
        </h4>
        <label className="daw-check">
          <input type="checkbox" checked={effect.bypass} onChange={(e) => update({ bypass: e.target.checked }, "Bypass effect")} />
          {tl("Bypass")}
        </label>
        <select
          aria-label={tl("Preset")}
          value=""
          onChange={(e) => {
            const [kind, index] = e.target.value.split(":");
            const preset = kind === "user" ? mine[Number(index)] : PRESETS[effect.type][Number(index)];
            if (!preset) return;
            const params = { ...effect.params };
            for (const [k, v] of Object.entries(preset.params)) params[k] = clampParam(effect.type, k, v);
            const graph = "graph" in preset && preset.graph ? { graph: cleanGraph(preset.graph, graphEffectId) } : {};
            update({ params, ...graph }, "Load preset");
          }}
        >
          <option value="">{tl("Presets…")}</option>
          {PRESETS[effect.type].map((p, i) => (
            <option key={"b" + i} value={"builtin:" + i}>
              {p.name}
            </option>
          ))}
          {mine.map((p, i) => (
            <option key={"u" + i} value={"user:" + i}>
              ★ {p.name}
            </option>
          ))}
        </select>
        <button
          ref={saveButton}
          type="button"
          className="daw-mini"
          onClick={() => setSavePreset(true)}
        >
          {tl("Save preset")}
        </button>
        <button type="button" className="daw-mini" title={tl("New random settings (the mix level stays)")}
          onClick={() => update({ params: mutateParams(def.params, effect.params, 1, freshSeed()) }, "Randomize effect")}>
          {tl("Randomize")}
        </button>
        <button type="button" className="daw-mini" title={tl("Nudge every setting a little at random")}
          onClick={() => update({ params: mutateParams(def.params, effect.params, 0.15, freshSeed()) }, "Mutate effect")}>
          {tl("Mutate")}
        </button>
      </header>
      <div className="daw-fx-params">
        {def.params.map((spec) => {
          const automated = followsLane(api, strip, stripId, `fx:${effect.id}:${spec.key}`);
          const value = automated
            ? valueAt(lane(strip, `fx:${effect.id}:${spec.key}`)!.points, api.cursor)
            : (effect.params[spec.key] ?? spec.value);
          // Builder macros show the names given to them.
          const name = (effect.type === "graph" && /^m\d$/.test(spec.key) && effect.graph?.macros[Number(spec.key[1]) - 1]?.name) || spec.label;
          return (
            <label key={spec.key} className={"daw-param" + (automated ? " is-automated" : "")}>
              <span>
                {name}
                {automated && <i title={tl("Follows automation")}> A</i>}
              </span>
              <input
                type="range"
                aria-label={def.label + " " + name}
                min={spec.log ? 0 : spec.min}
                max={spec.log ? 1 : spec.max}
                step={spec.log ? 0.001 : spec.step}
                value={toSlider(spec, value)}
                onPointerDown={() => api.control(stripId, `fx:${effect.id}:${spec.key}`, value, "start")}
                onPointerUp={() => sliderEnd(api, stripId, `fx:${effect.id}:${spec.key}`, value)}
                onKeyUp={() => sliderEnd(api, stripId, `fx:${effect.id}:${spec.key}`, value)}
                onChange={(e) =>
                  sliderMove(api, stripId, `fx:${effect.id}:${spec.key}`, clampParam(effect.type, spec.key, fromSlider(spec, e.currentTarget.valueAsNumber)))
                }
              />
              <output>{formatParam(spec, value)}</output>
            </label>
          );
        })}
      </div>
      <EffectExtras api={api} stripId={stripId} effect={effect} update={update} userPresets={mine} />
      {effect.type === "graph" && <EffectBuilder effect={effect} update={update} />}
      {savePreset && <NameDialog title={tl("Save effect preset")} label={tl("Preset name")} action={tl("Save preset")} limit={60} required
        close={() => {
          setSavePreset(false);
          requestAnimationFrame(() => saveButton.current?.focus());
        }}
        save={(name) => {
          const next = [...presets.filter((preset) => !(preset.type === effect.type && preset.name === name)),
            { type: effect.type, name, params: { ...effect.params }, ...(effect.graph ? { graph: structuredClone(effect.graph) } : {}) }];
          writeUserPresets(next);
          setPresets(next);
        }} />}
    </section>
  );
}

function Inserts({ api, strip, open, setOpen }: { api: MixerApi; strip: Strip; open: string; setOpen: (id: string) => void }) {
  const s = api.session;
  const inserts = stripOf(s, strip.id)?.inserts ?? [];
  const set = (list: Effect[], label: string) => api.change(withInserts(s, strip.id, list), label);
  const racks = useSyncExternalStore(rackStore.subscribe, rackStore.get);
  const [saving, setSaving] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  return (
    <div className="daw-inserts" aria-label={"Inserts on " + strip.name}>
      {inserts.map((e, i) => (
        <div key={e.id} className={"daw-insert" + (e.bypass ? " is-bypassed" : "") + (open === e.id ? " is-open" : "")}>
          <button type="button" className="daw-insert-name" onClick={() => setOpen(open === e.id ? "" : e.id)} aria-expanded={open === e.id} aria-label={`Edit ${EFFECTS[e.type].label} on ${strip.name}`}>
            {EFFECTS[e.type].label}
          </button>
          <button
            type="button"
            className="daw-mini"
            title={e.bypass ? tl("Turn on") : tl("Bypass")}
            aria-label={(e.bypass ? "Enable " : "Bypass ") + EFFECTS[e.type].label}
            onClick={() => set(inserts.map((x) => (x.id === e.id ? { ...x, bypass: !x.bypass } : x)), "Bypass effect")}
          >
            {e.bypass ? "○" : "●"}
          </button>
          <button
            type="button"
            className="daw-mini"
            title={tl("Move up")}
            aria-label={"Move " + EFFECTS[e.type].label + " up"}
            disabled={i === 0}
            onClick={() => {
              const list = [...inserts];
              [list[i - 1], list[i]] = [list[i], list[i - 1]];
              set(list, "Reorder inserts");
            }}
          >
            ↑
          </button>
          <button
            type="button"
            className="daw-mini"
            title={tl("Remove")}
            aria-label={"Remove " + EFFECTS[e.type].label}
            onClick={() => {
              const next = withInserts(s, strip.id, inserts.filter((x) => x.id !== e.id));
              // Drop the effect's automation lanes too.
              const clean =
                strip.id === MASTER
                  ? { ...next, master: { ...next.master, automation: next.master.automation.filter((l) => !l.param.startsWith("fx:" + e.id + ":")) } }
                  : mapTrack(next, strip.id, (t) => ({ ...t, automation: t.automation.filter((l) => !l.param.startsWith("fx:" + e.id + ":")) }));
              api.change(clean, "Remove effect");
            }}
          >
            ×
          </button>
        </div>
      ))}
      {inserts.length < 10 && (
        <select
          aria-label={"Add insert to " + strip.name}
          value=""
          onChange={(e) => {
            const value = e.target.value;
            if (!value) return;
            const [kind, index] = value.split(":");
            if (kind === "rack" || kind === "mine") {
              const rack = (kind === "rack" ? BUILTIN_RACKS : racks)[Number(index)];
              if (!rack) return;
              const added = rack.effects.slice(0, 10 - inserts.length).map((fx) => ({ ...defaultEffect(fx.type, randomId()), bypass: fx.bypass, params: { ...fx.params }, ...(fx.graph ? { graph: structuredClone(fx.graph) } : {}) }));
              set([...inserts, ...added], "Add rack " + rack.name);
              return;
            }
            const fx = defaultEffect(value as EffectType, randomId());
            set([...inserts, fx], "Add effect");
            setOpen(fx.id);
          }}
        >
          <option value="">{tl("+ Insert…")}</option>
          {EFFECT_TYPES.map((t) => (
            <option key={t} value={t}>
              {EFFECTS[t].label}
            </option>
          ))}
          <optgroup label={tl("Effect racks")}>
            {BUILTIN_RACKS.map((r, i) => (
              <option key={"b" + i} value={"rack:" + i}>
                {r.name} ({r.effects.length})
              </option>
            ))}
            {racks.map((r, i) => (
              <option key={"m" + i} value={"mine:" + i}>
                ★ {r.name} ({r.effects.length})
              </option>
            ))}
          </optgroup>
        </select>
      )}
      {inserts.length > 0 && (
        <button type="button" className="daw-mini daw-rack-save" ref={saveButton} title={tl("Keep this chain of inserts, with its settings, to add to any strip")} onClick={() => setSaving(true)}>
          {tl("Save as rack")}
        </button>
      )}
      {racks.length > 0 && (
        <select aria-label={tl("Remove a saved rack")} className="daw-rack-remove" value=""
          onChange={(e) => {
            const i = Number(e.target.value);
            if (!Number.isInteger(i) || !racks[i]) return;
            rackStore.set(racks.filter((_, j) => j !== i));
          }}>
          <option value="">{tl("Remove a rack…")}</option>
          {racks.map((r, i) => (
            <option key={i} value={i}>{r.name}</option>
          ))}
        </select>
      )}
      {saving && (
        <NameDialog title={tl("Save effect rack")} label={tl("Rack name")} action={tl("Save rack")} limit={60} required
          close={() => {
            setSaving(false);
            requestAnimationFrame(() => saveButton.current?.focus());
          }}
          save={(name) => {
            const rack: EffectRack = { name, effects: inserts.slice(0, MAX_RACK_EFFECTS).map((e) => ({ type: e.type, bypass: e.bypass, params: { ...e.params }, ...(e.graph ? { graph: structuredClone(e.graph) } : {}) })) };
            rackStore.set([...racks.filter((r) => r.name !== name), rack]);
          }} />
      )}
    </div>
  );
}

function Sends({ api, track }: { api: MixerApi; track: Track }) {
  const s = api.session;
  const targets = allowedOutputs(s, track.id).filter((id) => id !== MASTER);
  const set = (sends: Track["sends"], label: string) => api.change(mapTrack(s, track.id, (t) => ({ ...t, sends })), label);
  return (
    <div className="daw-sends" aria-label={"Sends on " + track.name}>
      {track.sends.map((send) => {
        const bus = s.tracks.find((t) => t.id === send.target);
        const automated = followsLane(api, track, track.id, "send:" + send.id);
        const level = automated ? valueAt(lane(track, "send:" + send.id)!.points, api.cursor) : send.level;
        return (
          <div key={send.id} className="daw-send">
            <span title={bus?.name}>{bus?.name ?? tl("Bus")}</span>
            <input
              type="range"
              aria-label={`Send from ${track.name} to ${bus?.name ?? "bus"}`}
              min={FADER_MIN}
              max={6}
              step={0.1}
              value={Math.max(FADER_MIN, toDb(level))}
              onPointerDown={() => api.control(track.id, "send:" + send.id, level, "start")}
              onPointerUp={() => sliderEnd(api, track.id, "send:" + send.id, level)}
              onKeyUp={() => sliderEnd(api, track.id, "send:" + send.id, level)}
              onChange={(e) => {
                const db = e.currentTarget.valueAsNumber;
                sliderMove(api, track.id, "send:" + send.id, db <= FADER_MIN ? 0 : fromDb(db));
              }}
              title={formatDb(level)}
            />
            <button
              type="button"
              className={"daw-mini" + (send.pre ? " is-on" : "")}
              aria-pressed={send.pre}
              title={tl("Pre-fader send")}
              aria-label={"Pre-fader send to " + (bus?.name ?? "bus")}
              onClick={() => set(track.sends.map((x) => (x.id === send.id ? { ...x, pre: !x.pre } : x)), "Pre/post send")}
            >
              {tl("Pre")}
            </button>
            <button
              type="button"
              className="daw-mini"
              aria-label={"Remove send to " + (bus?.name ?? "bus")}
              onClick={() =>
                api.change(
                  mapTrack(s, track.id, (t) => ({
                    ...t,
                    sends: t.sends.filter((x) => x.id !== send.id),
                    automation: t.automation.filter((l) => l.param !== "send:" + send.id),
                  })),
                  "Remove send",
                )
              }
            >
              ×
            </button>
          </div>
        );
      })}
      {targets.length > 0 && track.sends.length < 8 && (
        <select
          aria-label={"Add send from " + track.name}
          value=""
          onChange={(e) => {
            if (!e.target.value) return;
            set([...track.sends, { id: randomId(), target: e.target.value, level: 0.5, pre: false }], "Add send");
          }}
        >
          <option value="">{tl("+ Send…")}</option>
          {targets
            .filter((id) => !track.sends.some((x) => x.target === id))
            .map((id) => (
              <option key={id} value={id}>
                {s.tracks.find((t) => t.id === id)?.name}
              </option>
            ))}
        </select>
      )}
    </div>
  );
}

function ChannelStrip({ api, strip, open, setOpen, compact }: { api: MixerApi; strip: Strip; open: string; setOpen: (id: string) => void; compact?: boolean }) {
  const s = api.session;
  const t = strip.track;
  const unit = t ?? s.master;
  const volLane = lane(unit, "volume");
  const volume = followsLane(api, unit, strip.id, "volume") ? valueAt(volLane!.points, api.cursor) : unit.volume;
  const panLane = t && lane(t, "pan");
  const pan = t ? (followsLane(api, t, t.id, "pan") ? valueAt(panLane!.points, api.cursor) : t.pan) : 0;
  const muted = t ? muteShown(t, api.cursor, api.writing?.(t.id, "mute")) : false;
  const audible = t ? audibleTracks(s).has(t.id) : true;
  const set = (patch: Partial<Track>, label: string) => t && api.change(editTrack(s, t.id, patch), label);
  return (
    <section
      className={"daw-strip" + (compact ? " is-compact" : "") + (api.track === strip.id ? " is-selected" : "") + (t && !audible ? " is-silent" : "") + (strip.master ? " is-master" : "")}
      style={{ "--clip-color": strip.color } as CSSProperties}
      aria-label={"Channel " + strip.name}
      onPointerDown={() => t && api.track !== t.id && api.select(t.id)}
      onContextMenu={(e) => {
        // Fields keep the browser's own menu (copy, paste) for their text.
        if (!api.menu || (e.target as HTMLElement).closest("select, input:not([type=range]), textarea")) return;
        e.preventDefault();
        api.menu(e, strip.id, setOpen);
      }}
    >
      <header>
        <b title={strip.name}>{strip.name}</b>
        <small>{strip.master ? tl("Master") : t?.kind === "bus" ? tl("Bus") : t?.kind === "midi" ? "MIDI" : tl("Audio")}</small>
      </header>
      {!compact && <Inserts api={api} strip={strip} open={open} setOpen={setOpen} />}
      {t && !compact && <Sends api={api} track={t} />}
      {t && !compact && (
        <label className="daw-route">
          <span>{tl("Out")}</span>
          <select aria-label={"Output of " + t.name} value={t.output} onChange={(e) => set({ output: e.target.value }, "Route output")}>
            {allowedOutputs(s, t.id).map((id) => (
              <option key={id} value={id}>
                {id === MASTER ? tl("Master") : s.tracks.find((x) => x.id === id)?.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {t && !compact && (
        <div className="daw-pan">
          {t.panMode === "3d" ? (
            <button type="button" className="daw-mini" title={tl("Panned in the 3D room. Click for stereo panning.")} onClick={() => set({ panMode: "stereo" }, "Stereo panning")}>
              {tl("3D room")}
            </button>
          ) : (
            <>
              <input
                type="range"
                aria-label={"Pan " + t.name}
                min={-1}
                max={1}
                step={0.01}
                value={pan}
                onDoubleClick={() => set({ pan: 0 }, "Center pan")}
                onPointerDown={() => api.control(t.id, "pan", pan, "start")}
                onPointerUp={() => sliderEnd(api, t.id, "pan", pan)}
                onKeyUp={() => sliderEnd(api, t.id, "pan", pan)}
                onChange={(e) => sliderMove(api, t.id, "pan", e.currentTarget.valueAsNumber)}
              />
              <small>{Math.abs(pan) < 0.005 ? "C" : (pan < 0 ? "L" : "R") + Math.round(Math.abs(pan) * 100)}</small>
            </>
          )}
        </div>
      )}
      <div className="daw-fader-row">
        <FaderScale />
        <input
          className="daw-fader"
          type="range"
          aria-label={"Volume " + strip.name}
          min={FADER_MIN}
          max={FADER_MAX}
          step={0.1}
          value={Math.max(FADER_MIN, toDb(volume))}
          onDoubleClick={() => api.control(strip.id, "volume", 1, "end")}
          onPointerDown={() => api.control(strip.id, "volume", volume, "start")}
          onPointerUp={() => sliderEnd(api, strip.id, "volume", volume)}
          onKeyUp={() => sliderEnd(api, strip.id, "volume", volume)}
          onChange={(e) => {
            const db = e.currentTarget.valueAsNumber;
            sliderMove(api, strip.id, "volume", db <= FADER_MIN ? 0 : fromDb(db));
          }}
        />
        <Meter id={strip.id} level={api.level} />
      </div>
      <output className="daw-db">{formatDb(volume)}</output>
      {t && (
        <div className="daw-strip-buttons">
          <button type="button" className={"daw-mini" + (muted ? " is-on is-mute" : "")} aria-pressed={muted} aria-label={"Mute " + t.name} onClick={() => api.control(t.id, "mute", muted ? 0 : 1, "switch")}>
            M
          </button>
          <button type="button" className={"daw-mini" + (t.solo ? " is-on is-solo" : "")} aria-pressed={t.solo} aria-label={"Solo " + t.name} onClick={() => set({ solo: !t.solo }, "Solo")}>
            S
          </button>
          {!compact && <button type="button" className={"daw-mini" + (t.phase ? " is-on" : "")} aria-pressed={t.phase} aria-label={"Invert phase of " + t.name} title={tl("Phase invert")} onClick={() => set({ phase: !t.phase }, "Phase invert")}>
            Ø
          </button>}
        </div>
      )}
      {!compact && <select
        aria-label={"Automation mode for " + strip.name}
        value={unit.automationMode}
        title={tl("Automation mode")}
        onChange={(e) => {
          const mode = e.target.value as AutomationMode;
          api.change(t ? editTrack(s, t.id, { automationMode: mode }) : { ...s, master: { ...s.master, automationMode: mode } }, "Automation mode");
        }}
      >
        {AUTOMATION_MODES.map((m) => (
          <option key={m} value={m}>
            {m[0].toUpperCase() + m.slice(1)}
          </option>
        ))}
      </select>}
      {strip.master && !compact && (
        <label className="daw-check daw-softclip" title={tl("Rounds off peaks above about -3 dBFS so the output never goes over 0 dBFS")}>
          <input
            type="checkbox"
            checked={!!s.master.softClip}
            onChange={(e) => api.change({ ...s, master: { ...s.master, softClip: e.target.checked } }, e.target.checked ? "Soft clipper on" : "Soft clipper off")}
          />
          {tl("Soft clip")}
        </label>
      )}
    </section>
  );
}

/** A mixer group's mute: follows its mute lane like a strip's mute does, and records in Touch, Latch and Write. */
function GroupMute({ api, group, name }: { api: MixerApi; group: LayoutGroup; name: string }) {
  const id = groupStripId(group.id);
  const strip = stripView(api.session, id);
  const muted = strip ? muteShown(strip, api.cursor, api.writing?.(id, "mute")) : !!group.mute;
  return (
    <button type="button" className={"daw-mini" + (muted ? " is-on is-mute" : "")} aria-pressed={muted}
      aria-label={"Mute group " + name} title={tl("Mute every strip in the group")}
      onClick={() => api.control(id, "mute", muted ? 0 : 1, "switch")}>M</button>
  );
}

/** The fader of a mixer group: scales every member after its own fader, so their balance stays. */
function GroupFader({ api, group, name }: { api: MixerApi; group: LayoutGroup; name: string }) {
  const id = groupStripId(group.id);
  const strip = stripView(api.session, id);
  const mode = strip?.automationMode ?? "read";
  const volLane = strip && lane(strip, "volume");
  const automated = !!strip && followsLane(api, strip, id, "volume");
  const gain = automated ? valueAt(volLane!.points, api.cursor) : group.gain ?? 1;
  return (
    <section className={"daw-strip is-compact is-group" + (automated ? " is-automated" : "")} aria-label={"Group fader " + name}
      style={group.color ? ({ "--clip-color": group.color } as CSSProperties) : undefined}>
      <header>
        <b title={name}>{name}</b>
        <small>{tl("Group")}</small>
      </header>
      <div className="daw-fader-row">
        <FaderScale />
        <input
          className="daw-fader"
          type="range"
          aria-label={"Group volume " + name}
          aria-valuetext={formatDb(gain)}
          min={FADER_MIN}
          max={FADER_MAX}
          step={0.1}
          value={Math.max(FADER_MIN, toDb(gain))}
          onDoubleClick={() => api.control(id, "volume", 1, "end")}
          onPointerDown={() => api.control(id, "volume", gain, "start")}
          onPointerUp={() => sliderEnd(api, id, "volume", gain)}
          onKeyUp={() => sliderEnd(api, id, "volume", gain)}
          onChange={(e) => {
            const db = e.currentTarget.valueAsNumber;
            sliderMove(api, id, "volume", db <= FADER_MIN ? 0 : fromDb(db));
          }}
        />
      </div>
      <output className="daw-db">{formatDb(gain)}</output>
      <select
        aria-label={"Automation mode for group " + name}
        value={mode}
        title={tl("Automation mode of the group fader")}
        onChange={(e) => api.change(mapStripAutomation(api.session, id, (t) => ({ ...t, automationMode: e.target.value as AutomationMode })), "Automation mode")}
      >
        {AUTOMATION_MODES.map((m) => (
          <option key={m} value={m}>
            {m[0].toUpperCase() + m.slice(1)}
          </option>
        ))}
      </select>
    </section>
  );
}

export function Mixer({ api }: { api: MixerApi }) {
  const s = api.session;
  const [open, setOpen] = useState("");
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  // The strips stretch to the window's height and the faders take the extra room.
  const height = useFitHeight(box, { min: 380 });
  const strips: Strip[] = [
    ...s.tracks.map((t) => ({ id: t.id, name: t.name, color: t.color, track: t })),
    { id: MASTER, name: "Master", color: "#d9d9d9", master: s.master },
  ];
  const editing = strips
    .map((st) => ({ st, fx: stripOf(s, st.id)?.inserts.find((e) => e.id === open) }))
    .find((x) => x.fx);
  const [arranging, setArranging] = useState(false);
  const layout = mixerLayoutOf(s);
  const byId = new Map(strips.map((st) => [st.id, st]));
  const setLayout = (next: SurfaceLayout, label: string) => {
    const rest = { ...s };
    delete rest.mixerLayout;
    api.change(isPlainMixer(next, s) ? rest : { ...s, mixerLayout: next }, label + " (mixer layout)");
  };
  const groupLabel = (group: LayoutGroup) => group.name || group.items.map((id) => byId.get(id)?.name ?? id).join(", ");
  return (
    <div className="daw-mixer-wrap">
      <div className="daw-mixer-tools">
        <button
          type="button"
          className="daw-button"
          onClick={() => {
            const bus = newTrack(randomId(), "Bus " + (s.tracks.filter((t) => t.kind === "bus").length + 1), s.tracks.length, "bus");
            api.change({ ...s, tracks: [...s.tracks, bus] }, "Add bus");
          }}
        >
          {tl("Add bus")}
        </button>
        <button type="button" className="daw-button" aria-pressed={arranging} onClick={() => setArranging(!arranging)}
          title={tl("Group strips, stack them in rows and move groups around")}>
          {arranging ? tl("Done arranging") : tl("Arrange strips")}
        </button>
        {s.mixerLayout && (
          <button type="button" className="daw-button" onClick={() => setLayout(mixerLayoutOf({ tracks: s.tracks }), "Reset")}>
            {tl("Reset layout")}
          </button>
        )}
        <small>{tl("Sends feed busses; a soloed track keeps its busses open. Double-click a fader for 0 dB.")}</small>
      </div>
      <div className="daw-mixer" role="group" aria-label={tl("Mixer")} ref={setBox}
        style={height ? (layout.rows.length > 1 ? { minHeight: height } : { height }) : undefined}>
        <ArrangeSurface layout={layout} editing={arranging} label={tl("Strip layout")} onChange={setLayout}
          itemLabel={(id) => byId.get(id)?.name ?? id} allowCompact="Compact strips: fader, meter, mute and solo only"
          allowFader="Group fader: one fader, mute and solo for every strip in the group"
          groupHead={(group) => group.gain === undefined ? null : <>
            <GroupMute api={api} group={group} name={groupLabel(group)} />
            <button type="button" className={"daw-mini" + (group.solo ? " is-on is-solo" : "")} aria-pressed={!!group.solo}
              aria-label={"Solo group " + groupLabel(group)} title={tl("Solo every strip in the group")}
              onClick={() => setLayout(updateGroup(layout, group.id, { solo: !group.solo }), group.solo ? "Unsolo group" : "Solo group")}>S</button>
            {group.collapsed && <output className="daw-group-db" aria-label={"Group level " + groupLabel(group)}>{formatDb(group.gain)}</output>}
          </>}
          groupExtra={(group) => group.gain === undefined ? null
            : <div className="arr-item daw-item-group"><GroupFader api={api} group={group} name={groupLabel(group)} /></div>}
          itemClass={(id) => (id === MASTER ? "daw-item-master" : undefined)}
          renderItem={(id, group) => {
            const st = byId.get(id);
            return st ? <ChannelStrip api={api} strip={st} open={open} setOpen={setOpen} compact={group.compact} /> : null;
          }} />
      </div>
      {editing?.fx && <EffectEditor key={editing.fx.id} api={api} stripId={editing.st.id} effect={editing.fx} />}
    </div>
  );
}
