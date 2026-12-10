// Bulk edit bar (design 2.7, stage 4 Task 8): one request and one undo per action, skipped issues
// listed with the reason, plain TODO tasks, delete behind an inline confirmation, X and Escape.
// Touches only api#11, api#12, api#14, api#20, web#14 and two task lines of its own under its own
// `## Bulk8` heading (removed again), since other specs edit the fixture's task lines.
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
  start,
  tab,
  test,
  todoRow,
  todoView,
  under,
  viewOf,
  write,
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

test("bulk on the TODO takes plain tasks", async ({ page }) => {
  // Its own two tasks under its own heading: the fixture's task lines are edited by other specs.
  const tasks = ["bulk8 wash the car #errand", "bulk8 oil the hinges"];
  const original = read("TODO.md");
  write("TODO.md", original.replace(/\n*$/, "\n") + `\n## Bulk8\n\n${tasks.map((t) => `- [ ] ${t}`).join("\n")}\n`);
  await start(page);
  const before = read("TODO.md");
  const mine = (todo: string) => todo.split("\n").filter((l) => l.includes("bulk8 "));
  for (const text of ["bulk8 wash the car", "bulk8 oil the hinges"]) {
    await todoRow(page, text).click({ position: { x: 2, y: 4 } });
    await page.keyboard.press("x");
  }
  await expect(bar(page).locator(".bulk-count")).toHaveText("2 selected");
  // TODO context: no Column, no To TODO.
  await expect(bar(page).getByRole("button", { name: "Column ▾" })).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "To TODO ▾" })).toHaveCount(0);

  await page.keyboard.press("c");
  await expect.poll(() => mine(read("TODO.md")).filter((l) => l.includes("~~")).length).toBe(2);
  await expect(bar(page).locator(".bulk-summary")).toHaveText("2 changed");
  const struck = read("TODO.md");
  expect(mine(struck)).toHaveLength(2);
  // Nothing but the two task lines changed.
  sameOutside(before, struck, (l) => l.includes("bulk8 "));

  // Ctrl+Z with the focus outside any field undoes the bulk change.
  await todoView(page).locator(".view-head").click();
  await page.keyboard.press("Control+z");
  await expect.poll(() => read("TODO.md")).toBe(before);
  write("TODO.md", original);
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
  await page.locator("#filter").fill("#a11y");
  await expect(view.locator(".list-row")).toHaveCount(2);
  await page.locator("#filter").press("Escape");
  const shown = await view.locator(".list-row").count();

  await page.keyboard.press("X");
  await expect(bar(page).locator(".bulk-count")).toHaveText(`${shown} selected`);
  await page.keyboard.press("Escape");
  await expect(page.locator(".bulk")).toHaveCount(0);
});
