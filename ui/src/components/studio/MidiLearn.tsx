import { useState } from "react";
import { controlTargets, forgetMapping, mappingLabel } from "../../studio/midiMap";
import type { Session } from "../../studio/model";
import { Button } from "../../ui";

import { t } from "../../i18n";
/**
 * MIDI learn: pick a control, press Learn and move a knob or fader on the
 * controller. The binding is saved with the session.
 */
export function MidiLearn({
  session: s,
  learning,
  learn,
  change,
}: {
  session: Session;
  /** The control waiting for a knob, if any. */
  learning: { strip: string; param: string } | null;
  learn: (target: { strip: string; param: string } | null) => void;
  change: (next: Session, label: string) => void;
}) {
  const targets = controlTargets(s);
  const [strip, setStrip] = useState(targets[0]?.strip ?? "");
  const target = targets.find((t) => t.strip === strip) ?? targets[0];
  const [param, setParam] = useState("volume");
  const info = target?.params.find((p) => p.param === param) ?? target?.params[0];
  const maps = s.midiMap ?? [];
  return (
    <details className="daw-midi-learn">
      <summary>{t("MIDI controller mappings")}{maps.length ? ` · ${maps.length}` : ""}</summary>
      <div className="daw-midi-learn-pick">
        <label className="daw-field">
          <span>{t("Strip")}</span>
          <select aria-label={t("Control strip")} value={target?.strip ?? ""} onChange={(e) => setStrip(e.target.value)}>
            {targets.map((t) => (
              <option key={t.strip} value={t.strip}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="daw-field">
          <span>{t("Control")}</span>
          <select aria-label={t("Control to map")} value={info?.param ?? ""} onChange={(e) => setParam(e.target.value)}>
            {target?.params.map((p) => (
              <option key={p.param} value={p.param}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {learning ? (
          <Button size="sm" variant="primary" onClick={() => learn(null)}>
            {t("Cancel learn")}
          </Button>
        ) : (
          <Button size="sm" disabled={!target || !info} onClick={() => target && info && learn({ strip: target.strip, param: info.param })}>
            {t("Learn")}
          </Button>
        )}
      </div>
      {learning && (
        <p className="daw-hint" role="status">
          {t("Move a knob, fader or button on your controller to map")}{" "}{mappingLabel(s, { id: "", channel: -1, cc: 0, ...learning })}.
        </p>
      )}
      {maps.length > 0 && (
        <ul className="daw-midi-maps" aria-label={t("MIDI mappings")}>
          {maps.map((m) => (
            <li key={m.id}>
              <span>
                CC {m.cc}
                {m.channel >= 0 ? ` · ch ${m.channel + 1}` : ""} → {mappingLabel(s, m)}
              </span>
              <button type="button" className="daw-mini" aria-label={`Remove mapping for CC ${m.cc}`} onClick={() => change(forgetMapping(s, m.id), "Remove MIDI mapping")}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
