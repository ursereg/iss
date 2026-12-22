// Shared helpers of the stage 4 specs (stage 4 Decision 22), copied from shell.spec.ts (which keeps
// its own). `test` installs the outside-request guard and the console-error check for every test:
// nothing may leave the server's origin and nothing may log an error. A spec that provokes an error
// on purpose (a mocked 409) lists the expected console lines with `test.use({ allowErrors: [...] })`.
import { expect, test as pwTest, type Locator, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export { expect };

const here = path.dirname(fileURLToPath(import.meta.url));
export const base = `http://127.0.0.1:${process.env.E2E_PORT ?? "8798"}`;
export const root = (): string => fs.readFileSync(path.join(here, `.root-${process.env.E2E_PORT ?? "8798"}`), "utf8").trim();
export const file = (rel: string): string => path.join(root(), rel);
export const read = (rel: string): string => fs.readFileSync(file(rel), "utf8");
export function write(rel: string, text: string): void {
  fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
  fs.writeFileSync(file(rel), text);
}

/** The file of an issue, relative to the root: `issuePath("work/example/api/9")` → `work/example/api/9-….md`. */
export function issuePath(rel: string): string {
  if (fs.existsSync(file(rel)) && fs.statSync(file(rel)).isFile()) return rel;
  const dir = path.dirname(rel);
  const prefix = `${path.basename(rel)}-`;
  const name = fs.readdirSync(file(dir)).find((n) => n.startsWith(prefix) && n.endsWith(".md"));
  expect(name, `issue file ${rel}`).toBeTruthy();
  return path.join(dir, name as string);
}

export const test = pwTest.extend<{ allowErrors: RegExp[] }>({
  allowErrors: [[], { option: true }],
  page: async ({ page, context, allowErrors }, use) => {
    const outside: string[] = [];
    const errors: string[] = [];
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(base + "/") || url === base) return route.continue();
      outside.push(url);
      return route.abort();
    });
    page.on("console", (m) => {
      if (m.type() === "error" && !allowErrors.some((r) => r.test(m.text()))) errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(String(e)));
    await use(page);
    // A mock still answering when a test ends must not fail that test or the next one.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(outside, "requests outside the server's origin").toEqual([]);
    expect(errors, "console errors").toEqual([]);
  },
});

/** Waits until the server reads TODO.md as `text` (its revision is the text's sha256, cut to 16):
 *  after a raw write the watcher may not have seen the file yet, and a page loaded before it has
 *  would show the old lines. */
export async function serverSeesTodo(page: Page, text: string): Promise<void> {
  const want = createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
  await expect
    .poll(async () => ((await (await page.request.get(`${base}/api/todo`)).json()) as { revision: string }).revision, {
      message: "the server reads TODO.md as written",
      timeout: 10_000,
    })
    .toBe(want);
}

/** Writes TODO.md raw (as an outside editor would) and waits until the server has read it.
 *  First waits until the file has stopped changing, so it never races an app write (an undo or
 *  a TODO re-render) that is still finishing; the app would overwrite the raw text. */
export async function writeTodo(page: Page, text: string): Promise<void> {
  let last = read("TODO.md");
  await expect
    .poll(
      async () => {
        await page.waitForTimeout(300);
        const now = read("TODO.md");
        const still = now === last;
        last = now;
        return still;
      },
      { message: "TODO.md stops changing", timeout: 10_000 },
    )
    .toBe(true);
  write("TODO.md", text);
  await serverSeesTodo(page, text);
}

/** TODO.md is unchanged except for lines `changed` picks out (in either version). */
export function sameOutside(before: string, after: string, changed: (line: string) => boolean): void {
  const keep = (s: string) =>
    s
      .split("\n")
      .filter((l) => !changed(l))
      .join("\n");
  expect(keep(after)).toBe(keep(before));
}

/** The lines under a heading, up to the next heading (blank lines dropped). */
export function under(todo: string, heading: string): string[] {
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

export const todoView = (page: Page): Locator => page.locator(".todo-view");
export const todoRow = (page: Page, text: string): Locator => todoView(page).locator(".todo-row", { hasText: text });
export const tab = (page: Page, title: string): Locator =>
  page.locator(".tab", { has: page.locator(".tab-title", { hasText: new RegExp(`^${esc(title)}$`) }) });

/** The view of a tab, by the tab's title. */
export async function viewOf(page: Page, title: string): Promise<Locator> {
  const id = await tab(page, title).getAttribute("data-tab-id");
  return page.locator(`[data-tab-view="${id}"], [data-board-tab="${id}"], [data-list-tab="${id}"]`);
}

export const boardRow = (view: Locator, ref: string): Locator =>
  view.locator(".issue-row", { has: view.page().locator(".ref", { hasText: new RegExp(`^${esc(ref)}$`) }) });

/** Puts the cursor on a row: a first click on a non-cursor row's title only moves the cursor
 *  (stage 3), so nothing is edited; a row that already has the cursor is left alone (a click
 *  there would start an edit). Refs are links that open the issue, so they are not clicked. */
export async function cursorOn(row: Locator): Promise<void> {
  if (((await row.getAttribute("class")) ?? "").split(/\s+/).includes("cursor")) return;
  await row.locator(".todo-title, .issue-title, .todo-heading-name").first().click();
  await expect(row).toHaveClass(/(^|\s)cursor(\s|$)/);
}

export const listRow = (view: Locator, text: string): Locator => view.locator(".list-row", { hasText: text });

/** Scrolls a list view until `row` is among its rendered rows (the list is virtualised: with
 *  enough issues, a row far from the scroll position is not in the page at all). */
export async function revealListRow(view: Locator, row: Locator): Promise<void> {
  if (await row.count()) return;
  const scroll = view.locator(".list-scroll");
  await scroll.evaluate((el) => el.scrollTo(0, 0));
  await expect
    .poll(async () => {
      if (await row.count()) return true;
      await scroll.evaluate((el) => el.scrollBy(0, el.clientHeight / 2));
      return false;
    }, { intervals: [50] })
    .toBe(true);
}

/** A dock tab by its name (its label may carry a count or a running dot after the name). */
export const dockTab = (page: Page, name: string): Locator =>
  page.locator(".dock-strip [role=tab]", { hasText: new RegExp(`^${esc(name)}\\b`) });

export async function start(page: Page): Promise<void> {
  await page.goto("/");
  await expect(todoRow(page, "api#1")).toBeVisible();
}

/** The filter of the focused view. */
export const filterBox = (page: Page): Locator => page.locator(".group.focused input.filter");

/** `+` of a group (0-based) → a menu item, by its exact name. "<scope> board" and "<scope> list"
 *  name the view: the menu's tree opens the scope's board, whose header switches it to the list. */
export async function openView(page: Page, groupIndex: number, view: string): Promise<void> {
  const [, scope, mode] = /^(\S+) (board|list)$/.exec(view) ?? [];
  await page.locator(".group").nth(groupIndex).getByRole("button", { name: "Open a view" }).click();
  await page.getByRole("menuitem", { name: scope ?? view, exact: true }).first().click();
  if (mode === "list")
    await page.locator(".group.focused .view-head").getByRole("button", { name: "List", exact: true }).click();
}

/** `+` of group 2 → the work board (home is the default workspace: it sorts first). */
export async function openWorkBoard(page: Page): Promise<Locator> {
  await openView(page, 1, "work board");
  await expect(tab(page, "work board")).toBeVisible();
  const view = await viewOf(page, "work board");
  await expect(boardRow(view, "api#1")).toBeVisible();
  return view;
}

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
