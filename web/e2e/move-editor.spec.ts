// Move… in the issue editor (checklists/move plan Task 12): the button opens the row menu's
// MoveRepoPicker (local repos other than the issue's, grouped by workspace/project); picking moves
// the file and the tab follows the new address; Ctrl+Z moves it back and the tab follows again.
// Disabled while a field holds unsaved edits. Touches web#8 only (moved and moved back).
import fs from "node:fs";
import path from "node:path";
import { expect, file, issuePath, read, tab, test } from "./helpers";
import type { Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

const TITLE = "Empty state for search";

async function openWeb8(page: Page): Promise<void> {
  await page.goto("/issue?address=" + encodeURIComponent("side:web#8"));
  await expect(page.locator(".editor input[id^='title-']")).toHaveValue(TITLE);
}

/** Files of the mgmt repo that hold the moved issue's title. */
const mgmtFilesWith = (title: string): string[] =>
  fs
    .readdirSync(file("home/misc/mgmt"))
    .filter(
      (n) =>
        n.endsWith(".md") &&
        fs
          .readFileSync(path.join(file("home/misc/mgmt"), n), "utf8")
          .includes(title),
    );

/** The file without its `updated:` line (a move and its undo stamp it). */
const unstamped = (text: string): string => text.replace(/^updated: .*\n/m, "");

// The old address's issue query may be refetched once before the tab follows the rename and
// answer 404 (as in stage4-editor.spec.ts "renamed"): the browser logs that.
test.describe("move", () => {
  test.use({ allowErrors: [/status of 404/] });

  test("Move… lists local repos without web, grouped; the move and its undo carry the tab", async ({
    page,
  }) => {
    const webFile = issuePath("work/example/web/8");
    const original = read(webFile);
    try {
      await openWeb8(page);
      const button = page
        .locator(".editor .ed-actions")
        .getByRole("button", { name: "Move…" });
      await expect(button).toHaveAttribute("title", "Move to repo…");
      await expect(button).toBeEnabled();

      await button.click();
      const picker = page.locator(".quick-pop [role=listbox]");
      await expect(picker.getByRole("option", { name: /^api/ })).toBeVisible();
      await expect(picker.getByRole("option", { name: /^mgmt/ })).toBeVisible();
      await expect(picker.getByRole("option", { name: /^web/ })).toHaveCount(0);
      await expect(picker.locator(".quick-group")).toHaveText([
        "home/misc",
        "work/example",
      ]); // config order

      await picker.getByRole("option", { name: /^mgmt/ }).click();
      // The number is mgmt's next free one; other specs in the run may have taken some.
      await expect(
        page.locator(".tab", { has: page.locator(".tab-title", { hasText: /^mgmt#\d+$/ }) }),
      ).toBeVisible();
      await expect(page.locator(".editor input[id^='title-']")).toHaveValue(
        TITLE,
      );
      await expect.poll(() => mgmtFilesWith(TITLE)).toHaveLength(1);
      expect(fs.existsSync(file(webFile))).toBe(false);
      const moved = fs.readFileSync(
        path.join(file("home/misc/mgmt"), mgmtFilesWith(TITLE)[0]),
        "utf8",
      );
      expect(moved.slice(moved.indexOf("---", 3))).toBe(
        original.slice(original.indexOf("---", 3)),
      ); // same body

      // Global undo: back to side:web#8, file in its old place, the tab follows.
      await page
        .locator(".editor .ed-facts, .editor .ed-row .dim")
        .first()
        .click();
      await page.keyboard.press("Control+z");
      await expect(tab(page, "web#8")).toBeVisible();
      await expect.poll(() => fs.existsSync(file(webFile))).toBe(true);
      expect(unstamped(read(webFile))).toBe(unstamped(original));
      expect(mgmtFilesWith(TITLE)).toHaveLength(0);
      await expect(page.locator(".editor input[id^='title-']")).toHaveValue(
        TITLE,
      );
    } finally {
      if (!fs.existsSync(file(webFile))) {
        for (const n of mgmtFilesWith(TITLE))
          fs.rmSync(path.join(file("home/misc/mgmt"), n));
        fs.writeFileSync(file(webFile), original);
      }
    }
  });
});

test("Move… is disabled with unsaved edits", async ({ page }) => {
  const webFile = issuePath("work/example/web/8");
  const original = read(webFile);
  await openWeb8(page);
  const button = page
    .locator(".editor .ed-actions")
    .getByRole("button", { name: "Move…" });
  await expect(button).toBeEnabled();
  const title = page.locator(".editor input[id^='title-']");
  await title.fill(TITLE + " draft");
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute("title", "save or discard first");
  // Back to the saved text: leaving drops the draft without a write.
  await title.fill(TITLE);
  await title.blur();
  await expect(button).toBeEnabled();
  expect(read(webFile)).toBe(original);
});
