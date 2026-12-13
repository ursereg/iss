// The `?` keys overlay (usability plan Task 7, spec Call 5). Reads only: changes no file.
import type { Locator, Page } from "@playwright/test";
import { boardRow, dockTab, expect, openWorkBoard, start, test, todoRow, todoView } from "./helpers";

const overlay = (page: Page): Locator => page.getByRole("dialog", { name: "Keys" });
const group = (page: Page, title: string): Locator => overlay(page).getByRole("region", { name: title, exact: true });
const line = (page: Page, keys: string): Locator =>
  overlay(page).locator(".keys-line kbd").filter({ hasText: new RegExp(`^${keys.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) });

/** The TODO with the cursor on api#1 (a click on the ref only moves the cursor). */
async function onTodo(page: Page): Promise<void> {
  await start(page);
  await todoRow(page, "api#1").locator(".ref").first().click();
  await expect(todoView(page).locator(".todo-row.cursor")).toContainText("api#1");
}

test("? opens the overlay for the TODO", async ({ page }) => {
  await onTodo(page);
  await expect(overlay(page)).toHaveCount(0);
  await page.keyboard.press("?");
  await expect(overlay(page)).toBeVisible();
  await expect(overlay(page)).toHaveAttribute("aria-modal", "false");
  await expect(group(page, "TODO")).toBeVisible();
  await expect(group(page, "TODO").locator("kbd", { hasText: /^a\/A$/ })).toBeVisible();
  // It does not take the focus.
  expect(await page.evaluate(() => document.activeElement?.closest(".keys-overlay") ?? null)).toBeNull();
});

test("it follows focus to the board", async ({ page }) => {
  await start(page);
  await page.keyboard.press("?");
  await expect(line(page, "a/A")).toHaveCount(1);
  const view = await openWorkBoard(page);
  await boardRow(view, "api#1").locator(".ref").click();
  await expect(line(page, "←/→")).toHaveCount(1);
  await expect(line(page, "X")).toHaveCount(1);
  await expect(line(page, "a/A")).toHaveCount(0);
});

test("with focus in the dock it shows dock and global keys only", async ({ page }) => {
  await start(page);
  await page.keyboard.press("?");
  await expect(line(page, "j/k")).toHaveCount(1);
  await dockTab(page, "Log").click();
  await expect(line(page, "Ctrl+J")).toHaveCount(1);
  for (const k of ["P", "L", "S", "C", "B"]) await expect(line(page, k)).toHaveCount(1);
  await expect(line(page, "j/k")).toHaveCount(0);
  await expect(group(page, "TODO")).toHaveCount(0);
});

test("keys still work while it is open", async ({ page }) => {
  await onTodo(page);
  await page.keyboard.press("?");
  await expect(overlay(page)).toBeVisible();
  await page.keyboard.press("j");
  await expect(todoView(page).locator(".todo-row.cursor")).not.toContainText("api#1");
  await expect(overlay(page)).toBeVisible();
});

test("Escape and ? close it", async ({ page }) => {
  await onTodo(page);
  await page.keyboard.press("?");
  await expect(overlay(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(overlay(page)).toHaveCount(0);
  await page.keyboard.press("?");
  await expect(overlay(page)).toBeVisible();
  await page.keyboard.press("?");
  await expect(overlay(page)).toHaveCount(0);
});

test("× closes it", async ({ page }) => {
  await start(page);
  await page.keyboard.press("?");
  await overlay(page).getByRole("button", { name: "Close" }).click();
  await expect(overlay(page)).toHaveCount(0);
});
