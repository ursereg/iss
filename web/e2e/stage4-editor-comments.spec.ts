// The editor's comments, read-only facts and Delete (design 2.5 Issue editor; stage 4 Task 17).
// Touches mgmt#4 and api#16; api#17 is only shown through a mocked GitLab answer.
import fs from "node:fs";
import type { Page } from "@playwright/test";
import { expect, file, issuePath, read, test } from "./helpers";

test.describe.configure({ mode: "serial" });

const editor = (page: Page) => page.locator(".editor");
const titleInput = (page: Page) => page.locator(".editor input[id^='title-']");

async function openIssue(page: Page, address: string): Promise<void> {
  await page.goto("/issue?address=" + encodeURIComponent(address));
  await expect(titleInput(page)).toBeVisible();
}

test("a comment on a local issue is filed at once", async ({ page }) => {
  const rel = "home/misc/mgmt/4-sort-tax-papers.md";
  await openIssue(page, "me:mgmt#4");
  const pane = editor(page).locator(".ed-comments");
  await expect(pane.getByText("Filed at once")).toBeVisible();
  const box = pane.getByRole("textbox", { name: "new comment" });
  await box.fill("Called the accountant");
  await box.press("Control+Enter");
  await expect.poll(() => read(rel)).toContain("Called the accountant");
  const text = read(rel);
  const comments = text.slice(text.indexOf("## Comments"));
  expect(comments).toContain("Called the accountant");
  const author = /^### @(\S+) · /m.exec(comments)?.[1];
  expect(author).toBeTruthy();
  const shown = pane.locator(".pv-comment", {
    hasText: "Called the accountant",
  });
  await expect(shown).toBeVisible();
  await expect(shown.locator(".pv-author")).toHaveText(author as string);
  await expect(box).toHaveValue("");
});

test("read-only fields are shown, not editable", async ({ page }) => {
  await openIssue(page, "me:mgmt#4");
  const facts = editor(page).locator(".ed-facts");
  await expect(facts.locator(".ed-path")).toHaveText("home/misc/mgmt/4-sort-tax-papers.md");
  await expect(facts.locator(".ed-author")).toHaveText(/^by \S+/);
  await expect(facts.locator("input, textarea, [contenteditable]")).toHaveCount(0);
});

test.describe("delete", () => {
  // The file's removal reaches the page as an `issues` event that can refetch the open editor's
  // issue before the delete's answer closes the tab: that one GET answers 404, which the browser logs.
  test.use({ allowErrors: [/status of 404 \(Not Found\)/] });

  test("delete a local issue behind a confirmation, Ctrl+Z brings it back", async ({ page }) => {
    const rel = issuePath("work/example/api/16");
    const before = read(rel);
    await openIssue(page, "me:api#16");
    const tabs = await page.locator(".tab").count();
    const ed = editor(page);

    await ed.getByRole("button", { name: "Delete…" }).click();
    const confirm = ed.locator(".ed-confirm");
    await expect(confirm).toContainText(
      /Delete api#16\? Removes the file and its \d+ TODO line\(s\)\. Ctrl\+Z undoes\./,
    );
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    expect(fs.existsSync(file(rel))).toBe(true);

    await ed.getByRole("button", { name: "Delete…" }).click();
    await ed.locator(".ed-confirm").getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(() => fs.existsSync(file(rel))).toBe(false);
    await expect(page.locator(".editor")).toHaveCount(0);
    await expect(page.locator(".tab")).toHaveCount(tabs - 1);
    await expect(page.getByText("deleted api#16")).toBeVisible();

    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.keyboard.press("Control+z");
    await expect.poll(() => fs.existsSync(file(rel))).toBe(true);
    expect(read(rel)).toBe(before);
  });
});

test("a GitLab issue has no Delete", async ({ page }) => {
  await page.route(
    (u) => u.pathname === "/api/issue" && u.searchParams.get("address") === "me:api#17",
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({
        response: res,
        json: {
          ...body,
          local: false,
          new_issue: false,
          new_comment: "Waiting text",
          url: "http://127.0.0.1:1/x",
        },
      });
    },
  );
  await openIssue(page, "me:api#17");
  const ed = editor(page);
  await expect(ed.locator(".ed-facts")).toContainText("Open in GitLab");
  await expect(ed.getByRole("button", { name: "Delete…" })).toHaveCount(0);
  const pane = ed.locator(".ed-comments");
  await expect(pane.getByText("Posted on the next sync")).toBeVisible();
  await expect(pane.locator(".cm-waiting")).toContainText("Waiting text");
  await pane.locator(".cm-waiting").getByRole("button", { name: "Edit" }).click();
  await expect(pane.getByRole("textbox", { name: "new comment" })).toHaveValue("Waiting text");
});
