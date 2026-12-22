// Review fixes of the usability work (spec docs/superpowers/specs/2026-12-13-web-usability-design.md):
// Ctrl+Enter opens the cursor row's issue beside; a double-click or right-click inside an open
// field keeps the field's own meaning; the "⋯" button hides no flag or column; the editor's tag
// field shows its selection. Writes nothing: every edit here is cancelled with Escape.
import type { Locator, Page } from "@playwright/test";
import {
  boardRow,
  cursorOn,
  expect,
  issuePath,
  listRow,
  openView,
  openWorkBoard,
  read,
  start,
  tab,
  test,
  todoRow,
  filterBox,
  viewOf,
} from "./helpers";

async function openHomeList(page: Page): Promise<Locator> {
  await openView(page, 1, "home list");
  await expect(tab(page, "home list")).toBeVisible();
  const view = await viewOf(page, "home list");
  await expect(view.locator(".list-row").first()).toBeVisible();
  return view;
}

/** Mocks /api/issues so the given issues carry flags (the fixture is local-only: nothing unpushed). */
async function mockFlags(page: Page, patch: Record<string, Record<string, unknown>>): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/issues",
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      for (const s of body.issues) if (patch[s.short_ref]) Object.assign(s, patch[s.short_ref]);
      await route.fulfill({ response: res, json: body });
    },
  );
}

/** The element is painted at its centre: nothing (the "⋯" button) lies on top of it, and the row
 *  does not clip it. */
async function uncovered(el: Locator): Promise<boolean> {
  return el.evaluate((e) => {
    const r = e.getBoundingClientRect();
    if (r.width === 0) return false;
    const row = e.closest(".row")!.getBoundingClientRect();
    if (r.right > row.right || r.left < row.left) return false;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && (hit === e || e.contains(hit));
  });
}

// --- 1. Ctrl+Enter: open beside --------------------------------------------------------------

test("Ctrl+Enter opens the cursor card beside the board; the menu item says Ctrl+Enter", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const groups = page.locator(".group");
  const n = await groups.count();
  await cursorOn(boardRow(view, "web#11"));
  await page.keyboard.press("Control+Enter");
  await expect(groups).toHaveCount(n + 1);
  await expect(groups.last().locator(".editor input[id^='title-']")).toHaveValue("Focus ring contrast");
  // The board stays where it was (Ctrl+\ would have moved its tab).
  await expect(tab(page, "work board")).toBeVisible();
  await expect(groups.nth(n - 1).locator(".tab-title")).toContainText(["work board"]);

  await boardRow(view, "web#12").click({ button: "right" });
  const beside = page.locator(".row-menu .kmenu-item", { hasText: "Open beside" });
  await expect(beside.locator(".kmenu-key")).toHaveText("Ctrl+Enter");
  await page.keyboard.press("Escape");
});

test("Ctrl+Enter opens beside from the list and the TODO; the overlay lists it", async ({ page }) => {
  await start(page);
  const groups = page.locator(".group");
  const n = await groups.count();
  await cursorOn(todoRow(page, "api#1"));
  await page.keyboard.press("Control+Enter");
  await expect(groups).toHaveCount(n + 1);
  // Its own group, split off right of the TODO's.
  await expect(groups.nth(1).locator(".tab-title")).toHaveText(["api#1"]);
  await expect(groups.nth(1).locator(".editor")).toBeVisible();
  await expect(groups.nth(0).locator(".tab-title")).toHaveText(["TODO"]);

  // Closed again: at three groups (the most there can be) beside means the next group, not a new one.
  await groups.nth(1).locator(".tab-close").click();
  await expect(groups).toHaveCount(n);
  const m = n;
  const view = await openHomeList(page);
  await cursorOn(listRow(view, "Book dentist"));
  await page.keyboard.press("Control+Enter");
  await expect(groups).toHaveCount(m + 1);
  await expect(groups.last().locator(".tab-title")).toHaveText(["mgmt#3"]);

  // The list's group (the second) focused again: the overlay shows the list's keys.
  await page.keyboard.press("Control+2");
  await page.locator(".topbar").getByRole("button", { name: "Keys", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Keys" })).toContainText("Ctrl+Enter");
});

test("Ctrl+Enter inside a text field is the field's, not open beside", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const groups = page.locator(".group");
  const n = await groups.count();
  await filterBox(page).focus();
  await page.keyboard.press("Control+Enter");
  await cursorOn(boardRow(view, "web#11"));
  await filterBox(page).focus();
  await page.keyboard.press("Control+Enter");
  await page.waitForTimeout(300);
  await expect(groups).toHaveCount(n);
});

// --- 2. Double-click inside an open field ----------------------------------------------------

async function typeThenDoubleClick(page: Page, row: Locator, cls: string): Promise<Locator> {
  await cursorOn(row);
  await page.keyboard.press("e");
  const input = row.locator(`input.${cls}`);
  await expect(input).toBeFocused();
  const before = await input.inputValue();
  await page.keyboard.press("End");
  await page.keyboard.type(" zzqq");
  await input.dblclick();
  await page.waitForTimeout(300);
  await expect(input).toBeVisible();
  await expect(input).toHaveValue(`${before} zzqq`);
  // The double-click did the field's thing: a word is selected.
  const selected = await input.evaluate((e: HTMLInputElement) => (e.selectionEnd ?? 0) - (e.selectionStart ?? 0));
  expect(selected).toBeGreaterThan(0);
  return input;
}

test("double-click in a card's open title field selects a word, the issue stays closed", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const before = read(issuePath("work/example/web/11"));
  const tabs = await page.locator(".tab").count();
  const input = await typeThenDoubleClick(page, boardRow(view, "web#11"), "issue-title");
  await expect(page.locator(".tab")).toHaveCount(tabs);
  await input.press("Escape");
  expect(read(issuePath("work/example/web/11"))).toBe(before);
});

test("double-click in a list row's open title field keeps the field", async ({ page }) => {
  await start(page);
  const view = await openHomeList(page);
  const before = read(issuePath("home/misc/mgmt/3"));
  // By its address: while the title is edited, its text is the field's value, not the row's text.
  const address = (await listRow(view, "Book dentist").getAttribute("data-address")) as string;
  const row = view.locator(`.list-row[data-address="${address}"]`);
  const input = await typeThenDoubleClick(page, row, "issue-title");
  await expect(tab(page, "mgmt#3")).toHaveCount(0);
  await input.press("Escape");
  expect(read(issuePath("home/misc/mgmt/3"))).toBe(before);
});

test("double-click in a TODO line's open title field keeps the field", async ({ page }) => {
  await start(page);
  const todo = read("TODO.md");
  const tabs = await page.locator(".tab").count();
  const input = await typeThenDoubleClick(page, todoRow(page, "api#1"), "todo-title");
  await expect(page.locator(".tab")).toHaveCount(tabs);
  await input.press("Escape");
  expect(read("TODO.md")).toBe(todo);
});

// --- 3. Right-click in a TODO field --------------------------------------------------------

test("right-click in a TODO line's open field keeps the browser's menu", async ({ page }) => {
  await start(page);
  const row = todoRow(page, "api#1");
  await cursorOn(row);
  await page.keyboard.press("e");
  const input = row.locator("input.todo-title");
  await expect(input).toBeFocused();
  await input.click({ button: "right" });
  await page.waitForTimeout(300);
  await expect(page.locator(".row-menu")).toHaveCount(0);
  await expect(input).toBeVisible();
  await input.press("Escape");
  // Outside the field the row's menu still opens.
  await row.locator(".todo-title").click({ button: "right" });
  await expect(page.locator(".row-menu")).toBeVisible();
  await page.keyboard.press("Escape");
});

// --- 4. The "⋯" button hides nothing ---------------------------------------------------------

test("a card's not-pushed and conflict flags stay visible with the cursor on it", async ({ page }) => {
  await mockFlags(page, { "web#11": { unpushed: ["title"], conflict: true } });
  await start(page);
  const view = await openWorkBoard(page);
  const card = boardRow(view, "web#11");
  const conflict = card.locator('[title="conflict"]');
  const notPushed = card.locator('[title^="not pushed"]');
  await expect(conflict).toBeVisible();
  await cursorOn(card);
  await expect(card.locator(".row-more")).toBeVisible();
  expect(await uncovered(conflict)).toBe(true);
  expect(await uncovered(notPushed)).toBe(true);
  await card.hover();
  expect(await uncovered(conflict)).toBe(true);
  // Density: the card is no taller than a row.
  const h = (await card.boundingBox())!.height;
  const other = (await boardRow(view, "web#12").boundingBox())!.height;
  expect(h).toBe(other);
});

test("a list row's last column stays visible under the cursor", async ({ page }) => {
  await mockFlags(page, { "mgmt#3": { on_todo: true, todo_heading: "Someday later" } });
  await start(page);
  const view = await openHomeList(page);
  const row = listRow(view, "Book dentist");
  await cursorOn(row);
  await expect(row.locator(".row-more")).toBeVisible();
  const last = row.locator(":scope > span").last();
  await expect(last).toContainText("Someday later");
  // The cell's right end (where the text would run under an overlaid button) is the cell's.
  const ok = await last.evaluate((e) => {
    const r = e.getBoundingClientRect();
    const hit = document.elementFromPoint(r.right - 2, r.top + r.height / 2);
    return hit !== null && (hit === e || e.contains(hit) || hit === e.parentElement);
  });
  expect(ok).toBe(true);
  expect(await uncovered(last)).toBe(true);
});

// --- 5. The editor's tag field shows its selection -------------------------------------------

test("selected text in the editor's tag field is visible", async ({ page }) => {
  await page.goto("/issue?address=" + encodeURIComponent("side:web#2"));
  const tags = page.locator(".editor input[id^='tags-']");
  await expect(tags).toHaveValue("ui");
  await tags.click();
  await tags.press("ControlOrMeta+a");
  const sel = await tags.evaluate((e) => {
    const s = getComputedStyle(e, "::selection");
    const input = e as HTMLInputElement;
    return { color: s.color, bg: s.backgroundColor, start: input.selectionStart, end: input.selectionEnd };
  });
  expect(sel.start).toBe(0);
  expect(sel.end).toBe(2);
  const alpha = (c: string) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    const parts = m ? m[1].split(",").map((x) => Number(x.trim())) : [];
    return parts.length === 4 ? parts[3] : 1;
  };
  // Selected glyphs are painted (not transparent), on a painted background, and readable.
  expect(alpha(sel.color)).toBe(1);
  expect(alpha(sel.bg)).toBeGreaterThan(0);
  expect(sel.color).not.toBe(sel.bg);
});
