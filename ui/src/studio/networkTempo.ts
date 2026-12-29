/**
 * The shared network beat, as seen from the browser. The server reads the
 * tempo and beat from the network session; each reading is stamped with when
 * the request left and came back, and the quickest round trip gives the best
 * estimate of where the beat is now.
 */

export type LinkStatus = {
  available: boolean;
  enabled: boolean;
  install: string | null;
  tempo?: number;
  beat?: number;
  phase?: number;
  quantum?: number;
  peers?: number;
  playing?: boolean;
};

export type BeatSample = { tempo: number; beat: number; quantum: number; sent: number; received: number };

const KEEP = 8;

export class BeatClock {
  private samples: BeatSample[] = [];

  /** Adds a reading; `sent` and `received` are local milliseconds (performance.now). */
  add(sample: BeatSample) {
    const last = this.samples[this.samples.length - 1];
    // A tempo or bar-length change makes older readings point at the wrong beat.
    if (last && (Math.abs(last.tempo - sample.tempo) > 1e-6 || last.quantum !== sample.quantum)) this.samples = [];
    this.samples.push(sample);
    if (this.samples.length > KEEP) this.samples.shift();
  }

  clear() {
    this.samples = [];
  }

  private best(): BeatSample | null {
    let best: BeatSample | null = null;
    for (const s of this.samples) if (!best || s.received - s.sent < best.received - best.sent) best = s;
    return best;
  }

  get tempo() {
    return this.samples[this.samples.length - 1]?.tempo ?? null;
  }

  get quantum() {
    return this.samples[this.samples.length - 1]?.quantum ?? 4;
  }

  /** Round trip of the best reading, in milliseconds: how far off the beat estimate can be. */
  get uncertainty() {
    const b = this.best();
    return b ? (b.received - b.sent) / 2 : null;
  }

  /** The network beat at local time `now` (milliseconds). */
  beatAt(now: number): number | null {
    const b = this.best();
    if (!b) return null;
    const mid = (b.sent + b.received) / 2;
    return b.beat + ((now - mid) / 1000) * (b.tempo / 60);
  }

  /** Seconds from `now` until the next bar line of the network grid at least `minimum` seconds away. */
  untilNextBar(now: number, minimum = 0): number | null {
    const beat = this.beatAt(now);
    const tempo = this.tempo;
    if (beat === null || !tempo) return null;
    const q = this.quantum;
    let next = Math.floor(beat / q + 1e-9) * q + q;
    while (((next - beat) * 60) / tempo < minimum) next += q;
    return ((next - beat) * 60) / tempo;
  }
}
