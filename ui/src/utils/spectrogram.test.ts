import { describe, expect, it } from "vitest";
import { computeSpectrogram, fft, formatHz, logFrequencies, loudestPoint, mono } from "./spectrogram";

describe("spectrogram", () => {
  it("transforms a cosine into its bin", () => {
    const n = 64;
    const re = Float32Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * 5 * i) / n));
    const im = new Float32Array(n);
    fft(re, im);
    const magnitude = Array.from(re, (r, i) => Math.hypot(r, im[i]));
    expect(magnitude[5]).toBeCloseTo(n / 2, 3);
    expect(magnitude[6]).toBeLessThan(1e-3);
  });

  it("spaces rows on a log scale up to Nyquist", () => {
    const f = logFrequencies(4, 48000, 30);
    expect(f[0]).toBeGreaterThan(30);
    expect(f[3]).toBeLessThan(24000);
    expect(f[2] / f[1]).toBeCloseTo(f[1] / f[0], 6);
  });

  it("finds a tone where it is and when it starts", () => {
    const rate = 16000;
    const samples = new Float32Array(rate);
    for (let i = rate / 2; i < rate; i++) samples[i] = Math.sin((2 * Math.PI * 1000 * i) / rate);
    const s = computeSpectrogram(samples, rate, { columns: 40, rows: 64, fftSize: 1024 });
    const loud = loudestPoint(s);
    expect(loud.frequency).toBeGreaterThan(850);
    expect(loud.frequency).toBeLessThan(1180);
    expect(loud.seconds).toBeGreaterThan(0.5);
    expect(s.peak - s.floor).toBe(90);
  });

  it("mixes to mono and formats frequencies", () => {
    expect(Array.from(mono([Float32Array.from([1, 0]), Float32Array.from([0, 1])]))).toEqual([0.5, 0.5]);
    expect(formatHz(440)).toBe("440 Hz");
    expect(formatHz(2500)).toBe("2.5 kHz");
    expect(formatHz(16000)).toBe("16 kHz");
  });
});
