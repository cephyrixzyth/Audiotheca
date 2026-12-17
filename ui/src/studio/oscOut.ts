/**
 * OSC out: turns the Studio or DJ clock into OSC messages for Eidolarium's
 * OSC input (/prism/bpm, /prism/beat, /prism/cue/N, /prism/macro/N) or any
 * other OSC app. The page cannot send UDP, so the messages go to the
 * Audiotheca server, which sends them on (see api/routers/integrations.py).
 */
import type { ClockReading, MirroredControl } from "./syncOut";

export type OscMessage = { address: string; args: (number | string)[] };
export type OscOptions = { prefix: string; tempo: boolean; beats: boolean; markers: boolean; macros: boolean };

/** DJ mixer controls sent as Eidolarium macros 1-8, by the MIDI CC number they mirror. */
export const MACRO_CCS: readonly { cc: number; label: string }[] = [
  { cc: 20, label: "Crossfader" },
  { cc: 21, label: "Master" },
  { cc: 22, label: "Deck A volume" },
  { cc: 30, label: "Deck B volume" },
  { cc: 23, label: "Deck A filter" },
  { cc: 31, label: "Deck B filter" },
  { cc: 27, label: "Deck A echo" },
  { cc: 35, label: "Deck B echo" },
];

/** A clean OSC address prefix: "/prism" by default, no trailing slash. */
export function cleanPrefix(raw: string): string {
  const parts = raw.split("/").filter((p) => /^[A-Za-z0-9_.-]{1,64}$/.test(p));
  return parts.length ? "/" + parts.slice(0, 4).join("/") : "/prism";
}

const EPSILON = 1e-6;

/** Follows a clock and says which OSC messages to send on each tick. */
export class OscFollower {
  private lastQuarter: number | null = null;
  private lastSeconds: number | null = null;
  private lastBpm: number | null = null;
  private wasPlaying = false;
  private readonly lastMacros = new Map<number, number>();

  constructor(public options: OscOptions) {}

  /** Forget what was sent, so the next tick sends tempo and macros again. */
  reset(): void {
    this.lastQuarter = this.lastSeconds = this.lastBpm = null;
    this.wasPlaying = false;
    this.lastMacros.clear();
  }

  tick(now: ClockReading, markers: readonly { time: number }[] = [], controls: readonly MirroredControl[] = []): OscMessage[] {
    const p = cleanPrefix(this.options.prefix);
    const out: OscMessage[] = [];
    if (this.options.tempo && now.bpm > 0 && (this.lastBpm === null || Math.abs(now.bpm - this.lastBpm) >= 0.05)) {
      out.push({ address: `${p}/bpm`, args: [Math.round(now.bpm * 100) / 100] });
      this.lastBpm = now.bpm;
    }
    const prevQ = this.lastQuarter, prevS = this.lastSeconds;
    const moving = now.playing && this.wasPlaying && prevQ !== null && prevS !== null;
    // A jump (seek, loop back, new track) resyncs without firing beats or cues in between.
    const steady = moving && now.quarter >= prevQ! - EPSILON && now.quarter - prevQ! < 1.5;
    if (steady) {
      if (this.options.beats) {
        const bar = Math.max(1, Math.round(now.barQuarters));
        for (let q = Math.floor(prevQ! + EPSILON) + 1; q <= Math.floor(now.quarter + EPSILON); q++) {
          out.push({ address: `${p}/beat`, args: [((q % bar) + bar) % bar + 1] });
        }
      }
      if (this.options.markers) {
        markers.forEach((marker, index) => {
          if (marker.time > prevS! + EPSILON && marker.time <= now.seconds + EPSILON) out.push({ address: `${p}/cue/${index + 1}`, args: [1] });
        });
      }
    }
    if (this.options.macros) {
      MACRO_CCS.forEach(({ cc }, index) => {
        const control = controls.find((c) => c.cc === cc);
        if (!control || this.lastMacros.get(cc) === control.value) return;
        this.lastMacros.set(cc, control.value);
        out.push({ address: `${p}/macro/${index + 1}`, args: [Math.round((control.value / 127) * 1000) / 1000] });
      });
    }
    this.lastQuarter = now.quarter;
    this.lastSeconds = now.seconds;
    this.wasPlaying = now.playing;
    return out;
  }
}
