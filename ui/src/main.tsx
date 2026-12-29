import { StrictMode, useEffect, useState } from "react";
import { getApiBase, isTauri } from "./platform";
import { LoadingStatus } from "./ui/LoadingStatus";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
// Self-hosted fonts (air-gap friendly — replaces the Google Fonts CDN link).
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import App from "./App";
import { AuthGate } from "./account/AuthGate";
import { ThemeProvider } from "./contexts/ThemeContext";
import { ToastProvider, TooltipProvider } from "./ui";
import { bootstrapTheme } from "./themes/themeEngine";
import { applyLabelMode } from "./utils/labelMode";
import { applyLookPrefs } from "./utils/lookPrefs";
import { registerServiceWorker } from "./pwa";
import "./index.css";
import "./themes/workspaceThemes.css";
import "./themes/gearSkins.css";

import { applyLanguage, t } from "./i18n";
bootstrapTheme();
applyLabelMode();
applyLookPrefs();
void applyLanguage();
registerServiceWorker();

function DesktopStartup() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stopped = false;
    const abort = new AbortController();
    let timer = 0;
    const deadline = Date.now() + 30_000;
    async function connect() {
      try {
        const base = await getApiBase();
        const response = await fetch(`${base}/health`, { signal: abort.signal });
        if (!response.ok || !(await response.json()).engine_version) throw new Error("Service is starting");
        if (!stopped) setReady(true);
      } catch (err) {
        if (stopped) return;
        if (Date.now() < deadline) timer = window.setTimeout(connect, 450);
        else setError(`Could not start the local library service. ${String(err)}`);
      }
    }
    void connect();
    return () => { stopped = true; abort.abort(); window.clearTimeout(timer); };
  }, [attempt]);

  if (ready) return <App />;
  return <main className="desktop-startup">
    <img src={import.meta.env.BASE_URL + "logo.png"} alt="" width={48} height={48} />
    <h1>Audiotheca</h1>
    {error ? <><p role="alert">{error}</p><button onClick={() => { setError(""); setAttempt(n => n + 1); }}>{t("Retry")}</button></> :
      <LoadingStatus>{t("Opening your local workspace…")}</LoadingStatus>}
  </main>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HashRouter>
      <AuthGate>
        <ThemeProvider>
          <TooltipProvider>
            <ToastProvider>
              {isTauri() ? <DesktopStartup /> : <App />}
            </ToastProvider>
          </TooltipProvider>
        </ThemeProvider>
      </AuthGate>
    </HashRouter>
  </StrictMode>,
);
