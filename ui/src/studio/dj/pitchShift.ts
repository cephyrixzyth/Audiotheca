/**
 * Real-time pitch shifting for key lock. Grains of the delayed input are read at
 * the pitch ratio and overlap-added with periodic Hann windows (50% overlap, so the
 * windows sum to one). Each new grain starts at the offset within a small search
 * range that best continues the grain before it (waveform-similarity overlap-add),
 * which keeps tonal material free of phasing. At a ratio of exactly 1 the output is
 * the input delayed by `latency` samples.
 */
export class PitchShifter {
  readonly latency: number;
  private readonly grain: number;
  private readonly hop: number;
  private readonly search: number;
  private readonly compare: number;
  private readonly mask: number;
  private readonly rings: Float32Array[];
  private readonly window: Float32Array;
  private written = 0;
  private untilGrain = 0;
  private grains: { read: number; age: number }[] = [];
  ratio = 1;

  /** Samples of delay at a sample rate. */
  static latencyFor(sampleRate: number) {
    return 2 * Math.round(sampleRate * 0.0125) + Math.round(sampleRate * 0.006) + 2;
  }

  constructor(sampleRate: number, readonly channels = 2) {
    this.grain = 2 * Math.round(sampleRate * 0.0125);
    this.hop = this.grain / 2;
    this.search = Math.round(sampleRate * 0.006);
    this.compare = Math.min(256, this.hop >> 1);
    this.latency = PitchShifter.latencyFor(sampleRate);
    let size = 1;
    while (size < 4 * (this.latency + this.search + this.grain)) size <<= 1;
    this.mask = size - 1;
    this.rings = Array.from({ length: channels }, () => new Float32Array(size));
    this.window = Float32Array.from({ length: this.grain }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.grain));
  }

  private at(channel: Float32Array, position: number) {
    const index = Math.floor(position);
    const fraction = position - index;
    const a = channel[index & this.mask];
    return fraction ? a + (channel[(index + 1) & this.mask] - a) * fraction : a;
  }

  private mono(position: number) {
    let sum = 0;
    for (const ring of this.rings) sum += ring[position & this.mask];
    return sum;
  }

  private startGrain() {
    // The newest input sample sits at written - 1.
    const nominal = this.written - 1 - this.latency;
    this.grains = this.grains.filter((grain) => grain.age < this.grain);
    // Continue the grain that is about to fade out.
    const previous = this.grains.reduce<{ read: number; age: number } | undefined>(
      (oldest, grain) => (!oldest || grain.age > oldest.age ? grain : oldest), undefined);
    let start = nominal;
    if (previous) {
      const natural = Math.round(previous.read);
      const offset = natural - nominal;
      if (Math.abs(this.ratio - 1) < 1e-6 && Math.abs(offset) <= this.search) start = natural;
      else {
        let best = -Infinity;
        for (let delta = -this.search; delta <= this.search; delta += 2) {
          let cross = 0;
          let energy = 1e-9;
          for (let k = 0; k < this.compare; k += 2) {
            const candidate = this.mono(nominal + delta + k);
            cross += candidate * this.mono(natural + k);
            energy += candidate * candidate;
          }
          const score = cross / Math.sqrt(energy);
          if (score > best) {
            best = score;
            start = nominal + delta;
          }
        }
      }
    }
    this.grains.push({ read: start, age: 0 });
  }

  /** Processes one block. `input` may be empty (silence); `output` receives the shifted audio. */
  process(input: readonly Float32Array[], output: Float32Array[]) {
    const frames = output[0]?.length ?? 0;
    const ratio = Math.min(2, Math.max(0.5, this.ratio));
    for (let i = 0; i < frames; i++) {
      const slot = this.written & this.mask;
      for (let c = 0; c < this.channels; c++) this.rings[c][slot] = input[c]?.[i] ?? input[0]?.[i] ?? 0;
      this.written++;
      if (this.untilGrain <= 0) {
        this.startGrain();
        this.untilGrain = this.hop;
      }
      this.untilGrain--;
      for (let c = 0; c < output.length; c++) {
        const ring = this.rings[Math.min(c, this.channels - 1)];
        let sum = 0;
        for (const grain of this.grains) if (grain.age < this.grain) sum += this.at(ring, grain.read) * this.window[grain.age];
        output[c][i] = sum;
      }
      for (const grain of this.grains) {
        grain.read += ratio;
        grain.age++;
      }
    }
  }
}
