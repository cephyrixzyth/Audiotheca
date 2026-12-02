import { describe, expect, it } from "vitest";
import { SCRIPT_EXAMPLES, ScriptError, compileScript, runClipScript } from "./clipScript";
import { emptySession, newClip, newTrack, usedSources } from "./model";
import type { Source } from "./model";
import { parseSession, remapSources } from "./validate";

const rate = 100;
const ramp = () => Float32Array.from({ length: 200 }, (_, i) => i / 200);
const run = (code: string, channels = [ramp()]) => runClipScript(code, { channels, rate, beat: 0.5 });

describe("clip scripts", () => {
  it("runs a line per sample", () => {
    const out = run("x * 0.5")[0];
    expect(out[100]).toBeCloseTo(0.25);
    expect(out.length).toBe(200);
  });
  it("keeps variables between samples", () => {
    const out = run("n = n + 1\nn")[0];
    expect(out[0]).toBe(1);
    expect(out[9]).toBe(4); // clipped to the safe range
    expect(run("n = n + 1\nn / 1000")[0][199]).toBeCloseTo(0.2);
  });
  it("reads the audio at other times and changes the length", () => {
    const out = run("length = len * 2\ninput(t / 2)")[0];
    expect(out.length).toBe(400);
    expect(out[200]).toBeCloseTo(0.5);
    const rev = run("input(len - t - 1 / rate)")[0];
    expect(rev[0]).toBeCloseTo(199 / 200);
  });
  it("handles operators, conditions and functions", () => {
    expect(run("t < 1 ? 1 : -1")[0][50]).toBe(1);
    expect(run("t < 1 ? 1 : -1")[0][150]).toBe(-1);
    expect(run("2 ^ 3 / 8 + max(0, -1) + clamp(5, 0, 1) - 1")[0][0]).toBe(1);
    expect(run("-t % 1")[0][50]).toBeCloseTo(0.5);
    expect(run("1 / 0")[0][0]).toBe(0);
  });
  it("knows left, right and the channel", () => {
    const l = new Float32Array(200).fill(0.2);
    const r = new Float32Array(200).fill(0.6);
    const [a, b] = run("ch == 0 ? right : left", [l, r]);
    expect(a[0]).toBeCloseTo(0.6);
    expect(b[0]).toBeCloseTo(0.2);
  });
  it("explains mistakes with a line number", () => {
    const err = (code: string) => {
      try {
        compileScript(code, { len: 1, rate, beat: 0.5 });
        return "";
      } catch (e) {
        expect(e).toBeInstanceOf(ScriptError);
        return (e as Error).message;
      }
    };
    expect(err("x *")).toMatch(/^Line 1: the line ends too soon/);
    expect(err("# note\nfoo(x)")).toMatch(/^Line 2: there is no function called foo/);
    expect(err("x = 1")).toMatch(/x is built in/);
    expect(err("sin(1, 2)")).toMatch(/sin takes one value/);
    expect(err("x $ 2")).toMatch(/"\$" isn't understood/);
    expect(err("")).toMatch(/empty/);
    expect(err("window.fetch")).toMatch(/"\." isn't understood/);
  });
  it("compiles every example", () => {
    for (const ex of SCRIPT_EXAMPLES) expect(run(ex.code, [ramp(), ramp()])[0].length).toBeGreaterThan(0);
  });
  it("keeps the source a script started from, and survives a save", () => {
    const a: Source = { id: "a", name: "a", duration: 2 };
    const b: Source = { id: "b", name: "a (Tremolo)", duration: 2, script: { from: "a", name: "Tremolo", code: "x * 0.5" } };
    const s = emptySession();
    s.sources = [b, a];
    const t = newTrack("t", "T", 0);
    t.clips = [newClip("c", b, 0)];
    s.tracks = [t];
    expect([...usedSources(s)].sort()).toEqual(["a", "b"]);
    expect(parseSession(JSON.parse(JSON.stringify(s))).sources[0].script).toEqual(b.script);
    const { session, map } = remapSources(s, () => "z" + Math.random());
    expect(session.sources[0].script?.from).toBe(map.get("a"));
    const bad = JSON.parse(JSON.stringify(s));
    bad.sources[0].script.from = "missing";
    expect(parseSession(bad).sources[0].script).toBeUndefined();
  });
});
