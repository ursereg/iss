// A tag typed in a tag field that is not yet a label (GitLab: created on push; local repo: any new
// tag) must be readable while it is typed, in both themes: the visible text (the mirror under the
// transparent input) at >= 4.5:1 against what is painted behind it. Writes nothing.
import type { Locator, Page } from "@playwright/test";
import { expect, issuePath, read, test } from "./helpers";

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
              label_colors: { ui: { color: "#d9534f", text_color: "#FFFFFF" }, a11y: { color: "#5cb85c", text_color: "#FFFFFF" } },
            });
    await route.fulfill({ response: res, json: body });
  });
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

/** What is painted for the mirror token of `tag`: its text colour, the first opaque background
 *  behind it (itself, then its ancestors), and the input's own background over it (must be none). */
async function painted(field: Locator, tag: string): Promise<{ fg: string; bg: string; over: string }> {
  const token = field.locator("xpath=..").locator(`.tag-mirror .tag-token[data-tag="${tag}"]`);
  await expect(token).toHaveCount(1);
  const over = await field.evaluate((el) => getComputedStyle(el).backgroundColor);
  const got = await token.evaluate((el) => {
    const opaque = (c: string) => !/^rgba\(.*,\s*0\)$/.test(c) && c !== "transparent";
    let bg = "rgb(0, 0, 0)";
    for (let e: Element | null = el; e; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor;
      if (opaque(c)) {
        bg = c;
        break;
      }
    }
    return { fg: getComputedStyle(el).color, bg };
  });
  return { ...got, over: /^rgba\(.*,\s*0\)$/.test(over) ? "" : over };
}

for (const theme of ["dark", "light"] as const)
  for (const [kind, ref] of [
    ["GitLab", "web#2"],
    ["local", "api#5"],
  ] as const)
    test(`a new tag is readable while typed (${kind} repo, ${theme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockColours(page);
      const p = issuePath(ref.startsWith("web") ? `${WEB}/2` : "work/example/api/5");
      const before = read(p);
      await page.goto("/issue?address=" + encodeURIComponent(`${ref.startsWith("web") ? "side" : "me"}:${ref}`));
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const tags = page.locator(".editor input[id^='tags-']");
      await tags.click();
      await tags.press("End");
      await tags.pressSequentially(" brandnewtag");
      const got = await painted(tags, "brandnewtag");
      expect(got.over, `nothing opaque over the text (${theme})`).toBe("");
      expect(ratio(got.fg, got.bg), `${kind} ${theme}: ${got.fg} on ${got.bg}`).toBeGreaterThanOrEqual(4.5);
      if (kind === "GitLab") {
        // Not a label yet: flagged, in the field's own text colour (no pill colour).
        const mirror = tags.locator("xpath=..").locator(".tag-mirror");
        await expect(mirror.locator(".tag-unknown")).toHaveText(["brandnewtag"]);
        expect(got.fg).toBe(await mirror.evaluate((m) => getComputedStyle(m).color));
      }
      await tags.press("Escape");
      expect(read(p)).toBe(before);
    });
