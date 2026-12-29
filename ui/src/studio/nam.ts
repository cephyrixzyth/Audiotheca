/**
 * Neural amp model player for .nam files (WaveNet and LSTM captures of amps,
 * pedals and cabinets). It is plain TypeScript with no dependencies, so it can run
 * on the main thread, in a worker or inside an AudioWorklet. Models are mono:
 * one sample in, one sample out, at the rate they were trained at.
 *
 * Supported: WaveNet layer arrays (plain or gated, any kernel sizes and dilations,
 * bottleneck, inactive 1x1, per-layer heads) and stacked LSTMs; a slimmable
 * container plays its largest model. Not supported, and refused with a reason:
 * FiLM conditioning, a conditioning network, a post-stack head, grouped
 * convolutions, blended gating and head 1x1 layers.
 */

export type AmpModel = {
  id: string;
  name: string;
  architecture: "WaveNet" | "LSTM";
  /** The model's own config, as in the file. */
  config: unknown;
  /** Little-endian float32 weights, base64. */
  weights: string;
  sampleRate: number;
  /** Loudness of the model's output on the standard test signal, dBFS. */
  loudness?: number;
  /** What it captures (amp, pedal, cab, ...), from the file. */
  gear?: string;
};

/** Amp models one project can hold. */
export const MAX_AMP_MODELS = 32;
/** Largest model file Studio keeps in a project (about 4 million weights). */
export const MAX_AMP_MODEL_WEIGHTS = 4_000_000;
/** Output level the model is matched to when "Level match" is on. */
export const AMP_MODEL_TARGET_DB = -18;

export class NamError extends Error {}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** Reads a .nam file into a model Studio can keep in a project. Throws NamError with a readable reason. */
export function parseNamFile(text: string, id: string, fallbackName: string): AmpModel {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new NamError("This file is not a neural amp model (.nam) file.");
  }
  return fromJson(data, id, fallbackName, 0);
}

function fromJson(data: unknown, id: string, fallbackName: string, depth: number): AmpModel {
  if (!isObj(data)) throw new NamError("This file is not a neural amp model (.nam) file.");
  const meta = isObj(data.metadata) ? data.metadata : {};
  const arch = data.architecture;
  if (arch === "SlimmableContainer" && depth < 3) {
    const subs = isObj(data.config) && Array.isArray(data.config.submodels) ? data.config.submodels : [];
    const last = subs[subs.length - 1];
    if (!isObj(last) || !isObj(last.model)) throw new NamError("This model container holds no models.");
    const inner = fromJson(last.model, id, fallbackName, depth + 1);
    return { ...inner, name: typeof meta.name === "string" && meta.name.trim() ? meta.name.trim().slice(0, 120) : inner.name };
  }
  if (arch !== "WaveNet" && arch !== "LSTM") throw new NamError(`Studio can't play "${String(arch)}" models yet. WaveNet and LSTM models work.`);
  if (!Array.isArray(data.weights)) throw new NamError("The model file has no weights.");
  if (data.weights.length > MAX_AMP_MODEL_WEIGHTS) throw new NamError("This model is too large to play in the browser.");
  const w = new Float32Array(data.weights.length);
  for (let i = 0; i < w.length; i++) {
    const v = data.weights[i];
    if (typeof v !== "number" || !Number.isFinite(v)) throw new NamError("The model file has a broken weight.");
    w[i] = v;
  }
  const rate = typeof data.sample_rate === "number" && data.sample_rate > 0 ? data.sample_rate : 48000;
  const model: AmpModel = {
    id,
    name: (typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : fallbackName).slice(0, 120),
    architecture: arch,
    config: data.config,
    weights: encodeWeights(w),
    sampleRate: rate,
    ...(typeof meta.loudness === "number" && Number.isFinite(meta.loudness) ? { loudness: meta.loudness } : {}),
    ...(typeof meta.gear_type === "string" ? { gear: meta.gear_type.slice(0, 40) } : {}),
  };
  // Builds it once so an unsupported or broken model is refused when it is loaded, not when it plays.
  createNamRunner(model.architecture, model.config, w);
  return model;
}

export function encodeWeights(w: Float32Array): string {
  const bytes = new Uint8Array(w.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < w.length; i++) view.setFloat32(i * 4, w[i], true);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function decodeWeights(b64: string): Float32Array {
  const s = atob(b64);
  if (s.length % 4) throw new NamError("The model's weights are damaged.");
  const view = new DataView(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) view.setUint8(i, s.charCodeAt(i));
  const w = new Float32Array(s.length / 4);
  for (let i = 0; i < w.length; i++) w[i] = view.getFloat32(i * 4, true);
  return w;
}

const decoded = new WeakMap<AmpModel, Float32Array>();
/** The model's weights, decoded once per model object. */
export function ampModelWeights(m: AmpModel): Float32Array {
  let w = decoded.get(m);
  if (!w) {
    w = decodeWeights(m.weights);
    decoded.set(m, w);
  }
  return w;
}

/** Gain that brings the model's output to the target level, when the file says how loud it is. */
export function levelMatchGain(m: Pick<AmpModel, "loudness">): number {
  return m.loudness === undefined ? 1 : Math.min(10 ** (24 / 20), 10 ** ((AMP_MODEL_TARGET_DB - m.loudness) / 20));
}

export interface NamRunner {
  /** Processes `n` samples (n ≤ MAX_BLOCK). Input and output may not be the same array. */
  process(input: Float32Array, output: Float32Array, n: number): void;
  reset(): void;
  /** Multiply-adds per sample, roughly: how hard the model is to run live. */
  readonly cost: number;
}

export const NAM_MAX_BLOCK = 512;

// ---------------------------------------------------------------- activations

type Act = (v: number) => number;

/** The rational tanh amp model players use: within 0.0005 of the exact curve and several times faster. */
export function fastTanh(x: number): number {
  const ax = Math.abs(x);
  const x2 = x * x;
  return (x * (2.45550750702956 + 2.45550750702956 * ax + (0.893229853513558 + 0.821226666969744 * ax) * x2)) / (2.44506634652299 + (2.44506634652299 + x2) * Math.abs(x + 0.814642734961073 * x * ax));
}

function activation(spec: unknown): Act {
  const name = typeof spec === "string" ? spec : isObj(spec) && typeof spec.type === "string" ? spec.type : "";
  const o = isObj(spec) ? spec : {};
  const num = (k: string, d: number) => (typeof o[k] === "number" ? (o[k] as number) : d);
  switch (name) {
    case "Tanh":
    case "Fasttanh":
      return fastTanh;
    case "Hardtanh":
      return (v) => (v < -1 ? -1 : v > 1 ? 1 : v);
    case "ReLU":
      return (v) => (v < 0 ? 0 : v);
    case "LeakyReLU": {
      const s = num("negative_slope", 0.01);
      return (v) => (v < 0 ? v * s : v);
    }
    case "Sigmoid":
      return (v) => 1 / (1 + Math.exp(-v));
    case "SiLU":
      return (v) => v / (1 + Math.exp(-v));
    case "Hardswish":
      return (v) => (v <= -3 ? 0 : v >= 3 ? v : (v * (v + 3)) / 6);
    case "Softsign":
      return (v) => v / (1 + Math.abs(v));
    case "LeakyHardtanh": {
      const lo = num("min_val", -1),
        hi = num("max_val", 1),
        sl = num("min_slope", 0.01),
        sh = num("max_slope", 0.01);
      return (v) => (v < lo ? lo + sl * (v - lo) : v > hi ? hi + sh * (v - hi) : v);
    }
    default:
      throw new NamError(`This model uses the "${name || "unknown"}" activation, which Studio can't play yet.`);
  }
}

// ---------------------------------------------------------------- weights reader

class Reader {
  i = 0;
  constructor(readonly w: Float32Array) {}
  take(n: number): Float32Array {
    if (this.i + n > this.w.length) throw new NamError("The model has fewer weights than its layout needs.");
    const out = this.w.slice(this.i, this.i + n);
    this.i += n;
    return out;
  }
  one(): number {
    return this.take(1)[0];
  }
}

// ---------------------------------------------------------------- convolutions

/**
 * Causal dilated convolution with its own input history. Every buffer is frame-major:
 * frame t, channel c is at [t * channels + c], so each output is a run of short dot products.
 */
class Conv {
  /** w[(tap * out + o) * in + j] */
  readonly w: Float32Array;
  readonly b: Float32Array;
  private readonly hist: Float32Array;
  private readonly mask: number;
  private pos = 0;
  private readonly bases: Int32Array;
  readonly out: Float32Array;
  constructor(readonly cin: number, readonly cout: number, readonly k: number, readonly d: number, bias: boolean, r: Reader) {
    this.w = new Float32Array(k * cout * cin);
    // File order: out, in, tap.
    for (let o = 0; o < cout; o++) for (let j = 0; j < cin; j++) for (let t = 0; t < k; t++) this.w[(t * cout + o) * cin + j] = r.one();
    this.b = bias ? r.take(cout) : new Float32Array(cout);
    let size = 1;
    while (size < (k - 1) * d + NAM_MAX_BLOCK) size *= 2;
    this.mask = size - 1;
    this.hist = new Float32Array(k > 1 ? cin * size : 0);
    this.out = new Float32Array(cout * NAM_MAX_BLOCK);
    this.bases = new Int32Array(k);
  }
  get macs() {
    return this.k * this.cout * this.cin;
  }
  reset() {
    this.hist.fill(0);
    this.pos = 0;
  }
  /** x is [n][cin]. Writes [n][cout] into this.out; `add` adds to what is there instead. */
  run(x: Float32Array, n: number, add = false) {
    const { cin, cout, k, d, w, b, out, hist, mask } = this;
    const p0 = this.pos;
    if (k > 1) {
      for (let t = 0; t < n; t++) {
        const h = ((p0 + t) & mask) * cin;
        const s = t * cin;
        for (let j = 0; j < cin; j++) hist[h + j] = x[s + j];
      }
      this.pos = (p0 + n) & mask;
    }
    const src = k > 1 ? hist : x;
    const bases = this.bases;
    for (let t = 0; t < n; t++) {
      for (let tap = 0; tap < k; tap++) bases[tap] = k > 1 ? ((p0 + t - d * (k - 1 - tap)) & mask) * cin : t * cin;
      const ob = t * cout;
      let o = 0;
      for (; o + 8 <= cout; o += 8) {
        let a0 = b[o],
          a1 = b[o + 1],
          a2 = b[o + 2],
          a3 = b[o + 3],
          a4 = b[o + 4],
          a5 = b[o + 5],
          a6 = b[o + 6],
          a7 = b[o + 7];
        for (let tap = 0; tap < k; tap++) {
          const base = bases[tap];
          const w0 = (tap * cout + o) * cin;
          for (let j = 0; j < cin; j++) {
            const v = src[base + j];
            const q = w0 + j;
            a0 += w[q] * v;
            a1 += w[q + cin] * v;
            a2 += w[q + 2 * cin] * v;
            a3 += w[q + 3 * cin] * v;
            a4 += w[q + 4 * cin] * v;
            a5 += w[q + 5 * cin] * v;
            a6 += w[q + 6 * cin] * v;
            a7 += w[q + 7 * cin] * v;
          }
        }
        const q = ob + o;
        if (add) {
          out[q] += a0;
          out[q + 1] += a1;
          out[q + 2] += a2;
          out[q + 3] += a3;
          out[q + 4] += a4;
          out[q + 5] += a5;
          out[q + 6] += a6;
          out[q + 7] += a7;
        } else {
          out[q] = a0;
          out[q + 1] = a1;
          out[q + 2] = a2;
          out[q + 3] = a3;
          out[q + 4] = a4;
          out[q + 5] = a5;
          out[q + 6] = a6;
          out[q + 7] = a7;
        }
      }
      for (; o + 4 <= cout; o += 4) {
        let a0 = b[o],
          a1 = b[o + 1],
          a2 = b[o + 2],
          a3 = b[o + 3];
        for (let tap = 0; tap < k; tap++) {
          const base = bases[tap];
          const w0 = (tap * cout + o) * cin,
            w1 = w0 + cin,
            w2 = w1 + cin,
            w3 = w2 + cin;
          for (let j = 0; j < cin; j++) {
            const v = src[base + j];
            a0 += w[w0 + j] * v;
            a1 += w[w1 + j] * v;
            a2 += w[w2 + j] * v;
            a3 += w[w3 + j] * v;
          }
        }
        if (add) {
          out[ob + o] += a0;
          out[ob + o + 1] += a1;
          out[ob + o + 2] += a2;
          out[ob + o + 3] += a3;
        } else {
          out[ob + o] = a0;
          out[ob + o + 1] = a1;
          out[ob + o + 2] = a2;
          out[ob + o + 3] = a3;
        }
      }
      for (; o < cout; o++) {
        let a = b[o];
        for (let tap = 0; tap < k; tap++) {
          const base = bases[tap];
          const w0 = (tap * cout + o) * cin;
          for (let j = 0; j < cin; j++) a += w[w0 + j] * src[base + j];
        }
        if (add) out[ob + o] += a;
        else out[ob + o] = a;
      }
    }
  }
}

// ---------------------------------------------------------------- WaveNet

type LayerSpec = { cin: number; cond: number; channels: number; bottleneck: number; k: number[]; dil: number[]; act: unknown[]; gated: boolean[]; secondary: unknown[]; mix1x1: boolean; headSize: number; headK: number; headD: number; headBias: boolean };

function layerArraySpec(c: Json, i: number): LayerSpec {
  const int = (v: unknown, what: string) => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 1024) throw new NamError(`Layer array ${i + 1}: ${what} is missing or out of range.`);
    return v;
  };
  for (const key of Object.keys(c)) {
    if (key.endsWith("_film") && isObj(c[key]) && (c[key] as Json).active !== false) throw new NamError("This model uses FiLM conditioning, which Studio can't play yet.");
  }
  if (isObj(c.head1x1) && c.head1x1.active) throw new NamError("This model uses head 1x1 layers, which Studio can't play yet.");
  if ((c.groups_input ?? 1) !== 1 || (c.groups_input_mixin ?? 1) !== 1 || (isObj(c.layer1x1) && (c.layer1x1.groups ?? 1) !== 1)) throw new NamError("This model uses grouped convolutions, which Studio can't play yet.");
  if (!Array.isArray(c.dilations) || !c.dilations.length) throw new NamError(`Layer array ${i + 1} has no layers.`);
  const dil = c.dilations.map((d) => int(d, "a dilation"));
  const n = dil.length;
  const per = <T>(v: unknown, what: string, check: (x: unknown) => T): T[] => {
    if (Array.isArray(v)) {
      if (v.length !== n) throw new NamError(`Layer array ${i + 1}: ${what} doesn't match the number of layers.`);
      return v.map(check);
    }
    return Array.from({ length: n }, () => check(v));
  };
  const k = c.kernel_sizes !== undefined ? per(c.kernel_sizes, "kernel sizes", (x) => int(x, "a kernel size")) : per(c.kernel_size, "kernel size", (x) => int(x, "the kernel size"));
  const act = per(c.activation, "activations", (x) => x);
  let gated: boolean[];
  if (c.gating_mode !== undefined) {
    gated = per(c.gating_mode, "gating modes", (x) => {
      if (x === "gated") return true;
      if (x === "none") return false;
      throw new NamError(`This model uses "${String(x)}" gating, which Studio can't play yet.`);
    });
  } else gated = per(c.gated ?? false, "gating", (x) => x === true);
  const secondary = per(c.secondary_activation ?? "Sigmoid", "secondary activations", (x) => x);
  const channels = int(c.channels, "channels");
  const bottleneck = c.bottleneck === undefined ? channels : int(c.bottleneck, "bottleneck");
  const mix1x1 = isObj(c.layer1x1) ? c.layer1x1.active !== false : true;
  if (!mix1x1 && bottleneck !== channels) throw new NamError(`Layer array ${i + 1}: an inactive 1x1 needs bottleneck equal to channels.`);
  let headSize: number,
    headK = 1,
    headD = 1,
    headBias: boolean;
  if (isObj(c.head)) {
    headSize = int(c.head.out_channels, "head size");
    headK = int(c.head.kernel_size, "head kernel size");
    headD = c.head.head_dilation === undefined ? 1 : int(c.head.head_dilation, "head dilation");
    headBias = c.head.bias === true;
  } else {
    headSize = int(c.head_size, "head size");
    headBias = c.head_bias === true;
  }
  return { cin: int(c.input_size, "input size"), cond: int(c.condition_size, "condition size"), channels, bottleneck, k, dil, act, gated, secondary, mix1x1, headSize, headK, headD, headBias };
}

class Layer {
  readonly conv: Conv;
  readonly mixin: Conv;
  readonly l1x1: Conv | null;
  readonly act: Act;
  readonly sec: Act | null;
  /** The activated output, [n][bottleneck]: the skip into the head and the 1x1's input. */
  readonly h: Float32Array;
  readonly next: Float32Array;
  constructor(readonly channels: number, readonly bottleneck: number, cond: number, k: number, d: number, act: unknown, gated: boolean, sec: unknown, mix1x1: boolean, r: Reader) {
    const zc = gated ? 2 * bottleneck : bottleneck;
    this.conv = new Conv(channels, zc, k, d, true, r);
    this.mixin = new Conv(cond, zc, 1, 1, false, r);
    this.l1x1 = mix1x1 ? new Conv(bottleneck, channels, 1, 1, true, r) : null;
    this.act = activation(act);
    this.sec = gated ? activation(sec) : null;
    this.h = new Float32Array(bottleneck * NAM_MAX_BLOCK);
    this.next = new Float32Array(channels * NAM_MAX_BLOCK);
  }
  get macs() {
    return this.conv.macs + this.mixin.macs + (this.l1x1?.macs ?? 0);
  }
  reset() {
    this.conv.reset();
  }
  /** x: [n][channels]; cond: [n][cond]. */
  run(x: Float32Array, cond: Float32Array, n: number) {
    const B = this.bottleneck;
    const C = this.channels;
    this.conv.run(x, n);
    this.mixin.run(cond, n);
    const a = this.conv.out,
      m = this.mixin.out,
      h = this.h,
      act = this.act,
      sec = this.sec;
    if (sec) {
      // Gated: the first half through the activation, times the second half through the gate.
      const zc = 2 * B;
      for (let t = 0; t < n; t++) {
        const zb = t * zc,
          hb = t * B;
        for (let r = 0; r < B; r++) h[hb + r] = act(a[zb + r] + m[zb + r]) * sec(a[zb + B + r] + m[zb + B + r]);
      }
    } else {
      const total = n * B;
      for (let i = 0; i < total; i++) h[i] = act(a[i] + m[i]);
    }
    const next = this.next;
    const total = n * C;
    if (this.l1x1) {
      this.l1x1.run(h, n);
      const l = this.l1x1.out;
      for (let i = 0; i < total; i++) next[i] = x[i] + l[i];
    } else {
      for (let i = 0; i < total; i++) next[i] = x[i];
    }
  }
}

class LayerArray {
  readonly rechannel: Conv;
  readonly layers: Layer[];
  readonly head: Conv;
  readonly heads: Float32Array;
  constructor(readonly spec: LayerSpec, r: Reader) {
    this.rechannel = new Conv(spec.cin, spec.channels, 1, 1, false, r);
    this.layers = spec.dil.map((d, i) => new Layer(spec.channels, spec.bottleneck, spec.cond, spec.k[i], d, spec.act[i], spec.gated[i], spec.secondary[i], spec.mix1x1, r));
    this.head = new Conv(spec.bottleneck, spec.headSize, spec.headK, spec.headD, spec.headBias, r);
    this.heads = new Float32Array(spec.bottleneck * NAM_MAX_BLOCK);
  }
  get macs() {
    return this.rechannel.macs + this.head.macs + this.layers.reduce((a, l) => a + l.macs, 0);
  }
  reset() {
    for (const l of this.layers) l.reset();
    this.head.reset();
  }
  /** Returns this array's layer outputs; its head output is this.head.out. */
  run(x: Float32Array, cond: Float32Array, headIn: Float32Array | null, n: number): Float32Array {
    const total = n * this.spec.bottleneck;
    const heads = this.heads;
    if (headIn) for (let i = 0; i < total; i++) heads[i] = headIn[i];
    else heads.fill(0, 0, total);
    this.rechannel.run(x, n);
    let cur = this.rechannel.out;
    for (const l of this.layers) {
      l.run(cur, cond, n);
      const h = l.h;
      for (let i = 0; i < total; i++) heads[i] += h[i];
      cur = l.next;
    }
    this.head.run(heads, n);
    return cur;
  }
}

class WaveNet implements NamRunner {
  readonly arrays: LayerArray[];
  readonly headScale: number;
  readonly cost: number;
  private readonly cond = new Float32Array(NAM_MAX_BLOCK);
  constructor(config: unknown, w: Float32Array) {
    if (!isObj(config) || !Array.isArray(config.layers) || !config.layers.length) throw new NamError("The model's layout is missing.");
    if (config.condition_dsp !== undefined && config.condition_dsp !== null) throw new NamError("This model uses a conditioning network, which Studio can't play yet.");
    if (config.head !== undefined && config.head !== null) throw new NamError("This model uses a post-stack head, which Studio can't play yet.");
    if ((config.in_channels ?? 1) !== 1) throw new NamError("Studio plays mono models only.");
    const specs = config.layers.map((c, i) => {
      if (!isObj(c)) throw new NamError(`Layer array ${i + 1} is broken.`);
      return layerArraySpec(c, i);
    });
    specs.forEach((s, i) => {
      if (s.cond !== 1) throw new NamError("Studio plays models conditioned on the input only.");
      if (i === 0 && s.cin !== 1) throw new NamError("The first layer array must take the mono input.");
      if (i > 0 && s.cin !== specs[i - 1].channels) throw new NamError(`Layer array ${i + 1} doesn't fit the one before it.`);
      if (i > 0 && specs[i - 1].headSize !== s.bottleneck) throw new NamError(`Layer array ${i + 1}'s head doesn't fit the one before it.`);
    });
    if (specs[specs.length - 1].headSize !== 1) throw new NamError("Studio plays mono models only.");
    const r = new Reader(w);
    this.arrays = specs.map((s) => new LayerArray(s, r));
    this.headScale = r.one();
    if (r.i !== w.length) throw new NamError("The model has more weights than its layout needs.");
    this.cost = this.arrays.reduce((a, x) => a + x.macs, 0);
  }
  reset() {
    for (const a of this.arrays) a.reset();
  }
  process(input: Float32Array, output: Float32Array, n: number) {
    const cond = this.cond;
    for (let t = 0; t < n; t++) cond[t] = input[t];
    let x: Float32Array = cond;
    let headIn: Float32Array | null = null;
    for (const a of this.arrays) {
      x = a.run(x, cond, headIn, n);
      headIn = a.head.out;
    }
    const out = this.arrays[this.arrays.length - 1].head.out;
    const s = this.headScale;
    for (let t = 0; t < n; t++) output[t] = s * out[t];
  }
}

// ---------------------------------------------------------------- LSTM

class Lstm implements NamRunner {
  private readonly cells: { inSize: number; w: Float32Array; b: Float32Array; h0: Float32Array; c0: Float32Array; xh: Float32Array; c: Float32Array; g: Float32Array }[] = [];
  private readonly headW: Float32Array;
  private readonly headB: number;
  readonly cost: number;
  constructor(config: unknown, w: Float32Array) {
    if (!isObj(config)) throw new NamError("The model's layout is missing.");
    const int = (v: unknown, what: string) => {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 1024) throw new NamError(`The model's ${what} is missing or out of range.`);
      return v;
    };
    const H = int(config.hidden_size, "hidden size");
    const layers = int(config.num_layers, "layer count");
    if (int(config.input_size ?? 1, "input size") !== 1) throw new NamError("Studio plays mono models only.");
    const r = new Reader(w);
    for (let l = 0; l < layers; l++) {
      const inSize = l === 0 ? 1 : H;
      const cols = inSize + H;
      const wm = r.take(4 * H * cols);
      const b = r.take(4 * H);
      const h0 = r.take(H);
      const c0 = r.take(H);
      this.cells.push({ inSize, w: wm, b, h0, c0, xh: new Float32Array(cols), c: new Float32Array(H), g: new Float32Array(4 * H) });
    }
    this.headW = r.take(H);
    this.headB = r.one();
    if (r.i !== w.length) throw new NamError("The model has more weights than its layout needs.");
    this.cost = this.cells.reduce((a, c) => a + c.w.length, 0) + H;
    this.reset();
  }
  reset() {
    for (const c of this.cells) {
      c.xh.fill(0);
      c.xh.set(c.h0, c.inSize);
      c.c.set(c.c0);
    }
  }
  process(input: Float32Array, output: Float32Array, n: number) {
    const sig = (v: number) => 1 / (1 + Math.exp(-v));
    const cells = this.cells;
    for (let t = 0; t < n; t++) {
      let prev: Float32Array | null = null;
      let prevOff = 0;
      for (const cell of cells) {
        const { xh, w, b, g, c, inSize } = cell;
        const H = c.length;
        if (prev) for (let i = 0; i < inSize; i++) xh[i] = prev[prevOff + i];
        else xh[0] = input[t];
        const cols = xh.length;
        for (let r = 0; r < 4 * H; r++) {
          let acc = b[r];
          const base = r * cols;
          for (let j = 0; j < cols; j++) acc += w[base + j] * xh[j];
          g[r] = acc;
        }
        for (let i = 0; i < H; i++) c[i] = sig(g[H + i]) * c[i] + sig(g[i]) * Math.tanh(g[2 * H + i]);
        for (let i = 0; i < H; i++) xh[inSize + i] = sig(g[3 * H + i]) * Math.tanh(c[i]);
        prev = xh;
        prevOff = inSize;
      }
      const last = cells[cells.length - 1];
      let y = this.headB;
      for (let i = 0; i < this.headW.length; i++) y += this.headW[i] * last.xh[last.inSize + i];
      output[t] = y;
    }
  }
}

/** Builds a player for a model. Throws NamError when the model can't be played. */
export function createNamRunner(architecture: string, config: unknown, weights: Float32Array): NamRunner {
  if (architecture === "WaveNet") return new WaveNet(config, weights);
  if (architecture === "LSTM") return new Lstm(config, weights);
  throw new NamError(`Studio can't play "${architecture}" models yet.`);
}

/** Feeds silence through the model so its history settles, as amp model players do before the first note. */
export function prewarm(r: NamRunner, samples: number) {
  const zero = new Float32Array(NAM_MAX_BLOCK);
  const out = new Float32Array(NAM_MAX_BLOCK);
  for (let done = 0; done < samples; done += NAM_MAX_BLOCK) r.process(zero, out, Math.min(NAM_MAX_BLOCK, samples - done));
}

/** Plays a whole mono signal through a model (offline). */
export function runNam(r: NamRunner, input: Float32Array): Float32Array {
  const out = new Float32Array(input.length);
  const blockIn = new Float32Array(NAM_MAX_BLOCK);
  const blockOut = new Float32Array(NAM_MAX_BLOCK);
  for (let i = 0; i < input.length; i += NAM_MAX_BLOCK) {
    const n = Math.min(NAM_MAX_BLOCK, input.length - i);
    blockIn.set(input.subarray(i, i + n));
    r.process(blockIn, blockOut, n);
    out.set(blockOut.subarray(0, n), i);
  }
  return out;
}

/** How heavy a model is to play live, from its multiply-adds per sample at its own rate. */
export function ampModelWeight(cost: number): "light" | "medium" | "heavy" {
  return cost < 3000 ? "light" : cost < 9000 ? "medium" : "heavy";
}
