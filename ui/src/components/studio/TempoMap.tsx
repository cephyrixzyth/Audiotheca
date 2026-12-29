import { barAt, formatClock, tempoAt, tempoSections } from "../../studio/model";
import type { Session, TempoChange } from "../../studio/model";
import { Button } from "../../ui";

import { t } from "../../i18n";
const METERS: [number, number][] = [
  [2, 4],
  [3, 4],
  [4, 4],
  [5, 4],
  [6, 8],
  [7, 8],
  [9, 8],
  [12, 8],
];

/**
 * Tempo and meter changes along the timeline. Each change starts at a bar
 * line; clips stay where they are in time, and the grid, ruler, metronome
 * and bar numbers follow the changes.
 */
export function TempoMap({ session: s, cursor, change }: { session: Session; cursor: number; change: (next: Session, label: string) => void }) {
  const map = [...(s.tempoMap ?? [])].sort((a, b) => a.bar - b.bar);
  const sections = tempoSections(s);
  const write = (next: TempoChange[], label: string) => {
    const sorted = [...next].sort((a, b) => a.bar - b.bar).filter((c, i, all) => i === 0 || c.bar !== all[i - 1].bar);
    const doc: Session = { ...s, tempoMap: sorted };
    if (!sorted.length) delete doc.tempoMap;
    change(doc, label);
  };
  const edit = (i: number, patch: Partial<TempoChange>, label: string) => write(map.map((c, k) => (k === i ? { ...c, ...patch } : c)), label);
  const add = () => {
    const here = barAt(s, cursor);
    const bar = Math.max(1, here.beat > 1e-6 ? here.bar + 1 : here.bar);
    if (map.some((c) => c.bar === bar)) return;
    const meter = here.section.meter;
    write([...map, { bar, tempo: Math.round(tempoAt(s, cursor)), meter: [meter[0], meter[1]] }], "Add tempo change");
  };
  return (
    <details className="daw-tempo-map" open={map.length > 0 || undefined}>
      <summary>{t("Tempo changes")}{map.length ? ` · ${map.length}` : ""}</summary>
      <table>
        <thead>
          <tr>
            <th>{t("Bar")}</th>
            <th>{t("Tempo")}</th>
            <th>{t("Meter")}</th>
            <th title={t("Glide to this tempo over the bars before it")}>{t("Ramp")}</th>
            <th>{t("Starts at")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1</td>
            <td>{s.tempo} BPM</td>
            <td>{s.meter.join("/")}</td>
            <td />
            <td>0:00.000</td>
            <td>
              <small className="daw-hint">{t("Set in the transport")}</small>
            </td>
          </tr>
          {map.map((c, i) => (
            <tr key={c.bar}>
              <td>
                <input
                  type="number"
                  aria-label={`Bar of tempo change ${i + 1}`}
                  min={2}
                  max={100000}
                  defaultValue={c.bar + 1}
                  key={"bar" + c.bar}
                  onBlur={(e) => {
                    const bar = Math.round(Number(e.target.value)) - 1;
                    if (bar >= 1 && bar !== c.bar && !map.some((x) => x.bar === bar)) edit(i, { bar }, "Move tempo change");
                    else e.target.value = String(c.bar + 1);
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                />
              </td>
              <td>
                <input
                  type="number"
                  aria-label={`Tempo of change ${i + 1}`}
                  min={20}
                  max={300}
                  step={0.1}
                  defaultValue={c.tempo}
                  key={"tempo" + c.bar + ":" + c.tempo}
                  onBlur={(e) => {
                    const tempo = Math.min(300, Math.max(20, Number(e.target.value) || c.tempo));
                    if (tempo !== c.tempo) edit(i, { tempo }, "Tempo change");
                    else e.target.value = String(c.tempo);
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                />
              </td>
              <td>
                <select
                  aria-label={`Meter of change ${i + 1}`}
                  value={c.meter.join("/")}
                  onChange={(e) => edit(i, { meter: e.target.value.split("/").map(Number) as [number, number] }, "Meter change")}
                >
                  {METERS.map((m) => (
                    <option key={m.join("/")} value={m.join("/")}>
                      {m.join("/")}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`Ramp into tempo change ${i + 1}`}
                  title={t("Glide from the previous tempo to this one over the bars before it")}
                  checked={!!c.ramp}
                  onChange={(e) => {
                    const next = { ...c };
                    if (e.target.checked) next.ramp = true;
                    else delete next.ramp;
                    write(map.map((x, k) => (k === i ? next : x)), e.target.checked ? "Tempo ramp" : "Remove tempo ramp");
                  }}
                />
              </td>
              <td>{formatClock(sections.find((x) => x.bar === c.bar)?.time ?? 0)}</td>
              <td>
                <button type="button" className="daw-mini" aria-label={`Remove tempo change at bar ${c.bar + 1}`} onClick={() => write(map.filter((_, k) => k !== i), "Remove tempo change")}>
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Button size="sm" onClick={add}>
        {t("Add change at the playhead")}
      </Button>
      <p className="daw-hint">{t("Clips keep their place in time; the grid, bar numbers, ruler and metronome follow the changes. Tick Ramp to glide into a tempo over the bars before it. Tempo-synced delays use the starting tempo.")}</p>
    </details>
  );
}
