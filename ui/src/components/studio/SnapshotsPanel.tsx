/** Mix snapshots (recall in part, keep tracks safe, morph between two), channel strip presets and track templates. */
import { useState } from "react";
import { FULL_RECALL, MAX_SNAPSHOTS, captureSnapshot, changedSince, morphSnapshots, recallSnapshot } from "../../studio/mixSnapshots";
import type { RecallScope } from "../../studio/mixSnapshots";
import {
  BUILTIN_STRIPS,
  BUILTIN_TEMPLATES,
  applyStripPreset,
  insertTemplate,
  readStripPresets,
  readTemplates,
  stripPresetOf,
  templateOf,
  writeStripPresets,
  writeTemplates,
} from "../../studio/templates";
import { MASTER, mapTrack } from "../../studio/model";
import type { Session } from "../../studio/model";

import { t } from "../../i18n";
export type SnapshotsApi = {
  session: Session;
  track: string;
  change: (next: Session, label: string) => void;
  preview?: (next: Session, label: string) => void;
  commit?: () => void;
  newId: () => string;
  select?: (trackId: string) => void;
};

const SCOPES: [keyof RecallScope, string][] = [["levels", "Faders"], ["pans", "Pans"], ["mutes", "Mutes"], ["inserts", "Insert settings"], ["sends", "Send levels"]];

export function SnapshotsPanel({ api }: { api: SnapshotsApi }) {
  const s = api.session;
  const snaps = s.snapshots ?? [];
  const [scope, setScope] = useState<RecallScope>(FULL_RECALL);
  const [safe, setSafe] = useState<string[]>([]);
  const [morph, setMorph] = useState({ a: "", b: "", t: 0, base: null as Session | null });
  const [strips, setStrips] = useState(readStripPresets);
  const [templates, setTemplates] = useState(readTemplates);
  const [stripName, setStripName] = useState("");
  const [templateName, setTemplateName] = useState("");
  const track = s.tracks.find((t) => t.id === api.track);
  const safeSet = new Set(safe);
  const set = (next: Session["snapshots"], label: string) => api.change({ ...s, snapshots: next?.length ? next : undefined }, label);
  const a = snaps.find((x) => x.id === morph.a) ?? snaps[0];
  const b = snaps.find((x) => x.id === morph.b) ?? snaps[1];

  return (
    <section className="daw-mastering" aria-label={t("Snapshots and templates")}>
      <fieldset>
        <legend>{t("Mix snapshots")}</legend>
        <span className="daw-fx-row">
          <button type="button" className="daw-mini" disabled={snaps.length >= MAX_SNAPSHOTS} onClick={() => set([...snaps, captureSnapshot(s, api.newId(), `Snapshot ${snaps.length + 1}`)], "Save snapshot")}>
            {t("Save snapshot")}
          </button>
          <span role="group" aria-label={t("Recall")} className="daw-fx-row">
            {SCOPES.map(([k, label]) => (
              <label key={k} className="daw-check">
                <input type="checkbox" checked={scope[k]} onChange={(e) => setScope({ ...scope, [k]: e.target.checked })} />
                {label}
              </label>
            ))}
          </span>
        </span>
        <details>
          <summary>{t("Safe tracks (")}{safe.length})</summary>
          <span className="daw-fx-row">
            {[{ id: MASTER, name: "Master" }, ...s.tracks].map((t) => (
              <label key={t.id} className="daw-check">
                <input type="checkbox" checked={safeSet.has(t.id)} onChange={(e) => setSafe(e.target.checked ? [...safe, t.id] : safe.filter((x) => x !== t.id))} />
                {t.name}
              </label>
            ))}
          </span>
        </details>
        <ul className="daw-block-list" aria-label={t("Snapshots")}>
          {snaps.map((snap) => {
            const changed = changedSince(s, snap);
            return (
              <li key={snap.id} className="daw-block-head">
                <input type="text" aria-label={t("Snapshot name")} maxLength={100} value={snap.name} onChange={(e) => set(snaps.map((x) => (x.id === snap.id ? { ...x, name: e.target.value } : x)), "Rename snapshot")} />
                <small>{changed ? `${changed} strip${changed === 1 ? "" : "s"} changed since` : t("matches the mix")}</small>
                <button type="button" className="daw-mini" onClick={() => api.change(recallSnapshot(s, snap, scope, safeSet), "Recall " + snap.name)}>
                  {t("Recall")}
                </button>
                <button type="button" className="daw-mini" title={t("Save the current mix into this snapshot")} onClick={() => set(snaps.map((x) => (x.id === snap.id ? captureSnapshot(s, snap.id, snap.name) : x)), "Update snapshot")}>
                  {t("Update")}
                </button>
                <button type="button" className="daw-mini" aria-label={"Delete " + snap.name} onClick={() => set(snaps.filter((x) => x.id !== snap.id), "Delete snapshot")}>
                  ×
                </button>
              </li>
            );
          })}
        </ul>
        {snaps.length >= 2 && a && b && (
          <span className="daw-fx-row">
            <select aria-label={t("Morph from")} value={a.id} onChange={(e) => setMorph({ ...morph, a: e.target.value })}>
              {snaps.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <input type="range" aria-label={t("Morph")} min={0} max={1} step={0.01} value={morph.t}
              onChange={(e) => {
                const t = e.target.valueAsNumber;
                const base = morph.base ?? s;
                setMorph({ ...morph, t, base });
                (api.preview ?? api.change)(morphSnapshots(base, a, b, t, scope, safeSet), "Morph snapshots");
              }}
              onPointerUp={() => {
                api.commit?.();
                setMorph((m) => ({ ...m, base: null }));
              }} />
            <select aria-label={t("Morph to")} value={b.id} onChange={(e) => setMorph({ ...morph, b: e.target.value })}>
              {snaps.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <output>{Math.round(morph.t * 100)}%</output>
          </span>
        )}
      </fieldset>

      <fieldset>
        <legend>{t("Channel strip presets")}</legend>
        <span className="daw-fx-row">
          <select aria-label={t("Channel strip preset")} value="" disabled={!track} onChange={(e) => {
            const [kind, i] = e.target.value.split(":");
            const p = kind === "b" ? BUILTIN_STRIPS[Number(i)] : strips[Number(i)];
            if (p && track) api.change(mapTrack(s, track.id, (t) => applyStripPreset(t, p, api.newId)), "Load channel strip");
          }}>
            <option value="">{track ? `Load onto ${track.name}…` : t("Select a track first")}</option>
            {BUILTIN_STRIPS.map((p, i) => (
              <option key={"b" + i} value={"b:" + i}>
                {p.name}
              </option>
            ))}
            {strips.map((p, i) => (
              <option key={"u" + i} value={"u:" + i}>
                ★ {p.name}
              </option>
            ))}
          </select>
          <input type="text" aria-label={t("Channel strip name")} placeholder={t("Name")} maxLength={60} value={stripName} onChange={(e) => setStripName(e.target.value)} />
          <button type="button" className="daw-mini" disabled={!track || !stripName.trim()} onClick={() => {
            const next = [...strips.filter((p) => p.name !== stripName.trim()), stripPresetOf(track!, stripName.trim())];
            writeStripPresets(next);
            setStrips(next);
            setStripName("");
          }}>
            {t("Save")}{" "}{track ? track.name + "'s" : "the"} strip
          </button>
        </span>
      </fieldset>

      <fieldset>
        <legend>{t("Track templates")}</legend>
        <span className="daw-fx-row">
          <select aria-label={t("Track template")} value="" onChange={(e) => {
            const [kind, i] = e.target.value.split(":");
            const tpl = kind === "b" ? BUILTIN_TEMPLATES[Number(i)] : templates[Number(i)];
            if (!tpl) return;
            const { session, added } = insertTemplate(s, tpl, api.newId);
            api.change(session, "Add " + tpl.name);
            if (added[0]) api.select?.(added[0]);
          }}>
            <option value="">{t("Add tracks from a template…")}</option>
            {BUILTIN_TEMPLATES.map((t, i) => (
              <option key={"b" + i} value={"b:" + i}>
                {t.name}
              </option>
            ))}
            {templates.map((t, i) => (
              <option key={"u" + i} value={"u:" + i}>
                ★ {t.name} ({t.tracks.length})
              </option>
            ))}
          </select>
          <input type="text" aria-label={t("Template name")} placeholder={t("Name")} maxLength={60} value={templateName} onChange={(e) => setTemplateName(e.target.value)} />
          <button type="button" className="daw-mini" disabled={!track || !templateName.trim()} title={t("Saves the selected track and the busses it feeds, without clips")} onClick={() => {
            const tpl = templateOf(s, [track!.id], templateName.trim());
            const next = [...templates.filter((t) => t.name !== tpl.name), tpl];
            writeTemplates(next);
            setTemplates(next);
            setTemplateName("");
          }}>
            {t("Save as template")}
          </button>
          {templates.length > 0 && (
            <select aria-label={t("Delete a template")} value="" onChange={(e) => {
              const next = templates.filter((_, i) => String(i) !== e.target.value);
              writeTemplates(next);
              setTemplates(next);
            }}>
              <option value="">{t("Delete a template…")}</option>
              {templates.map((t, i) => (
                <option key={i} value={i}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </span>
      </fieldset>
    </section>
  );
}
