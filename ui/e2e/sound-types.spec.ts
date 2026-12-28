import { expect, test } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

/** A 16-bit mono WAV of a decaying low sine: a kick drum to the ear and to the rules. */
function kickWav(): Buffer {
  const rate = 22050;
  const n = Math.round(rate * 0.5);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const phase = 2 * Math.PI * (50 * t + 3 * (1 - Math.exp(-t / 0.05)));
    data.writeInt16LE(Math.round(Math.sin(phase) * Math.exp(-t / 0.12) * 30000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test("suggests a sound-type tag heard in the audio and adds it on click", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.getByRole("status").filter({ hasText: /\d+ of \d+ items/ })).toBeVisible();
  const root = (await page.getByTitle(/[\\/]library$/).first().getAttribute("title")) ?? "";
  expect(root).toMatch(/library$/);
  const folder = join(root, "zz-sound-types");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "untitled 7.wav"), kickWav());
  try {
    const search = page.getByRole("searchbox", { name: "Search paths" });
    await search.fill("untitled 7");
    await search.press("Enter");
    await page.locator("button.linkish-btn", { hasText: /^untitled 7\.wav$/ }).click();
    const suggestions = page.getByRole("group", { name: "Suggested tags" }).or(page.getByLabel("Suggested tags"));
    const add = suggestions.getByRole("button", { name: "Add suggested tag kick" });
    await expect(add).toBeVisible();
    await add.click();
    await expect(page.getByRole("button", { name: "Remove tag kick" })).toBeVisible();
    await expect(add).toHaveCount(0);

    // Several files at once: suggestions arrive as changes to review in the tag grid.
    writeFileSync(join(folder, "untitled 8.wav"), kickWav());
    await search.fill("untitled");
    await search.press("Enter");
    await page.locator("button.linkish-btn", { hasText: /^untitled 7\.wav$/ }).click();
    await page.locator("button.linkish-btn", { hasText: /^untitled 8\.wav$/ }).click({ modifiers: ["Shift"] });
    await page.getByRole("button", { name: "Suggest tags…" }).click();
    const grid = page.getByRole("dialog", { name: /Edit tags on 2 items/ });
    await expect(grid.getByLabel("Tags for untitled 8.wav")).toHaveValue(/kick/);
    await expect(grid.getByRole("status")).toHaveText("2 items will change");
    await grid.getByRole("button", { name: "Cancel" }).click();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
