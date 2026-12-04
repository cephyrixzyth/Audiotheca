import { describe, expect, it } from "vitest";
import { makeLoopbackProbe, measureLoopback } from "./loopback";

describe("converter loopback diagnostics", () => {
  it.each([16000, 48000, 96000])("identifies delay, gain and polarity at %d Hz", (rate) => {
    const signal = makeLoopbackProbe(rate);
    const delay = Math.round(rate * 0.0186) + 1;
    const captured = new Float32Array(signal.length + delay);
    for (let i = 0; i < signal.length; i++) {
      captured[i + delay] = -0.65 * signal[i] + Math.sin(i * 0.29) * 0.0005;
    }
    const measured = measureLoopback(captured, rate);
    expect(measured?.offsetSamples).toBe(delay);
    expect(measured?.offsetMs).toBeCloseTo(delay / rate * 1000);
    expect(measured?.gainDb).toBeCloseTo(20 * Math.log10(0.65), 1);
    expect(measured?.correlation).toBeGreaterThan(0.98);
    expect(measured?.polarity).toBe("inverted");
    expect(measured?.clippedSamples).toBe(0);
    expect(Math.max(...signal)).toBeLessThan(0.04);
  });

  it("rejects silence and an unrelated tone", () => {
    const rate = 48000;
    const silent = new Float32Array(rate);
    expect(measureLoopback(silent, rate)).toBeNull();
    const unrelated = Float32Array.from(silent, (_, frame) => Math.sin(frame * 0.1) * 0.2);
    expect(measureLoopback(unrelated, rate)).toBeNull();
  });
});
