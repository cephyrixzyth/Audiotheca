/**
 * Restore and clean: the health check, the repair chain and the spectral
 * editor for the selected audio clip. Everything renders from the clip's
 * original audio, so the chain can be changed and applied again at any time.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { formatClock, isMidi } from "../../studio/model";
import type { Clip, Session, Source } from "../../studio/model";
import { integratedLoudness, samplePeak } from "../../studio/loudness";
import {
  CHAIN_ORDER,
  FIX_INTENTS,
  MAX_REDRAW_POINTS,
  MAX_REPAIR_STEPS,
  REPAIRS,
  REPAIR_GROUPS,
  REPAIR_KINDS,
  REPAIR_PRESETS,
  clampRepairParam,
  defaultRepair,
  hzToRow,
  planFixes,
  rowToHz,
} from "../../studio/restore";
import type { Finding, HealthReport, RepairKind, RepairReport, RepairStep, SpectralRegion, SpectrogramImage } from "../../studio/restore";
import { analyzeInWorker, imageInWorker, offsetInWorker, referenceInWorker, repairInWorker } from "../../studio/restoreClient";
import { BatchRepair } from "./BatchRepair";
import { formatHz } from "../../utils/spectrogram";
import { Button } from "../../ui";
import { formatParam, fromSlider, toSlider } from "./Mixer";

import { t } from "../../i18n";
export type RestoreApi = {
  session: Session;
  clip: Clip | null;
  /** Number of selected audio clips the chain would apply to. */
  selected: number;
  source: Source | null;
  /** The audio under any restoration: what the chain works from. */
  root: Source | null;
  audio: (sourceId: string) => AudioBuffer | undefined;
  busy: boolean;
  apply: (steps: RepairStep[] | null, progress: (done: number, label: string) => void) => Promise<{ error: string; report: RepairReport }>;
  audition: (channels: Float32Array[] | null, rate: number) => void;
  loop: { start: number; end: number } | null;
};

const newId = () => Math.random().toString(36).slice(2, 10);
const PREVIEW_SECONDS = 8;
const MODE_LABELS = ["Turn down", "Repair", "Remove", "Keep only", "Patch from before", "Rebuild waveform"];
const MODE_TIPS = [
  "Lower the selection by 24 dB (adjust it in the chain)",
  "Fill the selection in from the sound just before and after it",
  "Take the selection out completely",
  "Keep only these frequencies for this stretch of time",
  "Replace the selection with the same stretch of audio from just before it",
  "Redraw the waveform across the selected time from the audio around it (up to a quarter of a second)",
];
/** Longest selection the waveform pencil opens on, in seconds. */
const PENCIL_SECONDS = 0.05;
/** Previews of the original and the restored audio are both set to this loudness when matched. */
const MATCH_LUFS = -20;
const SELECT_SHAPES = ["Box", "Time only", "Band only"] as const;

/** Copies `[from, to)` seconds of a buffer's channels. */
function excerpt(buffer: AudioBuffer, from: number, to: number) {
  const a = Math.max(0, Math.floor(from * buffer.sampleRate)), b = Math.min(buffer.length, Math.ceil(to * buffer.sampleRate));
  return Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).slice(a, Math.max(a + 1, b)));
}

/** Moves every timed part of a step (region, learned noise) by `shift` seconds, for previews of an excerpt. */
function shifted(step: RepairStep, shift: number): RepairStep {
  return {
    ...step,
    ...(step.region ? { region: { ...step.region, start: step.region.start - shift, end: step.region.end - shift } } : {}),
    ...(step.learn ? { learn: [step.learn[0] - shift, step.learn[1] - shift] as [number, number] } : {}),
  };
}

/** Hides controls that do nothing with the step's other settings. */
function visibleParam(step: RepairStep, key: string) {
  const mode = Math.round(step.params.mode ?? 0);
  switch (step.kind) {
    case "spectral":
      return key !== "amount" || mode === 0;
    case "dehum":
      return (key !== "custom" || Math.round(step.params.base) === 3) && (key !== "width" || Math.round(step.params.method) === 0);
    case "wow":
      return key !== "tone" || Math.round(step.params.method) === 0;
    case "stereo":
      return key === "output" || (Math.round(step.params.output) === 5 ? key === "width" : key !== "width");
    default:
      return true;
  }
}

export function RestorePanel({ api }: { api: RestoreApi }) {
  const { clip, root, source } = api;
  const key = clip?.id ?? "";
  const [steps, setSteps] = useState<RepairStep[]>(source?.repair?.steps ?? []);
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [status, setStatus] = useState("");
  const [report, setReport] = useState<RepairReport>([]);
  const [working, setWorking] = useState(false);
  const [open, setOpen] = useState<string>("");
  const [region, setRegion] = useState<SpectralRegion | null>(null);
  const [matchClip, setMatchClip] = useState("");
  const [matchLevel, setMatchLevel] = useState(true);
  const [intent, setIntent] = useState(0);
  const [pencil, setPencil] = useState<SpectralRegion | null>(null);
  const loaded = useRef(key);
  // A different clip brings its own chain; a fresh render of this clip keeps what the panel shows.
  useEffect(() => {
    if (loaded.current === key) {
      if (source?.repair) setSteps(source.repair.steps);
      return;
    }
    loaded.current = key;
    setSteps(source?.repair?.steps ?? []);
    setHealth(null);
    setReport([]);
    setStatus("");
    setRegion(null);
    setPencil(null);
  }, [key, source]);

  const buffer = root ? api.audio(root.id) : undefined;
  const win = clip && root ? { from: clip.offset, to: clip.offset + clip.length } : null;
  const otherClips = useMemo(
    () => api.session.tracks.flatMap((t) => t.clips.filter((c) => !isMidi(c) && c.id !== clip?.id).map((c) => ({ clip: c, track: t.name }))),
    [api.session, clip?.id],
  );

  if (!clip || !root) {
    return (
      <section className="daw-restore" aria-label={t("Restore and clean")}>
        <p className="daw-hint">{t("Select an audio clip to check it, clean it up or repair it. Repairs always start from the original audio, so you can change them later.")}</p>
      </section>
    );
  }

  const set = (next: RepairStep[]) => setSteps(next.slice(0, MAX_REPAIR_STEPS));
  const update = (id: string, patch: Partial<RepairStep>) => set(steps.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const add = (kind: RepairKind, extra: Partial<RepairStep> = {}) => {
    const step = defaultRepair(kind, newId(), extra);
    set([...steps, step]);
    setOpen(step.id);
    return step;
  };

  async function check() {
    if (!buffer || !win) return;
    setWorking(true);
    setStatus("Listening…");
    try {
      setHealth(await analyzeInWorker({ channels: excerpt(buffer, win.from, win.to), rate: buffer.sampleRate }));
      setStatus("");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  }

  function addFixes(findings: Finding[]) {
    const have = new Set(steps.map((s) => s.kind));
    const next = [...steps];
    for (const f of findings)
      for (const fix of f.fix ?? [])
        if (!have.has(fix.kind)) {
          have.add(fix.kind);
          next.push(defaultRepair(fix.kind, newId(), fix.params ? { params: fix.params } : {}));
        }
    // Repairs go before level changes: clicks and clipping first, normalising last.
    set(next.sort((a, b) => CHAIN_ORDER.indexOf(a.kind) - CHAIN_ORDER.indexOf(b.kind)));
  }

  /** Checks the clip, builds the chain from what it finds and applies it, in one go. */
  async function fixForMe() {
    if (!buffer || !win) return;
    setWorking(true);
    setStatus("Listening…");
    try {
      const found = await analyzeInWorker({ channels: excerpt(buffer, win.from, win.to), rate: buffer.sampleRate });
      setHealth(found);
      const plan = planFixes(found.findings, steps, intent, newId);
      set(plan);
      if (!plan.some((s) => s.on)) {
        setStatus("Nothing to fix.");
        return;
      }
      setStatus("Restoring…");
      const r = await api.apply(plan, (done, label) => setStatus(`${label} (${Math.round(done * 100)}%)`));
      setStatus(r.error);
      setReport(r.report);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  }

  async function preview(kind: "restored" | "original" | "removed") {
    if (!buffer || !win) return;
    // The spectral selection when there is one, else a few seconds from the clip's start.
    const from = region ? Math.max(win.from, region.start - 1) : win.from;
    const to = region ? Math.min(win.to, region.end + 1) : Math.min(win.to, from + PREVIEW_SECONDS);
    const original = excerpt(buffer, from, to);
    // A/B at the same loudness, so "better" never just means "louder".
    const level = (ch: Float32Array[]) => {
      if (!matchLevel || kind === "removed") return ch;
      const lufs = integratedLoudness(ch, buffer.sampleRate);
      if (!Number.isFinite(lufs)) return ch;
      let gain = 10 ** ((MATCH_LUFS - lufs) / 20);
      const peak = samplePeak(ch);
      if (peak * gain > 0.99) gain = 0.99 / Math.max(1e-9, peak);
      return ch.map((c) => c.map((v) => v * gain));
    };
    if (kind === "original") return api.audition(level(original), buffer.sampleRate);
    setWorking(true);
    setStatus("Rendering a preview…");
    try {
      const live = steps.filter((s) => s.on).map((s) => shifted(s, from));
      const { channels } = await repairInWorker({ channels: original, rate: buffer.sampleRate }, live, (done, label) => setStatus(`Preview: ${label} (${Math.round(done * 100)}%)`));
      api.audition(kind === "restored" ? level(channels) : original.map((c, i) => c.map((v, j) => v - (channels[i]?.[j] ?? 0))), buffer.sampleRate);
      setStatus(kind === "removed" ? "Playing only what the chain takes out." : "");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  }

  async function apply(remove = false) {
    setWorking(true);
    setStatus(remove ? "Going back to the original…" : "Restoring…");
    const r = await api.apply(remove ? null : steps, (done, label) => setStatus(`${label} (${Math.round(done * 100)}%)`));
    setWorking(false);
    setStatus(r.error);
    setReport(r.report);
  }

  /** Measures another clip (its tone, noise floor and room) for match, room tone and time align. */
  async function learnFrom(id: string, clipId: string, use: "match" | "noise" | "align") {
    const other = otherClips.find((x) => x.clip.id === clipId)?.clip;
    const audio = other && api.audio(other.sourceId);
    if (!other || !audio || !buffer || !win) return;
    setWorking(true);
    setStatus("Measuring the reference…");
    try {
      const theirs = excerpt(audio, other.offset, other.offset + other.length);
      const name = other.name || "clip";
      if (use === "align") {
        const found = await offsetInWorker({ channels: excerpt(buffer, win.from, win.to), rate: buffer.sampleRate }, theirs);
        const step = steps.find((s) => s.id === id);
        update(id, { reference: name, params: { ...(step?.params ?? {}), shift: Math.max(-50, Math.min(50, -found.ms)), invert: found.inverted ? 1 : 0 } });
        setStatus(found.corr < 0.2 ? `${name} sounds too different to line up with confidence.` : `This clip is ${Math.abs(found.ms).toFixed(3)} ms ${found.ms > 0 ? "behind" : "ahead of"} ${name}${found.inverted ? " and upside down" : ""}.`);
        return;
      }
      const ref = await referenceInWorker({ channels: theirs, rate: audio.sampleRate });
      if (use === "match") update(id, { curve: ref.curve, t60: ref.t60 || undefined, reference: name });
      else {
        const step = steps.find((s) => s.id === id);
        update(id, { noise: ref.noise, reference: name, params: { ...(step?.params ?? {}), from: 2 } });
      }
      setStatus("");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  }

  const loopInClip = api.loop && win && api.loop.end > api.loop.start
    ? (() => {
        const a = Math.max(win.from, clip.offset + (api.loop!.start - clip.start)), b = Math.min(win.to, clip.offset + (api.loop!.end - clip.start));
        return b - a > 0.05 ? ([a, b] as [number, number]) : null;
      })()
    : null;
  const disabled = working || api.busy;

  return (
    <section className="daw-restore" aria-label={t("Restore and clean")}>
      <header className="daw-restore-head">
        <div>
          <strong>{clip.name || root.name}</strong>
          <small> · {formatClock(clip.length)}{source?.repair ? t(" · restored") : ""}{api.selected > 1 ? ` · ${api.selected} clips selected` : ""}</small>
        </div>
        <Button size="sm" disabled={disabled || !buffer} onClick={() => void check()} title={t("Listen for clipping, clicks, hum, noise, stereo and level problems")}>
          {t("Check audio")}
        </Button>
        <select aria-label={t("What the clip is")} value={intent} disabled={disabled} onChange={(e) => setIntent(Number(e.target.value))} title={t("Tailors the one-click fix")}>
          {FIX_INTENTS.map((label, i) => (
            <option key={label} value={i}>{label}</option>
          ))}
        </select>
        <Button size="sm" variant="primary" disabled={disabled || !buffer} onClick={() => void fixForMe()} title={t("Check the clip, build a repair chain from what it finds and apply it")}>
          {t("Fix it for me")}
        </Button>
        <select aria-label={t("Repair preset")} value="" disabled={disabled}
          onChange={(e) => {
            const preset = REPAIR_PRESETS[Number(e.target.value)];
            if (!preset) return;
            set(preset.steps.map((s) => defaultRepair(s.kind, newId(), s.params ? { params: s.params } : {})));
          }}>
          <option value="">{t("Start from a preset…")}</option>
          {REPAIR_PRESETS.map((p, i) => (
            <option key={p.name} value={i} title={p.about}>{p.name}</option>
          ))}
        </select>
      </header>

      {health && (
        <div className="daw-restore-health" role="region" aria-label={t("Health check")}>
          <ul>
            {health.findings.map((f) => (
              <li key={f.id} className={"is-" + f.level}>
                <strong>{f.title}</strong> {f.detail}
                {f.fix && (
                  <button type="button" className="daw-mini" disabled={disabled} onClick={() => addFixes([f])}>{t("Add fix")}</button>
                )}
              </li>
            ))}
          </ul>
          <small>
            {t("Peak")}{" "}{Number.isFinite(health.stats.peak) ? health.stats.peak.toFixed(1) : "-∞"}{" "}{t("dBFS · loudness")}{" "}{Number.isFinite(health.stats.lufs) ? health.stats.lufs.toFixed(1) + " LUFS" : "-"}{" "}{t("· noise floor")}{" "}{health.stats.noiseFloor.toFixed(0)}{" "}{t("dBFS")}
          </small>
          {health.findings.some((f) => f.fix) && (
            <Button size="sm" variant="primary" disabled={disabled} onClick={() => addFixes(health.findings)}>{t("Add all suggested fixes")}</Button>
          )}
        </div>
      )}

      <ol className="daw-restore-chain" aria-label={t("Repair chain")}>
        {steps.map((step, i) => {
          const def = REPAIRS[step.kind];
          const params = def.params.filter((x) => visibleParam(step, x.key));
          return (
            <li key={step.id} className={(step.on ? "" : "is-off ") + (open === step.id ? "is-open" : "")}>
              <div className="daw-restore-step">
                <input type="checkbox" aria-label={"Use " + def.label} checked={step.on} onChange={(e) => update(step.id, { on: e.target.checked })} />
                <button type="button" className="daw-restore-name" aria-expanded={open === step.id} onClick={() => setOpen(open === step.id ? "" : step.id)}>
                  {def.label}
                  {step.kind === "spectral" && step.region && <small> {MODE_LABELS[Math.round(step.params.mode)]} {formatHz(step.region.low)}–{formatHz(step.region.high)} at {step.region.start.toFixed(2)} s</small>}
                  {step.kind === "match" && <small> {step.reference ? "to " + step.reference : t("(pick a clip)")}</small>}
                  {step.kind === "ambience" && Math.round(step.params.from) === 2 && <small> {step.reference ? "from " + step.reference : t("(pick a clip)")}</small>}
                  {step.kind === "redraw" && step.region && <small> at {step.region.start.toFixed(3)} s</small>}
                </button>
                <button type="button" className="daw-mini" aria-label={"Move " + def.label + " up"} disabled={i === 0}
                  onClick={() => {
                    const next = [...steps];
                    [next[i - 1], next[i]] = [next[i], next[i - 1]];
                    set(next);
                  }}>↑</button>
                <button type="button" className="daw-mini" aria-label={"Remove " + def.label} onClick={() => set(steps.filter((s) => s.id !== step.id))}>×</button>
              </div>
              {open === step.id && (
                <div className="daw-restore-params">
                  <p className="daw-hint">{def.about}</p>
                  {params.map((spec) => {
                    const value = step.params[spec.key] ?? spec.value;
                    if (spec.choices)
                      return (
                        <label key={spec.key} className="daw-param">
                          <span>{spec.label}</span>
                          <select aria-label={def.label + " " + spec.label} value={Math.round(value)} onChange={(e) => update(step.id, { params: { ...step.params, [spec.key]: Number(e.target.value) } })}>
                            {spec.choices.map((c, j) => (
                              <option key={c} value={j}>{c}</option>
                            ))}
                          </select>
                        </label>
                      );
                    return (
                      <label key={spec.key} className="daw-param">
                        <span>{spec.label}</span>
                        <input type="range" aria-label={def.label + " " + spec.label}
                          min={spec.log ? 0 : spec.min} max={spec.log ? 1 : spec.max} step={spec.log ? 0.001 : spec.step}
                          value={toSlider(spec, value)}
                          onChange={(e) => update(step.id, { params: { ...step.params, [spec.key]: clampRepairParam(step.kind, spec.key, fromSlider(spec, e.currentTarget.valueAsNumber)) } })} />
                        <output>{formatParam(spec, value)}</output>
                      </label>
                    );
                  })}
                  {(step.kind === "denoise" || (step.kind === "ambience" && Math.round(step.params.from) === 1)) && (
                    <div className="daw-restore-actions">
                      <Button size="sm" disabled={!loopInClip} title={loopInClip ? t("Use the loop range as a sample of the noise alone") : t("Set the loop range over a stretch of noise with no wanted sound")}
                        onClick={() => update(step.id, { learn: loopInClip!, params: step.kind === "denoise" ? { ...step.params, profile: 1 } : step.params })}>
                        {t("Learn noise from loop range")}
                      </Button>
                      <Button size="sm" disabled={!region} title={region ? t("Use the selected time in the spectrogram as the noise sample") : t("Drag across a stretch of noise in the spectrogram first")}
                        onClick={() => update(step.id, { learn: [region!.start, region!.end], params: step.kind === "denoise" ? { ...step.params, profile: 1 } : step.params })}>
                        {t("Learn from selection")}
                      </Button>
                      <small>{step.learn ? `Noise sample: ${step.learn[0].toFixed(2)}–${step.learn[1].toFixed(2)} s of the original` : t("Automatic: learns from the quietest moments.")}</small>
                    </div>
                  )}
                  {(step.kind === "match" || step.kind === "align" || (step.kind === "ambience" && Math.round(step.params.from) === 2)) && (
                    <label className="daw-param">
                      <span>{step.kind === "match" ? t("Match to") : step.kind === "align" ? t("Line up with") : t("Room tone from")}</span>
                      <select aria-label={step.kind === "match" ? t("Clip to match") : step.kind === "align" ? t("Clip to line up with") : t("Clip to take room tone from")} value={matchClip} disabled={disabled}
                        onChange={(e) => {
                          setMatchClip(e.target.value);
                          if (e.target.value) void learnFrom(step.id, e.target.value, step.kind === "match" ? "match" : step.kind === "align" ? "align" : "noise");
                        }}>
                        <option value="">{t("Choose a clip…")}</option>
                        {otherClips.map((x) => (
                          <option key={x.clip.id} value={x.clip.id}>{(x.clip.name || "Clip") + " · " + x.track}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
            </li>
          );
        })}
        {!steps.length && <li className="daw-hint">{t("No modules yet. Check the audio for suggestions, start from a preset, or add a module.")}</li>}
      </ol>
      <div className="daw-restore-actions">
        <select aria-label={t("Add a repair module")} value="" disabled={steps.length >= MAX_REPAIR_STEPS} onChange={(e) => e.target.value && add(e.target.value as RepairKind)}>
          <option value="">{t("+ Add module…")}</option>
          {REPAIR_GROUPS.map((g) => (
            <optgroup key={g} label={g}>
              {REPAIR_KINDS.filter((k) => REPAIRS[k].group === g && k !== "spectral" && k !== "redraw" && k !== "pitch").map((k) => (
                <option key={k} value={k} title={REPAIRS[k].about}>{REPAIRS[k].label}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <Button size="sm" disabled={disabled || !buffer || !steps.some((s) => s.on)} onClick={() => void preview("restored")} title={t("Hear a few seconds (or the spectral selection) with the chain")}>{t("Preview")}</Button>
        <Button size="sm" variant="ghost" disabled={disabled || !buffer} onClick={() => void preview("original")}>{t("Original")}</Button>
        <Button size="sm" variant="ghost" disabled={disabled || !buffer || !steps.some((s) => s.on)} onClick={() => void preview("removed")} title={t("Hear only what the chain takes out, to check it removes noise and not the music")}>{t("What is removed")}</Button>
        <Button size="sm" variant="ghost" onClick={() => api.audition(null, 48000)}>{t("Stop")}</Button>
        <label className="daw-check" title={t("Play the original and the restored audio at the same loudness, so the comparison is fair")}>
          <input type="checkbox" checked={matchLevel} onChange={(e) => setMatchLevel(e.target.checked)} />
          {t("Match loudness")}
        </label>
      </div>

      <SpectralEditor buffer={buffer} from={win!.from} to={win!.to} region={region} setRegion={setRegion} steps={steps}
        rendered={source && source.id !== root.id ? api.audio(source.id) : undefined}
        act={(mode) => {
          if (!region) return;
          add("spectral", { region, params: { mode, amount: 24 } });
          setRegion(null);
        }}
        draw={() => region && setPencil(region)} />

      {pencil && buffer && (
        <WavePencil buffer={buffer} region={pencil}
          cancel={() => setPencil(null)}
          save={(points) => {
            add("redraw", { region: pencil, points });
            setPencil(null);
            setRegion(null);
          }} />
      )}

      <div className="daw-restore-actions">
        <Button variant="primary" size="sm" disabled={disabled || !steps.some((s) => s.on)} onClick={() => void apply()}>
          {api.selected > 1 ? `Apply to ${api.selected} clips` : source?.repair ? t("Apply again") : t("Apply to clip")}
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled || !source?.repair} onClick={() => void apply(true)} title={t("Play the original audio again")}>
          {t("Remove restoration")}
        </Button>
        {status && <small role="status">{status}</small>}
      </div>
      <BatchRepair steps={steps} folderHint={root.library ? root.library.replace(/[\\/][^\\/]*$/, "") : ""} />
      {report.length > 0 && (
        <ul className="daw-restore-report" aria-label={t("What the chain did")}>
          {report.map((r, i) => (
            <li key={i}><strong>{r.step}:</strong> {r.text}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---------------- Spectral editor ---------------- */

const ROWS = 180;

/** Dark blue to magenta to orange to pale yellow. */
function colour(t: number): [number, number, number] {
  const stops: [number, number, number, number][] = [
    [0, 8, 6, 24],
    [0.3, 74, 18, 110],
    [0.55, 186, 46, 110],
    [0.78, 247, 133, 38],
    [1, 252, 245, 170],
  ];
  const x = Math.max(0, Math.min(1, t));
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [a, b] = [stops[i - 1], stops[i]];
      const k = (x - a[0]) / (b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k];
    }
  }
  return [252, 245, 170];
}

function SpectralEditor({ buffer, rendered, from, to, region, setRegion, steps, act, draw }: {
  buffer?: AudioBuffer;
  rendered?: AudioBuffer;
  from: number;
  to: number;
  region: SpectralRegion | null;
  setRegion: (r: SpectralRegion | null) => void;
  steps: RepairStep[];
  act: (mode: number) => void;
  draw: () => void;
}) {
  const [shape, setShape] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<SpectrogramImage | null>(null);
  const [showResult, setShowResult] = useState(false);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const shown = showResult && rendered ? rendered : buffer;

  useEffect(() => {
    if (!shown) return;
    let live = true;
    const columns = Math.max(200, Math.min(1400, Math.round((canvas.current?.clientWidth ?? 800) * Math.min(2, devicePixelRatio || 1))));
    // Only the clip's own stretch of audio is sent to the worker.
    const channels = excerpt(shown, from, to);
    imageInWorker({ channels, rate: shown.sampleRate }, 0, to - from, columns, ROWS)
      .then((img) => live && (setImage(img), setError("")))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [shown, from, to]);

  useEffect(() => {
    const el = canvas.current, ctx = el?.getContext("2d");
    if (!el || !ctx || !image) return;
    el.width = image.columns;
    el.height = image.rows;
    const data = ctx.createImageData(image.columns, image.rows);
    const range = Math.max(1, image.peak - image.floor);
    for (let c = 0; c < image.columns; c++)
      for (let r = 0; r < image.rows; r++) {
        const [R, G, B] = colour((image.db[c * image.rows + r] - image.floor) / range);
        const at = ((image.rows - 1 - r) * image.columns + c) * 4;
        data.data[at] = R;
        data.data[at + 1] = G;
        data.data[at + 2] = B;
        data.data[at + 3] = 255;
      }
    ctx.putImageData(data, 0, 0);
  }, [image]);

  const span = Math.max(1e-6, to - from);
  const toPoint = (e: ReactPointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) };
  };
  const toRegion = (d: { x0: number; y0: number; x1: number; y1: number }): SpectralRegion | null => {
    if (!image) return null;
    // Time only covers every frequency; band only covers the whole clip.
    const start = shape === 2 ? from : from + Math.min(d.x0, d.x1) * span, end = shape === 2 ? to : from + Math.max(d.x0, d.x1) * span;
    const low = shape === 1 ? 0 : rowToHz(image, 1 - Math.max(d.y0, d.y1)), high = shape === 1 ? image.high : rowToHz(image, 1 - Math.min(d.y0, d.y1));
    return end - start > 0.0005 && (shape === 1 || high - low > 1) ? { start, end, low, high } : null;
  };
  const box = (r: SpectralRegion) => {
    if (!image) return null;
    return {
      left: ((r.start - from) / span) * 100 + "%",
      width: ((r.end - r.start) / span) * 100 + "%",
      top: (1 - hzToRow(image, Math.min(image.high, r.high))) * 100 + "%",
      height: (hzToRow(image, Math.min(image.high, r.high)) - hzToRow(image, r.low)) * 100 + "%",
    };
  };
  const live = drag ? toRegion(drag) : region;

  return (
    <details className="daw-spectral" open>
      <summary>{t("Spectral editor")}</summary>
      <p className="daw-hint">{t("Drag around a sound you want gone (a cough, a squeak, a phone, a bird) and choose what to do with it. Low notes are at the bottom.")}</p>
      <div className="daw-restore-actions" role="radiogroup" aria-label={t("Selection shape")}>
        {SELECT_SHAPES.map((label, i) => (
          <button key={label} type="button" role="radio" aria-checked={shape === i} className={"daw-chip" + (shape === i ? " is-on" : "")} onClick={() => setShape(i)}>
            {label}
          </button>
        ))}
      </div>
      <div className="daw-spectral-view"
        onPointerDown={(e) => {
          if (!image) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = toPoint(e);
          setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
        }}
        onPointerMove={(e) => {
          if (!drag) return;
          const p = toPoint(e);
          setDrag({ ...drag, x1: p.x, y1: p.y });
        }}
        onPointerUp={() => {
          if (!drag) return;
          setRegion(toRegion(drag));
          setDrag(null);
        }}>
        <canvas ref={canvas} aria-label={t("Spectrogram of the clip")} role="img" />
        {steps.filter((s) => s.kind === "spectral" && s.region && s.on).map((s) => {
          const b = box(s.region!);
          return b && <i key={s.id} className="daw-spectral-done" style={b} title={MODE_LABELS[Math.round(s.params.mode)]} />;
        })}
        {live && box(live) && <i className="daw-spectral-sel" style={box(live)!} />}
        {!image && !error && <span className="daw-spectral-wait">{t("Drawing the spectrogram…")}</span>}
        {error && <span className="daw-spectral-wait">{error}</span>}
      </div>
      <div className="daw-restore-actions">
        {MODE_LABELS.map((label, mode) => (
          <Button key={label} size="sm" disabled={!region || (mode === 5 && region.end - region.start > 0.25)} onClick={() => act(mode)} title={MODE_TIPS[mode]}>
            {label}
          </Button>
        ))}
        <Button size="sm" disabled={!region || region.end - region.start > PENCIL_SECONDS} onClick={draw}
          title={`Draw the waveform by hand over a selection up to ${PENCIL_SECONDS * 1000} ms long`}>
          {t("Draw waveform")}
        </Button>
        {region && (
          <small>
            {region.start.toFixed(2)}–{region.end.toFixed(2)} s · {formatHz(region.low)}–{formatHz(region.high)}
            <button type="button" className="daw-mini" aria-label={t("Clear selection")} onClick={() => setRegion(null)}>×</button>
          </small>
        )}
        {rendered && (
          <label className="daw-check">
            <input type="checkbox" checked={showResult} onChange={(e) => setShowResult(e.target.checked)} />
            {t("Show the restored audio")}
          </label>
        )}
      </div>
    </details>
  );
}

/* ---------------- Waveform pencil ---------------- */

/** Draw over a few milliseconds of waveform; the line replaces the samples. */
function WavePencil({ buffer, region, save, cancel }: { buffer: AudioBuffer; region: SpectralRegion; save: (points: number[]) => void; cancel: () => void }) {
  const rate = buffer.sampleRate;
  const a = Math.max(0, Math.round(region.start * rate));
  const len = Math.max(2, Math.min(MAX_REDRAW_POINTS, Math.round((region.end - region.start) * rate), buffer.length - a));
  const [points, setPoints] = useState(() => Array.from(buffer.getChannelData(0).subarray(a, a + len)));
  const original = useMemo(() => Array.from(buffer.getChannelData(0).subarray(a, a + len)), [buffer, a, len]);
  const last = useRef<{ i: number; v: number } | null>(null);
  const W = 600, H = 160;
  const scale = Math.max(0.05, ...original.map(Math.abs)) * 1.3;
  const path = (p: number[]) => p.map((v, i) => `${i ? "L" : "M"}${((i / (p.length - 1)) * W).toFixed(1)},${(H / 2 - (v / scale) * (H / 2)).toFixed(1)}`).join("");
  const at = (e: ReactPointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (len - 1));
    const v = Math.max(-1, Math.min(1, (1 - (2 * (e.clientY - r.top)) / r.height) * scale));
    return { i: Math.max(0, Math.min(len - 1, i)), v };
  };
  const paint = (p: { i: number; v: number }) => {
    setPoints((cur) => {
      const next = [...cur];
      const from = last.current ?? p;
      const [i0, i1] = from.i <= p.i ? [from, p] : [p, from];
      for (let i = i0.i; i <= i1.i; i++) next[i] = i1.i === i0.i ? p.v : i0.v + ((i - i0.i) / (i1.i - i0.i)) * (i1.v - i0.v);
      return next;
    });
    last.current = p;
  };
  return (
    <div className="daw-pencil" role="group" aria-label={t("Waveform pencil")}>
      <p className="daw-hint">{t("Draw over the waveform from")}{" "}{region.start.toFixed(3)} s ({((len / rate) * 1000).toFixed(1)}{" "}{t("ms). The grey line is the original.")}</p>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-label={t("Draw the waveform")}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          last.current = null;
          paint(at(e));
        }}
        onPointerMove={(e) => e.buttons && paint(at(e))}
        onPointerUp={() => (last.current = null)}>
        <line x1={0} x2={W} y1={H / 2} y2={H / 2} className="daw-pencil-axis" />
        <path d={path(original)} className="daw-pencil-original" />
        <path d={path(points)} className="daw-pencil-line" />
      </svg>
      <div className="daw-restore-actions">
        <Button size="sm" variant="primary" onClick={() => save(points.map((v) => Math.round(v * 1e5) / 1e5))}>{t("Use this line")}</Button>
        <Button size="sm" variant="ghost" onClick={() => setPoints(original)}>{t("Start again")}</Button>
        <Button size="sm" variant="ghost" onClick={cancel}>{t("Cancel")}</Button>
      </div>
    </div>
  );
}
