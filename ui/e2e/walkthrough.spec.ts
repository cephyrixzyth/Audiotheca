import { expect, test, type Page } from "@playwright/test";

/** Act like a person's browser: the tour is only offered on its own when no webdriver is driving the page. */
async function asPerson(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
    localStorage.setItem("audiotheca.firstRunComplete", "1");
  });
}

test("the tour is offered on first load and skipping it is remembered", async ({ page }) => {
  await asPerson(page);
  await page.goto("/#/dashboard");
  const tour = page.getByRole("dialog", { name: "Welcome to Audiotheca" });
  await expect(tour).toBeVisible();
  await expect(tour.getByRole("button", { name: "Show me around" })).toBeVisible();
  await tour.getByRole("button", { name: "Skip the tour" }).click();
  await expect(tour).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("audiotheca.walkthrough") ?? "{}"));
  expect(saved.outcome).toBe("skipped");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Library workspace" })).toBeVisible();
  await expect(page.locator(".walkthrough-card")).toHaveCount(0);
});

test("the admin tour walks every section and can be replayed from Help", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/help");
  // Automated browsers are never offered the tour on their own.
  await expect(page.getByRole("region", { name: "Audiotheca help" })).toBeVisible();
  await expect(page.locator(".walkthrough-card")).toHaveCount(0);
  await page.getByRole("button", { name: /Take the app tour/ }).click();
  const card = page.locator(".walkthrough-card");
  await expect(card.getByRole("heading", { name: "Welcome to Audiotheca" })).toBeVisible();
  await card.getByRole("button", { name: "Show me around" }).click();

  const expected: Array<[string, RegExp]> = [
    ["The main sections", /#\/dashboard|#\/help/],
    ["Dashboard", /#\/dashboard/],
    ["Library", /#\/library/],
    ["Scan", /#\/scan/],
    ["Review queues", /#\/review\/investigation/],
    ["Studio", /#\/studio/],
    ["Search commands", /#\/studio/],
    ["Make it yours", /#\/studio/],
    ["Library folders", /#\/studio/],
    ["Live changes", /#\/scan/],
    ["System", /#\/system\/environment/],
    // The test server has no accounts yet, so an admin is shown where to turn sign-in on.
    ["Share it safely", /#\/system\/environment/],
  ];
  for (const [title, url] of expected) {
    await expect(card.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(page).toHaveURL(url);
    if (title !== "Live changes") await expect(page.locator(".walkthrough-ring")).toBeVisible();
    await page.keyboard.press("ArrowRight");
  }
  await expect(card.getByRole("heading", { name: "You're all set" })).toBeVisible();
  await expect(page).toHaveURL(/#\/help/);
  await card.getByRole("button", { name: "Back" }).click();
  await expect(card.getByRole("heading", { name: "Share it safely" })).toBeVisible();
  await card.getByRole("button", { name: "Next" }).click();
  await card.getByRole("button", { name: "Finish" }).click();
  await expect(card).toHaveCount(0);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("audiotheca.walkthrough") ?? "{}"));
  expect(saved.outcome).toBe("finished");
});

test("the tour opens from the command palette and Escape closes it", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/dashboard");
  await expect(page.getByRole("heading", { name: "Library workspace" })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.keyboard.type("app tour");
  await page.keyboard.press("Enter");
  const card = page.locator(".walkthrough-card");
  await expect(card.getByRole("heading", { name: "Welcome to Audiotheca" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
});

test("a tour step opens its page once and leaves the browser history alone", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/help");
  await page.getByRole("button", { name: /Take the app tour/ }).click();
  const card = page.locator(".walkthrough-card");
  await card.getByRole("button", { name: "Show me around" }).click();
  await card.getByRole("button", { name: "Next" }).click();
  await expect(card.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page).toHaveURL(/#\/dashboard/);
  const before = await page.evaluate(() => history.length);
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => history.length)).toBe(before);
});
