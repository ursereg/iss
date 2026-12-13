// Board: checklist progress, unfold, tick; Move to repo… (checklists/move/align plan Task 10).
// Changes web#13's file (a checklist appended) and moves web#7 to home/misc/mgmt and back; both
// are put back at the end.
import fs from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { boardRow, cursorOn, expect, file, issuePath, openWorkBoard, read, start, test, write } from "./helpers";

test.describe.configure({ mode: "serial" });

const WEB13 = "work/example/web/13";
const WEB7 = "work/example/web/7";
const BLOCK = "\n- [ ] first **bold**\n  - [x] nested\n- [ ] third\n```\n- [ ] in code\n```\n";

let web13 = "";
let web13Bytes = "";

test.beforeAll(() => {
  web13 = issuePath(WEB13);
  web13Bytes = read(web13);
  // The description ends where the read-only comments section starts.
  const at = web13Bytes.indexOf("<!-- iss:comments");
  const head = at < 0 ? web13Bytes : web13Bytes.slice(0, at);
  const tail = at < 0 ? "" : web13Bytes.slice(at);
  write(web13, `${head.replace(/\n*$/, "\n")}${BLOCK}\n${tail}`);
});

test.afterAll(() => {
  write(web13, web13Bytes);
});

const progress = (row: Locator): Locator => row.locator(".checklist-progress");
const panel = (view: Locator): Locator => view.locator(".checklist-panel");
const card = (view: Locator, ref: string): Locator => boardRow(view, ref).locator("xpath=..");
const withoutUpdated = (s: string): string =>
  s
    .split("\n")
    .filter((l) => !l.startsWith("updated:"))
    .join("\n");

/** web#13's `checklist` as the server lists it (after a raw write the watcher may lag). */
async function listed(page: Page): Promise<unknown> {
  const body = (await (await page.request.get("/api/issues")).json()) as {
    issues: { short_ref: string; checklist: unknown }[];
  };
  return body.issues.find((i) => i.short_ref === "web#13")?.checklist ?? null;
}

async function board(page: Page): Promise<Locator> {
  await expect.poll(() => listed(page), { timeout: 10_000 }).toEqual([1, 3]);
  await start(page);
  const view = await openWorkBoard(page);
  await expect(progress(boardRow(view, "web#13"))).toHaveText("1/3");
  return view;
}

test("card shows 1/3; a folded card is as tall as a card without a checklist", async ({ page }) => {
  const view = await board(page);
  const row = boardRow(view, "web#13");
  // After the title (and its "⋯"), before the tags.
  const order = await row.evaluate((el) =>
    [...el.children].map((c) => c.className).filter((c) => /issue-title|checklist-progress|tags/.test(String(c))),
  );
  const at = order.findIndex((c) => String(c).includes("checklist-progress"));
  expect(at).toBeGreaterThan(order.findIndex((c) => String(c).includes("issue-title")));
  // Rows without a checklist render none.
  await expect(progress(boardRow(view, "web#12"))).toHaveCount(0);
  await expect(view.locator(".checklist-progress")).toHaveCount(1);
  const h13 = (await row.boundingBox())!.height;
  const h12 = (await boardRow(view, "web#12").boundingBox())!.height;
  expect(h13).toBe(h12);
  expect((await card(view, "web#13").boundingBox())!.height).toBe((await card(view, "web#12").boundingBox())!.height);
});

test("click unfolds below the card, inside its column; Escape folds", async ({ page }) => {
  const view = await board(page);
  const row = boardRow(view, "web#13");
  await progress(row).click();
  await expect(progress(row)).toHaveAttribute("aria-expanded", "true");
  const items = panel(view).locator(".checklist-item");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("first bold");
  await expect(items.nth(0).locator("strong")).toHaveText("bold");
  // Nested item indented; code-fence item not listed.
  const pad = await items.nth(1).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(pad).toBeGreaterThan(0);
  await expect(panel(view)).not.toContainText("in code");

  // Below the card, inside the card's column.
  const p = (await panel(view).boundingBox())!;
  const r = (await row.boundingBox())!;
  expect(p.y).toBeGreaterThanOrEqual(r.y + r.height - 1);
  const col = card(view, "web#13").locator("xpath=ancestor::div[contains(@class,'board-col')]");
  await expect(col.locator(".checklist-panel")).toHaveCount(1);
  const c = (await col.boundingBox())!;
  expect(p.x).toBeGreaterThanOrEqual(c.x - 1);
  expect(p.x + p.width).toBeLessThanOrEqual(c.x + c.width + 1);
  // The click did not open an editor or start a title edit.
  await expect(row.locator("input")).toHaveCount(0);

  // Escape (focus in the board) folds; a second click on the progress unfolds, again folds.
  await page.keyboard.press("Escape");
  await expect(panel(view)).toHaveCount(0);
  await expect(progress(row)).toHaveAttribute("aria-expanded", "false");
  await progress(row).click();
  await expect(panel(view)).toHaveCount(1);
  await progress(row).click();
  await expect(panel(view)).toHaveCount(0);

  // `l` on the cursor card unfolds and folds; the row menu's Checklist unfolds.
  await cursorOn(row);
  await page.keyboard.press("l");
  await expect(panel(view)).toHaveCount(1);
  await page.keyboard.press("l");
  await expect(panel(view)).toHaveCount(0);
  await row.click({ button: "right" });
  await page.locator(".row-menu .kmenu-item", { hasText: "Checklist" }).first().click();
  await expect(panel(view)).toHaveCount(1);
  // Escape with focus inside the panel folds too.
  await items.nth(0).locator("input").focus();
  await page.keyboard.press("Escape");
  await expect(panel(view)).toHaveCount(0);
});

test("tick from the board writes the line", async ({ page }) => {
  const view = await board(page);
  const before = read(web13);
  await progress(boardRow(view, "web#13")).click();
  await panel(view).locator(".checklist-item").nth(2).locator("input").click();
  await expect.poll(() => read(web13).includes("\n- [x] third\n")).toBe(true);
  // Only that line (and `updated:`) changed.
  const a = withoutUpdated(before).split("\n");
  const b = withoutUpdated(read(web13)).split("\n");
  expect(b.length).toBe(a.length);
  expect(a.filter((l, i) => l !== b[i])).toEqual(["- [ ] third"]);
  await expect(progress(boardRow(view, "web#13"))).toHaveText("2/3");
  await expect(panel(view).locator(".checklist-item").nth(2).locator("input")).toBeChecked();
});

test.describe("move", () => {
  // The Preview follows the cursor card; the `issues` event of the move (and of its undo) can reach
  // the page before the `renamed` that moves the cursor, so the Preview refetches the old address
  // once and gets a 404 (the browser logs it). Nothing else may log.
  test.use({
    allowErrors: [/^Failed to load resource: the server responded with a status of 404 \(Not Found\)$/],
  });

  test("Move to repo… on web#7 moves it to home/misc/mgmt; the board drops it; Ctrl+Z brings it back as web#7", async ({
    page,
  }) => {
    const path7 = issuePath(WEB7);
    const bytes7 = read(path7);
    try {
      await start(page);
      const view = await openWorkBoard(page);
      await boardRow(view, "web#7").click({ button: "right" });
      await page.locator(".row-menu .kmenu-item", { hasText: "Move to repo…" }).first().click();
      const pop = page.locator(".quick-pop");
      await expect(pop).toBeVisible();
      // api under work/example, mgmt under home/misc; web (its own repo) not offered.
      const groups = await pop.locator(".quick-group").allTextContents();
      expect(groups.map((g) => g.trim()).sort()).toEqual(["home/misc", "work/example"]);
      await expect(pop.locator(".quick-item")).toHaveCount(2);
      await pop.locator(".quick-item", { hasText: "mgmt" }).click();

      await expect(boardRow(view, "web#7")).toHaveCount(0);
      await expect.poll(() => fs.existsSync(file(path7))).toBe(false);
      await expect(page.locator("body")).toContainText(/moved web#7 → mgmt#\d+/);

      await view.locator(".board-head").first().click();
      await page.keyboard.press("Control+z");
      await expect.poll(() => fs.existsSync(file(path7))).toBe(true);
      await expect(boardRow(view, "web#7")).toBeVisible();
      expect(withoutUpdated(read(path7))).toBe(withoutUpdated(bytes7));
    } finally {
      // The move's undo already put it back; if a step failed, at least restore the bytes.
      if (!fs.existsSync(file(path7))) write(path7, bytes7);
    }
  });
});
