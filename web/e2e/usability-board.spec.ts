// Board: row menu, X/Esc, bulk bar, open by mouse (usability plan Task 11, spec Calls 1 and 2,
// Review Focus 3 and 5). Changes web#11 and web#12 only, and puts each back.
import type { Locator, Page } from "@playwright/test";
import { boardRow, cursorOn, expect, issuePath, openWorkBoard, read, start, test } from "./helpers";

const WEB11 = "work/example/web/11";
const WEB12 = "work/example/web/12";
const fieldLine = (text: string, key: string) => text.split("\n").find((l) => l.startsWith(`${key}:`)) ?? "";
const field = (rel: string, key: string) => fieldLine(read(issuePath(rel)), key);

const menu = (page: Page): Locator => page.locator(".row-menu").first();
const item = (page: Page, label: string): Locator =>
  menu(page).locator(".kmenu-item", { has: page.locator(".row-menu-label", { hasText: new RegExp(`^${esc(label)}$`) }) });
const subItem = (page: Page, label: string): Locator =>
  page.locator(".row-menu").last().locator(".kmenu-item", {
    has: page.locator(".row-menu-label", { hasText: new RegExp(`^${esc(label)}$`) }),
  });
const bulkBar = (view: Locator): Locator => view.locator(".bulk-bar");

async function pick(page: Page, sub: string, label: string): Promise<void> {
  await item(page, sub).hover();
  await subItem(page, label).click();
  await expect(page.locator(".row-menu")).toHaveCount(0);
}

test("card menu has the spec's items with keys", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  await boardRow(view, "web#11").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  const rows = await menu(page)
    .locator(":scope > .kmenu-item")
    .evaluateAll((els) =>
      els.map((e) => `${e.querySelector(".row-menu-label")?.textContent ?? ""}|${e.querySelector(".kmenu-key")?.textContent ?? ""}`),
    );
  expect(rows.slice(0, 11)).toEqual([
    "Open|Enter",
    "Open beside|Ctrl+Enter",
    "To TODO…|t/T",
    "Move to column|m",
    "Priority|0–3",
    "Due…|d",
    "Estimate…|s",
    "Tags…|#",
    "Edit title|e",
    "Close|c",
    "Select|x",
  ]);
  // Move to repo… (a local issue with another local repo) and Delete… (local or unpushed), last.
  expect(rows.slice(11)).toEqual(["Move to repo…|", "Delete…|"]);
  // The menu moved the cursor to the card.
  await expect(boardRow(view, "web#11")).toHaveClass(/(^|\s)cursor(\s|$)/);
  await page.keyboard.press("Escape");
  await expect(page.locator(".row-menu")).toHaveCount(0);
});

test("Move to column ▸ doing moves web#11", async ({ page }) => {
  await start(page);
  const before = field(WEB11, "column");
  expect(before).toBe("column: todo");
  const view = await openWorkBoard(page);
  await boardRow(view, "web#11").click({ button: "right" });
  await pick(page, "Move to column", "doing");
  await expect.poll(() => field(WEB11, "column")).toBe("column: doing");
  await expect(view.locator('.board-col[data-column="doing"]').locator(".ref", { hasText: /^web#11$/ })).toBeVisible();

  await boardRow(view, "web#11").locator(".row-more").click();
  await pick(page, "Move to column", "todo");
  await expect.poll(() => field(WEB11, "column")).toBe(before);
  await expect(view.locator('.board-col[data-column="todo"]').locator(".ref", { hasText: /^web#11$/ })).toBeVisible();
});

test("Close then Reopen web#12 from the menu", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  await boardRow(view, "web#12").click({ button: "right" });
  await item(page, "Close").click();
  await expect.poll(() => field(WEB12, "closed")).toBe("closed: true");
  await boardRow(view, "web#12").click({ button: "right" });
  await item(page, "Reopen").click();
  await expect.poll(() => field(WEB12, "closed")).toBe("closed: false");
});

test("X selects all shown, the bulk bar appears, Esc clears", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  await cursorOn(boardRow(view, "web#11"));
  const shown = await view.locator(".issue-row").count();
  expect(shown).toBeGreaterThan(1);
  await page.keyboard.press("Shift+X");
  await expect(view.locator(".issue-row.selected")).toHaveCount(shown);
  await expect(bulkBar(view)).toBeVisible();
  await expect(bulkBar(view).locator(".bulk-count")).toHaveText(`${shown} selected`);
  await page.keyboard.press("Escape");
  await expect(view.locator(".issue-row.selected")).toHaveCount(0);
  await expect(bulkBar(view)).toHaveCount(0);
  // X again selects all, and X once more clears.
  await page.keyboard.press("Shift+X");
  await expect(view.locator(".issue-row.selected")).toHaveCount(shown);
  await page.keyboard.press("Shift+X");
  await expect(view.locator(".issue-row.selected")).toHaveCount(0);
});

test("on a selection the menu says how many", async ({ page }) => {
  await start(page);
  const p11 = field(WEB11, "priority");
  const p12 = field(WEB12, "priority");
  const view = await openWorkBoard(page);
  for (const ref of ["web#11", "web#12"])
    await boardRow(view, ref).locator(".issue-title").click({ modifiers: ["ControlOrMeta"] });
  await expect(view.locator(".issue-row.selected")).toHaveCount(2);
  await expect(bulkBar(view).locator(".bulk-count")).toHaveText("2 selected");

  await boardRow(view, "web#12").click({ button: "right" });
  await expect(menu(page).locator(".row-menu-head")).toHaveText("2 selected");
  await expect(item(page, "Open")).toHaveCount(0);
  await pick(page, "Priority", "!");
  await expect.poll(() => [field(WEB11, "priority"), field(WEB12, "priority")]).toEqual(["priority: 1", "priority: 1"]);
  await expect(view.locator(".issue-row.selected")).toHaveCount(2);

  // Back to their old priorities (both had none).
  expect([p11, p12].every((p) => p === "" || p === "priority: 0")).toBe(true);
  await boardRow(view, "web#11").click({ button: "right" });
  await pick(page, "Priority", "none");
  await expect.poll(() => [field(WEB11, "priority"), field(WEB12, "priority")]).toEqual([p11, p12]);
});

test("double-click opens the issue and writes nothing", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const before = read(issuePath(WEB11));
  const todoBefore = read("TODO.md");
  const row = boardRow(view, "web#11");
  // On the cursor card the first click of the two starts the title edit (Call 1).
  await cursorOn(row);
  await row.locator(".issue-title").dblclick();
  await expect(page.locator(".editor-view")).toBeVisible();
  await expect(page.locator(".editor input[id^='title-']")).toHaveValue("Focus ring contrast");
  // Give a stray write the time to land, then compare bytes.
  await page.waitForTimeout(500);
  expect(read(issuePath(WEB11))).toBe(before);
  expect(read("TODO.md")).toBe(todoBefore);
});

test("ctrl+click on the ref opens beside; ctrl+click on the title still selects", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const groups = page.locator(".group");
  const n = await groups.count();
  await boardRow(view, "web#12").locator(".issue-title").click({ modifiers: ["ControlOrMeta"] });
  await expect(boardRow(view, "web#12")).toHaveClass(/(^|\s)selected(\s|$)/);
  await expect(groups).toHaveCount(n);

  await boardRow(view, "web#11").locator("a.ref").click({ modifiers: ["ControlOrMeta"] });
  await expect(groups).toHaveCount(n + 1);
  await expect(groups.last().locator(".editor-view")).toBeVisible();
  await expect(groups.last().locator(".editor input[id^='title-']")).toHaveValue("Focus ring contrast");
  // The ref's click never reached the row: web#11 is not selected, web#12 still is.
  await expect(boardRow(view, "web#11")).not.toHaveClass(/(^|\s)selected(\s|$)/);
  await expect(boardRow(view, "web#12")).toHaveClass(/(^|\s)selected(\s|$)/);
});

test("the ContextMenu key opens it on the cursor card", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  await cursorOn(boardRow(view, "web#12"));
  await page.keyboard.press("ContextMenu");
  await expect(menu(page)).toBeVisible();
  await expect(item(page, "Open")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".row-menu")).toHaveCount(0);
  // Keys work again: k moves the cursor off web#12 (cards with a priority sort above it).
  await page.keyboard.press("k");
  await expect(boardRow(view, "web#12")).not.toHaveClass(/(^|\s)cursor(\s|$)/);
  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
});

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
