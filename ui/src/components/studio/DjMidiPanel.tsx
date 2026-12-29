import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import type { DjControlDispatch } from "../../studio/dj/controls";
import type { DeckId } from "../../studio/dj/decks";
import { DJ_MIDI_TARGETS, DjMidiBindings, djMidiTargetsFor, isDjMidiFader, loadDjMidiBindings, saveDjMidiBindings } from "../../studio/dj/midi";
import { MidiInput, midiSupport, type MidiPortInfo } from "../../studio/midiInput";

import { t } from "../../i18n";
type Connection = "off" | "connecting" | "on";

export function DjMidiPanel({ active, dispatch, unlockAudio, decks = ["A", "B"], crossfaders = 1 }: {
  active: boolean;
  /** How many crossfaders the mixer shows. */
  crossfaders?: number;
  /** The decks shown; the target list offers these. */
  decks?: readonly DeckId[];
  dispatch: DjControlDispatch;
  unlockAudio: () => void;
}) {
  const input = useRef<MidiInput | null>(null);
  const activeNow = useRef(active);
  activeNow.current = active;
  const [bindings] = useState(() => new DjMidiBindings(loadDjMidiBindings()));
  const [mappings, setMappings] = useState(bindings.mappings);
  const [chosen, setTarget] = useState("crossfader");
  // A control of a deck or crossfader that is no longer shown is not in the list; fall back to what the list shows.
  const shown = djMidiTargetsFor(decks, crossfaders);
  const target = shown.some((option) => option.id === chosen) ? chosen : shown[0]?.id ?? "crossfader";
  const learning = useRef<string | null>(null);
  const [learningTarget, setLearningTarget] = useState<string | null>(null);
  const [lastMapped, setLastMapped] = useState<string | null>(null);
  const [connection, setConnection] = useState<Connection>("off");
  const [ports, setPorts] = useState<MidiPortInfo[]>([]);
  const [error, setError] = useState("");
  const unsupported = midiSupport();
  const binding = mappings.find((mapping) => mapping.target === target);
  const targetLabel = DJ_MIDI_TARGETS.find((option) => option.id === target)?.label ?? target;

  function learn(next: string | null) {
    learning.current = next;
    setLearningTarget(next);
    setLastMapped(null);
  }

  function updateMappings() {
    saveDjMidiBindings(bindings.mappings);
    setMappings(bindings.mappings);
  }

  const disconnect = useCallback(() => {
    input.current?.close();
    input.current = null;
    bindings.retainPorts([]);
  }, [bindings]);

  useEffect(() => {
    if (!active) {
      disconnect();
      setConnection("off");
      setPorts([]);
      learn(null);
      setError("");
    }
    return disconnect;
  }, [active, disconnect]);

  async function connect() {
    if (input.current || !activeNow.current) return;
    setError("");
    setConnection("connecting");
    const session = new MidiInput();
    input.current = session;
    // Run within the Enable MIDI click so an external control can start a deck later.
    unlockAudio();
    session.portsChanged = (next) => {
      setPorts(next);
      bindings.retainPorts(next);
      if (!next.length) learn(null);
    };
    session.message = (event) => {
      if (input.current !== session || !activeNow.current) return;
      const selected = learning.current;
      if (selected) {
        if (bindings.learn(selected, event)) {
          learn(null);
          updateMappings();
          setLastMapped(selected);
        }
        return;
      }
      const command = bindings.command(event);
      if (command) void dispatch(command);
    };
    try {
      await session.open();
      if (input.current !== session || !activeNow.current) return;
      setPorts(session.ports());
      setConnection("on");
    } catch (problem) {
      if (input.current !== session || !activeNow.current) return;
      disconnect();
      setConnection("off");
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  }

  let status = "MIDI is off.";
  if (connection === "connecting") status = "Requesting MIDI access…";
  if (connection === "on") {
    status = ports.length ? "Connected: " + ports.map(({ name }) => name).join(" · ") : "Connect a MIDI controller.";
  }

  return (
    <details className="dj-midi">
      <summary>{t("MIDI controller")}</summary>
      <div className="dj-midi-body">
        <div className="dj-midi-actions">
          {connection === "off" ? (
            <Button size="sm" disabled={!!unsupported} onClick={() => void connect()}>{t("Enable MIDI")}</Button>
          ) : (
            <Button size="sm" onClick={() => {
              disconnect();
              setConnection("off");
              setPorts([]);
              learn(null);
              setError("");
            }}>{connection === "on" ? t("Disable MIDI") : t("Cancel MIDI connection")}</Button>
          )}
          <p role="status" className={error ? "dj-error" : "dj-muted"}>{error || unsupported || status}</p>
        </div>
        <div className="dj-midi-actions">
          <label className="dj-field">
            <span>{t("Control to map")}</span>
            <select value={target} onChange={(event) => {
              setTarget(event.target.value);
              learn(null);
            }}>
              {shown.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
          <Button size="sm" disabled={connection !== "on" || !ports.length}
            onClick={() => learn(learningTarget ? null : target)}>{learningTarget ? t("Cancel learn") : t("Learn control")}</Button>
          <Button size="sm" variant="ghost" disabled={!binding} onClick={() => {
            bindings.forget(target);
            learn(null);
            updateMappings();
          }}>{t("Remove mapping")}</Button>
        </div>
        <p className="dj-muted" aria-live="polite">
          {learningTarget ? (
            <>
              <strong>{t("Learning")}{" "}{targetLabel}</strong>{" · "}
              {isDjMidiFader(learningTarget) ? t("Move a fader or knob that sends MIDI CC.") : t("Press a pad or button that sends a MIDI note or CC.")}
            </>
          ) : lastMapped === target ? (
            "Mapping set for " + targetLabel + "."
          ) : (
            t("Enable MIDI, choose a control, then select Learn control and use it on your hardware.")
          )}
        </p>
        <p className="dj-muted" aria-live="polite">
          {binding
            ? binding.port.name + " · Channel " + (binding.channel + 1) + " · " + (binding.kind === "cc" ? "CC " : "Note ") + binding.number
            : t("No mapping for this control.")}
        </p>
      </div>
    </details>
  );
}
