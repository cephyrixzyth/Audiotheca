import { useRef, useState } from "react";
import { KEY_ACTIONS, bindKey, clearKeys, comboOf, parseOverrides, resetKeys, resolveKeys, showCombo } from "../../studio/keymap";
import type { KeyOverrides } from "../../studio/keymap";
import { Button } from "../../ui";

import { t } from "../../i18n";
/** Lists every studio shortcut and lets people rebind, clear, export and import them. */
export function KeyBindings({ overrides, set }: { overrides: KeyOverrides; set: (o: KeyOverrides) => void }) {
  const [capture, setCapture] = useState("");
  const [note, setNote] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const keys = resolveKeys(overrides);
  const label = (id: string) => KEY_ACTIONS.find((a) => a.id === id)?.label ?? id;
  return (
    <details className="daw-shortcuts">
      <summary>{t("Keyboard shortcuts")}</summary>
      <p className="daw-hint">
        {t("Press")}{" "}<b>{t("Change")}</b>{" "}{t("and then the keys you want. Piano roll: ↑ ↓ transpose, ← → nudge, Q quantizes and Delete removes notes.")}
      </p>
      <table className="daw-keys">
        <tbody>
          {KEY_ACTIONS.map((a) => {
            const list = keys.get(a.id) ?? [];
            const custom = a.id in overrides;
            return (
              <tr key={a.id}>
                <th scope="row">{a.label}</th>
                <td>{list.length ? list.map((k) => <kbd key={k}>{showCombo(k)}</kbd>) : <small className="daw-hint">{t("None")}</small>}</td>
                <td className="daw-keys-actions">
                  {capture === a.id ? (
                    <button
                      type="button"
                      className="daw-button is-on"
                      autoFocus
                      aria-label={`Press the new keys for ${a.label}`}
                      onBlur={() => setCapture("")}
                      onKeyDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.key === "Escape") {
                          setCapture("");
                          return;
                        }
                        const combo = comboOf(e.nativeEvent);
                        if (!combo) return;
                        const r = bindKey(overrides, a.id, combo);
                        set(r.overrides);
                        setNote(r.took ? `${showCombo(combo)} now does ${a.label}; it no longer does ${label(r.took)}.` : `${showCombo(combo)} now does ${a.label}.`);
                        setCapture("");
                      }}
                    >
                      {t("Press keys…")}
                    </button>
                  ) : (
                    <button type="button" className="daw-button" aria-label={`Change shortcut for ${a.label}`} onClick={() => setCapture(a.id)}>
                      {t("Change")}
                    </button>
                  )}
                  {list.length > 0 && (
                    <button type="button" className="daw-mini" aria-label={`Clear shortcut for ${a.label}`} title={t("No shortcut")} onClick={() => set(clearKeys(overrides, a.id))}>
                      ×
                    </button>
                  )}
                  {custom && (
                    <button type="button" className="daw-mini" aria-label={`Reset shortcut for ${a.label}`} title={t("Back to the default")} onClick={() => set(resetKeys(overrides, a.id))}>
                      ↺
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {note && (
        <p className="daw-hint" role="status">
          {note}
        </p>
      )}
      <div className="studio-switches">
        <Button size="sm" variant="ghost" disabled={!Object.keys(overrides).length} onClick={() => set({})}>
          {t("Restore defaults")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(overrides, null, 2)], { type: "application/json" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = "studio-shortcuts.json";
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
          }}
        >
          {t("Export")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => file.current?.click()}>
          {t("Import")}
        </Button>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          aria-label={t("Import shortcuts file")}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (!f) return;
            void f
              .text()
              .then((text) => {
                set(parseOverrides(JSON.parse(text)));
                setNote("Shortcuts imported.");
              })
              .catch(() => setNote("That file is not a shortcuts file."));
          }}
        />
      </div>
    </details>
  );
}
