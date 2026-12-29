import { useMemo, useState } from "react";
import type { BrowseEntry } from "../../api/client";
import { Button } from "../../ui";
import type { DjCollection } from "../../studio/dj/collection";
import { heardKey, type DeckState } from "../../studio/dj/controls";
import type { DeckId } from "../../studio/dj/decks";
import { camelotName } from "../../studio/dj/key";
import { SUGGEST_MODES, suggest, type SuggestMode } from "../../studio/dj/suggest";

import { t } from "../../i18n";
const RANGES = [0.03, 0.06, 0.08, 0.12, 0.16] as const;

/** Next-track suggestions from the analysed collection, by key, tempo and energy. */
export function DjSuggestions({ collection, version, decks, visible, leading, played, load, queue }: {
  collection: DjCollection | null;
  /** Changes when the collection does. */
  version: number;
  decks: Record<DeckId, DeckState>;
  visible: readonly DeckId[];
  /** The deck heard most, used when "Leading deck" is chosen. */
  leading: DeckId | null;
  played: ReadonlySet<string>;
  load: (deck: DeckId, entry: BrowseEntry) => void;
  queue: (entry: BrowseEntry) => void;
}) {
  const [mode, setMode] = useState<SuggestMode>("best");
  const [range, setRange] = useState<number>(0.08);
  const [halfDouble, setHalfDouble] = useState(true);
  const [includePlayed, setIncludePlayed] = useState(false);
  const [from, setFrom] = useState<"leading" | DeckId>("leading");
  const reference = from === "leading" ? leading : visible.includes(from) ? from : leading;
  const deck = reference ? decks[reference] : null;
  const playing = deck?.track ? { bpm: deck.bpm ? deck.bpm * deck.speed : null, musicalKey: heardKey(deck), energy: deck.energy } : null;
  const loaded = visible.map((id) => decks[id].track?.key).filter((key): key is string => !!key);
  const loadedKey = loaded.join("|");
  const playedKey = [...played].join("|");
  const results = useMemo(() => {
    if (!collection || !playing) return [];
    const candidates = [...collection.tracks.values()].filter((track) => track.path && (track.bpm || track.musicalKey));
    const exclude = new Set([...loaded, ...(includePlayed ? [] : played)]);
    return suggest(playing, candidates, { mode, range, halfDouble, exclude, limit: 30 });
    // `version`, `loadedKey` and `playedKey` stand for the collection, loaded decks and played set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collection, version, mode, range, halfDouble, includePlayed, playing?.bpm, playing?.musicalKey?.tonic, playing?.musicalKey?.mode, playing?.energy, loadedKey, playedKey]);
  const analysed = collection ? [...collection.tracks.values()].filter((track) => track.path && (track.bpm || track.musicalKey)).length : 0;
  const idle = visible.find((id) => id !== reference && !decks[id].loading) ?? null;

  return (
    <details className="dj-tool dj-suggest">
      <summary>
        {t("Next track")}
        <span className="dj-device-summary">{playing ? `${results.length} suggestions for Deck ${reference}` : t("Load a deck for suggestions")}</span>
      </summary>
      <div className="dj-tool-body">
        <p className="dj-muted">
          {t("Suggestions come from tracks DJ mode has analyzed (")}{analysed}{" "}{t("so far): load them once, or use")}{" "}<b>{t("Analyze listed tracks")}</b>{" "}{t("in the library. Keys follow the Camelot wheel, and tempos allow for the speed change shown.")}
        </p>
        <div className="dj-tool-row">
          <label className="dj-field">
            <span>{t("Match")}</span>
            <select aria-label={t("Suggest tracks for")} value={from} onChange={(event) => setFrom(event.target.value as "leading" | DeckId)}>
              <option value="leading">{t("Leading deck")}{leading ? ` (${leading})` : ""}</option>
              {visible.map((id) => <option key={id} value={id}>{t("Deck")}{" "}{id}</option>)}
            </select>
          </label>
          <label className="dj-field">
            <span>{t("Style")}</span>
            <select aria-label={t("Suggestion style")} value={mode} onChange={(event) => setMode(event.target.value as SuggestMode)}>
              {SUGGEST_MODES.map((option) => <option key={option.id} value={option.id} title={option.hint}>{option.label}</option>)}
            </select>
          </label>
          <label className="dj-field">
            <span>{t("Tempo range")}</span>
            <select aria-label={t("Tempo range")} value={range} onChange={(event) => setRange(Number(event.target.value))}>
              {RANGES.map((value) => <option key={value} value={value}>±{Math.round(value * 100)} %</option>)}
            </select>
          </label>
          <label className="dj-field dj-check">
            <input type="checkbox" checked={halfDouble} onChange={(event) => setHalfDouble(event.target.checked)} />
            <span>{t("Half and double time")}</span>
          </label>
          <label className="dj-field dj-check">
            <input type="checkbox" checked={includePlayed} onChange={(event) => setIncludePlayed(event.target.checked)} />
            <span>{t("Include tracks played this set")}</span>
          </label>
        </div>
        {playing && (
          <p className="dj-muted">
            {t("Deck")}{" "}{reference}: {playing.bpm ? `${playing.bpm.toFixed(1)} BPM` : t("no tempo")}
            {playing.musicalKey ? ` · ${camelotName(playing.musicalKey)}` : ""}{playing.energy ? ` · energy ${playing.energy}` : ""}
          </p>
        )}
        {!!results.length && (
          <ul className="dj-suggest-list" aria-label={t("Suggested next tracks")}>
            {results.map(({ track, reasons }) => {
              const entry: BrowseEntry = { name: track.name, path: track.path!, is_dir: false, size: null };
              return (
                <li key={track.key}>
                  <span className="dj-suggest-name" title={track.path}>{track.name}</span>
                  <span className="dj-muted">{reasons.join(" · ")}</span>
                  <span className="dj-suggest-actions">
                    {idle && <Button size="sm" onClick={() => load(idle, entry)} aria-label={`Load ${track.name} to Deck ${idle}`}>{t("Load")}{" "}{idle}</Button>}
                    <Button size="sm" variant="ghost" onClick={() => queue(entry)} aria-label={`Queue ${track.name} for automix`}>{t("Queue")}</Button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {playing && !results.length && <p className="dj-muted">{t("No analyzed track fits. Widen the tempo range, change the style or analyze more of the library.")}</p>}
      </div>
    </details>
  );
}
