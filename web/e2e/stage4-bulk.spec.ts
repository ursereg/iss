// Bulk edit bar (design 2.7, stage 4 Task 8): one request and one undo per action, skipped issues
// listed with the reason, plain TODO tasks, delete behind an inline confirmation, X and Escape.
// Touches only api#8, api#11, api#12, api#14, api#20, web#14 and task lines of its own under its
// own `## Bulk8` headings (removed again), since other specs edit the fixture's task lines.
import type { Locator, Page } from "@playwright/test";
import fs from "node:fs";
import {
  expect,
  file,
  issuePath,
  listRow,
  openView,
  read,
  sameOutside,
  serverSeesTodo,
  start,
  tab,
  test,
  todoRow,
  todoView,
  under,
  viewOf,
  writeTodo, filterBox,
} from "./helpers";

async function openWorkList(page: Page): Promise<Locator> {
  // The menu offers the list of the workspace in use (as shell.spec.ts does).
  await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, "work list");
  await expect(tab(page, "work list")).toBeVisible();
  const view = await viewOf(page, "work list");
  await expect(view.locator(".list-row").first()).toBeVisible();
  return view;
}

const check = (view: Locator, title: string) => listRow(view, title).locator(".list-check input").click();

/** The file without its `updated:` line, which an undo stamps anew. */
const body = (text: string) => text.replace(/\nupdated: .*\n/, "\n");

const bar = (page: Page) => page.locator(".bulk").first();

/** Counts the bulk requests the page sends. */
function countBulk(page: Page): () => number {
  let n = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/issues/bulk") n++;
  });
  return () => n;
}

test("bulk priority on several list rows is one request and one undo", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  const paths = ["work/example/api/11", "work/example/api/12", "work/example/api/14"].map(issuePath);
  const before = paths.map(read);
  const bulks = countBulk(page);

  await check(view, "Fix flaky invoice test");
  await check(view, "Document error codes");
  await check(view, "Timezone bug in reports");
  await expect(bar(page).locator(".bulk-count")).toHaveText("3 selected");

  await bar(page).getByRole("button", { name: "Priority ▾" }).click();
  await page.getByRole("option", { name: "!!!", exact: true }).click();
  for (const p of paths) await expect.poll(() => read(p)).toContain("\npriority: 3\n");
  await expect(bar(page).locator(".bulk-summary")).toHaveText("3 changed");
  expect(bulks()).toBe(1);
  // The selection stays for a second change.
  await expect(bar(page).locator(".bulk-count")).toHaveText("3 selected");

  await bar(page).getByRole("button", { name: "Undo" }).click();
  // Byte for byte apart from `updated:`, which the undo stamps.
  for (const [i, p] of paths.entries()) await expect.poll(() => body(read(p))).toBe(body(before[i]));
  expect(bulks()).toBe(1);
});

test("skipped issues are listed with the reason", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  const todoBefore = read("TODO.md");

  await check(view, "Fix login timeout");
  await check(view, "Fix flaky invoice test");
  await bar(page).getByRole("button", { name: "To TODO ▾" }).click();
  await page.getByRole("option", { name: "Later", exact: true }).click();

  await expect(bar(page).locator(".bulk-summary")).toHaveText("1 changed · 1 skipped");
  await bar(page).getByRole("button", { name: /^Skipped/ }).click();
  const skipped = bar(page).locator(".bulk-skipped li");
  await expect(skipped).toHaveCount(1);
  await expect(skipped.first()).toContainText("api#1:");

  await expect.poll(() => under(read("TODO.md"), "Later").some((l) => l.includes("[api#11]"))).toBe(true);
  const after = read("TODO.md");
  // Only the api#11 line was added, under Later.
  const added = after.split("\n").filter((l) => !todoBefore.split("\n").includes(l));
  expect(added).toHaveLength(1);
  expect(added[0]).toContain("[api#11]");
  expect(after.split("\n").filter((l) => l.includes("[api#11]"))).toHaveLength(1);
  expect(after.split("\n").filter((l) => l.includes("[api#1]"))).toHaveLength(1);

  // Undo takes the line out again, so the later specs' `todoRow(page, "api#1")` stays unique.
  await bar(page).getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => read("TODO.md")).toBe(todoBefore);
});

/** Appends `section` to TODO.md and waits until the server has read it; returns the restore,
 *  which writes the original back and waits again (the next spec must not see a stale TODO). */
async function appendTodo(page: Page, section: string): Promise<() => Promise<void>> {
  const original = read("TODO.md");
  await writeTodo(page, original.replace(/\n*$/, "\n") + section);
  return () => writeTodo(page, original);
}

/** Selects TODO rows with `x` (clicked in the empty space after the title, away from the inline
 *  editors and the mark, whose clickable area reaches the left edge). */
async function selectRows(page: Page, texts: string[]): Promise<void> {
  for (const text of texts) {
    await todoRow(page, text).click({ position: { x: 400, y: 4 } });
    await page.keyboard.press("x");
  }
  await expect(bar(page).locator(".bulk-count")).toHaveText(`${texts.length} selected`);
}

test("bulk on the TODO takes plain tasks", async ({ page }) => {
  // Its own two tasks under its own heading: the fixture's task lines are edited by other specs.
  const tasks = ["bulk8 wash the car #errand", "bulk8 oil the hinges"];
  const restore = await appendTodo(page, `\n## Bulk8\n\n${tasks.map((t) => `- [ ] ${t}`).join("\n")}\n`);
  try {
    await start(page);
    const before = read("TODO.md");
    const mine = (todo: string) => todo.split("\n").filter((l) => l.includes("bulk8 "));
    await selectRows(page, ["bulk8 wash the car", "bulk8 oil the hinges"]);
    // TODO context: Column (for issue lines), no To TODO.
    await expect(bar(page).getByRole("button", { name: "Column ▾" })).toBeVisible();
    await expect(bar(page).getByRole("button", { name: "To TODO ▾" })).toHaveCount(0);

    // Reopen on two open tasks: nothing to write, and the result says so (not "2 changed").
    const reopens = countBulk(page);
    await bar(page).getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(bar(page).locator(".bulk-summary")).toHaveText("2 unchanged");
    expect(reopens()).toBe(1);
    expect(read("TODO.md")).toBe(before);
    await todoView(page).locator(".view-title").click();

    await page.keyboard.press("c");
    await expect.poll(() => mine(read("TODO.md")).filter((l) => l.includes("~~")).length).toBe(2);
    await expect(bar(page).locator(".bulk-summary")).toHaveText("2 changed");
    const struck = read("TODO.md");
    expect(mine(struck)).toHaveLength(2);
    // Nothing but the two task lines changed.
    sameOutside(before, struck, (l) => l.includes("bulk8 "));

    // The selection follows the rewritten lines: a second action on it works.
    await expect(bar(page).locator(".bulk-count")).toHaveText("2 selected");
    await bar(page).getByRole("button", { name: "Priority ▾" }).click();
    await page.getByRole("option", { name: "!!", exact: true }).click();
    await expect.poll(() => mine(read("TODO.md")).filter((l) => l.includes("~~") && l.includes("!!")).length).toBe(2);
    await expect(bar(page).locator(".bulk-summary")).toHaveText("2 changed");
    sameOutside(before, read("TODO.md"), (l) => l.includes("bulk8 "));
    await expect(todoView(page).locator(".todo-row.selected")).toHaveCount(2);

    // Ctrl+Z twice undoes both bulk changes.
    await todoView(page).locator(".view-title").click();
    await page.keyboard.press("Control+z");
    await expect.poll(() => read("TODO.md")).toBe(struck);
    // The file is written before the undo's log entry: the next Ctrl+Z must see that entry, or it
    // picks the already-undone change again.
    await expect
      .poll(async () => (await (await page.request.get("/api/log?filter=all&limit=1")).json()).entries[0]?.kind)
      .toBe("undo");

    await page.keyboard.press("Control+z");
    await expect.poll(() => read("TODO.md")).toBe(before);
  } finally {
    await restore();
  }
});

test("Column on a TODO selection moves its issues and lists plain tasks as skipped", async ({ page }) => {
  const api8 = issuePath("work/example/api/8");
  const issueBefore = read(api8);
  const restore = await appendTodo(page, "\n## Bulk8col\n\n- [ ] bulk8 sweep the porch\n");
  try {
    // The issue line is written by the server (a hand-written one must match the issue's fields).
    const added = await page.request.post("/api/todo/add", { data: { address: "me:api#8", heading: "Bulk8col" } });
    expect(added.ok()).toBe(true);
    await serverSeesTodo(page, read("TODO.md"));
    await start(page);
    await selectRows(page, ["Healthcheck reports DB lag", "bulk8 sweep the porch"]);
    const bulks = countBulk(page);

    await expect(bar(page).getByRole("button", { name: "Column ▾" })).toBeVisible();
    await page.keyboard.press("m");
    await page.getByRole("option", { name: /doing/ }).click();
    await expect.poll(() => read(api8)).toContain("\ncolumn: doing\n");
    await expect(bar(page).locator(".bulk-summary")).toHaveText("1 changed · 1 skipped");
    await bar(page).getByRole("button", { name: /^Skipped/ }).click();
    const skipped = bar(page).locator(".bulk-skipped li");
    await expect(skipped).toHaveCount(1);
    await expect(skipped.first()).toContainText("bulk8 sweep the porch");
    await expect(skipped.first()).toContainText("a plain task has no column");
    expect(bulks()).toBe(1);

    await bar(page).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => body(read(api8))).toBe(body(issueBefore));
  } finally {
    await restore();
  }
});

test.describe(() => {
  // The checkbox puts the cursor on web#14, so Dock: Preview asks for it once more after it is
  // deleted; that one 404 is expected.
  test.use({ allowErrors: [/status of 404/] });

  test("bulk delete is behind a confirmation", async ({ page }) => {
    await start(page);
    const view = await openWorkList(page);
    const api20 = issuePath("work/example/api/20");
    const web14 = issuePath("work/example/web/14");
    const text = [read(api20), read(web14)];

    await check(view, "Validate upload size");
    await check(view, "Toast stacks off screen");
    await bar(page).getByRole("button", { name: "Delete…" }).click();
    await expect(bar(page).locator(".bulk-confirm")).toContainText(
      "Delete 2 issues? Only local and not-yet-pushed ones; others are skipped.",
    );
    await bar(page).locator(".bulk-confirm").getByRole("button", { name: "Cancel" }).click();
    await expect(bar(page).locator(".bulk-confirm")).toHaveCount(0);
    expect(fs.existsSync(file(api20)) && fs.existsSync(file(web14))).toBe(true);

    await bar(page).getByRole("button", { name: "Delete…" }).click();
    await bar(page).locator(".bulk-confirm").getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(() => fs.existsSync(file(api20)) || fs.existsSync(file(web14))).toBe(false);
    await expect(bar(page).locator(".bulk-summary")).toHaveText("2 changed");

    // The rows are gone with the selection; the result and its Undo stay.
    await bar(page).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => fs.existsSync(file(api20)) && fs.existsSync(file(web14))).toBe(true);
    expect(read(api20)).toContain("\niid: 20\n");
    expect(read(web14)).toContain("\niid: 14\n");
    expect([read(api20), read(web14)].map(body)).toEqual(text.map(body));
    await expect(listRow(view, "Validate upload size")).toBeVisible();
  });
});

test("X selects all shown and Escape clears", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  await filterBox(page).fill("#a11y");
  await expect(view.locator(".list-row")).toHaveCount(2);
  await filterBox(page).press("Escape");
  const shown = await view.locator(".list-row").count();

  await page.keyboard.press("X");
  await expect(bar(page).locator(".bulk-count")).toHaveText(`${shown} selected`);
  await page.keyboard.press("Escape");
  await expect(page.locator(".bulk")).toHaveCount(0);
});
