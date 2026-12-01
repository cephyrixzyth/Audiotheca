import { expect, test } from "@playwright/test";
import { join } from "node:path";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
});

test("scan library root opens a folder picker and fills the chosen folder", async ({ page }) => {
  const rootsResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname.endsWith("/security/library-roots") && response.ok(),
  );
  await page.goto("/#/scan");
  const root = ((await (await rootsResponse).json()).roots as string[])[0];

  const field = page.getByRole("textbox", { name: "Library root", exact: true });
  // The field is seeded from the configured root once it loads.
  await expect(field).toHaveValue(root);
  // The picker opens at the folder already in the field.
  await field.fill(join(root, "archives"));
  await page.getByRole("button", { name: "Choose library root folder" }).click();
  const opened = page.getByRole("dialog", { name: "Choose library root" });
  await expect(opened.getByText(join(root, "archives"), { exact: true })).toBeVisible();
  await opened.getByRole("button", { name: "Cancel" }).click();
  await expect(field).toHaveValue(join(root, "archives"));

  // With an empty field it starts at the configured roots.
  await field.fill("");
  await page.getByRole("button", { name: "Choose library root folder" }).click();

  const picker = page.getByRole("dialog", { name: "Choose library root" });
  await expect(picker).toBeVisible();
  // Configured roots are listed first; open the library root, then a subfolder.
  await picker.getByRole("button", { name: "Open library", exact: true }).click();
  await picker.getByRole("button", { name: "Open a", exact: true }).click();
  await picker.getByRole("button", { name: "Open AcmeAudio", exact: true }).click();
  await expect(picker.getByText(join(root, "a", "AcmeAudio"), { exact: true })).toBeVisible();
  // Up returns to the parent folder.
  await picker.getByRole("button", { name: "Parent folder" }).click();
  await expect(picker.getByText(join(root, "a"), { exact: true })).toBeVisible();
  await picker.getByRole("button", { name: "Use this folder" }).click();

  await expect(picker).toBeHidden();
  await expect(field).toHaveValue(join(root, "a"));
});

test("extra scan roots picker appends instead of replacing", async ({ page }) => {
  const rootsResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname.endsWith("/security/library-roots") && response.ok(),
  );
  await page.goto("/#/scan");
  const root = ((await (await rootsResponse).json()).roots as string[])[0];
  const extra = page.getByRole("textbox", { name: "Extra scan roots" });
  await extra.fill("X:\\existing");
  await page.getByRole("button", { name: "Add extra scan root folder" }).click();
  const picker = page.getByRole("dialog", { name: "Add extra scan root" });
  await picker.getByRole("button", { name: "Open library", exact: true }).click();
  await picker.getByRole("button", { name: "Open archives", exact: true }).click();
  await picker.getByRole("button", { name: "Use this folder" }).click();
  await expect(extra).toHaveValue(`X:\\existing\n${join(root, "archives")}`);
});

test("first-run library folder has a folder picker", async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem("audiotheca.firstRunComplete"));
  let root = "";
  // Report the roots as unconfigured so the welcome wizard opens; listing still uses the real roots.
  await page.route("**/api/security/library-roots", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    root = body.roots[0];
    await route.fulfill({ response, json: { ...body, configured: false } });
  });
  await page.goto("/#/dashboard");
  const wizard = page.getByRole("dialog", { name: "Welcome to Audiotheca" });
  await expect(wizard).toBeVisible();
  // The wizard pre-fills the current root, so the picker opens there.
  await expect(wizard.getByRole("textbox", { name: "Library root" })).toHaveValue(root);
  await wizard.getByRole("button", { name: "Choose library folder" }).click();
  const picker = page.getByRole("dialog", { name: "Choose library folder" });
  await expect(picker.getByText(root, { exact: true })).toBeVisible();
  await picker.getByRole("button", { name: "Open a", exact: true }).click();
  await picker.getByRole("button", { name: "Use this folder" }).click();
  await expect(picker).toBeHidden();
  await expect(wizard.getByRole("textbox", { name: "Library root" })).toHaveValue(join(root, "a"));
});
