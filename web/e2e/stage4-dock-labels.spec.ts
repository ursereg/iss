// Dock: Labels (design 2.5). The fixture has local remotes only: the real check reaches no GitLab
// and reports nothing; the GitLab remote and the create-group answer are page.route mocks.
import type { Page } from "@playwright/test";
import { dockTab, expect, start, test } from "./helpers";

async function openLabelsDock(page: Page) {
  await start(page);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Shift+B");
  await expect(dockTab(page, "Labels")).toHaveAttribute("aria-selected", "true");
  return page.locator(".labels-panel");
}

test("local-only folder says labels are free", async ({ page }) => {
  const panel = await openLabelsDock(page);
  await expect(panel.getByText("Only local remotes: tags are free there, nothing to check.")).toBeVisible();
  await expect(panel.getByRole("button", { name: /Create missing as group labels/ })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Check labels" })).toBeVisible();
});

test("checking labels sends X-Iss and shows the result", async ({ page }) => {
  let asked = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/labels")) asked++;
  });
  const panel = await openLabelsDock(page);
  // On demand only: opening the tab calls nothing (stage 4 Decision 16).
  expect(asked).toBe(0);

  const req = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/labels" && r.method() === "GET");
  await panel.getByRole("button", { name: "Check labels" }).click();
  expect((await req).headers()["x-iss"]).toBe("1");

  const report = panel.getByLabel("Labels report");
  await expect(report.locator(".lb-empty")).toBeVisible();
  await expect(panel.locator(".lb-error")).toHaveCount(0);
});

test("create-group per GitLab remote", async ({ page }) => {
  await page.route("**/api/config", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.remotes.push({
      name: "work",
      local: false,
      new_labels: "refuse",
      readonly: false,
      timeout: 10,
      url: "https://gitlab.invalid",
      username: null,
    });
    await route.fulfill({ response: res, json: body });
  });
  const sent: unknown[] = [];
  await page.route("**/api/labels/create-group", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        entry_id: null,
        renamed: {},
        report: [{ where: "remote work", msg: "✗ example problem", kind: "" }],
        repos: [{ repo: "work/example/api", missing: [], project_only: ["prio::high"], created: ["doing"] }],
      },
    });
  });

  const panel = await openLabelsDock(page);
  const buttons = panel.getByRole("button", { name: /Create missing as group labels/ });
  await expect(buttons).toHaveCount(1);
  await expect(buttons).toHaveText("Create missing as group labels on work");
  await expect(panel.locator(".lb-local")).toHaveCount(0);

  // Cancel writes nothing.
  await buttons.click();
  const confirm = panel.getByRole("group", { name: "Confirm" });
  await expect(confirm).toContainText("Create the missing labels as group labels on work?");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  expect(sent).toEqual([]);

  await buttons.click();
  await confirm.getByRole("button", { name: "Create" }).click();
  await expect(panel.locator(".lb-created")).toContainText("doing");
  await expect(panel.locator(".lb-project-only")).toContainText("prio::high");
  await expect(panel.locator(".lb-entry")).toContainText("✗ example problem");
  expect(sent).toEqual([{ remote: "work" }]);
});
