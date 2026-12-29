/**
 * Hears an audio node block by block, without making it louder or quieter, for the rolling
 * output capture (resampling what the Studio plays) and anything else that needs raw blocks.
 */

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

export class StreamTap {
  readonly input: GainNode;
  private node: AudioWorkletNode | ScriptProcessorNode | null = null;
  private sink: GainNode;
  private closed = false;

  constructor(
    readonly ctx: AudioContext,
    private readonly onBlock: (channels: Float32Array[]) => void,
    readonly channels = 2,
  ) {
    this.input = ctx.createGain();
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.sink.connect(ctx.destination);
  }

  async open() {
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
      if (this.closed) return;
      const node = new AudioWorkletNode(this.ctx, "audiotheca-recorder", { channelCount: this.channels, channelCountMode: "explicit", numberOfOutputs: 1 });
      node.port.onmessage = (e: MessageEvent<{ channels: Float32Array[] }>) => this.onBlock(e.data.channels);
      this.node = node;
    } else {
      const node = this.ctx.createScriptProcessor(4096, this.channels, 1);
      node.onaudioprocess = (e) => {
        const data: Float32Array[] = [];
        for (let c = 0; c < e.inputBuffer.numberOfChannels; c++) data.push(e.inputBuffer.getChannelData(c).slice(0));
        this.onBlock(data);
      };
      this.node = node;
    }
    this.input.connect(this.node);
    this.node.connect(this.sink);
  }

  close() {
    this.closed = true;
    try {
      this.input.disconnect();
      this.node?.disconnect();
      this.sink.disconnect();
    } catch {
      /* already gone */
    }
    if (this.node && "port" in this.node) this.node.port.onmessage = null;
    this.node = null;
  }
}
