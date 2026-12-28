/**
 * Automix: plays a queue of tracks on two decks and mixes each into the next
 * with a chosen transition, on the beat grid. The runner drives the decks
 * through the same control commands as the UI and MIDI.
 */
import type { DeckState, DjControlCommand } from "./controls";
import type { DeckId } from "./decks";
import { outroStart } from "./energy";
import { MIN_RATE } from "./math";

export type TransitionStyle = "crossfade" | "bass-swap" | "filter" | "echo-out" | "cut" | "brake";
export const TRANSITIONS: readonly { id: TransitionStyle; label: string; hint: string }[] = [
  { id: "crossfade", label: "Crossfade", hint: "An even blend across the whole transition" },
  { id: "bass-swap", label: "Bass swap", hint: "Blend with the incoming bass cut, then swap the low end halfway" },
  { id: "filter", label: "Filter sweep", hint: "Sweep the outgoing track up a high-pass filter, then fade it" },
  { id: "echo-out", label: "Echo out", hint: "Throw the outgoing track into an echo and cut to the next one" },
  { id: "cut", label: "Cut on the bar", hint: "Switch on the next downbeat" },
  { id: "brake", label: "Brake", hint: "Slow the outgoing track to a stop, as a turntable does" },
];

export type AutomixOptions = {
  style: TransitionStyle;
  /** Transition length in bars of 4 beats. */
  bars: number;
  /** Start the transition at the outgoing track's outro phrase when it has one. */
  atOutro: boolean;
  syncTempo: boolean;
  /** Start each track at its first sound and leave out silence at the end. */
  skipSilence: boolean;
  /** With an empty queue, pick the best next track from the analysed collection. */
  smartFill: boolean;
};
export const DEFAULT_AUTOMIX: AutomixOptions = { style: "crossfade", bars: 8, atOutro: true, syncTempo: true, skipSilence: true, smartFill: false };
export const AUTOMIX_BARS = [1, 2, 4, 8, 16, 32] as const;

export type QueueItem = { key: string; name: string; path: string };

/** Where the transition's mix values sit at progress `p` (0 to 1). */
export type TransitionFrame = {
  /** 0 is all outgoing, 1 all incoming. */
  blend: number;
  fromLowKill: boolean;
  toLowKill: boolean;
  /** Outgoing deck filter, -1 to 1. */
  fromFilter: number;
  fromEcho: number;
  /** Outgoing deck speed, as a fraction of its speed before the transition. */
  fromSpeed: number;
};

export function transitionFrame(style: TransitionStyle, p: number): TransitionFrame {
  const t = Math.max(0, Math.min(1, p));
  const frame: TransitionFrame = { blend: t, fromLowKill: false, toLowKill: false, fromFilter: 0, fromEcho: 0, fromSpeed: 1 };
  switch (style) {
    case "bass-swap":
      frame.blend = t < 0.15 ? t / 0.15 * 0.5 : t < 0.85 ? 0.5 : 0.5 + (t - 0.85) / 0.15 * 0.5;
      frame.toLowKill = t < 0.5;
      frame.fromLowKill = t >= 0.5;
      break;
    case "filter":
      frame.fromFilter = Math.min(0.85, t * 0.95);
      frame.blend = t < 0.55 ? t / 0.55 * 0.35 : 0.35 + (t - 0.55) / 0.45 * 0.65;
      break;
    case "echo-out":
      frame.blend = t < 0.5 ? 0 : 1;
      frame.fromEcho = t >= 0.4 ? 0.75 : 0;
      break;
    case "cut":
      frame.blend = 1;
      break;
    case "brake":
      frame.blend = t < 0.75 ? 0 : 1;
      frame.fromSpeed = t < 0.5 ? 1 : Math.max(MIN_RATE, 1 - (t - 0.5) / 0.25 * (1 - MIN_RATE));
      break;
  }
  return frame;
}

/** First and last positions above `threshold` in a deck's peak overview. */
export function audibleRange(peaks: Float32Array, duration: number, threshold = 0.02): [number, number] {
  if (!peaks.length || !duration) return [0, duration];
  const step = duration / peaks.length;
  let first = 0;
  while (first < peaks.length && peaks[first] < threshold) first++;
  let last = peaks.length - 1;
  while (last > first && peaks[last] < threshold) last--;
  if (first >= peaks.length) return [0, duration];
  return [first * step, Math.min(duration, (last + 1) * step)];
}

const beatSeconds = (state: DeckState) => state.bpm ? 60 / (state.bpm * state.speed) : 0.5;

/** When the outgoing deck should start its transition, in track seconds. */
export function transitionStart(state: DeckState, options: AutomixOptions) {
  const track = state.track;
  if (!track) return Infinity;
  const length = options.bars * 4 * beatSeconds(state) * state.speed;
  const end = options.skipSilence ? audibleRange(track.peaks, track.duration)[1] : track.duration;
  const outro = options.atOutro ? outroStart(state.phrases) : null;
  const latest = Math.max(0, end - length);
  return outro !== null && outro < latest && outro > latest - length * 4 ? outro : latest;
}

/** Where the incoming deck starts: its first downbeat after any silence at the start. */
export function entryPoint(state: DeckState, options: AutomixOptions) {
  const track = state.track;
  if (!track) return 0;
  let start = options.skipSilence ? audibleRange(track.peaks, track.duration)[0] : 0;
  if (state.bpm && state.beatOrigin !== null) {
    const beat = 60 / state.bpm;
    const bar = beat * 4;
    start = state.beatOrigin + Math.max(0, Math.ceil((start - state.beatOrigin - 0.01) / bar)) * bar;
  }
  return Math.max(0, Math.min(start, track.duration - 1));
}

export type AutomixHost = {
  /** The two decks automix uses: the left and right of a crossfader. */
  pair: () => { left: DeckId; right: DeckId; crossfader: number } | null;
  deck: (id: DeckId) => DeckState;
  frame: (id: DeckId) => { position: number; playing: boolean };
  load: (id: DeckId, item: QueueItem) => Promise<boolean>;
  dispatch: (command: DjControlCommand) => Promise<void>;
  /** Takes the next track from the queue, or a smart-fill pick. */
  next: () => QueueItem | null;
  report: (message: string) => void;
  /** Called whenever the runner's status changes. */
  changed: () => void;
};

export type AutomixStatus =
  | { phase: "off" }
  | { phase: "playing"; live: DeckId; next: DeckId; startsAt: number }
  | { phase: "mixing"; from: DeckId; to: DeckId; progress: number };

type Saved = { speed: number; filter: number; echo: number; kills: boolean };

export class AutomixRunner {
  options: AutomixOptions = { ...DEFAULT_AUTOMIX };
  private phase: "off" | "start" | "playing" | "mixing" = "off";
  private live: DeckId | null = null;
  private loading = false;
  private preloaded: string | null = null;
  private mix: { from: DeckId; to: DeckId; started: number; length: number; saved: Saved; startTrack: string; waiting: boolean } | null = null;
  /** Tracks automix has already played, so a deck still holding one is not taken as the next. */
  private done = new Set<string>();
  private forceNow = false;
  status: AutomixStatus = { phase: "off" };

  constructor(private readonly host: AutomixHost) {}

  get running() { return this.phase !== "off"; }

  start() {
    if (this.phase !== "off") return;
    const pair = this.host.pair();
    if (!pair) {
      this.host.report("Automix needs two decks on either side of a crossfader.");
      return;
    }
    const playing = [pair.left, pair.right].find((id) => this.host.frame(id).playing && this.host.deck(id).track);
    this.live = playing ?? null;
    this.phase = playing ? "playing" : "start";
    this.preloaded = null;
    this.done.clear();
    this.update(0);
  }

  async stop() {
    if (this.mix) await this.finish(false);
    this.phase = "off";
    this.live = null;
    this.mix = null;
    this.status = { phase: "off" };
    this.host.changed();
  }

  /** Starts the transition on the next tick, without waiting for the outro. */
  mixNow() { this.forceNow = true; }

  private other(id: DeckId) {
    const pair = this.host.pair();
    if (!pair) return null;
    return id === pair.left ? pair.right : pair.left;
  }

  private side(id: DeckId) {
    const pair = this.host.pair();
    return pair && id === pair.left ? -1 : 1;
  }

  private async crossfade(from: DeckId, blend: number) {
    const pair = this.host.pair();
    if (!pair) return;
    const a = this.side(from);
    await this.host.dispatch({ type: "crossfader", index: pair.crossfader, value: a + (-a - a) * blend });
  }

  private ticking = false;

  /** `now` in seconds (the audio context clock). A tick still running makes the next one wait its turn. */
  async tick(now: number) {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.step(now);
    } finally {
      this.ticking = false;
    }
  }

  private async step(now: number) {
    if (this.phase === "off" || this.loading) return;
    const pair = this.host.pair();
    if (!pair) return void this.stop();
    if (this.phase === "start") {
      const item = this.host.next();
      if (!item) {
        this.host.report("Add tracks to the automix queue first.");
        return void this.stop();
      }
      this.loading = true;
      const ok = await this.host.load(pair.left, item).finally(() => { this.loading = false; });
      if (!ok || this.phase !== "start") return;
      const state = this.host.deck(pair.left);
      await this.host.dispatch({ type: "seek", deck: pair.left, seconds: entryPoint(state, this.options) });
      await this.crossfade(pair.left, 0);
      await this.host.dispatch({ type: "play", deck: pair.left });
      this.live = pair.left;
      this.phase = "playing";
      this.preloaded = null;
    }
    if (this.phase === "playing" && this.live) {
      const live = this.live;
      const next = this.other(live)!;
      const liveState = this.host.deck(live);
      const liveFrame = this.host.frame(live);
      const nextState = this.host.deck(next);
      if (liveState.track) this.done.add(liveState.track.key);
      // A track the DJ cued on the other deck goes next, ahead of the queue.
      if (!this.preloaded && nextState.track && !nextState.loading && !this.done.has(nextState.track.key) && !this.host.frame(next).playing) {
        this.preloaded = nextState.track.key;
      }
      if (!this.preloaded || nextState.track?.key !== this.preloaded) {
        const item = this.host.next();
        if (item) {
          this.loading = true;
          const ok = await this.host.load(next, item).finally(() => { this.loading = false; });
          this.preloaded = ok ? this.host.deck(next).track?.key ?? null : null;
          if (!ok) return;
        } else if (!liveFrame.playing) {
          this.host.report("Automix reached the end of the queue.");
          return void this.stop();
        } else {
          this.update(Infinity);
          return;
        }
      }
      const startsAt = transitionStart(liveState, this.options);
      this.update(startsAt);
      if (!this.forceNow && liveFrame.position < startsAt && liveFrame.playing) return;
      this.forceNow = false;
      await this.begin(live, next, now);
      return;
    }
    if (this.phase === "mixing" && this.mix) {
      const { from, to, started, length } = this.mix;
      if (now < started) return;
      if (this.mix.waiting) {
        this.mix.waiting = false;
        await this.host.dispatch({ type: "play", deck: to });
      }
      const p = length > 0 ? (now - started) / length : 1;
      const frame = transitionFrame(this.options.style, p);
      const fromState = this.host.deck(from);
      const toState = this.host.deck(to);
      if (fromState.track?.key !== this.mix.startTrack) {
        // The DJ loaded something else on the outgoing deck: hand the mix over as it stands.
        await this.finish(true);
        return;
      }
      await this.crossfade(from, frame.blend);
      if (fromState.kills.low !== frame.fromLowKill) await this.host.dispatch({ type: "kill", deck: from, band: "low", enabled: frame.fromLowKill });
      if (toState.kills.low !== frame.toLowKill) await this.host.dispatch({ type: "kill", deck: to, band: "low", enabled: frame.toLowKill });
      if (this.options.style === "filter") await this.host.dispatch({ type: "filter", deck: from, value: frame.fromFilter });
      if (this.options.style === "echo-out" && Math.abs(fromState.echo.amount - frame.fromEcho) > 0.01) {
        await this.host.dispatch({ type: "echo", deck: from, amount: frame.fromEcho, beats: 0.75 });
      }
      if (this.options.style === "brake") await this.host.dispatch({ type: "speed", deck: from, rate: this.mix.saved.speed * frame.fromSpeed });
      this.status = { phase: "mixing", from, to, progress: Math.min(1, p) };
      this.host.changed();
      if (p >= 1) await this.finish(true);
    }
  }

  private update(startsAt: number) {
    if (this.phase === "playing" && this.live) {
      this.status = { phase: "playing", live: this.live, next: this.other(this.live)!, startsAt };
    } else this.status = this.phase === "off" ? { phase: "off" } : this.status;
    this.host.changed();
  }

  private async begin(from: DeckId, to: DeckId, now: number) {
    const fromState = this.host.deck(from);
    const toState = this.host.deck(to);
    await this.host.dispatch({ type: "seek", deck: to, seconds: entryPoint(toState, this.options) });
    if (this.options.syncTempo && fromState.bpm && toState.bpm) await this.host.dispatch({ type: "sync", deck: to, targetBpm: fromState.bpm * fromState.speed });
    let delay = 0;
    if (this.options.style === "cut" && fromState.bpm && fromState.beatOrigin !== null) {
      // Wait for the outgoing deck's next downbeat.
      const bar = 240 / fromState.bpm;
      const position = this.host.frame(from).position;
      const phase = (((position - fromState.beatOrigin) / bar) % 1 + 1) % 1;
      delay = phase > 0.98 ? 0 : (1 - phase) * bar / fromState.speed;
    }
    const saved = { speed: fromState.speed, filter: fromState.filter, echo: fromState.echo.amount, kills: fromState.kills.low };
    if (!delay) await this.host.dispatch({ type: "play", deck: to });
    this.phase = "mixing";
    const length = this.options.style === "cut" ? 0 : this.options.bars * 4 * beatSeconds(fromState);
    this.mix = { from, to, started: now + delay, length, saved, startTrack: fromState.track?.key ?? "", waiting: delay > 0 };
    this.status = { phase: "mixing", from, to, progress: 0 };
    this.host.changed();
  }

  private async finish(continueMix: boolean) {
    const mix = this.mix;
    if (!mix) return;
    this.mix = null;
    const { from, to, saved } = mix;
    await this.crossfade(from, 1);
    if (this.host.deck(from).track?.key === mix.startTrack) await this.host.dispatch({ type: "pause", deck: from });
    await this.host.dispatch({ type: "kill", deck: from, band: "low", enabled: saved.kills });
    await this.host.dispatch({ type: "kill", deck: to, band: "low", enabled: false });
    await this.host.dispatch({ type: "filter", deck: from, value: saved.filter });
    await this.host.dispatch({ type: "echo", deck: from, amount: saved.echo });
    await this.host.dispatch({ type: "speed", deck: from, rate: saved.speed });
    if (!continueMix) return;
    this.live = to;
    this.phase = "playing";
    this.preloaded = null;
    this.update(Infinity);
  }
}
