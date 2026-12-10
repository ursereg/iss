// Dock: Conflicts (stage 4 Task 11). The fixture has no GitLab, so the conflict list and the resolve
// answer are mocked with `page.route` (Decision 22); no file changes.
import type { Locator, Page, Request } from "@playwright/test";
import { dockTab, expect, start, test } from "./helpers";

const ADDRESS = "me:api#17";
const REVISION = "rev-17-a";

const CONFLICTS = [
  {
    address: ADDRESS,
    key: "me/api",
    revision: REVISION,
    fields: [
      { field: "title", mine: "Rotate signing keys", theirs: "Rotate keys yearly", note: null },
      {
        field: "description",
        mine: "Rotate the JWT signing keys.\nKeep the old key for a day.\n",
        theirs: "Rotate the JWT signing keys.\nDrop the old key at once.\n",
        note: "both changed",
      },
    ],
  },
];

const panel = (page: Page): Locator => page.locator(".conflicts-panel");
const fieldRow = (page: Page, field: string): Locator => panel(page).locator(`.cf-field[data-field="${field}"]`);

/** Mocks the list (with conflicts unless `empty`) and the resolve, which drops the field from the
 * list and moves the revision on, as the server does; returns the recorded resolve bodies. */
async function mock(page: Page, empty = false): Promise<unknown[]> {
  const bodies: unknown[] = [];
  let list = structuredClone(CONFLICTS);
  if (!empty) await page.route("**/api/conflicts", (route) => route.fulfill({ json: list }));
  await page.route("**/api/issue/resolve", (route, req: Request) => {
    const body = req.postDataJSON() as { field: string };
    bodies.push(body);
    const revision = `rev-17-${String.fromCharCode(97 + bodies.length)}`;
    list = list
      .map((v) => ({ ...v, revision, fields: v.fields.filter((f) => f.field !== body.field) }))
      .filter((v) => v.fields.length > 0);
    return route.fulfill({ json: { address: ADDRESS, entry_id: null, issue: null, renamed: {}, report: [], revision } });
  });
  return bodies;
}

async function showConflicts(page: Page): Promise<void> {
  await start(page);
  await page.keyboard.press("Shift+C");
  await expect(dockTab(page, "Conflicts")).toHaveAttribute("aria-selected", "true");
  await expect(panel(page)).toBeVisible();
}

test("conflicts list per field with both values", async ({ page }) => {
  await mock(page);
  await showConflicts(page);
  const block = panel(page).locator(`.cf-issue[data-address="${ADDRESS}"]`);
  await expect(block.locator(".cf-head .ref")).toHaveText("api#17");
  await expect(block.locator(".cf-head .cf-title")).toHaveText("Rotate signing keys");

  const title = fieldRow(page, "title");
  await expect(title.locator(".cf-mine")).toHaveText("Rotate signing keys");
  await expect(title.locator(".cf-theirs")).toHaveText("Rotate keys yearly");

  const desc = fieldRow(page, "description");
  await expect(desc.locator(".cf-note")).toHaveText("both changed");
  await expect(desc.locator(".cf-diff-del")).toHaveText("−Drop the old key at once.");
  await expect(desc.locator(".cf-diff-add")).toHaveText("+Keep the old key for a day.");
  await expect(desc.locator(".cf-diff-same")).toHaveText(" Rotate the JWT signing keys.");
});

test("choosing GitLab's sends one resolve with the revision", async ({ page }) => {
  const bodies = await mock(page);
  await showConflicts(page);
  await fieldRow(page, "title").getByRole("button", { name: "GitLab's", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toEqual({ address: ADDRESS, field: "title", take: "theirs", revision: REVISION });
});

test("an edited value is sent as value", async ({ page }) => {
  const bodies = await mock(page);
  await showConflicts(page);
  const title = fieldRow(page, "title");
  await title.getByRole("button", { name: "Edit…", exact: true }).click();
  const input = title.locator("input.cf-edit");
  await expect(input).toHaveValue("Rotate signing keys");
  await input.fill("Rotate keys");
  await title.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toEqual({ address: ADDRESS, field: "title", take: "value", value: "Rotate keys", revision: REVISION });
});

test("the description is edited in a text area prefilled with mine", async ({ page }) => {
  const bodies = await mock(page);
  await showConflicts(page);
  const desc = fieldRow(page, "description");
  await desc.getByRole("button", { name: "Edit…", exact: true }).click();
  const area = desc.locator("textarea.cf-edit");
  await expect(area).toHaveValue(CONFLICTS[0].fields[1].mine as string);
  await desc.getByRole("button", { name: "Mine", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toEqual({ address: ADDRESS, field: "description", take: "mine", revision: REVISION });
});

test("the next field of the issue uses the new revision", async ({ page }) => {
  const bodies = await mock(page);
  await showConflicts(page);
  await fieldRow(page, "title").getByRole("button", { name: "GitLab's", exact: true }).click();
  await expect(fieldRow(page, "title")).toHaveCount(0);
  await fieldRow(page, "description").getByRole("button", { name: "Mine", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toEqual({ address: ADDRESS, field: "description", take: "mine", revision: "rev-17-b" });
  await expect(panel(page).locator(".view-empty")).toHaveText("No conflicts");
});

test("no conflicts says so", async ({ page }) => {
  await mock(page, true);
  await showConflicts(page);
  await expect(panel(page).locator(".view-empty")).toHaveText("No conflicts");
});
