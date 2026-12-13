// Screenshots of the checklists/move/alignment work (checklists plan Task 13), for review: only when
// E2E_SCREENS names a folder. Dark and light, a fresh layout per theme (as usability-screens.spec.ts
// does): api#13 unfolded on the TODO, web#13 unfolded on the work board beside, the Move to repo…
// picker open on a TODO row (nothing picked), and the whole TODO folded (the alignment). api#13 and
// web#13 get a checklist and api#13 a `## Checklist e2e` heading on TODO.md; all are written back,
// and the issues folder is compared before and after. The picker's column note needs a target
// workspace without the issue's column; the fixture's two workspaces share theirs, so the home
// workspace's copy of api#13's column is dropped from a mocked /api/config (shown, never written).
import type { Locator, Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import {
  boardRow,
  expect,
  file,
  issuePath,
  openWorkBoard,
  read,
  root,
  test,
  todoView,
  write,
  writeTodo,
} from "./helpers";

const HEADING = "Checklist e2e";
const BLOCK = "\n- [ ] first **bold**\n  - [x] nested\n- [ ] third\n```\n- [ ] in code\n```\n";

/** Every file of the fixture with its text (for "the screenshots change nothing in the end"). */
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

/** `text` with `add` at the end of its description (before the comments block). */
function addToDescription(text: string, add: string): string {
  const at = text.indexOf("<!-- iss:comments");
  const head = (at < 0 ? text : text.slice(0, at)).replace(/\n*$/, "\n");
  return head + add + "\n" + (at < 0 ? "" : text.slice(at));
}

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

/** `checklist` of an issue as the server lists it (after a raw write the watcher may lag). */
async function listed(page: Page, ref: string): Promise<unknown> {
  const body = (await (await page.request.get("/api/issues")).json()) as {
    issues: { short_ref: string; checklist: unknown }[];
  };
  return body.issues.find((i) => i.short_ref === ref)?.checklist ?? null;
}

/** Drops `column` from the home workspace's columns, so moving api#13 there shows a column note. */
async function mockColumns(page: Page, column: string): Promise<void> {
  await page.route("**/api/config", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const w of body.workspaces)
      if (w.name === "home" && w.default_column !== column)
        w.columns = w.columns.filter((c: { name: string }) => c.name !== column);
    await route.fulfill({ response: res, json: body });
  });
}

async function shot(page: Page, dir: string, name: string, clip?: Locator): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  if (clip) await clip.screenshot({ path: path.join(dir, name) });
  else await page.screenshot({ path: path.join(dir, name) });
}

const row = (page: Page, ref: string): Locator => todoView(page).locator(`.todo-row[data-address="me:${ref}"]`);
const menus = (page: Page): Locator => page.locator(".kmenu.row-menu");

async function fresh(page: Page, theme: string): Promise<void> {
  await page.goto("/api/state");
  await page.evaluate((t) => {
    localStorage.clear();
    localStorage.setItem("iss.settings.v1", JSON.stringify({ theme: t }));
  }, theme);
  await page.goto("/");
  await expect(row(page, "api#1")).toBeVisible();
  await expect(row(page, "api#13").locator(".checklist-progress")).toHaveText("1/3");
}

test("screenshots", async ({ page }) => {
  const dir = process.env.E2E_SCREENS;
  test.skip(!dir, "set E2E_SCREENS to a folder to save screenshots");
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const files = snapshot();
  const api13 = issuePath("work/example/api/13");
  const web13 = issuePath("work/example/web/13");
  const api13Bytes = read(api13);
  const web13Bytes = read(web13);
  const todoBytes = read("TODO.md");
  try {
    write(api13, addToDescription(api13Bytes, BLOCK));
    write(web13, addToDescription(web13Bytes, BLOCK));
    await writeTodo(page, todoBytes.replace(/\n*$/, "\n") + `\n## ${HEADING}\n\n${boardLine("work", "api#13")}\n`);
    await expect.poll(() => listed(page, "api#13"), { timeout: 10_000 }).toEqual([1, 3]);
    await expect.poll(() => listed(page, "web#13"), { timeout: 10_000 }).toEqual([1, 3]);
    const issues = (await (await page.request.get("/api/issues")).json()) as {
      issues: { short_ref: string; column: string }[];
    };
    const column = issues.issues.find((i) => i.short_ref === "api#13")?.column ?? "";
    await mockColumns(page, column);
    await page.setViewportSize({ width: 1600, height: 1000 });

    for (const theme of ["dark", "light"] as const) {
      // The aligned TODO, everything folded.
      await fresh(page, theme);
      await shot(page, dir, `checklists-align-${theme}.png`, todoView(page));

      // api#13 unfolded on the TODO.
      await row(page, "api#13").locator(".checklist-progress").click();
      await expect(todoView(page).locator(".todo-checklist .checklist-item")).toHaveCount(3);
      await shot(page, dir, `checklists-todo-${theme}.png`);
      await page.keyboard.press("Escape");
      await expect(todoView(page).locator(".todo-checklist")).toHaveCount(0);

      // web#13 unfolded on the work board beside.
      const board = await openWorkBoard(page);
      await boardRow(board, "web#13").locator(".checklist-progress").click();
      await expect(board.locator(".checklist-panel .checklist-item")).toHaveCount(3);
      await shot(page, dir, `checklists-board-${theme}.png`);
      await page.keyboard.press("Escape");
      await expect(board.locator(".checklist-panel")).toHaveCount(0);

      // Row menu → Move to repo… on api#13: the picker grouped, mgmt with its column note; nothing picked.
      await row(page, "api#13").locator(".todo-title").first().click({ button: "right" });
      await menus(page).first().locator('[data-id="moveRepo"]').click();
      const picker = page.locator(".quick-pop [role=listbox]");
      await expect(picker.getByRole("option", { name: /^web/ })).toBeVisible();
      await expect(picker.getByRole("option", { name: /^mgmt/ })).toContainText("column:");
      await shot(page, dir, `checklists-move-${theme}.png`);
      await page.keyboard.press("Escape");
      await expect(picker).toHaveCount(0);
    }
  } finally {
    write(api13, api13Bytes);
    write(web13, web13Bytes);
    await page.unroute("**/api/config");
    await writeTodo(page, todoBytes);
  }
  expect(snapshot()).toEqual(files);
});
