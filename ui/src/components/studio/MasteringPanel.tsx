/**
 * Mastering and mix assistance: a genre- and platform-aware master chain,
 * A/B against reference tracks at matched loudness, loudness-based fader
 * balance, a vocal rider, unmasking, ducking, and printing the mix or a bus
 * to a new track.
 */
import { useMemo, useRef, useState } from "react";
import { BAND_LABELS, DELIVERY_TARGETS, GENRES, checkTarget, genreById, loudnessStats, planMaster, targetById, tonalBalance } from "../../studio/mastering";
import type { Check, LoudnessStats, MasterPlan, TargetId } from "../../studio/mastering";
import { balanceFaders, duckInsert, findMasking, riderPoints, unmaskEq } from "../../studio/mixAssist";
import type { Masking } from "../../studio/mixAssist";
import { MASTER, mapTrack } from "../../studio/model";
import type { Session } from "../../studio/model";
import type { RenderOptions } from "../../studio/engine";

import { t as tl } from "../../i18n";
export type MasteringApi = {
  session: Session;
  change: (next: Session, label: string) => void;
  newId: () => string;
  render: (session: Session, o: RenderOptions) => Promise<AudioBuffer>;
  audio: (id: string) => AudioBuffer | undefined;
  addReference: (file: File) => void;
  /** Plays a reference in place of the mix (gain in dB), or stops it. */
  reference: (buffer: AudioBuffer | null, gainDb: number, active: boolean) => void;
  /** Adds rendered audio as a new track. */
  print: (buffer: AudioBuffer, name: string, at: number) => void;
};

const channels = (b: AudioBuffer) => Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, i) => b.getChannelData(i));
const fmt = (v: number, unit = "") => (Number.isFinite(v) ? v.toFixed(1) + unit : "–");

function Bars({ rows }: { rows: { label: string; values: number[]; className: string }[] }) {
  const all = rows.flatMap((r) => r.values).filter(Number.isFinite);
  const span = Math.max(6, ...all.map(Math.abs));
  return (
    <div className="daw-tonal" role="img" aria-label={tl("Tonal balance by octave band")}>
      {BAND_LABELS.map((b, i) => (
        <div key={b} className="daw-tonal-band">
          {rows.map((r) => (
            <span key={r.label} className={"daw-tonal-bar " + r.className} title={`${r.label} ${b} Hz: ${fmt(r.values[i], " dB")}`}
              style={{ height: `${50 + (Math.max(-span, Math.min(span, r.values[i] || 0)) / span) * 45}%` }} />
          ))}
          <small>{b}</small>
        </div>
      ))}
      <div className="daw-tonal-key">
        {rows.map((r) => (
          <span key={r.label} className={r.className}>
            ■ {r.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function MasteringPanel({ api }: { api: MasteringApi }) {
  const s = api.session;
  const [genre, setGenre] = useState("pop");
  const [target, setTarget] = useState<TargetId>("spotify");
  const [intensity, setIntensity] = useState(0.7);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [analysis, setAnalysis] = useState<{ stats: LoudnessStats; balance: number[]; plan: MasterPlan } | null>(null);
  const [result, setResult] = useState<{ stats: LoudnessStats; checks: Check[] } | null>(null);
  const [refId, setRefId] = useState("");
  const [refInfo, setRefInfo] = useState<{ id: string; lufs: number; balance: number[] } | null>(null);
  const [mixLufs, setMixLufs] = useState<number | null>(null);
  const [match, setMatch] = useState(true);
  const [listening, setListening] = useState<"mix" | "ref">("mix");
  const [lead, setLead] = useState("");
  const [riderTrack, setRiderTrack] = useState("");
  const [range, setRange] = useState(6);
  const [duck, setDuck] = useState({ track: "", key: "", depth: 8 });
  const [masking, setMasking] = useState<Masking[] | null>(null);
  const [printFrom, setPrintFrom] = useState(MASTER);
  const file = useRef<HTMLInputElement>(null);

  const refs = (s.references ?? []).map((id) => s.sources.find((x) => x.id === id)).filter((x) => !!x);
  const currentRef = refs.find((r) => r.id === refId) ?? refs[0];
  const genreProfile = genreById(genre)!;
  const delivery = targetById(target)!;
  const audioTracks = s.tracks.filter((t) => t.kind !== "bus");
  const busses = s.tracks.filter((t) => t.kind === "bus");
  const loop = s.loop.enabled && s.loop.end > s.loop.start ? s.loop : null;

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };
  const renderMix = (session: Session, o: RenderOptions = {}) => api.render(session, { ...(loop ? { from: loop.start, to: loop.end } : {}), ...o });

  const measureRef = (id: string) => {
    const b = api.audio(id);
    if (!b) return null;
    const ch = channels(b);
    const info = { id, lufs: loudnessStats(ch, b.sampleRate).integrated, balance: tonalBalance(ch, b.sampleRate) };
    setRefInfo(info);
    return info;
  };
  const ref = currentRef && refInfo?.id === currentRef.id ? refInfo : null;
  const matchDb = ref && mixLufs !== null && match ? mixLufs - ref.lufs : 0;

  const analyse = (toReference: boolean) =>
    run("Listening to the mix…", async () => {
      const b = await renderMix(s, { bypassMaster: true });
      const ch = channels(b);
      const stats = loudnessStats(ch, b.sampleRate);
      const balance = tonalBalance(ch, b.sampleRate);
      const r = toReference && currentRef ? ref ?? measureRef(currentRef.id) : null;
      const plan = planMaster(balance, stats, genreProfile, r ? r.balance : genreProfile.curve, intensity, api.newId, r && !Number.isFinite(delivery.lufs) ? r.lufs : delivery.lufs, Math.min(genreProfile.ceiling, delivery.truePeak));
      setAnalysis({ stats, balance, plan });
      setResult(null);
    });

  const check = () =>
    run("Checking the master…", async () => {
      const b = await renderMix(s);
      const stats = loudnessStats(channels(b), b.sampleRate);
      setMixLufs(stats.integrated);
      setResult({ stats, checks: checkTarget(stats, delivery) });
    });

  const applyPlan = (replace: boolean) => {
    if (!analysis) return;
    const inserts = replace ? analysis.plan.inserts : [...s.master.inserts, ...analysis.plan.inserts];
    api.change({ ...s, master: { ...s.master, inserts } }, "Master chain from assistant");
    void check();
  };

  const balance = () =>
    run("Measuring each track…", async () => {
      const levels = [];
      for (const t of audioTracks) {
        const b = await renderMix(s, { only: new Set([t.id]), bypassMaster: true });
        levels.push({ id: t.id, lufs: loudnessStats(channels(b), b.sampleRate).integrated, volume: t.volume });
      }
      const faders = balanceFaders(levels, lead || undefined);
      if (!faders.size) throw new Error("No track is loud enough to measure.");
      api.change({ ...s, tracks: s.tracks.map((t) => (faders.has(t.id) ? { ...t, volume: faders.get(t.id)! } : t)) }, "Balance faders by loudness");
    });

  const ride = () =>
    run("Riding the vocal…", async () => {
      const t = s.tracks.find((x) => x.id === riderTrack);
      if (!t) throw new Error("Pick a track to ride.");
      const from = loop?.start ?? 0;
      const b = await renderMix({ ...s, tracks: s.tracks.map((x) => (x.id === t.id ? { ...x, automationMode: "off" } : x)) }, { only: new Set([t.id]), bypassMaster: true });
      const points = riderPoints(channels(b), b.sampleRate, t.volume, from, range);
      if (!points.length) throw new Error("The track is silent here.");
      api.change(mapTrack(s, t.id, (x) => {
        const keep = x.automation.find((l) => l.param === "volume")?.points.filter((p) => p.time < from || p.time > points[points.length - 1].time) ?? [];
        const lane = { id: x.automation.find((l) => l.param === "volume")?.id ?? api.newId(), param: "volume", show: true, points: [...keep, ...points].sort((a, c) => a.time - c.time) };
        return { ...x, automationMode: x.automationMode === "off" ? "read" : x.automationMode, automation: [...x.automation.filter((l) => l.param !== "volume"), lane] };
      }), "Vocal rider");
    });

  const findClashes = () =>
    run("Comparing tracks…", async () => {
      const bands = new Map<string, number[]>();
      for (const t of audioTracks) {
        const b = await renderMix(s, { only: new Set([t.id]), bypassMaster: true });
        bands.set(t.id, tonalBalance(channels(b), b.sampleRate, false));
      }
      setMasking(findMasking(bands).slice(0, 8));
    });

  const name = (id: string) => (id === MASTER ? "Master" : s.tracks.find((t) => t.id === id)?.name ?? "?");
  const stats = analysis?.stats;
  const shown = useMemo(() => {
    const rows = [];
    if (analysis) rows.push({ label: "Mix", values: analysis.balance, className: "is-mix" });
    rows.push({ label: genreProfile.label, values: genreProfile.curve, className: "is-target" });
    if (ref) rows.push({ label: "Reference", values: ref.balance, className: "is-ref" });
    return rows;
  }, [analysis, genreProfile, ref]);

  return (
    <section className="daw-mastering" aria-label={tl("Mastering assistant")} aria-busy={!!busy}>
      {(busy || error) && <p className={error ? "daw-error" : "daw-busy"} role="status">{error || busy}</p>}
      <fieldset>
        <legend>{tl("Master for a genre and platform")}</legend>
        <span className="daw-fx-row">
          <label>
            {tl("Genre")}{" "}
            <select aria-label={tl("Genre")} value={genre} onChange={(e) => setGenre(e.target.value)}>
              {GENRES.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            {tl("Platform")}{" "}
            <select aria-label={tl("Platform target")} value={target} onChange={(e) => setTarget(e.target.value as TargetId)}>
              {DELIVERY_TARGETS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            {tl("Strength")}{" "}<input type="range" aria-label={tl("Strength")} min={0} max={1.5} step={0.05} value={intensity} onChange={(e) => setIntensity(e.target.valueAsNumber)} /> {Math.round(intensity * 100)}%
          </label>
        </span>
        <span className="daw-fx-row">
          <button type="button" className="daw-mini" disabled={!!busy || !s.tracks.length} onClick={() => void analyse(false)}>
            {tl("Suggest a master chain")}
          </button>
          <button type="button" className="daw-mini" disabled={!!busy || !currentRef} onClick={() => void analyse(true)} title={currentRef ? "" : tl("Add a reference track first")}>
            {tl("Match the reference's tone")}
          </button>
          <button type="button" className="daw-mini" disabled={!!busy || !s.tracks.length} onClick={() => void check()}>
            {tl("Check the master")}
          </button>
          <small>{loop ? tl("Uses the loop.") : tl("Uses the whole session.")}</small>
        </span>
        <Bars rows={shown} />
        {analysis && stats && (
          <div className="daw-plan">
            <p>
              {tl("Before the master:")}{" "}{fmt(stats.integrated, " LUFS")}{tl(", true peak")}{" "}{fmt(stats.truePeak, " dBTP")}{tl(", range")}{" "}{fmt(stats.range, " LU")}.
            </p>
            <ul>
              {analysis.plan.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
            <span className="daw-fx-row">
              <button type="button" className="daw-mini" onClick={() => applyPlan(true)}>
                {tl("Replace master inserts")}
              </button>
              <button type="button" className="daw-mini" onClick={() => applyPlan(false)}>
                {tl("Add after current inserts")}
              </button>
            </span>
          </div>
        )}
        {result && (
          <ul className="daw-checks" aria-label={"Checks for " + delivery.label}>
            <li>
              {tl("Master:")}{" "}{fmt(result.stats.integrated, " LUFS")}{tl(", true peak")}{" "}{fmt(result.stats.truePeak, " dBTP")}
            </li>
            {result.checks.map((c) => (
              <li key={c.label} className={c.ok ? "is-ok" : "is-fail"}>
                {c.ok ? "✓" : "✗"} {c.label}: {c.value}{" "}{tl("(want")}{" "}{c.want})
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <fieldset>
        <legend>{tl("Reference tracks")}</legend>
        <span className="daw-fx-row">
          <select aria-label={tl("Reference track")} value={currentRef?.id ?? ""} onChange={(e) => {
            setRefId(e.target.value);
            measureRef(e.target.value);
            if (listening === "ref") api.reference(api.audio(e.target.value) ?? null, matchDb, true);
          }}>
            {!refs.length && <option value="">{tl("No reference yet")}</option>}
            {refs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <button type="button" className="daw-mini" onClick={() => file.current?.click()}>
            {tl("Add reference…")}
          </button>
          <input ref={file} type="file" accept="audio/*" hidden onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) api.addReference(f);
          }} />
          {currentRef && (
            <button type="button" className="daw-mini" onClick={() => {
              api.reference(null, 0, false);
              setListening("mix");
              api.change({ ...s, references: (s.references ?? []).filter((r) => r !== currentRef.id) }, "Remove reference");
            }}>
              {tl("Remove")}
            </button>
          )}
        </span>
        {currentRef && (
          <>
            <span className="daw-fx-row" role="group" aria-label={tl("Listen to")}>
              <button type="button" className={"daw-mini" + (listening === "mix" ? " is-on" : "")} aria-pressed={listening === "mix"} onClick={() => {
                setListening("mix");
                api.reference(api.audio(currentRef.id) ?? null, matchDb, false);
              }}>
                {tl("A: Mix")}
              </button>
              <button type="button" className={"daw-mini" + (listening === "ref" ? " is-on" : "")} aria-pressed={listening === "ref"} onClick={async () => {
                const info = ref ?? measureRef(currentRef.id);
                let mix = mixLufs;
                if (match && mix === null) {
                  const b = await renderMix(s);
                  mix = loudnessStats(channels(b), b.sampleRate).integrated;
                  setMixLufs(mix);
                }
                setListening("ref");
                api.reference(api.audio(currentRef.id) ?? null, match && info && mix !== null ? mix - info.lufs : 0, true);
              }}>
                {tl("B: Reference")}
              </button>
              <label className="daw-check">
                <input type="checkbox" checked={match} onChange={(e) => setMatch(e.target.checked)} />
                {tl("Match loudness")}
              </label>
            </span>
            <small>
              {tl("Reference")}{" "}{ref ? fmt(ref.lufs, " LUFS") : tl("not measured")}
              {mixLufs !== null ? ` · mix ${fmt(mixLufs, " LUFS")}` : ""}
              {match && ref && mixLufs !== null ? ` · reference plays ${matchDb >= 0 ? "+" : ""}${matchDb.toFixed(1)} dB` : ""}{tl(". The reference plays in time with the timeline, in place of the mix.")}
            </small>
          </>
        )}
      </fieldset>

      <fieldset>
        <legend>{tl("Mix helpers")}</legend>
        <span className="daw-fx-row">
          <label>
            {tl("Lead")}{" "}
            <select aria-label={tl("Lead track")} value={lead} onChange={(e) => setLead(e.target.value)}>
              <option value="">{tl("None")}</option>
              {audioTracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="daw-mini" disabled={!!busy || !audioTracks.length} onClick={() => void balance()}>
            {tl("Balance faders by loudness")}
          </button>
        </span>
        <span className="daw-fx-row">
          <select aria-label={tl("Track to ride")} value={riderTrack} onChange={(e) => setRiderTrack(e.target.value)}>
            <option value="">{tl("Track to ride…")}</option>
            {audioTracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <label>
            {tl("Range")}{" "}<input type="number" aria-label={tl("Rider range")} min={1} max={12} step={0.5} value={range} onChange={(e) => setRange(Math.max(1, Math.min(12, e.target.valueAsNumber || 6)))} />{" "}{tl("dB")}
          </label>
          <button type="button" className="daw-mini" disabled={!!busy || !riderTrack} onClick={() => void ride()}>
            {tl("Write rider automation")}
          </button>
        </span>
        <span className="daw-fx-row">
          <select aria-label={tl("Track to duck")} value={duck.track} onChange={(e) => setDuck({ ...duck, track: e.target.value })}>
            <option value="">{tl("Duck this track…")}</option>
            {s.tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select aria-label={tl("Under this track")} value={duck.key} onChange={(e) => setDuck({ ...duck, key: e.target.value })}>
            <option value="">{tl("…under this track")}</option>
            {s.tracks.filter((t) => t.id !== duck.track).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <button type="button" className="daw-mini" disabled={!duck.track || !duck.key} onClick={() =>
            api.change(mapTrack(s, duck.track, (t) => ({ ...t, inserts: [...t.inserts, duckInsert(api.newId(), duck.key, duck.depth)] })), "Auto duck")}>
            {tl("Add ducking")}
          </button>
        </span>
        <span className="daw-fx-row">
          <button type="button" className="daw-mini" disabled={!!busy || audioTracks.length < 2} onClick={() => void findClashes()}>
            {tl("Find frequency clashes")}
          </button>
        </span>
        {masking && (
          <ul className="daw-checks" aria-label={tl("Frequency clashes")}>
            {!masking.length && <li className="is-ok">{tl("No strong clashes between tracks.")}</li>}
            {masking.map((m, i) => (
              <li key={i}>
                {name(m.louder)} and {name(m.quieter)} at {m.label}{" "}{tl("Hz")}{" "}
                <button type="button" className="daw-mini" onClick={() => {
                  api.change(mapTrack(s, m.quieter, (t) => ({ ...t, inserts: [...t.inserts, unmaskEq(api.newId(), m)] })), "Unmask");
                  setMasking(masking.filter((x) => x !== m));
                }}>
                  {tl("Cut")}{" "}{name(m.quieter)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <fieldset>
        <legend>{tl("Print to a new track")}</legend>
        <span className="daw-fx-row">
          <select aria-label={tl("Print source")} value={printFrom} onChange={(e) => setPrintFrom(e.target.value)}>
            <option value={MASTER}>{tl("The whole mix")}</option>
            {busses.map((t) => (
              <option key={t.id} value={t.id}>
                {tl("Bus:")}{" "}{t.name}
              </option>
            ))}
            {audioTracks.map((t) => (
              <option key={t.id} value={t.id}>
                {tl("Track:")}{" "}{t.name}
              </option>
            ))}
          </select>
          <button type="button" className="daw-mini" disabled={!!busy || !s.tracks.length} onClick={() =>
            void run("Printing…", async () => {
              const feeders = printFrom === MASTER ? undefined : new Set([printFrom, ...s.tracks.filter((t) => t.output === printFrom || t.sends.some((x) => x.target === printFrom)).map((t) => t.id)]);
              const b = await renderMix(s, feeders ? { only: feeders, bypassMaster: true } : {});
              api.print(b, `${name(printFrom)} (printed)`, loop?.start ?? 0);
            })}>
            {tl("Print")}{" "}{loop ? tl("the loop") : tl("the session")}
          </button>
        </span>
        <small>{tl("Prints in place, so the new track lines up with the original. Mute the originals to compare.")}</small>
      </fieldset>
    </section>
  );
}
