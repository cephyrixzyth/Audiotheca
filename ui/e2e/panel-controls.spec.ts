import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("dashboard panels share the panel controls, hide, and come back from the Panels list", async ({ page }) => {
  await page.goto("/#/dashboard");
  await page.getByRole("button", { name: "Run analysis" }).click();
  const panel = page.locator("section.ui-panel").filter({ has: page.getByRole("heading", { name: "Library throughput" }) });
  const controls = panel.locator('[data-panel-controls="Library throughput"]');
  await expect(controls).toBeVisible();

  // Controls sit after the title, in the shared order.
  const labels = await controls.locator("button").evaluateAll((buttons) =>
    buttons.filter((b) => (b as HTMLElement).offsetParent).map((b) => b.getAttribute("aria-label")));
  expect(labels).toEqual([
    "Move Library throughput up", "Move Library throughput down", "Change width of Library throughput",
    "Collapse Library throughput", "Open Library throughput in its own window", "Hide Library throughput",
  ]);
  const titleFirst = await panel.locator("header").evaluate((header) =>
    header.querySelector("h3")!.compareDocumentPosition(header.querySelector("[data-panel-controls]")!) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(titleFirst).toBeTruthy();

  await controls.getByRole("button", { name: "Hide Library throughput" }).click();
  await expect(panel).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Run analysis" }).click();
  await expect(page.getByRole("heading", { name: "Library throughput" })).toHaveCount(0);

  await page.getByRole("button", { name: "Arrange panels" }).click();
  await page.getByRole("group", { name: "Panels" }).getByLabel("Library throughput").check();
  await expect(page.getByRole("heading", { name: "Library throughput" })).toBeVisible();
});

test("narrow panels fold their controls into one menu", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/#/dashboard");
  await page.getByRole("button", { name: "Run analysis" }).click();
  const panel = page.locator("section.ui-panel").first();
  const menu = panel.getByRole("button", { name: /^Panel actions for / });
  const width = await panel.evaluate((element) => element.getBoundingClientRect().width);
  if (width > 300) test.skip(true, "panel is wider than the fold point at this size");
  await expect(menu).toBeVisible();
  await menu.click();
  await expect(page.getByRole("menuitem", { name: /^Move .* down$/ })).toBeVisible();
});

test("Studio panels can be hidden from their header and restored from Layouts", async ({ page }) => {
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  const inspector = page.locator('[data-studio-panel="inspector"]');
  await expect(inspector).toBeVisible();
  await inspector.getByRole("button", { name: "Hide Inspector" }).click();
  await expect(inspector).toHaveCount(0);
  await page.getByText("Layouts", { exact: true }).click();
  await page.locator(".daw-panel-visibility").getByLabel("Inspector").check();
  await expect(inspector).toBeVisible();
});

test("the label choice hides panel descriptions and button text, or shows them on hover", async ({ page }) => {
  await page.goto("/#/system/environment?workspace=workspace");
  const labels = page.locator("section.ui-panel").filter({ has: page.getByRole("heading", { name: "Look and density", exact: true }) });
  const subtitle = labels.locator(".section-header-text p");
  const searchText = page.locator(".workspace-search > span");
  await expect(subtitle).toBeVisible();

  await labels.getByRole("group", { name: "Labels" }).getByLabel(/^Hidden/).check();
  await expect(page.locator("html")).toHaveAttribute("data-labels", "hidden");
  await expect(searchText).toHaveCSS("position", "absolute");
  await expect(page.getByRole("button", { name: /^Search / })).toHaveAttribute("title", /Search commands/);

  await labels.getByRole("group", { name: "Labels" }).getByLabel(/^On hover or focus/).check();
  await page.mouse.move(5, 5);
  await expect(searchText).toHaveCSS("position", "absolute");
  await page.getByRole("button", { name: /^Search / }).hover();
  await expect(searchText).not.toHaveCSS("position", "absolute");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-labels", "hover");
  await page.getByRole("button", { name: /^Search / }).click();
  await page.getByRole("combobox", { name: "Command search" }).fill("Labels: Shown");
  await page.getByRole("option", { name: /Labels: Shown/ }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-labels", /.+/);
});

test("a panel opens in its own window, follows the theme, and returns when that window closes", async ({ page }) => {
  await page.goto("/#/dashboard");
  await page.getByRole("button", { name: "Run analysis" }).click();
  const panel = page.locator("section.ui-panel").filter({ has: page.getByRole("heading", { name: "Library throughput" }) });
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    panel.getByRole("button", { name: "Open Library throughput in its own window" }).click(),
  ]);
  await expect(popup.getByRole("heading", { name: "Library throughput" })).toBeVisible();
  await expect(panel.getByRole("status")).toContainText("open in its own window");
  const before = await popup.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await page.getByRole("button", { name: "Select UI theme" }).click();
  await page.getByRole("menuitem", { name: "Paper Archive", exact: true }).click();
  await expect.poll(() => popup.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe(before);

  await popup.close();
  await expect(panel.getByRole("status")).toHaveCount(0);
  await expect(panel.getByText("Library throughput", { exact: true })).toBeVisible();
});

test("a Studio panel stays live in its own window", async ({ page }) => {
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  const inspector = page.locator('[data-studio-panel="inspector"]');
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    inspector.getByRole("button", { name: "Open Inspector in its own window" }).click(),
  ]);
  await expect(popup.getByRole("heading", { name: "Inspector" })).toBeVisible();
  await page.getByRole("button", { name: /^Glass keys/ }).first().click();
  await expect(popup.getByText("Glass keys").first()).toBeVisible();
  await inspector.getByRole("button", { name: "Bring it back" }).click();
  await expect(inspector.getByRole("button", { name: "Open Inspector in its own window" })).toBeVisible();
});

test("a blocked window leaves the panel in place and says so", async ({ page }) => {
  await page.addInitScript(() => { window.open = () => null; });
  await page.goto("/#/dashboard");
  await page.getByRole("button", { name: "Run analysis" }).click();
  const panel = page.locator("section.ui-panel").filter({ has: page.getByRole("heading", { name: "Library throughput" }) });
  await panel.getByRole("button", { name: "Open Library throughput in its own window" }).click();
  await expect(panel.getByRole("alert")).toContainText("blocked a new window");
  await expect(panel.locator(".dash-panel-body")).toBeVisible();
});

test("a hidden dashboard panel comes back with Undo, and Arrange panels undoes a move", async ({ page }) => {
  await page.goto("/#/dashboard");
  await page.getByRole("button", { name: "Run analysis" }).click();
  const heading = page.getByRole("heading", { name: "Library throughput" });
  await page.locator('[data-panel-controls="Library throughput"]').getByRole("button", { name: "Hide Library throughput" }).click();
  await expect(heading).toHaveCount(0);
  await page.getByLabel("Notifications").getByRole("button", { name: "Undo" }).click();
  await expect(heading).toBeVisible();

  const titles = () => page.locator("section.ui-panel h3").allTextContents();
  const before = await titles();
  await page.getByRole("button", { name: "Arrange panels" }).click();
  const undo = page.getByRole("button", { name: "Undo layout change" });
  await page.locator('[data-panel-controls="Library throughput"]').getByRole("button", { name: "Move Library throughput down" }).click();
  await expect.poll(titles).not.toEqual(before);
  await undo.click();
  await expect.poll(titles).toEqual(before);
});

test("Studio undoes the last layout change from Layouts and from the hide notice", async ({ page }) => {
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  const inspector = page.locator('[data-studio-panel="inspector"]');
  await inspector.getByRole("button", { name: "Hide Inspector" }).click();
  await expect(inspector).toHaveCount(0);
  await page.getByLabel("Notifications").getByRole("button", { name: "Undo" }).click();
  await expect(inspector).toBeVisible();

  await page.getByText("Layouts", { exact: true }).click();
  const undo = page.getByRole("button", { name: "Undo layout change" });
  await page.locator(".daw-panel-visibility").getByLabel("Inspector").uncheck();
  await expect(inspector).toHaveCount(0);
  await undo.click();
  await expect(inspector).toBeVisible();
  await expect(page.getByText("Last layout change undone.")).toBeVisible();
});
