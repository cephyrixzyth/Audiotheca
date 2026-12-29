import { Button } from "../../ui";
import { AUTOMIX_BARS, TRANSITIONS, type AutomixOptions, type AutomixStatus, type QueueItem } from "../../studio/dj/automix";
import { clockText } from "../../studio/dj/history";

import { t } from "../../i18n";
/** The automix queue, its transition settings and its start and stop. */
export function DjAutomix({ queue, setQueue, options, setOptions, status, running, start, stop, mixNow, position }: {
  queue: QueueItem[];
  setQueue: (next: QueueItem[]) => void;
  options: AutomixOptions;
  setOptions: (next: AutomixOptions) => void;
  status: AutomixStatus;
  running: boolean;
  start: () => void;
  stop: () => void;
  mixNow: () => void;
  /** The live deck's position, to show the time left before the next transition. */
  position: (deck: string) => number;
}) {
  const move = (index: number, by: number) => {
    const next = queue.slice();
    const [item] = next.splice(index, 1);
    next.splice(Math.max(0, Math.min(next.length, index + by)), 0, item);
    setQueue(next);
  };
  const shuffle = () => {
    const next = queue.slice();
    for (let i = next.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [next[i], next[j]] = [next[j], next[i]];
    }
    setQueue(next);
  };
  const statusText = status.phase === "mixing"
    ? `Mixing Deck ${status.from} into Deck ${status.to}, ${Math.round(status.progress * 100)} %`
    : status.phase === "playing"
      ? Number.isFinite(status.startsAt)
        ? `Deck ${status.live} playing; mixing into Deck ${status.next} in ${clockText(Math.max(0, status.startsAt - position(status.live)))}`
        : `Deck ${status.live} playing; the queue is empty`
      : running ? "Starting…" : "Off";

  return (
    <details className="dj-tool dj-automix">
      <summary>
        {t("Automix")}
        <span className="dj-device-summary" aria-live="polite">{running ? statusText : `${queue.length} queued`}</span>
      </summary>
      <div className="dj-tool-body">
        <p className="dj-muted">
          {t("Automix plays the queue on the first pair of decks either side of a crossfader, syncs each track to the last and mixes it in on the beat. Queue tracks from the library or from Next track. Moving the decks yourself during a transition is fine; loading another track on the outgoing deck ends that transition.")}
        </p>
        <div className="dj-tool-row">
          <label className="dj-field">
            <span>{t("Transition")}</span>
            <select aria-label={t("Automix transition")} value={options.style} onChange={(event) => setOptions({ ...options, style: event.target.value as AutomixOptions["style"] })}>
              {TRANSITIONS.map((style) => <option key={style.id} value={style.id} title={style.hint}>{style.label}</option>)}
            </select>
          </label>
          <label className="dj-field">
            <span>{t("Length")}</span>
            <select aria-label={t("Transition length")} value={options.bars} disabled={options.style === "cut"} onChange={(event) => setOptions({ ...options, bars: Number(event.target.value) })}>
              {AUTOMIX_BARS.map((bars) => <option key={bars} value={bars}>{bars} {bars === 1 ? "bar" : "bars"}</option>)}
            </select>
          </label>
          <label className="dj-field dj-check" title={t("Start the transition where the outgoing track's outro phrase begins, when the analysis found one")}>
            <input type="checkbox" checked={options.atOutro} onChange={(event) => setOptions({ ...options, atOutro: event.target.checked })} />
            <span>{t("Mix at the outro")}</span>
          </label>
          <label className="dj-field dj-check">
            <input type="checkbox" checked={options.syncTempo} onChange={(event) => setOptions({ ...options, syncTempo: event.target.checked })} />
            <span>{t("Sync tempo")}</span>
          </label>
          <label className="dj-field dj-check">
            <input type="checkbox" checked={options.skipSilence} onChange={(event) => setOptions({ ...options, skipSilence: event.target.checked })} />
            <span>{t("Skip silence")}</span>
          </label>
          <label className="dj-field dj-check" title={t("When the queue runs out, pick the best match from the analyzed collection")}>
            <input type="checkbox" checked={options.smartFill} onChange={(event) => setOptions({ ...options, smartFill: event.target.checked })} />
            <span>{t("Keep going with suggestions")}</span>
          </label>
        </div>
        <div className="dj-tool-row">
          {running
            ? <>
              <Button size="sm" variant="danger" onClick={stop}>{t("Stop automix")}</Button>
              <Button size="sm" disabled={status.phase !== "playing"} onClick={mixNow}>{t("Mix now")}</Button>
            </>
            : <Button size="sm" disabled={!queue.length && !options.smartFill} onClick={start}>{t("Start automix")}</Button>}
          <Button size="sm" variant="ghost" disabled={queue.length < 2} onClick={shuffle}>{t("Shuffle")}</Button>
          <Button size="sm" variant="ghost" disabled={!queue.length} onClick={() => setQueue([])}>{t("Clear queue")}</Button>
        </div>
        {!!queue.length && (
          <ol className="dj-queue" aria-label={t("Automix queue")}>
            {queue.map((item, index) => (
              <li key={item.key + index}>
                <span title={item.path}>{item.name}</span>
                <button type="button" className="dj-btn dj-btn-small" disabled={index === 0} aria-label={`Move ${item.name} up`} onClick={() => move(index, -1)}>↑</button>
                <button type="button" className="dj-btn dj-btn-small" disabled={index === queue.length - 1} aria-label={`Move ${item.name} down`} onClick={() => move(index, 1)}>↓</button>
                <button type="button" className="dj-btn dj-btn-small" aria-label={`Remove ${item.name} from the queue`} onClick={() => setQueue(queue.filter((_, n) => n !== index))}>×</button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}
