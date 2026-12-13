// Screenshots of the assignee markers (assignees spec), for review: only when E2E_SCREENS names a
// folder. Dark and light, a fresh layout per theme: the work board with `@me` on lab's tool#1 and
// tool#4 (e2e/lab.ts adds them and takes them away again), the TODO beside it.
import type { Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { addLab, removeLab } from "./lab";
import { boardRow, expect, openWorkBoard, test, todoView } from "./helpers";

async function fresh(page: Page, theme: string): Promise<void> {
  await page.goto("/api/state");
  await page.evaluate((t) => {
    localStorage.clear();
    localStorage.setItem("iss.settings.v1", JSON.stringify({ theme: t }));
  }, theme);
  await page.goto("/");
  await expect(todoView(page).locator(".me-mark")).toHaveCount(1);
}

test("screenshots", async ({ page }) => {
  const dir = process.env.E2E_SCREENS;
  test.skip(!dir, "set E2E_SCREENS to a folder to save screenshots");
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await addLab(page);
  try {
    for (const theme of ["dark", "light"] as const) {
      await fresh(page, theme);
      const board = await openWorkBoard(page);
      await expect(boardRow(board, "tool#1").locator(".me-mark")).toBeVisible();
      await expect(board.locator(".me-mark")).toHaveCount(2);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(dir, `assignees-board-${theme}.png`) });
    }
  } finally {
    await removeLab(page);
  }
});
