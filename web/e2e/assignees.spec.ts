// Assignees (assignees spec): `@me` after the title on Board cards, TODO rows and List rows of an
// issue assigned to the remote's username; the `@me` filter; the List's optional assignee column.
// The issues come from e2e/lab.ts (a GitLab remote added for this file and taken away after).
import type { Locator, Page } from "@playwright/test";
import { LAB1, LAB2, LAB3, LAB4, addLab, removeLab } from "./lab";
import { boardRow, expect, openView, openWorkBoard, start, tab, test, todoView, viewOf, filterBox } from "./helpers";

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await addLab(page);
  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await removeLab(page);
  await page.close();
});

const me = (row: Locator): Locator => row.locator(".me-mark");
const byAddress = (view: Locator, cls: string, address: string): Locator =>
  view.locator(`${cls}[data-address="${address}"]`);

async function openWorkList(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, "work list");
  await expect(tab(page, "work list")).toBeVisible();
  const view = await viewOf(page, "work list");
  await expect(view.locator(".list-row").first()).toBeVisible();
  return view;
}

/** Scrolls the list until the row is rendered (rows are virtualised). */
async function reveal(view: Locator, address: string): Promise<Locator> {
  const row = byAddress(view, ".list-row", address);
  for (let i = 0; i < 40 && (await row.count()) === 0; i++) {
    await view.locator(".list-scroll").evaluate((el) => el.scrollBy(0, 200));
  }
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeVisible();
  return row;
}

test("@me on the Board card, after the title and before the tags; others show none", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const mine = boardRow(view, "tool#1");
  await expect(me(mine)).toHaveText("@me");
  await expect(me(mine)).toHaveAttribute("title", "assigned: e2e-me (me), jdoe");
  await expect(mine).toHaveAttribute("title", "assigned: e2e-me (me), jdoe");
  await expect(me(boardRow(view, "tool#4"))).toHaveAttribute("title", "assigned: e2e-me (me)");
  // Only tool#1 and tool#4 are mine: jdoe's and the unassigned issue show nothing, local issues neither.
  await expect(view.locator(".me-mark")).toHaveCount(2);
  await expect(me(boardRow(view, "tool#2"))).toHaveCount(0);
  await expect(boardRow(view, "tool#2")).toHaveAttribute("title", "assigned: jdoe");
  await expect(boardRow(view, "tool#3")).not.toHaveAttribute("title", /.*/);
  const order = await mine.evaluate((el) =>
    [...el.children].map((c) => String(c.className)).filter((c) => /issue-title|me-mark|tag/.test(c)),
  );
  expect(order.findIndex((c) => c.includes("me-mark"))).toBeGreaterThan(order.findIndex((c) => c.includes("issue-title")));
  // Synced as written: not shown as not pushed.
  await expect(mine.locator('[title^="not pushed"]')).toHaveCount(0);
  // No taller card for the marker.
  expect((await mine.boundingBox())!.height).toBe((await boardRow(view, "tool#2").boundingBox())!.height);
});

test("@me on the TODO row", async ({ page }) => {
  await start(page);
  const row = todoView(page).locator(`.todo-row[data-address="${LAB1}"]`);
  await expect(me(row)).toHaveText("@me");
  await expect(row).toHaveAttribute("title", "assigned: e2e-me (me), jdoe");
  await expect(todoView(page).locator(".me-mark")).toHaveCount(1);
});

test("filter @me narrows the board; -@me and @none too", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const filter = filterBox(page);
  await expect(filter).toHaveAttribute("title", /@me, @username, @none/);
  const all = await view.locator(".issue-row").count();
  expect(all).toBeGreaterThan(3);

  await filter.fill("@me");
  await expect(view.locator(".issue-row")).toHaveCount(2);
  await expect(boardRow(view, "tool#1")).toBeVisible();
  await expect(boardRow(view, "tool#4")).toBeVisible();

  await filter.fill("@jdoe");
  await expect(view.locator(".issue-row")).toHaveCount(2);

  await filter.fill("-@me");
  await expect(view.locator(".issue-row")).toHaveCount(all - 2);
  await expect(boardRow(view, "tool#1")).toHaveCount(0);

  await filter.fill("@none");
  await expect(view.locator(".issue-row")).toHaveCount(all - 3);
  await expect(boardRow(view, "tool#3")).toBeVisible();

  await filter.fill("");
  await expect(view.locator(".issue-row")).toHaveCount(all);
});

test("@me on the List row; the assignee column toggles, shows me and sorts", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  const toggle = view.locator(".list-as-toggle");
  const th = view.locator('.list-th[data-col="assignee"]');
  await expect(toggle).toHaveAttribute("title", "Show assignee column");
  await expect(th).toHaveCount(0);
  await expect(view.locator(".list-assignee")).toHaveCount(0);
  const row = await reveal(view, LAB1);
  await expect(row.locator(".list-title .me-mark")).toHaveText("@me");
  await expect(row).toHaveAttribute("title", "assigned: e2e-me (me), jdoe");
  // The checklist toggle is still the one `.list-col-toggle`.
  await expect(view.locator(".list-col-toggle")).toHaveCount(1);
  try {
    await toggle.click();
    await expect(toggle).toHaveAttribute("title", "Hide assignee column");
    await expect(th).toBeVisible();
    const row1 = await reveal(view, LAB1);
    await expect(row1.locator(".list-assignee")).toHaveText("me, jdoe");
    await expect(row1.locator(".list-title .me-mark")).toHaveCount(0);
    await expect((await reveal(view, LAB2)).locator(".list-assignee")).toHaveText("jdoe");
    await expect((await reveal(view, LAB3)).locator(".list-assignee")).toHaveText("");
    await expect((await reveal(view, LAB4)).locator(".list-assignee")).toHaveText("me");
    // The column lines up with its header.
    const thX = (await th.boundingBox())!.x;
    expect((await row1.locator(".list-assignee").boundingBox())!.x).toBeCloseTo(thX, 0);

    // Ascending: jdoe before me, unassigned rows last.
    await th.click();
    await expect(th).toHaveAttribute("aria-sort", "ascending");
    await view.locator(".list-scroll").evaluate((el) => el.scrollTo(0, 0));
    const first = view.locator(".list-row").first();
    await expect(first).toHaveAttribute("data-address", LAB2);
    // Remembered across a reload.
    await page.reload();
    const again = await viewOf(page, "work list");
    await expect(again.locator(".list-as-toggle")).toHaveAttribute("title", "Hide assignee column");
  } finally {
    const v = await viewOf(page, "work list");
    const t = v.locator(".list-as-toggle");
    if ((await t.getAttribute("aria-pressed")) === "true") await t.click();
    await expect(t).toHaveAttribute("title", "Show assignee column");
  }
});
