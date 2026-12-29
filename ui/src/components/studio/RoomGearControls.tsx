import { useEffect, useRef } from "react";
import { Button } from "../../ui";
import { noteName, type Instrument } from "../../studio/instrument";
import { formatDb, MASTER } from "../../studio/model";
import { ROOM_CONSOLE_IDS, ROOM_CONSOLES, ROOM_RACK, roomInstrumentSurface, roomRackSetting,
  type RoomConsoleId, type RoomGearEdit, type RoomMixStrip } from "../../studio/roomGear";
import { formatParam } from "./Mixer";
import { EFFECTS } from "../../studio/effects";
import { InstrumentBrowser, type InstrumentMonitor } from "./InstrumentBrowser";
import "./roomGear.css";

import { t } from "../../i18n";
export function RoomGearControls({ consoleId, changeConsole, finish, strip, strips, select, edit, instrument, selectInstrument, instrumentMonitor, active, sample, samples, setSample, note, midi, midiNote, recording, record }: {
  consoleId: RoomConsoleId;
  changeConsole: (id: RoomConsoleId) => void;
  /** Name of the console skin the room desk is wearing, if any. */
  finish?: string;
  strip: RoomMixStrip;
  strips: RoomMixStrip[];
  select: (id: string) => void;
  edit: (id: string, event: RoomGearEdit) => void;
  instrument: Instrument;
  instrumentMonitor: InstrumentMonitor;
  active: boolean;
  selectInstrument: (preset: string) => void;
  sample?: string;
  samples: { id: string; name: string }[];
  setSample: (id: string) => void;
  note: (pitch: number, on: boolean) => void;
  midi: () => void;
  midiNote: string;
  recording: boolean;
  record: () => void;
}) {
  const voices = useRef(new Set<number>());
  const surface = roomInstrumentSurface(instrument.preset);
  const release = useRef(note);
  release.current = note;
  useEffect(() => {
    const active = voices.current;
    return () => {
      active.forEach((pitch) => release.current(pitch, false));
      active.clear();
    };
  }, [instrument.preset]);

  function key(pitch: number, on: boolean) {
    if (voices.current.has(pitch) === on) return;
    if (on) voices.current.add(pitch);
    else voices.current.delete(pitch);
    note(pitch, on);
  }

  return (
    <div className="studio-room-gear">
      <section aria-label={t("Room console")}>
        <div className="studio-gear-row">
          <label className="daw-field">
            <span>{t("Console design")}</span>
            <select value={consoleId} onChange={(event) => changeConsole(event.target.value as RoomConsoleId)}>
              {ROOM_CONSOLE_IDS.map((id) => <option key={id} value={id}>{ROOM_CONSOLES[id].name}</option>)}
            </select>
          </label>
          <label className="daw-field">
            <span>{t("Console channel")}</span>
            <select value={strip.id} onChange={(event) => select(event.target.value)}>
              {strips.map((channel) => <option key={channel.id} value={channel.id}>{channel.name}</option>)}
            </select>
          </label>
          <Button size="sm" aria-label={t("Lower room channel gain")} onClick={() => edit(strip.id, { kind: "gain", delta: -1 })}>−</Button>
          <output aria-label={t("Room channel gain")}>{formatDb(strip.volume)}</output>
          <Button size="sm" aria-label={t("Raise room channel gain")} onClick={() => edit(strip.id, { kind: "gain", delta: 1 })}>+</Button>
          {strip.id !== MASTER && <>
            <Button size="sm" aria-pressed={strip.mute} onClick={() => edit(strip.id, { kind: "mute" })}>{t("Mute channel")}</Button>
            <Button size="sm" aria-pressed={strip.solo} onClick={() => edit(strip.id, { kind: "solo" })}>{t("Solo channel")}</Button>
          </>}
        </div>
        {finish && <small className="daw-hint">{t("Finish:")}{" "}{finish}{t(". Change it under Theme studio → Gear.")}</small>}
      </section>
      <section aria-label={t("Equipment rack")} className="studio-rack-controls">
        {ROOM_RACK.map((item) => {
          const setting = roomRackSetting(strip, item);
          const spec = EFFECTS[item.type].params.find((param) => param.key === setting.key)!;
          const id = setting.effect?.id;
          return (
            <div key={item.type} className="studio-rack-slot">
              <strong>{EFFECTS[item.type].label}</strong>
              {id ? <>
                <label className="daw-field">
                  <span>{setting.name} <output>{formatParam(spec, setting.value)}</output></span>
                  <input type="range" min={setting.min} max={setting.max} step={setting.step} value={setting.value}
                    aria-label={`${EFFECTS[item.type].label} ${setting.name}`}
                    onChange={(event) => edit(strip.id, { kind: "parameter", id, key: setting.key, value: Number(event.target.value) })} />
                </label>
                <Button size="sm" aria-pressed={setting.effect?.bypass}
                  onClick={() => edit(strip.id, { kind: "bypass", id })}>{t("Bypass")}{" "}{EFFECTS[item.type].label}</Button>
              </> : <Button size="sm" onClick={() => edit(strip.id, { kind: "insert", type: item.type })}>{t("Add")}{" "}{EFFECTS[item.type].label}</Button>}
            </div>
          );
        })}
      </section>
      <section aria-label={t("Room instrument")} className="studio-instrument-controls">
        <InstrumentBrowser label={t("Virtual instrument")} instrument={instrument} select={selectInstrument}
          active={active} getMonitor={instrumentMonitor} />
        <div className="studio-gear-row">
          {sample !== undefined && <label className="daw-field">
            <span>{t("Session audio sample")}</span>
            <select value={sample} onChange={(event) => setSample(event.target.value)}>
              <option value="">{t("None")}</option>
              {samples.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}
            </select>
          </label>}
          <Button size="sm" onClick={midi}>{t("Connect MIDI controller")}</Button>
          <Button size="sm" aria-pressed={recording} onClick={record}>{recording ? t("Stop room recording") : t("Record room instrument")}</Button>
          {midiNote && <span role="status">{midiNote}</span>}
        </div>
        <div className="studio-instrument-notes" data-instrument-surface={surface.kind}>
          {surface.pitches.map((pitch, index) => (
            <button key={pitch} type="button" className="daw-button" aria-label={`Play ${noteName(pitch)}`}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                key(pitch, true);
              }}
              onPointerUp={() => key(pitch, false)}
              onLostPointerCapture={() => key(pitch, false)}
              onBlur={() => key(pitch, false)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                if (!event.repeat) key(pitch, true);
              }}
              onKeyUp={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                key(pitch, false);
              }}>{index + 1}</button>
          ))}
        </div>
      </section>
    </div>
  );
}
