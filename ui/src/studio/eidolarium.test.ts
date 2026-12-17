import { describe, expect, it } from "vitest";
import { isSendOnlyAudio, MAX_PAIRING_TEXT, parseAnswer, preferStereo } from "./eidolarium";
import { DJ_TAP_OPTIONS, djTapOptions, djTapSource, studioTapOptions, studioTapSource } from "./eidolariumTaps";

const offer = [
  "v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111", "c=IN IP4 0.0.0.0",
  "a=rtpmap:111 opus/48000/2", "a=fmtp:111 minptime=10;useinbandfec=1", "a=sendonly", "",
].join("\r\n");
const answerSdp = offer.replace("a=sendonly", "a=recvonly");

describe("Eidolarium pairing", () => {
  it("accepts only a single send-only audio section, as Eidolarium does", () => {
    expect(isSendOnlyAudio(offer)).toBe(true);
    expect(isSendOnlyAudio(offer.replace("a=sendonly", "a=sendrecv"))).toBe(false);
    expect(isSendOnlyAudio(offer + "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n")).toBe(false);
    expect(isSendOnlyAudio(offer.replace("m=audio", "m=video"))).toBe(false);
  });

  it("reads a pasted answer and explains bad pastes", () => {
    expect(parseAnswer(`  ${JSON.stringify({ type: "answer", sdp: answerSdp })}\n`)).toEqual({ type: "answer", sdp: answerSdp });
    expect(() => parseAnswer("")).toThrow(/Paste/);
    expect(() => parseAnswer("hello")).toThrow(/not an Eidolarium answer/);
    expect(() => parseAnswer(JSON.stringify({ type: "offer", sdp: offer }))).toThrow(/is an offer/);
    expect(() => parseAnswer(JSON.stringify({ type: "answer", sdp: "v=0" }))).toThrow(/not for an audio send/);
    expect(() => parseAnswer("x".repeat(MAX_PAIRING_TEXT + 1))).toThrow(/too long/);
  });

  it("asks for full-band stereo Opus in the answer", () => {
    const out = preferStereo(answerSdp, 256000);
    expect(out).toContain("a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=256000");
    expect(out.split("\r\n").length).toBe(answerSdp.split("\r\n").length);
    const bare = answerSdp.replace("a=fmtp:111 minptime=10;useinbandfec=1\r\n", "");
    expect(preferStereo(bare)).toContain("a=rtpmap:111 opus/48000/2\r\na=fmtp:111 stereo=1;sprop-stereo=1;maxaveragebitrate=256000");
    expect(preferStereo("v=0\r\nm=audio 9 RTP/AVP 0\r\n")).toBe("v=0\r\nm=audio 9 RTP/AVP 0\r\n");
  });
});

describe("Eidolarium send sources", () => {
  it("lists the Studio mix, busses and tracks before and after the fader", () => {
    const options = studioTapOptions([
      { id: "t1", name: "Drums", kind: "audio" },
      { id: "b1", name: "Music bus", kind: "bus" },
      { id: "m1", name: "", kind: "midi" },
    ]);
    expect(options.map((o) => o.value)).toEqual(["master", "monitor", "post:b1", "pre:b1", "post:t1", "pre:t1", "post:m1", "pre:m1"]);
    expect(options.find((o) => o.value === "pre:m1")?.label).toBe("Untitled (before fader)");
    for (const o of options) expect(studioTapSource(o.value)).not.toBeNull();
    expect(studioTapSource("pre:t1")).toEqual({ track: "t1", point: "pre" });
    expect(studioTapSource("deck")).toBeNull();
  });

  it("maps every DJ option to a mixer point", () => {
    for (const o of DJ_TAP_OPTIONS) expect(djTapSource(o.value)).not.toBeNull();
    expect(djTapSource("B:mix")).toEqual({ deck: "B", point: "mix" });
    expect(djTapSource("C:mix")).toEqual({ deck: "C", point: "mix" });
    expect(djTapSource("I:mix")).toBeNull();
    expect(djTapOptions(["A", "B", "C"]).filter((o) => o.group === "Deck C")).toHaveLength(2);
  });
});
