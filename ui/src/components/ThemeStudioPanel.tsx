import { useState } from "react";
import { useTheme } from "../contexts/ThemeContext";
import { ThemePanel } from "./ThemePanel";
import { Button } from "../ui";

import { t } from "../i18n";
function ThemePreview() {
  const { activeTheme } = useTheme();
  const { bg, text, textMuted, accent, warning, danger, border } = activeTheme.tokens;
  const [contrastPreview, setContrastPreview] = useState(100);

  return (
    <div className="theme-studio-preview" style={{ background: bg, color: text, borderColor: border }}>
      <div className="theme-studio-preview-header" style={{ borderColor: border }}>
        <strong>{t("Live preview")}</strong>
        <span className="theme-studio-preview-name">{activeTheme.name}</span>
      </div>
      <div className="theme-contrast-preview">
        <div className="theme-contrast-swatch" style={{ background: bg, color: text, borderColor: border, filter: `contrast(${contrastPreview / 100})` }}>
          <span style={{ color: accent }}>{t("Accent")}</span>
          <span style={{ color: textMuted }}>{t("Muted")}</span>
        </div>
        <label className="theme-contrast-slider">
          <span className="context-label">{t("Preview contrast")}</span>
          <input type="range" min={70} max={140} value={contrastPreview}
            onChange={(event) => setContrastPreview(event.currentTarget.valueAsNumber)} />
          <span className="count-muted" aria-hidden="true">{contrastPreview}%</span>
        </label>
      </div>
      <div className="theme-studio-preview-body">
        <Button variant="primary" className="theme-studio-sample-btn">
          {t("Primary action")}
        </Button>
        <Button variant="ghost" className="theme-studio-sample-btn">
          {t("Secondary")}
        </Button>
        <div className="stat-grid compact">
          <div className="stat-tile tone-accent">
            <div className="stat-label">{t("Ready")}</div>
            <div className="stat-value">128</div>
          </div>
          <div className="stat-tile tone-warning">
            <div className="stat-label">{t("Review")}</div>
            <div className="stat-value" style={{ color: warning }}>
              12
            </div>
          </div>
          <div className="stat-tile tone-danger">
            <div className="stat-label">{t("Blocked")}</div>
            <div className="stat-value" style={{ color: danger }}>
              3
            </div>
          </div>
        </div>
        <div className="banner dry theme-studio-banner">{t("Dry-run banner sample")}</div>
        <div className="log-lines theme-studio-log">
          <div className="log-line log-info log-kind-scanner">{t("Phase 1a — listing folders…")}</div>
          <div className="log-line log-warn log-kind-engine">{t("Slow NAS read on _projects")}</div>
          <div className="log-line log-error log-kind-job">{t("Permission denied: sample.dll")}</div>
        </div>
      </div>
    </div>
  );
}

/** WYSIWYG theme studio — token editor plus live component preview. */
export function ThemeStudioPanel() {
  return (
    <div className="theme-studio">
      <p className="count-muted">
        {t("Edit tokens on the left; preview updates instantly. Save custom themes for export or import on other machines.")}
      </p>
      <div className="theme-studio-layout">
        <div className="theme-studio-editor">
          <ThemePanel />
        </div>
        <ThemePreview />
      </div>
    </div>
  );
}
