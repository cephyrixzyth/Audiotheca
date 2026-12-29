import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  browsePresets,
  deleteMarker,
  downloadMarkers,
  downloadPacks,
  fetchCueBatches,
  fetchNotes,
  fetchPackBatches,
  fetchPacks,
  findCueSheets,
  importMarkers,
  indexMidi,
  indexPresets,
  inspectCue,
  midiFile,
  moveUnusedPacks,
  redetectPack,
  saveMarker,
  saveNote,
  savePack,
  searchMidi,
  splitCue,
  undoCueBatch,
  undoPackBatch,
  type CueGaps,
  type CueInfo,
  type CueSheet,
  type FileNotes,
  type Marker,
  type MidiNotes,
  type MidiRow,
  type PackOverview,
  type PackRow,
  type PresetRow,
  type UndoBatch,
} from "../../api/libraryTools";
import { Badge, Button, type BadgeTone } from "../../ui";
import { count } from "../../utils/format";
import { FolderField } from "../FolderField";
import { PathLink } from "../PathLink";
import { useConfirm, WorkIssue, WorkScope } from "../ReviewWorkbench";
import { baseName, clock, size, UndoList, useAction } from "./shared";

import { t as tl } from "../../i18n";
// ── CUE sheets ──────────────────────────────────────────────────────────────

export function CueView() {
  const [folder, setFolder] = useState("");
  const [sheets, setSheets] = useState<CueSheet[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [info, setInfo] = useState<CueInfo | null>(null);
  const [gaps, setGaps] = useState<CueGaps>("append");
  const [format, setFormat] = useState<"flac" | "wav">("flac");
  const [outDir, setOutDir] = useState("");
  const [nameTemplate, setNameTemplate] = useState("{number} {title}");
  const [batches, setBatches] = useState<UndoBatch[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const { confirm, dialog } = useConfirm();
  const reload = useCallback(() => { fetchCueBatches().then((r) => setBatches(r.batches)).catch(() => undefined); }, []);
  useEffect(() => { reload(); }, [reload]);

  async function find(path: string) {
    setFolder(path);
    setInfo(null);
    if (!path) return;
    const found = await run(() => findCueSheets(path));
    if (found) setSheets(found.sheets);
  }
  async function open(sheet: string, mode = gaps) {
    setChosen(sheet);
    const found = await run(() => inspectCue(sheet, mode));
    if (found) setInfo(found);
  }
  function split() {
    if (!chosen || !info) return;
    confirm({
      title: "Split this album?",
      detail: `${count(info.tracks.length, "track")} are written as ${format.toUpperCase()} files and tagged from the sheet. The album file and sheet stay as they are; undo removes the tracks.`,
      action: "Split",
      danger: true,
      run: async () => {
        const result = await splitCue({ path: chosen, format, gaps, out_dir: outDir || undefined, name_template: nameTemplate });
        setMsg(`Wrote ${count(result.tracks, "track")} to ${result.out_dir}.`);
        reload();
      },
    });
  }

  return (
    <section className="health-view">
      {dialog}
      <WorkScope title={tl("CUE sheets")} detail={tl("Find album images with a CUE sheet (beside them or inside a FLAC), see their tracks, and split them into tagged FLAC or WAV tracks, cut to the exact sample. Gaps between tracks can go at the end of the track before (like a CD player), at the start of their own track, or be left out.")} />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      <div className="health-controls">
        <FolderField label={tl("Folder")} value={folder} placeholder={tl("Choose a folder")} onChange={setFolder} onPick={(v) => void find(v)} />
      </div>
      {folder && !sheets.length && !busy && <p className="tools-muted">{tl("No CUE sheets here.")}</p>}
      {sheets.length > 0 && (
        <table className="data-table tools-table">
          <thead><tr><th>{tl("Sheet")}</th><th>{tl("Album")}</th><th>{tl("Tracks")}</th><th /></tr></thead>
          <tbody>
            {sheets.map((s) => (
              <tr key={s.sheet} className={chosen === s.sheet ? "is-selected" : undefined}>
                <td><PathLink path={s.sheet} />{s.embedded && <Badge tone="neutral">{tl("inside the FLAC")}</Badge>}</td>
                <td>{s.error ? <span className="tools-error">{s.error}</span> : s.title}</td>
                <td>{s.tracks ?? ""}</td>
                <td>{!s.error && <Button size="sm" variant="secondary" onClick={() => void open(s.sheet)}>{tl("Open")}</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {info && (
        <div className="tools-card">
          <h4>{info.album.performer} – {info.album.title} <span className="tools-muted">{[info.album.date, info.album.genre].filter(Boolean).join(" · ")}</span></h4>
          <p className="tools-muted">{baseName(info.image)} · {clock(info.duration_s)} · {(info.sample_rate / 1000).toFixed(1)}{" "}{tl("kHz,")}{" "}{info.channels} ch</p>
          <div className="form-grid">
            <label className="form-field"><span>{tl("Gaps")}</span>
              <select className="field-input" value={gaps} onChange={(e) => { const g = e.target.value as CueGaps; setGaps(g); if (chosen) void open(chosen, g); }}>
                <option value="append">{tl("End of the track before")}</option><option value="prepend">{tl("Start of their own track")}</option><option value="drop">{tl("Leave out")}</option>
              </select>
            </label>
            <label className="form-field"><span>{tl("Format")}</span>
              <select className="field-input" value={format} onChange={(e) => setFormat(e.target.value as "flac" | "wav")}><option value="flac">FLAC</option><option value="wav">WAV</option></select>
            </label>
            <label className="form-field"><span>{tl("Track names")}</span><input className="field-input tools-mono" value={nameTemplate} onChange={(e) => setNameTemplate(e.target.value)} /></label>
          </div>
          <FolderField label={tl("Write tracks to (optional)")} value={outDir} placeholder={tl("Beside the album file")} onChange={setOutDir} />
          <table className="data-table tools-table">
            <thead><tr><th>#</th><th>{tl("Title")}</th><th>{tl("Artist")}</th><th>{tl("Start")}</th><th>{tl("Length")}</th><th>{tl("Gap")}</th></tr></thead>
            <tbody>
              {info.tracks.map((t) => (
                <tr key={t.number}><td>{t.number}</td><td>{t.title}{t.hidden && <Badge tone="neutral">{tl("hidden track")}</Badge>}</td><td>{t.performer}</td><td className="tools-num">{clock(t.start)}</td><td className="tools-num">{clock(t.length)}</td><td className="tools-num">{t.gap ? `${t.gap.toFixed(2)} s` : ""}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="health-actions"><Button variant="primary" disabled={busy} onClick={split}>{tl("Split into")}{" "}{count(info.tracks.length, "track")}</Button></div>
        </div>
      )}
      <UndoList batches={batches} undo={async (b) => { const r = await undoCueBatch(b); setMsg(`Removed ${count(r.removed, "track file")}.`); reload(); }} />
    </section>
  );
}

// ── Sample packs ────────────────────────────────────────────────────────────

const LICENCE_TONE: Record<string, BadgeTone> = {
  royalty_free: "success", cc0: "success", cc_by: "accent", cc_by_sa: "accent", cc_by_nd: "accent",
  cc_by_nc: "high", personal: "high", demo: "high", custom: "medium", unknown: "neutral",
};

function PackEditor({ pack, licences, saved }: { pack: PackRow; licences: Record<string, string>; saved: () => void }) {
  const [draft, setDraft] = useState(pack);
  const { busy, error, run } = useAction();
  const field = (key: keyof PackRow, label: string, wide = false) => (
    <label className={`form-field${wide ? " is-wide" : ""}`}><span>{label}</span>
      <input className="field-input" value={String(draft[key] ?? "")} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </label>
  );
  return (
    <div className="tools-card">
      {error && <WorkIssue message={error} />}
      {pack.evidence && <p className="tools-muted">{tl("Found in its license file: “")}{pack.evidence}”</p>}
      {pack.detected_note && <p className="tools-muted">{pack.detected_note}.</p>}
      {pack.licence_files.length > 0 && <p className="tools-muted">{tl("License files:")}{" "}{pack.licence_files.map((f) => <PathLink key={f} path={f} />)}</p>}
      <div className="form-grid">
        <label className="form-field"><span>{tl("License")}</span>
          <select className="field-input" value={draft.licence} onChange={(e) => setDraft({ ...draft, licence: e.target.value })}>
            {Object.entries(licences).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        {field("vendor", "Vendor")}{field("store", "Bought from")}{field("order_ref", "Order number")}{field("purchased", "Purchase date")}{field("price", "Price")}
        {field("attribution", "Credit line", true)}{field("restrictions", "Restrictions", true)}{field("notes", "Notes", true)}
      </div>
      <div className="health-actions">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(async () => { await savePack(pack.folder, draft); saved(); })}>{tl("Save")}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => { await redetectPack(pack.folder); saved(); })}>{tl("Read license files again")}</Button>
      </div>
    </div>
  );
}

export function PacksView() {
  const [root, setRoot] = useState("");
  const [depth, setDepth] = useState(1);
  const [data, setData] = useState<PackOverview | null>(null);
  const [filter, setFilter] = useState<"all" | "unknown" | "noncommercial" | "credit" | "unused">("all");
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [batches, setBatches] = useState<UndoBatch[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const { confirm, dialog } = useConfirm();
  const reloadBatches = useCallback(() => { fetchPackBatches().then((r) => setBatches(r.batches)).catch(() => undefined); }, []);
  useEffect(() => { reloadBatches(); }, [reloadBatches]);
  const load = useCallback(async (path = root, d = depth) => {
    if (!path) return;
    const found = await run(() => fetchPacks(path, d));
    if (found) setData(found);
  }, [root, depth, run]);

  const rows = (data?.packs ?? []).filter((p) =>
    filter === "all" ? true
      : filter === "unknown" ? p.licence === "unknown"
        : filter === "noncommercial" ? ["cc_by_nc", "personal", "demo"].includes(p.licence)
          : filter === "credit" ? ["cc_by", "cc_by_sa", "cc_by_nc", "cc_by_nd"].includes(p.licence)
            : p.usage?.projects === 0);
  const unusedBytes = (data?.packs ?? []).filter((p) => p.usage?.projects === 0).reduce((n, p) => n + p.bytes, 0);

  function moveUnused() {
    const folders = [...picked];
    confirm({
      title: "Move these packs out of the way?",
      detail: `${count(folders.length, "pack")} move to an _Unused folder beside them. Packs a project uses are skipped. You can move them back below.`,
      action: "Move",
      danger: true,
      run: async () => {
        const result = await moveUnusedPacks(folders);
        setMsg(`Moved ${count(result.moved, "pack")}${result.skipped.length ? `; ${result.skipped.length} skipped (${result.skipped[0].error})` : ""}.`);
        setPicked(new Set());
        reloadBatches();
        await load();
      },
    });
  }

  return (
    <section className="health-view">
      {dialog}
      <WorkScope title={tl("Sample packs")} detail={tl("Where each pack came from and what its license allows, read from its license and readme files where it has them. With DAW projects indexed (Automation, Project index), each pack shows the projects that use it, so packs you never use stand out.")} />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      <div className="health-controls">
        <FolderField label={tl("Sample library folder")} value={root} placeholder={tl("Choose the folder that holds your packs")} onChange={setRoot} onPick={(v) => void load(v)} />
        <div className="form-grid">
          <label className="form-field"><span>{tl("Packs are")}</span>
            <select className="field-input" value={depth} onChange={(e) => { const d = Number(e.target.value); setDepth(d); void load(root, d); }}>
              <option value={1}>{tl("Folders inside it")}</option><option value={2}>{tl("Two levels down (vendor / pack)")}</option><option value={3}>{tl("Three levels down")}</option>
            </select>
          </label>
        </div>
        <div className="health-actions">
          <Button variant="secondary" disabled={!root || busy} onClick={() => void load()}>{tl("Refresh")}</Button>
          <Button variant="secondary" disabled={!root} onClick={() => void downloadPacks(root, depth)}>{tl("Export CSV")}</Button>
          {picked.size > 0 && <Button variant="primary" onClick={moveUnused}>{tl("Move")}{" "}{count(picked.size, "pack")}{" "}{tl("to _Unused")}</Button>}
        </div>
      </div>
      {data && (
        <>
          <div className="health-chips">
            {([["all", `All ${data.packs.length}`], ["unknown", `No license on record ${data.flags.unknown_licence}`], ["noncommercial", `No commercial use ${data.flags.no_commercial_use}`],
              ["credit", `Credit required ${data.flags.credit_required}`], ["unused", `Never used ${data.flags.unused}${unusedBytes ? ` (${size(unusedBytes)})` : ""}`]] as const).map(([k, label]) => (
              <button key={k} type="button" className={`chip${filter === k ? " is-active" : ""}`} onClick={() => setFilter(k)}>{label}</button>
            ))}
          </div>
          {!data.projects_indexed && <p className="tools-muted">{tl("No DAW projects are indexed yet, so usage is unknown. Add project folders under Automation, Project index.")}</p>}
          <table className="data-table tools-table">
            <thead><tr><th /><th>{tl("Pack")}</th><th>{tl("Files")}</th><th>{tl("Size")}</th><th>{tl("License")}</th><th>{tl("From")}</th><th>{tl("Projects")}</th><th /></tr></thead>
            <tbody>
              {rows.map((p) => (
                <Fragment key={p.folder}>
                  <tr>
                    <td>{p.usage?.projects === 0 && <input type="checkbox" aria-label={`Pick ${p.name}`} checked={picked.has(p.folder)} onChange={(e) => { const next = new Set(picked); if (e.target.checked) next.add(p.folder); else next.delete(p.folder); setPicked(next); }} />}</td>
                    <td><strong>{p.name}</strong>{p.restrictions && <><br /><span className="tools-muted">{p.restrictions}</span></>}</td>
                    <td className="tools-num">{p.files.toLocaleString()}</td>
                    <td className="tools-num">{size(p.bytes)}</td>
                    <td><Badge tone={LICENCE_TONE[p.licence] ?? "neutral"}>{data.licences[p.licence]}</Badge>{p.licence_source === "detected" && <span className="tools-muted">{" "}{tl("(found)")}</span>}</td>
                    <td>{[p.store, p.vendor].filter(Boolean).join(" · ")}</td>
                    <td>{p.usage ? (p.usage.projects ? <span title={p.usage.names.join(", ")}>{p.usage.projects}{p.usage.by_name_only ? ` (${p.usage.by_name_only} by name)` : ""}</span> : "none") : "—"}</td>
                    <td><Button size="sm" variant="ghost" onClick={() => setOpen(open === p.folder ? null : p.folder)}>{open === p.folder ? tl("Close") : tl("Edit")}</Button></td>
                  </tr>
                  {open === p.folder && (
                    <tr><td colSpan={8}><PackEditor pack={p} licences={data.licences} saved={() => void load()} /></td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </>
      )}
      <UndoList noun="pack" batches={batches} undo={async (b) => { const r = await undoPackBatch(b); setMsg(`Moved ${count(r.restored, "pack")} back.`); reloadBatches(); await load(); }} />
    </section>
  );
}

// ── MIDI library ────────────────────────────────────────────────────────────

const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const noteName = (p: number | null | undefined) => (p === null || p === undefined ? "" : `${NOTE_NAMES[p % 12]}${Math.floor(p / 12) - 1}`);

/** A small piano roll with a Play button that sounds the notes with a simple synth. */
export function MidiRoll({ path }: { path: string }) {
  const [data, setData] = useState<(MidiRow & MidiNotes) | null>(null);
  const [playing, setPlaying] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ctx = useRef<AudioContext | null>(null);
  const { error, run } = useAction();
  useEffect(() => { void run(async () => setData(await midiFile(path))); }, [path, run]);
  useEffect(() => {
    const el = canvas.current;
    if (!el || !data?.notes.length) return;
    const g = el.getContext("2d");
    if (!g) return;
    const end = Math.max(...data.notes.map((n) => n.t + n.d), 1);
    const low = Math.min(...data.notes.map((n) => n.p));
    const high = Math.max(...data.notes.map((n) => n.p));
    const rows = Math.max(12, high - low + 1);
    const style = getComputedStyle(el);
    g.clearRect(0, 0, el.width, el.height);
    g.fillStyle = style.getPropertyValue("--accent") || "#4aa3ff";
    for (const n of data.notes) {
      g.globalAlpha = 0.35 + (n.v / 127) * 0.65;
      g.fillRect((n.t / end) * el.width, el.height - ((n.p - low + 1) / rows) * el.height, Math.max(1, (n.d / end) * el.width), Math.max(2, el.height / rows - 1));
    }
  }, [data]);
  useEffect(() => () => { void ctx.current?.close(); }, []);

  function play() {
    if (!data) return;
    if (playing) { void ctx.current?.close(); ctx.current = null; setPlaying(false); return; }
    const audio = new AudioContext();
    ctx.current = audio;
    const start = audio.currentTime + 0.05;
    const out = audio.createGain();
    out.gain.value = 0.2;
    out.connect(audio.destination);
    for (const n of data.notes.slice(0, 4000)) {
      const at = start + n.t;
      const gain = audio.createGain();
      gain.connect(out);
      if (n.c === 10) {
        const len = Math.max(1, Math.floor(audio.sampleRate * 0.12));
        const buf = audio.createBuffer(1, len, audio.sampleRate);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length) ** (n.p < 40 ? 6 : 2);
        const src = audio.createBufferSource();
        src.buffer = buf;
        src.connect(gain);
        gain.gain.value = n.v / 127;
        src.start(at);
      } else {
        const osc = audio.createOscillator();
        osc.type = "triangle";
        osc.frequency.value = 440 * 2 ** ((n.p - 69) / 12);
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(n.v / 127, at + 0.01);
        gain.gain.setTargetAtTime(0, at + Math.max(0.02, n.d), 0.05);
        osc.connect(gain);
        osc.start(at);
        osc.stop(at + n.d + 0.3);
      }
    }
    setPlaying(true);
    const last = Math.max(...data.notes.map((n) => n.t + n.d));
    window.setTimeout(() => setPlaying(false), (last + 0.5) * 1000);
  }

  if (error) return <WorkIssue message={error} />;
  if (!data) return <p className="tools-muted">{tl("Reading…")}</p>;
  return (
    <div className="tools-midi">
      <canvas ref={canvas} width={480} height={120} className="tools-roll" aria-label={`Piano roll of ${data.name}`} />
      <div className="health-stats">
        <span><strong>{data.bpm ?? "—"}</strong> BPM</span><span>{data.time_signature}</span><span><strong>{data.bars}</strong> bars</span>
        <span>{data.kind}</span>{data.key && <span>{tl("Key")}{" "}<strong>{data.key}</strong></span>}<span>{noteName(data.pitch_low)}–{noteName(data.pitch_high)}</span>
      </div>
      <Button size="sm" variant="secondary" onClick={play}>{playing ? tl("Stop") : tl("Play")}</Button>
      {data.truncated && <p className="tools-muted">{tl("Only the first 20,000 notes are shown.")}</p>}
    </div>
  );
}

export function MidiView() {
  const [root, setRoot] = useState("");
  const [filters, setFilters] = useState({ q: "", kind: "", key: "", bpm_min: "", bpm_max: "", bars: "" });
  const [data, setData] = useState<{ total: number; rows: MidiRow[]; facets: Record<string, Record<string, number>>; indexed: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const search = useCallback(async (path = root, f = filters) => {
    if (!path) return;
    const num = (v: string) => (v ? Number(v) : undefined);
    const found = await run(() => searchMidi({ root: path, q: f.q, kind: f.kind, key: f.key, bpm_min: num(f.bpm_min), bpm_max: num(f.bpm_max), bars: num(f.bars) }));
    if (found) setData(found);
  }, [root, filters, run]);
  async function index(path = root) {
    const result = await run(() => indexMidi(path));
    if (result) setMsg(`Indexed ${count(result.files, "MIDI file")}${result.failed ? `; ${result.failed} could not be read` : ""}.`);
    await search(path);
  }
  const set = (patch: Partial<typeof filters>) => { const next = { ...filters, ...patch }; setFilters(next); void search(root, next); };

  return (
    <section className="health-view">
      <WorkScope title={tl("MIDI files")} detail={tl("Find MIDI loops and songs by tempo, key, length and kind (drums, chords, melody, bass), see them as a piano roll and play them.")} />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      <div className="health-controls">
        <FolderField label={tl("MIDI folder")} value={root} placeholder={tl("Choose a folder")} onChange={setRoot} onPick={(v) => { if (v) void index(v); }} />
        <div className="form-grid">
          <label className="form-field"><span>{tl("Search")}</span><input className="field-input" value={filters.q} onChange={(e) => set({ q: e.target.value })} /></label>
          <label className="form-field"><span>{tl("Kind")}</span>
            <select className="field-input" value={filters.kind} onChange={(e) => set({ kind: e.target.value })}>
              <option value="">{tl("Any")}</option>{["drums", "chords", "melody", "bass"].map((k) => <option key={k} value={k}>{k}{data?.facets.kind?.[k] ? ` (${data.facets.kind[k]})` : ""}</option>)}
            </select>
          </label>
          <label className="form-field"><span>{tl("Key")}</span>
            <select className="field-input" value={filters.key} onChange={(e) => set({ key: e.target.value })}>
              <option value="">{tl("Any")}</option>{Object.entries(data?.facets.key ?? {}).sort().map(([k, n]) => <option key={k} value={k}>{k} ({n})</option>)}
            </select>
          </label>
          <label className="form-field"><span>{tl("BPM from")}</span><input className="field-input" type="number" value={filters.bpm_min} onChange={(e) => set({ bpm_min: e.target.value })} /></label>
          <label className="form-field"><span>{tl("BPM to")}</span><input className="field-input" type="number" value={filters.bpm_max} onChange={(e) => set({ bpm_max: e.target.value })} /></label>
          <label className="form-field"><span>{tl("Bars")}</span><input className="field-input" type="number" value={filters.bars} onChange={(e) => set({ bars: e.target.value })} /></label>
        </div>
        <div className="health-actions"><Button variant="secondary" disabled={!root || busy} onClick={() => void index()}>{tl("Index again")}</Button></div>
      </div>
      {data && (
        <div className="tools-split">
          <table className="data-table tools-table">
            <thead><tr><th>{tl("File")}</th><th>BPM</th><th>{tl("Bars")}</th><th>{tl("Kind")}</th><th>{tl("Key")}</th></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.path} className={selected === r.path ? "is-selected" : undefined} onClick={() => setSelected(r.path)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setSelected(r.path); }}>
                  <td>{r.name}{r.error && <span className="tools-error"> {r.error}</span>}</td>
                  <td className="tools-num">{r.bpm ?? ""}</td><td className="tools-num">{r.bars ?? ""}</td><td>{r.kind ?? ""}</td><td>{r.key ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {selected && <MidiRoll key={selected} path={selected} />}
        </div>
      )}
      {data && <p className="tools-muted">{data.total.toLocaleString()} of {data.indexed.toLocaleString()}{" "}{tl("files match.")}</p>}
    </section>
  );
}

// ── Presets ─────────────────────────────────────────────────────────────────

export function PresetsView() {
  const [root, setRoot] = useState("");
  const [plugin, setPlugin] = useState("");
  const [text, setText] = useState("");
  const [data, setData] = useState<{ plugins: { plugin: string; presets: number; formats: string[] }[]; total: number; rows: PresetRow[]; indexed: number } | null>(null);
  const { busy, error, run } = useAction();
  const browse = useCallback(async (path = root, p = plugin, t = text) => {
    if (!path) return;
    const found = await run(() => browsePresets({ root: path, plugin: p, q: t }));
    if (found) setData(found);
  }, [root, plugin, text, run]);
  async function index(path = root) {
    await run(() => indexPresets(path));
    await browse(path);
  }
  return (
    <section className="health-view">
      <WorkScope title={tl("Presets")} detail={tl("Synth and effect presets found on disk (VST2, VST3, NKS, Audio Unit, Ableton, Bitwig, Vital, u-he and more), grouped by the plugin they belong to, with name, author, category and tags where the file stores them.")} />
      {error && <WorkIssue message={error} />}
      <div className="health-controls">
        <FolderField label={tl("Preset folder")} value={root} placeholder={tl("Choose a folder (for example your Documents or plugin preset folder)")} onChange={setRoot} onPick={(v) => { if (v) void index(v); }} />
        <div className="form-grid">
          <label className="form-field"><span>{tl("Plugin")}</span>
            <select className="field-input" value={plugin} onChange={(e) => { setPlugin(e.target.value); void browse(root, e.target.value, text); }}>
              <option value="">{tl("All plugins")}</option>{data?.plugins.map((p) => <option key={p.plugin} value={p.plugin}>{p.plugin} ({p.presets})</option>)}
            </select>
          </label>
          <label className="form-field"><span>{tl("Search")}</span><input className="field-input" value={text} onChange={(e) => { setText(e.target.value); void browse(root, plugin, e.target.value); }} /></label>
        </div>
        <div className="health-actions"><Button variant="secondary" disabled={!root || busy} onClick={() => void index()}>{tl("Index again")}</Button></div>
      </div>
      {data && (
        <>
          <p className="tools-muted">{data.total.toLocaleString()} of {data.indexed.toLocaleString()}{" "}{tl("presets, for")}{" "}{count(data.plugins.length, "plugin")}.</p>
          <table className="data-table tools-table">
            <thead><tr><th>{tl("Preset")}</th><th>{tl("Plugin")}</th><th>{tl("Format")}</th><th>{tl("Category")}</th><th>{tl("Author")}</th><th>{tl("Tags")}</th></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.path} title={r.path}>
                  <td>{r.name}{r.comment && <><br /><span className="tools-muted">{r.comment}</span></>}</td>
                  <td>{r.plugin}{r.plugin_from === "folder" && <span className="tools-muted">{" "}{tl("(folder)")}</span>}</td>
                  <td>{r.format}</td><td>{r.category ?? ""}</td><td>{r.author ?? ""}</td>
                  <td>{Array.isArray(r.tags) ? r.tags.join(", ") : r.tags ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

// ── Notes and markers (Library inspector) ───────────────────────────────────

export function NotesMarkers({ path, playhead }: { path: string; playhead?: () => number | null }) {
  const [data, setData] = useState<FileNotes | null>(null);
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Marker>({ start: 0, end: null, label: "" });
  const { busy, error, run } = useAction();
  const load = useCallback(() => { void run(async () => { const d = await fetchNotes(path); setData(d); setText(d.text); }); }, [path, run]);
  useEffect(() => { load(); }, [load]);
  if (!data) return error ? <WorkIssue message={error} /> : null;
  const add = async () => {
    await run(() => saveMarker(path, draft));
    setDraft({ start: 0, end: null, label: "" });
    load();
  };
  return (
    <div className="tools-notes">
      {error && <WorkIssue message={error} />}
      <label className="form-field"><span>{tl("Notes")}</span>
        <textarea className="field-input" rows={3} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => { if (text !== data.text) void run(() => saveNote(path, text)); }} placeholder={tl("Only you see these notes")} />
      </label>
      <table className="data-table tools-table">
        <thead><tr><th>{tl("At")}</th><th>{tl("To")}</th><th>{tl("Label")}</th><th /></tr></thead>
        <tbody>
          {data.markers.map((m) => (
            <tr key={m.id}><td className="tools-num">{clock(m.start)}</td><td className="tools-num">{m.end ? clock(m.end) : ""}</td><td>{m.label}{m.note && <span className="tools-muted"> {m.note}</span>}</td>
              <td><Button size="sm" variant="ghost" aria-label={`Delete marker ${m.label}`} onClick={() => void run(async () => { await deleteMarker(path, m.id!); load(); })}>{tl("Delete")}</Button></td></tr>
          ))}
          <tr>
            <td><input className="field-input tools-time" type="number" step={0.1} min={0} aria-label={tl("Marker start in seconds")} value={draft.start} onChange={(e) => setDraft({ ...draft, start: Number(e.target.value) })} /></td>
            <td><input className="field-input tools-time" type="number" step={0.1} min={0} aria-label={tl("Region end in seconds (optional)")} value={draft.end ?? ""} onChange={(e) => setDraft({ ...draft, end: e.target.value ? Number(e.target.value) : null })} /></td>
            <td><input className="field-input" aria-label={tl("Marker label")} value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></td>
            <td>
              {playhead && <Button size="sm" variant="ghost" onClick={() => { const t = playhead(); if (t !== null) setDraft({ ...draft, start: Math.round(t * 10) / 10 }); }}>{tl("Here")}</Button>}
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void add()}>{tl("Add")}</Button>
            </td>
          </tr>
        </tbody>
      </table>
      <div className="health-actions">
        {data.file_markers.length > 0 && <Button size="sm" variant="ghost" onClick={() => void run(async () => { await importMarkers(path, "file"); load(); })}>{tl("Add the")}{" "}{count(data.file_markers.length, "marker")}{" "}{tl("stored in the file")}</Button>}
        <label className="tools-file">{tl("Import Audacity labels…")}{" "}<input type="file" accept=".txt,text/plain" onChange={(e) => { const f = e.target.files?.[0]; if (f) void run(async () => { await importMarkers(path, "audacity", await f.text()); load(); }); }} /></label>
        {data.markers.length > 0 && (
          <select className="field-input tools-export" aria-label={tl("Export markers")} value="" onChange={(e) => { if (e.target.value) void downloadMarkers(path, e.target.value as "csv"); }}>
            <option value="">{tl("Export markers…")}</option><option value="csv">CSV</option><option value="audacity">{tl("Audacity labels")}</option><option value="reaper">{tl("REAPER regions")}</option><option value="cue">{tl("CUE sheet")}</option>
          </select>
        )}
      </div>
    </div>
  );
}
