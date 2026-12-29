import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import type { Transport } from "../../studio/engine";
import { INSTRUMENT_PRESETS, playNote, usesSample, type Instrument, type Voice } from "../../studio/instrument";
import "./instrumentBrowser.css";

import { t } from "../../i18n";
export type InstrumentMonitor = () => Pick<Transport, "context" | "monitor" | "bank"> | null;

type Preset = (typeof INSTRUMENT_PRESETS)[number];

const presetFamilies: Record<Instrument["type"], string> = {
  synth: "Synth presets",
  drums: "Drum kits",
  sampler: "Samplers",
  granular: "Granular instruments",
  modeled: "Modeled instruments",
  wavetable: "Wavetable synths",
  fm: "FM synths (four operators)",
  duofm: "Duo FM (two operators)",
  noise: "Noise instruments",
  vocal: "Vocal tract",
};

function presetFamily(preset: Preset) {
  return preset.group ?? presetFamilies[preset.type];
}

function presetLabel(preset: Preset) {
  if (preset.type === "modeled" && !preset.name.endsWith(" · Live")) return preset.name + " · Close";
  return usesSample(preset) ? preset.name + " (uses a sample)" : preset.name;
}

function startPreview(player: NonNullable<ReturnType<InstrumentMonitor>>, instrument: Instrument, done: (problem?: string) => void) {
  const { context, monitor, bank } = player;
  const sample = instrument.sample ? bank.get(instrument.sample) : undefined;
  if (usesSample(instrument) && !sample) throw new Error("Choose a loaded audio sample to hear this instrument.");

  const out = context.createGain();
  const voices: Voice[] = [];
  const end = 2.1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  function cancel() {
    stopped = true;
    clearTimeout(timer);
    out.disconnect();
    voices.forEach((voice) => voice.dispose());
  }

  try {
    const root = instrument.params.root ?? 60;
    const pitches = instrument.type === "drums" ? [36, 42, 38] : [root, Math.min(root + 4, 127), Math.min(root + 7, 127)];
    const at = context.currentTime + 0.025;
    out.gain.setValueAtTime(0.22, at);
    out.gain.setValueAtTime(0.22, at + end - 0.15);
    out.gain.linearRampToValueAtTime(0, at + end);
    out.connect(monitor);
    pitches.forEach((pitch, index) => voices.push(playNote(context, instrument, pitch, 0.72, at + index * 0.46, 0.56, out, sample)));
    void context.resume().then(() => {
      if (stopped) return;
      timer = setTimeout(() => {
        cancel();
        done();
      }, 1000 * (at + end - context.currentTime));
    }, () => {
      if (stopped) return;
      cancel();
      done("The Studio monitor could not start.");
    });
  } catch (error) {
    cancel();
    throw error;
  }

  return cancel;
}

export function InstrumentBrowser({ label, instrument, select, getMonitor, active }: {
  label: string;
  instrument: Instrument;
  select: (preset: string) => void;
  getMonitor: InstrumentMonitor;
  active: boolean;
}) {
  const [query, setQuery] = useState("");
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => {
    setPlaying(false);
    setError("");
    return () => {
      cleanup.current?.();
      cleanup.current = null;
    };
  }, [active, instrument]);

  const selected = INSTRUMENT_PRESETS.find(({ name }) => name === instrument.preset);
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matching = INSTRUMENT_PRESETS.filter((preset) => {
    const text = (presetLabel(preset) + " " + presetFamily(preset)).toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const groups = new Map<string, Preset[]>();
  for (const preset of matching) {
    const group = presetFamily(preset);
    const entries = groups.get(group) ?? [];
    entries.push(preset);
    groups.set(group, entries);
  }

  function togglePreview() {
    if (cleanup.current) {
      cleanup.current();
      cleanup.current = null;
      setPlaying(false);
      return;
    }
    const player = getMonitor();
    if (!active || !player) return;
    setError("");
    try {
      cleanup.current = startPreview(player, instrument, (problem) => {
        cleanup.current = null;
        setPlaying(false);
        if (problem) setError(problem);
      });
      setPlaying(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Instrument preview could not play.");
    }
  }

  return (
    <div className="studio-instrument-browser">
      {/* Drawn only with an instrument browser gear skin: the preset in the unit's display. */}
      <div className="studio-instrument-readout" aria-hidden="true" data-playing={playing || undefined}
        data-name={selected ? selected.name : "Custom"} data-family={selected ? presetFamily(selected) : ""} />
      <label className="daw-field">
        <span>{t("Find an instrument")}</span>
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Name, family, or variant")} />
      </label>
      <div className="studio-instrument-browser-controls">
        <label className="daw-field">
          <span>{label}</span>
          <select value={selected?.name ?? ""} onChange={(event) => select(event.target.value)}>
            {!selected && <option value="" disabled>{t("Custom")}</option>}
            {selected && !matching.includes(selected) && <option value={selected.name}>{presetLabel(selected)}</option>}
            {Array.from(groups, ([group, presets]) => (
              <optgroup key={group} label={group}>
                {presets.map((preset) => <option key={preset.name} value={preset.name}>{presetLabel(preset)}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <Button size="sm" disabled={!active || (usesSample(instrument) && !instrument.sample)}
          onClick={togglePreview} title={t("Audition through the Studio monitor")}>
          {playing ? t("Stop instrument preview") : t("Preview instrument")}
        </Button>
      </div>
      {terms.length > 0 && (
        <small className="daw-hint" role="status">{matching.length ? `${matching.length} matching presets` : t("No matching presets.")}</small>
      )}
      {usesSample(instrument) && !instrument.sample && (
        <small className="daw-hint">{t("Choose an audio sample to enable the preview.")}</small>
      )}
      {error && <small className="daw-hint" role="status">{error}</small>}
    </div>
  );
}
