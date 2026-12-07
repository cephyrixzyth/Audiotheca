import { clamp } from "../model";
import type { DeckId, DjEngine } from "./engine";
import { loopRange, MAX_RATE, MIN_RATE, phaseAlignedPosition, shiftLoop, snapToBeat, syncRate, type Loop } from "./math";

export const CUE_SLOTS = [1, 2, 3, 4] as const;
export const LOOP_LENGTHS = [1, 2, 4, 8, 16] as const;
export type CueSlot = typeof CUE_SLOTS[number];
export type LoopLength = typeof LOOP_LENGTHS[number];
export type DeckTrack = { key: string; name: string; duration: number; peaks: Float32Array };
export type DeckState = {
  track: DeckTrack | null;
  loading: boolean;
  bpm: number | null;
  beatOrigin: number | null;
  speed: number;
  cuePoint: number;
  cues: (number | null)[];
  loop: Loop | null;
  loopBeats: LoopLength;
};
export type DeckFrame = { position: number; playing: boolean };

export const newDeckState = (): DeckState => ({
  track: null,
  loading: false,
  bpm: null,
  beatOrigin: null,
  speed: 1,
  cuePoint: 0,
  cues: CUE_SLOTS.map(() => null),
  loop: null,
  loopBeats: 4,
});

export type DjControlCommand =
  | { type: "crossfader" | "master"; value: number }
  | { type: "play" | "pause" | "toggle-play"; deck: DeckId }
  | { type: "seek"; deck: DeckId; seconds: number }
  | { type: "beat-jump"; deck: DeckId; direction: -1 | 1 }
  | { type: "transport-cue"; deck: DeckId }
  | { type: "hot-cue" | "clear-cue"; deck: DeckId; slot: CueSlot }
  | { type: "toggle-loop"; deck: DeckId }
  | { type: "shift-loop"; deck: DeckId; direction: -1 | 1 }
  | { type: "align-beat"; deck: DeckId }
  | { type: "loop-length"; deck: DeckId; beats: LoopLength }
  | { type: "track-bpm"; deck: DeckId; bpm: number | null }
  | { type: "speed"; deck: DeckId; rate: number }
  | { type: "sync"; deck: DeckId; targetBpm: number };

export type DjControlDispatch = (command: DjControlCommand) => Promise<void>;

export type DjControlHost = {
  active: () => boolean;
  engine: () => DjEngine | null;
  deck: (id: DeckId) => DeckState;
  updateDeck: (id: DeckId, patch: Partial<DeckState>) => void;
  updateMixer: (control: "crossfader" | "master", value: number) => void;
  refresh: () => void;
  report: (message: string) => void;
};

/** Dispatches to the live engine and its shared state from a UI, MIDI port or spatial control. */
export function createDjControls(host: DjControlHost) {
  const starting = new Map<DeckId, object>();

  const dispatch: DjControlDispatch = async (command) => {
    if (!host.active()) return;
    const player = host.engine();
    if (!("deck" in command)) {
      if (!Number.isFinite(command.value)) return;
      if (command.type === "crossfader") {
        const value = clamp(command.value, -1, 1);
        player?.setCrossfader(value);
        host.updateMixer("crossfader", value);
      } else {
        const value = clamp(command.value, 0, 1.5);
        player?.setMaster(value);
        host.updateMixer("master", value);
      }
      return;
    }

    const id = command.deck;
    const deck = player?.decks[id];
    const state = host.deck(id);
    if (!player || !deck || !state.track) return;
    const duration = state.track.duration;
    const snap = (seconds: number) => state.bpm && state.beatOrigin !== null
      ? Math.min(duration, snapToBeat(seconds, state.bpm, state.beatOrigin))
      : seconds;

    const seek = (seconds: number) => {
      if (!Number.isFinite(seconds)) return;
      deck.seek(seconds);
      if (state.loop && (deck.position < state.loop.start || deck.position >= state.loop.end)) {
        host.updateDeck(id, { loop: null });
      }
    };
    const changeLoop = (loop: Loop | null) => {
      deck.setLoop(loop);
      host.updateDeck(id, { loop });
    };
    const startLoop = (beats: LoopLength) => {
      const loop = loopRange(snap(deck.position), beats, state.bpm ?? 0, duration);
      if (!loop) {
        host.report(state.bpm ? "Seek earlier or choose a shorter loop." : "Set the track BPM before starting a loop.");
        return false;
      }
      changeLoop(loop);
      return true;
    };
    const changeSpeed = (rate: number) => {
      if (!Number.isFinite(rate)) return;
      const speed = clamp(rate, MIN_RATE, MAX_RATE);
      deck.setRate(speed);
      host.updateDeck(id, { speed });
    };

    try {
      switch (command.type) {
        case "transport-cue":
        case "play":
        case "pause":
        case "toggle-play": {
          host.report("");
          if (command.type === "transport-cue") {
            if (deck.playing || starting.has(id)) {
              starting.delete(id);
              deck.pause();
              seek(state.cuePoint);
              break;
            }
            if (Math.abs(deck.position - state.cuePoint) >= 0.02) {
              const cuePoint = snap(deck.position);
              host.updateDeck(id, { cuePoint });
              seek(cuePoint);
              break;
            }
          }
          if (command.type === "pause" || (command.type === "toggle-play" && (deck.playing || starting.has(id)))) {
            starting.delete(id);
            deck.pause();
          } else if (!deck.playing && !starting.has(id)) {
            const token = {};
            starting.set(id, token);
            try {
              await player.context.resume();
              if (starting.get(id) === token && host.active() && host.engine() === player && host.deck(id).track === state.track) {
                deck.play();
              }
            } finally {
              if (starting.get(id) === token) starting.delete(id);
            }
          }
          break;
        }
        case "seek":
          seek(command.seconds);
          break;
        case "beat-jump":
          if (state.bpm) seek(deck.position + command.direction * 4 * 60 / state.bpm);
          break;
        case "hot-cue":
        case "clear-cue": {
          if (!CUE_SLOTS.includes(command.slot)) break;
          const index = command.slot - 1;
          const cue = state.cues[index];
          if (command.type === "hot-cue" && cue !== null) seek(cue);
          else {
            const cues = state.cues.slice();
            cues[index] = command.type === "clear-cue" ? null : snap(deck.position);
            host.updateDeck(id, { cues });
          }
          break;
        }
        case "toggle-loop":
          if (state.loop) changeLoop(null);
          else startLoop(state.loopBeats);
          break;
        case "shift-loop":
          if (state.loop) changeLoop(shiftLoop(state.loop, command.direction, duration));
          break;
        case "align-beat":
          if (state.bpm) host.updateDeck(id, { beatOrigin: deck.position % (60 / state.bpm) });
          break;
        case "loop-length":
          if (LOOP_LENGTHS.includes(command.beats) && (!state.loop || startLoop(command.beats))) {
            host.updateDeck(id, { loopBeats: command.beats });
          }
          break;
        case "track-bpm":
          if (command.bpm !== null && !(command.bpm >= 30 && command.bpm <= 300)) break;
          if (command.bpm !== state.bpm && state.loop) changeLoop(null);
          host.updateDeck(id, { bpm: command.bpm, ...(command.bpm === null ? { beatOrigin: null } : {}) });
          break;
        case "speed":
          changeSpeed(command.rate);
          break;
        case "sync": {
          const rate = syncRate(state.bpm ?? 0, command.targetBpm);
          if (rate === null) host.report("The matching tempo is outside the deck's speed range.");
          else {
            changeSpeed(rate);
            const other = id === "A" ? "B" : "A";
            const reference = host.deck(other);
            if (state.bpm && state.beatOrigin !== null && reference.bpm && reference.beatOrigin !== null) {
              const position = phaseAlignedPosition(deck.position, state.bpm, state.beatOrigin,
                player.decks[other].position, reference.bpm, reference.beatOrigin);
              if (position < duration) seek(position);
            }
          }
          break;
        }
      }
      if (host.active()) host.refresh();
    } catch (error) {
      if (host.active()) host.report(error instanceof Error ? error.message : String(error));
    }
  };

  return { dispatch, cancelPending: () => starting.clear() };
}
