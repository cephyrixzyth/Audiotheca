import { useState } from "react";
import type { History } from "../../studio/history";
import { formatClock, MASTER, type Marker, type Session } from "../../studio/model";
import { Meter, type MixerApi } from "./Mixer";
import { markerFileName, markersAudacity, markersCsv } from "../../studio/markerExport";
import { download } from "./studioPrefs";

import { t } from "../../i18n";
export function MarkersPanel({ markers, sessionName = "Studio session", add, seek, rename, remove }: {
  markers: Marker[];
  sessionName?: string;
  add: () => void;
  seek: (time: number) => void;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
}) {
  return (
    <div>
      <button type="button" className="daw-button" onClick={add}>{t("Add marker")}</button>
      {!markers.length && <p className="daw-hint">{t("No markers yet")}</p>}
      {!!markers.length && <MarkerExport markers={markers} sessionName={sessionName} />}
      {!!markers.length && <ol className="daw-marker-list">
        {markers.map((marker, index) => (
          <li key={marker.id}>
            <div className="daw-marker-row">
              <button type="button" className="daw-button" aria-label={`Jump to ${marker.name}`} onClick={() => seek(marker.time)}>{formatClock(marker.time)}</button>
              <input key={marker.name} aria-label={`Marker name ${index + 1}`} defaultValue={marker.name} maxLength={120}
                onBlur={(event) => {
                  const name = event.currentTarget.value.trim();
                  event.currentTarget.value = name || marker.name;
                  if (name && name !== marker.name) rename(marker.id, name);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") event.currentTarget.value = marker.name;
                  if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
                }} />
              <button type="button" className="daw-mini" aria-label={`Delete ${marker.name}`} onClick={() => remove(marker.id)}>×</button>
            </div>
          </li>
        ))}
      </ol>}
    </div>
  );
}

function MarkerExport({ markers, sessionName }: { markers: Marker[]; sessionName: string }) {
  const [note, setNote] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(markersCsv(markers));
      setNote("Copied as CSV, ready to paste into a spreadsheet or another app.");
    } catch {
      setNote("Copy is blocked here. Use Save for Eidolarium instead.");
    }
  }
  return (
    <div className="daw-marker-export" role="group" aria-label={t("Export markers")}>
      <button type="button" className="daw-button" title={t("Save the markers as a CSV file. Eidolarium's Import markers turns each one into a cue.")}
        onClick={() => {
          download(new Blob([markersCsv(markers)], { type: "text/csv" }), markerFileName(sessionName, "csv"));
          setNote("Saved. In Eidolarium, open the cue list and choose Import markers.");
        }}>{t("Save for Eidolarium")}</button>
      <button type="button" className="daw-button" onClick={() => void copy()}>{t("Copy as CSV")}</button>
      <button type="button" className="daw-button" title={t("Audacity label track, also read by Eidolarium")}
        onClick={() => {
          download(new Blob([markersAudacity(markers)], { type: "text/plain" }), markerFileName(sessionName, "txt"));
          setNote("Saved as Audacity labels.");
        }}>{t("Audacity labels")}</button>
      {note && <p className="daw-hint" role="status">{note}</p>}
    </div>
  );
}

export function MetersPanel({ session, level }: { session: Session; level: MixerApi["level"] }) {
  const [channel, setChannel] = useState(MASTER);
  const selected = session.tracks.find((track) => track.id === channel);
  return (
    <div>
      <div className="daw-panel-meter">
        <span>{selected?.name ?? t("Master")}</span>
        <Meter key={selected?.id ?? MASTER} id={selected?.id ?? MASTER} level={level} />
      </div>
      {session.tracks.length > 0 && <label className="daw-field">
        <span>{t("Meter channel")}</span>
        <select value={selected?.id ?? MASTER} onChange={(event) => setChannel(event.target.value)}>
          <option value={MASTER}>{t("Master output")}</option>
          {session.tracks.map((track) => <option key={track.id} value={track.id}>{track.name}</option>)}
        </select>
      </label>}
    </div>
  );
}

export function HistoryPanel({ history, undo }: { history: History<Session>; undo: (forward?: boolean) => void }) {
  return (
    <div>
      <button type="button" className="daw-button" disabled={!history.past.length} title={history.undoLabel} onClick={() => undo()}>{t("Undo edit")}</button>{" "}
      <button type="button" className="daw-button" disabled={!history.future.length} title={history.redoLabel} onClick={() => undo(true)}>{t("Redo edit")}</button>
      {history.redoLabel && <p className="daw-hint">{t("Next redo ·")}{" "}{history.redoLabel}</p>}
      {history.past.length ? (
        <ol className="daw-history-list" aria-label={t("Recent edits")} reversed>
          {history.past.map((step, index) => <li key={index}>{step.label}</li>).reverse()}
        </ol>
      ) : <p className="daw-hint">{t("No edits yet")}</p>}
    </div>
  );
}
