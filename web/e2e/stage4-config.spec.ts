// Config files view (stage 4 Task 15, Decision 20): read-only text of the config files, opened
// from the `+` menu or by URL. Changes nothing.
import type { Page } from "@playwright/test";
import { expect, openView, start, tab, test, viewOf } from "./helpers";

const block = (page: Page, path: string) =>
  page.locator(".config-file", { has: page.locator(".config-path", { hasText: new RegExp(`^${path.replace(/\./g, "\\.")}$`) }) });

test("config files open from the + menu, read-only", async ({ page }) => {
  await start(page);
  await openView(page, 0, "Config files");
  await expect(page).toHaveURL(/\/config(\?|$)/);
  await expect(tab(page, "config files")).toBeVisible();
  const view = await viewOf(page, "config files");
  await expect(view.locator(".view-title")).toHaveText("config files");
  await expect(view).toContainText("Read-only here; edit them in your editor (the YAML schema helps).");
  await expect(block(page, "iss.yaml").locator("pre.mono")).toContainText("local: true");
  await expect(block(page, "work/example/project.yaml").locator("pre.mono")).toContainText("api: me:api");
  await expect(block(page, "iss.yaml").getByRole("button", { name: "Copy" })).toBeVisible();
  await expect(view.locator("textarea, input, [contenteditable]:not([contenteditable=false])")).toHaveCount(0);
});

test("the URL opens it", async ({ page }) => {
  await page.goto("/config");
  await expect(tab(page, "config files")).toBeVisible();
  await expect(block(page, "iss.yaml")).toBeVisible();
});
