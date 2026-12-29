/** Captures an audio input (microphone or interface) as uncompressed PCM. */

export function recordingSupport(): string | null {
  if (typeof window === "undefined") return "Recording is not available here.";
  if (!window.isSecureContext)
    return "Recording needs HTTPS or localhost. Browsers block microphones on plain HTTP addresses.";
  if (!navigator.mediaDevices?.getUserMedia) return "This browser cannot record audio.";
  return null;
}

export async function listInputs(): Promise<MediaDeviceInfo[]> {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
  } catch {
    return [];
  }
}

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

export class InputRecorder {
  private chunks: Float32Array[][] = [];
  private node: AudioWorkletNode | ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private sink: GainNode;
  private monitorGain: GainNode;
  private capturing = false;
  private captureStart = 0;
  private firstChunkTime: number | null = null;
  private peakValue = 0;
  private generation = 0;
  private listeners = new Set<(data: Float32Array[]) => void>();
  channels = 1;

  /** Hears every block of input, recording or not (rolling buffers, the tuner). Returns a remover. */
  listen(fn: (data: Float32Array[]) => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  constructor(
    readonly ctx: AudioContext,
    monitorTo: AudioNode,
  ) {
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.sink.connect(ctx.destination);
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = 0;
    this.monitorGain.connect(monitorTo);
  }

  async open(deviceId?: string, requestedChannels = 2) {
    this.close(false);
    const generation = this.generation;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: requestedChannels },
      },
    });
    if (generation !== this.generation) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    this.channels = Math.min(requestedChannels, this.stream.getAudioTracks()[0]?.getSettings().channelCount ?? 1) || 1;
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.monitorGain);
    const take = (data: Float32Array[], at?: number) => {
      for (const c of data) for (let i = 0; i < c.length; i++) this.peakValue = Math.max(this.peakValue, Math.abs(c[i]));
      for (const fn of this.listeners) fn(data);
      if (this.capturing && (at === undefined || at >= this.captureStart)) {
        if (!this.chunks.length) this.firstChunkTime = at ?? null;
        this.chunks.push(data);
      }
    };
    if (this.ctx.audioWorklet) {
      let module = loaded.get(this.ctx);
      if (!module) {
        module = this.ctx.audioWorklet.addModule(import.meta.env.BASE_URL + "audio-worklets/recorder.js").catch((error) => {
          loaded.delete(this.ctx);
          throw error;
        });
        loaded.set(this.ctx, module);
      }
      await module;
      if (generation !== this.generation) return;
      const node = new AudioWorkletNode(this.ctx, "audiotheca-recorder", {
        channelCount: this.channels,
        channelCountMode: "explicit",
        numberOfOutputs: 1,
      });
      node.port.onmessage = (e: MessageEvent<{ channels: Float32Array[]; at: number }>) => take(e.data.channels, e.data.at);
      this.node = node;
    } else {
      const node = this.ctx.createScriptProcessor(4096, this.channels, 1);
      node.onaudioprocess = (e) => {
        const data: Float32Array[] = [];
        for (let c = 0; c < e.inputBuffer.numberOfChannels; c++) data.push(e.inputBuffer.getChannelData(c).slice(0));
        take(data);
      };
      this.node = node;
    }
    this.source.connect(this.node);
    this.node.connect(this.sink);
  }

  get ready() {
    return !!this.node;
  }

  /** Input peak since the last read, for the input meter. */
  peak() {
    const p = this.peakValue;
    this.peakValue = 0;
    return p;
  }

  monitor(on: boolean) {
    this.monitorGain.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.01);
  }

  start() {
    this.chunks = [];
    this.captureStart = this.ctx.currentTime;
    this.firstChunkTime = null;
    this.capturing = true;
  }

  /** Stops capturing and returns the take, or null when nothing was captured. */
  stop(): AudioBuffer | null {
    return this.stopWithClock()?.buffer ?? null;
  }

  /** AudioWorklet captures include the context time of the first recorded frame. */
  stopWithClock(): { buffer: AudioBuffer; firstFrameTime: number | null } | null {
    this.capturing = false;
    const chunks = this.chunks;
    this.chunks = [];
    const frames = chunks.reduce((a, c) => a + (c[0]?.length ?? 0), 0);
    if (!frames) return null;
    const channels = chunks.reduce((count, chunk) => Math.max(count, chunk.length), 1);
    const buffer = this.ctx.createBuffer(channels, frames, this.ctx.sampleRate);
    for (let ch = 0; ch < channels; ch++) {
      const out = buffer.getChannelData(ch);
      let at = 0;
      for (const c of chunks) {
        const data = c[ch];
        if (data) out.set(data, at);
        at += c[0]?.length ?? 0;
      }
    }
    return { buffer, firstFrameTime: this.firstChunkTime };
  }

  /** Round-trip latency estimate to slide a take back into place, in seconds. */
  latency() {
    const out = (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0;
    return Math.max(0, (this.ctx.baseLatency ?? 0) + out);
  }

  close(full = true) {
    this.generation++;
    this.capturing = false;
    this.chunks = [];
    this.node?.disconnect();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node = null;
    this.source = null;
    this.stream = null;
    if (full) {
      this.sink.disconnect();
      this.monitorGain.disconnect();
    }
  }
}
