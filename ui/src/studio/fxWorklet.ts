/**
 * Audio worklet processors for Studio inserts that cannot be built from
 * native nodes: pitch shifting (pitch, harmonizer, widener), formant shifting
 * (a spectral-envelope warp), a reverse echo, grain freeze, wavecycles and
 * neural amp models.
 */
import { PitchShifter } from "./dj/pitchShift";
import { formantFrame } from "./formant";
import { NAM_MAX_BLOCK, createNamRunner, prewarm } from "./nam";
import type { NamRunner } from "./nam";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: unknown): void;
declare const sampleRate: number;

class PitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "ratio", defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: "k-rate" }];
  }
  private readonly shifter = new PitchShifter(sampleRate, 2);
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>) {
    this.shifter.ratio = parameters.ratio[0];
    this.shifter.process(inputs[0] ?? [], outputs[0]);
    return true;
  }
}

const SIZE = 1024;
const HOP = 256;

class FormantProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "shift", defaultValue: 0, minValue: -24, maxValue: 24, automationRate: "k-rate" }];
  }
  private readonly rings = [new Float32Array(SIZE), new Float32Array(SIZE)];
  private readonly acc = [new Float32Array(SIZE), new Float32Array(SIZE)];
  private readonly frame = new Float32Array(SIZE);
  private written = 0;
  private read = HOP;
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>) {
    const src = inputs[0] ?? [];
    const dst = outputs[0];
    const frames = dst[0]?.length ?? 128;
    const factor = 2 ** (parameters.shift[0] / 12);
    for (let i = 0; i < frames; i++) {
      const slot = this.written & (SIZE - 1);
      for (let c = 0; c < 2; c++) this.rings[c][slot] = src[c]?.[i] ?? src[0]?.[i] ?? 0;
      this.written++;
      if (this.read >= HOP) {
        // Overlap-add: drop the hop already played, add a frame over the last SIZE input samples.
        for (let c = 0; c < 2; c++) {
          const ring = this.rings[c], acc = this.acc[c];
          for (let k = 0; k < SIZE; k++) this.frame[k] = ring[(this.written + k) & (SIZE - 1)];
          const out = formantFrame(this.frame, factor);
          acc.copyWithin(0, HOP);
          acc.fill(0, SIZE - HOP);
          for (let k = 0; k < SIZE; k++) acc[k] += out[k];
        }
        this.read = 0;
      }
      for (let c = 0; c < dst.length; c++) dst[c][i] = this.acc[Math.min(c, 1)][this.read];
      this.read++;
    }
    return true;
  }
}

class ReverseProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "length", defaultValue: 0.4, minValue: 0.01, maxValue: 2, automationRate: "k-rate" },
      { name: "feedback", defaultValue: 0, minValue: 0, maxValue: 0.95, automationRate: "k-rate" },
    ];
  }
  private readonly size = 1 << Math.ceil(Math.log2(sampleRate * 4.5));
  private readonly rings = [new Float32Array(this.size), new Float32Array(this.size)];
  private written = 0;
  private grains: { end: number; age: number }[] = [];
  private untilGrain = 0;
  private last = [0, 0];
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>) {
    const src = inputs[0] ?? [];
    const dst = outputs[0];
    const frames = dst[0]?.length ?? 128;
    const length = Math.max(64, Math.round(parameters.length[0] * sampleRate));
    const feedback = parameters.feedback[0];
    const mask = this.size - 1;
    for (let i = 0; i < frames; i++) {
      if (this.untilGrain <= 0) {
        this.grains = this.grains.filter((g) => g.age < length);
        this.grains.push({ end: this.written - 1, age: 0 });
        this.untilGrain = length >> 1;
      }
      this.untilGrain--;
      const out = [0, 0];
      for (const g of this.grains) {
        const w = Math.sin((Math.PI * g.age) / length) ** 2;
        const at = (g.end - g.age) & mask;
        out[0] += this.rings[0][at] * w;
        out[1] += this.rings[1][at] * w;
        g.age++;
      }
      for (let c = 0; c < 2; c++) {
        const x = src[c]?.[i] ?? src[0]?.[i] ?? 0;
        this.rings[c][this.written & mask] = x + this.last[c] * feedback;
        this.last[c] = out[c];
      }
      this.written++;
      for (let c = 0; c < dst.length; c++) dst[c][i] = out[Math.min(c, 1)];
    }
    return true;
  }
}

/** Captures a grain when Hold turns on and plays it as overlapping windowed grains until Hold turns off. */
class FreezeProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "hold", defaultValue: 1, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      { name: "grain", defaultValue: 0.12, minValue: 0.01, maxValue: 1, automationRate: "k-rate" },
      { name: "ratio", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" },
      { name: "drift", defaultValue: 0.2, minValue: 0, maxValue: 1, automationRate: "k-rate" },
    ];
  }
  private readonly size = 1 << Math.ceil(Math.log2(sampleRate * 6));
  private readonly rings = [new Float32Array(this.size), new Float32Array(this.size)];
  private written = 0;
  private frozen: Float32Array[] | null = null;
  private length = 0;
  private grains: { start: number; age: number }[] = [];
  private untilGrain = 0;
  private seed = 12345;
  private held = false;
  private pending = false;
  private random() {
    this.seed = (this.seed * 1103515245 + 12345) >>> 0;
    return this.seed / 4294967296;
  }
  private capture(grain: number) {
    // Enough audio for a grain read at four times speed from a drifted start.
    const take = Math.min(this.size - 1, this.written, Math.round(grain * 5));
    const mask = this.size - 1;
    this.frozen = this.rings.map((ring) => {
      const out = new Float32Array(Math.max(1, take));
      for (let i = 0; i < take; i++) out[i] = ring[(this.written - take + i) & mask];
      return out;
    });
    this.length = grain;
    this.grains = [];
    this.untilGrain = 0;
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>) {
    const src = inputs[0] ?? [];
    const dst = outputs[0];
    const frames = dst[0]?.length ?? 128;
    const hold = parameters.hold[0] >= 0.5;
    const grain = Math.max(32, Math.round(parameters.grain[0] * sampleRate));
    const ratio = parameters.ratio[0];
    const drift = parameters.drift[0];
    const mask = this.size - 1;
    // A hold that starts before enough audio has arrived waits for two grains of it.
    if (hold && !this.held) this.pending = true;
    if (!hold) this.pending = false;
    if (this.pending && this.written >= grain * 2) {
      this.capture(grain);
      this.pending = false;
    }
    this.held = hold;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < 2; c++) this.rings[c][this.written & mask] = src[c]?.[i] ?? src[0]?.[i] ?? 0;
      this.written++;
      if (!hold || !this.frozen || this.pending) {
        for (let c = 0; c < dst.length; c++) dst[c][i] = src[c]?.[i] ?? src[0]?.[i] ?? 0;
        continue;
      }
      const L = this.length;
      if (this.untilGrain <= 0) {
        this.grains = this.grains.filter((g) => g.age < L);
        this.grains.push({ start: this.random() * drift * L, age: 0 });
        this.untilGrain = L >> 1;
      }
      this.untilGrain--;
      const out = [0, 0];
      const n = this.frozen[0].length;
      for (const g of this.grains) {
        const w = Math.sin((Math.PI * g.age) / L) ** 2;
        // Fast grains wrap around a short capture.
        const pos = (g.start + g.age * ratio) % (n - 1);
        const j = Math.floor(pos);
        const f = pos - j;
        for (let c = 0; c < 2; c++) out[c] += (this.frozen[c][j] * (1 - f) + this.frozen[c][j + 1] * f) * w;
        g.age++;
      }
      for (let c = 0; c < dst.length; c++) dst[c][i] = out[Math.min(c, 1)];
    }
    return true;
  }
}

/**
 * Splits the input into wavecycles at rising zero crossings and replays the
 * newest cycle at a new rate, with its shape tilted and a crossfade between cycles.
 */
class CycleProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "ratio", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" },
      { name: "tilt", defaultValue: 0, minValue: -1, maxValue: 1, automationRate: "k-rate" },
      { name: "smooth", defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: "k-rate" },
    ];
  }
  private readonly max = 4096;
  private building = [new Float32Array(this.max), new Float32Array(this.max)];
  private built = 0;
  private ready: Float32Array[] | null = null;
  private current: Float32Array[] | null = null;
  private previous: Float32Array[] | null = null;
  private phase = 0;
  private last = 0;
  private read(cycle: Float32Array[], c: number, p: number, tilt: number) {
    const n = cycle[0].length;
    const q = tilt === 0 ? p : p ** 2 ** (tilt * 2);
    const x = q * (n - 1);
    const j = Math.floor(x);
    const f = x - j;
    const a = cycle[c][j];
    return a + ((cycle[c][Math.min(n - 1, j + 1)] ?? a) - a) * f;
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>) {
    const src = inputs[0] ?? [];
    const dst = outputs[0];
    const frames = dst[0]?.length ?? 128;
    const ratio = parameters.ratio[0];
    const tilt = parameters.tilt[0];
    const smooth = parameters.smooth[0];
    for (let i = 0; i < frames; i++) {
      const l = src[0]?.[i] ?? 0;
      const r = src[1]?.[i] ?? l;
      const mono = (l + r) / 2;
      if ((this.last <= 0 && mono > 0 && this.built >= 8) || this.built >= this.max) {
        this.ready = this.building.map((b) => b.slice(0, this.built));
        this.built = 0;
      }
      this.last = mono;
      this.building[0][this.built] = l;
      this.building[1][this.built] = r;
      this.built++;
      if (!this.current) {
        if (!this.ready) {
          for (let c = 0; c < dst.length; c++) dst[c][i] = 0;
          continue;
        }
        this.current = this.ready;
        this.phase = 0;
      }
      const n = this.current[0].length;
      const out = [0, 0];
      for (let c = 0; c < 2; c++) {
        let v = this.read(this.current, c, this.phase, tilt);
        // Fade from the end of the last cycle into the start of this one.
        if (this.previous && this.phase < smooth) {
          const w = smooth > 0 ? this.phase / smooth : 1;
          v = v * w + this.read(this.previous, c, Math.min(1, 1 - smooth + this.phase), tilt) * (1 - w);
        }
        out[c] = v;
      }
      this.phase += ratio / n;
      if (this.phase >= 1) {
        this.phase -= Math.floor(this.phase);
        this.previous = this.current;
        if (this.ready) this.current = this.ready;
      }
      for (let c = 0; c < dst.length; c++) dst[c][i] = out[Math.min(c, 1)];
    }
    return true;
  }
}

/**
 * Plays a neural amp model on the mono sum of its input and sends the result
 * to both channels. A model that can't be built passes silence.
 */
class NamProcessor extends AudioWorkletProcessor {
  private runner: NamRunner | null = null;
  private readonly x = new Float32Array(NAM_MAX_BLOCK);
  private readonly y = new Float32Array(NAM_MAX_BLOCK);
  constructor(options?: { processorOptions?: { architecture?: string; config?: unknown; weights?: Float32Array } }) {
    super();
    const o = options?.processorOptions;
    try {
      if (o?.architecture && o.weights) {
        this.runner = createNamRunner(o.architecture, o.config, o.weights);
        // Settles the model's history on silence, as for the first note.
        prewarm(this.runner, Math.min(sampleRate, 8192));
      }
    } catch {
      this.runner = null;
    }
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const src = inputs[0] ?? [];
    const dst = outputs[0];
    const frames = dst[0]?.length ?? 128;
    if (!this.runner) {
      for (const c of dst) c.fill(0);
      return true;
    }
    const { x, y } = this;
    for (let done = 0; done < frames; done += NAM_MAX_BLOCK) {
      const n = Math.min(NAM_MAX_BLOCK, frames - done);
      for (let i = 0; i < n; i++) {
        const l = src[0]?.[done + i] ?? 0;
        const r = src[1]?.[done + i] ?? l;
        x[i] = (l + r) / 2;
      }
      this.runner.process(x, y, n);
      for (const c of dst) for (let i = 0; i < n; i++) c[done + i] = Number.isFinite(y[i]) ? y[i] : 0;
    }
    return true;
  }
}

registerProcessor("audiotheca-studio-nam", NamProcessor);
registerProcessor("audiotheca-studio-freeze", FreezeProcessor);
registerProcessor("audiotheca-studio-cycles", CycleProcessor);
registerProcessor("audiotheca-studio-pitch", PitchProcessor);
registerProcessor("audiotheca-studio-formant", FormantProcessor);
registerProcessor("audiotheca-studio-reverse", ReverseProcessor);
