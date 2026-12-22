// The issue editor's core (design 2.5 Issue editor; stage 4 Task 7): fields written when they are
// left, pickers and keys at once, untouched fields following the file while the typed one offers
// both versions, the tab following a rename, a typed field written when its tab closes, and an
// estimate the server reformats, unknown tags flagged against the labels. Touches api#6, api#7,
// api#9 and a hand-made mgmt issue only (api#5 is read).
import { expect, file, issuePath, read, sameOutside, test, write } from "./helpers";
import fs from "node:fs";
import type { Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

const API9 = () => issuePath("work/example/api/9");
const titleInput = (page: Page) => page.locator(".editor input[id^='title-']");
const fieldLine = (text: string, key: string) => text.split("\n").find((l) => l.startsWith(`${key}:`)) ?? "";

async function openApi9(page: Page): Promise<void> {
  await page.goto("/issue?address=" + encodeURIComponent("me:api#9"));
  await expect(titleInput(page)).toBeVisible();
}

/** Rewrites front-matter keys of a file the way an outside editor would. */
function rewrite(rel: string, keys: Record<string, string>): void {
  let text = read(rel);
  for (const [k, v] of Object.entries(keys)) text = text.replace(new RegExp(`^${k}:.*$`, "m"), `${k}: ${v}`);
  write(rel, text);
}

test("the editor shows the issue's fields", async ({ page }) => {
  await openApi9(page);
  await expect(titleInput(page)).toHaveValue("Upgrade ORM to 3.x");
  const ed = page.locator(".editor");
  await expect(ed.locator(".ed-column")).toHaveText("backlog");
  await expect(ed.locator('.ed-prio [aria-pressed="true"]')).toHaveText("!!!");
});

test("a field is written when it is left", async ({ page }) => {
  await openApi9(page);
  const before = read(API9());
  const title = titleInput(page);
  await title.fill("Upgrade ORM to 3.2");
  // Not written while it is being typed.
  await page.waitForTimeout(300);
  expect(fieldLine(read(API9()), "title")).toBe("title: Upgrade ORM to 3.x");
  await title.press("Tab");
  await expect.poll(() => fieldLine(read(API9()), "title")).toBe("title: Upgrade ORM to 3.2");
  sameOutside(before, read(API9()), (l) => l.startsWith("title:") || l.startsWith("updated:"));
});

test("untouched fields reload and the typed field offers both versions", async ({ page }) => {
  await openApi9(page);
  const ed = page.locator(".editor");
  const title = titleInput(page);
  const start = await title.inputValue();

  // Round 1: keep mine.
  await title.click();
  await title.press("End");
  await title.pressSequentially(" later");
  rewrite(API9(), { priority: "1", title: "ORM upgrade (outside)" });
  await expect(ed.locator('.ed-prio [aria-pressed="true"]')).toHaveText("!", { timeout: 5000 });
  const both = ed.locator(".both-versions");
  await expect(both).toBeVisible({ timeout: 5000 });
  await expect(both).toContainText("ORM upgrade (outside)");
  await expect(both).toContainText(`${start} later`);
  await expect(title).toHaveValue(`${start} later`);
  await both.getByRole("button", { name: "Keep mine" }).click();
  await expect.poll(() => fieldLine(read(API9()), "title")).toBe(`title: ${start} later`);
  await expect(both).toHaveCount(0);

  // Round 2: take the file's.
  await title.click();
  await title.press("End");
  await title.pressSequentially(" again");
  rewrite(API9(), { title: "ORM upgrade (outside 2)" });
  await expect(both).toBeVisible({ timeout: 5000 });
  const onDisk = read(API9());
  await both.getByRole("button", { name: "Take the file's" }).click();
  await expect(title).toHaveValue("ORM upgrade (outside 2)");
  await expect(both).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(read(API9())).toBe(onDisk);
});

test("c closes and reopens, m picks a column", async ({ page }) => {
  await openApi9(page);
  // Keys act when no text field has focus.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("c");
  await expect.poll(() => fieldLine(read(API9()), "closed")).toBe("closed: true");
  await expect(page.locator(".editor").getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.keyboard.press("c");
  await expect.poll(() => fieldLine(read(API9()), "closed")).toBe("closed: false");
  await expect(page.locator(".editor").getByRole("button", { name: "Close", exact: true })).toBeVisible();
  await page.keyboard.press("m");
  await page.getByRole("option", { name: /todo/ }).click();
  await expect.poll(() => fieldLine(read(API9()), "column")).toBe("column: todo");
  await expect(page.locator(".editor .ed-column")).toHaveText("todo");
});

test("closing the tab writes the field being typed", async ({ page }) => {
  const api6 = issuePath("work/example/api/6");
  await page.goto("/issue?address=" + encodeURIComponent("me:api#6"));
  const title = titleInput(page);
  await expect(title).toHaveValue("Drop the legacy v1 routes");
  const tabId = await page.locator(".editor-view").getAttribute("data-tab-view");
  await title.fill("Drop the legacy v1 and v2 routes");
  await expect(title).toBeFocused();
  // The tab's × gets the click dispatched, and no blur reaches the page from here on: Chromium
  // blurs an input as it is removed, other browsers don't, so the write mustn't rely on it.
  await page.evaluate(() => {
    for (const t of ["blur", "focusout"]) window.addEventListener(t, (e) => e.stopImmediatePropagation(), true);
  });
  await page.locator(`.tab[data-tab-id="${tabId}"] .tab-close`).dispatchEvent("click");
  await expect(page.locator(".editor-view")).toHaveCount(0);
  await expect.poll(() => fieldLine(read(api6), "title")).toBe("title: Drop the legacy v1 and v2 routes");
});

test("an estimate the server reformats shows its form, and an undo shows without both versions", async ({ page }) => {
  const api7 = issuePath("work/example/api/7");
  await page.goto("/issue?address=" + encodeURIComponent("me:api#7"));
  await expect(titleInput(page)).toHaveValue("Retry webhooks with backoff");
  const est = page.locator(".editor input[id^='est-']");
  await expect(est).toHaveValue("");
  await est.fill("1d");
  await est.press("Enter");
  await expect.poll(() => fieldLine(read(api7), "estimate")).toBe("estimate: 8h");
  await expect(est).toHaveValue("8h");
  // Ctrl+Z with the focus outside any field undoes the write: the field follows, no clash.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect.poll(() => fieldLine(read(api7), "estimate")).not.toBe("estimate: 8h");
  await expect(est).toHaveValue("");
  await expect(page.locator(".editor .both-versions")).toHaveCount(0);
});

test("a tag is flagged unless it is a label, even when other issues use it", async ({ page }) => {
  // The fixture's repos are local (their tags are free): the config says api has labels from a sync.
  await page.route("**/api/config", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const w of body.workspaces)
      for (const p of w.projects)
        for (const r of p.repos) if (r.name === "api") Object.assign(r, { local: false, labels: ["backend"] });
    await route.fulfill({ response: res, json: body });
  });
  const api5 = issuePath("work/example/api/5");
  const before = read(api5);
  await page.goto("/issue?address=" + encodeURIComponent("me:api#5"));
  await expect(titleInput(page)).toHaveValue("Paginate the audit log");
  const tags = page.locator(".editor input[id^='tags-']");
  await tags.click();
  // `ci` is a tag of api#11, not a label; `backend` is a label.
  await tags.pressSequentially("ci backend");
  const mirror = page.locator(".editor .tag-mirror");
  await expect(mirror.locator(".tag-unknown")).toHaveText(["ci"]);
  await expect(tags).toHaveAttribute("title", "not a label in GitLab: ci");
  await tags.press("Escape");
  await expect(tags).toHaveValue("");
  expect(read(api5)).toBe(before);
});

test.describe("renamed", () => {
  // The tab follows the rename before anything refetches the old address: no 404 may be logged.
  test("a hand-made local issue keeps its editor tab when it is numbered", async ({ page }) => {
    const draft = read("home/misc/mgmt/1-plan-offsite.md")
      .split("\n")
      .filter((l) => !l.startsWith("iid:"))
      .map((l) => (l.startsWith("title:") ? "title: Draft idea" : l))
      .join("\n");
    write("home/misc/mgmt/new-draft.md", draft);
    // The page may load only once the server's watcher has read the new file: before that the
    // address is unknown and its first fetch would answer 404 (the server is slower in a full run).
    await expect
      .poll(async () => (await page.request.get("/api/issue?address=" + encodeURIComponent("me:mgmt#new-draft"))).status(), {
        message: "the server reads the new file",
      })
      .toBe(200);
    await page.goto("/issue?address=" + encodeURIComponent("me:mgmt#new-draft"));
    await expect(titleInput(page)).toHaveValue("Draft idea");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/address=me%3Amgmt%23\d+/);
    await expect(titleInput(page)).toHaveValue("Draft idea");
    const tabs = page.locator(".tab", { has: page.locator(".tab-title", { hasText: /Draft idea|mgmt#\d+/ }) });
    await expect(tabs).toHaveCount(1);
    expect(fs.existsSync(file("home/misc/mgmt/new-draft.md"))).toBe(false);
  });
});
