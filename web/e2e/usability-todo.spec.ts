// The TODO view's mouse paths (usability plan Task 10): the row menu (right click, "⋯",
// Shift+F10 / ContextMenu), its items with their keys, acting on the right-clicked row or the
// selection, the header buttons, and opening an issue by double click or its ref. Writes its own
// TODO.md (restored after each test); the mgmt#2 line on it is the only issue it touches.
import type { Locator, Page } from "@playwright/test";
import { cursorOn, expect, file, issuePath, read, tab, test, todoRow, todoView, under, writeTodo } from "./helpers";
import fs from "node:fs";

test.describe.configure({ mode: "serial" });

const MGMT2 = "- [ ] [mgmt#2](home/misc/mgmt/2-renew-domain.md) Renew domain #todo !! [2026-12-20]";
const BODY = `
## Now

- [ ] menu task one
- [ ] menu task two
- [ ] menu task three
${MGMT2}

## Later

`;

let original = "";

test.beforeEach(async ({ page }) => {
  original = read("TODO.md");
  const head = original.slice(0, original.indexOf("\n## "));
  await writeTodo(page, head + "\n" + BODY);
  await page.goto("/");
  await expect(todoRow(page, "menu task one")).toBeVisible();
});

test.afterEach(async ({ page }) => {
  await writeTodo(page, original);
});

const menu = (page: Page): Locator => page.locator(".kmenu.row-menu").first();
const item = (page: Page, id: string): Locator => menu(page).locator(`[data-id="${id}"]`);
const lineWith = (text: string): string => read("TODO.md").split("\n").find((l) => l.includes(text)) ?? "";

async function rightClick(row: Locator): Promise<void> {
  await row.locator(".todo-title, .todo-heading-name").first().click({ button: "right" });
  await expect(row.page().locator(".kmenu.row-menu")).toBeVisible();
}

async function expectItem(page: Page, id: string, label: string, keys: string): Promise<void> {
  await expect(item(page, id).locator(".row-menu-label")).toHaveText(label);
  if (keys) await expect(item(page, id).locator("kbd")).toHaveText(keys);
  else await expect(item(page, id).locator("kbd")).toHaveCount(0);
}

test("the ⋯ button shows on the cursor row and the hovered row only", async ({ page }) => {
  const one = todoRow(page, "menu task one");
  const two = todoRow(page, "menu task two");
  const three = todoRow(page, "menu task three");
  await cursorOn(one);
  await page.mouse.move(0, 0);
  await expect(one.locator(".row-more")).toBeVisible();
  await expect(two.locator(".row-more")).toBeHidden();
  await two.hover();
  await expect(two.locator(".row-more")).toBeVisible();
  await expect(one.locator(".row-more")).toBeVisible();
  await expect(three.locator(".row-more")).toBeHidden();
  await expect(one.locator(".row-more")).toHaveAttribute("title", "Actions (Shift+F10)");

  // The button opens the menu on its row.
  await two.locator(".row-more").click();
  await expect(menu(page)).toBeVisible();
  await expect(two).toHaveClass(/(^|\s)cursor(\s|$)/);
});

test("right-click a task shows its items with keys", async ({ page }) => {
  await rightClick(todoRow(page, "menu task two"));
  await expectItem(page, "move", "Mark", "m");
  await expectItem(page, "priority", "Priority", "0–3");
  await expectItem(page, "close", "Cross out", "c");
  await expectItem(page, "remove", "Remove from TODO", "Del");
  await expectItem(page, "toHeading", "Move to heading", "h");
  await expectItem(page, "toIssue", "Into a local issue…", "i");
  await expect(item(page, "open")).toHaveCount(0);
  await expect(item(page, "openBeside")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
});

test("the menu acts on the right-clicked row, not the old cursor", async ({ page }) => {
  const one = todoRow(page, "menu task one");
  const two = todoRow(page, "menu task two");
  await cursorOn(one);
  await one.locator(".todo-title").click(); // the title field opens on the cursor row
  await expect(todoView(page).locator("input.quick-input")).toBeFocused();

  await rightClick(two);
  await expect(two).toHaveClass(/(^|\s)cursor(\s|$)/);
  await item(page, "priority").click();
  await page.locator(".kmenu.row-menu .row-menu-label").getByText("!!", { exact: true }).click();
  await expect.poll(() => lineWith("menu task two")).toBe("- [ ] menu task two !!");
  expect(lineWith("menu task one")).toBe("- [ ] menu task one");
  await expect(todoView(page).locator("input.quick-input")).toHaveCount(0);
});

test("Due… opens the field focused; typing goes into it", async ({ page }) => {
  const two = todoRow(page, "menu task two");
  await rightClick(two);
  await item(page, "due").click();
  await expect(menu(page)).toHaveCount(0);
  const input = two.locator("input.quick-input");
  await expect(input).toBeFocused();
  await page.keyboard.type("2027-01-02");
  await page.keyboard.press("Enter");
  await expect.poll(() => lineWith("menu task two")).toContain("[2027-01-02]");
  expect(lineWith("menu task one")).toBe("- [ ] menu task one");
});

test("Escape closes the menu and j still moves", async ({ page }) => {
  const one = todoRow(page, "menu task one");
  await cursorOn(one);
  await rightClick(one);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await page.keyboard.press("j");
  await expect(todoRow(page, "menu task two")).toHaveClass(/(^|\s)cursor(\s|$)/);
});

test("Shift+F10 and the ContextMenu key open it on the cursor row", async ({ page }) => {
  const row = todoView(page).locator('.todo-row[data-address="me:mgmt#2"]');
  await cursorOn(row);
  await page.mouse.move(0, 0);
  const rowBox = (await row.boundingBox())!;

  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  await expectItem(page, "open", "Open", "Enter");
  const box = (await menu(page).boundingBox())!;
  expect(Math.abs(box.y - (rowBox.y + rowBox.height))).toBeLessThan(4);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);

  await page.keyboard.press("ContextMenu");
  await expect(menu(page)).toBeVisible();
  await expect(item(page, "open")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
});

test("on a selection the menu says how many and leaves out single-row items", async ({ page }) => {
  const one = todoRow(page, "menu task one");
  const three = todoRow(page, "menu task three");
  await one.locator(".todo-title").click({ modifiers: ["Control"] });
  await three.locator(".todo-title").click({ modifiers: ["Control"] });
  await expect(page.locator(".bulk-count")).toHaveText("2 selected");

  await rightClick(one);
  await expect(menu(page).locator(".row-menu-head")).toHaveText("2 selected");
  await expect(item(page, "editTitle")).toHaveCount(0);
  await expect(item(page, "select")).toHaveCount(0);
  await expect(item(page, "toIssue")).toHaveCount(0);
  await item(page, "toHeading").click();
  await page.locator(".kmenu.row-menu .row-menu-label").getByText("Later", { exact: true }).click();
  await expect
    .poll(() => under(read("TODO.md"), "Later"))
    .toEqual(["- [ ] menu task one", "- [ ] menu task three"]);
  expect(under(read("TODO.md"), "Now")).toEqual(["- [ ] menu task two", MGMT2]);
});

test("right-click outside the selection clears it", async ({ page }) => {
  const one = todoRow(page, "menu task one");
  const two = todoRow(page, "menu task two");
  const three = todoRow(page, "menu task three");
  await one.locator(".todo-title").click({ modifiers: ["Control"] });
  await three.locator(".todo-title").click({ modifiers: ["Control"] });
  await expect(page.locator(".bulk-count")).toHaveText("2 selected");

  await rightClick(two);
  await expect(menu(page).locator(".row-menu-head")).toHaveCount(0);
  await expect(page.locator(".bulk-count")).toHaveCount(0);
  await expect(two).toHaveClass(/(^|\s)cursor(\s|$)/);
  await expect(item(page, "editTitle")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("double-click opens the issue and writes nothing", async ({ page }) => {
  const issueFile = issuePath("home/misc/mgmt/2");
  const todoBefore = read("TODO.md");
  const issueBefore = read(issueFile);
  const mtime = fs.statSync(file(issueFile)).mtimeMs;
  const row = todoView(page).locator('.todo-row[data-address="me:mgmt#2"]');
  await cursorOn(row); // the second click of the double click would start a title edit
  await row.locator(".todo-title").dblclick();
  await expect(tab(page, "mgmt#2")).toBeVisible();
  await expect(page.locator(".editor")).toBeVisible();
  await expect(row.locator("input.quick-input")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(read("TODO.md")).toBe(todoBefore);
  expect(read(issueFile)).toBe(issueBefore);
  expect(fs.statSync(file(issueFile)).mtimeMs).toBe(mtime);
});

test("the ref opens the issue", async ({ page }) => {
  const row = todoView(page).locator('.todo-row[data-address="me:mgmt#2"]');
  await row.locator("a.ref").click();
  await expect(tab(page, "mgmt#2")).toBeVisible();
  await expect(page.locator(".editor")).toBeVisible();
});

test("header buttons add a task, add a heading and select all", async ({ page }) => {
  const head = todoView(page).locator(".view-head");
  const addTask = head.getByRole("button", { name: "+ task" });
  const addHeading = head.getByRole("button", { name: "+ heading" });
  const selectAll = head.getByRole("button", { name: "Select all" });
  await expect(addTask).toHaveAttribute("title", "Add a task (a)");
  await expect(addHeading).toHaveAttribute("title", "Add a heading (A)");
  await expect(selectAll).toHaveAttribute("title", "Select all (X)");

  await cursorOn(todoRow(page, "menu task two"));
  await addTask.click();
  await expect(todoView(page).locator(".todo-add input")).toBeFocused();
  await page.keyboard.type("header task");
  await page.keyboard.press("Enter");
  await expect.poll(() => under(read("TODO.md"), "Now")).toContain("- [ ] header task");

  await addHeading.click();
  await expect(todoView(page).locator(".todo-add input")).toBeFocused();
  await page.keyboard.type("Header heading");
  await page.keyboard.press("Enter");
  await expect.poll(() => read("TODO.md")).toContain("## Header heading");

  await selectAll.click();
  await expect(page.locator(".bulk-count")).toHaveText("5 selected");
  await selectAll.click();
  await expect(page.locator(".bulk-count")).toHaveCount(0);
});
