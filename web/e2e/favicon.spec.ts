// The tab icon: linked from the page and served as SVG.
import { expect, test } from "./helpers";

test("the page links a favicon that is served as SVG", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon.svg");
  const res = await request.get("/favicon.svg");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("image/svg+xml");
  expect(await res.text()).toContain("#7c3aed");
});
