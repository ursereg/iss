// Send to TODO from the issue editor (usability plan Task 9): the To TODO… button with its key in
// the tooltip, its heading picker, and `T` opening the same picker. Touches TODO.md (its own
// `## Usability editor` heading, restored) and sends web#10 there.
import { expect, read, test, under, writeTodo } from "./helpers";
import type { Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

const HEADING = "Usability editor";

async function openWeb10(page: Page): Promise<void> {
  await page.goto("/issue?address=" + encodeURIComponent("side:web#10"));
  await expect(page.locator(".editor input[id^='title-']")).toBeVisible();
}

test("To TODO… in the editor sends under the picked heading; T opens the same picker", async ({ page }) => {
  const original = read("TODO.md");
  await writeTodo(page, original.replace(/\n*$/, "\n") + `\n## ${HEADING}\n`);
  try {
    await openWeb10(page);
    const button = page.locator(".editor").getByRole("button", { name: "To TODO…" });
    await expect(button).toHaveAttribute("title", "To TODO (t/T)");

    // `T` (focus outside the text fields) opens the heading picker; Escape closes it.
    await page.locator(".editor .ed-facts, .editor .ed-row .dim").first().click();
    await page.keyboard.press("Shift+T");
    const picker = page.locator(".quick-pop [role=listbox]");
    await expect(picker.getByRole("option", { name: HEADING })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    expect(read("TODO.md")).not.toContain("[web#10]");

    // The button opens the same picker; picking sends the line under that heading.
    await button.click();
    await picker.getByRole("option", { name: HEADING }).click();
    await expect.poll(() => under(read("TODO.md"), HEADING).join("\n")).toContain("[web#10]");
    expect(read("TODO.md").split("\n").filter((l) => l.includes("[web#10]"))).toHaveLength(1);
  } finally {
    await writeTodo(page, original);
  }
});
