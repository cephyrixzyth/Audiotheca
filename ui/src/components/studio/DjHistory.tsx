import { useState } from "react";
import { Button } from "../../ui";
import type { DjCollection, DjSet } from "../../studio/dj/collection";
import { clockText, cueSheet, setOffsets, setPlaylist, tracklistCsv, tracklistText } from "../../studio/dj/history";
import { trackParts } from "../../studio/dj/collection";
import { download } from "./studioPrefs";

import { t } from "../../i18n";
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace(/[:T]/g, "-");

/** The set history: what was played and when, with exports. */
export function DjHistory({ collection, currentSet, onNewSet }: {
  collection: DjCollection | null;
  currentSet: string | null;
  onNewSet: () => void;
}) {
  const sets = collection?.setList() ?? [];
  const [chosen, setChosen] = useState<string>("");
  const [confirmClear, setConfirmClear] = useState(false);
  const shown: DjSet | undefined = sets.find((set) => set.id === (chosen || currentSet)) ?? sets[0];
  const timed = shown ? setOffsets(shown.entries) : [];
  const base = shown ? `Audiotheca set ${stamp(shown.started)}` : "Audiotheca set";
  const heading = shown ? `DJ set, ${when(shown.started)}` : "";

  return (
    <details className="dj-tool dj-history">
      <summary>
        {t("Set history")}
        <span className="dj-device-summary">{shown ? `${shown.entries.length} ${shown.entries.length === 1 ? "track" : "tracks"}${shown.id === currentSet ? " this set" : ""}` : t("Nothing played yet")}</span>
      </summary>
      <div className="dj-tool-body">
        <p className="dj-muted">{t("A track joins the history once it has been heard in the mix for ten seconds. History stays in this browser for your account.")}</p>
        <div className="dj-tool-row">
          <label className="dj-field">
            <span>{t("Set")}</span>
            <select aria-label={t("History set")} value={shown?.id ?? ""} disabled={!sets.length} onChange={(event) => setChosen(event.target.value)}>
              {!sets.length && <option value="">{t("No sets yet")}</option>}
              {sets.map((set) => <option key={set.id} value={set.id}>{when(set.started)} · {set.entries.length} tracks{set.id === currentSet ? t(" (now)") : ""}</option>)}
            </select>
          </label>
          <Button size="sm" disabled={!currentSet} onClick={() => { onNewSet(); setChosen(""); }}
            title={t("End this set; the next track played starts a new one")}>{t("Start a new set")}</Button>
        </div>
        {shown && !!timed.length && (
          <>
            <ol className="dj-history-list" aria-label={t("Tracks played")}>
              {timed.map(({ entry, offset }) => {
                const { artist, title } = trackParts(entry.name);
                return (
                  <li key={entry.at + entry.trackKey}>
                    <span className="dj-history-time">{clockText(offset)}</span>
                    <span className="dj-history-name" title={entry.path ?? entry.name}>{artist ? `${artist} – ${title}` : title}</span>
                    <span className="dj-muted">{t("Deck")}{" "}{entry.deck}{entry.bpm ? ` · ${entry.bpm.toFixed(1)} BPM` : ""}{entry.key ? ` · ${entry.key}` : ""}</span>
                  </li>
                );
              })}
            </ol>
            <div className="dj-tool-row">
              <Button size="sm" onClick={() => download(new Blob([tracklistText(timed, heading)], { type: "text/plain" }), `${base} tracklist.txt`)}>{t("Save tracklist")}</Button>
              <Button size="sm" onClick={() => download(new Blob([tracklistCsv(timed)], { type: "text/csv" }), `${base}.csv`)}>{t("Save as CSV")}</Button>
              <Button size="sm" onClick={() => download(new Blob([setPlaylist(shown.entries)], { type: "audio/x-mpegurl" }), `${base}.m3u8`)}>{t("Save as playlist (M3U8)")}</Button>
              <Button size="sm" title={t("A CUE sheet timed from the first track, for splitting a recording of this set made elsewhere")}
                onClick={() => download(new Blob([cueSheet(timed, `${base}.wav`, heading)], { type: "application/x-cue" }), `${base}.cue`)}>{t("Save CUE sheet")}</Button>
              <Button size="sm" variant="ghost" onClick={() => { void collection?.removeSet(shown.id); setChosen(""); }}>{t("Delete this set")}</Button>
            </div>
          </>
        )}
        {!!sets.length && (
          <div className="dj-tool-row">
            {confirmClear ? (
              <>
                <span>{t("Forget every set and play count?")}</span>
                <Button size="sm" variant="danger" onClick={() => { void collection?.clearHistory(); setConfirmClear(false); setChosen(""); }}>{t("Clear history")}</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>{t("Keep it")}</Button>
              </>
            ) : <Button size="sm" variant="ghost" onClick={() => setConfirmClear(true)}>{t("Clear all history…")}</Button>}
          </div>
        )}
      </div>
    </details>
  );
}
