import type { MidiInputEvent, MidiPortInfo } from "../midiInput";
import { CUE_SLOTS, EQ_BANDS, EQ_MAX_DB, EQ_MIN_DB, type DjControlCommand } from "./controls";
import { DECK_SLOTS, MAX_CROSSFADERS, type DeckId } from "./decks";

type MidiTarget = {
  id: string;
  label: string;
  command: DjControlCommand | ((value: number) => DjControlCommand);
  /** Sent when a momentary button is released. */
  release?: DjControlCommand;
};

const midiPosition = (value: number) => Math.round((value - 64) * 100 / (value < 64 ? 64 : 63)) / 100;
/** Centre detent at 0 dB, full cut to the minimum below it and full boost above it. */
const midiDb = (value: number) => {
  const position = midiPosition(value);
  return Math.round((position < 0 ? -position * EQ_MIN_DB : position * EQ_MAX_DB) * 10) / 10;
};

export const DJ_MIDI_TARGETS: readonly MidiTarget[] = [
  { id: "crossfader", label: "Crossfader", command: (value) => ({ type: "crossfader", value: midiPosition(value) }) },
  ...Array.from({ length: MAX_CROSSFADERS - 1 }, (_, n): MidiTarget => ({
    id: "crossfader-" + (n + 2), label: "Crossfader " + (n + 2),
    command: (value) => ({ type: "crossfader", value: midiPosition(value), index: n + 1 }),
  })),
  { id: "master", label: "Master level", command: (value) => ({ type: "master", value: Math.round(value * 150 / 127) / 100 }) },
  { id: "booth", label: "Booth level", command: (value) => ({ type: "booth", value: Math.round(value * 150 / 127) / 100 }) },
  ...DECK_SLOTS.flatMap((deck): MidiTarget[] => [
    { id: "play-" + deck, label: "Deck " + deck + " play/pause", command: { type: "toggle-play", deck } },
    { id: "loop-" + deck, label: "Deck " + deck + " loop", command: { type: "toggle-loop", deck } },
    { id: "loop-halve-" + deck, label: "Deck " + deck + " halve loop", command: { type: "loop-halve", deck } },
    { id: "loop-double-" + deck, label: "Deck " + deck + " double loop", command: { type: "loop-double", deck } },
    { id: "key-lock-" + deck, label: "Deck " + deck + " key lock", command: { type: "key-lock", deck } },
    { id: "volume-" + deck, label: "Deck " + deck + " volume", command: (value) => ({ type: "volume", deck, value: Math.round(value * 100 / 127) / 100 }) },
    { id: "echo-" + deck, label: "Deck " + deck + " echo amount", command: (value) => ({ type: "echo", deck, amount: Math.round(value * 100 / 127) / 100 }) },
    { id: "cue-transport-" + deck, label: "Deck " + deck + " transport cue", command: { type: "transport-cue", deck } },
    { id: "sync-" + deck, label: "Deck " + deck + " sync", command: { type: "sync", deck } },
    { id: "beat-back-" + deck, label: "Deck " + deck + " back 4 beats", command: { type: "beat-jump", deck, direction: -1 } },
    { id: "beat-forward-" + deck, label: "Deck " + deck + " forward 4 beats", command: { type: "beat-jump", deck, direction: 1 } },
    { id: "nudge-down-" + deck, label: "Deck " + deck + " pitch bend −", command: { type: "nudge", deck, direction: -1 }, release: { type: "nudge", deck, direction: 0 } },
    { id: "nudge-up-" + deck, label: "Deck " + deck + " pitch bend +", command: { type: "nudge", deck, direction: 1 }, release: { type: "nudge", deck, direction: 0 } },
    { id: "speed-" + deck, label: "Deck " + deck + " speed fader", command: (value) => ({ type: "speed-fader", deck, position: midiPosition(value) }) },
    { id: "filter-" + deck, label: "Deck " + deck + " filter", command: (value) => ({ type: "filter", deck, value: midiPosition(value) }) },
    { id: "trim-" + deck, label: "Deck " + deck + " trim", command: (value) => ({ type: "trim", deck, db: midiDb(value) }) },
    ...EQ_BANDS.flatMap((band): MidiTarget[] => [
      { id: `eq-${band}-${deck}`, label: `Deck ${deck} ${band} EQ`, command: (value) => ({ type: "eq", deck, band, db: midiDb(value) }) },
      { id: `kill-${band}-${deck}`, label: `Deck ${deck} kill ${band}`, command: { type: "kill", deck, band } },
    ]),
    ...CUE_SLOTS.map((slot): MidiTarget => ({
      id: "cue-" + deck + "-" + slot,
      label: "Deck " + deck + " cue " + slot,
      command: { type: "hot-cue", deck, slot },
    })),
  ]),
];

const targetDeck = (target: MidiTarget) => {
  const command = typeof target.command === "function" ? target.command(64) : target.command;
  return "deck" in command ? command.deck : null;
};
/** The targets for the decks and crossfaders shown, plus the master and booth. Bindings to the others are kept. */
export const djMidiTargetsFor = (decks: readonly DeckId[], crossfaders = 1) =>
  DJ_MIDI_TARGETS.filter((target) => {
    const command = typeof target.command === "function" ? target.command(64) : target.command;
    if (command.type === "crossfader") return (command.index ?? 0) < crossfaders;
    const deck = targetDeck(target);
    return !deck || decks.includes(deck);
  });

type MidiSource = Omit<MidiInputEvent, "value">;
export type DjMidiBinding = MidiSource & { target: string };
const STORAGE_KEY = "audiotheca.dj.midi.v1";

const findTarget = (id: string) => DJ_MIDI_TARGETS.find((target) => target.id === id);
export const isDjMidiFader = (id: string) => typeof findTarget(id)?.command === "function";
const sameSource = (a: MidiSource, b: MidiSource) =>
  a.port.id === b.port.id && a.channel === b.channel && a.kind === b.kind && a.number === b.number;
const pressed = (event: MidiInputEvent) => event.value >= (event.kind === "cc" ? 64 : 1);

export function loadDjMidiBindings(): DjMidiBinding[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.filter((binding): binding is DjMidiBinding => {
      if (!binding || typeof binding !== "object" || !findTarget(binding.target)) return false;
      const { port, channel, kind, number } = binding;
      return typeof port?.id === "string" && typeof port.name === "string"
        && Number.isInteger(channel) && channel >= 0 && channel < 16
        && Number.isInteger(number) && number >= 0 && number < 128
        && (kind === "cc" || (kind === "note" && !isDjMidiFader(binding.target)));
    });
  } catch {
    return [];
  }
}

export function saveDjMidiBindings(bindings: readonly DjMidiBinding[]) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings)); }
  catch { /* Storage can be unavailable. The current mapping still works. */ }
}

/** One physical control per command, with rising-edge handling for pads and buttons. */
export class DjMidiBindings {
  private held = new Set<DjMidiBinding>();

  constructor(private bindings: readonly DjMidiBinding[] = []) {}

  get mappings() { return this.bindings; }

  learn(target: string, event: MidiInputEvent): boolean {
    if (!findTarget(target)) return false;
    const analog = isDjMidiFader(target);
    if (analog ? event.kind !== "cc" : !pressed(event)) return false;

    const { port, kind, channel, number } = event;
    const binding = { target, port, kind, channel, number };
    this.replace(this.bindings.filter((row) => row.target !== target && !sameSource(row, event)).concat(binding));
    if (!analog) this.held.add(binding);
    return true;
  }

  forget(target: string) {
    this.replace(this.bindings.filter((row) => row.target !== target));
  }

  private replace(bindings: readonly DjMidiBinding[]) {
    this.bindings = bindings;
    for (const binding of this.held) {
      if (!bindings.includes(binding)) this.held.delete(binding);
    }
  }

  retainPorts(ports: readonly MidiPortInfo[]) {
    for (const binding of this.held) {
      if (!ports.some((port) => port.id === binding.port.id)) this.held.delete(binding);
    }
  }

  command(event: MidiInputEvent): DjControlCommand | null {
    const binding = this.bindings.find((row) => sameSource(row, event));
    if (!binding) return null;
    const action = findTarget(binding.target)?.command;
    if (!action) return null;
    if (typeof action === "function") return action(event.value);
    if (!pressed(event)) {
      const wasHeld = this.held.delete(binding);
      return wasHeld ? findTarget(binding.target)?.release ?? null : null;
    }
    if (this.held.has(binding)) return null;
    this.held.add(binding);
    return action;
  }
}
