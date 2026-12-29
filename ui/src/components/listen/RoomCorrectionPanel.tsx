import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../ui";
import { listenPlayer, type CorrectionFilter, type CorrectionProfile } from "./player";
import {
  DEFAULT_FIT,
  DEFAULT_SWEEP,
  TARGET_PRESETS,
  averageDb,
  filtersDb,
  fitFilters,
  formatEqText,
  impulseResponse,
  interpolateDb,
  loadCorrections,
  logGrid,
  logSweep,
  parseEqText,
  parseMeasurementText,
  responseDb,
  safePreamp,
  saveCorrections,
  smooth,
  targetDb,
  type SavedCorrections,
  type TargetSpec,
} from "./roomCorrection";

import { t } from "../../i18n";
const GRID = logGrid(20, 20000, 48);
const FILTER_TYPES: BiquadFilterType[] = ["peaking", "lowshelf", "highshelf", "lowpass", "highpass", "notch"];
type Side = "left" | "right" | "both";

interface Measurement {
  label: string;
  side: Side;
  db: number[];
}

/** Plays a sweep out of the chosen speaker(s) and records the microphone at the same time. */
async function measureOnce(side: Side, micId: string, outputId: string, seconds: number, level: number): Promise<number[]> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { deviceId: micId ? { exact: micId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  const ctx = new AudioContext({ latencyHint: "interactive" });
  try {
    const sinkable = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (outputId && sinkable.setSinkId) await sinkable.setSinkId(outputId).catch(() => undefined);
    const sweep = logSweep({ ...DEFAULT_SWEEP, sampleRate: ctx.sampleRate, seconds, level });
    const buffer = ctx.createBuffer(2, sweep.length, ctx.sampleRate);
    if (side !== "right") buffer.copyToChannel(sweep, 0);
    if (side !== "left") buffer.copyToChannel(sweep, 1);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const mic = ctx.createMediaStreamSource(stream);
    const chunks: Float32Array[] = [];
    // ScriptProcessor is old but needs no extra module file and works in every browser.
    const tap = ctx.createScriptProcessor(4096, 1, 1);
    tap.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    const silent = ctx.createGain();
    silent.gain.value = 0;
    mic.connect(tap);
    tap.connect(silent);
    silent.connect(ctx.destination);
    await new Promise((r) => setTimeout(r, 300));
    source.start();
    await new Promise((r) => setTimeout(r, (seconds + 1.2) * 1000));
    tap.disconnect();
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const recorded = new Float32Array(total);
    let at = 0;
    for (const c of chunks) {
      recorded.set(c, at);
      at += c.length;
    }
    let peak = 0;
    for (const v of recorded) peak = Math.max(peak, Math.abs(v));
    if (peak < 0.001) throw new Error("The microphone heard nothing. Check the input and the volume.");
    if (peak > 0.99) throw new Error("The microphone clipped. Turn the level or the speaker volume down and try again.");
    const ir = impulseResponse(sweep, recorded, ctx.sampleRate, 500);
    return responseDb(ir, ctx.sampleRate, GRID);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
  }
}

function Plot({ curves }: { curves: Array<{ db: number[]; className: string; label: string }> }) {
  const width = 640;
  const height = 220;
  const all = curves.flatMap((c) => c.db).filter(Number.isFinite);
  const mid = all.length ? (Math.max(...all) + Math.min(...all)) / 2 : 0;
  const span = Math.max(24, all.length ? Math.max(...all) - Math.min(...all) + 6 : 24);
  const x = (f: number) => (Math.log10(f / 20) / Math.log10(1000)) * width;
  const y = (db: number) => height / 2 - ((db - mid) / span) * height;
  const ticks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  return (
    <svg className="listen-rc-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t("Frequency response")}>
      {ticks.map((f) => (
        <g key={f}>
          <line x1={x(f)} x2={x(f)} y1={0} y2={height} className="grid" />
          <text x={x(f) + 2} y={height - 4} className="tick">{f >= 1000 ? `${f / 1000}k` : f}</text>
        </g>
      ))}
      {curves.map((c) => (
        <polyline key={c.label} className={c.className} fill="none"
          points={GRID.map((f, i) => `${x(f).toFixed(1)},${y(c.db[i] ?? 0).toFixed(1)}`).join(" ")} />
      ))}
    </svg>
  );
}

export function RoomCorrectionPanel() {
  const player = listenPlayer();
  const [saved, setSaved] = useState<SavedCorrections>(() => loadCorrections());
  const [name, setName] = useState(saved.active || "Living room");
  const [profile, setProfile] = useState<CorrectionProfile>(() => saved.profiles[saved.active] ?? { filters: [], preampDb: 0 });
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [calibration, setCalibration] = useState<Array<[number, number]>>([]);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [mic, setMic] = useState("");
  const [side, setSide] = useState<Side>("both");
  const [seconds, setSeconds] = useState(6);
  const [level, setLevel] = useState(0.3);
  const [busy, setBusy] = useState(false);
  const [smoothing, setSmoothing] = useState(6);
  const [targetName, setTargetName] = useState("Gentle room curve");
  const [target, setTarget] = useState<TargetSpec>(TARGET_PRESETS["Gentle room curve"]);
  const [fit, setFit] = useState({ maxFilters: 10, minHz: 20, maxHz: 500, maxBoostDb: 3 });
  const [importText, setImportText] = useState("");
  const [message, setMessage] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const calRef = useRef<HTMLInputElement>(null);
  const measRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void navigator.mediaDevices?.enumerateDevices().then((list) => setMics(list.filter((d) => d.kind === "audioinput"))).catch(() => undefined);
  }, []);

  const applied = saved.active === name && JSON.stringify(saved.profiles[name]) === JSON.stringify(profile);

  const sideCurve = (want: Side) => {
    const list = measurements.filter((m) => want === "both" || m.side === want || m.side === "both");
    if (!list.length) return null;
    const cal = calibration.length ? interpolateDb(calibration, GRID) : null;
    const avg = averageDb(list.map((m) => m.db));
    return smooth(GRID, cal ? avg.map((v, i) => v - cal[i]) : avg, smoothing);
  };
  const measured = useMemo(() => sideCurve("both"), [measurements, calibration, smoothing]); // eslint-disable-line react-hooks/exhaustive-deps
  const targetCurve = useMemo(() => targetDb(target, GRID), [target]);
  const predicted = useMemo(() => {
    if (!measured) return null;
    const eq = filtersDb(profile.filters, GRID, 48000, side === "both" ? "left" : side);
    return measured.map((v, i) => v + eq[i] + profile.preampDb);
  }, [measured, profile, side]);
  const eqCurve = useMemo(() => filtersDb(profile.filters, GRID, 48000, side === "both" ? "left" : side).map((v) => v + profile.preampDb), [profile, side]);

  const measure = async () => {
    setBusy(true);
    setMessage("Measuring. Keep the room quiet…");
    try {
      const db = await measureOnce(side, mic, player.state.settings.outputDevice, seconds, level);
      setMeasurements((list) => [...list, { label: `${side} #${list.filter((m) => m.side === side).length + 1}`, side, db }]);
      setMessage("Measured. Move the microphone a little and measure again to average more positions.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const autoEq = () => {
    const sides: Side[] = measurements.some((m) => m.side === "left") && measurements.some((m) => m.side === "right") ? ["left", "right"] : ["both"];
    const filters: CorrectionFilter[] = [];
    for (const s of sides) {
      const curve = sideCurve(s);
      if (!curve) continue;
      const fitted = fitFilters(GRID, curve, targetCurve, { ...DEFAULT_FIT, ...fit });
      filters.push(...fitted.map((f) => ({ ...f, channel: s })));
    }
    if (!filters.length) {
      setMessage("Measure first, or load a measurement file.");
      return;
    }
    setProfile((p) => ({ ...p, filters, preampDb: safePreamp(filters) }));
    setMessage(`Made ${filters.length} filters. Check the predicted curve, then Apply.`);
  };

  const apply = (next: CorrectionProfile = profile, profileName = name) => {
    const store: SavedCorrections = { active: profileName, profiles: { ...saved.profiles, [profileName]: next } };
    saveCorrections(store);
    setSaved(store);
    player.setCorrection(next);
    setMessage(`"${profileName}" is on.`);
  };
  const turnOff = () => {
    const store = { ...saved, active: "" };
    saveCorrections(store);
    setSaved(store);
    player.setCorrection(null);
    setMessage("Correction is off.");
  };
  const choose = (profileName: string) => {
    setName(profileName);
    const next = saved.profiles[profileName];
    if (next) setProfile(next);
  };
  const remove = () => {
    const profiles = { ...saved.profiles };
    delete profiles[name];
    const store = { active: saved.active === name ? "" : saved.active, profiles };
    saveCorrections(store);
    setSaved(store);
    if (saved.active === name) player.setCorrection(null);
  };

  const doImport = (text: string) => {
    const parsed = parseEqText(text);
    if (!parsed.filters.length) {
      setMessage("No filters found. Paste Equalizer APO, AutoEq (ParametricEQ or GraphicEQ) or REW filter text.");
      return;
    }
    setProfile((p) => ({ ...p, filters: parsed.filters, preampDb: parsed.preampDb }));
    setMessage(`Read ${parsed.filters.length} filters${parsed.skipped.length ? `, skipped ${parsed.skipped.length} lines` : ""}.`);
  };
  const readFile = (input: HTMLInputElement | null, then: (text: string) => void) => {
    const file = input?.files?.[0];
    if (file) void file.text().then(then);
    if (input) input.value = "";
  };
  const download = () => {
    const blob = new Blob([formatEqText(profile, name)], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[^\w -]+/g, "").trim() || "correction"}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const setFilter = (i: number, patch: Partial<CorrectionFilter>) =>
    setProfile((p) => ({ ...p, filters: p.filters.map((f, k) => (k === i ? { ...f, ...patch } : f)) }));
  const crossfeed = profile.crossfeed ?? { enabled: false, levelDb: -6, cutoffHz: 700 };
  const delay = profile.delayMs ?? { left: 0, right: 0 };
  const levels = profile.levelDb ?? { left: 0, right: 0 };

  return (
    <section className="listen-card-block listen-rc">
      <h3>{t("Room and headphone correction")}</h3>
      <p>{t("Measure your speakers with a microphone and let Audiotheca build a correction EQ, or load a parametric EQ file made elsewhere (Equalizer APO, AutoEq headphone profiles, REW filters). It plays after the normal equalizer, on this device only.")}</p>

      <div className="listen-rc-profiles">
        <label>{t("Profile")}
          <input value={name} list="listen-rc-names" onChange={(e) => choose(e.target.value)} />
          <datalist id="listen-rc-names">{Object.keys(saved.profiles).map((n) => <option key={n} value={n} />)}</datalist>
        </label>
        <Button onClick={() => apply()} variant={applied ? "secondary" : "primary"}>{applied ? t("On") : t("Save and apply")}</Button>
        <Button onClick={turnOff} disabled={!saved.active}>{t("Turn off")}</Button>
        {saved.profiles[name] && <Button variant="danger" onClick={remove}>{t("Delete")}</Button>}
        <span className="listen-hint">{saved.active ? `Now on: ${saved.active}` : t("No correction on")}</span>
      </div>

      <details open>
        <summary>{t("Measure")}</summary>
        <div className="listen-form-grid">
          <label>{t("Microphone")}
            <select value={mic} onChange={(e) => setMic(e.target.value)}>
              <option value="">{t("Default input")}</option>
              {mics.map((m) => <option key={m.deviceId} value={m.deviceId}>{m.label || t("Microphone")}</option>)}
            </select>
          </label>
          <label>{t("Speaker")}
            <select value={side} onChange={(e) => setSide(e.target.value as Side)}>
              <option value="both">{t("Both")}</option><option value="left">{t("Left")}</option><option value="right">{t("Right")}</option>
            </select>
          </label>
          <label>{t("Sweep length")}
            <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
              {[3, 6, 10, 15].map((s) => <option key={s} value={s}>{s} s</option>)}
            </select>
          </label>
          <label>{t("Sweep level")}
            <input type="range" min={0.05} max={0.7} step={0.05} value={level} onChange={(e) => setLevel(Number(e.target.value))} /> {Math.round(20 * Math.log10(level))}{" "}{t("dBFS")}
          </label>
        </div>
        <div className="listen-actions">
          <Button onClick={() => void measure()} disabled={busy}>{busy ? t("Measuring…") : t("Measure")}</Button>
          <Button onClick={() => calRef.current?.click()}>{calibration.length ? t("Mic calibration loaded") : t("Load mic calibration")}</Button>
          <Button onClick={() => measRef.current?.click()}>{t("Load a measurement")}</Button>
          {measurements.length > 0 && <Button onClick={() => setMeasurements([])}>{t("Clear")}{" "}{measurements.length} measurement{measurements.length > 1 ? "s" : ""}</Button>}
          <input ref={calRef} type="file" accept=".txt,.cal,.frd,.csv" hidden onChange={(e) => readFile(e.currentTarget, (t) => setCalibration(parseMeasurementText(t)))} />
          <input ref={measRef} type="file" accept=".txt,.frd,.csv" hidden onChange={(e) => readFile(e.currentTarget, (t) => {
            const points = parseMeasurementText(t);
            if (points.length < 10) { setMessage("That file has no frequency and dB columns."); return; }
            setMeasurements((list) => [...list, { label: "imported", side, db: interpolateDb(points, GRID) }]);
          })} />
        </div>
        <p className="listen-hint">{t("Put the microphone where your head is, pointing at the ceiling. Use a measurement microphone for the top end; a phone or laptop mic is fine for bass modes.")}</p>
        {(measured || profile.filters.length > 0) && (
          <>
            <Plot curves={[
              ...(measured ? [{ db: measured, className: "measured", label: "Measured" }] : []),
              { db: targetCurve.map((v) => v + (measured ? measured[GRID.findIndex((f) => f >= 1000)] - targetCurve[GRID.findIndex((f) => f >= 1000)] : 0)), className: "target", label: "Target" },
              ...(predicted ? [{ db: predicted, className: "predicted", label: "With correction" }] : []),
              { db: eqCurve, className: "eq", label: "Correction" },
            ]} />
            <p className="listen-rc-legend"><span className="measured">{t("Measured")}</span> <span className="target">{t("Target")}</span> <span className="predicted">{t("With correction")}</span> <span className="eq">{t("Correction")}</span></p>
          </>
        )}
        <div className="listen-form-grid">
          <label>{t("Smoothing")}
            <select value={smoothing} onChange={(e) => setSmoothing(Number(e.target.value))}>
              <option value={0}>{t("None")}</option><option value={48}>{t("1/48 octave")}</option><option value={12}>1/12</option><option value={6}>1/6</option><option value={3}>1/3</option><option value={1}>{t("1 octave")}</option>
            </select>
          </label>
          <label>{t("Target")}
            <select value={targetName} onChange={(e) => { setTargetName(e.target.value); setTarget(TARGET_PRESETS[e.target.value]); }}>
              {Object.keys(TARGET_PRESETS).map((n) => <option key={n}>{n}</option>)}
            </select>
          </label>
          <label>{t("Tilt (dB per octave)")}
            <input type="number" step={0.1} value={target.tiltDbPerOctave} onChange={(e) => setTarget({ ...target, tiltDbPerOctave: Number(e.target.value) })} />
          </label>
          <label>{t("Bass lift (dB)")}
            <input type="number" step={0.5} value={target.bassDb} onChange={(e) => setTarget({ ...target, bassDb: Number(e.target.value) })} />
          </label>
          <label>{t("Filters")}
            <input type="number" min={1} max={30} value={fit.maxFilters} onChange={(e) => setFit({ ...fit, maxFilters: Number(e.target.value) })} />
          </label>
          <label>{t("Correct from (Hz)")}
            <input type="number" min={15} max={20000} value={fit.minHz} onChange={(e) => setFit({ ...fit, minHz: Number(e.target.value) })} />
          </label>
          <label>{t("Correct up to (Hz)")}
            <input type="number" min={50} max={20000} value={fit.maxHz} onChange={(e) => setFit({ ...fit, maxHz: Number(e.target.value) })} />
            <small>{t("Room correction works best below about 500 Hz. Go higher for headphones or near-field speakers.")}</small>
          </label>
          <label>{t("Largest boost (dB)")}
            <input type="number" min={0} max={12} step={0.5} value={fit.maxBoostDb} onChange={(e) => setFit({ ...fit, maxBoostDb: Number(e.target.value) })} />
          </label>
        </div>
        <Button onClick={autoEq} disabled={!measurements.length}>{t("Make correction")}</Button>
      </details>

      <details>
        <summary>{t("Load or save an EQ file")}</summary>
        <textarea rows={5} value={importText} placeholder={t("Preamp: -6.2 dB\nFilter 1: ON PK Fc 105 Hz Gain -2.1 dB Q 0.70")} onChange={(e) => setImportText(e.target.value)} />
        <div className="listen-actions">
          <Button onClick={() => doImport(importText)} disabled={!importText.trim()}>{t("Read text")}</Button>
          <Button onClick={() => fileRef.current?.click()}>{t("Open file…")}</Button>
          <Button onClick={download} disabled={!profile.filters.length}>{t("Save as Equalizer APO text")}</Button>
          <input ref={fileRef} type="file" accept=".txt,.cfg" hidden onChange={(e) => readFile(e.currentTarget, doImport)} />
        </div>
      </details>

      <details open={profile.filters.length > 0}>
        <summary>{t("Filters (")}{profile.filters.length})</summary>
        <table className="listen-table compact">
          <thead><tr><th>{t("Type")}</th><th>{t("Hz")}</th><th>{t("Gain dB")}</th><th>Q</th><th>{t("Speaker")}</th><th /></tr></thead>
          <tbody>
            {profile.filters.map((f, i) => (
              <tr key={i}>
                <td><select value={f.type} onChange={(e) => setFilter(i, { type: e.target.value as BiquadFilterType })}>{FILTER_TYPES.map((t) => <option key={t}>{t}</option>)}</select></td>
                <td><input type="number" value={f.frequency} min={10} max={22000} onChange={(e) => setFilter(i, { frequency: Number(e.target.value) })} /></td>
                <td><input type="number" value={f.gain} step={0.1} onChange={(e) => setFilter(i, { gain: Number(e.target.value) })} /></td>
                <td><input type="number" value={f.q} step={0.05} min={0.1} onChange={(e) => setFilter(i, { q: Number(e.target.value) })} /></td>
                <td><select value={f.channel ?? "both"} onChange={(e) => setFilter(i, { channel: e.target.value as Side })}><option value="both">{t("Both")}</option><option value="left">{t("Left")}</option><option value="right">{t("Right")}</option></select></td>
                <td><Button size="sm" variant="danger" onClick={() => setProfile((p) => ({ ...p, filters: p.filters.filter((_, k) => k !== i) }))}>✕</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="listen-actions">
          <Button size="sm" onClick={() => setProfile((p) => ({ ...p, filters: [...p.filters, { type: "peaking", frequency: 100, gain: -3, q: 2, channel: "both" }] }))}>{t("Add filter")}</Button>
          <label>{t("Preamp")}{" "}<input type="number" step={0.1} max={0} value={profile.preampDb} onChange={(e) => setProfile({ ...profile, preampDb: Math.min(0, Number(e.target.value)) })} />{" "}{t("dB")}</label>
          <Button size="sm" onClick={() => setProfile({ ...profile, preampDb: safePreamp(profile.filters) })}>{t("Set preamp to avoid clipping")}</Button>
        </div>
      </details>

      <details>
        <summary>{t("Speakers and headphones")}</summary>
        <div className="listen-form-grid">
          <label>{t("Left delay (ms)")}
            <input type="number" min={0} max={50} step={0.1} value={delay.left} onChange={(e) => setProfile({ ...profile, delayMs: { ...delay, left: Number(e.target.value) } })} />
          </label>
          <label>{t("Right delay (ms)")}
            <input type="number" min={0} max={50} step={0.1} value={delay.right} onChange={(e) => setProfile({ ...profile, delayMs: { ...delay, right: Number(e.target.value) } })} />
            <small>{t("Delay the nearer speaker by its extra distance: about 2.9 ms per metre.")}</small>
          </label>
          <label>{t("Left level (dB)")}
            <input type="number" min={-24} max={12} step={0.5} value={levels.left} onChange={(e) => setProfile({ ...profile, levelDb: { ...levels, left: Number(e.target.value) } })} />
          </label>
          <label>{t("Right level (dB)")}
            <input type="number" min={-24} max={12} step={0.5} value={levels.right} onChange={(e) => setProfile({ ...profile, levelDb: { ...levels, right: Number(e.target.value) } })} />
          </label>
          <label><input type="checkbox" checked={crossfeed.enabled} onChange={(e) => setProfile({ ...profile, crossfeed: { ...crossfeed, enabled: e.target.checked } })} />{" "}{t("Headphone crossfeed (less \"inside your head\" stereo)")}</label>
          <label>{t("Crossfeed amount")}
            <select value={crossfeed.levelDb} onChange={(e) => setProfile({ ...profile, crossfeed: { ...crossfeed, levelDb: Number(e.target.value) } })}>
              <option value={-9}>{t("Light (-9 dB)")}</option><option value={-6}>{t("Medium (-6 dB)")}</option><option value={-4.5}>{t("Strong (-4.5 dB)")}</option>
            </select>
          </label>
          <label>{t("Crossfeed cut-off (Hz)")}
            <input type="number" min={300} max={2000} step={50} value={crossfeed.cutoffHz} onChange={(e) => setProfile({ ...profile, crossfeed: { ...crossfeed, cutoffHz: Number(e.target.value) } })} />
          </label>
        </div>
      </details>

      {message && <p role="status">{message}</p>}
    </section>
  );
}
