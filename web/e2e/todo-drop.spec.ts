// Dropping on the TODO anywhere in a section: an item row's upper half → before it, its lower half
// → after it (an insertion line shows), the empty space below the last row → the end of that
// section, a heading → the end of its section as before. A selected line brings the selection;
// a board issue lands where it is dropped. Mouse drags; every test puts TODO.md back.
import type { Locator, Page } from "@playwright/test";
import { expect, openWorkBoard, boardRow, read, start, test, todoRow, todoView, under, writeTodo } from "./helpers";

test.describe.configure({ mode: "serial" });

const LEGAL = "reply from legal about the contract";
const BOB = "call bob about budget";
const PARCEL = "pick up parcel";
const KNIVES = "learn to sharpen"; // other specs rename its tool

let original = "";
test.beforeAll(() => {
  original = read("TODO.md");
});
test.afterEach(async ({ page }) => {
  await writeTodo(page, original);
});

/** Short names of the lines under a heading: an issue's ref, a task's text. */
const namesIn = (todo: string, heading: string): string[] =>
  under(todo, heading).map((l) => l.match(/\[([^\]]+)\]\(/)?.[1] ?? l.replace(/^- \[.\] /, "").split(" #")[0]);
const names = (heading: string): string[] => namesIn(read("TODO.md"), heading);
/** The section as it was before the test (other specs may have added lines), with `item` taken out
 * and put before or after `other`, or at the end. */
function expected(heading: string, item: string, at?: { before: string } | { after: string }): string[] {
  const out = namesIn(original, heading).filter((n) => n !== item);
  if (!at) return [...out, item];
  const i = out.indexOf("before" in at ? at.before : at.after);
  expect(i, `${heading} has the target line`).toBeGreaterThanOrEqual(0);
  out.splice("before" in at ? i : i + 1, 0, item);
  return out;
}
const without = (heading: string, ...items: string[]) => namesIn(original, heading).filter((n) => !items.includes(n));

/** Drags `from` to (x, y), checks `during` while still over it, then drops. */
async function drag(page: Page, from: Locator, x: number, y: number, during?: () => Promise<void>): Promise<void> {
  const b = (await from.locator(".todo-title, .issue-title").first().boundingBox())!;
  await page.mouse.move(b.x + 4, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 10, b.y + b.height / 2 + 6, { steps: 3 });
  await page.mouse.move(x, y, { steps: 10 });
  if (during) await during();
  await page.mouse.up();
}

/** A point in the upper or lower quarter of a row. */
async function half(row: Locator, which: "upper" | "lower"): Promise<[number, number]> {
  const b = (await row.boundingBox())!;
  return [b.x + b.width / 3, which === "upper" ? b.y + b.height * 0.25 : b.y + b.height * 0.75];
}

test("the lower half of a row in another section drops after it, with an insertion line", async ({ page }) => {
  await start(page);
  const target = todoRow(page, "reply from legal");
  const [x, y] = await half(target, "lower");
  await drag(page, todoRow(page, "call bob"), x, y, async () => {
    await expect(target).toHaveClass(/(^|\s)drop-bottom(\s|$)/);
    await expect(target).not.toHaveClass(/drop-top/);
  });
  await expect.poll(() => names("Waiting")).toEqual(expected("Waiting", BOB, { after: LEGAL }));
  expect(names("Now")).toEqual(without("Now", BOB));
  await expect(target).not.toHaveClass(/drop-/);
});

test("the upper half of a row drops before it", async ({ page }) => {
  await start(page);
  const target = todoRow(page, "reply from legal");
  const [x, y] = await half(target, "upper");
  await drag(page, todoRow(page, "call bob"), x, y, async () => {
    await expect(target).toHaveClass(/(^|\s)drop-top(\s|$)/);
  });
  await expect.poll(() => names("Waiting")).toEqual(expected("Waiting", BOB, { before: LEGAL }));
});

test("the empty space below the last row drops at the end of that section", async ({ page }) => {
  await start(page);
  const last = todoRow(page, "read the SRE book");
  const b = (await last.boundingBox())!;
  const body = (await todoView(page).locator(".view-body").boundingBox())!;
  expect(body.y + body.height).toBeGreaterThan(b.y + b.height + 40);
  await drag(page, todoRow(page, "api#1"), b.x + b.width / 3, b.y + b.height + 30, async () => {
    await expect(last).toHaveClass(/(^|\s)drop-bottom(\s|$)/);
  });
  await expect.poll(() => names("Someday")).toEqual(expected("Someday", "api#1"));
  expect(names("Now")).toEqual(without("Now", "api#1"));
});

test("a heading drop still goes to the end of its section", async ({ page }) => {
  await start(page);
  const heading = todoView(page).locator(".todo-heading", { hasText: "Waiting" });
  const [x, y] = await half(heading, "upper");
  await drag(page, todoRow(page, "api#1"), x, y, async () => {
    await expect(heading).toHaveClass(/(^|\s)drop-into(\s|$)/);
  });
  await expect.poll(() => names("Waiting")).toEqual(expected("Waiting", "api#1"));
});

test("a selected line brings the selection, in file order", async ({ page }) => {
  await start(page);
  await todoRow(page, "api#1").locator(".todo-title").first().click({ modifiers: ["Control"] });
  await todoRow(page, "pick up parcel").locator(".todo-title").click({ modifiers: ["Control"] });
  await expect(todoView(page).locator(".todo-row.selected")).toHaveCount(2);
  const [x, y] = await half(todoRow(page, "learn to sharpen"), "lower");
  await drag(page, todoRow(page, "pick up parcel"), x, y);
  await expect.poll(() => names("Someday")).toEqual(
    namesIn(original, "Someday").flatMap((n) => (n.startsWith(KNIVES) ? [n, "api#1", PARCEL] : [n])),
  );
  expect(names("Now")).toEqual(without("Now", "api#1"));
  expect(names("Waiting")).toEqual(without("Waiting", PARCEL));
});

test("an issue from a board drops before a row", async ({ page }) => {
  await start(page);
  const view = await openWorkBoard(page);
  const target = todoRow(page, "pick up parcel");
  const [x, y] = await half(target, "upper");
  await drag(page, boardRow(view, "api#2"), x, y, async () => {
    await expect(target).toHaveClass(/(^|\s)drop-top(\s|$)/);
  });
  await expect.poll(() => names("Waiting")).toEqual(expected("Waiting", "api#2", { before: PARCEL }));
});
