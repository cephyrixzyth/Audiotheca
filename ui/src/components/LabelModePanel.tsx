import { useEffect, useState } from "react";
import { LABEL_MODE_EVENT, LABEL_MODES, readLabelMode, setLabelMode, type LabelMode } from "../utils/labelMode";

import { t } from "../i18n";
export function LabelModePanel() {
  const [mode, setMode] = useState<LabelMode>(readLabelMode);
  useEffect(() => {
    const sync = () => setMode(readLabelMode());
    window.addEventListener(LABEL_MODE_EVENT, sync);
    return () => window.removeEventListener(LABEL_MODE_EVENT, sync);
  }, []);
  return (
    <fieldset className="label-mode-panel">
      <legend>{t("Labels")}</legend>
      {LABEL_MODES.map((option) => (
        <label key={option.id} className="label-mode-option">
          <input type="radio" name="label-mode" value={option.id} checked={mode === option.id}
            onChange={() => setLabelMode(option.id)} />
          <span>
            <strong>{t(option.name)}</strong>
            <small>{t(option.hint)}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
