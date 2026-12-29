import { useEffect, useId, useRef, useState } from "react";
import { EDITABLE_TOKEN_GROUPS, useTheme } from "../contexts/ThemeContext";
import { themeArtwork } from "../themes/presets";
import { isThemeTokenValue } from "../themes/themeEngine";
import type { ThemePreset, ThemeTokens } from "../themes/types";
import { Button, useToast } from "../ui";
import { useConfirm } from "./ReviewWorkbench";
import { GearPanel, RigArt } from "./GearPanel";

import { t } from "../i18n";
function ThemeSwatch({ theme }: { theme: ThemePreset }) {
  const { accent, bg, text, warning, danger } = theme.tokens;
  return (
    <div className="theme-swatch" aria-hidden>
      <span style={{ background: bg }} />
      <span style={{ background: accent }} />
      <span style={{ background: text }} />
      <span style={{ background: warning }} />
      <span style={{ background: danger }} />
    </div>
  );
}

function ThemeCard({
  theme,
  active,
  onSelect,
}: {
  theme: ThemePreset;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={`theme-card${active ? " active" : ""}`}
      onClick={onSelect}
      aria-pressed={active}
      title={theme.description}
    >
      {theme.gear ? <RigArt gear={theme.gear} />
        : <img className="room-card-photo" src={`${import.meta.env.BASE_URL}rooms/${themeArtwork(theme)}.webp`} alt="" />}
      <ThemeSwatch theme={theme} />
      <span className="theme-card-name">{theme.name}</span>
      {theme.builtIn && <span className="theme-card-badge">{t("Built-in")}</span>}
    </button>
  );
}

export function ThemePanel() {
  const { confirm, dialog: confirmDialog } = useConfirm();
  const toast = useToast();
  const {
    activeId,
    activeTheme,
    themes,
    customThemes,
    setActiveTheme,
    saveTheme,
    deleteTheme,
    duplicateAsCustom,
    updateToken,
    exportTheme,
    importTheme,
  } = useTheme();

  const [editorId, setEditorId] = useState<string | null>(null);
  const [customName, setCustomName] = useState("");
  const [importText, setImportText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const bootstrapped = useRef(false);

  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    setEditorId(activeId);
  }, [activeId]);

  const editorTheme = editorId ? themes.find((t) => t.id === editorId) ?? null : null;
  const isCustomEditor = editorTheme && !editorTheme.builtIn;

  function flash(next: string) {
    setMsg(next);
    window.setTimeout(() => setMsg(null), 2500);
  }

  function handleDuplicate() {
    const name = customName.trim() || `${activeTheme.name} Custom`;
    try {
      const dup = duplicateAsCustom(activeId, name);
      saveTheme(dup);
      setEditorId(dup.id);
      setCustomName("");
      flash(`Saved custom theme “${dup.name}”`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not duplicate theme");
    }
  }

  function handleImport() {
    setErr(null);
    try {
      const theme = importTheme(importText.trim());
      setEditorId(theme.id);
      setImportText("");
      flash(`Imported “${theme.name}”`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Import failed");
    }
  }

  function handleFileImport(file: File) {
    setErr(null);
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "");
      setImportText(text);
      try {
        const theme = importTheme(text);
        setEditorId(theme.id);
        flash(`Imported “${theme.name}”`);
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Import failed");
      }
    };
    reader.readAsText(file);
  }

  return (
    <div className="theme-panel">
      {confirmDialog}
      {msg && <div className="banner dry">{msg}</div>}
      {err && <div className="error" role="alert">{err}</div>}

      <div className="theme-panel-toolbar">
        <label className="context-field theme-name-field">
          <span className="context-label">{t("Save copy as")}</span>
          <input
            type="text"
            className="field-input"
            placeholder={`${activeTheme.name} Custom`}
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
          />
        </label>
        <Button variant="ghost" onClick={handleDuplicate}>
          {t("Duplicate & save")}
        </Button>
        <Button variant="ghost" onClick={() => exportTheme(activeId)}>
          {t("Export active")}
        </Button>
        <Button variant="ghost" onClick={() => fileRef.current?.click()}>
          {t("Import file")}
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="theme-file-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFileImport(file);
            e.target.value = "";
          }}
        />
      </div>

      <div className="theme-grid-scroll">
        <div className="theme-grid" role="group" aria-label={t("Theme presets")}>
          {themes.map((theme) => (
            <ThemeCard
              key={theme.id}
              theme={theme}
              active={theme.id === activeId}
              onSelect={() => {
                setActiveTheme(theme.id);
                setEditorId(theme.id);
              }}
            />
          ))}
        </div>
      </div>

      <GearPanel />

      {editorTheme && (
        <div className="theme-editor">
          <header className="theme-editor-header">
            <div>
              <h4>{editorTheme.name}</h4>
              <p className="count-muted">{editorTheme.description}</p>
            </div>
            <div className="theme-editor-actions">
              <Button variant="ghost" onClick={() => exportTheme(editorTheme.id)}>
                {t("Export")}
              </Button>
              {isCustomEditor && (
                <Button
                  variant="danger"
                  onClick={() => {
                    const target = editorTheme;
                    confirm({
                      title: `Delete custom theme “${target.name}”?`,
                      detail: "Export it first if you might want it back.",
                      action: "Delete theme",
                      danger: true,
                      run: () => {
                        deleteTheme(target.id);
                        setEditorId(null);
                        toast({ message: `Deleted theme “${target.name}”.`, undo: () => saveTheme(target) });
                      },
                    });
                  }}
                >
                  {t("Delete")}
                </Button>
              )}
            </div>
          </header>

          {!isCustomEditor && (
            <p className="count-muted theme-editor-hint">
              {t("Built-in presets are read-only. Use")}{" "}<strong>{t("Duplicate & save")}</strong>{" "}{t("to create an editable copy.")}
            </p>
          )}

          <div className="theme-token-groups">
            {EDITABLE_TOKEN_GROUPS.map((group) => (
              <fieldset key={group.label} className="theme-token-group">
                <legend>{group.label}</legend>
                <div className="theme-token-grid">
                  {group.keys.map((key) => (
                    <ThemeTokenField key={editorTheme.id + ":" + key} token={key} value={editorTheme.tokens[key]}
                      disabled={!isCustomEditor} save={(value) => updateToken(editorTheme.id, key, value)} />
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        </div>
      )}

      <details className="theme-import-paste">
        <summary>{t("Paste theme JSON")}</summary>
        <textarea
          className="field-input field-textarea"
          rows={5}
          placeholder={t("{\"format\":\"audiotheca-theme\",\"version\":1,\"theme\":{...}}")}
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
        />
        <Button variant="ghost" disabled={!importText.trim()} onClick={handleImport}>
          {t("Import pasted JSON")}
        </Button>
      </details>

      {customThemes.length > 0 && (
        <p className="count-muted theme-custom-count">
          {customThemes.length}{" "}{t("custom theme")}{customThemes.length === 1 ? "" : "s"}{" "}{t("saved locally.")}
        </p>
      )}
    </div>
  );
}

function ThemeTokenField({ token, value, disabled, save }: {
  token: keyof ThemeTokens; value: string; disabled: boolean; save: (value: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);

  function commit() {
    if (draft === null) return;
    if (!isThemeTokenValue(token, draft)) {
      setInvalid(true);
      return;
    }
    save(draft.trim());
    setDraft(null);
    setInvalid(false);
  }

  return (
    <div className="theme-token-field">
      <label htmlFor={id} className="theme-token-label">{token}</label>
      <input id={id} type="text" className="field-input theme-token-input" value={draft ?? value} disabled={disabled}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? id + "-error" : undefined}
        onChange={(event) => { setDraft(event.target.value); setInvalid(false); }} onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); commit(); }
          if (event.key === "Escape") { setDraft(null); setInvalid(false); }
        }} />
      <input type="color" className="theme-color-picker" value={toHexColor(value)}
        disabled={disabled || !isHexable(value)} aria-label={`Pick color for ${token}`}
        onChange={(event) => { save(event.target.value); setDraft(null); setInvalid(false); }} />
      {invalid && <small id={id + "-error"} className="theme-token-error">{t("Enter a valid CSS value.")}</small>}
    </div>
  );
}

function isHexable(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

function toHexColor(value: string): string {
  if (isHexable(value)) return value;
  return "#000000";
}
