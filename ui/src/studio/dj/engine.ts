import { SOFT_CLIP, SOFT_CLIP_RANGE } from "../dsp";
import { setAudioContextOutput } from "../audioOutputs";
import { clamp } from "../model";
import { crossfadeGains, MAX_RATE, MIN_RATE, type Loop } from "./math";

export const DECKS = ["A", "B"] as const;
export type DeckId = typeof DECKS[number];
export type EqBand = "low" | "mid" | "high";

function smooth(param: AudioParam, value: number, time: number) {
  param.cancelScheduledValues(time);
  param.setTargetAtTime(value, time, 0.012);
}

export class DjDeck {
  private source: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null = null;
  private offset = 0;
  private started = 0;
  private rate = 1;
  private loop: Loop | null = null;
  private readonly eq: Record<EqBand, BiquadFilterNode>;
  private readonly highPass: BiquadFilterNode;
  private readonly lowPass: BiquadFilterNode;
  private readonly trim: GainNode;
  private readonly crossfade: GainNode;
  private readonly cue: GainNode;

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
    this.trim.connect(this.cue).connect(cueOutput);
    low.connect(mid).connect(high).connect(this.highPass).connect(this.lowPass).connect(this.trim).connect(this.crossfade).connect(output);
  }

  get playing() { return this.source !== null; }

  get position() {
    const elapsed = this.playing ? (this.context.currentTime - this.started) * this.rate : 0;
    const position = this.offset + elapsed;
    if (this.loop && position >= this.loop.end) {
      return this.loop.start + (position - this.loop.start) % (this.loop.end - this.loop.start);
    }
    return Math.min(position, this.buffer?.duration ?? 0);
  }

  load(buffer: AudioBuffer) {
    this.pause();
    this.buffer = buffer;
    this.offset = 0;
    this.rate = 1;
    this.loop = null;
  }

  play() {
    if (this.source || !this.buffer) return;
    if (this.offset >= this.buffer.duration) this.offset = 0;
    const source = this.context.createBufferSource();
    source.buffer = this.buffer;
    source.playbackRate.value = this.rate;
    source.loop = !!this.loop;
    if (this.loop) {
      source.loopStart = this.loop.start;
      source.loopEnd = this.loop.end;
    }
    source.connect(this.eq.low);
    this.started = this.context.currentTime;
    source.start(this.started, this.offset);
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
    this.offset = this.position;
    this.source = null;
    source.onended = null;
    source.stop();
    source.disconnect();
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
    this.offset = this.position;
    this.started = this.context.currentTime;
    this.rate = clamp(rate, MIN_RATE, MAX_RATE);
    if (this.source) this.source.playbackRate.setValueAtTime(this.rate, this.started);
  }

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
}

const RECORDING_FORMATS = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];

export class DjEngine {
  readonly context = new AudioContext({ latencyHint: "interactive" });
  readonly decks: Record<DeckId, DjDeck>;
  private readonly master = this.context.createGain();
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

  constructor() {
    const preClip = this.context.createGain();
    preClip.gain.value = 1 / SOFT_CLIP_RANGE;
    this.output.curve = SOFT_CLIP() as Float32Array<ArrayBuffer>;
    this.master.connect(preClip).connect(this.output).connect(this.meter).connect(this.context.destination);
    this.inputGain.gain.value = 0;
    this.inputGain.connect(this.master);
    this.cueMix.gain.value = 0.25;
    this.decks = {
      A: new DjDeck(this.context, this.master, this.cueMix),
      B: new DjDeck(this.context, this.master, this.cueMix),
    };
    this.setCrossfader(0, true);
  }

  private sharpCrossfade = false;

  setCrossfader(position: number, immediate = false, sharp = this.sharpCrossfade) {
    this.sharpCrossfade = sharp;
    const [a, b] = crossfadeGains(position, sharp);
    this.decks.A.setCrossfade(a, immediate);
    this.decks.B.setCrossfade(b, immediate);
  }

  setMaster(gain: number) { smooth(this.master.gain, gain, this.context.currentTime); }

  async setOutput(deviceId: string) {
    if (this.settingMaster) throw new Error("A master output change is already in progress.");
    if (this.cueOutput) throw new Error("Disable headphone cue before changing the master output.");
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

  stopCueOutput() {
    const route = this.cueOutput;
    if (!route) return;
    this.cueOutput = undefined;
    DECKS.forEach((deck) => this.decks[deck].setCue(false));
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

  pause() { DECKS.forEach((id) => this.decks[id].pause()); }

  dispose() {
    this.stopRecording();
    this.pause();
    this.disconnectInput();
    this.stopCueOutput();
    void this.context.close().catch(() => undefined);
  }
}
