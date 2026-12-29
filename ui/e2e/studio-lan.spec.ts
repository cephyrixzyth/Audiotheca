import { expect, test } from "@playwright/test";
import { createReadStream, existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve } from "node:path";

// Studio over plain HTTP on a LAN name (e.g. a NAS install) is not a secure context, so
// crypto.randomUUID is missing there. Serve the built app on a non-loopback name to check it.
const LAN_HOST = "studio.lan";
const DIST = resolve(__dirname, "..", "dist");
const API = { host: "127.0.0.1", port: 48787 };
const TYPES: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".json": "application/json",
  ".wasm": "application/wasm", ".mp3": "audio/mpeg", ".wav": "audio/wav",
};

test.use({
  launchOptions: {
    args: [
      "--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader",
      `--host-resolver-rules=MAP ${LAN_HOST} 127.0.0.1`,
    ],
  },
});

let server: Server | undefined;
let origin = "";

test.beforeAll(async () => {
  if (!existsSync(join(DIST, "index.html"))) throw new Error("Run `npm run build` before this test.");
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname.startsWith("/api/")) {
      // Stand in for the deployment's reverse proxy: forward to the API as a same-origin call.
      const headers = { ...req.headers, host: `${API.host}:${API.port}` };
      for (const key of ["origin", "referer"]) if (headers[key]) headers[key] = `http://${API.host}:${API.port}/`;
      const upstream = request({ ...API, path: req.url, method: req.method, headers }, (reply) => {
        res.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(res);
      });
      upstream.on("error", () => res.writeHead(502).end());
      req.pipe(upstream);
      return;
    }
    const file = normalize(join(DIST, decodeURIComponent(url.pathname)));
    const target = file.startsWith(DIST) && existsSync(file) ? file : join(DIST, "index.html");
    void stat(target).then((info) => {
      const path = info.isDirectory() ? join(DIST, "index.html") : target;
      res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
      createReadStream(path).pipe(res);
    });
  });
  const listening = server;
  await new Promise<void>((done) => listening.listen(0, "127.0.0.1", done));
  origin = `http://${LAN_HOST}:${(listening.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  // beforeAll can fail before the server exists. Resolve at once so the real error is reported quickly.
  const running = server;
  if (running) await new Promise<void>((done) => running.close(() => done()));
});

function wavBytes(): Buffer {
  const frames = 11025,
    wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24);
  wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(12000 * Math.sin(i * 0.063)), 44 + i * 2);
  return wav;
}

test("studio imports, opens library audio and reopens projects on a LAN HTTP origin", async ({ browser }) => {
  test.slow();
  const context = await browser.newContext({ baseURL: origin });
  try {
    await context.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/#/studio");
    // The page really is an insecure context without randomUUID.
    expect(await page.evaluate(() => [window.isSecureContext, typeof crypto.randomUUID])).toEqual([false, "undefined"]);

    // Local WAV import, once the audio engine is up: an import before that is ignored.
    await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
    await page.getByLabel("Import audio files").setInputFiles({ name: "Piano take.wav", mimeType: "audio/wav", buffer: wavBytes() });
    await expect(page.getByRole("heading", { name: "Piano take.wav" })).toBeVisible();
    await page.getByRole("button", { name: "Solo", exact: true }).click();

    // Portable project reopen in a clean context on the same LAN origin.
    const [portable] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Save", exact: true }).click(),
    ]);
    const [rendered] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export stereo WAV" }).click(),
    ]);
    const audio = await readFile((await rendered.path())!);
    const other = await browser.newContext({ baseURL: origin });
    try {
      await other.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
      const clean = await other.newPage();
      await clean.goto("/#/studio");
      await clean.getByLabel("Open portable project").setInputFiles((await portable.path())!);
      await clean.getByRole("button", { name: /^Piano take.wav ·/ }).click();
      await expect(clean.getByRole("button", { name: "Solo", exact: true })).toHaveAttribute("aria-pressed", "true");
      const [exported] = await Promise.all([
        clean.waitForEvent("download"),
        clean.getByRole("button", { name: "Export stereo WAV" }).click(),
      ]);
      expect((await readFile((await exported.path())!)).equals(audio)).toBe(true);
    } finally {
      await other.close();
    }

    // Library -> Studio.
    const roots = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/browse/enriched") && r.ok());
    await page.goto("/#/dashboard");
    await page.getByRole("link", { name: "Library", exact: true }).click();
    const root = (await (await roots).json()).entries[0].path as string;
    const wav = join(root, "lan-take.wav");
    await writeFile(wav, wavBytes());
    await page.getByRole("textbox", { name: "Library path to inspect" }).fill(wav);
    await page.getByRole("button", { name: "Inspect path" }).click();
    await page.getByRole("button", { name: "Audition lan-take.wav" }).click();
    await page.getByRole("button", { name: "Add to mix" }).click();
    await expect(page).toHaveURL(/studio\?path=.*lan-take.wav/);
    await expect(page.getByRole("heading", { name: "lan-take.wav", exact: true })).toBeVisible({ timeout: 20000 });
    expect(errors.filter((message) => /randomUUID/.test(message))).toEqual([]);
  } finally {
    await context.close();
  }
});
