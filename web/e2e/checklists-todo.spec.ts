// TODO rows: checklist progress, the unfolded panel and its ticks, and Move to repo… (checklists/move
// plan Task 9). Writes api#13's file (a checklist appended), a `## Checklist e2e` heading with api#13
// and mgmt#5 on TODO.md, and moves mgmt#5 away and back; every file is written back at the end.
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { cursorOn, dockTab, expect, file, issuePath, read, test, todoView, under, write, writeTodo } from "./helpers";

test.describe.configure({ mode: "serial" });

const HEADING = "Checklist e2e";
const CHECKLIST = "\n- [ ] first **bold**\n  - [x] nested\n- [ ] third\n```\n- [ ] in code\n```\n";
const MGMT5_TITLE = "Fix bike brakes";

let api13 = "";
let mgmt5 = "";
let api13Original = "";
let mgmt5Original = "";
let todoOriginal = "";
let todoWritten = "";

/** The issue's line as `iss board` renders it in the workspace's BOARD.md, its link made root-relative. */
function boardLine(workspace: string, ref: string): string {
  const line = read(`${workspace}/BOARD.md`)
    .split("\n")
    .find((l) => l.includes(`[${ref}](`));
  expect(line, `${ref} on ${workspace}/BOARD.md`).toBeTruthy();
  return (line as string).replace(/\]\((?!\w+\/\w+\/\w+\/)([^)]+)\)/, (_, p: string) => {
    const abs = path.relative(root(), path.resolve(file(workspace), p));
    return `](${abs})`;
  });
}
const root = (): string => file("");

/** The file's body: between the front matter and the comments block. */
const body = (text: string): string => text.split(/^---$/m).slice(2).join("---").split("<!-- iss:comments")[0];
/** `text` with `add` at the end of its description (before the comments block). */
function addToDescription(text: string, add: string): string {
  const at = text.indexOf("<!-- iss:comments");
  const head = (at < 0 ? text : text.slice(0, at)).replace(/\n*$/, "\n");
  return head + add + "\n" + (at < 0 ? "" : text.slice(at));
}
const withoutUpdated = (text: string): string => text.replace(/^updated:.*$/m, "");

/** Files of the api repo holding the moved issue's title. */
const apiFilesWith = (title: string): string[] =>
  fs
    .readdirSync(file("work/example/api"))
    .filter(
      (n) => n.endsWith(".md") && fs.readFileSync(path.join(file("work/example/api"), n), "utf8").includes(title),
    );

test.beforeAll(async ({ browser }) => {
  api13 = issuePath("work/example/api/13");
  mgmt5 = issuePath("home/misc/mgmt/5");
  api13Original = read(api13);
  mgmt5Original = read(mgmt5);
  todoOriginal = read("TODO.md");
  write(api13, addToDescription(api13Original, CHECKLIST));
  todoWritten =
    todoOriginal.replace(/\n*$/, "\n") +
    `\n## ${HEADING}\n\n${boardLine("work", "api#13")}\n${boardLine("home", "mgmt#5")}\n`;
  const page = await browser.newPage();
  await writeTodo(page, todoWritten);
  await page.close();
});

test.afterAll(async ({ browser }) => {
  // A failed move test may have left mgmt#5 in api: put the file back where it was.
  if (!fs.existsSync(file(mgmt5))) {
    for (const n of apiFilesWith(MGMT5_TITLE)) fs.rmSync(path.join(file("work/example/api"), n));
  }
  write(mgmt5, mgmt5Original);
  write(api13, api13Original);
  const page = await browser.newPage();
  await writeTodo(page, todoOriginal);
  await page.close();
});

const row = (page: Page, ref: string): Locator => todoView(page).locator(`.todo-row[data-address="me:${ref}"]`);
const panel = (page: Page): Locator => todoView(page).locator(".todo-checklist");

async function open(page: Page): Promise<void> {
  await page.goto("/");
  await expect(row(page, "api#13").locator(".checklist-progress")).toHaveText("1/3");
}

test("progress shows 1/3 after the title, before the tags; rows keep their height", async ({ page }) => {
  await open(page);
  const r = row(page, "api#13");
  const progress = r.locator(".checklist-progress");
  const title = await r.locator(".todo-title").first().boundingBox();
  const p = await progress.boundingBox();
  const tags = await r.locator(".todo-tags").boundingBox();
  expect(title && p && tags).toBeTruthy();
  expect(p!.x).toBeGreaterThanOrEqual(title!.x + title!.width);
  expect(tags!.x).toBeGreaterThanOrEqual(p!.x + p!.width);
  expect(p!.y).toBeGreaterThanOrEqual((await r.boundingBox())!.y);
  const h = (await r.boundingBox())!.height;
  expect(Math.round(h)).toBe(Math.round((await row(page, "mgmt#5").boundingBox())!.height));
  expect(Math.round(h)).toBe(Math.round((await row(page, "api#1").boundingBox())!.height));
  // Rows without a checklist have no progress element.
  await expect(row(page, "mgmt#5").locator(".checklist-progress")).toHaveCount(0);
  await expect(row(page, "api#1").locator(".checklist-progress")).toHaveCount(0);
});

test("click on the progress unfolds the items indented; click again, Escape or l folds", async ({ page }) => {
  await open(page);
  const r = row(page, "api#13");
  const progress = r.locator(".checklist-progress");
  await progress.click();
  const items = panel(page).locator(".checklist-item");
  await expect(items).toHaveCount(3);
  await expect(progress).toHaveAttribute("aria-expanded", "true");
  await expect(items.nth(0).locator(".checklist-text strong")).toHaveText("bold");
  await expect(items.nth(1).locator("input")).toBeChecked();
  // The panel follows its row, its items start under the title; the nested item is indented more.
  const rowBox = (await r.boundingBox())!;
  const panelBox = (await panel(page).boundingBox())!;
  expect(Math.round(panelBox.y)).toBe(Math.round(rowBox.y + rowBox.height));
  const titleX = (await r.locator(".todo-title").first().boundingBox())!.x;
  const first = (await items.nth(0).locator("input").boundingBox())!.x;
  const nested = (await items.nth(1).locator("input").boundingBox())!.x;
  expect(Math.abs(first - titleX)).toBeLessThan(8);
  expect(nested).toBeGreaterThan(first + 8);
  // The folded row keeps its height.
  expect(Math.round(rowBox.height)).toBe(Math.round((await row(page, "mgmt#5").boundingBox())!.height));

  await progress.click();
  await expect(panel(page)).toHaveCount(0);

  await progress.click();
  await expect(items).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);

  await expect(r).toHaveClass(/(^|\s)cursor(\s|$)/);
  await page.keyboard.press("l");
  await expect(items).toHaveCount(3);
  await page.keyboard.press("l");
  await expect(panel(page)).toHaveCount(0);
});

test("the row menu's Checklist (l) unfolds", async ({ page }) => {
  await open(page);
  await row(page, "api#13").locator(".todo-title").first().click({ button: "right" });
  const item = page.locator(".kmenu.row-menu").first().locator('[data-id="checklist"]');
  await expect(item.locator(".row-menu-label")).toHaveText("Checklist");
  await expect(item.locator("kbd")).toHaveText("l");
  await item.click();
  await expect(panel(page).locator(".checklist-item")).toHaveCount(3);
  // A row without a checklist has no such item.
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await row(page, "mgmt#5").locator(".todo-title").first().click({ button: "right" });
  await expect(page.locator(".kmenu.row-menu").first()).toBeVisible();
  await expect(page.locator(".kmenu.row-menu").first().locator('[data-id="checklist"]')).toHaveCount(0);
});

test("one unfolded row per view", async ({ page }) => {
  try {
    write(mgmt5, addToDescription(mgmt5Original, "\n- [x] pads\n"));
    await open(page);
    const other = row(page, "mgmt#5").locator(".checklist-progress");
    await expect(other).toHaveText("1/1");
    await row(page, "api#13").locator(".checklist-progress").click();
    await expect(panel(page)).toHaveAttribute("data-address", "me:api#13");
    await other.click();
    await expect(panel(page)).toHaveCount(1);
    await expect(panel(page)).toHaveAttribute("data-address", "me:mgmt#5");
    await expect(panel(page).locator(".checklist-item")).toHaveText(["pads"]);
  } finally {
    write(mgmt5, mgmt5Original);
  }
  // The checklist went while unfolded: the panel says so until folded.
  await expect(row(page, "mgmt#5").locator(".checklist-progress")).toHaveCount(0);
  await expect(panel(page).locator(".checklist-line")).toHaveText("no checklist any more");
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
});

test("ticking rewrites only that line; the Log shows the edit; Ctrl+Z restores", async ({ page }) => {
  await open(page);
  const before = read(api13);
  await row(page, "api#13").locator(".checklist-progress").click();
  const third = panel(page).locator(".checklist-item", { hasText: "third" }).locator("input");
  await third.click();
  await expect.poll(() => read(api13)).toContain("- [x] third");
  const a = withoutUpdated(before).split("\n");
  const b = withoutUpdated(read(api13)).split("\n");
  expect(b.length).toBe(a.length);
  expect(a.filter((l, i) => l !== b[i])).toEqual(["- [ ] third"]);
  await expect(row(page, "api#13").locator(".checklist-progress")).toHaveText("2/3");
  await expect(third).toBeChecked();

  await page.keyboard.press("Shift+L");
  await expect(dockTab(page, "Log")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".log-entry").first().locator(".log-summary")).toHaveText("edit api#13: description");

  await todoView(page).locator(".view-title").click();
  await page.keyboard.press("Control+z");
  await expect.poll(() => body(read(api13))).toBe(body(before));
  await expect(row(page, "api#13").locator(".checklist-progress")).toHaveText("1/3");
});

test.describe("refused tick", () => {
  test.use({ allowErrors: [/status of 409/] });

  test("tick after the file changed on disk is refused; the list reloads; the file keeps the other change", async ({
    page,
  }) => {
    await open(page);
    const before = read(api13);
    const changed = before.replace("- [ ] third\n", "- [ ] third\noutside change\n");
    expect(changed).not.toBe(before);
    try {
      await row(page, "api#13").locator(".checklist-progress").click();
      await expect(panel(page).locator(".checklist-item")).toHaveCount(3);
      // The file changes on disk after the panel was read, just before the tick reaches the server
      // (written from the route, so the page cannot have seen it yet).
      await page.route("**/api/issue/edit", async (route) => {
        write(api13, changed);
        await route.continue();
      });
      await panel(page).locator(".checklist-item", { hasText: "first" }).locator("input").click();
      await expect(panel(page).locator(".checklist-note")).toBeVisible();
      await page.unroute("**/api/issue/edit");
      expect(read(api13)).toBe(changed);
      expect(read(api13)).toContain("- [ ] first **bold**");
      // The panel shows the issue as it is now: nothing ticked.
      await expect(panel(page).locator(".checklist-item", { hasText: "first" }).locator("input")).not.toBeChecked();
    } finally {
      write(api13, before);
    }
  });
});

test("an editor open on api#13 follows a tick", async ({ page }) => {
  await open(page);
  const r = row(page, "api#13");
  await cursorOn(r);
  await page.keyboard.press("Control+Enter");
  const source = page.locator(".editor textarea[id^='desc-']");
  await expect(source).toHaveValue(/- \[ \] first \*\*bold\*\*/);
  const before = read(api13);
  try {
    await r.locator(".checklist-progress").click();
    await panel(page).locator(".checklist-item", { hasText: "first" }).locator("input").click();
    await expect.poll(() => read(api13)).toContain("- [x] first **bold**");
    await expect(source).toHaveValue(/- \[x\] first \*\*bold\*\*/);
  } finally {
    write(api13, before);
  }
});

test.describe("move", () => {
  // The dock's Preview follows the cursor row's issue: when the issue under it moves away (and back),
  // the `issues` event refetches the old address once before the cursor moves on (a 404).
  test.use({ allowErrors: [/status of 404/] });

  test("Move to repo… moves mgmt#5; its TODO line follows; Ctrl+Z moves it back", async ({ page }) => {
    await writeTodo(page, todoWritten);
    await open(page);
    await row(page, "mgmt#5").locator(".todo-title").first().click({ button: "right" });
    const item = page.locator(".kmenu.row-menu").first().locator('[data-id="moveRepo"]');
    await expect(item.locator(".row-menu-label")).toHaveText("Move to repo…");
    await item.click();

    const picker = page.locator(".quick-pop [role=listbox]");
    await expect(picker.getByRole("option", { name: /^api/ })).toBeVisible();
    await expect(picker.getByRole("option", { name: /^web/ })).toBeVisible();
    await expect(picker.getByRole("option", { name: /^mgmt/ })).toHaveCount(0);
    await expect(picker.locator(".quick-group")).toHaveText(["work/example"]);
    await picker.getByRole("option", { name: /^api/ }).click();

    await expect.poll(() => fs.existsSync(file(mgmt5))).toBe(false);
    await expect.poll(() => apiFilesWith(MGMT5_TITLE)).toHaveLength(1);
    const moved = apiFilesWith(MGMT5_TITLE)[0];
    const n = moved.split("-")[0];
    await expect
      .poll(() => under(read("TODO.md"), HEADING).find((l) => l.includes(MGMT5_TITLE)) ?? "")
      .toContain(`[api#${n}](work/example/api/${moved})`);
    await expect(row(page, `api#${n}`)).toBeVisible();
    await expect(row(page, "mgmt#5")).toHaveCount(0);

    await todoView(page).locator(".view-title").click();
    await page.keyboard.press("Control+z");
    await expect.poll(() => fs.existsSync(file(mgmt5))).toBe(true);
    await expect.poll(() => read("TODO.md")).toBe(todoWritten);
    expect(apiFilesWith(MGMT5_TITLE)).toHaveLength(0);
    expect(withoutUpdated(read(mgmt5))).toBe(withoutUpdated(mgmt5Original));
    await expect(row(page, "mgmt#5")).toBeVisible();
  });
});
