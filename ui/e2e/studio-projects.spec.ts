import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("same-named browser files stay distinct in Recent projects", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const path = "/src/studio/projectIo.ts";
    const { listRecent, rememberRecent } = await import(path) as typeof import("../src/studio/projectIo");
    const root = await navigator.storage.getDirectory();
    const name = "Song.audiotheca";
    for (const folder of ["a", "b", "a"]) {
      const dir = await root.getDirectoryHandle(folder, { create: true });
      const handle = await dir.getFileHandle(name, { create: true });
      await rememberRecent({ kind: "handle", name, handle });
    }
    return (await listRecent()).map((r) => r.id);
  });
  expect(result).toHaveLength(2);
  expect(new Set(result).size).toBe(2);
});

test("decoded media and blobs stop growing beyond the undo horizon", async ({ page }) => {
  const samples = await page.evaluate(async () => {
    const model = "/src/studio/model.ts", files = "/src/studio/projectFile.ts", history = "/src/studio/history.ts";
    const encode = "/src/studio/encode.ts", media = "/src/studio/mediaRetention.ts";
    const { emptySession, newClip, newTrack } = await import(model) as typeof import("../src/studio/model");
    const { packProject, unpackProject } = await import(files) as typeof import("../src/studio/projectFile");
    const { History } = await import(history) as typeof import("../src/studio/history");
    const { encodeWav } = await import(encode) as typeof import("../src/studio/encode");
    const { releaseUnusedMedia } = await import(media) as typeof import("../src/studio/mediaRetention");
    const source = { id: "wav", name: "Test", duration: 0.1 };
    const track = newTrack("t", "Test", 0);
    track.clips = [newClip("c", source, 0)];
    const ctx = new OfflineAudioContext(2, 4410, 44100);
    const bank = new Map<string, AudioBuffer>(), assets = new Map<string, Blob>();
    let doc = emptySession();
    const h = new History<typeof doc>();
    const profile = [];
    for (let i = 1; i <= 500; i++) {
      const data = new Float32Array(4410);
      data[0] = i / 500;
      const wav = encodeWav([data, data], 44100);
      const portable = packProject({ ...emptySession(), tracks: [track], sources: [source] }, new Map([["wav", wav]]));
      const opened = await unpackProject(portable);
      for (const [id, blob] of opened.assets) {
        bank.set(id, await ctx.decodeAudioData(await blob.arrayBuffer()));
        assets.set(id, blob);
      }
      h.record(doc, "Open project", {});
      doc = opened.session;
      releaseUnusedMedia(bank, assets, doc, h, null, null);
      if (i === 201 || i === 300 || i === 500) {
        profile.push({
          buffers: bank.size, blobs: assets.size,
          pcm: [...bank.values()].reduce((sum, b) => sum + b.length * b.numberOfChannels * 4, 0),
          bytes: [...assets.values()].reduce((sum, b) => sum + b.size, 0),
        });
      }
    }
    return profile;
  });
  expect(samples[0]).toEqual({ buffers: 201, blobs: 201, pcm: 201 * 4410 * 8, bytes: 201 * (4410 * 4 + 44) });
  expect(samples[1]).toEqual(samples[0]);
  expect(samples[2]).toEqual(samples[0]);
});

test("an oversized import leaves the open session and device autosave unchanged", async ({ page }) => {
  const name = page.getByLabel("Project name", { exact: true });
  await name.fill("Keep me");
  await name.press("Enter");
  await expect(page.getByText("Autosaved on this device", { exact: true })).toBeVisible();
  await page.getByLabel("Import a project into this session").evaluate(async (input) => {
    const model = "/src/studio/model.ts", files = "/src/studio/projectFile.ts";
    const { emptySession, newTrack } = await import(model) as typeof import("../src/studio/model");
    const { packProject } = await import(files) as typeof import("../src/studio/projectFile");
    const tracks = Array.from({ length: 253 }, (_, i) => newTrack("t" + i, "Track " + i, i));
    const transfer = new DataTransfer();
    transfer.items.add(new File([packProject({ ...emptySession(), tracks }, new Map())], "More.audiotheca"));
    (input as HTMLInputElement).files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.getByText(/256 tracks.*257/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Rename project");
  await page.reload();
  await expect(name).toHaveValue("Keep me");
});

test("device autosaves pin queued blobs, reject unreadable edits and recover the previous revision", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const model = "/src/studio/model.ts", store = "/src/studio/store.ts", prefs = "/src/account/prefsSync.ts";
    const { emptySession, newTrack, newClip } = await import(model) as typeof import("../src/studio/model");
    const { StudioStore } = await import(store) as typeof import("../src/studio/store");
    const { accountNamespace } = await import(prefs) as typeof import("../src/account/prefsSync");
    const db = await StudioStore.open();
    await db.read();
    const audio = (id: string) => {
      const source = { id, name: id, duration: 1 };
      const track = newTrack(id, id, 0);
      track.clips = [newClip("clip", source, 0)];
      return { ...emptySession(), name: id, sources: [source], tracks: [track] };
    };
    const blobs = new Map([["one", new Blob(["one"])], ["two", new Blob(["two"])]]);
    const first = db.save(audio("one"), blobs);
    const second = db.save(audio("two"), blobs);
    blobs.clear();
    await Promise.all([first, second]);
    const tracks = Array.from({ length: 257 }, (_, i) => newTrack("t" + i, "Track " + i, i));
    const rejected = await db.save({ ...emptySession(), tracks }, blobs).then(() => "", (e) => e.message);
    const current = await db.read();
    const raw = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("audiotheca.spatial-studio" + accountNamespace());
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise<void>((resolve) => {
      const tx = raw.transaction("audio", "readwrite");
      tx.objectStore("audio").delete("two");
      tx.oncomplete = () => resolve();
    });
    const recovered = await db.read();
    await db.save({ ...emptySession(), name: "Good" }, blobs);
    await db.save(audio("broken"), new Map([["broken", new Blob(["not audio"])]]));
    const ids = await new Promise<IDBValidKey[]>((resolve) => {
      const keys = raw.transaction("audio").objectStore("audio").getAllKeys();
      keys.onsuccess = () => resolve(keys.result);
    });
    raw.close();
    db.close();
    return { rejected, current: current.session?.name, previous: await recovered.assets.get("one")?.text(), warning: recovered.warning, ids };
  });
  expect(result.rejected).toContain("256 tracks");
  expect(result.current).toBe("two");
  expect(result.previous).toBe("one");
  expect(result.warning).toContain("Recovered");
  expect(result.ids).toEqual(["broken"]);
  await page.reload();
  await expect(page.getByLabel("Project name", { exact: true })).toHaveValue("Good");
  await expect(page.getByText(/Recovered the previous device autosave/)).toBeVisible();
});

test("account project Undo and Redo save to the restored ID even with identical names", async ({ page }) => {
  const projects = ["first", "second"].map((id) => ({ id, name: "Song", size: 100, updated_at: 1, created_at: 1 }));
  const data = await page.evaluate(async (ids) => {
    const model = "/src/studio/model.ts", files = "/src/studio/projectFile.ts";
    const { emptySession, newTrack } = await import(model) as typeof import("../src/studio/model");
    const { packProject } = await import(files) as typeof import("../src/studio/projectFile");
    return Promise.all(ids.map(async (id) => {
      const doc = packProject({ ...emptySession(), name: id, tracks: [newTrack(id, id, 0)] }, new Map());
      return Array.from(new Uint8Array(await doc.arrayBuffer()));
    }));
  }, projects.map((p) => p.id));
  const writes: string[] = [];
  await page.route("**/api/me/projects**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/me/projects") return route.fulfill({ json: { projects } });
    const index = projects.findIndex(({ id }) => path.startsWith("/api/me/projects/" + id));
    if (index < 0) return route.abort();
    if (req.method() === "GET") return route.fulfill({ body: Buffer.from(data[index]) });
    if (req.method() !== "PUT") return route.abort();
    const manifest = JSON.parse(req.postDataBuffer()!.subarray(Buffer.byteLength("Audiotheca spatial project\n") + 4).toString());
    writes.push(projects[index].id + ":" + manifest.name);
    return route.fulfill({ json: projects[index] });
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  for (const [i, project] of projects.entries()) {
    await button("File menu").click();
    await page.getByRole("menuitem", { name: /^Open from / }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Open", exact: true }).nth(i).click();
    await expect(page.getByLabel("Project name", { exact: true })).toHaveValue(project.id);
  }
  await button("Undo").click();
  await expect(page.getByText("Account · Song")).toBeVisible();
  await button("Save").click();
  await expect.poll(() => writes).toEqual(["first:first"]);
  await button("Redo").click();
  await button("Save").click();
  await expect.poll(() => writes).toEqual(["first:first", "second:second"]);
});

test("Open, Undo, Save, Redo and Save write each document to its own file", async ({ page }) => {
  await page.evaluate(async () => {
    const model = "/src/studio/model.ts", files = "/src/studio/projectFile.ts";
    const { emptySession, newTrack } = await import(model) as typeof import("../src/studio/model");
    const { packProject, unpackProject } = await import(files) as typeof import("../src/studio/projectFile");
    const writes: string[] = [];
    const handles = ["A", "B"].map((id) => {
      const name = id + ".audiotheca";
      const doc = packProject({ ...emptySession(), name: id, tracks: [newTrack(id, "Track " + id, 0)] }, new Map());
      return {
        kind: "file", name, getFile: async () => new File([doc], name),
        createWritable: async () => ({
          write: async (blob: Blob) => writes.push(id + ":" + (await unpackProject(blob)).session.tracks[0].name),
          close: async () => {},
        }),
      };
    });
    Object.assign(window, {
      writes,
      showOpenFilePicker: async () => [handles.shift()],
      showSaveFilePicker: async () => { throw new Error("Unexpected Save As"); },
    });
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const writes = () => page.evaluate(() => (window as Window & { writes?: string[] }).writes);
  for (const id of ["A", "B"]) {
    await button("File menu").click();
    await page.getByRole("menuitem", { name: /^Open project/ }).click();
    await expect(button("Save")).toHaveAttribute("title", new RegExp("Save to " + id));
  }
  await button("Undo").click();
  await expect(button("Save")).toHaveAttribute("title", /Save to A/);
  await expect(page.getByText("File · A.audiotheca")).toBeVisible();
  await button("Save").click();
  await expect.poll(writes).toEqual(["A:Track A"]);
  await button("Redo").click();
  await expect(button("Save")).toHaveAttribute("title", /Save to B/);
  await expect(page.getByText("File · B.audiotheca")).toBeVisible();
  await button("Save").click();
  await expect.poll(writes).toEqual(["A:Track A", "B:Track B"]);
});
