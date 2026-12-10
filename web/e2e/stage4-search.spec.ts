// Search view (stage 4 Task 14): full-text search in the all-issues list, done by the server.
// Changes nothing; mgmt#1's description is "Long pasted instruction". Earlier specs may add issues
// that match too, so expected counts come from the API, never from fixed totals.
import type { Locator, Page } from "@playwright/test";
import { expect, listRow, start, tab, test, viewOf } from "./helpers";

/** `F` from the TODO → the `all list` tab; returns its id and view. */
async function openSearch(page: Page): Promise<{ id: string; view: Locator; box: Locator; head: Locator }> {
  await start(page);
  await page.locator(".todo-view .view-head").click();
  await page.keyboard.press("Shift+F");
  await expect(tab(page, "all list")).toBeVisible();
  const id = (await tab(page, "all list").getAttribute("data-tab-id")) as string;
  const view = await viewOf(page, "all list");
  const head = page.locator(".project-view .view-head", { has: page.locator(`#search-${id}`) });
  return { id, view, box: page.locator(`#search-${id}`), head };
}

const rows = (view: Locator): Locator => view.locator(".list-row");
const Q = "pasted instruction";

/** The server's hits for `Q`, each with whether its issue is local. */
async function expectedHits(page: Page): Promise<{ address: string; key: string; local: boolean }[]> {
  const headers = { "X-Iss": "1" };
  const search = await (await page.request.get("/api/search", { params: { q: Q, limit: 500 }, headers })).json();
  const issues = await (await page.request.get("/api/issues", { headers })).json();
  const local = new Map<string, boolean>(issues.issues.map((s: { address: string; local: boolean }) => [s.address, s.local]));
  expect(search.truncated).toBe(false);
  return search.hits.map((h: { address: string; key: string }) => ({ address: h.address, key: h.key, local: !!local.get(h.address) }));
}

test("F opens the search view with the box focused", async ({ page }) => {
  const { box } = await openSearch(page);
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute("placeholder", "search titles, descriptions, comments");
});

test("text in a description is found by the server", async ({ page }) => {
  const seen: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/search")) seen.push(r.url());
  });
  const { view, box, head } = await openSearch(page);
  await expect(rows(view).first()).toBeVisible();
  const hits = await expectedHits(page);
  await box.pressSequentially(Q);
  await expect(rows(view)).toHaveCount(hits.length);
  const row = listRow(view, "mgmt#1");
  await expect(row).toBeVisible();
  await expect(row.locator(".list-note")).toContainText("description:");
  await expect(row.locator(".list-note")).toContainText("pasted instruction");
  await expect(head.locator(".search-hits")).toHaveText(`${hits.length} hits`);
  await expect(head.getByRole("button", { name: "Board" })).toBeDisabled();
  // Debounced: one request for the whole phrase, none per keystroke.
  expect(seen.filter((u) => u.includes("q=pasted+instruction"))).toHaveLength(1);
  expect(seen).toHaveLength(1);
});

test("the filter narrows the hits", async ({ page }) => {
  const { view, box, head } = await openSearch(page);
  const hits = await expectedHits(page);
  const nonLocal = hits.filter((h) => !h.local).length;
  expect(nonLocal).toBeLessThan(hits.length);
  await box.fill(Q);
  await expect(rows(view)).toHaveCount(hits.length);
  await head.locator(".view-title").click();
  const filter = page.locator("#filter");
  await filter.fill("-is:local");
  await expect(rows(view)).toHaveCount(nonLocal);
  await expect(listRow(view, "mgmt#1")).toHaveCount(0);
  await filter.fill("");
  await expect(rows(view)).toHaveCount(hits.length);
  await expect(listRow(view, "mgmt#1")).toBeVisible();
});

test("clearing the search shows all issues again", async ({ page }) => {
  const { view, box, head } = await openSearch(page);
  const count = head.locator(".count");
  await expect(rows(view).first()).toBeVisible();
  const before = await count.textContent();
  const shown = await rows(view).count();
  const hits = await expectedHits(page);
  await box.fill(Q);
  await expect(rows(view)).toHaveCount(hits.length);
  await box.fill("");
  await expect(count).toHaveText(before as string);
  await expect(rows(view)).toHaveCount(shown);
  await expect(head.locator(".search-hits")).toHaveCount(0);
  await expect(head.getByRole("button", { name: "Board" })).toBeEnabled();
});
