// TODO alignment (checklists/move/align plan Task 6): tags sit right after the title; the right
// slots (priority, due, estimate) line up within a heading section and collapse when no row of
// the section uses them. Reads the fixture's TODO as it is; the last test adds a line and puts the
// file back.
import { cursorOn, expect, read, start, test, todoRow, todoView, writeTodo } from "./helpers";

test.describe.configure({ mode: "serial" });

type Box = { left: number; right: number; width: number };
type Row = { section: string; title: string; height: number; slots: Record<string, Box | null> };

const SLOTS = ["todo-tags", "todo-title", "todo-prio", "todo-due", "todo-est"];

/** Every item row with its section (the preceding heading) and its slots' boxes. */
async function rows(page: import("@playwright/test").Page): Promise<Row[]> {
  return todoView(page).evaluate((el, slots) => {
    const out: Row[] = [];
    let section = "";
    for (const r of el.querySelectorAll(".todo-row")) {
      if (r.classList.contains("todo-heading")) {
        section = (r.querySelector(".todo-heading-name")?.textContent ?? "").trim();
        continue;
      }
      const boxes: Record<string, Box | null> = {};
      for (const c of slots) {
        const b = r.querySelector(`.${c}`)?.getBoundingClientRect();
        boxes[c] = b ? { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) } : null;
      }
      out.push({
        section,
        title: (r.querySelector(".todo-title")?.textContent ?? "").trim(),
        height: Math.round(r.getBoundingClientRect().height),
        slots: boxes,
      });
    }
    return out;
  }, SLOTS);
}

test("tags start right after the title", async ({ page }) => {
  await start(page);
  const row = todoRow(page, "api#1");
  const title = await row.locator(".todo-title").first().boundingBox();
  const tags = await row.locator(".todo-tags").boundingBox();
  expect(title && tags).toBeTruthy();
  await expect(row.locator(".todo-tags .tag-pill").first()).toBeVisible();
  const gap = tags!.x - (title!.x + title!.width);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(16);
});

test("prio, due and est line up within a section", async ({ page }) => {
  await start(page);
  const all = await rows(page);
  const bySection = new Map<string, Row[]>();
  for (const r of all) bySection.set(r.section, [...(bySection.get(r.section) ?? []), r]);
  let checked = 0;
  for (const [section, rs] of bySection) {
    for (const c of ["todo-prio", "todo-due", "todo-est"]) {
      const used = rs.map((r) => r.slots[c]).filter((b): b is Box => !!b && b.width > 0);
      if (!used.length) continue;
      // A used slot has width on every row of the section, at one left and one right edge.
      expect(used.length, `${section} ${c} on every row`).toBe(rs.length);
      expect(new Set(used.map((b) => b.left)).size, `${section} ${c} left`).toBe(1);
      expect(new Set(used.map((b) => b.right)).size, `${section} ${c} right`).toBe(1);
      if (rs.length > 1) checked++;
    }
  }
  // The fixture's Now section has two rows using all three slots.
  expect(checked).toBeGreaterThanOrEqual(3);
});

test("a section without due dates has no due column", async ({ page }) => {
  await start(page);
  const some = (await rows(page)).filter((r) => r.section === "Someday");
  expect(some.length).toBeGreaterThan(0);
  for (const r of some)
    for (const c of ["todo-prio", "todo-due", "todo-est"]) expect(r.slots[c]?.width, `${r.title} ${c}`).toBe(0);
});

test("rows keep their height", async ({ page }) => {
  await start(page);
  const hs = await todoView(page)
    .locator(".todo-row")
    .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
  expect(hs.length).toBeGreaterThan(4);
  for (const h of hs) expect(h).toBe(22);
});

test("Due… on a Someday row opens a visible field and Escape writes nothing", async ({ page }) => {
  const before = read("TODO.md");
  await start(page);
  const row = todoRow(page, "read the SRE book");
  await cursorOn(row);
  await page.keyboard.press("d");
  const input = row.locator(".todo-due input.quick-input");
  await expect(input).toBeFocused();
  const box = await input.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(20);
  await page.keyboard.type("2027-01-02");
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(read("TODO.md")).toBe(before);
});

test("a section without fields leaves no right margin", async ({ page }) => {
  await start(page);
  const some = todoView(page).locator(".todo-row:not(.todo-heading)", { hasText: "read the SRE book" });
  // The right edge of the row's last child that takes room, against the row's content box.
  const { last, edge } = await some.evaluate((r) => {
    const kids = [...r.children].filter((c) => c.getBoundingClientRect().width > 0);
    const box = r.getBoundingClientRect();
    return {
      last: kids[kids.length - 1].getBoundingClientRect().right,
      edge: box.right - parseFloat(getComputedStyle(r).paddingRight),
    };
  });
  expect(Math.abs(edge - last)).toBeLessThanOrEqual(2);
});

test("in a narrow pane the tags truncate before the title does", async ({ page }) => {
  const before = read("TODO.md");
  const title = "Write down the long and winding migration plan for the billing service";
  const line = `- [ ] ${title} #infrastructure-migration #billing-service-rewrite #quarterly-planning`;
  try {
    await writeTodo(page, before.replace("- [ ] read the SRE book #reading", `$&\n${line}`));
    await start(page);
    const row = todoView(page).locator(".todo-row", { hasText: "winding migration" });
    await expect(row.locator(".todo-tags .tag-pill").first()).toBeVisible();
    // Narrow the pane step by step: the width at which each of title and tags first truncates.
    const at = await todoView(page).evaluate(async (view) => {
      const r = [...view.querySelectorAll(".todo-row")].find((e) => e.textContent?.includes("winding migration"))!;
      const cut = (sel: string) => {
        const el = r.querySelector(sel)!;
        return el.scrollWidth > el.clientWidth + 1;
      };
      const found: { title: number | null; tags: number | null } = { title: null, tags: null };
      for (let w = 1400; w >= 200 && found.title === null; w -= 10) {
        (view as HTMLElement).style.width = `${w}px`;
        await new Promise(requestAnimationFrame);
        if (found.tags === null && cut(".todo-tags")) found.tags = w;
        if (cut(".todo-title")) found.title = w;
      }
      return found;
    });
    expect(at.tags, "tags truncate at some width").not.toBeNull();
    expect(at.title, "title truncates at some width").not.toBeNull();
    // The title stays whole while the tags give up their room (each tag pill is ~100px or more).
    expect(at.tags! - at.title!).toBeGreaterThan(200);
  } finally {
    await writeTodo(page, before);
  }
});
