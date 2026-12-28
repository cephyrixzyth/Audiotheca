/**
 * Timecode vinyl (DVS) in relative mode. A control record carries a stereo
 * tone whose left and right channels are a quarter cycle apart. The tone's
 * pitch gives the platter's speed and the order of the two channels gives its
 * direction. Absolute position is not read: as in relative mode, the deck
 * follows the record's speed and starts and stops with it, and needle drops
 * are made on the deck itself.
 */

export type TimecodeVinyl = { id: string; label: string; frequency: number };
/** Carrier frequencies at 33⅓ rpm. */
export const TIMECODES: readonly TimecodeVinyl[] = [
  { id: "serato", label: "Serato Control Vinyl (1 kHz)", frequency: 1000 },
  { id: "traktor", label: "Traktor Scratch MK2 (2 kHz)", frequency: 2000 },
  { id: "mixvibes", label: "MixVibes DVS (1.3 kHz)", frequency: 1300 },
  { id: "custom", label: "Other (calibrate)", frequency: 1000 },
];
export const RPM = [33.333, 45] as const;

export type TimecodeReading = {
  /** Playback speed: 1 is the record at its nominal speed, negative is backwards. */
  speed: number;
  /** Signal level, 0 to 1. */
  level: number;
  /** Whether a usable timecode tone is present. */
  locked: boolean;
};

/**
 * Reads one block of the two channels: speed from how fast the stereo phase
 * turns, direction from which way. `nominal` is the carrier at 1x in Hz.
 */
export function readTimecode(left: Float32Array, right: Float32Array, sampleRate: number, nominal: number, minLevel = 0.01): TimecodeReading {
  const length = Math.min(left.length, right.length);
  if (length < 8 || !(nominal > 0)) return { speed: 0, level: 0, locked: false };
  let energy = 0;
  for (let i = 0; i < length; i++) energy += left[i] * left[i] + right[i] * right[i];
  const level = Math.sqrt(energy / (2 * length));
  if (level < minLevel) return { speed: 0, level, locked: false };
  // Sum the phase steps of (L, R) as a point turning round the origin.
  let turned = 0;
  let previous = Math.atan2(right[0], left[0]);
  let counted = 0;
  for (let i = 1; i < length; i++) {
    const radius = Math.hypot(left[i], right[i]);
    if (radius < level * 0.2) continue;
    const angle = Math.atan2(right[i], left[i]);
    let step = angle - previous;
    if (step > Math.PI) step -= 2 * Math.PI;
    if (step < -Math.PI) step += 2 * Math.PI;
    turned += step;
    previous = angle;
    counted++;
  }
  if (counted < length / 2) return { speed: 0, level, locked: false };
  const frequency = (turned / (2 * Math.PI)) * sampleRate / length;
  // Left leading right turns the point clockwise here: that is forward play.
  const speed = -frequency / nominal;
  return { speed, level, locked: Math.abs(speed) > 0.02 };
}

/** Smooths readings and turns them into deck actions: play, pause and a playback rate. */
export class TimecodeFollower {
  private smoothed = 0;
  private stillFor = 0;

  constructor(private readonly smoothing = 0.35, private readonly stopAfter = 3) {}

  update(reading: TimecodeReading): { play: boolean; rate: number; reverse: boolean } {
    if (!reading.locked) {
      this.stillFor++;
      this.smoothed *= 0.5;
    } else {
      this.stillFor = 0;
      this.smoothed += (reading.speed - this.smoothed) * (1 - this.smoothing);
    }
    const moving = this.stillFor < this.stopAfter && Math.abs(this.smoothed) > 0.08;
    return { play: moving && this.smoothed > 0, rate: Math.abs(this.smoothed), reverse: moving && this.smoothed < 0 };
  }

  reset() {
    this.smoothed = 0;
    this.stillFor = 0;
  }
}

/** A test tone like a control record at `speed` (negative plays it backwards), for calibration and tests. */
export function timecodeTone(frequency: number, speed: number, sampleRate: number, length: number, amplitude = 0.5, phase = 0) {
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const step = 2 * Math.PI * frequency * speed / sampleRate;
  for (let i = 0; i < length; i++) {
    const angle = phase + step * i;
    left[i] = amplitude * Math.sin(angle);
    right[i] = amplitude * Math.cos(angle);
  }
  return { left, right };
}
