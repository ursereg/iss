// New issue dialog (design 2.5, stage 4 Task 13): `n` from any view, the `iss new` line syntax, the
// default repo from the focused view. Creates new mgmt and web issues only.
import fs from "node:fs";
import { expect, file, listRow, openView, read, start, tab, test, viewOf } from "./helpers";
import type { Page } from "@playwright/test";

const dialog = (page: Page) => page.getByRole("dialog", { name: "New issue" });

/** The file of the new issue in `dir` whose name ends in `-<slug>.md`, relative to the root. */
function created(dir: string, slug: string): string | null {
  const name = fs.readdirSync(file(dir)).find((n) => n.endsWith(`-${slug}.md`));
  return name ? `${dir}/${name}` : null;
}

test("n on the home board creates in mgmt by default", async ({ page }) => {
  await start(page);
  await openView(page, 1, "home board");
  const board = await viewOf(page, "home board");
  await expect(board.locator('.board-col[data-column="doing"]').locator(".ref", { hasText: "mgmt#1" })).toBeVisible();

  await page.keyboard.press("n");
  const d = dialog(page);
  await expect(d).toBeVisible();
  await expect(d.getByLabel("Repo")).toHaveValue("home/misc/mgmt");
  const line = d.getByLabel("Issue line");
  await expect(line).toBeFocused();
  await line.fill("Call plumber #todo !! est:1h");
  await d.getByLabel("Description").fill("Kitchen sink leaks");
  await line.press("Enter");

  await expect(d).toBeHidden();
  await expect.poll(() => created("home/misc/mgmt", "call-plumber")).not.toBeNull();
  const text = read(created("home/misc/mgmt", "call-plumber") as string);
  expect(text).toMatch(/^priority: 2$/m);
  expect(text).toMatch(/^estimate: 1h$/m);
  expect(text).toMatch(/^column: todo$/m);
  expect(text).toContain("Kitchen sink leaks");
  await expect(page.locator(".status .notice", { hasText: /^created mgmt#\d+$/ })).toBeVisible();
  await expect(board.locator('.board-col[data-column="todo"]', { hasText: "Call plumber" })).toBeVisible();
});

test("default repo follows the cursor in a list", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, "work list");
  const list = await viewOf(page, "work list");
  await listRow(list, "Dark mode for settings page").locator(".ref").click(); // web#2
  await page.keyboard.press("n");
  const d = dialog(page);
  await expect(d.getByLabel("Repo")).toHaveValue("work/example/web");
  await page.keyboard.press("Escape");
  await expect(d).toBeHidden();

  await listRow(list, "Rate limit the token endpoint").locator(".ref").click(); // api#4
  await page.keyboard.press("n");
  await expect(d.getByLabel("Repo")).toHaveValue("work/example/api");
});

test("create and open opens the editor tab", async ({ page }) => {
  await start(page);
  await page.keyboard.press("n");
  const d = dialog(page);
  await d.getByLabel("Repo").selectOption("work/example/web");
  await d.getByLabel("Issue line").fill("Spinner never stops #todo");
  await d.getByRole("button", { name: "Create and open" }).click();
  await expect(d).toBeHidden();

  const notice = page.locator(".status .notice", { hasText: /^created web#\d+$/ });
  await expect(notice).toBeVisible();
  const ref = ((await notice.textContent()) ?? "").replace("created ", "");
  await expect(tab(page, ref)).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\/issue\?address=side%3Aweb%23\d+$/);
  expect(created("work/example/web", "spinner-never-stops")).not.toBeNull();

  // The repo is remembered for the TODO view.
  await tab(page, "TODO").click();
  await page.keyboard.press("n");
  await expect(d.getByLabel("Repo")).toHaveValue("work/example/web");
});

test.describe("refusal", () => {
  test.use({ allowErrors: [/status of 4\d\d/] });

  test("a refusal stays in the dialog", async ({ page }) => {
    await start(page);
    await page.keyboard.press("n");
    const d = dialog(page);
    await d.getByLabel("Issue line").fill("   ");
    await d.getByLabel("Description").fill("kept text");
    await d.getByLabel("Description").press("Control+Enter");
    await expect(d.getByRole("alert")).not.toBeEmpty();
    await expect(d).toBeVisible();
    await expect(d.getByLabel("Description")).toHaveValue("kept text");

    // Escape closes; the text is still there on the next open.
    await d.getByLabel("Issue line").fill("Half typed");
    await page.keyboard.press("Escape");
    await expect(d).toBeHidden();
    await page.keyboard.press("n");
    await expect(d.getByLabel("Issue line")).toHaveValue("Half typed");
    await expect(d.getByRole("alert")).toHaveCount(0);
  });
});
