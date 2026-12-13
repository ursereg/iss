// Screenshots of the usability work (usability plan Task 14), for review: only when E2E_SCREENS
// names a folder. Dark and light, a fresh layout per theme (as stage4-loop.spec.ts does): the row
// menu on a TODO row (Priority submenu open, board beside) and on a board card, the menu on a list
// selection, the `?` overlay, the top bar, the TODO header buttons, and coloured tag pills on the
// TODO, the board and the list. GitLab label colours come from a mocked /api/config (the fixture is
// local-only); other tags get their hashed colour. Nothing is written: the issues folder is
// compared before and after.
import type { Locator, Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { boardRow, cursorOn, expect, listRow, openView, openWorkBoard, root, tab, test, todoRow, todoView, viewOf } from "./helpers";

/** GitLab colours for the screenshots: web's #ui/#a11y and api's #backend/#security. */
const COLOURS: Record<string, Record<string, { color: string; text_color: string }>> = {
  "work/example/web": {
    ui: { color: "#d9534f", text_color: "#FFFFFF" },
    a11y: { color: "#5cb85c", text_color: "#FFFFFF" },
  },
  "work/example/api": {
    backend: { color: "#428BCA", text_color: "#FFFFFF" },
    security: { color: "#ffff00", text_color: "#333333" },
  },
};

async function mockColours(page: Page): Promise<void> {
  await page.route("**/api/config", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const w of body.workspaces)
      for (const p of w.projects)
        for (const r of p.repos) {
          const colours = COLOURS[r.key as string];
          if (colours) Object.assign(r, { local: false, labels: Object.keys(colours), label_colors: colours });
        }
    await route.fulfill({ response: res, json: body });
  });
}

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

async function shot(page: Page, dir: string, name: string, clip?: Locator): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  if (clip) await clip.screenshot({ path: path.join(dir, name) });
  else await page.screenshot({ path: path.join(dir, name) });
}

const menus = (page: Page): Locator => page.locator(".kmenu.row-menu");
const overlay = (page: Page): Locator => page.getByRole("dialog", { name: "Keys" });

async function closeMenus(page: Page): Promise<void> {
  while ((await menus(page).count()) > 0) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(50);
  }
  await expect(menus(page)).toHaveCount(0);
}

async function openWorkList(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, "work list");
  await expect(tab(page, "work list")).toBeVisible();
  const view = await viewOf(page, "work list");
  await expect(view.locator(".list-row").first()).toBeVisible();
  return view;
}

test("screenshots", async ({ page }) => {
  const dir = process.env.E2E_SCREENS;
  test.skip(!dir, "set E2E_SCREENS to a folder to save screenshots");
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const files = snapshot();
  await mockColours(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  for (const theme of ["dark", "light"] as const) {
    // A fresh layout for each theme, set from a page of the origin without the app.
    await page.goto("/api/state");
    await page.evaluate((t) => {
      localStorage.clear();
      localStorage.setItem("iss.settings.v1", JSON.stringify({ theme: t }));
    }, theme);
    await page.goto("/");
    await expect(todoRow(page, "api#1")).toBeVisible();

    // Top bar (New / Search / Undo / ?) and the TODO header buttons.
    await expect(page.locator(".topbar").getByRole("button", { name: "New", exact: true })).toBeVisible();
    await shot(page, dir, `usability-topbar-${theme}.png`, page.locator(".topbar"));
    const head = todoView(page).locator(".view-head");
    await expect(head.getByRole("button", { name: "+ task" })).toBeVisible();
    await shot(page, dir, `usability-todo-head-${theme}.png`, head);

    // The board beside; TODO + board with coloured pills.
    const board = await openWorkBoard(page);
    await expect(boardRow(board, "web#2").locator('.tag-pill[data-tag="ui"]')).toBeAttached();
    await expect(todoRow(page, "api#1").locator('.tag-pill[data-tag="backend"]')).toBeVisible();
    await shot(page, dir, `usability-tags-${theme}.png`);

    // TODO row menu with the Priority submenu open, the board beside.
    await todoRow(page, "call bob about budget").locator(".todo-title").first().click({ button: "right" });
    await expect(menus(page)).toHaveCount(1);
    await menus(page).first().locator('[data-id="priority"]').hover();
    await expect(menus(page)).toHaveCount(2);
    await expect(menus(page).first().locator("kbd").first()).toBeVisible();
    await shot(page, dir, `usability-menu-${theme}.png`);
    await closeMenus(page);

    // Board card menu with its keys.
    await boardRow(board, "web#3").click({ button: "right" });
    await expect(menus(page)).toHaveCount(1);
    await expect(menus(page).first().locator(".kmenu-key").first()).toBeVisible();
    await shot(page, dir, `usability-menu-board-${theme}.png`);
    await closeMenus(page);

    // `?` overlay over the board, cursor on a card.
    await cursorOn(boardRow(board, "web#3"));
    await page.keyboard.press("?");
    await expect(overlay(page)).toBeVisible();
    await shot(page, dir, `usability-overlay-${theme}.png`);
    await page.keyboard.press("Escape");
    await expect(overlay(page)).toHaveCount(0);

    // Work list with coloured pills, then two selected and the menu on them.
    const list = await openWorkList(page);
    await expect(listRow(list, "Dark mode for settings page").locator('.tag-pill[data-tag="ui"]')).toBeVisible();
    await shot(page, dir, `usability-tags-list-${theme}.png`);
    const r1 = listRow(list, "Keyboard shortcuts help");
    const r2 = listRow(list, "Form errors not announced");
    await r1.locator(".list-check input").click();
    await r2.locator(".list-check input").click();
    await r1.locator(".issue-title").click({ button: "right" });
    await expect(menus(page).first().locator(".row-menu-head")).toHaveText("2 selected");
    await shot(page, dir, `usability-menu-selection-${theme}.png`);
    await closeMenus(page);

    // The board alone at full width; cards under 340 px hide their tags, so this shot is wider.
    await page.setViewportSize({ width: 1920, height: 1000 });
    await page.goto("/api/state");
    await page.evaluate((t) => {
      localStorage.clear();
      localStorage.setItem("iss.settings.v1", JSON.stringify({ theme: t }));
    }, theme);
    await page.goto("/");
    await expect(todoRow(page, "api#1")).toBeVisible();
    await page.getByRole("button", { name: "work", exact: true }).click();
    await openView(page, 0, "work board");
    await page.getByRole("button", { name: "Close home board", exact: true }).click();
    await expect(tab(page, "home board")).toHaveCount(0);
    const wide = await viewOf(page, "work board");
    await expect(boardRow(wide, "web#2").locator('.tag-pill[data-tag="ui"]')).toBeVisible();
    await shot(page, dir, `usability-tags-board-${theme}.png`);
    await page.setViewportSize({ width: 1600, height: 1000 });
  }
  expect(snapshot()).toEqual(files);
});
