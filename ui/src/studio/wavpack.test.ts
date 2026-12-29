import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeWavpack } from "./wavpack";

const ffmpeg = ["/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"].find((p) => existsSync(p));

describe("WavPack export", () => {
  it("writes a WavPack file with tags", async () => {
    const rate = 44100;
    const l = new Float32Array(rate), r = new Float32Array(rate);
    for (let i = 0; i < rate; i++) {
      l[i] = Math.round(Math.sin(i / 20) * 12000) / 32768;
      r[i] = Math.round(Math.cos(i / 31) * 9000) / 32768;
    }
    const wv = await encodeWavpack([l, r], rate, 16, { title: "Song", artist: "Me" });
    expect(String.fromCharCode(...wv.subarray(0, 4))).toBe("wvpk");
    // Lossless: well under the size of the raw 16-bit audio.
    expect(wv.length).toBeLessThan(rate * 4);
    expect(new TextDecoder().decode(wv).includes("APETAGEX")).toBe(true);
    if (!ffmpeg) return;
    const dir = mkdtempSync(join(tmpdir(), "wv-"));
    writeFileSync(join(dir, "a.wv"), wv);
    execFileSync(ffmpeg, ["-v", "error", "-i", join(dir, "a.wv"), "-f", "s16le", join(dir, "a.raw")]);
    const pcm = new Int16Array(readFileSync(join(dir, "a.raw")).buffer.slice(0));
    expect(pcm.length).toBe(rate * 2);
    for (let i = 0; i < 2000; i += 97) {
      expect(pcm[i * 2]).toBe(Math.round(l[i] * 32768));
      expect(pcm[i * 2 + 1]).toBe(Math.round(r[i] * 32768));
    }
  });
});
