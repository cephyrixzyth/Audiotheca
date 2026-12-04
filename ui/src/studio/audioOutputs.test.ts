import { expect, it, vi } from "vitest";
import { browserAudioOutputSupport, listBrowserAudioOutputs, setAudioContextOutput } from "./audioOutputs";

function device(kind: MediaDeviceKind, deviceId: string, label: string): MediaDeviceInfo {
  const data = { kind, deviceId, label, groupId: "group" };
  return { ...data, toJSON: () => data };
}

const enumerateDevices = vi.fn(async () => [
  device("audioinput", "mic", "Microphone"),
  device("audiooutput", "pair-1", "Analog 1+2"),
  device("videoinput", "camera", "Camera"),
  device("audiooutput", "", ""),
  device("audiooutput", "pair-2", "Analog 3+4"),
]);
const selectAudioOutput = vi.fn(async () => device("audiooutput", "pair-1", "Analog 1+2"));
const setSinkId = vi.fn(async (_id: string) => undefined);
const audioEnvironment = {
  isSecureContext: true,
  navigator: { mediaDevices: { enumerateDevices, selectAudioOutput } },
  AudioContext: { prototype: { setSinkId } },
  HTMLMediaElement: { prototype: { setSinkId } },
};

it("checks browser enumeration, chooser, and sink APIs independently without invoking them", () => {
  expect(browserAudioOutputSupport(audioEnvironment)).toEqual({
    secureContext: true, enumerate: true, choose: true, contextSink: true, mediaElementSink: true,
  });
  expect(browserAudioOutputSupport({
    isSecureContext: true, HTMLMediaElement: { prototype: { setSinkId } },
  })).toEqual({
    secureContext: true, enumerate: false, choose: false, contextSink: false, mediaElementSink: true,
  });
  expect(enumerateDevices).not.toHaveBeenCalled();
  expect(selectAudioOutput).not.toHaveBeenCalled();
  expect(setSinkId).not.toHaveBeenCalled();
});

it("lists only exposed audio outputs with usable device IDs without asking for permission", async () => {
  expect(await listBrowserAudioOutputs(audioEnvironment)).toEqual({
    status: "available",
    devices: [{ deviceId: "pair-1", label: "Analog 1+2" }, { deviceId: "pair-2", label: "Analog 3+4" }],
  });
  expect(selectAudioOutput).not.toHaveBeenCalled();
  expect(setSinkId).not.toHaveBeenCalled();
});

it("reports blocked, unavailable, and failed enumeration", async () => {
  expect(await listBrowserAudioOutputs({ ...audioEnvironment, isSecureContext: false })).toEqual({
    status: "unsupported", devices: [],
  });
  const mediaDevices = { enumerateDevices: () => Promise.reject(new DOMException("", "NotAllowedError")) };
  expect(await listBrowserAudioOutputs({ isSecureContext: true, navigator: { mediaDevices } })).toEqual({
    status: "denied", devices: [],
  });
  const busted = { enumerateDevices: () => Promise.reject(new DOMException("", "AbortError")) };
  expect(await listBrowserAudioOutputs({ isSecureContext: true, navigator: { mediaDevices: busted } })).toEqual({
    status: "failed", devices: [],
  });
});

it("uses only the explicitly chosen sink and distinguishes missing support, denial, and removed devices", async () => {
  const setter = vi.fn(async function (this: { selected: string }, id: string) {
    this.selected = id;
  });
  const context = { selected: "", setSinkId: setter };
  expect(await setAudioContextOutput(context, "pair-2")).toEqual({ status: "selected", deviceId: "pair-2" });
  expect(context.selected).toBe("pair-2");
  expect(await setAudioContextOutput(context, "")).toEqual({ status: "selected", deviceId: "" });
  expect(context.selected).toBe("");
  expect(await setAudioContextOutput({}, "pair-2")).toEqual({ status: "unsupported" });
  const denied = vi.fn().mockRejectedValue(new DOMException("", "NotAllowedError"));
  expect(await setAudioContextOutput({ setSinkId: denied }, "pair-2")).toEqual({ status: "denied" });
  expect(denied).toHaveBeenCalledExactlyOnceWith("pair-2");
  const disconnected = { setSinkId: () => Promise.reject(new DOMException("", "NotFoundError")) };
  expect(await setAudioContextOutput(disconnected, "pair-2")).toEqual({ status: "unavailable" });
});
