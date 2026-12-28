import { SOFT_CLIP, SOFT_CLIP_RANGE } from "../dsp";
import { setAudioContextOutput } from "../audioOutputs";
import { clamp } from "../model";
import { MAX_RATE, MIN_RATE, type Loop } from "./math";
import { crossfaderGain, defaultSide, DECK_SLOTS, MAX_CROSSFADERS, type CrossfaderSide, type DeckId } from "./decks";
import { PitchShifter } from "./pitchShift";
import keyLockWorklet from "./pitchShift.worklet.ts?worker&url";
import { BeatFx, DjSampler } from "./beatFx";

export type { DeckId } from "./decks";
export type EqBand = "low" | "mid" | "high";
export type Echo = { amount: number; beats: number };
export const ECHO_BEATS = [0.25, 0.5, 0.75, 1] as const;
const KEY_LOCK_PROCESSOR = "audiotheca-key-lock";

function smooth(param: AudioParam, value: number, time: number) {
  param.cancelScheduledValues(time);
  param.setTargetAtTime(value, time, 0.012);
}

export class DjDeck {
  private source: AudioBufferSourceNode | null = null;
  /** Stem players started alongside the first one. */
  private stemSources: AudioBufferSourceNode[] = [];
  /** When set, the deck plays these in sync instead of the full track, each through its own level. */
  private stems: { name: string; buffer: AudioBuffer; gain: GainNode }[] = [];
  private buffer: AudioBuffer | null = null;
  private offset = 0;
  private started = 0;
  private rate = 1;
  private loop: Loop | null = null;
  private keyLock: AudioWorkletNode | null = null;
  private keyLockLatency = 0;
  private keyLocked = false;
  private bpm: number | null = null;
  private echo: Echo = { amount: 0, beats: 0.75 };
  private readonly echoSend: GainNode;
  private readonly echoDelay: DelayNode;
  private readonly echoFeedback: GainNode;
  private readonly volume: GainNode;
  private readonly meter: AnalyserNode;
  private readonly meterSamples: Float32Array<ArrayBuffer>;
  private readonly eq: Record<EqBand, BiquadFilterNode>;
  private readonly highPass: BiquadFilterNode;
  private readonly lowPass: BiquadFilterNode;
  private readonly trim: GainNode;
  private readonly crossfade: GainNode;
  private readonly cue: GainNode;
  /** The deck's beat-synced effect, after the filters and before the trim. */
  readonly fx: BeatFx;

  constructor(private readonly context: AudioContext, output: AudioNode, cueOutput: AudioNode) {
    const low = context.createBiquadFilter();
    low.type = "lowshelf";
    low.frequency.value = 220;
    const mid = context.createBiquadFilter();
    mid.type = "peaking";
    mid.frequency.value = 1100;
    mid.Q.value = 0.7;
    const high = context.createBiquadFilter();
    high.type = "highshelf";
    high.frequency.value = 4000;
    this.eq = { low, mid, high };
    this.highPass = context.createBiquadFilter();
    this.highPass.type = "highpass";
    this.highPass.frequency.value = 0;
    this.highPass.Q.value = 0;
    this.lowPass = context.createBiquadFilter();
    this.lowPass.frequency.value = context.sampleRate / 2;
    this.lowPass.Q.value = 0;
    this.trim = context.createGain();
    this.crossfade = context.createGain();
    this.cue = context.createGain();
    this.cue.gain.value = 0;
    this.volume = context.createGain();
    this.echoSend = context.createGain();
    this.echoSend.gain.value = 0;
    this.echoDelay = context.createDelay(4);
    this.echoFeedback = context.createGain();
    this.echoFeedback.gain.value = 0;
    this.meter = context.createAnalyser();
    this.meter.fftSize = 1024;
    this.meterSamples = new Float32Array(this.meter.fftSize);
    this.trim.connect(this.cue).connect(cueOutput);
    this.fx = new BeatFx(context);
    low.connect(mid).connect(high).connect(this.highPass).connect(this.lowPass).connect(this.fx.input);
    this.fx.output.connect(this.trim);
    // Echo is fed after trim and returns before the channel fader, so it fades with the deck.
    this.trim.connect(this.volume);
    this.trim.connect(this.echoSend).connect(this.echoDelay).connect(this.volume);
    this.echoDelay.connect(this.echoFeedback).connect(this.echoDelay);
    this.volume.connect(this.crossfade).connect(output);
    this.volume.connect(this.meter);
  }

  get playing() { return this.source !== null; }

  /** The loaded track's length in seconds, or 0. */
  get duration() { return this.buffer?.duration ?? 0; }

  /** A copy of the loaded audio between two positions, for the sampler. */
  slice(start: number, end: number): AudioBuffer | null {
    const buffer = this.buffer;
    if (!buffer) return null;
    const from = Math.max(0, Math.floor(start * buffer.sampleRate));
    const to = Math.min(buffer.length, Math.ceil(end * buffer.sampleRate));
    if (to - from < 16) return null;
    const copy = this.context.createBuffer(buffer.numberOfChannels, to - from, buffer.sampleRate);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      copy.copyToChannel(buffer.getChannelData(channel).subarray(from, to), channel);
    }
    return copy;
  }

  /** The deck after its channel fader (before the crossfader), or as heard in the mix (after it). */
  tapNode(point: "fader" | "mix"): AudioNode { return point === "mix" ? this.crossfade : this.volume; }

  /** Whether key lock is available (its audio worklet loaded). */
  get keyLockReady() { return this.keyLock !== null; }

  /** The position heard now. Key lock delays the deck's audio by a few milliseconds. */
  get position() {
    const raw = this.rawPosition();
    if (!this.playing || !this.keyLockLatency) return raw;
    const heard = raw - this.keyLockLatency * this.rate;
    const loop = this.loop;
    if (loop && heard < loop.start && this.offset + (this.context.currentTime - this.started) * this.rate >= loop.end) {
      return heard + (loop.end - loop.start);
    }
    return Math.max(0, heard);
  }

  private rawPosition() {
    const elapsed = this.playing ? (this.context.currentTime - this.started) * this.rate : 0;
    const position = this.offset + elapsed;
    if (this.loop && position >= this.loop.end) {
      return this.loop.start + (position - this.loop.start) % (this.loop.end - this.loop.start);
    }
    return Math.min(position, this.buffer?.duration ?? 0);
  }

  /** Routes the deck through the key lock processor. It passes audio unchanged while key lock is off. */
  attachKeyLock(node: AudioWorkletNode, latencySeconds: number) {
    if (this.keyLock) return;
    this.keyLock = node;
    this.keyLockLatency = latencySeconds;
    node.connect(this.eq.low);
    this.updateKeyLock(this.context.currentTime);
    for (const stem of this.stems) {
      stem.gain.disconnect();
      stem.gain.connect(node);
    }
    if (this.source && !this.stems.length) {
      // Re-route the running source without a gap in the transport.
      this.source.disconnect();
      this.source.connect(node);
    }
  }

  setKeyLock(enabled: boolean) {
    this.keyLocked = enabled;
    this.updateKeyLock(this.context.currentTime);
  }

  private updateKeyLock(time: number) {
    const ratio = this.keyLock?.parameters.get("ratio");
    ratio?.setValueAtTime(this.keyLocked ? clamp(1 / this.rate, 0.5, 2) : 1, time);
  }

  /** Peak level after the channel fader, before the crossfader. */
  level() {
    this.meter.getFloatTimeDomainData(this.meterSamples);
    let peak = 0;
    for (const sample of this.meterSamples) peak = Math.max(peak, Math.abs(sample));
    return peak;
  }

  load(buffer: AudioBuffer) {
    this.pause();
    this.clearStemNodes();
    this.buffer = buffer;
    this.offset = 0;
    this.rate = 1;
    this.loop = null;
    this.updateKeyLock(this.context.currentTime);
    this.updateEcho();
  }

  /** Names of the stems the deck is playing, or none for the full track. */
  get stemNames() { return this.stems.map((stem) => stem.name); }

  /** Plays separated stems of the loaded track in sync, each with its own level, in place of the full mix. */
  loadStems(list: { name: string; buffer: AudioBuffer }[]) {
    const playing = this.playing;
    this.pause();
    this.clearStemNodes();
    this.stems = list.map(({ name, buffer }) => {
      const gain = this.context.createGain();
      gain.connect(this.keyLock ?? this.eq.low);
      return { name, buffer, gain };
    });
    if (playing) this.play();
  }

  clearStems() {
    const playing = this.playing;
    this.pause();
    this.clearStemNodes();
    if (playing) this.play();
  }

  private clearStemNodes() {
    for (const stem of this.stems) stem.gain.disconnect();
    this.stems = [];
  }

  setStemLevel(name: string, level: number) {
    const stem = this.stems.find((s) => s.name === name);
    if (stem) smooth(stem.gain.gain, clamp(level, 0, 1.5), this.context.currentTime);
  }

  private startSource(buffer: AudioBuffer, destination: AudioNode, when: number) {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.rate;
    source.loop = !!this.loop;
    if (this.loop) {
      source.loopStart = this.loop.start;
      source.loopEnd = this.loop.end;
    }
    source.connect(destination);
    source.start(when, Math.min(this.offset, buffer.duration));
    return source;
  }

  play() {
    if (this.source || !this.buffer) return;
    if (this.offset >= this.buffer.duration) this.offset = 0;
    this.started = this.context.currentTime;
    let source: AudioBufferSourceNode;
    if (this.stems.length) {
      const [first, ...rest] = this.stems.map((stem) => this.startSource(stem.buffer, stem.gain, this.started));
      source = first;
      this.stemSources = rest;
    } else {
      source = this.startSource(this.buffer, this.keyLock ?? this.eq.low, this.started);
    }
    this.source = source;
    source.onended = () => {
      source.disconnect();
      if (this.source !== source) return;
      this.source = null;
      this.offset = source.buffer?.duration ?? 0;
    };
  }

  pause() {
    const source = this.source;
    if (!source) return;
    this.offset = this.rawPosition();
    this.source = null;
    source.onended = null;
    source.stop();
    source.disconnect();
    for (const extra of this.stemSources) {
      extra.stop();
      extra.disconnect();
    }
    this.stemSources = [];
  }

  seek(position: number) {
    const playing = this.playing;
    this.pause();
    this.offset = clamp(position, 0, this.buffer?.duration ?? 0);
    if (this.loop && (this.offset < this.loop.start || this.offset >= this.loop.end)) this.loop = null;
    if (playing && this.offset < (this.buffer?.duration ?? 0)) this.play();
  }

  setLoop(loop: Loop | null) {
    const playing = this.playing;
    this.pause();
    this.loop = loop;
    if (loop && (this.offset < loop.start || this.offset >= loop.end)) this.offset = loop.start;
    if (playing) this.play();
  }

  setRate(rate: number) {
    this.offset = this.rawPosition();
    this.started = this.context.currentTime;
    this.rate = clamp(rate, MIN_RATE, MAX_RATE);
    if (this.source) this.source.playbackRate.setValueAtTime(this.rate, this.started);
    for (const extra of this.stemSources) extra.playbackRate.setValueAtTime(this.rate, this.started);
    this.updateKeyLock(this.started);
    this.updateEcho();
  }

  /** The track's tempo, used to time the echo in beats. */
  setTempo(bpm: number | null) {
    this.bpm = bpm;
    this.updateEcho();
  }

  setEcho(echo: Echo) {
    this.echo = { amount: clamp(echo.amount, 0, 1), beats: echo.beats };
    this.updateEcho();
  }

  private updateEcho() {
    this.fx.setTempo(this.bpm ? this.bpm * this.rate : null);
    const time = this.context.currentTime;
    const beat = this.bpm ? 60 / (this.bpm * this.rate) : 0.5;
    this.echoDelay.delayTime.setTargetAtTime(clamp(this.echo.beats * beat, 0.01, 4), time, 0.02);
    smooth(this.echoSend.gain, this.echo.amount, time);
    smooth(this.echoFeedback.gain, this.echo.amount * 0.6, time);
  }

  setVolume(gain: number) { smooth(this.volume.gain, clamp(gain, 0, 1), this.context.currentTime); }

  setEq(band: EqBand, gain: number) {
    smooth(this.eq[band].gain, gain, this.context.currentTime);
  }

  setFilter(value: number) {
    const nyquist = this.context.sampleRate / 2;
    smooth(this.highPass.frequency, value > 0 ? 20 * Math.pow(600, value) : 0, this.context.currentTime);
    smooth(this.lowPass.frequency, value < 0 ? nyquist * Math.pow(nyquist / 70, value) : nyquist, this.context.currentTime);
  }

  setCue(enabled: boolean) {
    const gain = this.cue.gain;
    const time = this.context.currentTime;
    if (enabled) smooth(gain, 0.5, time);
    else {
      gain.cancelScheduledValues(time);
      gain.value = 0;
    }
  }
  setTrim(gain: number) { smooth(this.trim.gain, gain, this.context.currentTime); }
  setCrossfade(gain: number, immediate: boolean) {
    if (immediate) this.crossfade.gain.value = gain;
    else smooth(this.crossfade.gain, gain, this.context.currentTime);
  }

  /** Stops the deck and takes it out of the mix. */
  dispose() {
    this.pause();
    this.clearStems();
    this.buffer = null;
    this.fx.dispose();
    for (const node of [this.keyLock, this.crossfade, this.cue, this.volume, this.trim]) {
      try { node?.disconnect(); } catch { /* Already disconnected. */ }
    }
  }
}

const RECORDING_FORMATS = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];

/** A point in the DJ mixer that can be sent outside it. */
export type DjTapSource = "master" | "booth" | "cue" | "input" | { readonly deck: DeckId; readonly point: "fader" | "mix" };

export class DjEngine {
  readonly context = new AudioContext({ latencyHint: "interactive" });
  /** The decks in use. Use `deck(id)` to add one. */
  readonly decks: Partial<Record<DeckId, DjDeck>> = {};
  private readonly sides: Record<DeckId, CrossfaderSide> = Object.fromEntries(DECK_SLOTS.map((id) => [id, defaultSide(id)])) as Record<DeckId, CrossfaderSide>;
  /** Which crossfader each deck is on. */
  private readonly faders: Record<DeckId, number> = Object.fromEntries(DECK_SLOTS.map((id) => [id, 0])) as Record<DeckId, number>;
  private readonly crossfaders = Array.from({ length: MAX_CROSSFADERS }, () => ({ position: 0, sharp: false }));
  private keyLockLatency: number | null = null;
  /** Every deck, the sampler and the line input, before the master effect. */
  private readonly mix = this.context.createGain();
  /** The master beat effect; master and booth both take from its output. */
  readonly masterFx = new BeatFx(this.context);
  /** Eight sample pads, mixed in with the decks. */
  readonly sampler = new DjSampler(this.context, this.mix);
  private readonly master = this.context.createGain();
  private readonly booth = this.context.createGain();
  private readonly boothLimiter = this.context.createWaveShaper();
  private boothOutput?: { element: HTMLAudioElement; target: MediaStreamAudioDestinationNode; deviceId: string };
  private readonly output = this.context.createWaveShaper();
  private readonly meter = this.context.createAnalyser();
  private readonly inputGain = this.context.createGain();
  private readonly cueMix = this.context.createGain();
  private cueOutput?: { element: HTMLAudioElement; target: MediaStreamAudioDestinationNode; deviceId: string };
  private masterDevice = "";
  private settingMaster = false;
  private input?: MediaStreamAudioSourceNode;
  private readonly samples = new Float32Array(this.meter.fftSize);
  private recording: MediaRecorder | null = null;
  /** Resolves true once key lock is available on both decks. */
  readonly keyLockReady: Promise<boolean>;

  constructor() {
    const preClip = this.context.createGain();
    preClip.gain.value = 1 / SOFT_CLIP_RANGE;
    this.output.curve = SOFT_CLIP() as Float32Array<ArrayBuffer>;
    this.mix.connect(this.masterFx.input);
    this.masterFx.output.connect(this.master).connect(preClip).connect(this.output).connect(this.meter).connect(this.context.destination);
    // The booth has its own level and limiter, so the master level does not move it.
    const boothPreClip = this.context.createGain();
    boothPreClip.gain.value = 1 / SOFT_CLIP_RANGE;
    this.boothLimiter.curve = SOFT_CLIP() as Float32Array<ArrayBuffer>;
    this.masterFx.output.connect(this.booth).connect(boothPreClip).connect(this.boothLimiter);
    this.inputGain.gain.value = 0;
    this.inputGain.connect(this.mix);
    this.cueMix.gain.value = 0.25;
    this.deck("A");
    this.deck("B");
    this.setCrossfader(0, true);
    this.keyLockReady = this.loadKeyLock();
  }

  private async loadKeyLock() {
    try {
      if (!this.context.audioWorklet) return false;
      await this.context.audioWorklet.addModule(keyLockWorklet);
      if (this.context.state === "closed") return false;
      this.keyLockLatency = PitchShifter.latencyFor(this.context.sampleRate) / this.context.sampleRate;
      for (const deck of Object.values(this.decks)) this.attachKeyLock(deck);
      return true;
    } catch {
      return false;
    }
  }

  private attachKeyLock(deck: DjDeck) {
    if (this.keyLockLatency === null || this.context.state === "closed") return;
    const node = new AudioWorkletNode(this.context, KEY_LOCK_PROCESSOR, {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    });
    deck.attachKeyLock(node, this.keyLockLatency);
  }

  /** The deck in slot `id`, added to the mixer the first time it is asked for. */
  deck(id: DeckId): DjDeck {
    let deck = this.decks[id];
    if (!deck) {
      deck = new DjDeck(this.context, this.mix, this.cueMix);
      this.decks[id] = deck;
      this.attachKeyLock(deck);
      deck.setCrossfade(this.crossfadeFor(id), true);
    }
    return deck;
  }

  /** Stops a deck and removes it from the mixer. */
  removeDeck(id: DeckId) {
    this.decks[id]?.dispose();
    delete this.decks[id];
  }

  private crossfadeFor(id: DeckId) {
    const fader = this.crossfaders[this.faders[id]] ?? this.crossfaders[0];
    return crossfaderGain(this.sides[id], fader.position, fader.sharp);
  }

  /** Moves crossfader `index` (the first when left out), and sets its curve when `sharp` is given. */
  setCrossfader(position: number, immediate = false, sharp?: boolean, index = 0) {
    const fader = this.crossfaders[index];
    if (!fader) return;
    fader.position = position;
    if (sharp !== undefined) fader.sharp = sharp;
    for (const [id, deck] of Object.entries(this.decks) as [DeckId, DjDeck][]) {
      if (this.faders[id] === index) deck.setCrossfade(this.crossfadeFor(id), immediate);
    }
  }

  /** Puts a deck's channel on one side of a crossfader, or through it. */
  setSide(id: DeckId, side: CrossfaderSide, fader = this.faders[id]) {
    this.sides[id] = side;
    this.faders[id] = this.crossfaders[fader] ? fader : 0;
    this.decks[id]?.setCrossfade(this.crossfadeFor(id), false);
  }

  setMaster(gain: number) { smooth(this.master.gain, gain, this.context.currentTime); }

  async setOutput(deviceId: string) {
    if (this.settingMaster) throw new Error("A master output change is already in progress.");
    if (this.cueOutput) throw new Error("Disable headphone cue before changing the master output.");
    if (deviceId && deviceId === this.boothOutput?.deviceId) throw new Error("The booth output is using that device. Turn the booth output off first.");
    this.settingMaster = true;
    try {
      const result = await setAudioContextOutput(this.context, deviceId);
      if (result.status === "selected") this.masterDevice = deviceId;
      return result;
    } finally {
      this.settingMaster = false;
    }
  }

  async startCueOutput(deviceId: string) {
    if (this.settingMaster) throw new Error("Wait for the master output change to finish.");
    if (!this.masterDevice || this.masterDevice === "default" || this.masterDevice === "communications") {
      throw new Error("Apply an explicit master device before enabling headphone cue.");
    }
    if (!deviceId || deviceId === "default" || deviceId === "communications" || deviceId === this.masterDevice) {
      throw new Error("Choose a headphone device separate from the master output.");
    }
    if (deviceId === this.boothOutput?.deviceId) throw new Error("Choose a headphone device separate from the booth output.");
    this.stopCueOutput();
    const element = new Audio();
    const target = this.context.createMediaStreamDestination();
    const route = { element, target, deviceId };
    this.cueOutput = route;
    this.cueMix.connect(target);
    element.srcObject = target.stream;
    try {
      await Promise.all([this.context.resume(), element.setSinkId(deviceId)]);
      if (this.cueOutput !== route) return;
      await element.play();
    } catch (error) {
      if (this.cueOutput === route) this.stopCueOutput();
      throw error;
    }
  }

  /** The device the booth plays on, or "" when the booth output is off. */
  get boothDevice() { return this.boothOutput?.deviceId ?? ""; }

  setBooth(gain: number) { smooth(this.booth.gain, clamp(gain, 0, 1.5), this.context.currentTime); }

  /**
   * Plays the mix on a second device (booth monitors) at its own level. The
   * booth carries what the master does, taken before the master level.
   */
  async startBoothOutput(deviceId: string) {
    if (!deviceId || deviceId === "default" || deviceId === "communications" || deviceId === this.masterDevice) {
      throw new Error("Choose a booth device separate from the master output.");
    }
    if (deviceId === this.cueOutput?.deviceId) throw new Error("Choose a booth device separate from the headphones.");
    this.stopBoothOutput();
    const element = new Audio();
    const target = this.context.createMediaStreamDestination();
    const route = { element, target, deviceId };
    this.boothOutput = route;
    this.boothLimiter.connect(target);
    element.srcObject = target.stream;
    try {
      await Promise.all([this.context.resume(), element.setSinkId(deviceId)]);
      if (this.boothOutput !== route) return;
      await element.play();
    } catch (error) {
      if (this.boothOutput === route) this.stopBoothOutput();
      throw error;
    }
  }

  stopBoothOutput() {
    const route = this.boothOutput;
    if (!route) return;
    this.boothOutput = undefined;
    route.element.pause();
    route.element.srcObject = null;
    this.boothLimiter.disconnect(route.target);
    route.target.stream.getTracks().forEach((track) => track.stop());
  }

  stopCueOutput() {
    const route = this.cueOutput;
    if (!route) return;
    this.cueOutput = undefined;
    for (const deck of Object.values(this.decks)) deck.setCue(false);
    route.element.pause();
    route.element.srcObject = null;
    this.cueMix.disconnect(route.target);
    route.target.stream.getTracks().forEach((track) => track.stop());
  }

  setCueLevel(level: number) {
    smooth(this.cueMix.gain, clamp(level, 0, 1), this.context.currentTime);
  }

  connectInput(stream: MediaStream) {
    const source = this.context.createMediaStreamSource(stream);
    this.disconnectInput();
    source.connect(this.inputGain);
    this.input = source;
  }

  setInputGain(gain: number) {
    smooth(this.inputGain.gain, clamp(gain, 0, 1), this.context.currentTime);
  }

  disconnectInput() {
    const input = this.input;
    this.input = undefined;
    this.inputGain.gain.cancelScheduledValues(this.context.currentTime);
    this.inputGain.gain.value = 0;
    input?.disconnect();
    input?.mediaStream.getTracks().forEach((track) => track.stop());
  }

  peak() {
    this.meter.getFloatTimeDomainData(this.samples);
    let peak = 0;
    for (const sample of this.samples) peak = Math.max(peak, Math.abs(sample));
    return peak;
  }

  startRecording(complete: (result: Blob | Error) => void) {
    if (this.recording) throw new Error("A mix is already being finalized.");
    if (typeof MediaRecorder === "undefined") throw new Error("Mix recording is unavailable in this browser.");
    const target = this.context.createMediaStreamDestination();
    const mimeType = RECORDING_FORMATS.find((format) => MediaRecorder.isTypeSupported(format));
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(target.stream, mimeType ? { mimeType } : undefined);
    } catch (error) {
      target.stream.getTracks().forEach((track) => track.stop());
      throw error;
    }
    const chunks: Blob[] = [];
    const finish = (error?: Error) => {
      if (this.recording !== recorder) return;
      this.recording = null;
      this.output.disconnect(target);
      target.stream.getTracks().forEach((track) => track.stop());
      complete(error ?? new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type }));
    };
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = () => finish(new Error("The browser could not record this mix."));
    recorder.onstop = () => finish();
    this.output.connect(target);
    this.recording = recorder;
    try {
      recorder.start(1000);
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  }

  stopRecording() {
    if (this.recording?.state === "recording") this.recording.stop();
  }

  /**
   * Feeds `target` from a point in the DJ mixer, outside the audible output:
   * the limited master, a deck, the headphone cue mix or the external input.
   * Returns a function that removes it.
   */
  tap(source: DjTapSource, target: AudioNode) {
    const node = source === "master" ? this.output
      : source === "booth" ? this.boothLimiter
      : source === "cue" ? this.cueMix
      : source === "input" ? this.inputGain
      : this.deck(source.deck).tapNode(source.point);
    node.connect(target);
    return () => {
      try { node.disconnect(target); } catch { /* Already gone. */ }
    };
  }

  pause() { for (const deck of Object.values(this.decks)) deck.pause(); }

  dispose() {
    this.stopRecording();
    this.pause();
    this.sampler.stopAll();
    this.disconnectInput();
    this.stopCueOutput();
    this.stopBoothOutput();
    void this.context.close().catch(() => undefined);
  }
}
