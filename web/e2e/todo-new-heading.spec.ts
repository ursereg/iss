// "New heading…" in the T picker (send to the TODO under a heading) and the new-issue dialog's
// "To TODO" field: a typed name no heading has is offered as `+ New heading "<name>"`; picking it
// adds `## <name>` at the end of TODO.md (one log entry) and the line under it (another).
// Uses filler issues that are never on the TODO and headings of its own; TODO.md is written back
// after each test. Issues are found by their ref and the knives task by its start: earlier specs
// retitle api#6 and api#9 (stage4-editor) and rename the task's tool (shell), and the list may
// have grown past its rendered rows.
import type { Locator, Page } from "@playwright/test";
import {
  cursorOn,
  expect,
  openView,
  read,
  revealListRow,
  start,
  tab,
  test,
  todoRow,
  under,
  viewOf,
  writeTodo,
} from "./helpers";

async function openWorkList(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, "work list");
  await expect(tab(page, "work list")).toBeVisible();
  const view = await viewOf(page, "work list");
  await expect(view.locator(".list-row").first()).toBeVisible();
  return view;
}

const KNIVES = "learn to sharpen"; // "knives", or "chisels" after shell

/** A list row by issue address, scrolled into the rendered rows. */
async function shownRow(view: Locator, address: string): Promise<Locator> {
  const row = view.locator(`.list-row[data-address="${address}"]`);
  await revealListRow(view, row);
  return row;
}

const newOption = (page: Page, name: string) => page.getByRole("option", { name: `+ New heading "${name}"`, exact: true });

/** The lines under `heading`, or null while TODO.md has no such heading (`under` would throw). */
const underOrNull = (heading: string) => (read("TODO.md").split("\n").includes(`## ${heading}`) ? under(read("TODO.md"), heading) : null);

/** The last non-blank lines of TODO.md. */
const tail = (n: number) =>
  read("TODO.md")
    .split("\n")
    .filter((l) => l.trim())
    .slice(-n);

let before = "";
test.beforeEach(() => {
  before = read("TODO.md");
});
test.afterEach(async ({ page }) => {
  await writeTodo(page, before);
});

test("T in a list: a new heading at the end of TODO.md, the issue under it, two log entries", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  await cursorOn(await shownRow(view, "me:api#6"));
  await page.keyboard.press("Shift+T");
  const input = page.locator(".quick-pop input");
  await expect(input).toBeFocused();
  // An existing name offers no new heading.
  await input.fill("Later");
  await expect(page.getByRole("option", { name: "Later", exact: true })).toBeVisible();
  await expect(page.locator(".quick-pop", { hasText: "+ New heading" })).toHaveCount(0);
  await input.fill("Fresh list");
  await expect(newOption(page, "Fresh list")).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");

  await expect.poll(() => tail(2)).toEqual(["## Fresh list", expect.stringContaining("[api#6](")]);
  await expect(todoRow(page, "api#6")).toBeVisible();
  expect(under(read("TODO.md"), "Fresh list")).toHaveLength(1);

  // Two own entries: Ctrl+Z takes the line out, a second Ctrl+Z the heading.
  // The second press waits for the first undo to finish in the app (its notice): TODO.md changes
  // before the response arrives, and a Ctrl+Z while one is running is ignored (data/undo.ts).
  await page.keyboard.press("Control+z");
  await expect.poll(() => tail(1)).toEqual(["## Fresh list"]);
  await expect(page.locator(".status .notice", { hasText: /^Undone/ })).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect.poll(() => read("TODO.md")).toBe(before);
});

test("h in the TODO view (its heading picker): the line moves under a new heading", async ({ page }) => {
  await start(page);
  const row = todoRow(page, KNIVES);
  await cursorOn(row);
  await page.keyboard.press("h");
  await page.locator(".quick-pop input").fill("Fresh todo");
  await newOption(page, "Fresh todo").click();
  await expect.poll(() => underOrNull("Fresh todo")).toEqual([expect.stringMatching(/^- \[ \] learn to sharpen \w/)]);
  expect(read("TODO.md").split("\n").filter((l) => l.includes(KNIVES))).toHaveLength(1);
  expect(tail(2)[0]).toBe("## Fresh todo");
});

test("T on the board and in the editor: a new heading each", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, "work board");
  const board = await viewOf(page, "work board");
  await cursorOn(board.locator(".issue-row", { hasText: "Paginate the audit log" }));
  await page.keyboard.press("Shift+T");
  await page.locator(".quick-pop input").fill("Fresh board");
  await page.locator(".quick-pop input").press("Enter");
  await expect.poll(() => underOrNull("Fresh board")).toEqual([expect.stringContaining("Paginate the audit log")]);

  await cursorOn(board.locator(".issue-row", { hasText: "Cache user permissions" }));
  await page.keyboard.press("Enter"); // opens the editor
  await page.locator(".ed-to-todo").click();
  await page.locator(".quick-pop input").fill("Fresh editor");
  await newOption(page, "Fresh editor").click();
  await expect.poll(() => underOrNull("Fresh editor")).toEqual([expect.stringContaining("Cache user permissions")]);
});

test("bulk To TODO: a new heading, the selection under it", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  await (await shownRow(view, "me:api#9")).locator(".list-check input").click();
  await (await shownRow(view, "me:api#8")).locator(".list-check input").click();
  await page.locator(".bulk-bar").getByRole("button", { name: "To TODO ▾" }).click();
  await page.locator(".quick-pop input").fill("Fresh bulk");
  await page.locator(".quick-pop input").press("Enter");
  await expect
    .poll(() => (underOrNull("Fresh bulk") ?? []).map((l) => /\[api#[89]\]/.exec(l)?.[0]).sort())
    .toEqual(["[api#8]", "[api#9]"]);
});

test("new issue dialog: To TODO none by default, a new heading on create", async ({ page }) => {
  await start(page);
  await page.keyboard.press("n");
  const d = page.getByRole("dialog", { name: "New issue" });
  const toTodo = d.getByRole("button", { name: "To TODO" });
  await expect(toTodo).toHaveText("none ▾");
  await toTodo.click();
  await expect(page.getByRole("option", { name: "none", exact: true })).toBeVisible();
  await page.locator(".quick-pop input").fill("Fresh new");
  await page.locator(".quick-pop input").press("Enter");
  await expect(toTodo).toHaveText("Fresh new ▾");
  await d.getByLabel("Repo").selectOption("work/example/api");
  await d.getByLabel("Issue line").fill("Sweep the stale sessions #todo");
  await d.getByLabel("Issue line").press("Enter");
  await expect(d).toBeHidden();
  await expect.poll(() => tail(2)).toEqual(["## Fresh new", expect.stringContaining("Sweep the stale sessions")]);

  // Reopened: back to none, and none creates nothing on the TODO.
  await page.keyboard.press("n");
  await expect(toTodo).toHaveText("none ▾");
  await d.getByLabel("Issue line").fill("Not for the TODO #todo");
  await d.getByLabel("Issue line").press("Enter");
  await expect(d).toBeHidden();
  await expect(page.locator(".status .notice", { hasText: /^created api#\d+$/ }).last()).toBeVisible();
  expect(read("TODO.md")).not.toContain("Not for the TODO");
});

test("new issue dialog: an existing heading", async ({ page }) => {
  await start(page);
  await page.keyboard.press("n");
  const d = page.getByRole("dialog", { name: "New issue" });
  await d.getByRole("button", { name: "To TODO" }).click();
  await page.getByRole("option", { name: "Later", exact: true }).click();
  await d.getByLabel("Repo").selectOption("work/example/api");
  await d.getByLabel("Issue line").fill("Rotate the signing keys #todo");
  await d.getByRole("button", { name: "Create", exact: true }).click();
  await expect(d).toBeHidden();
  await expect
    .poll(() => under(read("TODO.md"), "Later").some((l) => l.includes("Rotate the signing keys")))
    .toBe(true);
  expect(read("TODO.md").match(/^## Later$/gm)).toHaveLength(1);
});
