// The editor's description and not-pushed strip (design 2.5; stage 4 Task 16): written after a
// pause in typing without eating what was just typed, saved when the tab is left, and the strip's
// old values, diff and Revert (driven by a mocked full issue: the fixture has no GitLab).
// Touches api#10 and api#18 only.
import { expect, issuePath, read, test } from "./helpers";
import type { Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

const API10 = () => issuePath("work/example/api/10");
const API18 = () => issuePath("work/example/api/18");
const source = (page: Page) => page.locator(".editor textarea[id^='desc-']");
const fieldLine = (text: string, key: string) => text.split("\n").find((l) => l.startsWith(`${key}:`)) ?? "";
/** The file's body: between the front matter and the comments block. */
const body = (text: string) => text.split(/^---$/m).slice(2).join("---").split("<!-- iss:comments")[0];

async function open(page: Page, ref: string): Promise<void> {
  await page.goto("/issue?address=" + encodeURIComponent(`me:${ref}`));
  await expect(page.locator(".editor input[id^='title-']")).toBeVisible();
}

test("the description is written after a pause in typing", async ({ page }) => {
  await open(page, "api#10");
  const ta = source(page);
  await expect(ta).toBeVisible();
  await ta.click();
  await ta.pressSequentially("Cache **per role**");
  await page.waitForTimeout(1500);
  await expect(ta).toBeFocused();
  await expect.poll(() => body(read(API10()))).toContain("Cache **per role**");
  await expect(page.locator(".desc-preview .pv-md strong")).toHaveText("per role");
  await expect(page.locator(".desc-hint")).toHaveText("saved");
});

test("a trailing newline survives a pause save", async ({ page }) => {
  await open(page, "api#10");
  const ta = source(page);
  await ta.click();
  await ta.press("Control+End");
  await ta.press("Enter");
  await ta.pressSequentially("line one");
  await ta.press("Enter");
  await page.waitForTimeout(1500);
  await expect.poll(() => body(read(API10()))).toContain("line one");
  // The file is saved trimmed; the textarea keeps the typed newline.
  expect(body(read(API10())).trim()).toBe("Cache **per role**\nline one");
  expect(body(read(API10()))).not.toMatch(/line one\n\n\n/);
  await expect(ta).toHaveValue(/line one\n$/);
  // The caret stayed at the end: typing goes on after the newline.
  await ta.pressSequentially("line two");
  await expect(ta).toHaveValue(/line one\nline two$/);
  await page.waitForTimeout(1500);
  await expect.poll(() => body(read(API10()))).toContain("line one\nline two");
});

test("switching tab right after typing still saves", async ({ page }) => {
  await open(page, "api#10");
  const ta = source(page);
  await ta.click();
  await ta.press("Control+End");
  await ta.pressSequentially(" now");
  await page.locator(".tab", { has: page.locator(".tab-title", { hasText: /^TODO$/ }) }).click();
  await expect.poll(() => body(read(API10())), { timeout: 3000 }).toContain("line two now");
});

test("the description mode is remembered", async ({ page }) => {
  await open(page, "api#10");
  const modes = page.getByRole("group", { name: "description mode" });
  await expect(modes.getByRole("button", { name: "Side" })).toHaveAttribute("aria-pressed", "true");
  await expect(source(page)).toBeVisible();
  await expect(page.locator(".desc-preview")).toBeVisible();
  await modes.getByRole("button", { name: "Preview" }).click();
  await expect(source(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".desc-preview .pv-md strong")).toHaveText("per role");
  await expect(source(page)).toHaveCount(0);
  await page.getByRole("group", { name: "description mode" }).getByRole("button", { name: "Source" }).click();
  await expect(source(page)).toBeVisible();
  await expect(page.locator(".desc-preview")).toHaveCount(0);
  await page.getByRole("group", { name: "description mode" }).getByRole("button", { name: "Side" }).click();
});

test("the not-pushed strip shows old values, a diff, and reverts a field", async ({ page }) => {
  await page.route(
    (url) => url.pathname === "/api/issue" && url.searchParams.get("address") === "me:api#18",
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch();
      const issue = await res.json();
      await route.fulfill({
        response: res,
        json: {
          ...issue,
          description: "new line one\nnew line two\n",
          unpushed: ["title", "description"],
          base: { title: "Slow query", description: "old line\n" },
          new_issue: false,
          local: false,
        },
      });
    },
  );
  await open(page, "api#18");
  const strip = page.getByRole("group", { name: "not pushed" });
  const title = strip.locator(".np-row[data-field=title]");
  await expect(title).toContainText("title: Slow query → Slow query on /orders");
  const desc = strip.locator(".np-row[data-field=description]");
  await expect(desc).toContainText("description: +2 −1 lines");
  await desc.getByRole("button", { name: "Diff" }).click();
  const diff = strip.locator(".np-diff");
  await expect(diff.locator(".np-del")).toHaveText("-old line");
  await expect(diff.locator(".np-add")).toHaveText(["+new line one", "+new line two"]);

  const edit = page.waitForRequest((r) => r.url().endsWith("/api/issue/edit") && r.method() === "POST");
  await title.getByRole("button", { name: "Revert" }).click();
  const req = await edit;
  expect(req.postDataJSON().changes).toEqual({ title: "Slow query" });
  await expect.poll(() => fieldLine(read(API18()), "title")).toBe("title: Slow query");
});
