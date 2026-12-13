// Top bar buttons, split aside, dock tooltips (usability plan Task 8, spec Call 6). Changes web#9
// only: one priority edit, undone by the Undo button.
import type { Locator, Page } from "@playwright/test";
import { boardRow, dockTab, expect, issuePath, openWorkBoard, read, start, tab, test, viewOf } from "./helpers";

const WEB9 = "work/example/web/9";
const bar = (page: Page): Locator => page.locator(".topbar");
const button = (page: Page, name: string): Locator => bar(page).getByRole("button", { name, exact: true });
/** The issue file without its `updated:` line (an undo writes the file again, so it moves). */
const content = (): string => read(issuePath(WEB9)).replace(/^updated: .*$/m, "");
const overlay = (page: Page): Locator => page.getByRole("dialog", { name: "Keys" });

test("New opens the new-issue dialog", async ({ page }) => {
  await start(page);
  await expect(button(page, "New")).toHaveAttribute("title", "New issue (n)");
  await button(page, "New").click();
  const d = page.getByRole("dialog", { name: "New issue" });
  await expect(d).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(d).toBeHidden();
});

test("Search opens the all-issues search", async ({ page }) => {
  await start(page);
  await expect(button(page, "Search")).toHaveAttribute("title", "Search all issues (F)");
  await button(page, "Search").click();
  await expect(tab(page, "all list")).toBeVisible();
  const id = (await tab(page, "all list").getAttribute("data-tab-id")) as string;
  await expect(page.locator(`#search-${id}`)).toBeFocused();
});

test("Undo tooltip names the operation, and Undo undoes it", async ({ page }) => {
  await start(page);
  const before = content();
  expect(before).not.toMatch(/^priority: 2$/m);
  const view = await openWorkBoard(page);
  await boardRow(view, "web#9").locator(".ref").click();
  await expect(page.locator(".pv-issue .pv-fields")).toBeVisible();
  await page.locator(".pv-issue .pv-fields .quick-prio").click();
  await page.getByRole("menuitem", { name: /^2/ }).click();
  await expect.poll(() => read(issuePath(WEB9))).toMatch(/^priority: 2$/m);

  const undo = button(page, "Undo");
  await expect(undo).toHaveAttribute("title", "Undo your last operation (Ctrl+Z)");
  await undo.hover();
  await expect(undo).toHaveAttribute("title", /^Undo: edit web#9: priority \(Ctrl\+Z\)$/);
  await expect(undo).toHaveAttribute("aria-disabled", "false");
  await undo.click();
  await expect.poll(content).toBe(before);
});

test("Undo says why when there is nothing to undo", async ({ page }) => {
  await page.route("**/api/log?*", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: [], next_before: null }) }),
  );
  await start(page);
  const undo = button(page, "Undo");
  await undo.hover();
  await expect(undo).toHaveAttribute("aria-disabled", "true");
  await expect(undo).toHaveAttribute("title", /^Nothing of yours to undo/);
});

test("? toggles the overlay", async ({ page }) => {
  await start(page);
  const keys = button(page, "Keys");
  await expect(keys).toHaveAttribute("title", "Keys (?)");
  await keys.click();
  await expect(overlay(page)).toBeVisible();
  await expect(keys).toHaveAttribute("aria-pressed", "true");
  await keys.click();
  await expect(overlay(page)).toHaveCount(0);
  await expect(keys).toHaveAttribute("aria-pressed", "false");
});

test("split aside moves the tab to a new group", async ({ page }) => {
  await start(page);
  await openWorkBoard(page);
  await expect(page.locator(".group")).toHaveCount(2);
  const g2 = page.locator(".group").nth(1);
  await expect(g2.locator(".tab-title")).toHaveText(["home board", "work board"]);
  const split = g2.getByRole("button", { name: "Split aside" });
  await expect(split).toHaveAttribute("title", "Split aside (Ctrl+\\)");
  await split.click();
  await expect(page.locator(".group")).toHaveCount(3);
  await expect(page.locator(".group").nth(1).locator(".tab-title")).toHaveText(["home board"]);
  await expect(page.locator(".group").nth(2).locator(".tab-title")).toHaveText(["work board"]);
  await expect(await viewOf(page, "work board")).toBeVisible();
});

test("dock tabs name their keys", async ({ page }) => {
  await start(page);
  await expect(dockTab(page, "Log")).toHaveAttribute("title", "Log (L)");
  await expect(dockTab(page, "Preview")).toHaveAttribute("title", "Preview (P)");
  await expect(page.locator(".dock-strip").getByRole("button", { name: /dock$/ })).toHaveAttribute(
    "title",
    /^(Hide|Show) the dock \(Ctrl\+J\)$/,
  );
});

async function fitsOneLine(page: Page): Promise<void> {
  const pull = (await button(page, "Pull").boundingBox())!;
  // Buttons and the indicators (edits to push, list edits waiting) when they show.
  const boxes = await bar(page)
    .locator("button, .to-push, .list-edits")
    .evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })));
  expect(boxes.length).toBeGreaterThan(6);
  for (const b of boxes) {
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.w).toBeLessThanOrEqual(1280);
    // On the Pull button's line: vertical centres within a few pixels.
    expect(Math.abs(b.y + b.h / 2 - (pull.y + pull.height / 2))).toBeLessThan(4);
  }
  const fits = await bar(page).evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(fits).toBe(true);
}

test("top bar fits one line at 1280 px", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  await fitsOneLine(page);
});

test("top bar fits one line at 1280 px with edits to push and list edits waiting", async ({ page }) => {
  // The fixture is local-only (nothing to push) and its lists are clean: mock both indicators.
  await page.route(
    (url) => url.pathname === "/api/issues",
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      for (const s of body.issues.slice(0, 12)) Object.assign(s, { local: false, unpushed: ["title"] });
      await route.fulfill({ response: res, json: body });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/state",
    async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), pending: 12 } });
    },
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  await expect(bar(page).locator(".to-push")).toHaveText("12 to push");
  await expect(bar(page).locator(".list-edits")).toContainText("12 list edits waiting");
  await fitsOneLine(page);
});
