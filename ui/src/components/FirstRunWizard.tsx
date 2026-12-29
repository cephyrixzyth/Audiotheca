import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useState } from "react";
import {
  fetchEnvironment,
  fetchLibraryRoots,
  installEnvironmentDependencies,
  saveLibraryRoots,
} from "../api/client";
import { isTauri } from "../platform";
import type { TabId } from "../types";
import { Button } from "../ui";
import { FolderPicker } from "./FolderPicker";
import { count } from "../utils/format";

import { t } from "../i18n";
const STORAGE_KEY = "audiotheca.firstRunComplete";

interface Props {
  onNavigate: (tab: TabId) => void;
  onComplete: () => void;
}

export function FirstRunWizard({ onNavigate, onComplete }: Props) {
  const [step, setStep] = useState(0);
  const [libraryRoot, setLibraryRoot] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installLog, setInstallLog] = useState<string[]>([]);
  const [depsHealthy, setDepsHealthy] = useState<boolean | null>(null);

  const loadDeps = useCallback(() => {
    fetchEnvironment()
      .then((env) => setDepsHealthy(env.summary.healthy))
      .catch(() => setDepsHealthy(null));
  }, []);

  useEffect(() => {
    fetchLibraryRoots()
      .then((data) => {
        const first = data.roots.find((item) => item.trim());
        if (first) setLibraryRoot(first);
      })
      .catch(() => undefined);
    loadDeps();
  }, [loadDeps]);

  function finish() {
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      /* private mode */
    }
    onComplete();
  }

  async function browseRoot() {
    if (!isTauri()) {
      setPickerOpen(true);
      return;
    }
    // The desktop app runs the API on this computer, so the native dialog's path is the server path.
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: false, title: "Choose library folder", defaultPath: libraryRoot.trim() || undefined });
      if (typeof picked === "string" && picked.trim()) setLibraryRoot(picked);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the folder dialog");
    }
  }

  async function saveRoot() {
    const trimmed = libraryRoot.trim();
    if (!trimmed) {
      setError("Enter the path to your audio library folder.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveLibraryRoots([trimmed]);
      setStep(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save library root");
    } finally {
      setBusy(false);
    }
  }

  async function runInstall(live: boolean) {
    setBusy(true);
    setError(null);
    setInstallLog([]);
    try {
      const res = await installEnvironmentDependencies({
        dry_run: !live,
        confirm_live: live,
      });
      const lines = Array.isArray(res.log) ? res.log.map(String) : [];
      if (live) {
        setInstallLog(lines);
        loadDeps();
      } else {
        setInstallLog([`Preview (${count(res.attempted ?? 0, "action")}):`, ...lines]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Install failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !busy) finish(); }}>
      <Dialog.Portal>
      <Dialog.Overlay className="setup-scrim" />
      <Dialog.Content className="setup-window" onInteractOutside={event => event.preventDefault()}>
        <div className="setup-photo"><img alt="" src={import.meta.env.BASE_URL + "rooms/library.webp"} /></div>
        <div className="setup-content">
        <ol className="setup-steps" aria-label={t("Setup progress")}>
          {["Library", "Tools", "Ready"].map((label, index) => <li key={label} aria-current={step === index ? "step" : undefined}>{label}</li>)}
        </ol>
        <header>
          <Dialog.Title>{t("Welcome to Audiotheca")}</Dialog.Title>
          <Dialog.Description>{t("Choose a library to scan, or open the studio to mix local audio.")}</Dialog.Description>
        </header>

        {error && <div className="error" role="alert">{error}</div>}

        {step === 0 && (
          <section>
            <h3>{t("Library folder")}</h3>
            <p className="count-muted">{t("Where is your audio/plugin library? Scans and live moves stay under this path.")}</p>
            <div className="path-field-row">
              <input
                className="field-input"
                type="text"
                value={libraryRoot}
                onChange={(e) => setLibraryRoot(e.target.value)}
                placeholder="/Volumes/Audio Library"
                aria-label={t("Library root")}
                spellCheck={false}
              />
              <Button variant="secondary" aria-label={t("Choose library folder")} onClick={() => void browseRoot()}>
                {t("Choose…")}
              </Button>
            </div>
            <FolderPicker
              open={pickerOpen}
              onOpenChange={setPickerOpen}
              title={t("Choose library folder")}
              initialPath={libraryRoot}
              onSelect={setLibraryRoot}
            />
            <div className="env-actions u-mt-3" >
              <Button variant="primary" disabled={busy} onClick={() => void saveRoot()}>
                {t("Save & continue")}
              </Button>
              <Button variant="ghost" onClick={() => setStep(1)}>
                {t("Skip for now")}
              </Button>
              <Button variant="secondary" onClick={() => { onNavigate("studio"); finish(); }}>{t("Open studio")}</Button>
            </div>
          </section>
        )}

        {step === 1 && (
          <section>
            <h3>{t("Installed tools")}</h3>
            <p className="count-muted">
              {depsHealthy === true
                ? t("Toolchain looks healthy.")
                : depsHealthy === false
                  ? t("Some tools are missing — install pip packages from the app, or install 7-Zip manually.")
                  : t("Checking toolchain…")}
            </p>
            <div className="env-actions">
              <Button variant="ghost" disabled={busy} onClick={() => void runInstall(false)}>
                {t("Preview install")}
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void runInstall(true)}>
                {t("Install missing dependencies")}
              </Button>
            </div>
            {installLog.length > 0 && (
              <pre className="first-run-log">{installLog.join("\n")}</pre>
            )}
            <p className="count-muted u-mt-3" >
              {t("Or install manually:")}{" "}<code>pip install -r requirements.txt</code>{" "}{t("· 7-Zip from")}{" "}
              <a href="https://www.7-zip.org/" target="_blank" rel="noreferrer">
                7-zip.org
              </a>
            </p>
            <div className="env-actions u-mt-3" >
              <Button variant="primary" onClick={() => setStep(2)}>
                {t("Continue")}
              </Button>
            </div>
          </section>
        )}

        {step === 2 && (
          <section>
            <h3>{t("Choose where to start")}</h3>
            <p className="count-muted">
              {t("Open the Scan tab for a dry-run, or Help for install paths, Docker, and staged live rollout.")}
            </p>
            <div className="env-actions">
              <Button
                variant="ghost"
                onClick={() => {
                  onNavigate("help");
                  finish();
                }}
              >
                {t("Open Help")}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  onNavigate("scan");
                  finish();
                }}
              >
                {t("Start scanning")}
              </Button>
              <Button variant="ghost" onClick={finish}>
                {t("Close")}
              </Button>
            </div>
          </section>
        )}
      </div>
      </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function shouldShowFirstRunWizard(configured: boolean): boolean {
  if (configured) return false;
  try {
    return localStorage.getItem(STORAGE_KEY) !== "1";
  } catch {
    return true;
  }
}
