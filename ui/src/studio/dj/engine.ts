/**
 * The DJ mode audio graph: two decks playing decoded tracks, each through
 * trim, a 3-band kill EQ, a one-knob filter and a channel fader, into an
 * equal-power crossfader and the master. The master can be recorded.
 */
import { beatLength, beatPhase, crossfadeGains, snapToBeat } from "./analysis";
import type { Beatgrid } from "./analysis";

export type DeckId = "A" | "B";
export type LoadedTrack = { key: string; name: string; buffer: AudioBuffer; grid: Beatgrid | null };
export type Loop = { start: number; end: number; beats?: number };

const db = (x: number) => Math.pow(10, x / 20);
const TAP = `
class AudiothecaDjTap extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.port.onmessage = (e) => { this.on = e.data; }; }
  process(inputs) { const i = inputs[0]; if (this.on && i && i.length) this.port.postMessage(i.map((c) => c.slice(0))); return true; }
}
registerProcessor("audiotheca-dj-tap", AudiothecaDjTap);
`;

function peakOf(analyser: AnalyserNode, data: Float32Array<ArrayBuffer>) {
  analyser.getFloatTimeDomainData(data);
  let m = 0;
  for (let i = 0; i < data.length; i++) m = Math.max(m, Math.abs(data[i]));
  return m;
}

export class Deck {
  track: LoadedTrack | null = null;
  /** Tempo ratio (1 = as recorded). Pitch follows tempo. */
  rate = 1;
  /** Fader range for the tempo slider, as a fraction (0.08 = ±8%). */
  range = 0.08;
  playing = false;
  loop: Loop | null = null;
  cues: (number | null)[] = [null, null, null, null];
  private source: AudioBufferSourceNode | null = null;
  private anchorTime = 0;
  private anchorPos = 0;
  private bend = 0;
  readonly input: GainNode;
  readonly low: BiquadFilterNode;
  readonly mid: BiquadFilterNode;
  readonly high: BiquadFilterNode;
  readonly lowpass: BiquadFilterNode;
  readonly highpass: BiquadFilterNode;
  readonly fader: GainNode;
  readonly xfade: GainNode;
  readonly analyser: AnalyserNode;
  private scratch: Float32Array<ArrayBuffer>;
  eq = { low: 0, mid: 0, high: 0 };
  filter = 0;
  trim = 0;
  volume = 1;

  constructor(
    readonly ctx: AudioContext,
    out: AudioNode,
    readonly id: DeckId,
  ) {
    this.input = ctx.createGain();
    this.low = Object.assign(ctx.createBiquadFilter(), { type: "lowshelf" as BiquadFilterType });
    this.low.frequency.value = 220;
    this.mid = Object.assign(ctx.createBiquadFilter(), { type: "peaking" as BiquadFilterType });
    this.mid.frequency.value = 1000;
    this.mid.Q.value = 0.7;
    this.high = Object.assign(ctx.createBiquadFilter(), { type: "highshelf" as BiquadFilterType });
    this.high.frequency.value = 3500;
    this.lowpass = Object.assign(ctx.createBiquadFilter(), { type: "lowpass" as BiquadFilterType });
    this.highpass = Object.assign(ctx.createBiquadFilter(), { type: "highpass" as BiquadFilterType });
    this.fader = ctx.createGain();
    this.xfade = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.scratch = new Float32Array(this.analyser.fftSize);
    this.input.connect(this.low).connect(this.mid).connect(this.high).connect(this.lowpass).connect(this.highpass).connect(this.fader).connect(this.xfade).connect(out);
    this.fader.connect(this.analyser);
    this.setFilter(0);
  }

  get duration() {
    return this.track?.buffer.duration ?? 0;
  }
  /** Current playback speed including a temporary nudge. */
  get speed() {
    return this.rate * (1 + this.bend);
  }
  /** The tempo you hear, when the track has a beatgrid. */
  get bpm() {
    return this.track?.grid ? this.track.grid.bpm * this.rate : null;
  }

  position() {
    if (!this.playing) return this.anchorPos;
    let p = this.anchorPos + (this.ctx.currentTime - this.anchorTime) * this.speed;
    if (this.loop && p >= this.loop.end) p = this.loop.start + ((p - this.loop.start) % (this.loop.end - this.loop.start));
    return Math.min(p, this.duration);
  }
  private reanchor() {
    this.anchorPos = this.position();
    this.anchorTime = this.ctx.currentTime;
  }

  load(track: LoadedTrack, cues: (number | null)[] = []) {
    this.stopSource();
    this.track = track;
    this.playing = false;
    this.loop = null;
    this.anchorPos = 0;
    this.rate = 1;
    this.bend = 0;
    this.cuePoint = track.grid?.firstBeat ?? 0;
    this.anchorPos = this.cuePoint;
    this.cues = [0, 1, 2, 3].map((i) => (typeof cues[i] === "number" && cues[i]! < track.buffer.duration ? cues[i] : null));
  }

  private stopSource() {
    if (!this.source) return;
    this.source.onended = null;
    try {
      this.source.stop();
    } catch {
      /* already stopped */
    }
    this.source.disconnect();
    this.source = null;
  }
  private startSource(at: number) {
    if (!this.track) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.track.buffer;
    src.playbackRate.value = this.speed;
    if (this.loop) {
      src.loop = true;
      src.loopStart = this.loop.start;
      src.loopEnd = this.loop.end;
    }
    src.connect(this.input);
    src.onended = () => {
      if (this.source !== src) return;
      this.anchorPos = this.duration;
      this.playing = false;
      this.source = null;
    };
    src.start(0, Math.max(0, Math.min(at, this.duration - 0.001)));
    this.source = src;
    this.anchorPos = at;
    this.anchorTime = this.ctx.currentTime;
  }

  play() {
    if (!this.track || this.playing) return;
    if (this.anchorPos >= this.duration - 0.01) this.anchorPos = 0;
    void this.ctx.resume();
    this.playing = true;
    this.startSource(this.anchorPos);
  }
  pause() {
    if (!this.playing) return;
    this.reanchor();
    this.playing = false;
    this.stopSource();
  }
  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }
  seek(time: number) {
    const t = Math.max(0, Math.min(time, this.duration));
    if (this.loop && (t < this.loop.start || t >= this.loop.end)) this.loop = null;
    if (this.playing) {
      this.stopSource();
      this.startSource(t);
    } else this.anchorPos = t;
  }

  setRate(rate: number) {
    this.reanchor();
    this.rate = Math.max(0.5, Math.min(2, rate));
    this.source?.playbackRate.setValueAtTime(this.speed, this.ctx.currentTime);
  }
  /** Temporarily speeds up (+) or slows down (−) to line up beats by ear; 0 releases. */
  nudge(amount: number) {
    this.reanchor();
    this.bend = amount;
    this.source?.playbackRate.setValueAtTime(this.speed, this.ctx.currentTime);
  }

  /** The main cue point. */
  cuePoint = 0;
  /** Cue: while playing, returns to the cue point and stops; while stopped there, plays; stopped elsewhere, sets it. */
  cue() {
    if (this.playing) {
      this.pause();
      this.seek(this.cuePoint);
    } else if (Math.abs(this.position() - this.cuePoint) < 0.02) this.play();
    else {
      this.cuePoint = this.track?.grid ? Math.max(0, snapToBeat(this.track.grid, this.position(), true)) : this.position();
      this.seek(this.cuePoint);
    }
  }

  setHotCue(i: number) {
    const t = this.position();
    this.cues[i] = this.track?.grid ? Math.max(0, snapToBeat(this.track.grid, t, true)) : t;
  }
  jumpHotCue(i: number) {
    const t = this.cues[i];
    if (t === null || t === undefined) return;
    this.seek(t);
    if (!this.playing) this.play();
  }

  /** Loops `beats` beats from the beat at or before the playhead (or from the playhead without a grid). */
  setLoop(beats: number | null) {
    if (beats === null || !this.track) {
      if (!this.loop) return;
      this.reanchor();
      this.loop = null;
      if (this.source) this.source.loop = false;
      return;
    }
    const grid = this.track.grid;
    const now = this.position();
    const start = grid ? snapToBeat(grid, now) : now;
    const len = beats * beatLength(grid?.bpm ?? 120);
    const end = Math.min(this.duration, start + len);
    if (end - start < 0.01) return;
    this.reanchor();
    this.loop = { start, end, beats };
    if (this.anchorPos >= end) this.anchorPos = start;
    if (this.playing) {
      this.stopSource();
      this.startSource(this.anchorPos);
    }
  }
  /** Moves the loop by its own length (or `beats`) forward or back. */
  shiftLoop(direction: 1 | -1) {
    if (!this.loop) return;
    const len = this.loop.end - this.loop.start;
    const start = Math.max(0, Math.min(this.duration - len, this.loop.start + direction * len));
    const offset = this.position() - this.loop.start;
    this.loop = { ...this.loop, start, end: start + len };
    this.seekInLoop(start + offset);
  }
  private seekInLoop(t: number) {
    if (this.playing) {
      this.stopSource();
      this.startSource(t);
    } else this.anchorPos = t;
  }

  /** Beat jump: moves the playhead by whole beats, keeping phase. */
  beatJump(beats: number) {
    const len = beatLength(this.track?.grid?.bpm ?? 120);
    this.seek(this.position() + beats * len);
  }

  /** Matches this deck's tempo to `master`, and its beat phase when both are playing. */
  syncTo(master: Deck): string | null {
    const mine = this.track?.grid,
      theirs = master.track?.grid;
    if (!mine || !theirs || master.bpm === null) return "Both decks need a tempo to sync.";
    let ratio = master.bpm / mine.bpm;
    // Mix double or half time when that is closer.
    if (ratio > 1.5) ratio /= 2;
    else if (ratio < 0.67) ratio *= 2;
    if (ratio < 0.5 || ratio > 2) return "The tempos are too far apart to sync.";
    if (Math.abs(ratio - 1) > this.range) this.range = Math.abs(ratio - 1) > 0.16 ? 0.5 : 0.16;
    this.setRate(ratio);
    if (this.playing && master.playing) {
      const target = beatPhase(theirs, master.position());
      const current = beatPhase(mine, this.position());
      let diff = target - current;
      if (diff > 0.5) diff -= 1;
      if (diff < -0.5) diff += 1;
      this.seek(this.position() + diff * beatLength(mine.bpm) + 0.01 * this.speed);
    }
    return null;
  }

  setEq(band: "low" | "mid" | "high", value: number) {
    this.eq[band] = value;
    // −26 dB acts as a kill.
    this[band].gain.setTargetAtTime(value <= -25.9 ? -60 : value, this.ctx.currentTime, 0.01);
  }
  /** −1 (low-pass, darker) … 0 (off) … +1 (high-pass, thinner). */
  setFilter(x: number) {
    this.filter = x;
    const now = this.ctx.currentTime;
    this.lowpass.frequency.setTargetAtTime(x < -0.02 ? 20000 * Math.pow(0.0075, -x) : 22000, now, 0.01);
    this.highpass.frequency.setTargetAtTime(x > 0.02 ? 20 * Math.pow(150, x) : 10, now, 0.01);
    const q = Math.abs(x) > 0.02 ? 1.2 : 0.7;
    this.lowpass.Q.setTargetAtTime(q, now, 0.01);
    this.highpass.Q.setTargetAtTime(q, now, 0.01);
  }
  setTrim(dB: number) {
    this.trim = dB;
    this.input.gain.setTargetAtTime(db(dB), this.ctx.currentTime, 0.01);
  }
  setVolume(v: number) {
    this.volume = v;
    this.fader.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.01);
  }
  level() {
    return peakOf(this.analyser, this.scratch);
  }
  dispose() {
    this.stopSource();
    this.input.disconnect();
  }
}

export class DjEngine {
  readonly ctx: AudioContext;
  readonly master: GainNode;
  readonly decks: Record<DeckId, Deck>;
  private analyser: AnalyserNode;
  private scratch: Float32Array<ArrayBuffer>;
  crossfader = 0.5;
  sharp = false;
  private tap: AudioWorkletNode | null = null;
  private chunks: Float32Array[][] = [];
  recording = false;
  recordedSeconds = 0;

  constructor(ctx?: AudioContext) {
    this.ctx = ctx ?? new AudioContext({ latencyHint: "interactive" });
    this.master = this.ctx.createGain();
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    this.master.connect(limiter).connect(this.ctx.destination);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.scratch = new Float32Array(this.analyser.fftSize);
    limiter.connect(this.analyser);
    this.decks = { A: new Deck(this.ctx, this.master, "A"), B: new Deck(this.ctx, this.master, "B") };
    this.setCrossfader(0.5);
  }

  setCrossfader(x: number, sharp = this.sharp) {
    this.crossfader = x;
    this.sharp = sharp;
    const [a, b] = crossfadeGains(x, sharp);
    this.decks.A.xfade.gain.setTargetAtTime(a, this.ctx.currentTime, 0.005);
    this.decks.B.xfade.gain.setTargetAtTime(b, this.ctx.currentTime, 0.005);
  }
  setMaster(v: number) {
    this.master.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.01);
  }
  level() {
    return peakOf(this.analyser, this.scratch);
  }

  /** Starts capturing the master output. */
  async startRecording() {
    await this.ctx.resume();
    if (!this.tap) {
      const url = URL.createObjectURL(new Blob([TAP], { type: "text/javascript" }));
      try {
        await this.ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      this.tap = new AudioWorkletNode(this.ctx, "audiotheca-dj-tap", { channelCount: 2, channelCountMode: "explicit", numberOfOutputs: 1 });
      this.tap.port.onmessage = (e) => {
        if (!this.recording) return;
        const data = e.data as Float32Array[];
        this.chunks.push(data);
        this.recordedSeconds += (data[0]?.length ?? 0) / this.ctx.sampleRate;
      };
      const sink = this.ctx.createGain();
      sink.gain.value = 0;
      this.analyser.connect(this.tap).connect(sink).connect(this.ctx.destination);
    }
    this.chunks = [];
    this.recordedSeconds = 0;
    this.recording = true;
    this.tap.port.postMessage(true);
  }
  /** Stops capturing and returns the recording as channel data, or null when it is empty. */
  stopRecording(): { channels: Float32Array[]; sampleRate: number } | null {
    this.recording = false;
    this.tap?.port.postMessage(false);
    const chunks = this.chunks;
    this.chunks = [];
    const frames = chunks.reduce((n, c) => n + (c[0]?.length ?? 0), 0);
    if (!frames) return null;
    const channels = [new Float32Array(frames), new Float32Array(frames)];
    let at = 0;
    for (const c of chunks) {
      channels[0].set(c[0], at);
      channels[1].set(c[1] ?? c[0], at);
      at += c[0].length;
    }
    return { channels, sampleRate: this.ctx.sampleRate };
  }

  dispose() {
    this.decks.A.dispose();
    this.decks.B.dispose();
    this.tap?.disconnect();
    void this.ctx.close();
  }
}

/* ---------------- Per-track memory: cues and corrected tempo ---------------- */

const MEMORY = "audiotheca.dj.tracks";
type TrackMemory = { cues?: (number | null)[]; grid?: Beatgrid; at: number };

function readMemory(): Record<string, TrackMemory> {
  try {
    const raw = JSON.parse(localStorage.getItem(MEMORY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}
export function recallTrack(key: string): TrackMemory | null {
  const m = readMemory()[key];
  return m && typeof m === "object" ? m : null;
}
export function rememberTrack(key: string, patch: Partial<TrackMemory>) {
  try {
    const all = readMemory();
    all[key] = { ...all[key], ...patch, at: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > 500) for (const k of keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 500)) delete all[k];
    localStorage.setItem(MEMORY, JSON.stringify(all));
  } catch {
    /* cues are a convenience */
  }
}
