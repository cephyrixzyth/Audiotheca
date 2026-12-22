/**
 * Tempo and time sync out over MIDI: MIDI beat clock (24 pulses per quarter
 * note with start and stop), MIDI Time Code quarter frames, and a note for
 * each Studio marker as the playhead passes it. Eidolarium and most
 * lighting, visual and DAW software can follow these, through a virtual MIDI
 * port (loopMIDI on Windows, the IAC driver on macOS) or a hardware cable.
 */

/** Where a clock source is right now. */
export type ClockReading = {
  playing: boolean;
  /** Position in quarter notes from the start. */
  quarter: number;
  /** Quarter notes per minute. */
  bpm: number;
  /** Position on the timeline in seconds, for time code. */
  seconds: number;
  /** Quarter notes per bar, so clock starts can land on a bar line. */
  barQuarters: number;
};

export type MtcRate = 24 | 25 | 30;
export type SyncOptions = {
  clock: boolean;
  mtc: MtcRate | 0;
  /** MIDI channel 1-16 for marker notes, 0 for none. */
  markerChannel: number;
};

/** Anything that can send MIDI bytes at a time on the performance.now() clock. */
export type MidiSink = { send(data: number[], timestamp?: number): void };

const RATE_CODE: Record<MtcRate, number> = { 24: 0, 25: 1, 30: 3 };

/** The eight quarter-frame messages for the time code at `frame` (counted from 0). */
export function quarterFrames(frame: number, rate: MtcRate): number[][] {
  const fps = rate;
  const day = fps * 86400;
  const f = ((Math.floor(frame) % day) + day) % day;
  const frames = f % fps, total = Math.floor(f / fps);
  const s = total % 60, m = Math.floor(total / 60) % 60, h = Math.floor(total / 3600) % 24;
  const nibbles = [frames & 15, frames >> 4, s & 15, s >> 4, m & 15, m >> 4, h & 15, (h >> 4) | (RATE_CODE[rate] << 1)];
  return nibbles.map((n, piece) => [0xf1, (piece << 4) | n]);
}

/** A full-frame time code SysEx, sent when the position jumps. */
export function fullFrame(seconds: number, rate: MtcRate): number[] {
  const f = Math.max(0, Math.floor(seconds * rate)) % (rate * 86400);
  const frames = f % rate, total = Math.floor(f / rate);
  return [0xf0, 0x7f, 0x7f, 0x01, 0x01, (RATE_CODE[rate] << 5) | (Math.floor(total / 3600) % 24),
    Math.floor(total / 60) % 60, total % 60, frames, 0xf7];
}

/** Song position pointer, in sixteenth notes. */
export function songPosition(quarter: number): number[] {
  const p = Math.max(0, Math.min(0x3fff, Math.floor(quarter * 4)));
  return [0xf2, p & 0x7f, p >> 7];
}

const LOOKAHEAD_MS = 60;

/**
 * Sends sync for one clock source. Call `tick()` often (every 10-20 ms);
 * it schedules the messages due in the next few tens of milliseconds with
 * MIDI timestamps, so timing does not depend on the timer.
 */
export class SyncSender {
  private running = false;
  /** Next clock pulse to send, counted in pulses from the start. */
  private nextPulse = 0;
  /** Pulse at which the clock (re)starts, on a bar line. */
  private startPulse: number | null = null;
  private nextQuarterFrame = 0;
  private lastSeconds = -1;
  private lastQuarter = -1;
  private lastAt = -1;

  constructor(
    private readonly sink: MidiSink,
    private readonly read: () => ClockReading,
    public options: SyncOptions,
    private readonly markers: () => readonly { time: number }[] = () => [],
    private readonly now: () => number = () => performance.now(),
  ) {}

  tick() {
    const r = this.read();
    const now = this.now();
    if (!r.playing || !(r.bpm > 0)) {
      if (this.running) this.stop(now);
      return;
    }
    const msPerPulse = 60000 / (r.bpm * 24);
    // A jump (seek, loop or a new track) restarts the clock and time code.
    const expected = this.lastAt < 0 ? r.quarter : this.lastQuarter + ((now - this.lastAt) * r.bpm) / 60000;
    const jumped = this.running && Math.abs(r.quarter - expected) > 0.25;
    if (!this.running || jumped) this.start(r, now, jumped);
    const until = now + LOOKAHEAD_MS;

    if (this.options.clock) {
      const at = (pulse: number) => now + (pulse / 24 - r.quarter) * 24 * msPerPulse;
      while (at(this.nextPulse) <= until) {
        const t = Math.max(now, at(this.nextPulse));
        if (this.startPulse !== null && this.nextPulse === this.startPulse) {
          this.sink.send([0xfa], t);
          this.startPulse = null;
        }
        if (this.startPulse === null) this.sink.send([0xf8], t);
        this.nextPulse++;
      }
    }

    const rate = this.options.mtc;
    if (rate) {
      const qfPerSecond = rate * 4;
      const at = (qf: number) => now + (qf / qfPerSecond - r.seconds) * 1000;
      while (at(this.nextQuarterFrame) <= until) {
        const qf = this.nextQuarterFrame;
        const piece = qf % 8;
        const frame = Math.floor(qf / 8) * 2;
        this.sink.send(quarterFrames(frame, rate)[piece], Math.max(now, at(qf)));
        this.nextQuarterFrame++;
      }
    }

    const ch = this.options.markerChannel;
    if (ch >= 1 && ch <= 16 && this.lastSeconds >= 0 && r.seconds > this.lastSeconds && !jumped) {
      this.markers().forEach((mark, index) => {
        if (mark.time >= this.lastSeconds && mark.time < r.seconds) {
          const note = index % 128;
          this.sink.send([0x90 | (ch - 1), note, 100], now);
          this.sink.send([0x80 | (ch - 1), note, 0], now + 100);
        }
      });
    }
    this.lastSeconds = r.seconds;
    this.lastQuarter = r.quarter;
    this.lastAt = now;
  }

  private start(r: ClockReading, now: number, jumped: boolean) {
    if (jumped && this.options.clock) this.sink.send([0xfc], now);
    this.running = true;
    // Start the clock on the next bar line so a follower's beat 1 is the bar's downbeat.
    const bar = Math.max(1, r.barQuarters);
    const startQuarter = Math.ceil(r.quarter / bar - 1e-6) * bar;
    this.startPulse = Math.round(startQuarter * 24);
    this.nextPulse = this.startPulse;
    if (this.options.clock) this.sink.send(songPosition(startQuarter), now);
    const rate = this.options.mtc;
    if (rate) {
      this.sink.send(fullFrame(r.seconds, rate), now);
      // Quarter-frame groups begin on even frames.
      this.nextQuarterFrame = Math.ceil((r.seconds * rate) / 2) * 8;
    }
    this.lastSeconds = r.seconds;
  }

  private stop(now: number) {
    this.running = false;
    this.lastAt = -1;
    this.lastSeconds = -1;
    if (this.options.clock) this.sink.send([0xfc], now);
  }

  /** Stops the clock and lets go of the port. */
  dispose() {
    if (this.running) this.stop(this.now());
  }
}

/** Quarter notes from the start of a Studio session to `seconds`, following its tempo map. */
export function studioQuarters(sections: readonly { time: number; tempo: number }[], seconds: number) {
  let q = 0;
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    const end = Math.min(seconds, sections[i + 1]?.time ?? Infinity);
    if (end <= s.time) break;
    q += ((end - s.time) * s.tempo) / 60;
  }
  return q;
}

export type DeckClock = { playing: boolean; position: number; bpm: number | null; speed: number; beatOrigin: number | null };

/**
 * Picks the deck a DJ sync follows: the one asked for, or with "auto" the deck
 * that is playing, and when several are, the first one on the side the
 * crossfader leans to. Decks are tried in the order given.
 */
export function followedDeck<Id extends string>(
  decks: Partial<Record<Id, DeckClock>>,
  follow: "auto" | Id,
  /** The crossfader position, or each deck's own when there are several crossfaders. */
  crossfader: number | ((id: Id) => number),
  sides: Partial<Record<Id, "left" | "right" | "thru">> = {},
): Id {
  const ids = Object.keys(decks) as Id[];
  if (follow !== "auto" && decks[follow]) return follow;
  const playing = ids.filter((id) => decks[id]?.playing);
  const pool = playing.length ? playing : ids;
  if (pool.length === 1) return pool[0];
  const side = (id: Id, n: number) => sides[id] ?? (n % 2 ? "right" : "left");
  const leaning = (id: Id) => (typeof crossfader === "number" ? crossfader : crossfader(id)) > 0 ? "right" : "left";
  return pool.find((id) => side(id, ids.indexOf(id)) === leaning(id)) ?? pool[0];
}

/** A DJ deck as a clock: beats counted from its grid's first beat. */
export function deckReading(deck: DeckClock): ClockReading {
  const bpm = deck.bpm ? deck.bpm * deck.speed : 0;
  const quarter = deck.bpm ? ((deck.position - (deck.beatOrigin ?? 0)) * deck.bpm) / 60 : 0;
  return { playing: deck.playing && bpm > 0, quarter, bpm, seconds: deck.position, barQuarters: 4 };
}

/** A controller value to mirror as a MIDI control change. */
export type MirroredControl = { cc: number; value: number; label: string };

const to7 = (x: number, lo: number, hi: number) => Math.round(Math.max(0, Math.min(1, (x - lo) / (hi - lo))) * 127);

type DjMix = {
  crossfader: number;
  master: number;
  /** Every crossfader in order, the first included; further ones are mirrored too. */
  crossfaders?: readonly number[];
  booth?: number;
  /** The decks shown, in order. */
  decks: Partial<Record<string, { volume: number; filter: number; eq: { low: number; mid: number; high: number }; echo: { amount: number }; playing: boolean }>>;
};

/**
 * The DJ mixer as MIDI control changes, so a follower can map them with MIDI
 * learn: CC 20 crossfader, 21 master, then per deck slot (A from 22, B from
 * 30, C from 38 and so on, 8 apart) volume, filter, low, mid, high, echo and playing.
 * After the decks come CC 86 booth level and CC 87 to 89 crossfaders 2 to 4.
 */
export function djControls(mix: DjMix): MirroredControl[] {
  const out: MirroredControl[] = [
    { cc: 20, value: to7(mix.crossfader, -1, 1), label: "Crossfader" },
    { cc: 21, value: to7(mix.master, 0, 1.5), label: "Master" },
  ];
  ["A", "B", "C", "D", "E", "F", "G", "H"].forEach((id, n) => {
    const d = mix.decks[id];
    if (!d) return;
    const base = 22 + n * 8;
    out.push(
      { cc: base, value: to7(d.volume, 0, 1), label: `Deck ${id} volume` },
      { cc: base + 1, value: to7(d.filter, -1, 1), label: `Deck ${id} filter` },
      { cc: base + 2, value: to7(d.eq.low, -24, 9), label: `Deck ${id} low` },
      { cc: base + 3, value: to7(d.eq.mid, -24, 9), label: `Deck ${id} mid` },
      { cc: base + 4, value: to7(d.eq.high, -24, 9), label: `Deck ${id} high` },
      { cc: base + 5, value: to7(d.echo.amount, 0, 1), label: `Deck ${id} echo` },
      { cc: base + 6, value: d.playing ? 127 : 0, label: `Deck ${id} playing` },
    );
  });
  if (mix.booth !== undefined) out.push({ cc: 86, value: to7(mix.booth, 0, 1.5), label: "Booth" });
  (mix.crossfaders ?? []).slice(1, 4).forEach((position, n) => {
    out.push({ cc: 87 + n, value: to7(position, -1, 1), label: `Crossfader ${n + 2}` });
  });
  return out;
}

/** Sends the controls that changed since the last call (all of them the first time). */
export function controlChanges(controls: readonly MirroredControl[], last: Map<number, number>, channel: number): number[][] {
  const status = 0xb0 | ((Math.max(1, Math.min(16, channel)) - 1) & 15);
  const out: number[][] = [];
  for (const c of controls) {
    if (last.get(c.cc) === c.value) continue;
    last.set(c.cc, c.value);
    out.push([status, c.cc & 0x7f, c.value & 0x7f]);
  }
  return out;
}
