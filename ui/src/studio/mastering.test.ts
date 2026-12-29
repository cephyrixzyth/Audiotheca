import { describe, expect, it } from "vitest";
import { BANDS, DELIVERY_TARGETS, GENRES, checkTarget, loudnessStats, planMaster, targetById, targetGainDb, tonalBalance, truePeakLimit } from "./mastering";
import { truePeak } from "./loudness";
import { ambixGains, bedGains, direction, LAYOUTS, panGains, spatialRole } from "./surround";
import { audioSpecificConfig, muxM4a, muxOggOpus, oggCrc, opusHead, encodeMp3, toRate } from "./lossy";
import { id3v2, ilst, replayGainFor, tagFlac, tagWav, vorbisFields } from "./tags";
import { encodeFlac, encodeWav } from "./encode";

const rate = 48000;
const sine = (freq: number, seconds: number, amp: number) => Float32Array.from({ length: rate * seconds }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / rate));

describe("loudness statistics", () => {
  it("measures a 1 kHz sine at about its level", () => {
    const s = sine(1000, 5, 10 ** (-20 / 20));
    const st = loudnessStats([s, s], rate);
    // A full-scale 1 kHz sine in both channels reads about +0.0 LUFS (-3 + 3 for two channels).
    expect(st.integrated).toBeGreaterThan(-20.5);
    expect(st.integrated).toBeLessThan(-19.5);
    expect(st.range).toBeLessThan(0.5);
    expect(st.correlation).toBeCloseTo(1, 3);
    expect(st.rms).toBeCloseTo(-23, 0);
  });

  it("finds room tone at the start and end", () => {
    const body = sine(220, 2, 0.3);
    const x = new Float32Array(rate * 3);
    x.set(body, rate * 0.6);
    const st = loudnessStats([x], rate);
    expect(st.head).toBeCloseTo(0.6, 1);
    expect(st.tail).toBeCloseTo(0.4, 1);
    expect(st.noiseFloor).toBe(-Infinity);
  });
});

describe("delivery targets", () => {
  it("has the main platforms and unique ids", () => {
    const ids = DELIVERY_TARGETS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ["spotify", "apple", "youtube", "acx", "ebu", "atsc", "podcast"]) expect(ids).toContain(id);
  });

  it("passes and fails the right checks", () => {
    const quiet = sine(1000, 4, 0.05);
    const st = loudnessStats([quiet, quiet], rate);
    const spotify = targetById("spotify")!;
    expect(checkTarget(st, spotify).find((c) => c.label === "Integrated loudness")!.ok).toBe(false);
    const gain = targetGainDb(st, spotify);
    const fixed = truePeakLimit([quiet, quiet], rate, spotify.truePeak, gain).channels;
    const after = loudnessStats(fixed, rate);
    expect(Math.abs(after.integrated - spotify.lufs)).toBeLessThan(1);
    expect(checkTarget(after, spotify).every((c) => c.ok)).toBe(true);
  });

  it("checks ACX RMS, peak and room tone", () => {
    const acx = targetById("acx")!;
    const x = new Float32Array(rate * 4);
    x.set(sine(300, 2, 0.12), Math.round(rate * 0.7));
    const checks = checkTarget(loudnessStats([x], rate), acx);
    expect(checks.map((c) => c.label)).toEqual(expect.arrayContaining(["RMS level", "Peak", "Noise floor", "Room tone at the start", "Room tone at the end"]));
    expect(checks.find((c) => c.label === "Room tone at the start")!.ok).toBe(true);
  });
});

describe("true-peak limiter", () => {
  it("keeps inter-sample peaks under the ceiling", () => {
    const x = sine(11025, 1, 0.99).map((v, i) => v + (i % 997 === 0 ? 0.6 : 0));
    const out = truePeakLimit([x, x], rate, -1, 6);
    expect(20 * Math.log10(truePeak(out.channels))).toBeLessThanOrEqual(-0.9);
    expect(out.reductionDb).toBeGreaterThan(6);
  });

  it("leaves quiet audio alone", () => {
    const x = sine(440, 1, 0.1);
    const out = truePeakLimit([x], rate, -1, 0);
    expect(out.reductionDb).toBe(0);
    expect(out.channels[0][1234]).toBeCloseTo(x[1234], 6);
  });
});

describe("tonal balance and the mastering assistant", () => {
  it("sees where a tone sits", () => {
    const t = tonalBalance([sine(4000, 2, 0.5)], rate);
    expect(t).toHaveLength(BANDS.length);
    expect(t.indexOf(Math.max(...t))).toBe(BANDS.indexOf(4000));
  });

  it("plans an EQ toward the target and a limiter for the loudness", () => {
    const genre = GENRES.find((g) => g.id === "pop")!;
    const dark = BANDS.map((_, i) => (i > 6 ? -10 : 2));
    const st = loudnessStats([sine(200, 3, 0.1)], rate);
    let n = 0;
    const plan = planMaster(dark, st, genre, genre.curve, 1, () => "fx" + n++);
    const eq = plan.inserts.find((e) => e.type === "eq")!;
    expect(eq.params.highGain).toBeGreaterThan(0);
    const lim = plan.inserts.find((e) => e.type === "limiter")!;
    expect(lim.params.input).toBeGreaterThan(5);
    expect(plan.inserts.at(-1)!.type).toBe("limiter");
    expect(plan.notes.length).toBeGreaterThan(2);
  });
});

describe("surround", () => {
  const five = LAYOUTS["5.1"].speakers;
  it("pans with constant power and favours the nearest speaker", () => {
    const g = panGains(five, 0, 0);
    expect(g.reduce((a, x) => a + x * x, 0)).toBeCloseTo(1, 6);
    expect(g.indexOf(Math.max(...g))).toBe(2); // centre
    expect(g[3]).toBe(0); // never the LFE
    const back = panGains(five, 120, 0);
    expect(back.indexOf(Math.max(...back))).toBe(4); // left surround
  });

  it("reads room positions as directions", () => {
    expect(direction([0, 1.2, -2]).az).toBeCloseTo(0, 6);
    expect(direction([-2, 1.2, 0]).az).toBeCloseTo(90, 6);
    expect(direction([0, 3.2, -2]).el).toBeCloseTo(45, 6);
  });

  it("routes bed groups and AmbiX", () => {
    const [l, r] = bedGains(LAYOUTS["7.1"].speakers, "rear");
    expect(LAYOUTS["7.1"].speakers[l.indexOf(1)].name).toBe("Lrs");
    expect(LAYOUTS["7.1"].speakers[r.indexOf(1)].name).toBe("Rrs");
    const a = ambixGains(90, 0);
    expect(a[0]).toBe(1);
    expect(a[1]).toBeCloseTo(1, 6);
    expect(spatialRole({ panMode: "3d" })).toEqual({ role: "object" });
    expect(spatialRole({ panMode: "stereo" })).toEqual({ role: "bed", bed: "front" });
  });

  it("writes an extensible WAV for many channels", async () => {
    const ch = Array.from({ length: 6 }, () => new Float32Array(10));
    const v = new DataView(await encodeWav(ch, 48000, 24, false, LAYOUTS["5.1"].mask).arrayBuffer());
    expect(v.getUint16(20, true)).toBe(0xfffe);
    expect(v.getUint16(22, true)).toBe(6);
    expect(v.getUint32(40, true)).toBe(0x60f);
  });
});

describe("tags", () => {
  const tags = { title: "Song", artist: "Me", track: "3/9", isrc: "USX9P2600001", replayGain: replayGainFor(-9, 0.9)!, chapters: [{ start: 0, end: 10, title: "Intro" }, { start: 10, end: 20, title: "" }] };
  it("writes ID3v2.4 with chapters and ReplayGain", () => {
    const b = id3v2(tags);
    expect(String.fromCharCode(...b.subarray(0, 3))).toBe("ID3");
    expect(b[3]).toBe(4);
    const text = new TextDecoder("latin1").decode(b);
    for (const id of ["TIT2", "TPE1", "TRCK", "TSRC", "CTOC", "CHAP", "TXXX"]) expect(text).toContain(id);
    expect(text).toContain("REPLAYGAIN_TRACK_GAIN");
    expect(replayGainFor(-9, 1)!.gainDb).toBe(-9);
  });

  it("writes Vorbis fields", () => {
    const f = vorbisFields(tags);
    expect(f).toContain("TRACKNUMBER=3");
    expect(f).toContain("TRACKTOTAL=9");
    expect(f).toContain("CHAPTER001NAME=Intro");
    expect(f).toContain("CHAPTER002=00:00:10.000");
  });

  it("adds a comment block to FLAC and keeps it valid", async () => {
    const flac = encodeFlac([new Float32Array(5000), new Float32Array(5000)], 48000, 16);
    const tagged = new Uint8Array(await (await tagFlac(flac, { ...tags, cover: { mime: "image/png", bytes: new Uint8Array([1, 2, 3]) } })).arrayBuffer());
    expect(tagged[4] & 128).toBe(0); // STREAMINFO is no longer last
    expect(tagged[42] & 127).toBe(4); // VORBIS_COMMENT
    const size = (tagged[43] << 16) | (tagged[44] << 8) | tagged[45];
    const pic = 46 + size;
    expect(tagged[pic] & 127).toBe(6);
    expect(tagged[pic] & 128).toBe(128);
  });

  it("adds LIST and id3 chunks to WAV and fixes the RIFF size", async () => {
    const wav = encodeWav([new Float32Array(100)], 48000, 16);
    const b = new Uint8Array(await (await tagWav(wav, tags)).arrayBuffer());
    expect(new DataView(b.buffer).getUint32(4, true)).toBe(b.length - 8);
    expect(new TextDecoder("latin1").decode(b)).toContain("INAM");
  });

  it("writes iTunes atoms", () => {
    const text = new TextDecoder("latin1").decode(ilst(tags));
    expect(text).toContain("ilst");
    expect(text).toContain("trkn");
    expect(text).toContain("\u00a9nam");
  });
});

describe("lossy containers", () => {
  it("uses the Ogg CRC", () => {
    expect(oggCrc(new TextEncoder().encode("OggS"))).toBe(0x5fb0a94f);
    const head = opusHead(2, 312, 48000);
    expect(String.fromCharCode(...head.subarray(0, 8))).toBe("OpusHead");
  });

  it("muxes Ogg Opus pages with granule positions", async () => {
    const chunks = Array.from({ length: 120 }, (_, i) => ({ data: new Uint8Array([i, 1, 2]), timestamp: i * 20000, duration: 20000 }));
    const b = new Uint8Array(await muxOggOpus(chunks, 2, 48000, { title: "T" }).arrayBuffer());
    const text = new TextDecoder("latin1").decode(b);
    expect(text.startsWith("OggS")).toBe(true);
    expect(text).toContain("OpusTags");
    // The last page carries the end-of-stream flag and the total granule (pre-skip + 120 x 960).
    const last = text.lastIndexOf("OggS");
    expect(b[last + 5] & 4).toBe(4);
    expect(new DataView(b.buffer).getUint32(last + 6, true)).toBe(312 + 120 * 960);
  });

  it("muxes an M4A whose chunk offset points at the audio", async () => {
    const chunks = Array.from({ length: 10 }, (_, i) => ({ data: new Uint8Array([0xde, 0xad, i]), timestamp: 0, duration: 0 }));
    const b = new Uint8Array(await muxM4a(chunks, 2, 44100, 192, { title: "T" }).arrayBuffer());
    const text = new TextDecoder("latin1").decode(b);
    const stco = text.indexOf("stco");
    const offset = new DataView(b.buffer).getUint32(stco + 12, false);
    expect(b[offset]).toBe(0xde);
    expect(b[offset + 2]).toBe(0);
    expect(audioSpecificConfig(44100, 2)).toEqual(new Uint8Array([0x12, 0x10]));
  });

  it("encodes MP3 with an ID3 tag", async () => {
    const s = sine(440, 1, 0.3).subarray(0, 44100);
    const b = new Uint8Array(await (await encodeMp3([s, s], 44100, 128, { title: "Hi" })).arrayBuffer());
    expect(String.fromCharCode(...b.subarray(0, 3))).toBe("ID3");
    expect(b.length).toBeGreaterThan(10000);
  });

  it("resamples to the encoder's rate", () => {
    expect(toRate([new Float32Array(96000)], 96000, 48000)[0].length).toBe(48000);
  });
});
