// Send to TODO under the heading used last time. The heading pickers of To TODO… / `T` start on
// that heading; picking it must send, not close the picker as "already there". Touches TODO.md (its
// own `## Last heading` section, restored) and sends web#10 there.
import { expect, read, test, under, writeTodo } from "./helpers";

test.describe.configure({ mode: "serial" });

const HEADING = "Last heading";

test("picking the last-used heading in To TODO… sends the issue there", async ({ page }) => {
  const original = read("TODO.md");
  await page.addInitScript((h) => {
    const key = "iss.settings.v1";
    const old = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    window.localStorage.setItem(key, JSON.stringify({ ...old, lastHeading: h }));
  }, HEADING);
  await writeTodo(page, original.replace(/\n*$/, "\n") + `\n## ${HEADING}\n`);
  try {
    await page.goto("/issue?address=" + encodeURIComponent("side:web#10"));
    await expect(page.locator(".editor input[id^='title-']")).toBeVisible();
    await page.locator(".editor").getByRole("button", { name: "To TODO…" }).click();
    const picker = page.locator(".quick-pop [role=listbox]");
    // It starts on the last-used heading; Enter picks it.
    await expect(picker.getByRole("option", { name: HEADING })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect.poll(() => under(read("TODO.md"), HEADING).join("\n")).toContain("[web#10]");
    expect(read("TODO.md").split("\n").filter((l) => l.includes("[web#10]"))).toHaveLength(1);
  } finally {
    await writeTodo(page, original);
  }
});

test("clicking the last-used heading in the T picker sends the issue there", async ({ page }) => {
  const original = read("TODO.md");
  await page.addInitScript((h) => {
    const key = "iss.settings.v1";
    const old = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    window.localStorage.setItem(key, JSON.stringify({ ...old, lastHeading: h }));
  }, HEADING);
  await writeTodo(page, original.replace(/\n*$/, "\n") + `\n## ${HEADING}\n`);
  try {
    await page.goto("/issue?address=" + encodeURIComponent("side:web#10"));
    await expect(page.locator(".editor input[id^='title-']")).toBeVisible();
    await page.locator(".editor .ed-facts, .editor .ed-row .dim").first().click();
    await page.keyboard.press("Shift+T");
    const picker = page.locator(".quick-pop [role=listbox]");
    await picker.getByRole("option", { name: HEADING }).click();
    await expect.poll(() => under(read("TODO.md"), HEADING).join("\n")).toContain("[web#10]");
  } finally {
    await writeTodo(page, original);
  }
});
