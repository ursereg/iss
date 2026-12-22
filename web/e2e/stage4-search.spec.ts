// Find box (keys `g` and `F`): full-text search done by the server, live under the box, and a jump
// to an exact ref. Changes nothing; mgmt#1's description is "Long pasted instruction". Earlier specs
// may add issues that match too, so expected counts come from the API, never from fixed totals.
import type { Locator, Page } from "@playwright/test";
import { expect, filterBox, listRow, start, tab, test, viewOf } from "./helpers";

const box = (page: Page): Locator => page.locator("#search");
const results = (page: Page): Locator => page.getByRole("listbox", { name: "Results" });
const rows = (view: Locator): Locator => view.locator(".list-row");
const Q = "pasted instruction";

/** `F` from the TODO → the find box. */
async function focusFind(page: Page): Promise<void> {
  await start(page);
  await page.locator(".todo-view .view-head .view-title").click();
  await page.keyboard.press("Shift+F");
  await expect(box(page)).toBeFocused();
}

/** `Q` entered: its hits as the all-issues list. */
async function listHits(page: Page): Promise<{ view: Locator; head: Locator }> {
  await focusFind(page);
  await box(page).fill(Q);
  await box(page).press("Enter");
  await expect(tab(page, "all list")).toBeVisible();
  const view = await viewOf(page, "all list");
  return { view, head: page.locator(".group.focused .view-head") };
}

/** The server's hits for `Q`, each with whether its issue is local. */
async function expectedHits(page: Page): Promise<{ address: string; key: string; local: boolean }[]> {
  const headers = { "X-Iss": "1" };
  const search = await (await page.request.get("/api/search", { params: { q: Q, limit: 500 }, headers })).json();
  const issues = await (await page.request.get("/api/issues", { headers })).json();
  const local = new Map<string, boolean>(issues.issues.map((s: { address: string; local: boolean }) => [s.address, s.local]));
  expect(search.truncated).toBe(false);
  return search.hits.map((h: { address: string; key: string }) => ({ address: h.address, key: h.key, local: !!local.get(h.address) }));
}

test("g and F focus the one find box", async ({ page }) => {
  await focusFind(page);
  await page.keyboard.press("Escape");
  await expect(box(page)).not.toBeFocused();
  await page.keyboard.press("g");
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue("");
  await expect(page.locator('.topbar input[type="search"]')).toHaveCount(1);
});

test("results show live under the box; a click opens the issue", async ({ page }) => {
  const seen: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/search")) seen.push(r.url());
  });
  await focusFind(page);
  await box(page).pressSequentially(Q);
  const hit = results(page).getByRole("option", { name: /mgmt#1/ });
  await expect(hit).toContainText("Plan offsite");
  await expect(hit).toContainText("pasted instruction");
  // Debounced: one request for the whole phrase, none per keystroke.
  expect(seen).toHaveLength(1);
  await hit.click();
  await expect(tab(page, "mgmt#1")).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await expect(results(page)).toHaveCount(0);
});

test("an exact ref or address jumps on Enter; arrows pick a result", async ({ page }) => {
  await focusFind(page);
  await box(page).fill("api#1");
  await box(page).press("Enter");
  await expect(tab(page, "api#1")).toBeVisible();
  await box(page).fill("side:web#1");
  await box(page).press("Enter");
  await expect(tab(page, "web#1")).toBeVisible();
  await box(page).fill("api#1");
  await box(page).press("ArrowDown");
  await box(page).press("ArrowDown");
  const second = results(page).getByRole("option").nth(1);
  await expect(second).toHaveAttribute("aria-selected", "true");
  const ref = (await second.locator(".ref").textContent()) as string;
  await box(page).press("Enter");
  await expect(tab(page, ref)).toBeVisible();
});

/** Holds the server's answer to a search for `text` until `release` is called. */
async function holdSearch(page: Page, text: string): Promise<{ asked: Promise<void>; release(): void }> {
  let release!: () => void;
  let ask!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const asked = new Promise<void>((r) => (ask = r));
  await page.route(
    (u) => u.pathname === "/api/search" && u.searchParams.get("q") === text,
    async (route) => {
      ask();
      await held;
      await route.continue();
    },
  );
  return { asked, release };
}

test("Enter on a changed text counts while the first answer is still on its way", async ({ page }) => {
  await focusFind(page);
  const first = await holdSearch(page, "navbar");
  await box(page).fill("navbar");
  await box(page).press("Enter");
  await first.asked;
  await box(page).fill(Q);
  await box(page).press("Enter");
  await expect(tab(page, "all list")).toBeVisible();
  await expect(page.locator(".group.focused .search-shown")).toContainText(Q);
  // The first answer comes late and changes nothing.
  first.release();
  await page.waitForTimeout(500);
  await expect(page.locator(".group.focused .search-shown")).toContainText(Q);
});

test("leaving the box drops an Enter still waiting for its answer", async ({ page }) => {
  await focusFind(page);
  const held = await holdSearch(page, Q);
  await box(page).fill(Q);
  await box(page).press("Enter");
  await held.asked;
  await page.locator(".todo-view .view-head .view-title").click();
  const answered = page.waitForResponse((r) => r.url().includes("/api/search"));
  held.release();
  await answered;
  await page.waitForTimeout(500);
  await expect(tab(page, "all list")).toHaveCount(0);
});

test("the hits are all listed, whatever the all-issues tab was filtered by", async ({ page }) => {
  await listHits(page);
  await filterBox(page).fill("zzqq");
  await expect(page.locator(".group.focused .list-row")).toHaveCount(0);
  const hits = await expectedHits(page);
  await box(page).fill(Q);
  await box(page).press("Enter");
  await expect(filterBox(page)).toHaveValue("");
  await expect(page.locator(".group.focused .list-row")).toHaveCount(hits.length);
});

test("no match says so at the box, and Escape clears it", async ({ page }) => {
  await focusFind(page);
  await box(page).fill("zzqq nothing");
  await box(page).press("Enter");
  await expect(results(page)).toContainText("No issue matches “zzqq nothing”");
  await expect(tab(page, "all list")).toHaveCount(0);
  await box(page).press("Escape");
  await expect(box(page)).toHaveValue("");
  await expect(results(page)).toHaveCount(0);
});

test.describe("an unknown ref", () => {
  test.use({ allowErrors: [/404/] });
  test("is named at the box", async ({ page }) => {
    await focusFind(page);
    await box(page).fill("api#9999");
    await box(page).press("Enter");
    await expect(results(page)).toContainText("No issue api#9999");
  });
});

test("Enter lists all the hits, with what matched", async ({ page }) => {
  const { view, head } = await listHits(page);
  const hits = await expectedHits(page);
  await expect(rows(view)).toHaveCount(hits.length);
  const row = listRow(view, "mgmt#1");
  await expect(row).toBeVisible();
  await expect(row.locator(".list-note")).toContainText("description:");
  await expect(row.locator(".list-note")).toContainText("pasted instruction");
  await expect(head.locator(".search-shown")).toContainText(Q);
  await expect(head.locator(".search-hits")).toHaveText(`${hits.length} hits`);
  await expect(head.getByRole("button", { name: "Board" })).toBeDisabled();
});

test("the filter narrows the hits", async ({ page }) => {
  const { view } = await listHits(page);
  const hits = await expectedHits(page);
  const nonLocal = hits.filter((h) => !h.local).length;
  expect(nonLocal).toBeLessThan(hits.length);
  await expect(rows(view)).toHaveCount(hits.length);
  await filterBox(page).fill("-is:local");
  await expect(rows(view)).toHaveCount(nonLocal);
  await expect(listRow(view, "mgmt#1")).toHaveCount(0);
  await filterBox(page).fill("");
  await expect(rows(view)).toHaveCount(hits.length);
  await expect(listRow(view, "mgmt#1")).toBeVisible();
});

test("clearing the search shows all issues again", async ({ page }) => {
  const { view, head } = await listHits(page);
  const hits = await expectedHits(page);
  await expect(rows(view)).toHaveCount(hits.length);
  await head.getByRole("button", { name: "Clear the search" }).click();
  await expect(head.locator(".search-shown")).toHaveCount(0);
  await expect.poll(() => rows(view).count()).toBeGreaterThan(hits.length);
  await expect(head.getByRole("button", { name: "Board" })).toBeEnabled();
});
