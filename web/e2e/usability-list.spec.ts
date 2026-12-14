// List rows by mouse (usability plan Task 12): the row menu on one row and on a selection, Delete…
// through the bulk bar's confirmation, double-click and the ref link open the issue, and the menu
// key on a cursor row that had to be scrolled to. Writes web#4, mgmt#3 and mgmt#5 only, each set back.
import type { Locator, Page } from "@playwright/test";
import fs from "node:fs";
import { cursorOn, expect, file, issuePath, listRow, openView, read, revealListRow, start, tab, test, viewOf } from "./helpers";

async function openList(page: Page, ws: "home" | "work"): Promise<Locator> {
  // The menu offers the list of the workspace in use (home is the default).
  if (ws === "work") await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, `${ws} list`);
  await expect(tab(page, `${ws} list`)).toBeVisible();
  const view = await viewOf(page, `${ws} list`);
  await expect(view.locator(".list-row").first()).toBeVisible();
  return view;
}

const menu = (page: Page) => page.locator(".row-menu").first();

/** A menu item by its label (its key is a separate cell), in the menu or an open submenu. */
const item = (page: Page, label: string): Locator =>
  page
    .locator(".row-menu .kmenu-item")
    .filter({ has: page.locator(".row-menu-label", { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) });

async function pick(page: Page, row: Locator, path: string[]): Promise<void> {
  await row.locator(".issue-title").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  for (const [i, label] of path.entries()) {
    const it = item(page, label);
    if (i < path.length - 1) await it.hover();
    await it.click();
  }
  await expect(page.locator(".row-menu")).toHaveCount(0);
}

/** The file without its `updated:` line, which every write stamps anew. */
const body = (text: string) => text.replace(/\nupdated: .*\n/, "\n");

test("Move to column for one row without selecting it", async ({ page }) => {
  await start(page);
  const view = await openList(page, "work");
  const p = issuePath("work/example/web/4");
  const before = read(p);
  const row = listRow(view, "Table header sticks under navbar");
  await revealListRow(view, row);

  await pick(page, row, ["Move to column", "backlog"]);
  await expect.poll(() => read(p)).not.toBe(before);
  // The row moves to its column's place in the order: with the issues earlier specs add it can be
  // outside the rendered rows.
  await revealListRow(view, row);
  await expect(row.locator(".list-column")).toContainText("backlog");
  await expect(view.locator(".list-row.selected")).toHaveCount(0);
  await expect(page.locator(".bulk")).toHaveCount(0);

  await pick(page, row, ["Move to column", "doing"]);
  await expect.poll(() => body(read(p))).toBe(body(before));
  await revealListRow(view, row);
  await expect(row.locator(".list-column")).toContainText("doing");
});

test("on a selection: 2 selected, Priority applies to both", async ({ page }) => {
  await start(page);
  const view = await openList(page, "home");
  const paths = ["home/misc/mgmt/3", "home/misc/mgmt/5"].map(issuePath);
  const before = paths.map(read);
  const r3 = listRow(view, "Book dentist");
  const r5 = listRow(view, "Fix bike brakes");
  await r3.locator(".list-check input").click();
  await r5.locator(".list-check input").click();

  await r3.locator(".issue-title").click({ button: "right" });
  await expect(menu(page).locator(".row-menu-head")).toHaveText("2 selected");
  // Single-row items are left out on a selection (Call 2).
  await expect(item(page, "Open")).toHaveCount(0);
  await item(page, "Priority").hover();
  await item(page, "!!").click();
  for (const p of paths) await expect.poll(() => read(p)).toContain("\npriority: 2\n");
  await expect(view.locator(".list-row.selected")).toHaveCount(2);

  await pick(page, r5, ["Priority", "none"]);
  for (const [i, p] of paths.entries()) await expect.poll(() => body(read(p))).toBe(body(before[i]));
});

test("Delete… on one row asks the bulk bar's confirmation", async ({ page }) => {
  await start(page);
  const view = await openList(page, "home");
  const p = issuePath("home/misc/mgmt/5");
  const before = read(p);

  await pick(page, listRow(view, "Fix bike brakes"), ["Delete…"]);
  const confirm = page.locator(".bulk-confirm");
  await expect(confirm).toContainText("Delete 1 issue?");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  expect(fs.existsSync(file(p))).toBe(true);
  expect(read(p)).toBe(before);
});

test("double-click opens the issue and writes nothing", async ({ page }) => {
  await start(page);
  const view = await openList(page, "home");
  const p = issuePath("home/misc/mgmt/3");
  const before = read(p);
  const todoBefore = read("TODO.md");
  const row = listRow(view, "Book dentist");
  await cursorOn(row);

  // On the cursor row the second click starts a title edit; the double-click cancels it.
  await row.locator(".issue-title").dblclick();
  await expect(tab(page, "mgmt#3")).toBeVisible();
  await expect(page.locator("input.quick-input.issue-title")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(read(p)).toBe(before);
  expect(read("TODO.md")).toBe(todoBefore);
});

test("middle-click on the ref opens beside", async ({ page }) => {
  await start(page);
  const view = await openList(page, "home");
  const groups = await page.locator(".group").count();
  const row = listRow(view, "Sort tax papers");

  await row.locator("a.ref").click({ button: "middle" });
  await expect(page.locator(".group")).toHaveCount(groups + 1);
  await expect(page.locator(".group").last().locator(".tab-title")).toContainText(["mgmt#4"]);
  // The list stays where it was, its cursor untouched by the ref.
  await expect(tab(page, "home list")).toBeVisible();
  await expect(row).not.toHaveClass(/(^|\s)cursor(\s|$)/);
});

test("Shift+F10 on the cursor row after scrolling", async ({ page }) => {
  await start(page);
  const view = await openList(page, "work");
  await cursorOn(view.locator(".list-row").first());
  for (let i = 0; i < 30; i++) await page.keyboard.press("j");
  const cur = view.locator(".list-row.cursor");
  await expect(cur).toHaveCount(1);
  const scroll = view.locator(".list-scroll");
  expect(await scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  const rowBox = (await cur.boundingBox())!;
  const menuBox = (await menu(page).boundingBox())!;
  // At that row: opened at its bottom edge, below it or (no room below) flipped up from there.
  const edge = rowBox.y + rowBox.height;
  const below = Math.abs(menuBox.y - edge) < 8;
  const above = Math.abs(menuBox.y + menuBox.height - edge) < 8;
  expect(below || above, `menu at ${menuBox.y}, row at ${rowBox.y}`).toBe(true);
  await expect(item(page, "Open")).toBeVisible();

  // Escape closes it and gives the keys back.
  const at = await cur.getAttribute("data-address");
  await page.keyboard.press("Escape");
  await expect(page.locator(".row-menu")).toHaveCount(0);
  await page.keyboard.press("j");
  await expect(cur).not.toHaveAttribute("data-address", at!);
});
