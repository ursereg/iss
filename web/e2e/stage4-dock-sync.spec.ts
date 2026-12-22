// Dock: Sync (design 2.5). The fixture has local remotes only, so every run here is a dry run
// on a local-only folder: no GitLab, nothing changes on disk.
import type { Page } from "@playwright/test";
import { dockTab, expect, read, start, test } from "./helpers";

const ISSUE = "work/example/api/1-fix-login-timeout.md";

async function openSyncDock(page: Page) {
  await start(page);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Shift+S");
  await expect(dockTab(page, "Sync")).toHaveAttribute("aria-selected", "true");
  return page.locator(".sync-panel");
}

/** Pull and Sync are the top bar's; the panel holds their options. */
const topButton = (page: Page, name: string) => page.locator(".topbar").getByRole("button", { name, exact: true });

/** Clicks `button` and returns the JSON body of the `POST /api/sync` it sends. */
async function sentBody(page: Page, button: () => Promise<void>): Promise<unknown> {
  const req = page.waitForRequest((r) => r.url().includes("/api/sync") && r.method() === "POST");
  await button();
  return (await req).postDataJSON();
}

test("a dry run on a local-only folder reports and changes nothing", async ({ page }) => {
  const todo = read("TODO.md");
  const issue = read(ISSUE);
  const panel = await openSyncDock(page);

  await expect(panel.getByLabel("Scope")).toHaveValue("all");
  await panel.getByLabel("Dry run").check();
  await expect(panel.getByRole("button", { name: /^(Pull|Sync)$/ })).toHaveCount(0);
  await expect(page.locator(".topbar .sync-options")).toHaveText("dry run");
  const body = await sentBody(page, () => topButton(page, "Sync").click());
  expect(body).toEqual({
    push: true,
    dry_run: true,
    all_closed: false,
    new_labels: null,
    workspaces: null,
    remotes: null,
  });

  const report = panel.getByLabel("Last sync report");
  await expect(topButton(page, "Sync")).toBeEnabled({ timeout: 10_000 });
  await expect(report.locator(".sy-badge")).toHaveText("dry run", { timeout: 10_000 });
  await expect(report.locator(".sy-ok")).toHaveText("ok");
  await expect(report.locator(".sy-error")).toHaveCount(0);
  // Either "Nothing to do" or its entries.
  await expect(report.locator(".sy-empty, .sy-entry").first()).toBeVisible();

  expect(read("TODO.md")).toBe(todo);
  expect(read(ISSUE)).toBe(issue);
});

test("scope options list workspaces and remotes", async ({ page }) => {
  const todo = read("TODO.md");
  const panel = await openSyncDock(page);
  const scope = panel.getByLabel("Scope");
  const options = (await scope.locator("option").allTextContents()).map((t) => t.trim());
  expect(options).toEqual(["all", "workspace: home", "workspace: work", "remote: me (local)", "remote: side (local)"]);

  await scope.selectOption({ label: "remote: me (local)" });
  // Dry run keeps this spec from changing the fixture (stage 4 plan: Dock: Sync changes nothing).
  await panel.getByLabel("Dry run").check();
  const body = await sentBody(page, () => topButton(page, "Pull").click());
  expect(body).toEqual({
    push: false,
    dry_run: true,
    all_closed: false,
    new_labels: null,
    workspaces: null,
    remotes: ["me"],
  });
  await expect(topButton(page, "Pull")).toBeEnabled({ timeout: 10_000 });
  await expect(panel.getByLabel("Last sync report").locator(".sy-ok")).toHaveText("ok", { timeout: 10_000 });
  expect(read("TODO.md")).toBe(todo);
});
