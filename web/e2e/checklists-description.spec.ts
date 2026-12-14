// Checklist boxes in the rendered description (checklists spec): the dock Preview ticks through
// `tickItem` (the file changes on that line only, the row's progress follows, Ctrl+Z restores) and
// the issue editor disables its boxes while the description has unsaved edits. Changes web#9's
// file (a checklist appended) and puts it back at the end.
import type { Locator, Page } from "@playwright/test";
import { boardRow, cursorOn, dockTab, expect, issuePath, openWorkBoard, read, start, test, write } from "./helpers";

test.describe.configure({ mode: "serial" });

const WEB9 = "work/example/web/9";
const BLOCK = "\n- [ ] first **bold**\n  - [x] nested\n- [ ] third\n```\n- [ ] in code\n```\n";

let web9 = "";
let bytes = "";

test.beforeAll(() => {
  web9 = issuePath(WEB9);
  bytes = read(web9);
  const at = bytes.indexOf("<!-- iss:comments");
  const head = at < 0 ? bytes : bytes.slice(0, at);
  const tail = at < 0 ? "" : bytes.slice(at);
  write(web9, `${head.replace(/\n*$/, "\n")}${BLOCK}\n${tail}`);
});

test.afterAll(() => {
  write(web9, bytes);
});

async function listed(page: Page): Promise<unknown> {
  const body = (await (await page.request.get("/api/issues")).json()) as { issues: { short_ref: string; checklist: unknown }[] };
  return body.issues.find((i) => i.short_ref === "web#9")?.checklist ?? null;
}

const boxes = (scope: Locator): Locator => scope.locator("input.md-task");
const withoutUpdated = (s: string): string =>
  s
    .split("\n")
    .filter((l) => !l.startsWith("updated:"))
    .join("\n");

test("Preview: boxes for items only; a tick writes the file and the row's progress", async ({ page }) => {
  await expect.poll(() => listed(page), { timeout: 10_000 }).toEqual([1, 3]);
  await start(page);
  const view = await openWorkBoard(page);
  const row = boardRow(view, "web#9");
  await expect(row.locator(".checklist-progress")).toHaveText("1/3");
  await cursorOn(row);
  await dockTab(page, "Preview").click();
  const desc = page.locator(".dock .pv-desc");
  await expect(boxes(desc)).toHaveCount(3);
  await expect(boxes(desc).nth(0)).not.toBeChecked();
  await expect(boxes(desc).nth(1)).toBeChecked();
  await expect(boxes(desc).nth(0)).toBeEnabled();
  // The fenced item stays text; no "[ ]" left in front of real items.
  await expect(desc.locator("pre")).toContainText("- [ ] in code");
  await expect(desc.locator("li", { hasText: "third" })).not.toContainText("[ ]");

  const before = read(web9);
  await boxes(desc).nth(2).click();
  await expect.poll(() => read(web9)).toContain("- [x] third");
  const after = read(web9);
  // Only that line (and `updated:`) changed.
  expect(withoutUpdated(after)).toBe(withoutUpdated(before).replace("- [ ] third", "- [x] third"));
  await expect(row.locator(".checklist-progress")).toHaveText("2/3");
  await expect(boxes(desc).nth(2)).toBeChecked();
  await expect(dockTab(page, "Log")).toBeVisible();

  // Ctrl+Z undoes it like any other edit.
  await view.locator(".board-head").first().click();
  await page.keyboard.press("Control+z");
  await expect.poll(() => read(web9)).toContain("- [ ] third");
  await expect(row.locator(".checklist-progress")).toHaveText("1/3");
});

test("editor: boxes tick when saved, are disabled while the description has unsaved edits", async ({ page }) => {
  await page.goto("/issue?address=" + encodeURIComponent("side:web#9"));
  const ta = page.locator(".editor textarea[id^='desc-']");
  await expect(ta).toBeVisible();
  const preview = page.locator(".editor .desc-preview");
  await expect(boxes(preview)).toHaveCount(3);
  await expect(boxes(preview).first()).toBeEnabled();

  await boxes(preview).first().click();
  await expect.poll(() => read(web9)).toContain("- [x] first **bold**");
  await expect(boxes(preview).first()).toBeChecked();
  await expect(ta).toHaveValue(/- \[x\] first \*\*bold\*\*/);

  // Unsaved text in the field: every box is disabled with the hint, and nothing is written.
  await ta.click();
  await ta.press("Control+End");
  await ta.pressSequentially("\nmore");
  for (const b of await boxes(preview).all()) {
    await expect(b).toBeDisabled();
    await expect(b).toHaveAttribute("title", "save or discard first");
  }
  // Once the pause save has written it, they tick again.
  await expect.poll(() => read(web9), { timeout: 10_000 }).toContain("more");
  await expect(boxes(preview).first()).toBeEnabled();
});
