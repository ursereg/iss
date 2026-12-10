// Dock: Log (stage 4 Task 9). Touches api#15 only (Bulk import endpoint, no priority at first).
import type { Locator, Page } from "@playwright/test";
import { boardRow, dockTab, expect, issuePath, openWorkBoard, read, start, test } from "./helpers";

const API15 = "work/example/api/15";
const priority = (): number => Number(read(issuePath(API15)).match(/^priority: (\d+)$/m)?.[1] ?? 0);
/** As `fmtValue("priority", n)`. */
const shown = (n: number): string => (n > 0 ? "!".repeat(n) : "none");

const panel = (page: Page): Locator => page.locator(".log-panel");
const rows = (page: Page): Locator => panel(page).locator(".log-entry");
const filterButton = (page: Page, name: string): Locator =>
  panel(page).locator(".log-head").getByRole("button", { name, exact: true });

/** The work board with the cursor on api#15. */
async function onApi15(page: Page): Promise<Locator> {
  await start(page);
  const view = await openWorkBoard(page);
  await boardRow(view, "api#15").locator(".ref").click();
  await expect(page.locator(".pv-issue .pv-fields")).toBeVisible();
  return view;
}

/** Sets api#15's priority in Preview and waits for the file. */
async function setPriority(page: Page, level: number): Promise<void> {
  await page.locator(".pv-issue .pv-fields .quick-prio").click();
  await page.getByRole("menuitem", { name: new RegExp(`^${level}`) }).click();
  await expect.poll(() => read(issuePath(API15))).toMatch(new RegExp(`^priority: ${level}$`, "m"));
}

async function showLog(page: Page): Promise<void> {
  await page.keyboard.press("Shift+L");
  await expect(dockTab(page, "Log")).toHaveAttribute("aria-selected", "true");
  await expect(panel(page)).toBeVisible();
}

test("an edit shows in the log and can be undone there", async ({ page }) => {
  await onApi15(page);
  const before = priority();
  expect(before).not.toBe(3);
  await setPriority(page, 3);
  await showLog(page);

  const newest = rows(page).first();
  await expect(newest.locator(".log-summary")).toHaveText("edit api#15: priority");
  await expect(newest.locator(".log-origin")).toHaveText("app");
  await newest.locator(".log-row").click();
  await expect(newest.locator(".log-change")).toHaveText(new RegExp(`^priority\\s*${shown(before)} → !!!$`));

  const id = await newest.getAttribute("data-entry-id");
  await newest.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(priority).toBe(before);

  const undone = panel(page).locator(`.log-entry[data-entry-id="${id}"]`);
  await expect(undone.locator(".log-undone")).toHaveText("undone");
  await expect(undone.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
  const top = rows(page).first();
  await expect(top).toHaveAttribute("data-kind", "undo");
  await expect(top.locator(".log-summary")).toHaveText("undo: edit api#15: priority");
});

test("filters narrow the log", async ({ page }) => {
  await onApi15(page);
  await setPriority(page, 1);
  await setPriority(page, 2);
  await showLog(page);
  await expect(rows(page).first()).toBeVisible();

  await filterButton(page, "This issue").click();
  await expect(filterButton(page, "This issue")).toHaveAttribute("aria-pressed", "true");
  await expect(rows(page).first().locator(".log-summary")).toHaveText("edit api#15: priority");
  const summaries = await rows(page).locator(".log-summary").allTextContents();
  expect(summaries.length).toBeGreaterThanOrEqual(2);
  for (const s of summaries) expect(s).toContain("api#15");

  await filterButton(page, "Sync").click();
  await expect(panel(page).locator(".log-body")).not.toContainText("Loading");
  const kinds = await rows(page).evaluateAll((els: Element[]) => els.map((e) => e.getAttribute("data-kind")));
  for (const k of kinds) expect(["sync-push", "sync-pull", "conflict", "skipped"]).toContain(k);

  // Local remotes are never pushed, so nothing waits.
  await filterButton(page, "Not pushed").click();
  await expect(panel(page).locator(".log-body")).toHaveText("No edits waiting to be pushed");
  await expect(rows(page)).toHaveCount(0);
});

test("an undo row has no Undo button", async ({ page }) => {
  await onApi15(page);
  const before = priority();
  await setPriority(page, before === 3 ? 1 : 3);
  await showLog(page);
  await rows(page).first().getByRole("button", { name: "Undo", exact: true }).click();
  await expect(rows(page).first()).toHaveAttribute("data-kind", "undo");
  await expect.poll(priority).toBe(before);

  const undoButton = rows(page).first().getByRole("button", { name: "Undo", exact: true });
  if ((await undoButton.count()) > 0) {
    await expect(undoButton).toBeDisabled();
    await expect(undoButton).toHaveAttribute("title", "an undo can't be undone");
  }
});
