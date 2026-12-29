/**
 * Beat-synced effects for a deck or the master: an insert with a dry path and
 * one effect at a time, timed in beats from the deck's tempo. Also the DJ
 * sampler: eight pads of one-shot, looping or held samples, started on the beat.
 */
import { clamp } from "../model";

export type BeatFxType = "trans" | "flanger" | "phaser" | "filter" | "pingpong" | "reverb" | "crush" | "spiral";
export const BEAT_FX: readonly { id: BeatFxType; label: string; hint: string }[] = [
  { id: "trans", label: "Trans", hint: "Chops the sound on and off in time" },
  { id: "flanger", label: "Flanger", hint: "A sweeping comb filter, one sweep per division" },
  { id: "phaser", label: "Phaser", hint: "Swirling notches that move with the beat" },
  { id: "filter", label: "Filter LFO", hint: "A resonant filter wobbling in time" },
  { id: "pingpong", label: "Ping-pong", hint: "A delay that bounces left and right, one division apart" },
  { id: "spiral", label: "Spiral", hint: "A delay whose repeats thin out as they fade" },
  { id: "reverb", label: "Reverb", hint: "A hall whose tail lasts the division" },
  { id: "crush", label: "Bit crush", hint: "Fewer bits: longer divisions crush harder" },
];
/** Effect time in beats. */
export const FX_DIVISIONS = [0.125, 0.25, 0.5, 0.75, 1, 2, 4, 8, 16] as const;
export const divisionLabel = (beats: number) => beats < 1 ? `1/${Math.round(1 / beats)}` : beats === 0.75 ? "3/4" : String(beats);

export type BeatFxSettings = { effect: BeatFxType; division: number; wet: number; on: boolean };
export const DEFAULT_FX: BeatFxSettings = { effect: "trans", division: 0.5, wet: 0.6, on: false };

function smooth(param: AudioParam, value: number, time: number, constant = 0.015) {
  param.cancelScheduledValues(time);
  param.setTargetAtTime(value, time, constant);
}

/** A stepped transfer curve with 2^bits levels. */
export function crushCurve(bits: number, size = 4096) {
  const levels = Math.max(2, 2 ** Math.round(bits));
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    curve[i] = Math.round(x * (levels / 2)) / (levels / 2);
  }
  return curve;
}

/** Bits for a division: 1/8 beat keeps 8 bits, 16 beats leaves 2. */
export const crushBits = (division: number) => clamp(Math.round(6 - Math.log2(division)), 2, 9);

/** Decaying stereo noise, for the reverb. */
export function reverbImpulse(context: BaseAudioContext, seconds: number) {
  const length = Math.max(1, Math.floor(context.sampleRate * clamp(seconds, 0.3, 8)));
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    let seed = 0x9e3779b9 ^ (channel * 0x85ebca6b);
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = ((seed / 0xffffffff) * 2 - 1) * (1 - i / length) ** 3;
    }
  }
  return buffer;
}

/** The LFO rate (Hz) for one cycle per `division` beats at `bpm`. */
export const lfoRate = (bpm: number | null, division: number) => 1 / (division * 60 / (bpm && bpm > 0 ? bpm : 120));

export class BeatFx {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private nodes: AudioNode[] = [];
  private oscillators: OscillatorNode[] = [];
  private settings: BeatFxSettings = { ...DEFAULT_FX };
  private bpm: number | null = null;

  constructor(private readonly context: BaseAudioContext) {
    this.input = context.createGain();
    this.output = context.createGain();
    this.dry = context.createGain();
    this.wet = context.createGain();
    this.wet.gain.value = 0;
    this.input.connect(this.dry).connect(this.output);
    this.wet.connect(this.output);
  }

  get state(): BeatFxSettings { return { ...this.settings }; }

  /** The tempo heard (track BPM times playback speed). */
  setTempo(bpm: number | null) {
    if (bpm === this.bpm) return;
    this.bpm = bpm;
    if (this.settings.on) this.retime();
  }

  set(patch: Partial<BeatFxSettings>) {
    const before = this.settings;
    const next: BeatFxSettings = {
      effect: patch.effect && BEAT_FX.some((fx) => fx.id === patch.effect) ? patch.effect : before.effect,
      division: patch.division !== undefined && FX_DIVISIONS.includes(patch.division as typeof FX_DIVISIONS[number]) ? patch.division : before.division,
      wet: patch.wet !== undefined && Number.isFinite(patch.wet) ? clamp(patch.wet, 0, 1) : before.wet,
      on: patch.on ?? before.on,
    };
    this.settings = next;
    const time = this.context.currentTime;
    if (!next.on) {
      this.teardown();
      smooth(this.dry.gain, 1, time);
      smooth(this.wet.gain, 0, time);
      return;
    }
    if (!before.on || before.effect !== next.effect || (before.division !== next.division && (next.effect === "reverb" || next.effect === "crush"))) this.build();
    else this.retime();
    this.mix(time);
  }

  private mix(time: number) {
    const { effect, wet } = this.settings;
    // Trans gates the signal itself, so the dry path closes and the gate carries it all.
    if (effect === "trans") {
      smooth(this.dry.gain, 1 - wet, time);
      smooth(this.wet.gain, wet, time);
    } else if (effect === "crush" || effect === "filter") {
      smooth(this.dry.gain, 1 - wet, time);
      smooth(this.wet.gain, wet, time);
    } else {
      smooth(this.dry.gain, 1, time);
      smooth(this.wet.gain, wet, time);
    }
  }

  private lfo(frequency: number, depth: number, target: AudioParam, type: OscillatorType = "sine") {
    const oscillator = this.context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    const amount = this.context.createGain();
    amount.gain.value = depth;
    oscillator.connect(amount).connect(target);
    oscillator.start();
    this.oscillators.push(oscillator);
    this.nodes.push(amount);
    return oscillator;
  }

  private build() {
    this.teardown();
    const c = this.context;
    const { effect, division } = this.settings;
    const rate = lfoRate(this.bpm, division);
    const beat = 60 / (this.bpm && this.bpm > 0 ? this.bpm : 120);
    const add = <T extends AudioNode>(node: T) => { this.nodes.push(node); return node; };
    switch (effect) {
      case "trans": {
        const gate = add(c.createGain());
        gate.gain.value = 0.5;
        // A square wave between 0 and 1: on for half of each division.
        this.lfo(rate, 0.5, gate.gain, "square");
        this.input.connect(gate).connect(this.wet);
        break;
      }
      case "flanger": {
        const delay = add(c.createDelay(0.05));
        delay.delayTime.value = 0.004;
        const feedback = add(c.createGain());
        feedback.gain.value = 0.65;
        this.lfo(rate, 0.0032, delay.delayTime);
        this.input.connect(delay).connect(this.wet);
        delay.connect(feedback).connect(delay);
        break;
      }
      case "phaser": {
        let last: AudioNode = this.input;
        for (let stage = 0; stage < 4; stage++) {
          const allpass = add(c.createBiquadFilter());
          allpass.type = "allpass";
          allpass.frequency.value = 900;
          allpass.Q.value = 0.8;
          this.lfo(rate, 700, allpass.frequency);
          last.connect(allpass);
          last = allpass;
        }
        last.connect(this.wet);
        break;
      }
      case "filter": {
        const filter = add(c.createBiquadFilter());
        filter.type = "lowpass";
        filter.frequency.value = 1400;
        filter.Q.value = 7;
        this.lfo(rate, 1200, filter.frequency, "triangle");
        this.input.connect(filter).connect(this.wet);
        break;
      }
      case "pingpong": {
        const left = add(c.createDelay(8));
        const right = add(c.createDelay(8));
        left.delayTime.value = right.delayTime.value = clamp(division * beat, 0.01, 8);
        const feedback = add(c.createGain());
        feedback.gain.value = 0.5;
        const merge = add(c.createChannelMerger(2));
        const mono = add(c.createGain());
        mono.channelCount = 1;
        mono.channelCountMode = "explicit";
        this.input.connect(mono).connect(left);
        left.connect(merge, 0, 0);
        left.connect(right);
        right.connect(merge, 0, 1);
        right.connect(feedback).connect(left);
        merge.connect(this.wet);
        break;
      }
      case "spiral": {
        const delay = add(c.createDelay(8));
        delay.delayTime.value = clamp(division * beat, 0.01, 8);
        const feedback = add(c.createGain());
        feedback.gain.value = 0.6;
        const rise = add(c.createBiquadFilter());
        rise.type = "highpass";
        rise.frequency.value = 300;
        this.input.connect(delay).connect(this.wet);
        delay.connect(rise).connect(feedback).connect(delay);
        break;
      }
      case "reverb": {
        const convolver = add(c.createConvolver());
        convolver.buffer = reverbImpulse(c, division * beat * 2);
        this.input.connect(convolver).connect(this.wet);
        break;
      }
      case "crush": {
        const shaper = add(c.createWaveShaper());
        shaper.curve = crushCurve(crushBits(division)) as Float32Array<ArrayBuffer>;
        this.input.connect(shaper).connect(this.wet);
        break;
      }
    }
  }

  private retime() {
    const rate = lfoRate(this.bpm, this.settings.division);
    const time = this.context.currentTime;
    for (const oscillator of this.oscillators) oscillator.frequency.setTargetAtTime(rate, time, 0.05);
    const beat = 60 / (this.bpm && this.bpm > 0 ? this.bpm : 120);
    for (const node of this.nodes) {
      if (node instanceof DelayNode && node.delayTime.value > 0.05) node.delayTime.setTargetAtTime(clamp(this.settings.division * beat, 0.01, 8), time, 0.05);
    }
  }

  private teardown() {
    for (const oscillator of this.oscillators) {
      try { oscillator.stop(); } catch { /* Not started. */ }
      oscillator.disconnect();
    }
    this.oscillators = [];
    for (const node of this.nodes) node.disconnect();
    this.nodes = [];
    try { this.input.disconnect(); } catch { /* Already. */ }
    this.input.connect(this.dry);
  }

  dispose() {
    this.teardown();
    this.input.disconnect();
    this.output.disconnect();
  }
}

export type SamplerMode = "oneshot" | "loop" | "gate";
export const SAMPLER_SLOTS = 8;
export type SamplerSlot = { name: string; buffer: AudioBuffer | null; mode: SamplerMode; level: number };

/** Eight sample pads mixed into the DJ mix before the master. */
export class DjSampler {
  readonly output: GainNode;
  readonly slots: SamplerSlot[] = Array.from({ length: SAMPLER_SLOTS }, (_, index) => ({ name: `Pad ${index + 1}`, buffer: null, mode: "oneshot", level: 0.8 }));
  private readonly playing = new Map<number, { source: AudioBufferSourceNode; gain: GainNode }>();

  constructor(private readonly context: AudioContext, destination: AudioNode) {
    this.output = context.createGain();
    this.output.connect(destination);
  }

  load(slot: number, buffer: AudioBuffer, name: string) {
    if (!this.slots[slot]) return;
    this.stop(slot);
    this.slots[slot] = { ...this.slots[slot], buffer, name };
  }

  clear(slot: number) {
    if (!this.slots[slot]) return;
    this.stop(slot);
    this.slots[slot] = { ...this.slots[slot], buffer: null, name: `Pad ${slot + 1}` };
  }

  setMode(slot: number, mode: SamplerMode) {
    if (this.slots[slot]) this.slots[slot] = { ...this.slots[slot], mode };
  }

  setLevel(slot: number, level: number) {
    const entry = this.slots[slot];
    if (!entry) return;
    entry.level = clamp(level, 0, 1.5);
    const live = this.playing.get(slot);
    if (live) smooth(live.gain.gain, entry.level, this.context.currentTime);
  }

  setVolume(level: number) { smooth(this.output.gain, clamp(level, 0, 1.5), this.context.currentTime); }

  isPlaying(slot: number) { return this.playing.has(slot); }

  /**
   * A pad press (`down`) or release. One-shots restart on each press, loops
   * toggle, and held pads play while pressed. `when` starts it on the beat.
   */
  trigger(slot: number, down: boolean, when = this.context.currentTime) {
    const entry = this.slots[slot];
    if (!entry?.buffer) return;
    const live = this.playing.has(slot);
    if (!down) {
      if (entry.mode === "gate") this.stop(slot);
      return;
    }
    if (entry.mode === "loop" && live) {
      this.stop(slot);
      return;
    }
    this.stop(slot);
    const source = this.context.createBufferSource();
    source.buffer = entry.buffer;
    source.loop = entry.mode !== "oneshot";
    const gain = this.context.createGain();
    gain.gain.value = entry.level;
    source.connect(gain).connect(this.output);
    source.onended = () => {
      if (this.playing.get(slot)?.source === source) this.playing.delete(slot);
      gain.disconnect();
    };
    source.start(Math.max(this.context.currentTime, when));
    this.playing.set(slot, { source, gain });
  }

  stop(slot: number) {
    const live = this.playing.get(slot);
    if (!live) return;
    this.playing.delete(slot);
    live.source.onended = null;
    try { live.source.stop(); } catch { /* Not started yet. */ }
    live.source.disconnect();
    live.gain.disconnect();
  }

  stopAll() { for (const slot of [...this.playing.keys()]) this.stop(slot); }
}

/** Seconds from now to the next beat of a deck, or 0 when it is on a beat or has no grid. */
export function untilNextBeat(position: number, bpm: number | null, origin: number | null, speed: number, division = 1) {
  if (!bpm || origin === null || !(speed > 0)) return 0;
  const beat = 60 / bpm * division;
  const phase = (((position - origin) / beat) % 1 + 1) % 1;
  if (phase < 0.03 || phase > 0.97) return 0;
  return (1 - phase) * beat / speed;
}
