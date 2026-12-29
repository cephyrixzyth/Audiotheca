import { useRef, useState } from "react";
import { Dialog } from "../../ui/Dialog";
import { Button } from "../../ui";
import { PROJECT_ACCEPT, PROJECT_FORMATS, SUPPORT_LABEL, formatFor, parseProject } from "../../studio/import";
import type { ImportedProject } from "../../studio/import";
import { findInLibrary, matchMedia } from "../../studio/import/resolve";
import type { MediaStatus } from "../../studio/import/resolve";
import type { ReportLine } from "../../studio/import/types";

import { t } from "../../i18n";
export type ImportMode = "open" | "add";
export type ImportDialogApi = {
  open: boolean;
  close: () => void;
  /** Builds the session from the project and its audio; resolves to the final report. */
  run: (p: ImportedProject, media: MediaStatus[], mode: ImportMode) => Promise<ReportLine[]>;
  /** Searches the library for audio by name; rejects when there is no library. */
  search: (name: string) => Promise<{ name: string; path: string }[]>;
  /** Standard MIDI files go through the regular MIDI import. */
  importMidi: (file: File) => void;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ICON: Record<ReportLine["level"], string> = { ok: "✓", partial: "◐", skipped: "–", info: "i" };
const FROM: Record<MediaStatus["from"], string> = { embedded: "In the project file", added: "Added file", library: "Found in the library", missing: "Not found yet" };

/** The "Import from another DAW" dialog: pick a project, gather its audio, import, then read the report. */
export function ImportDialog({ api }: { api: ImportDialogApi }) {
  const [project, setProject] = useState<ImportedProject | null>(null);
  const [fileName, setFileName] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [media, setMedia] = useState<MediaStatus[]>([]);
  const [mode, setMode] = useState<ImportMode>("open");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [report, setReport] = useState<ReportLine[] | null>(null);
  const [showFormats, setShowFormats] = useState(false);
  const projectInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const audioInput = useRef<HTMLInputElement>(null);
  const audioFolderInput = useRef<HTMLInputElement>(null);

  function reset() {
    setProject(null);
    setFiles([]);
    setMedia([]);
    setReport(null);
    setError("");
    setFileName("");
  }
  async function lookUp(p: ImportedProject, statuses: MediaStatus[]) {
    if (!statuses.some((s) => s.from === "missing")) return statuses;
    setBusy("Looking for audio in the library…");
    try {
      return await findInLibrary(statuses, api.search, (done, total) => setBusy(`Looking for audio in the library… ${done}/${total}`));
    } finally {
      setBusy("");
      void p;
    }
  }
  async function load(file: File, others: File[]) {
    reset();
    setFileName(file.name);
    if (formatFor(file.name)?.id === "midi") {
      api.importMidi(file);
      api.close();
      return;
    }
    setBusy("Reading " + file.name + "…");
    try {
      const rel = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const p = await parseProject(file.name, bytes, others.map(rel));
      setProject(p);
      setFiles(others);
      setMedia(await lookUp(p, matchMedia(p, others)));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }
  /** A picked folder: the project is the best-supported project file in it; the rest may be its audio. */
  async function loadFolder(list: File[]) {
    const rel = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    const logic = list.find((f) => /\.logicx\//i.test(rel(f)));
    if (logic) {
      const name = rel(logic).split("/").find((x) => /\.logicx$/i.test(x)) ?? "Project.logicx";
      return load(new File([], name), list);
    }
    const rank = (f: File) => {
      const fmt = formatFor(f.name);
      if (!fmt || fmt.id === "midi") return 99;
      return PROJECT_FORMATS.indexOf(fmt) + rel(f).split("/").length * 0.01 + (/backup|bak|autosave/i.test(rel(f)) ? 50 : 0);
    };
    const best = list.filter((f) => rank(f) < 99).sort((a, b) => rank(a) - rank(b))[0];
    if (!best) {
      setError("No project file was found in that folder.");
      return;
    }
    return load(best, list.filter((f) => f !== best));
  }
  async function addAudio(list: File[]) {
    if (!project || !list.length) return;
    const all = [...files, ...list];
    setFiles(all);
    setMedia(await lookUp(project, matchMedia(project, all, media)));
  }
  async function run() {
    if (!project) return;
    setBusy("Importing…");
    setError("");
    try {
      setReport(await api.run(project, media, mode));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }
  const missing = media.filter((m) => m.from === "missing").length;
  const clipCount = project?.tracks.reduce((n, t) => n + t.clips.length, 0) ?? 0;
  const folderProps = { webkitdirectory: "", directory: "" } as Record<string, string>;

  return (
    <Dialog
      open={api.open}
      onOpenChange={(o) => {
        if (!o && !busy) {
          api.close();
          reset();
        }
      }}
      title={t("Import from another DAW")}
      layerClassName="daw-import-layer"
      description={t("Open a project from another app in Studio. Studio reads the arrangement where the format allows and tells you what came across.")}
      footer={
        <div className="daw-import-footer">
          {report ? (
            <>
              <Button size="sm" onClick={() => void navigator.clipboard?.writeText(report.map((l) => ICON[l.level] + " " + l.text).join("\n"))}>
                {t("Copy report")}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  api.close();
                  reset();
                }}
              >
                {t("Done")}
              </Button>
            </>
          ) : (
            <>
              <Button disabled={!!busy} onClick={() => (project ? reset() : api.close())}>
                {project ? t("Choose another") : t("Cancel")}
              </Button>
              <Button variant="primary" disabled={!project || !!busy || !project.tracks.length} onClick={() => void run()}>
                {missing && project?.support !== "media" ? `Import without ${missing} missing file${missing === 1 ? "" : "s"}` : t("Import")}
              </Button>
            </>
          )}
        </div>
      }
    >
      <div className="daw-import">
        <input className="studio-hidden" type="file" ref={projectInput} accept={PROJECT_ACCEPT} aria-label={t("Project file to import")}
          onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (f) void load(f, []); }} />
        <input className="studio-hidden" type="file" ref={folderInput} multiple aria-label={t("Project folder to import")} {...folderProps}
          onChange={(e) => { const l = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; if (l.length) void loadFolder(l); }} />
        <input className="studio-hidden" type="file" ref={audioInput} multiple accept="audio/*,.wav,.aif,.aiff,.flac,.mp3,.ogg,.m4a,.caf" aria-label={t("Audio files for the project")}
          onChange={(e) => { const l = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void addAudio(l); }} />
        <input className="studio-hidden" type="file" ref={audioFolderInput} multiple aria-label={t("Audio folder for the project")} {...folderProps}
          onChange={(e) => { const l = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void addAudio(l); }} />

        {!project && !report && (
          <>
            <div className="daw-import-pick">
              <Button variant="primary" disabled={!!busy} onClick={() => projectInput.current?.click()}>{t("Choose project file…")}</Button>
              <Button disabled={!!busy} onClick={() => folderInput.current?.click()} title={t("A project folder with its audio, or a package such as a Logic project")}>{t("Choose project folder…")}</Button>
            </div>
            <p className="daw-hint">{t("Choosing the whole project folder lets Studio find the audio the project uses in one step.")}</p>
            <button type="button" className="daw-link" onClick={() => setShowFormats((s) => !s)} aria-expanded={showFormats}>
              {showFormats ? t("Hide") : t("Show")}{" "}{t("supported formats")}
            </button>
            {showFormats && (
              <table className="daw-import-formats">
                <thead><tr><th>{t("Format")}</th><th>{t("Support")}</th><th>{t("What comes across")}</th></tr></thead>
                <tbody>
                  {PROJECT_FORMATS.map((f) => (
                    <tr key={f.id}>
                      <td>{f.label}<small>{f.extensions.join(" ")}</small></td>
                      <td><span className={"daw-support is-" + f.support}>{SUPPORT_LABEL[f.support]}</span></td>
                      <td>{f.what}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}

        {busy && <p role="status" className="daw-import-busy">{busy}</p>}
        {error && <p role="alert" className="studio-error">{error}</p>}

        {project && !report && (
          <>
            <div className="daw-import-summary">
              <div>
                <strong>{project.name}</strong>
                <small>{fileName}</small>
              </div>
              <span className={"daw-support is-" + project.support}>{project.format} · {SUPPORT_LABEL[project.support]}</span>
            </div>
            <p className="daw-import-counts">
              {project.tracks.length} track{project.tracks.length === 1 ? "" : "s"} · {clipCount} clip{clipCount === 1 ? "" : "s"}
              {project.tempo ? ` · ${Math.round(project.tempo * 100) / 100} BPM` : ""}
              {project.markers.length ? ` · ${project.markers.length} markers` : ""}
            </p>
            <ul className="daw-import-report" aria-label={t("What Studio found")}>
              {project.report.map((l, i) => (
                <li key={i} className={"is-" + l.level}><span aria-hidden="true">{ICON[l.level]}</span>{l.text}</li>
              ))}
            </ul>
            {media.length > 0 && (
              <section className="daw-import-media" aria-label={t("Audio files")}>
                <header>
                  <h4>{t("Audio files (")}{media.length - missing} of {media.length}{" "}{t("found)")}</h4>
                  <span>
                    <Button size="sm" onClick={() => audioFolderInput.current?.click()}>{t("Add folder…")}</Button>
                    <Button size="sm" onClick={() => audioInput.current?.click()}>{t("Add files…")}</Button>
                  </span>
                </header>
                <ul>
                  {media.map((m) => (
                    <li key={m.ref.key} className={"is-" + m.from} title={m.ref.path ?? m.ref.name}>
                      <span>{m.ref.name}</span>
                      <small>{m.from === "library" ? FROM.library + " · " + m.libraryPath : FROM[m.from]}</small>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <fieldset className="daw-import-mode">
              <legend>{t("Bring it in")}</legend>
              <label><input type="radio" name="import-mode" checked={mode === "open"} onChange={() => setMode("open")} />{" "}{t("As a new session (Undo brings this one back)")}</label>
              <label><input type="radio" name="import-mode" checked={mode === "add"} onChange={() => setMode("add")} />{" "}{t("Into this session at the playhead")}</label>
            </fieldset>
          </>
        )}

        {report && (
          <>
            <p className="daw-import-done" role="status">{t("Imported")}{" "}{fileName}{t(". Here is what came across:")}</p>
            <ul className="daw-import-report" aria-label={t("Import report")}>
              {report.map((l, i) => (
                <li key={i} className={"is-" + l.level}><span aria-hidden="true">{ICON[l.level]}</span>{l.text}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Dialog>
  );
}
