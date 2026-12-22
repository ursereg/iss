// The frame and small controls (web UI usability fixes): scope switch, `+` tree, hints, notices with
// Undo, dock, marks, legend, clickable areas, narrow editor, text size. Closes web#10 and removes a
// TODO line; both are undone with the notice's button.
import type { Locator, Page } from "@playwright/test";
import {
  boardRow, cursorOn, dockTab, expect, issuePath, openView, openWorkBoard, read, start, tab, test, todoRow, todoView, viewOf,
} from "./helpers";

const wsButton = (page: Page, name: string): Locator =>
  page.getByRole("group", { name: "Workspace" }).getByRole("button", { name, exact: true });
const notice = (page: Page): Locator => page.locator(".topbar .notice");

test("the workspace switch re-scopes the focused project view and shows its workspace", async ({ page }) => {
  await start(page);
  await expect(wsButton(page, "home")).toHaveAttribute("aria-pressed", "true");
  // The TODO has no scope: only the default for new views changes.
  await wsButton(page, "work").click();
  await expect(wsButton(page, "work")).toHaveAttribute("aria-pressed", "true");
  await expect(tab(page, "home board")).toBeVisible();

  await tab(page, "home board").click();
  await expect(wsButton(page, "home")).toHaveAttribute("aria-pressed", "true");
  await wsButton(page, "work").click();
  await expect(tab(page, "work board")).toBeVisible();
  await expect(tab(page, "home board")).toHaveCount(0);
  await expect(boardRow(await viewOf(page, "work board"), "api#1")).toBeVisible();
  await expect(wsButton(page, "work")).toHaveAttribute("aria-pressed", "true");
});

test("the + menu is one tree of boards", async ({ page }) => {
  await start(page);
  await page.locator(".group").nth(1).getByRole("button", { name: "Open a view" }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "TODO", "home", "misc", "mgmt", "work", "example", "api", "web", "All issues", "Config files",
  ]);
  await page.getByRole("menuitem", { name: "web", exact: true }).click();
  await expect(tab(page, "web board")).toBeVisible();
});

test("the status line names a few keys, whole, and ? all keys", async ({ page }) => {
  for (const width of [1600, 1280, 420]) {
    await page.setViewportSize({ width, height: 720 });
    await start(page);
    const line = (await page.locator(".status").boundingBox())!;
    const cut = await page.locator(".status .hints").evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [...el.children]
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.top < box.bottom - 1 && (r.right > box.right + 0.5 || r.bottom > box.bottom + 1)).length;
    });
    expect(cut, `hints cut at ${width}`).toBe(0);
    const all = page.getByRole("button", { name: "? all keys" });
    const b = (await all.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(line.x + line.width);
  }
  expect(await page.locator(".status .hints .hint").count()).toBeLessThanOrEqual(6);
});

test("c on a card shows a notice whose Undo reopens the issue", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const closed = () => /^closed: (\w+)$/m.exec(read(issuePath("work/example/web/10")))?.[1];
  expect(closed()).toBe("false");
  await cursorOn(boardRow(view, "web#10"));
  await page.keyboard.press("c");
  await expect.poll(closed).toBe("true");
  await expect(notice(page)).toContainText("closed web#10");
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect.poll(closed).toBe("false");
  await expect(notice(page)).toContainText("Undone");
});

test("c in the editor has the same notice", async ({ page }) => {
  await start(page);
  await page.goto("/issue?address=side%3Aweb%2310");
  await expect(page.locator(".editor")).toBeVisible();
  const closed = () => /^closed: (\w+)$/m.exec(read(issuePath("work/example/web/10")))?.[1];
  await page.locator(".editor .ed-row .dim").first().click();
  await page.keyboard.press("c");
  await expect.poll(closed).toBe("true");
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect.poll(closed).toBe("false");
});

test("Del on a TODO line shows a notice whose Undo puts it back", async ({ page }) => {
  await start(page);
  const before = read("TODO.md");
  await cursorOn(todoRow(page, "read the SRE book"));
  await page.keyboard.press("Delete");
  await expect.poll(() => read("TODO.md")).not.toContain("read the SRE book");
  await expect(notice(page)).toContainText("removed “read the SRE book");
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => read("TODO.md")).toBe(before);
});

test("the dock opens at about a fifth, and Preview does not repeat the focused issue", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await start(page);
  expect((await page.locator(".dock-body").boundingBox())!.height).toBe(180);
  await cursorOn(todoRow(page, "api#1"));
  await expect(page.locator(".pv-issue")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(tab(page, "api#1")).toBeVisible();
  await expect(page.locator(".pv-issue")).toHaveCount(0);
  // The dock keeps its place, so nothing moves under the pointer.
  expect((await page.locator(".dock-body").boundingBox())!.height).toBe(180);
  await expect(dockTab(page, "Preview")).toHaveAttribute("aria-selected", "true");
});

test("backlog and todo look different; the files keep [ ]", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const style = (col: string) =>
    view.locator(`.board-col[data-column="${col}"] .issue-row .mark`).first().evaluate((e) => getComputedStyle(e).borderTopStyle);
  expect(await style("backlog")).toBe("dashed");
  expect(await style("todo")).toBe("solid");
  await page.keyboard.press("?");
  const legend = page.getByRole("region", { name: "Marks and signs" });
  await expect(legend.locator(".mark.dashed")).toHaveCount(1);
  for (const t of ["backlog", "on the TODO", "assigned to you", "new comment", "not pushed yet", "conflict"])
    await expect(legend).toContainText(t);
});

/** The extent around a control's centre where a click reaches it. */
const hitSize = (control: Locator): Promise<{ w: number; h: number }> =>
  control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const reach = (dx: number, dy: number) => {
      let n = 0;
      while (n < 40 && el.contains(document.elementFromPoint(cx + dx * (n + 0.5), cy + dy * (n + 0.5)))) n += 0.5;
      return n;
    };
    return { w: reach(1, 0) + reach(-1, 0), h: reach(0, 1) + reach(0, -1) };
  });

test("small controls take clicks in 24 px (in rows: at the row's full height)", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const row = boardRow(view, "web#10");
  await cursorOn(row);
  const controls = {
    "tab ×": page.locator(".group").nth(1).locator(".tab.active .tab-close"),
    "+": page.locator(".group").nth(1).getByRole("button", { name: "Open a view" }),
    "card mark": row.locator("button.mark"),
    "card ⋯": row.locator(".row-more"),
    "TODO mark": todoRow(page, "mgmt#1").locator("button.mark"),
  };
  const sizes: Record<string, { w: number; h: number }> = {};
  for (const [name, c] of Object.entries(controls)) sizes[name] = await hitSize(c);
  for (const [name, s] of Object.entries(sizes)) {
    const inRow = /card|TODO/.test(name);
    expect(s.w, `${name} width ${JSON.stringify(sizes)}`).toBeGreaterThanOrEqual(23);
    expect(s.h, `${name} height ${JSON.stringify(sizes)}`).toBeGreaterThanOrEqual(inRow ? 21 : 23);
  }
  // Only the clickable area: rows keep their height.
  expect((await row.boundingBox())!.height).toBe(22);
});

test("the mark menu opens beside the square, not over it or under it", async ({ page }) => {
  await start(page);
  await cursorOn(todoRow(page, "mgmt#1"));
  await page.keyboard.press("m");
  const mark = (await todoRow(page, "mgmt#1").locator("button.mark").boundingBox())!;
  const pop = page.locator(".quick-pop");
  await expect(pop).toBeVisible();
  expect((await pop.boundingBox())!.x).toBeGreaterThanOrEqual(mark.x + mark.width);
  await page.keyboard.press("Escape");

  // The column picker of a card too: the cards below stay readable.
  const view = await openWorkBoard(page);
  const card = boardRow(view, "web#10");
  await cursorOn(card);
  await page.keyboard.press("m");
  await expect(pop).toBeVisible();
  const c = (await card.boundingBox())!;
  expect((await pop.boundingBox())!.x).toBeGreaterThanOrEqual(c.x + c.width - 1);
  await page.keyboard.press("Escape");
});

test("the editor's fields wrap at a narrow width, with nothing cut off", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await start(page);
  await openView(page, 1, "work board");
  await page.locator(".group").nth(1).getByRole("button", { name: "Split aside" }).click();
  await cursorOn(todoRow(page, "api#1"));
  await page.keyboard.press("Enter");
  const row = page.locator(".editor .ed-row");
  await expect(row).toBeVisible();
  const out = await row.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll("button, input")]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.right > box.right + 1 || r.bottom > box.bottom + 1;
      })
      .map((e) => e.textContent);
  });
  expect(out).toEqual([]);
  await expect(row.locator(".ed-saving")).toHaveText("✓ saved");
  await expect(row.locator('.ed-prio [aria-pressed="true"]')).toHaveText("!!");
  await row.locator("input.ed-due").fill("2026-12-2");
  await expect(row.locator(".ed-saving")).toHaveText("not saved yet");
  await row.locator("input.ed-due").press("Escape");
  await expect(row.locator(".ed-saving")).toHaveText("✓ saved");
});

test("text size is remembered, and the status line follows it", async ({ page }) => {
  await start(page);
  const sizes = () =>
    page.evaluate(() => [document.body, document.querySelector(".status")!].map((e) => getComputedStyle(e).fontSize));
  expect(await sizes()).toEqual(["12px", "11px"]);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("menuitemradio", { name: "14 px text" }).click();
  await expect.poll(sizes).toEqual(["14px", "13px"]);
  await page.reload();
  await expect(todoRow(page, "api#1")).toBeVisible();
  expect(await sizes()).toEqual(["14px", "13px"]);
  await expect(todoView(page)).toBeVisible();
});

// --- fixes from the review -----------------------------------------------------------------------

test("a workspace switch that finds the view open elsewhere keeps the search", async ({ page }) => {
  await start(page);
  await openView(page, 1, "home list");
  await page.locator("#search").fill("pasted instruction");
  await page.locator("#search").press("Enter");
  await expect(tab(page, "all list")).toBeVisible();
  await wsButton(page, "home").click();
  await expect(tab(page, "home list")).toHaveAttribute("aria-selected", "true");
  await tab(page, "all list").click();
  await expect(page.locator(".group.focused .search-shown")).toContainText("pasted instruction");
});

test("a workspace switch drops the selection of cards no longer shown", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  await cursorOn(boardRow(view, "web#10"));
  await page.keyboard.press("x");
  await expect(page.locator(".bulk-count")).toHaveText("1 selected");
  await tab(page, "home board").click();
  await page.locator(".group.focused .tab.active .tab-close").click();
  await tab(page, "work board").click();
  await wsButton(page, "home").click();
  await expect(tab(page, "home board")).toBeVisible();
  await expect(page.locator(".bulk-count")).toHaveCount(0);
});

test("the editor says saved once the description is written, still in the field", async ({ page }) => {
  await start(page);
  await page.goto("/issue?address=side%3Aweb%2310");
  const before = read(issuePath("work/example/web/10"));
  const area = page.locator(".editor textarea[id^='desc-']");
  const old = await area.inputValue();
  await area.fill("typed and paused");
  await expect.poll(() => read(issuePath("work/example/web/10"))).toContain("typed and paused");
  await expect(area).toBeFocused();
  await expect(page.locator(".ed-saving")).toHaveText("✓ saved");
  await area.fill(old);
  await expect.poll(() => read(issuePath("work/example/web/10"))).not.toContain("typed and paused");
  expect(before).not.toContain("typed and paused");
});

test("a mark names its column", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  await expect(boardRow(view, "web#10").locator("button.mark")).toHaveAttribute("title", "backlog: move to column (m)");
  await expect(boardRow(view, "web#11").locator("button.mark")).toHaveAttribute("title", "todo: move to column (m)");
});

test.describe("a failed search", () => {
  test.use({ allowErrors: [/500/] });
  test("is not called no match", async ({ page }) => {
    await start(page);
    await page.route((u) => u.pathname === "/api/search", (r) => r.fulfill({ status: 500, json: { error: "search broke" } }));
    await page.locator("#search").fill("pasted");
    await expect(page.locator("#search-results")).toContainText("The search failed", { timeout: 15000 });
  });
});

test("the mark menu moves between columns that share a mark", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const column = () => /^column: (\w+)$/m.exec(read(issuePath("work/example/web/10")))?.[1];
  const pick = async (name: string) => {
    await boardRow(view, "web#10").locator("button.mark").click();
    await page.locator(".quick-pop .quick-item").filter({ hasText: new RegExp(`${name}$`) }).click();
    await expect.poll(column).toBe(name);
  };
  expect(column()).toBe("backlog");
  await pick("todo");
  await pick("doing");
  await pick("todo");
  await boardRow(view, "web#10").locator("button.mark").click();
  await expect(page.locator(".quick-pop .quick-item.current")).toHaveText("todo");
  await page.keyboard.press("Escape");
  await pick("backlog");
});

test("the TODO's mark menu and row menu do too", async ({ page }) => {
  await start(page);
  const file = issuePath("work/example/api/1");
  const column = () => /^column: (\w+)$/m.exec(read(file))?.[1];
  const row = todoRow(page, "api#1");
  await row.locator("button.mark").click();
  await page.locator(".quick-pop .quick-item").filter({ hasText: /todo$/ }).click();
  await expect.poll(column).toBe("todo");
  await expect(row.locator("button.mark")).toHaveAttribute("title", "todo: move to column (m)");
  await row.click({ button: "right" });
  await page.locator('.row-menu [data-id="move"]').click();
  await page.locator(".kmenu.row-menu .row-menu-label").getByText("doing", { exact: true }).click();
  await expect.poll(column).toBe("doing");
});
