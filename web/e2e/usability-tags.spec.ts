// Coloured tag pills (usability plan Task 13): GitLab's label colour when the issue's repo knows one,
// else a hue from the tag's name; readable in both themes, no taller rows; the bulk bar's −tag menu
// uses the colour most repos give; Preview and the editor's tag field are coloured too, and the
// unknown-tag flag stays. The fixture is local-only, so `work/example/web` gets its colours from a
// mocked /api/config. Writes nothing.
import type { Locator, Page } from "@playwright/test";
import { pillColors, tagHue } from "../src/lib/tagColor";
import { boardRow, cursorOn, expect, issuePath, listRow, openView, openWorkBoard, read, start, tab, test, viewOf } from "./helpers";

const WEB = "work/example/web";

async function mockColours(page: Page): Promise<void> {
  await page.route("**/api/config", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const w of body.workspaces)
      for (const p of w.projects)
        for (const r of p.repos)
          if (r.key === WEB)
            Object.assign(r, {
              local: false,
              labels: ["ui", "a11y"],
              label_colors: {
                ui: { color: "#d9534f", text_color: "#FFFFFF" },
                a11y: { color: "#5cb85c", text_color: "#FFFFFF" },
              },
            });
    await route.fulfill({ response: res, json: body });
  });
}

async function openWorkList(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "work", exact: true }).click();
  await openView(page, 1, "work list");
  await expect(tab(page, "work list")).toBeVisible();
  const view = await viewOf(page, "work list");
  await expect(view.locator(".list-row").first()).toBeVisible();
  return view;
}

/** `#rrggbb` as the browser reports a computed colour. */
function rgb(hex: string): string {
  const n = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
  return `rgb(${n(1)}, ${n(3)}, ${n(5)})`;
}

/** WCAG 2.1 contrast of two computed `rgb(...)` colours (opaque). */
function ratio(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = (c.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Every visible pill's text vs background ratio, with its tag. */
async function pillRatios(page: Page): Promise<{ tag: string; fg: string; bg: string }[]> {
  return page.locator(".tag-pill:visible").evaluateAll((els) =>
    els.map((e) => {
      const s = getComputedStyle(e);
      return { tag: e.getAttribute("data-tag") ?? "", fg: s.color, bg: s.backgroundColor };
    }),
  );
}

test.beforeEach(async ({ page }) => {
  await mockColours(page);
});

test("a web issue's #ui pill has the label colour", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  const pill = listRow(view, "Dark mode for settings page").locator('.tag-pill[data-tag="ui"]');
  await expect(pill).toHaveText("#ui");
  await expect(pill).toHaveCSS("background-color", rgb(pillColors("#d9534f", "dark").bg));
  await expect(pill).toHaveCSS("color", rgb(pillColors("#d9534f", "dark").fg));
});

test("a tag on a local repo uses its hashed colour", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  const pill = listRow(view, "Rate limit the token endpoint").locator('.tag-pill[data-tag="security"]');
  await expect(pill).toHaveClass(new RegExp(`(^|\\s)tag-h${tagHue("security")}(\\s|$)`));
});

test("pills are readable in both themes", async ({ page }) => {
  await start(page);
  await openWorkList(page);
  for (const theme of ["dark", "light"]) {
    if (theme === "light") {
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("menuitemradio", { name: "light" }).click();
      await page.keyboard.press("Escape");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    }
    const pills = await pillRatios(page);
    expect(pills.length, `pills in ${theme}`).toBeGreaterThan(5);
    for (const p of pills) expect(ratio(p.fg, p.bg), `#${p.tag} in ${theme}: ${p.fg} on ${p.bg}`).toBeGreaterThanOrEqual(4.5);
  }
});

test("pills keep the row height", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  const row = listRow(view, "Table header sticks under navbar");
  await expect(row.locator(".tag-pill")).toHaveCount(1);
  const want = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--row")));
  const box = await row.boundingBox();
  expect(box?.height).toBe(want);
  // The TODO row with a pill too.
  const todo = page.locator(".todo-row", { hasText: "api#1" });
  await expect(todo.locator(".tag-pill").first()).toBeVisible();
  expect((await todo.boundingBox())?.height).toBe(want);
});

test("the bulk bar's tag menu uses the colour most repos give", async ({ page }) => {
  await start(page);
  const view = await openWorkList(page);
  await listRow(view, "Dark mode for settings page").locator(".list-check input").click();
  await listRow(view, "Table header sticks under navbar").locator(".list-check input").click();
  const bar = page.locator(".bulk").first();
  await expect(bar.locator(".bulk-count")).toHaveText("2 selected");
  await bar.getByRole("button", { name: "−tag ▾" }).click();
  const pill = page.locator('.quick-pop [role=option] .tag-pill[data-tag="ui"]');
  await expect(pill).toBeVisible();
  await expect(pill).toHaveCSS("background-color", rgb(pillColors("#d9534f", "dark").bg));
  await page.keyboard.press("Escape");
  await expect(page.locator(".quick-pop")).toHaveCount(0);
});

test("Preview and the editor tag field are coloured", async ({ page }) => {
  await start(page);
  const board = await openWorkBoard(page);
  await cursorOn(boardRow(board, "web#2"));
  const pv = page.locator('.pv-issue .pv-fields .tag-pill[data-tag="ui"]');
  await expect(pv).toHaveCSS("background-color", rgb(pillColors("#d9534f", "dark").bg));

  const p = issuePath(`${WEB}/2`);
  const before = read(p);
  await page.goto("/issue?address=" + encodeURIComponent("side:web#2"));
  const tags = page.locator(".editor input[id^='tags-']");
  await expect(tags).toHaveValue("ui");
  const mirror = page.locator(".editor .tag-mirror");
  await expect(mirror.locator('.tag-token[data-tag="ui"]')).toHaveCSS("background-color", rgb(pillColors("#d9534f", "dark").bg));
  await tags.click();
  await tags.press("End");
  await tags.pressSequentially(" zzz");
  // The unknown tag is still flagged, on top of its (hashed) colour.
  await expect(mirror.locator(".tag-unknown")).toHaveText(["zzz"]);
  await expect(mirror.locator('.tag-token[data-tag="zzz"]')).toHaveCSS("text-decoration-line", "underline");
  await tags.press("Escape");
  await expect(tags).toHaveValue("ui");
  expect(read(p)).toBe(before);
});
