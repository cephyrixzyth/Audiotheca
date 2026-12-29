import { describe, expect, it } from "vitest";
import {
  biquadDb,
  fitFilters,
  formatEqText,
  impulseResponse,
  logGrid,
  logSweep,
  parseEqText,
  parseMeasurementText,
  responseDb,
  safePreamp,
  smooth,
  targetDb,
  TARGET_PRESETS,
  filtersDb,
} from "./roomCorrection";

describe("biquads", () => {
  it("peaking filter hits its gain at the centre and is flat far away", () => {
    const f = { type: "peaking" as BiquadFilterType, frequency: 1000, gain: -6, q: 2 };
    expect(biquadDb(f, 1000)).toBeCloseTo(-6, 1);
    expect(Math.abs(biquadDb(f, 50))).toBeLessThan(0.1);
  });
  it("shelves reach their gain at the far end", () => {
    expect(biquadDb({ type: "lowshelf", frequency: 100, gain: 6, q: 0.7 }, 20)).toBeCloseTo(6, 0);
    expect(biquadDb({ type: "highshelf", frequency: 5000, gain: -4, q: 0.7 }, 18000)).toBeCloseTo(-4, 0);
  });
  it("safe preamp offsets the largest boost", () => {
    expect(safePreamp([{ type: "peaking", frequency: 60, gain: 4, q: 1 }])).toBeCloseTo(-4, 0);
    expect(safePreamp([{ type: "peaking", frequency: 60, gain: -4, q: 1 }])).toBe(-0);
  });
});

describe("measurement", () => {
  it("recovers a flat response from a recording that is just a delayed, quieter sweep", () => {
    const sampleRate = 16000;
    const sweep = logSweep({ sampleRate, seconds: 1, startHz: 20, endHz: 7900, level: 0.5 });
    const recorded = new Float32Array(sweep.length + 4000);
    for (let i = 0; i < sweep.length; i++) recorded[i + 300] = sweep[i] * 0.5;
    const ir = impulseResponse(sweep, recorded, sampleRate, 100);
    const freqs = logGrid(100, 6000, 6);
    const db = responseDb(ir, sampleRate, freqs);
    const mean = db.reduce((a, b) => a + b, 0) / db.length;
    expect(mean).toBeCloseTo(-6, 0);
    for (const v of db) expect(Math.abs(v - mean)).toBeLessThan(1);
  });
  it("smoothing flattens a narrow notch", () => {
    const freqs = logGrid(20, 20000, 48);
    const db = freqs.map((f) => (Math.abs(Math.log2(f / 1000)) < 0.02 ? -20 : 0));
    const out = smooth(freqs, db, 3);
    expect(Math.min(...out)).toBeGreaterThan(-3);
  });
});

describe("auto EQ", () => {
  it("cuts a room mode and leaves the rest alone", () => {
    const freqs = logGrid(20, 20000, 24);
    const mode = { type: "peaking" as BiquadFilterType, frequency: 55, gain: 9, q: 4 };
    const measured = freqs.map((f) => biquadDb(mode, f));
    const target = targetDb(TARGET_PRESETS.Flat, freqs);
    const filters = fitFilters(freqs, measured, target, { maxFilters: 4, maxHz: 300 });
    expect(filters.length).toBeGreaterThan(0);
    const main = filters.reduce((a, b) => (Math.abs(b.gain) > Math.abs(a.gain) ? b : a));
    expect(main.gain).toBeLessThan(-5);
    expect(main.frequency).toBeGreaterThan(45);
    expect(main.frequency).toBeLessThan(65);
    const after = measured.map((m, i) => m + filtersDb(filters, [freqs[i]])[0]);
    const peak = Math.max(...after.filter((_, i) => freqs[i] < 300).map(Math.abs));
    expect(peak).toBeLessThan(2.5);
  });
  it("only boosts dips by the allowed amount", () => {
    const freqs = logGrid(20, 20000, 24);
    const dip = { type: "peaking" as BiquadFilterType, frequency: 120, gain: -12, q: 3 };
    const measured = freqs.map((f) => biquadDb(dip, f));
    const filters = fitFilters(freqs, measured, freqs.map(() => 0), { maxBoostDb: 3, maxHz: 400 });
    for (const f of filters) expect(f.gain).toBeLessThanOrEqual(3);
  });
});

describe("text formats", () => {
  const apo = `Preamp: -6.2 dB
Filter 1: ON PK Fc 105 Hz Gain -2.1 dB Q 0.70
Filter 2: ON LSC Fc 105 Hz Gain 6.4 dB Q 0.70
Filter 3: OFF PK Fc 2000 Hz Gain 3 dB Q 1
Filter  4: ON  PK       Fc   44.30 Hz  Gain  -9.40 dB  Q  4.987
Channel: R
Filter 5: ON HSC Fc 10 kHz Gain -3 dB Q 0.7
Filter 6: ON PK Fc 300 Hz Gain 2 dB BW Oct 1.0
rubbish here`;
  it("reads Equalizer APO, AutoEq and REW lines", () => {
    const parsed = parseEqText(apo);
    expect(parsed.preampDb).toBeCloseTo(-6.2);
    expect(parsed.filters).toHaveLength(5);
    expect(parsed.filters[1].type).toBe("lowshelf");
    expect(parsed.filters[2].frequency).toBeCloseTo(44.3);
    expect(parsed.filters[3]).toMatchObject({ type: "highshelf", frequency: 10000, channel: "right" });
    expect(parsed.filters[4].q).toBeCloseTo(1.414, 2);
    expect(parsed.skipped).toEqual(["rubbish here"]);
  });
  it("writes what it reads", () => {
    const parsed = parseEqText(apo);
    const again = parseEqText(formatEqText({ filters: parsed.filters, preampDb: parsed.preampDb }));
    expect(again.filters.map((f) => [f.type, Math.round(f.frequency), f.channel])).toEqual(
      parsed.filters.map((f) => [f.type, Math.round(f.frequency), f.channel]),
    );
  });
  it("turns a GraphicEQ curve into filters", () => {
    const parsed = parseEqText("GraphicEQ: 20 6; 100 6; 200 0; 1000 0; 5000 0; 8000 -4; 20000 -4");
    expect(parsed.filters.length).toBeGreaterThan(0);
    const db = filtersDb(parsed.filters, [30, 1000, 15000]);
    expect(db[0]).toBeGreaterThan(3);
    expect(Math.abs(db[1])).toBeLessThan(1.5);
    expect(db[2]).toBeLessThan(-1.5);
    expect(parsed.preampDb).toBeLessThan(0);
  });
  it("reads measurement and calibration files", () => {
    const points = parseMeasurementText(`"Sens Factor =-1.378dB, SERNO: 7000000"\n* Measurement\n20.0 -2.1 10\n1000,0.0\n20000;\t1.5\n`);
    expect(points).toEqual([[20, -2.1], [1000, 0], [20000, 1.5]]);
  });
});
