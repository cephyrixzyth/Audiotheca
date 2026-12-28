import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

test.use({ launchOptions: { args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"] } });

/**
 * Plugin chains in the desktop app, with the native plugin host stood in for
 * by a fake Tauri bridge: an instrument renders a MIDI clip to a new audio
 * track, and effects render an audio clip and can be removed again.
 */
async function openWithFakeHost(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    const plugins = [
      { id: "VST3-Test Synth-1", name: "Test Synth", vendor: "Audiotheca", format: "VST3", path: "/plugins/Synth.vst3", category: "Instrument", version: "1.0", instrument: true },
      { id: "LV2-Test Gain-2", name: "Test Gain", vendor: "Audiotheca", format: "LV2", path: "urn:test:gain", category: "Fx", version: "1.0", instrument: false },
    ];
    const renders: unknown[] = [];
    const wav = (seconds: number) => {
      const rate = 48000, frames = Math.round(seconds * rate);
      const view = new DataView(new ArrayBuffer(44 + frames * 2));
      const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
      text(0, "RIFF"); view.setUint32(4, 36 + frames * 2, true); text(8, "WAVEfmt ");
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      text(36, "data"); view.setUint32(40, frames * 2, true);
      for (let i = 0; i < frames; i++) view.setInt16(44 + i * 2, Math.round(8000 * Math.sin((i * 2 * Math.PI * 440) / rate)), true);
      return view.buffer;
    };
    Object.assign(window, {
      __pluginRenders: renders,
      __TAURI_INTERNALS__: {
        transformCallback: () => Math.floor(Math.random() * 1e9),
        invoke: async (cmd: string, args: unknown, options?: { headers?: Record<string, string> }) => {
          if (cmd === "plugin_host_available") return true;
          if (cmd === "plugin_host_call") {
            const a = args as { cmd: string; args: Record<string, unknown> };
            if (a.cmd === "list" || a.cmd === "scan") return { plugins };
            if (a.cmd === "edit") return { state: "c3RhdGU=" };
            return {};
          }
          if (cmd === "plugin_render") {
            const header = JSON.parse(decodeURIComponent(options?.headers?.["x-render"] ?? "{}"));
            const body = args as Uint8Array;
            renders.push({ ...header, bytes: body.byteLength });
            if (body.byteLength) return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
            return wav((header.length ?? 1) + (header.tail ?? 0));
          }
          if (cmd === "api_base_url") return "http://127.0.0.1:48787/api";
          return null;
        },
      },
    });
  });
  // The desktop app talks to its API on 127.0.0.1; send those calls through the dev server.
  await page.route("http://127.0.0.1:48787/api/**", async (route) => {
    const url = route.request().url().replace("http://127.0.0.1:48787", "http://127.0.0.1:45173");
    const response = await route.fetch({ url });
    await route.fulfill({ response, headers: { ...response.headers(), "access-control-allow-origin": "*" } });
  });
  await page.goto("/#/studio");
}

type Render = { chain: { name: string; state: string; bypass: boolean }[]; notes?: unknown[]; bytes: number };
test.afterEach(async ({ page }) => {
  // Let in-flight desktop proxy requests finish before Playwright closes the page.
  await page.unrouteAll({ behavior: "wait" });
});
const renders = (page: Page) => page.evaluate(() => (window as unknown as { __pluginRenders: Render[] }).__pluginRenders);

test("plugin chains render MIDI and audio clips through the desktop plugin host", async ({ page }) => {
  test.slow();
  await openWithFakeHost(page);
  const editor = page.getByRole("region", { name: "Clip editor" });

  // Effects on an audio clip, then back to the original audio.
  await page.getByRole("button", { name: /^Clip Low tide/ }).click();
  await editor.getByText("Plugins", { exact: true }).click();
  await editor.getByLabel("Effect plugin").selectOption({ label: "Test Gain (LV2, Audiotheca)" });
  await editor.getByRole("button", { name: "Add", exact: true }).click();
  await editor.getByRole("button", { name: "Edit" }).click();
  await editor.getByRole("button", { name: "Render plugins" }).click();
  await expect(editor.getByText("Plugins: Test Gain")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Clip name" })).toHaveValue("Low tide");
  const effect = (await renders(page))[0];
  expect(effect.bytes).toBeGreaterThan(44);
  expect(effect.chain).toEqual([expect.objectContaining({ name: "Test Gain", state: "c3RhdGU=", bypass: false })]);
  await editor.getByRole("button", { name: "Remove plugins" }).click();
  await expect(editor.getByText("Plugins", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(editor.getByText("Plugins: Test Gain")).toBeVisible();

  // A MIDI clip through an instrument and an effect, onto a new audio track.
  await page.getByRole("button", { name: "Add MIDI track" }).click();
  const roll = page.getByRole("region", { name: /^Piano roll · MIDI clip/ });
  await expect(roll).toBeVisible();
  await roll.locator("svg.daw-roll-grid").scrollIntoViewIfNeeded();
  const box = (await roll.locator(".daw-roll-scroll").boundingBox())!;
  await page.mouse.click(box.x + 80, box.y + box.height / 2);
  await page.mouse.click(box.x + 150, box.y + box.height / 2 - 24);
  await expect(roll).toContainText("2 notes");
  await expect(page.getByRole("button", { name: /^MIDI clip MIDI clip/ })).toHaveAttribute("aria-pressed", "true");
  await editor.getByText("Plugins", { exact: true }).click();
  await editor.getByLabel("Instrument plugin").selectOption({ label: "Test Synth (VST3, Audiotheca)" });
  await editor.getByRole("button", { name: "Add", exact: true }).click();
  await editor.getByLabel("Effect plugin").selectOption({ label: "Test Gain (LV2, Audiotheca)" });
  await editor.getByRole("button", { name: "Add", exact: true }).click();
  await editor.getByRole("checkbox", { name: "Bypass" }).nth(1).check();
  await editor.getByRole("button", { name: "Render to audio" }).click();
  await expect(editor.getByText("Plugins: Test Synth, Test Gain")).toBeVisible();
  await expect(editor.getByRole("button", { name: "Render again" })).toBeVisible();
  const instrument = (await renders(page))[1];
  expect(instrument.bytes).toBe(0);
  expect(instrument.notes).toHaveLength(2);
  expect(instrument.chain.map((p) => [p.name, p.bypass])).toEqual([["Test Synth", false], ["Test Gain", true]]);
  // The MIDI clip is muted under its render.
  await expect(page.locator(".daw-clip.is-midi.is-muted")).toHaveCount(1);
  await editor.locator(".daw-plugins").scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("plugins.png") });
});

test("a track bounces through plugins onto a new track that keeps the chain", async ({ page }) => {
  test.slow();
  await openWithFakeHost(page);
  await page.getByRole("button", { name: /^Clip Low tide/ }).click();
  const panel = page.locator(".daw-plugins").filter({ hasText: "Track plugins" });
  await panel.getByText("Track plugins", { exact: true }).click();
  await panel.getByLabel("Effect plugin").selectOption({ label: "Test Gain (LV2, Audiotheca)" });
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  await panel.getByRole("button", { name: "Bounce through plugins" }).click();
  await expect(page.getByRole("button", { name: /^Clip Low tide \(Test Gain\)/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Bounce through plugins");
  await expect(page.getByRole("button", { name: "Mute Low tide", exact: true })).toHaveAttribute("aria-pressed", "true");
  const [bounce] = await renders(page);
  expect(bounce.bytes).toBeGreaterThan(44);
  expect(bounce.chain.map((p) => p.name)).toEqual(["Test Gain"]);
  // The new clip carries the chain: removing it goes back to the plain bounce.
  const editor = page.getByRole("region", { name: "Clip editor" });
  await expect(editor.getByText("Plugins: Test Gain")).toBeVisible();
  await editor.getByRole("button", { name: "Remove plugins" }).click();
  await expect(page.getByRole("textbox", { name: "Clip name" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Remove plugins");
});
