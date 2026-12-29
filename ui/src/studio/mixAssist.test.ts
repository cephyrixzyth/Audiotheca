import { describe, expect, it } from "vitest";
import { balanceFaders, duckInsert, findMasking, riderPoints, unmaskEq } from "./mixAssist";
import { thirdOctaves, correlation } from "../components/studio/AnalyserPanel";

const rate = 8000;
const tone = (seconds: number, amp: (t: number) => number) => {
  const d = new Float32Array(rate * seconds);
  for (let i = 0; i < d.length; i++) d[i] = amp(i / rate) * Math.sin((2 * Math.PI * 440 * i) / rate);
  return d;
};

describe("mix helpers", () => {
  it("balances tracks to equal loudness and lifts the lead", () => {
    const f = balanceFaders([
      { id: "a", lufs: -14, volume: 1 },
      { id: "b", lufs: -26, volume: 1 },
      { id: "v", lufs: -20, volume: 0.5 },
      { id: "silent", lufs: -Infinity, volume: 1 },
    ], "v", 3);
    const at = (id: string, lufs: number, vol: number) => lufs + 20 * Math.log10(f.get(id)! / vol);
    expect(at("a", -14, 1)).toBeCloseTo(at("b", -26, 1), 5);
    expect(at("v", -20, 0.5) - at("a", -14, 1)).toBeCloseTo(3, 5);
    expect(f.has("silent")).toBe(false);
    for (const v of f.values()) expect(v).toBeLessThanOrEqual(2);
  });

  it("rides a track that jumps in level back toward its middle", () => {
    const quietLoud = tone(8, (t) => (t < 4 ? 0.05 : 0.5));
    const pts = riderPoints([quietLoud, quietLoud], rate, 1, 10, 6);
    expect(pts.length).toBeGreaterThan(2);
    expect(pts[0].time).toBeGreaterThanOrEqual(10);
    const early = pts.filter((p) => p.time < 13).map((p) => p.value);
    const late = pts.filter((p) => p.time > 16).map((p) => p.value);
    expect(Math.max(...early)).toBeGreaterThan(1);
    expect(Math.min(...late)).toBeLessThan(1);
    for (const p of pts) expect(p.value).toBeLessThanOrEqual(2);
  });

  it("spots two tracks crowding the same band and cuts the quieter", () => {
    const bands = new Map([
      ["bass", [0, -2, -1, -30, -40, -50, -60, -60, -60, -60]],
      ["keys", [-40, -30, -3, -6, -8, -20, -30, -40, -50, -60]],
    ]);
    const m = findMasking(bands);
    expect(m[0]).toMatchObject({ label: "125", louder: "bass", quieter: "keys" });
    const eq = unmaskEq("e", m[0]);
    expect(eq.params.midGain).toBeLessThan(0);
    expect(eq.params.midFreq).toBe(150);
    expect(duckInsert("d", "voice").sidechain).toBe("voice");
  });

  it("measures correlation and third-octave bands", () => {
    const a = tone(1, () => 1);
    expect(correlation(a, a)).toBeCloseTo(1);
    expect(correlation(a, a.map((x) => -x))).toBeCloseTo(-1);
    const bins = new Float32Array(1024).fill(-100);
    bins[Math.round((1000 / 24000) * 1024)] = 0;
    const bands = thirdOctaves(bins, 48000);
    expect(bands.indexOf(Math.max(...bands))).toBe(16);
  });
});
