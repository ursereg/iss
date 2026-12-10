// The full main loop of design Testing through the real UI (keys and clicks; the API is only read
// for assertions): open an issue from a board, send it to the TODO, edit it in the editor, bulk edit
// several in List mode, undo with Ctrl+Z, a Sync dry run on the local-only folder, a new issue and
// a search. Each step is checked on disk. Touches web#3, web#5, web#6, web#8 and one new web issue
// only (stage 4 plan, E2E issue assignments); expectations come from the files, never from totals.
// Then, with E2E_SCREENS set, screenshots of the main views in both themes (moved here from
// shell.spec.ts), taken on the state the loop left without changing any file.
import type { Locator, Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import {
  boardRow,
  dockTab,
  expect,
  file,
  issuePath,
  listRow,
  openView,
  openWorkBoard,
  read,
  root,
  sameOutside,
  start,
  tab,
  test,
  todoRow,
  todoView,
  under,
  viewOf,
} from "./helpers";

test.describe.configure({ mode: "serial" });

const WEB3 = () => issuePath("work/example/web/3");
const BULK = ["work/example/web/5", "work/example/web/6", "work/example/web/8"];
const BULK_TITLES = ["Lazy-load charts", "Form errors not announced", "Empty state for search"];
const fieldLine = (text: string, key: string) => text.split("\n").find((l) => l.startsWith(`${key}:`)) ?? "";
/** The file without its `updated:` line, which an undo stamps anew. */
const body = (text: string) => text.replace(/\nupdated: .*\n/, "\n");
const editor = (page: Page) => page.locator('.editor[data-address="side:web#3"]');
const bar = (page: Page) => page.locator(".bulk").first();
const newDialog = (page: Page) => page.getByRole("dialog", { name: "New issue" });

/** The bulk step's files before the change, for the undo step (the tests run in order). */
let bulkBefore: string[] = [];

async function openWorkList(page: Page, fresh = true): Promise<Locator> {
  if (fresh) await start(page);
  // The menu offers the list of the workspace in use.
  await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, "work list");
  await expect(tab(page, "work list")).toBeVisible();
  const view = await viewOf(page, "work list");
  await expect(view.locator(".list-row").first()).toBeVisible();
  return view;
}

/** The work board with the cursor on web#3. */
async function onWeb3(page: Page): Promise<Locator> {
  await start(page);
  const board = await openWorkBoard(page);
  await boardRow(board, "web#3").locator(".ref").click();
  return board;
}

test("open an issue from the board in the editor", async ({ page }) => {
  await onWeb3(page);
  await page.keyboard.press("Enter");
  await expect(tab(page, "web#3")).toHaveAttribute("aria-selected", "true");
  await expect(editor(page).locator("input.ed-title")).toHaveValue("Keyboard shortcuts help");
  await expect(page).toHaveURL(/\/issue\?address=side%3Aweb%233$/);
  // The TODO stays beside it.
  await expect(todoRow(page, "api#1")).toBeVisible();
});

test("send it to the TODO", async ({ page }) => {
  const before = read("TODO.md");
  expect(before).not.toContain("[web#3]");
  const board = await onWeb3(page);
  await page.keyboard.press("t");
  // The heading picker shows unless a heading is remembered.
  const later = page.getByRole("option", { name: /Later/ });
  await later.or(todoRow(page, "web#3")).first().waitFor();
  if (await later.isVisible()) await later.click();

  await expect(todoRow(page, "web#3")).toBeVisible();
  await expect(boardRow(board, "web#3").locator(".dot-todo")).toBeVisible();
  await expect.poll(() => under(read("TODO.md"), "Later").filter((l) => l.includes("[web#3]"))).toEqual([
    `- [ ] [web#3](${WEB3()}) Keyboard shortcuts help #todo #ui !`,
  ]);
  const after = read("TODO.md");
  expect(after.split("\n").filter((l) => l.includes("[web#3]"))).toHaveLength(1);
  sameOutside(before, after, (l) => l.includes("[web#3]"));
});

test("edit it in the editor", async ({ page }) => {
  const todoBefore = read("TODO.md");
  const before = read(WEB3());
  await onWeb3(page);
  await page.keyboard.press("Enter");
  const title = editor(page).locator("input.ed-title");
  await expect(title).toHaveValue("Keyboard shortcuts help");

  await title.fill("Keyboard shortcuts help page");
  await title.press("Tab");
  await expect.poll(() => fieldLine(read(WEB3()), "title")).toBe("title: Keyboard shortcuts help page");

  const desc = editor(page).locator("textarea[id^='desc-']");
  await desc.click();
  await desc.press("Control+End");
  await desc.pressSequentially("Shortcut list for **power users**");
  await page.waitForTimeout(1500);
  await expect.poll(() => read(WEB3())).toContain("Shortcut list for **power users**");
  const after = read(WEB3());
  expect(fieldLine(after, "title")).toBe("title: Keyboard shortcuts help page");
  // Nothing else in the front matter moved.
  sameOutside(
    before.split(/^---$/m)[1],
    after.split(/^---$/m)[1],
    (l) => l.startsWith("title:") || l.startsWith("updated:"),
  );

  // The TODO row and its line follow the new title.
  await expect(todoRow(page, "Keyboard shortcuts help page")).toBeVisible({ timeout: 5000 });
  await expect.poll(() => read("TODO.md")).toContain(`[web#3](${WEB3()}) Keyboard shortcuts help page #todo #ui !`);
  sameOutside(todoBefore, read("TODO.md"), (l) => l.includes("[web#3]"));
});

test("bulk edit several", async ({ page }) => {
  const paths = BULK.map(issuePath);
  bulkBefore = paths.map(read);
  const todoBefore = read("TODO.md");
  const view = await openWorkList(page);
  for (const t of BULK_TITLES) await listRow(view, t).locator(".list-check input").click();
  await expect(bar(page).locator(".bulk-count")).toHaveText("3 selected");

  await bar(page).getByRole("button", { name: "Priority ▾" }).click();
  await page.getByRole("option", { name: "!!", exact: true }).click();
  for (const p of paths) await expect.poll(() => fieldLine(read(p), "priority")).toBe("priority: 2");
  await expect(bar(page).locator(".bulk-summary")).toHaveText(/^\d+ changed$/);
  // One of the three may have had priority 2 already; the others changed.
  const changed = bulkBefore.filter((t) => fieldLine(t, "priority") !== "priority: 2").length;
  await expect(bar(page).locator(".bulk-summary")).toHaveText(`${changed} changed`);
  for (const [i, p] of paths.entries())
    sameOutside(bulkBefore[i], read(p), (l) => l.startsWith("priority:") || l.startsWith("updated:"));
  expect(read("TODO.md")).toBe(todoBefore);
});

test("undo with Ctrl+Z", async ({ page }) => {
  expect(bulkBefore, "the bulk step ran").toHaveLength(3);
  const paths = BULK.map(issuePath);
  const view = await openWorkList(page);
  await page.locator(".project-view", { has: view }).locator(".view-title").click();
  await page.keyboard.press("Control+z");
  // Byte for byte apart from `updated:`, which the undo stamps.
  for (const [i, p] of paths.entries()) await expect.poll(() => body(read(p))).toBe(body(bulkBefore[i]));

  await page.keyboard.press("Shift+L");
  await expect(dockTab(page, "Log")).toHaveAttribute("aria-selected", "true");
  const log = page.locator(".log-panel");
  const top = log.locator(".log-entry").first();
  await expect(top).toHaveAttribute("data-kind", "undo");
  await expect(top.locator(".log-summary")).toHaveText(/^undo: bulk /);
  const bulk = log.locator('.log-entry[data-kind="bulk"]').first();
  await expect(bulk.locator(".log-summary")).toHaveText(/: priority$/);
  await expect(bulk.locator(".log-undone")).toHaveText("undone");
});

test("sync dry run on the local-only folder", async ({ page }) => {
  const todo = read("TODO.md");
  const issue = read(WEB3());
  await start(page);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Shift+S");
  await expect(dockTab(page, "Sync")).toHaveAttribute("aria-selected", "true");
  const panel = page.locator(".sync-panel");
  await panel.getByLabel("Dry run").check();
  await panel.getByRole("button", { name: "Sync", exact: true }).click();
  const report = panel.getByLabel("Last sync report");
  await expect(report.locator(".sy-badge")).toHaveText("dry run", { timeout: 10_000 });
  await expect(report.locator(".sy-ok")).toHaveText("ok");
  await expect(report.locator(".sy-empty")).toHaveText("Nothing to do");
  expect(read("TODO.md")).toBe(todo);
  expect(read(WEB3())).toBe(issue);
});

test("new issue", async ({ page }) => {
  const created = () => fs.readdirSync(file("work/example/web")).filter((n) => n.endsWith("-shortcut-cheat-sheet.md"));
  expect(created()).toEqual([]);
  const todo = read("TODO.md");
  await onWeb3(page);
  await page.keyboard.press("n");
  const d = newDialog(page);
  await expect(d).toBeVisible();
  await expect(d.getByLabel("Repo")).toHaveValue("work/example/web");
  const line = d.getByLabel("Issue line");
  await expect(line).toBeFocused();
  await line.pressSequentially("Shortcut cheat sheet #todo !");
  await line.press("Enter");
  await expect(d).toBeHidden();

  await expect.poll(created).toHaveLength(1);
  const text = read(path.join("work/example/web", created()[0]));
  expect(fieldLine(text, "title")).toBe("title: Shortcut cheat sheet");
  expect(fieldLine(text, "column")).toBe("column: todo");
  expect(fieldLine(text, "priority")).toBe("priority: 1");
  await expect(page.locator(".status .notice", { hasText: /^created web#\d+$/ })).toBeVisible();
  expect(read("TODO.md")).toBe(todo);
});

test("search finds the description typed earlier", async ({ page }) => {
  const headers = { "X-Iss": "1" };
  const search = await (await page.request.get("/api/search", { params: { q: "power users" }, headers })).json();
  expect(search.hits.map((h: { address: string }) => h.address)).toEqual(["side:web#3"]);

  await start(page);
  await todoView(page).locator(".view-head").click();
  await page.keyboard.press("Shift+F");
  await expect(tab(page, "all list")).toBeVisible();
  const id = await tab(page, "all list").getAttribute("data-tab-id");
  const box = page.locator(`#search-${id}`);
  await expect(box).toBeFocused();
  await box.pressSequentially("power users");
  const view = await viewOf(page, "all list");
  await expect(view.locator(".list-row")).toHaveCount(1);
  await expect(view.locator(".list-row .ref")).toHaveText("web#3");
  await expect(view.locator(".list-row .list-note")).toContainText("power users");
});

/** Every file of the fixture with its text (for "the screenshots change nothing"). */
function snapshot(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith(".")) walk(p);
      } else if (e.name.endsWith(".md") || e.name.endsWith(".yaml")) out.set(path.relative(root(), p), fs.readFileSync(p, "utf8"));
    }
  };
  walk(root());
  return out;
}

async function shot(page: Page, dir: string, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(dir, name) });
}

// Screenshots of the main views in both themes, for review: only when E2E_SCREENS names a folder.
test("screenshots", async ({ page }) => {
  const dir = process.env.E2E_SCREENS;
  test.skip(!dir, "set E2E_SCREENS to a folder to save screenshots");
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const files = snapshot();
  // The not-pushed strip needs a GitLab issue with local edits; the fixture is local-only, so the
  // editor shot reads mgmt#1 with two fields marked not pushed (the GET only; nothing is written).
  await page.route(
    (url) => url.pathname === "/api/issue" && url.searchParams.get("address") === "me:mgmt#1",
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch();
      const issue = await res.json();
      await route.fulfill({
        response: res,
        json: {
          ...issue,
          unpushed: ["title", "description"],
          base: { title: "Plan the offsite", description: "Short instruction\n" },
          new_issue: false,
          local: false,
        },
      });
    },
  );
  await page.setViewportSize({ width: 1600, height: 1000 });
  for (const theme of ["dark", "light"] as const) {
    // A fresh layout for each theme, set from a page of the origin without the app (the app saves
    // its layout when it unloads).
    await page.goto("/api/state");
    await page.evaluate((t) => {
      localStorage.clear();
      localStorage.setItem("iss.settings.v1", JSON.stringify({ theme: t }));
    }, theme);
    await page.goto("/");
    await expect(todoRow(page, "api#1")).toBeVisible();

    // TODO + board + Preview.
    const board = await openWorkBoard(page);
    await boardRow(board, "web#3").locator(".ref").click();
    await expect(page.locator(".pv-issue")).toBeVisible();
    await shot(page, dir, `stage4-main-${theme}.png`);

    // Work list with three selected and the bar's result line: reopening open issues skips them
    // all, so the bar answers without writing anything.
    const list = await openWorkList(page, false);
    for (const t of BULK_TITLES) await listRow(list, t).locator(".list-check input").click();
    await expect(bar(page).locator(".bulk-count")).toHaveText("3 selected");
    await bar(page).getByRole("button", { name: "Reopen" }).click();
    await expect(bar(page).locator(".bulk-summary")).toBeVisible();
    await shot(page, dir, `stage4-bulk-${theme}.png`);
    await page.keyboard.press("Escape");
    await expect(bar(page).locator(".bulk-count")).toHaveCount(0);

    // Dock: Log at 300 px.
    await page.keyboard.press("Shift+L");
    await expect(page.locator(".log-panel .log-entry").first()).toBeVisible();
    const grab = page.getByRole("separator", { name: "Resize dock" });
    const box = await grab.boundingBox();
    const height = (await page.locator(".dock-body").boundingBox())?.height ?? 0;
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - (300 - height), { steps: 5 });
      await page.mouse.up();
    }
    await expect.poll(async () => Math.round((await page.locator(".dock-body").boundingBox())?.height ?? 0)).toBe(300);
    await shot(page, dir, `stage4-log-${theme}.png`);

    // Dock: Sync with the last report (a dry run if there is none yet).
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.keyboard.press("Shift+S");
    const sync = page.locator(".sync-panel");
    const report = sync.getByLabel("Last sync report");
    if ((await report.count()) === 0) {
      await sync.getByLabel("Dry run").check();
      await sync.getByRole("button", { name: "Sync", exact: true }).click();
    }
    await expect(report.locator(".sy-ok")).toHaveText("ok", { timeout: 10_000 });
    await shot(page, dir, `stage4-sync-${theme}.png`);

    // New issue dialog, then closed.
    await tab(page, "TODO").click();
    await page.keyboard.press("n");
    const d = newDialog(page);
    await expect(d).toBeVisible();
    await d.getByLabel("Issue line").fill("Shortcut cheat sheet #todo ! est:2h");
    await shot(page, dir, `stage4-new-${theme}.png`);
    await page.keyboard.press("Escape");
    await expect(d).toBeHidden();

    // Search.
    await todoView(page).locator(".view-head").click();
    await page.keyboard.press("Shift+F");
    const id = await tab(page, "all list").getAttribute("data-tab-id");
    await page.locator(`#search-${id}`).pressSequentially("power users");
    await expect((await viewOf(page, "all list")).locator(".list-row")).toHaveCount(1);
    await shot(page, dir, `stage4-search-${theme}.png`);

    // Issue editor with the not-pushed strip, description side by side.
    await page.goto("/issue?address=" + encodeURIComponent("me:mgmt#1"));
    await expect(page.locator('.editor[data-address="me:mgmt#1"] input.ed-title')).toHaveValue("Plan offsite");
    await expect(page.getByRole("group", { name: "not pushed" })).toBeVisible();
    await expect(page.locator(".desc-preview")).toBeVisible();
    await shot(page, dir, `stage4-editor-${theme}.png`);
  }
  expect(snapshot()).toEqual(files);
});
