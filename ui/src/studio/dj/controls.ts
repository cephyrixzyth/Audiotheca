import { clamp, fromDb } from "../model";
import type { BandPeaks } from "./bands";
import { MAX_CROSSFADERS } from "./decks";
import type { DeckId, DjEngine, Echo, EqBand } from "./engine";
import { shiftKey, type KeyEstimate, type MusicalKey } from "./key";
import { DEFAULT_FX, untilNextBeat, type BeatFxSettings, type SamplerMode } from "./beatFx";
import type { Phrase } from "./energy";
import { loopRange, MAX_RATE, MIN_RATE, phaseAlignedPosition, shiftLoop, snapToBeat, syncRate, type Loop } from "./math";

export const CUE_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
/** Loop roll lengths in beats, for the roll pads. */
export const ROLL_BEATS = [0.03125, 0.0625, 0.125, 0.25, 0.5, 1, 2, 4] as const;
/** Beat jump sizes for the jump pads, in beats. */
export const JUMP_BEATS = [-16, -4, -1, -0.5, 0.5, 1, 4, 16] as const;
export const LOOP_LENGTHS = [0.25, 0.5, 1, 2, 4, 8, 16] as const;
export type CueSlot = typeof CUE_SLOTS[number];
export type LoopLength = typeof LOOP_LENGTHS[number];
export const EQ_BANDS: readonly EqBand[] = ["low", "mid", "high"];
export const EQ_MIN_DB = -24;
export const EQ_MAX_DB = 9;
export const KILL_DB = -60;
export const NUDGE = 0.04;
export const SPEED_RANGES = [
  { id: "8", label: "±8%", min: 0.92, max: 1.08 },
  { id: "16", label: "±16%", min: 0.84, max: 1.16 },
  { id: "50", label: "±50%", min: MIN_RATE, max: 1.5 },
  { id: "wide", label: "½× to 2×", min: MIN_RATE, max: MAX_RATE },
] as const;
export type SpeedRange = typeof SPEED_RANGES[number]["id"];
export const speedRange = (id: SpeedRange) => SPEED_RANGES.find((range) => range.id === id) ?? SPEED_RANGES[3];
export type DeckTrack = { key: string; name: string; duration: number; peaks: Float32Array; bands?: BandPeaks };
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
  key: KeyEstimate | null;
  keyLock: boolean;
  volume: number;
  echo: Echo;
  eq: Record<EqBand, number>;
  kills: Record<EqBand, boolean>;
  filter: number;
  trim: number;
  speedRange: SpeedRange;
  /** 1 to 10, from the track's loudness, onsets and brightness. */
  energy: number | null;
  phrases: Phrase[];
  /** Hot cue names brought in from other DJ software. */
  cueNames: (string | null)[];
  fx: BeatFxSettings;
  /** The loop roll length held down, if any. */
  roll: number | null;
};
export type DeckFrame = { position: number; playing: boolean; level: number };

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
  key: null,
  keyLock: false,
  volume: 1,
  echo: { amount: 0, beats: 0.75 },
  eq: { low: 0, mid: 0, high: 0 },
  kills: { low: false, mid: false, high: false },
  filter: 0,
  trim: 0,
  speedRange: "wide",
  energy: null,
  phrases: [],
  cueNames: CUE_SLOTS.map(() => null),
  fx: { ...DEFAULT_FX },
  roll: null,
});

/** Mixer settings that stay with a deck when a new track loads. */
export const carriedSettings = (state: DeckState): Partial<DeckState> => ({
  loopBeats: state.loopBeats, keyLock: state.keyLock, volume: state.volume, echo: state.echo,
  eq: state.eq, kills: state.kills, filter: state.filter, speedRange: state.speedRange, fx: { ...state.fx, on: false },
});

/** The key heard from a deck, after any speed change that key lock does not correct. */
export function heardKey(state: DeckState): MusicalKey | null {
  if (!state.key) return null;
  return state.keyLock ? state.key : shiftKey(state.key, state.speed);
}

export const loopLengthLabel = (beats: number) =>
  beats === 0.25 ? "1/4 beat" : beats === 0.5 ? "1/2 beat" : `${beats} ${beats === 1 ? "beat" : "beats"}`;

export type DjControlCommand =
  | { type: "master" | "booth"; value: number }
  /** `index` picks a crossfader; the first when left out. */
  | { type: "crossfader"; value: number; index?: number }
  | { type: "play" | "pause" | "toggle-play"; deck: DeckId }
  | { type: "seek"; deck: DeckId; seconds: number }
  /** Jumps 4 beats, or `beats` when given. */
  | { type: "beat-jump"; deck: DeckId; direction: -1 | 1; beats?: number }
  /** Holds a short loop while pressed; on release the track carries on where it would have been. */
  | { type: "loop-roll"; deck: DeckId; beats: number; active: boolean }
  | { type: "beat-fx"; deck: DeckId; effect?: BeatFxSettings["effect"]; division?: number; wet?: number; on?: boolean }
  | { type: "transport-cue"; deck: DeckId }
  | { type: "hot-cue" | "clear-cue"; deck: DeckId; slot: CueSlot }
  | { type: "toggle-loop"; deck: DeckId }
  | { type: "loop-halve" | "loop-double"; deck: DeckId }
  | { type: "key-lock"; deck: DeckId; enabled?: boolean }
  | { type: "volume"; deck: DeckId; value: number }
  | { type: "echo"; deck: DeckId; amount?: number; beats?: number }
  | { type: "shift-loop"; deck: DeckId; direction: -1 | 1 }
  | { type: "align-beat"; deck: DeckId }
  | { type: "loop-length"; deck: DeckId; beats: LoopLength }
  | { type: "track-bpm"; deck: DeckId; bpm: number | null }
  | { type: "speed"; deck: DeckId; rate: number }
  | { type: "sync"; deck: DeckId; targetBpm?: number }
  | { type: "speed-fader"; deck: DeckId; position: number }
  | { type: "speed-range"; deck: DeckId; range: SpeedRange }
  | { type: "nudge"; deck: DeckId; direction: -1 | 0 | 1 }
  | { type: "eq"; deck: DeckId; band: EqBand; db: number }
  | { type: "kill"; deck: DeckId; band: EqBand; enabled?: boolean }
  | { type: "filter"; deck: DeckId; value: number }
  | { type: "trim"; deck: DeckId; db: number };

export type DjMixCommand =
  | { type: "master-fx"; effect?: BeatFxSettings["effect"]; division?: number; wet?: number; on?: boolean }
  /** A sampler pad press or release; quantized pads start on the next beat of the leading deck. */
  | { type: "sampler"; slot: number; active: boolean }
  | { type: "sampler-mode"; slot: number; mode: SamplerMode }
  | { type: "sampler-level"; value: number };

export type DjControlDispatch = (command: DjControlCommand | DjMixCommand) => Promise<void>;

export type DjControlHost = {
  active: () => boolean;
  engine: () => DjEngine | null;
  deck: (id: DeckId) => DeckState;
  updateDeck: (id: DeckId, patch: Partial<DeckState>) => void;
  updateMixer: (control: "crossfader" | "master" | "booth", value: number, index?: number) => void;
  /** The deck `id` syncs to. Without it, decks A and B sync to each other. */
  partner?: (id: DeckId) => DeckId | null;
  refresh: () => void;
  report: (message: string) => void;
  /** The deck the sampler quantizes to (the leading deck), with its clock. */
  clock?: () => { position: number; bpm: number | null; origin: number | null; speed: number } | null;
  /** Whether sampler pads wait for the next beat. */
  quantize?: () => boolean;
  /** Shows the master effect and sampler state after a change. */
  updateMix?: () => void;
};

/** Dispatches to the live engine and its shared state from a UI, MIDI port or spatial control. */
export function createDjControls(host: DjControlHost) {
  const starting = new Map<DeckId, object>();
  /** Where each rolling deck would be without the roll: its position and the context time at the press. */
  const rolls = new Map<DeckId, { position: number; at: number }>();

  const dispatch: DjControlDispatch = async (command) => {
    if (!host.active()) return;
    const player = host.engine();
    if (command.type === "master-fx" || command.type === "sampler" || command.type === "sampler-mode" || command.type === "sampler-level") {
      if (!player) return;
      if (command.type === "master-fx") player.masterFx.set(command);
      else if (command.type === "sampler-mode") player.sampler.setMode(command.slot, command.mode);
      else if (command.type === "sampler-level") player.sampler.setVolume(command.value);
      else {
        if (command.active) await player.context.resume().catch(() => undefined);
        const clock = host.quantize?.() ? host.clock?.() : null;
        const wait = clock ? untilNextBeat(clock.position, clock.bpm, clock.origin, clock.speed) : 0;
        player.sampler.trigger(command.slot, command.active, player.context.currentTime + wait);
      }
      host.updateMix?.();
      return;
    }
    if (!("deck" in command)) {
      if (!Number.isFinite(command.value)) return;
      if (command.type === "crossfader") {
        const value = clamp(command.value, -1, 1);
        const index = command.index ?? 0;
        if (!Number.isInteger(index) || index < 0 || index >= MAX_CROSSFADERS) return;
        player?.setCrossfader(value, false, undefined, index);
        host.updateMixer("crossfader", value, index);
      } else if (command.type === "booth") {
        const value = clamp(command.value, 0, 1.5);
        player?.setBooth(value);
        host.updateMixer("booth", value);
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
      // The deck's own rule, on where the seek was sent: the heard position lags it by the
      // key-lock delay, which would drop a loop here that the deck goes on playing.
      const target = Math.min(Math.max(seconds, 0), duration);
      if (state.loop && (target < state.loop.start || target >= state.loop.end)) {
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
            }
            // A stopped deck stays stopped: CUE only sets or returns to the cue point.
            break;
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
        case "beat-jump": {
          const beats = command.beats !== undefined && Number.isFinite(command.beats) && command.beats > 0 && command.beats <= 64 ? command.beats : 4;
          if (state.bpm) seek(deck.position + command.direction * beats * 60 / state.bpm);
          break;
        }
        case "loop-roll": {
          if (command.active) {
            if (!state.bpm || !(command.beats > 0 && command.beats <= 16)) break;
            if (!rolls.has(id)) rolls.set(id, { position: deck.position, at: player.context.currentTime });
            const loop = loopRange(snap(deck.position), command.beats, state.bpm, duration);
            if (!loop) break;
            changeLoop(loop);
            host.updateDeck(id, { roll: command.beats });
          } else {
            const slip = rolls.get(id);
            rolls.delete(id);
            if (!slip || state.roll === null) break;
            changeLoop(null);
            const elapsed = deck.playing ? (player.context.currentTime - slip.at) * state.speed : 0;
            seek(Math.min(duration, slip.position + elapsed));
            host.updateDeck(id, { roll: null });
          }
          break;
        }
        case "beat-fx": {
          deck.fx.set(command);
          host.updateDeck(id, { fx: deck.fx.state });
          break;
        }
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
        case "loop-halve":
        case "loop-double": {
          const index = LOOP_LENGTHS.indexOf(state.loopBeats) + (command.type === "loop-halve" ? -1 : 1);
          const beats = LOOP_LENGTHS[index];
          if (beats === undefined) break;
          if (state.loop && state.bpm) {
            const loop = loopRange(state.loop.start, beats, state.bpm, duration);
            if (!loop) {
              host.report("The longer loop would run past the end of the track.");
              break;
            }
            changeLoop(loop);
          }
          host.updateDeck(id, { loopBeats: beats });
          break;
        }
        case "key-lock": {
          const keyLock = command.enabled ?? !state.keyLock;
          deck.setKeyLock(keyLock);
          host.updateDeck(id, { keyLock });
          break;
        }
        case "volume": {
          if (!Number.isFinite(command.value)) break;
          const volume = clamp(command.value, 0, 1);
          deck.setVolume(volume);
          host.updateDeck(id, { volume });
          break;
        }
        case "echo": {
          const amount = command.amount ?? state.echo.amount;
          const beats = command.beats ?? state.echo.beats;
          if (!Number.isFinite(amount) || !(beats > 0 && beats <= 4)) break;
          const echo = { amount: clamp(amount, 0, 1), beats };
          deck.setEcho(echo);
          host.updateDeck(id, { echo });
          break;
        }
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
        case "speed-fader": {
          if (!Number.isFinite(command.position)) break;
          const range = speedRange(state.speedRange);
          const position = clamp(command.position, -1, 1);
          changeSpeed(position < 0 ? 1 + position * (1 - range.min) : 1 + position * (range.max - 1));
          break;
        }
        case "speed-range":
          if (SPEED_RANGES.some((range) => range.id === command.range)) host.updateDeck(id, { speedRange: command.range });
          break;
        case "nudge":
          deck.setRate(state.speed * (1 + command.direction * NUDGE));
          break;
        case "eq": {
          if (!EQ_BANDS.includes(command.band) || !Number.isFinite(command.db)) break;
          const db = Math.round(clamp(command.db, EQ_MIN_DB, EQ_MAX_DB) * 10) / 10;
          if (!state.kills[command.band]) deck.setEq(command.band, db);
          host.updateDeck(id, { eq: { ...state.eq, [command.band]: db } });
          break;
        }
        case "kill": {
          if (!EQ_BANDS.includes(command.band)) break;
          const kill = command.enabled ?? !state.kills[command.band];
          deck.setEq(command.band, kill ? KILL_DB : state.eq[command.band]);
          host.updateDeck(id, { kills: { ...state.kills, [command.band]: kill } });
          break;
        }
        case "filter": {
          if (!Number.isFinite(command.value)) break;
          // A small dead zone around the centre so a knob rests at "off".
          const filter = Math.abs(command.value) < 0.02 ? 0 : clamp(command.value, -1, 1);
          deck.setFilter(filter);
          host.updateDeck(id, { filter });
          break;
        }
        case "trim": {
          if (!Number.isFinite(command.db)) break;
          const trim = Math.round(clamp(command.db, EQ_MIN_DB, EQ_MAX_DB) * 10) / 10;
          deck.setTrim(fromDb(trim));
          host.updateDeck(id, { trim });
          break;
        }
        case "sync": {
          const other = host.partner ? host.partner(id) : id === "A" ? "B" : id === "B" ? "A" : null;
          const partner = other ? host.deck(other) : null;
          const target = command.targetBpm ?? (partner?.bpm ? partner.bpm * partner.speed : 0);
          if (!target) {
            host.report("Set a BPM on both decks before syncing.");
            break;
          }
          const rate = syncRate(state.bpm ?? 0, target);
          if (rate === null) host.report("The matching tempo is outside the deck's speed range.");
          else {
            changeSpeed(rate);
            const reference = partner;
            const playing = other ? player.decks[other] : undefined;
            if (playing && reference && state.bpm && state.beatOrigin !== null && reference.bpm && reference.beatOrigin !== null) {
              const position = phaseAlignedPosition(deck.position, state.bpm, state.beatOrigin,
                playing.position, reference.bpm, reference.beatOrigin);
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
