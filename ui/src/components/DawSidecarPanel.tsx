import { useCallback, useState } from "react";
import { exportDawSideBlueprint, installDawSidecar } from "../api/client";
import { getApiBase } from "../platform";
import { Button } from "../ui";
import { useConfirm } from "./ReviewWorkbench";

import { t } from "../i18n";
export function DawSidecarPanel() {
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [installLog, setInstallLog] = useState<string[]>([]);

  const resolveApiBase = useCallback(async () => {
    const base = await getApiBase();
    if (base.startsWith("http")) return base;
    // Browser/Vite proxy path "/api" — plugin needs an absolute localhost URL.
    return "http://127.0.0.1:8787/api";
  }, []);

  const exportBlueprint = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const apiBase = await resolveApiBase();
      const payload = await exportDawSideBlueprint(undefined, apiBase);
      setResult(payload);
      const lines = Array.isArray(payload.log) ? payload.log.map(String) : [];
      setInstallLog(lines);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [resolveApiBase]);

  const runInstall = useCallback(
    async (live: boolean) => {
      setBusy(true);
      setError(null);
      setInstallLog([]);
      try {
        const apiBase = await resolveApiBase();
        const payload = await installDawSidecar({
          dry_run: !live,
          confirm_live: live,
          copy_to_system: true,
          api_base: apiBase,
          timeout_sec: 45 * 60,
        });
        setResult(payload);
        const lines = Array.isArray(payload.log) ? payload.log.map(String) : [];
        setInstallLog(lines);
        if (payload.error) {
          setError(String(payload.error));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [resolveApiBase],
  );

  const instructions = (result?.install_instructions as string[] | undefined) ?? [];
  const showPanel = result != null || installLog.length > 0;

  return (
    <div className="env-section">
      {confirmDialog}
      <h3>{t("DAW Sidecar (VST3 / AU)")}</h3>
      <p className="muted">
        {t("Export the Audiotheca Sidecar plugin (VST3/AU) to build with JUCE. In your DAW it searches this library, previews hits on the track and lets you drag them onto the timeline. Use")}{" "}<strong>{t("Auto-install")}</strong>{" "}{t("to export (if needed), compile with CMake, and copy VST3 (plus AU on macOS) into your system plugin folder. Requires CMake 3.22+, a C++17 compiler, and JUCE 7. Builds time out after 45 minutes.")}
      </p>
      <div className="btn-row">
        <Button variant="primary" disabled={busy} onClick={() => void exportBlueprint()}>
          {busy ? t("Working…") : t("Export blueprint")}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => void runInstall(false)}>
          {t("Preview auto-install")}
        </Button>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => {
            confirm({
              title: "Build and install the DAW sidecar?",
              detail: "This runs CMake and can take several minutes (it stops after 45 minutes).",
              action: "Build and install",
              run: () => runInstall(true),
            });
          }}
        >
          {t("Auto-install VST3/AU")}
        </Button>
      </div>
      {error && <p className="error-text">{error}</p>}
      {showPanel && (
        <div className="log-panel u-mt-3" >
          {result && (
            <>
              <div>
                <strong>{t("Plugin directory:")}</strong> {String(result.plugin_dir ?? "")}
              </div>
              <div>
                <strong>{t("Build script:")}</strong> {String(result.build_script ?? "")}
              </div>
              {result.built === true && (
                <div>
                  <strong>{result.installed_vst3 ? t("Installed VST3:") : t("Built VST3 (not installed):")}</strong>{" "}
                  {String(result.installed_vst3 || result.artefacts_dir || "see build log")}
                </div>
              )}
              {Array.isArray(result.install_errors) &&
                result.install_errors.map((line) => (
                  <p key={String(line)} className="error-text">
                    {String(line)}
                  </p>
                ))}
              {Boolean(result.installed_au) && (
                <div>
                  <strong>{t("Installed AU:")}</strong> {String(result.installed_au)}
                </div>
              )}
            </>
          )}
          {instructions.length > 0 && (
            <ol style={{ marginTop: "0.5rem", paddingLeft: "1.25rem" }}>
              {instructions.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
          )}
          {installLog.length > 0 && (
            <pre className="env-install-log u-mt-2" >
              {installLog.join("\n")}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
