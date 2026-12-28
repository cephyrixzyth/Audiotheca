import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await page.getByText("Audio setup", { exact: true }).click();
});

test("a delayed device scan cannot replace newer hardware after a device change", async ({ page }) => {
  const output = page.getByRole("combobox", { name: "Playback device" });
  await expect(output).toBeVisible();
  await page.evaluate(() => {
    let delayed = true;
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
      value: async () => {
        const device = delayed ? "old" : "new";
        if (delayed) await wait;
        return [{ kind: "audiooutput", deviceId: device, label: device + " monitor" }];
      },
    });
    window.addEventListener("connect-monitor", () => {
      delayed = false;
      navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
    }, { once: true });
    window.addEventListener("finish-scan", release, { once: true });
  });
  await page.getByRole("button", { name: "Refresh devices" }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("connect-monitor")));
  await expect(output).toContainText("new monitor");
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("finish-scan"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await expect(output).toContainText("new monitor");
  await expect(output).not.toContainText("old monitor");
});

test("checks a surround map and retains a bus patch across reload", async ({ page }) => {
  const layout = page.getByRole("combobox", { name: "Speaker layout" });
  await layout.selectOption("7.1.4");
  await page.getByRole("button", { name: "Check speakers offline" }).click();
  await expect(page.getByText(/Offline signal check passed for 12/)).toBeVisible();
  await layout.selectOption("headphones");
  await page.getByRole("button", { name: "Add bus" }).click();
  await page.getByRole("combobox", { name: "Speaker 1 source" }).selectOption({ label: "Bus 2 · left" });
  await page.getByRole("combobox", { name: "Speaker 2 monitor" }).selectOption("right");
  await page.getByRole("button", { name: "Apply routing" }).click();
  await expect(page.getByText("Speaker routing applied and saved.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Play test tone on output 2" })).toBeEnabled();
  const saved = await page.getByRole("combobox", { name: "Speaker 1 source" }).inputValue();
  await expect(page.getByText("Autosaved on this device", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByText("Audio setup", { exact: true }).click();
  await expect(layout).toHaveValue("headphones");
  await expect(page.getByRole("combobox", { name: "Speaker 1 source" })).toHaveValue(saved);
  await page.getByRole("button", { name: "Apply routing" }).click();
  await expect(page.getByText("Speaker routing applied and saved.")).toBeVisible();
  await page.getByText("Audio setup", { exact: true }).click();
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "New project", exact: true }).click();
  await expect(page.getByText("A routed bus is missing", { exact: false })).toBeVisible();
  await page.getByText("Audio setup", { exact: true }).click();
  await page.getByRole("button", { name: "Restore system stereo" }).click();
  await expect(page.getByText("System stereo output restored.")).toBeVisible();
});

test("decodes a captured return and measures offset, gain and polarity", async ({ page }) => {
  const payload = await page.evaluate(async () => {
    const { makeLoopbackProbe } = await import(new URL("/src/studio/loopback.ts", location.origin).href) as typeof import("../src/studio/loopback");
    const { encodeWav } = await import(new URL("/src/studio/encode.ts", location.origin).href) as typeof import("../src/studio/encode");
    const rate = 48000;
    const signal = makeLoopbackProbe(rate);
    const returned = new Float32Array(rate);
    returned.set(signal.map((value) => -value / 2), 2400);
    const blob = encodeWav([returned, new Float32Array(rate)], rate, 24);
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.getByText("Converter loopback check", { exact: true }).click();
  await page.getByLabel("Captured return").setInputFiles({ name: "Return.wav", mimeType: "audio/wav", buffer: Buffer.from(payload) });
  await expect(page.getByRole("row").filter({ hasText: "50.00 ms" })).toContainText(/-6\.02 dB.*100\.0%.*inverted/);
  await expect(page.getByText("Probe not detected")).toBeVisible();
});

test("captures a synchronous software return through the AudioWorklet", async ({ page }) => {
  await page.addInitScript(() => {
    const RealContext = window.AudioContext;
    let context: AudioContext;
    let echo: MediaStreamAudioDestinationNode | undefined;
    window.AudioContext = class extends RealContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        context = this;
      }
    };
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => {
      echo = context.createMediaStreamDestination();
      return echo.stream;
    } });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, ...args: [] | [number] | [number, number]) {
      start.call(this, when, ...args);
      if (echo && this.buffer && Math.abs(this.buffer.duration - 0.65) < 0.005) {
        const copy = context.createBufferSource();
        copy.buffer = this.buffer;
        const invert = context.createGain();
        invert.gain.value = -0.5;
        copy.connect(invert).connect(echo);
        start.call(copy, when + 0.025);
      }
    };
  });
  await page.reload();
  await page.getByText("Audio setup", { exact: true }).click();
  await page.getByText("Converter loopback check", { exact: true }).click();
  await page.getByLabel("Line cable connected and direct monitoring off").check();
  await page.getByRole("button", { name: "Run live loopback" }).click();
  await expect(page.getByRole("columnheader", { name: "Estimated round trip" })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: "inverted" }).first();
  await expect(row).toBeVisible();
  const [offset, gain, correlation, polarity, clipped] = await row.getByRole("cell").allTextContents();
  // Chromium's MediaStream buffers and resamples the return on some hosts.
  expect(parseFloat(offset)).toBeGreaterThanOrEqual(20);
  expect(Math.abs(parseFloat(gain) + 6.02)).toBeLessThan(0.35);
  expect(parseFloat(correlation)).toBeGreaterThan(98);
  expect(polarity).toBe("inverted");
  expect(clipped).toBe("0");
});

test("cancels pending speaker and loopback checks before they access the device", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { release: undefined as undefined | (() => void), inputs: 0, tones: 0 };
    Object.assign(window, { diagnosticAudio: state });
    AudioContext.prototype.resume = () => new Promise<void>((resolve) => { state.release = resolve; });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: () => {
      state.inputs++;
      return Promise.reject(new Error("Unexpected input permission request."));
    } });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0) {
      if (this.buffer && Math.abs(this.buffer.duration - 0.45) < 0.005) state.tones++;
      start.call(this, when);
    };
  });
  await page.reload();
  await page.getByText("Audio setup", { exact: true }).click();
  await page.getByText("Converter loopback check", { exact: true }).click();
  await page.getByLabel("Line cable connected and direct monitoring off").check();
  const releaseAudio = () => page.evaluate(async () => {
    const state = (window as Window & { diagnosticAudio: { release?: () => void; inputs: number; tones: number } }).diagnosticAudio;
    state.release?.();
    state.release = undefined;
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { inputs: state.inputs, tones: state.tones };
  });
  await page.getByRole("button", { name: "Run live loopback" }).click();
  await page.getByRole("button", { name: "Cancel loopback" }).click();
  expect(await releaseAudio()).toEqual({ inputs: 0, tones: 0 });

  await page.getByRole("button", { name: "Run live loopback" }).click();
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await expect(page.getByRole("region", { name: "DJ mode", exact: true })).toBeVisible();
  expect(await releaseAudio()).toEqual({ inputs: 0, tones: 0 });

  await page.getByRole("link", { name: "Workstation", exact: true }).click();
  await page.getByRole("button", { name: "Play test tone on output 1" }).click();
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await expect(page.getByRole("region", { name: "DJ mode", exact: true })).toBeVisible();
  expect(await releaseAudio()).toEqual({ inputs: 0, tones: 0 });
});

test("saves named device profiles and restores their signal path after reload", async ({ page }) => {
  const layout = page.getByRole("combobox", { name: "Speaker layout" });
  await layout.selectOption("headphones");
  await page.getByRole("textbox", { name: "Device profile name" }).fill("Headphone desk");
  await page.getByRole("button", { name: "Save device profile" }).click();
  await page.reload();
  await page.getByText("Audio setup", { exact: true }).click();
  await layout.selectOption("quad");
  await page.getByRole("combobox", { name: "Saved device profiles" }).selectOption({ label: "Headphone desk" });
  await page.getByRole("button", { name: "Load device profile" }).click();
  await expect(layout).toHaveValue("headphones");
  await page.getByText("Preview the draft signal path", { exact: true }).click();
  const path = page.getByRole("list", { name: "Draft signal path" });
  await expect(path.getByRole("listitem").first()).toHaveText("Master left → Output 1 · Front left (FL)");
  await page.getByRole("button", { name: "Remove device profile" }).click();
  await expect(page.getByRole("combobox", { name: "Saved device profiles" }).getByRole("option", { name: "Headphone desk" })).toHaveCount(0);
});

test("recovers from a missing playback device and confirms a changed loopback path", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.studio.audio-routing.v1", JSON.stringify({
      preset: "stereo", deviceId: "disconnected",
      rows: [
        { speaker: "FL", slot: 1, feed: "master:left" },
        { speaker: "FR", slot: 2, feed: "master:right" },
      ],
    }));
    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
      value: async () => [{ kind: "audioinput", deviceId: "line", label: "Line input" }],
    });
  });
  await page.reload();
  await page.getByText("Audio setup", { exact: true }).click();
  await page.getByRole("button", { name: "Switch playback to system stereo" }).click();
  await expect(page.getByRole("combobox", { name: "Playback device" })).toHaveValue("");
  await page.getByText("Converter loopback check", { exact: true }).click();
  const confirmed = page.getByLabel("Line cable connected and direct monitoring off");
  await confirmed.check();
  await page.getByRole("combobox", { name: "Capture device" }).selectOption("line");
  await expect(confirmed).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Run live loopback" })).toBeDisabled();
});
