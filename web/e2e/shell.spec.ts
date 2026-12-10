// The main loop in a real browser against a real `iss serve` (serve-fixture.mjs): open the TODO
// and boards, send to the TODO, edit in place, reorder, filter, theme. Every test also checks that
// nothing logged an error and no request left the server's origin, and every TODO.md write is
// checked byte for byte outside the lines it was meant to change.
import { expect, test, type Locator, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

test.describe.configure({ mode: "serial" });

const here = path.dirname(fileURLToPath(import.meta.url));
const base = `http://127.0.0.1:${process.env.E2E_PORT ?? "8798"}`;
const root = () => fs.readFileSync(path.join(here, ".root"), "utf8").trim();
const file = (rel: string) => path.join(root(), rel);
const read = (rel: string) => fs.readFileSync(file(rel), "utf8");

/** TODO.md is unchanged except for lines `changed` picks out (in either version). */
function sameOutside(before: string, after: string, changed: (line: string) => boolean): void {
  const keep = (s: string) =>
    s
      .split("\n")
      .filter((l) => !changed(l))
      .join("\n");
  expect(keep(after)).toBe(keep(before));
}
/** The lines under a heading, up to the next heading (blank lines dropped). */
function under(todo: string, heading: string): string[] {
  const lines = todo.split("\n");
  const at = lines.indexOf(`## ${heading}`);
  expect(at, `heading ${heading}`).toBeGreaterThanOrEqual(0);
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l.startsWith("#")) break;
    if (l.trim()) out.push(l);
  }
  return out;
}

let outside: string[] = [];
let errors: string[] = [];

test.beforeEach(async ({ context, page }) => {
  outside = [];
  errors = [];
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(base + "/") || url === base) return route.continue();
    outside.push(url);
    return route.abort();
  });
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
});

test.afterEach(() => {
  expect(outside, "requests outside the server's origin").toEqual([]);
  expect(errors, "console errors").toEqual([]);
});

const todoView = (page: Page) => page.locator(".todo-view");
const todoRow = (page: Page, text: string) => todoView(page).locator(".todo-row", { hasText: text });
const tab = (page: Page, title: string) => page.locator(".tab", { has: page.locator(".tab-title", { hasText: new RegExp(`^${title}$`) }) });
/** The view of a tab, by the tab's title. */
async function viewOf(page: Page, title: string): Promise<Locator> {
  const id = await tab(page, title).getAttribute("data-tab-id");
  return page.locator(`[data-tab-view="${id}"], [data-board-tab="${id}"], [data-list-tab="${id}"]`);
}
const boardRow = (view: Locator, ref: string) =>
  view.locator(".issue-row", { has: view.page().locator(".ref", { hasText: new RegExp(`^${ref}$`) }) });
/** Items of a TODO section, as shown: the texts of rows after the heading, up to the next heading. */
async function shownUnder(page: Page, heading: string): Promise<string[]> {
  return todoView(page).evaluate((el, h) => {
    const out: string[] = [];
    let inside = false;
    for (const r of el.querySelectorAll(".todo-row")) {
      if (r.classList.contains("todo-heading")) {
        inside = r.querySelector(".todo-heading-name")?.textContent === h;
        continue;
      }
      if (inside) out.push((r.querySelector(".ref")?.textContent ?? r.querySelector(".todo-title")?.textContent ?? "").trim());
    }
    return out;
  }, heading);
}

async function start(page: Page): Promise<void> {
  await page.goto("/");
  await expect(todoRow(page, "api#1")).toBeVisible();
}

/** `+` of group 2 → the work board (home is the default workspace: it sorts first). */
async function openWorkBoard(page: Page): Promise<Locator> {
  await page.locator(".group").nth(1).getByRole("button", { name: "Open a view" }).click();
  await page.getByRole("menuitem", { name: "work board", exact: true }).click();
  await expect(tab(page, "work board")).toBeVisible();
  const view = await viewOf(page, "work board");
  await expect(boardRow(view, "api#1")).toBeVisible();
  return view;
}

test("first start shows the TODO, a board and Preview", async ({ page }) => {
  await start(page);
  const g1 = page.locator(".group").nth(0);
  await expect(g1.locator(".tab-title")).toHaveText(["TODO"]);
  for (const t of ["api#1", "call bob about budget", "mgmt#1"]) await expect(todoRow(page, t)).toBeVisible();
  expect(await shownUnder(page, "Now")).toEqual(["api#1", "call bob about budget"]);
  expect(await shownUnder(page, "Later")).toEqual(["mgmt#1"]);

  const g2 = page.locator(".group").nth(1);
  await expect(g2.locator(".tab-title")).toHaveText(["home board"]);
  await expect(g2.locator(".board-col .board-name")).toHaveText(["backlog", "todo", "doing", "on_hold", "done"]);
  await expect(g2.locator('.board-col[data-column="doing"]').locator(".ref", { hasText: "mgmt#1" })).toBeVisible();

  await expect(page.locator(".dock [role=tab][aria-selected=true]")).toHaveText("Preview");
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('12px "IBM Plex Sans Condensed"'))).toBe(true);
});

test("open a board from the view menu", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  await expect(view.locator('.board-col[data-column="doing"]').locator(".ref", { hasText: /^api#1$/ })).toBeVisible();
  await expect(page).toHaveURL(/\/project\?scope=ws%3Awork&mode=board$/);
});

test("send an issue from the board to the TODO", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const before = read("TODO.md");

  await boardRow(view, "api#2").locator(".ref").click();
  await page.keyboard.press("t");
  await page.getByRole("option", { name: /Later/ }).click();
  await expect.poll(() => shownUnder(page, "Later")).toEqual(["mgmt#1", "api#2"]);
  await expect(boardRow(view, "api#2").locator(".dot-todo")).toBeVisible();
  const after = read("TODO.md");
  expect(under(after, "Later")).toEqual([
    "- [/] [mgmt#1](home/misc/mgmt/1-plan-offsite.md) Plan offsite #doing !!!",
    "- [ ] [api#2](work/example/api/2-export-csv.md) Export CSV #todo",
  ]);
  sameOutside(before, after, (l) => l.includes("[api#2]"));

  // The heading is remembered: the next send doesn't ask.
  await boardRow(view, "web#1").locator(".ref").click();
  await page.keyboard.press("t");
  await expect.poll(() => shownUnder(page, "Later")).toEqual(["mgmt#1", "api#2", "web#1"]);
  await expect(page.getByRole("option")).toHaveCount(0);
  const third = read("TODO.md");
  expect(under(third, "Later")[2]).toMatch(/^- \[ \] \[web#1\]\(work\/example\/web\/1-navbar-overflow\.md\) Navbar overflow #todo !$/);
  sameOutside(after, third, (l) => l.includes("[web#1]"));
});

test("edit a quick field in place", async ({ page }) => {
  await start(page);
  const before = read("TODO.md");
  await todoRow(page, "call bob about budget").locator(".quick-prio").click();
  await page.getByRole("menuitem", { name: /^3/ }).click();
  await expect(todoRow(page, "call bob about budget").locator(".quick-prio")).toHaveText("!!!");
  await expect.poll(() => read("TODO.md")).toContain("- [ ] call bob about budget #phone !!!\n");
  sameOutside(before, read("TODO.md"), (l) => l.startsWith("- [ ] call bob about budget"));

  const issueBefore = read("work/example/api/1-fix-login-timeout.md");
  const todoBefore = read("TODO.md");
  await todoRow(page, "api#1").locator(".ref").click();
  const fields = page.locator(".pv-issue .pv-fields");
  await expect(fields).toBeVisible();
  await fields.locator(".quick-cell", { hasText: "[2026-12-15]" }).click();
  const input = fields.locator("input");
  await input.fill("2026-12-20");
  await input.press("Enter");
  await expect.poll(() => read("work/example/api/1-fix-login-timeout.md")).toMatch(/due: '?2026-12-20/);
  await expect(fields.locator(".quick-cell", { hasText: "[2026-12-20]" })).toBeVisible();
  // Only the due line of the issue file changes (and its `updated` stamp, if any).
  sameOutside(issueBefore, read("work/example/api/1-fix-login-timeout.md"), (l) => /^(due|updated):/.test(l));
  // The issue's TODO line follows; nothing else in TODO.md moves.
  await expect.poll(() => read("TODO.md")).toContain("[2026-12-20]");
  sameOutside(todoBefore, read("TODO.md"), (l) => l.includes("[api#1]"));
});

test("reorder a TODO line", async ({ page }) => {
  await start(page);
  const before = read("TODO.md");
  await todoRow(page, "api#1").locator(".ref").click();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => shownUnder(page, "Now")).toEqual(["call bob about budget", "api#1"]);
  await expect.poll(() => under(read("TODO.md"), "Now").map((l) => l.slice(0, 30))).toEqual([
    "- [ ] call bob about budget #p",
    "- [/] [api#1](work/example/api",
  ]);
  const moved = read("TODO.md");
  // A swap: the same lines, the two swapped.
  expect([...moved.split("\n")].sort()).toEqual([...before.split("\n")].sort());
  sameOutside(before, moved, (l) => l.includes("[api#1]") || l.startsWith("- [ ] call bob"));

  await todoRow(page, "mgmt#1").dragTo(todoView(page).locator(".todo-heading", { hasText: "Now" }));
  await expect.poll(() => under(read("TODO.md"), "Now").at(-1) ?? "").toContain("[mgmt#1]");
  await expect.poll(() => shownUnder(page, "Now")).toEqual(["call bob about budget", "api#1", "mgmt#1"]);
  const dragged = read("TODO.md");
  expect(under(dragged, "Later").some((l) => l.includes("[mgmt#1]"))).toBe(false);
  sameOutside(moved, dragged, (l) => l.includes("[mgmt#1]"));
});

test("filter narrows the focused view", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const filter = page.locator("#filter");
  const before = read("TODO.md");

  await todoView(page).locator(".view-head").click();
  await page.keyboard.press("/");
  await expect(filter).toBeFocused();
  await page.keyboard.type("#backend");
  await expect(todoView(page).locator(".todo-row")).toHaveCount(2);
  await expect(todoView(page).locator(".todo-heading")).toHaveText([/Now/]);
  await expect(todoRow(page, "api#1")).toBeVisible();

  // The box keeps its text per tab.
  await view.locator(".board-head").first().click();
  await expect(filter).toHaveValue("");
  await filter.click();
  await page.keyboard.type("-is:todo");
  await expect(boardRow(view, "api#1")).toHaveCount(0);
  await expect(boardRow(view, "api#3")).toBeVisible();
  await expect(boardRow(view, "api#4")).toBeVisible();
  await todoView(page).locator(".view-head").click();
  await expect(filter).toHaveValue("#backend");

  await view.locator(".board-head").first().click();
  await filter.fill("due<2026-13-45");
  await expect(filter).toHaveClass(/\bbad\b/);
  await page.keyboard.press("Escape");
  await expect(filter).not.toBeFocused();

  // In the box, `t` types a `t`; nothing goes to the TODO.
  await filter.fill("");
  await filter.click();
  await page.keyboard.press("t");
  await expect(filter).toHaveValue("t");
  await page.waitForTimeout(300);
  expect(read("TODO.md")).toBe(before);
});

test("theme toggle switches palettes and is remembered", async ({ page }) => {
  await start(page);
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(await bg()).toBe("rgb(23, 27, 34)");
  await page.getByTitle("Switch theme").click();
  await expect.poll(bg).toBe("rgb(238, 240, 243)");
  await page.reload();
  await expect(todoRow(page, "api#1")).toBeVisible();
  expect(await bg()).toBe("rgb(238, 240, 243)");

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("menuitemradio", { name: "26 px" }).click();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await todoRow(page, "call bob").boundingBox())?.height).toBe(26);
});

test("outside edits appear live", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  await expect(boardRow(view, "api#2")).toContainText("Export CSV");
  const rel = "work/example/api/2-export-csv.md";
  fs.writeFileSync(file(rel), read(rel).replace("title: Export CSV\n", "title: Export CSV with headers\n"));
  await expect(boardRow(view, "api#2")).toContainText("Export CSV with headers", { timeout: 5000 });
});

// Screenshots of the main views in both themes, for review: only when E2E_SCREENS names a folder.
test("screenshots", async ({ page }) => {
  const dir = process.env.E2E_SCREENS;
  test.skip(!dir, "set E2E_SCREENS to a folder to save screenshots");
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1600, height: 1000 });
  for (const theme of ["dark", "light"] as const) {
    await page.goto("/");
    await page.evaluate((t) => localStorage.setItem("iss.settings.v1", JSON.stringify({ theme: t })), theme);
    await page.reload();
    await expect(todoRow(page, "api#1")).toBeVisible();
    const g2 = page.locator(".group").nth(1);
    const board = await openWorkBoard(page);
    await boardRow(board, "api#1").locator(".ref").click();
    await expect(page.locator(".pv-issue")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(dir, `stage3-main-${theme}.png`) });

    await page.getByRole("button", { name: "work", exact: true }).click();
    await g2.getByRole("button", { name: "Open a view" }).click();
    await page.getByRole("menuitem", { name: "work list", exact: true }).click();
    const list = await viewOf(page, "work list");
    await expect(list.locator(".list-row").first()).toBeVisible();
    await list.locator(".list-row", { hasText: "Retry webhooks" }).locator(".ref").click();
    await expect(page.locator(".pv-issue")).toBeVisible();
    await page.screenshot({ path: path.join(dir, `stage3-list-${theme}.png`) });

    await page.goto("/issue?address=" + encodeURIComponent("me:mgmt#1"));
    await expect(page.locator(".pv-issue.full")).toBeVisible();
    await page.screenshot({ path: path.join(dir, `stage3-issue-${theme}.png`) });
  }
});
