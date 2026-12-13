// List rows and checklists (checklists plan Task 11): progress after the title, the panel unfolded
// inside the virtualised list (pushing the next rows down), the optional checklist column and its
// sort, and Move to repo… in the row menu. Writes api#19's file only (a checklist added to the
// description, before the comments block), set back after the run; the column setting is cleared
// at the end of the test that turns it on.
import type { Locator, Page } from "@playwright/test";
import fs from "node:fs";
import { cursorOn, expect, file, issuePath, listRow, openView, read, start, tab, test, viewOf } from "./helpers";

const TITLE = "Metrics for queue depth"; // api#19
const BLOCK = "\n- [ ] first **bold**\n  - [x] nested\n- [ ] third\n```\n- [ ] in code\n```\n";

let p19 = "";
let saved = "";

test.beforeAll(() => {
  p19 = issuePath("work/example/api/19");
  saved = read(p19);
  // The description ends where the comments block starts.
  const at = saved.indexOf("<!-- iss:comments");
  expect(at).toBeGreaterThan(0);
  fs.writeFileSync(file(p19), saved.slice(0, at).replace(/\n*$/, "\n") + BLOCK + "\n" + saved.slice(at));
});

test.afterAll(() => {
  if (saved) fs.writeFileSync(file(p19), saved);
});

async function openWorkList(page: Page): Promise<Locator> {
  await start(page);
  await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, "work list");
  await expect(tab(page, "work list")).toBeVisible();
  const view = await viewOf(page, "work list");
  await expect(view.locator(".list-row").first()).toBeVisible();
  return view;
}

/** Scrolls the list until the row is rendered (rows are virtualised), then into view. */
async function reveal(view: Locator, text: string): Promise<Locator> {
  const row = listRow(view, text);
  for (let i = 0; i < 40 && (await row.count()) === 0; i++) {
    await view.locator(".list-scroll").evaluate((el) => el.scrollBy(0, 200));
  }
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeVisible();
  return row;
}

type Box = { y: number; height: number };
const boxOf = async (l: Locator): Promise<Box> => {
  const b = await l.boundingBox();
  expect(b).not.toBeNull();
  return b as Box;
};

/** The rendered row right below `row` (by position, not DOM order). */
async function nextRowTop(view: Locator, row: Locator): Promise<number> {
  const y = (await boxOf(row)).y;
  const tops = await view.locator(".list-row").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  return Math.min(...tops.filter((t) => t > y + 0.5));
}

test("progress after the title; the checklist column is hidden by default", async ({ page }) => {
  const view = await openWorkList(page);
  const row = await reveal(view, TITLE);
  await expect(row.locator(".list-title .checklist-progress")).toHaveText("1/3");
  await expect(view.locator('.list-th[data-col="checklist"]')).toHaveCount(0);
  await expect(view.locator(".list-checklist")).toHaveCount(0);
  // Only api#19 has a checklist; the others render no progress and every row keeps its height.
  await expect(view.locator(".list-row .checklist-progress")).toHaveCount(1);
  const heights = await view.locator(".list-row").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(new Set(heights)).toEqual(new Set([22]));
});

test("unfolded panel pushes the next rows down; folding restores the row height", async ({ page }) => {
  const view = await openWorkList(page);
  const row = await reveal(view, TITLE);
  const top = (await boxOf(row)).y;
  expect(await nextRowTop(view, row)).toBeCloseTo(top + 22, 0);

  await row.locator(".checklist-progress").click();
  const panel = view.locator(".list-panel .checklist-panel");
  await expect(panel.locator(".checklist-item")).toHaveCount(3);
  await expect(panel.locator(".checklist-item").first()).toContainText("first bold");
  await expect(row.locator(".checklist-progress")).toHaveAttribute("aria-expanded", "true");
  // Review Focus 5: next row's top = row top + 22 + 3 × 22; the panel overlaps nothing.
  await expect.poll(() => nextRowTop(view, row)).toBeCloseTo(top + 22 + 3 * 22, 0);
  const pb = await boxOf(panel);
  expect(pb.y).toBeCloseTo(top + 22, 0);
  expect(pb.height).toBeCloseTo(3 * 22, 0);
  // The nested item is indented.
  const pads = await panel
    .locator(".checklist-item")
    .evaluateAll((els) => els.map((e) => parseFloat(getComputedStyle(e).paddingLeft)));
  expect(pads[1]).toBeGreaterThan(pads[0]);

  // Click again folds; every row is 22 px and the next row is right below again.
  await row.locator(".checklist-progress").click();
  await expect(view.locator(".list-panel")).toHaveCount(0);
  await expect.poll(() => nextRowTop(view, row)).toBeCloseTo(top + 22, 0);
  const heights = await view.locator(".list-row").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(new Set(heights)).toEqual(new Set([22]));

  // The key on the cursor row unfolds; Escape folds.
  await cursorOn(row);
  await page.keyboard.press("l");
  await expect(view.locator(".list-panel .checklist-item")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(view.locator(".list-panel")).toHaveCount(0);
  await expect.poll(() => nextRowTop(view, row)).toBeCloseTo(top + 22, 0);
});

test("the column shows done/total and sorts by fraction", async ({ page }) => {
  const view = await openWorkList(page);
  const toggle = view.locator(".list-col-toggle");
  await expect(toggle).toHaveAttribute("title", "Show checklist column");
  try {
    await toggle.click();
    await expect(toggle).toHaveAttribute("title", "Hide checklist column");
    const th = view.locator('.list-th[data-col="checklist"]');
    await expect(th).toBeVisible();
    const row = await reveal(view, TITLE);
    await expect(row.locator(".list-checklist .checklist-progress")).toHaveText("1/3");
    await expect(row.locator(".list-title .checklist-progress")).toHaveCount(0);
    // The column lines up with its header.
    expect((await boxOf(row.locator(".list-checklist"))).y).toBeGreaterThan(0);
    const thX = (await th.boundingBox())!.x;
    const cellX = (await row.locator(".list-checklist").boundingBox())!.x;
    expect(cellX).toBeCloseTo(thX, 0);

    // Ascending: rows with a checklist first, rows without last.
    await th.click();
    await expect(th).toHaveAttribute("aria-sort", "ascending");
    await view.locator(".list-scroll").evaluate((el) => el.scrollTo(0, 0));
    const first = view.locator(".list-row").first();
    const tops = await view.locator(".list-row").evaluateAll((els) =>
      els.map((e) => ({ top: e.getBoundingClientRect().top, text: e.textContent ?? "" })),
    );
    tops.sort((a, b) => a.top - b.top);
    expect(tops[0].text).toContain(TITLE);
    await expect(first).toBeVisible();
    await th.click(); // descending
    await th.click(); // back to the default order
    await expect(th).toHaveAttribute("aria-sort", "none");
  } finally {
    await page.evaluate(() => localStorage.removeItem("iss.list.checklist.v1"));
  }
});

test("Move to repo… is in the row menu of a local issue", async ({ page }) => {
  const view = await openWorkList(page);
  const row = await reveal(view, TITLE);
  await row.locator(".issue-title").click({ button: "right" });
  const labels = page.locator(".row-menu .row-menu-label");
  await expect(labels.filter({ hasText: /^Move to repo…$/ })).toHaveCount(1);
  await expect(labels.filter({ hasText: /^Checklist$/ })).toHaveCount(1);
  await labels.filter({ hasText: /^Move to repo…$/ }).click();
  const pop = page.locator(".quick-pop");
  await expect(pop).toBeVisible();
  // Every other local repo, in config order (home sorts first), grouped by workspace/project.
  await expect(pop.locator(".quick-group")).toHaveText(["home/misc", "work/example"]);
  await expect(pop.locator(".quick-item")).toHaveCount(2);
  await expect(pop.locator(".quick-item").first()).toContainText("mgmt");
  await expect(pop.locator(".quick-item").nth(1)).toContainText("web");
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  // Nothing moved.
  expect(fs.readdirSync(file("work/example/api")).some((n) => n.startsWith("19-"))).toBe(true);

  // The menu's Checklist unfolds too.
  await row.locator(".issue-title").click({ button: "right" });
  await labels.filter({ hasText: /^Checklist$/ }).click();
  await expect(view.locator(".list-panel .checklist-item")).toHaveCount(3);
});
