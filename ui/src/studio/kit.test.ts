import { describe, expect, it } from "vitest";
import { KIT_FORMATS, buildKit, convert, detectOnsets, equalSlices, gridSlices, padLabel, readSmpl, safeName, sfzText, snapToZero, withSmpl } from "./kit";
import type { KitPad } from "./kit";
import { encodeWav } from "./encode";

const RATE = 8000;
/** Four clicks with decaying tails, half a second apart. */
function clicks() {
  const d = new Float32Array(RATE * 2);
  for (const at of [0, 0.5, 1, 1.5]) {
    const i0 = Math.round(at * RATE);
    for (let i = 0; i < 800; i++) d[i0 + i] = Math.sin(i * 0.7) * Math.exp(-i / 120);
  }
  return d;
}

describe("slicing", () => {
  it("finds transients", () => {
    const onsets = detectOnsets([clicks()], RATE, 0.5);
    expect(onsets).toHaveLength(4);
    onsets.forEach((t, i) => expect(Math.abs(t - i * 0.5)).toBeLessThan(0.04));
  });
  it("cuts equal parts and grid steps, and moves cuts to zero crossings", () => {
    expect(equalSlices(2, 4)).toEqual([0, 0.5, 1, 1.5]);
    expect(gridSlices(2, 0.75)).toEqual([0, 0.75, 1.5]);
    const sine = Float32Array.from({ length: RATE }, (_, i) => Math.sin((2 * Math.PI * 100 * i) / RATE));
    const [z] = snapToZero([0.0031], sine, RATE);
    const j = Math.round(z * RATE);
    expect(sine[j - 1]).toBeLessThanOrEqual(0);
    expect(sine[j]).toBeGreaterThan(0);
  });
});

describe("kit export", () => {
  it("names pads and files safely", () => {
    expect(padLabel(0)).toBe("A01");
    expect(padLabel(17)).toBe("B02");
    expect(safeName("Kick/Snare: big?", 8)).toBe("Kick_Sna");
  });
  it("converts rate and channels", () => {
    const stereo = [new Float32Array(48000).fill(0.5), new Float32Array(48000).fill(0.1)];
    const mono = convert(stereo, 48000, 46875, 1);
    expect(mono).toHaveLength(1);
    expect(mono[0].length).toBe(46875);
    expect(mono[0][1000]).toBeCloseTo(0.3, 5);
  });
  it("writes and reads loop points in the smpl chunk", async () => {
    const wav = await withSmpl(encodeWav([new Float32Array(1000)], RATE), RATE, 48, { start: 100, end: 900 });
    const bytes = new Uint8Array(await wav.arrayBuffer());
    expect(new DataView(bytes.buffer).getUint32(4, true)).toBe(bytes.length - 8);
    expect(readSmpl(bytes)).toEqual({ root: 48, loop: { start: 100, end: 900 } });
  });
  it("builds an SFZ kit, a hardware chain and mono device files", async () => {
    const audio = clicks();
    const pads: KitPad[] = [0, 0.5, 1].map((t, i) => ({ id: "p" + i, name: "Hit " + i, sourceId: "s", start: t, end: t + 0.4, root: 60, gain: 1, ...(i === 2 ? { loop: { start: 0.1, end: 0.3 } } : {}) }));
    const get = () => ({ channels: [audio, audio], rate: RATE });
    const sfz = await buildKit("Clicks", pads, get, KIT_FORMATS.find((f) => f.id === "sfz")!);
    expect(sfz.map((f) => f.name)).toEqual(["Clicks/samples/01 Hit 0.wav", "Clicks/samples/02 Hit 1.wav", "Clicks/samples/03 Hit 2.wav", "Clicks/Clicks.sfz"]);
    const text = await sfz[3].blob.text();
    expect(text).toContain("sample=03 Hit 2.wav");
    expect(text).toContain("key=38 pitch_keycenter=38");
    expect(text).toContain("loop_start=800");
    const chain = await buildKit("Clicks", pads, get, KIT_FORMATS.find((f) => f.id === "octatrack")!);
    expect(chain[0].name).toBe("Clicks/Clicks chain 3.wav");
    const ep = await buildKit("Clicks", pads, get, KIT_FORMATS.find((f) => f.id === "ep133")!);
    const head = new DataView(await ep[0].blob.arrayBuffer());
    expect(head.getUint16(22, true)).toBe(1); // mono
    expect(head.getUint32(24, true)).toBe(46875);
    const mpc = await buildKit("Clicks", pads, get, KIT_FORMATS.find((f) => f.id === "mpc")!);
    expect(mpc[0].name).toBe("Clicks/A01 Hit 0.wav");
    expect(sfzText("x", [])).toContain("<control>");
  });
});
