import { describe, expect, test } from "vitest";
import { excerpt, renderInline, renderMarkdown } from "./markdown";

describe("markdown", () => {
  test("renders basic markdown", () => {
    expect(renderMarkdown("**b**")).toContain("<strong>b</strong>");
    expect(renderMarkdown("- a\n- b")).toContain("<li>a</li>");
  });

  test("raw html is escaped", () => {
    const img = renderMarkdown("<img src=x onerror=alert(1)>");
    expect(img).not.toContain("<img");
    expect(img).toContain("&lt;img src=x onerror=alert(1)&gt;");
    const script = renderMarkdown("hi <script>alert(1)</script> there\n\n<script>\nalert(2)\n</script>");
    expect(script).not.toContain("<script");
    expect(script).toContain("&lt;script&gt;");
    const inline = renderMarkdown('a <a href="javascript:alert(1)">x</a> <b onclick="x()">y</b>');
    expect(inline).not.toMatch(/<a |<b /);
    // Markdown images keep their own syntax but can't carry handlers or scripts.
    expect(renderMarkdown('![x" onerror="alert(1)](javascript:alert(1))')).not.toMatch(/<img|onerror="/);
  });

  test("javascript and data links are not links", () => {
    for (const src of [
      "[x](javascript:alert(1))",
      "[x](JaVaScRiPt:alert(1))",
      "[x](  javascript:alert(1))",
      "[x](java&#x73;cript:alert(1))",
      "[x](data:text/html,<script>alert(1)</script>)",
      "[x](vbscript:msgbox(1))",
      "[x](file:///etc/passwd)",
      "<javascript:alert(1)>",
    ]) {
      const out = renderMarkdown(src);
      expect(out, src).not.toContain("href");
      expect(out, src).not.toMatch(/<a[\s>]/);
    }
    expect(renderMarkdown("[x](https://example.com/a)")).toContain('href="https://example.com/a"');
    expect(renderMarkdown("[x](http://example.com)")).toContain('href="http://example.com"');
    expect(renderMarkdown("[x](mailto:a@example.com)")).toContain('href="mailto:a@example.com"');
    expect(renderMarkdown("[x](docs/a.md)")).toContain('href="docs/a.md"');
    expect(renderMarkdown("[x](#part)")).toContain('href="#part"');
    expect(renderMarkdown("[x](/a/b)")).toContain('href="/a/b"');
  });

  test("links open in a new tab", () => {
    const out = renderMarkdown("[x](https://example.com) and https://example.org/y");
    expect(out.match(/<a /g)?.length).toBe(2);
    expect(out.match(/target="_blank"/g)?.length).toBe(2);
    expect(out.match(/rel="noopener noreferrer"/g)?.length).toBe(2);
  });

  test("excerpt stops at a paragraph after max lines", () => {
    const src = ["a1", "a2", "", "b1", "b2", "b3", "", "c1", "c2"].join("\n");
    expect(excerpt(src, 2)).toBe("a1\na2");
    expect(excerpt(src, 4)).toBe("a1\na2\n\nb1\nb2\nb3");
    expect(excerpt(src, 100)).toBe(src);
    expect(excerpt("", 3)).toBe("");
    // One endless paragraph is still cut.
    const long = Array.from({ length: 100 }, (_, i) => `l${i}`).join("\n");
    expect(excerpt(long, 3).split("\n").length).toBeLessThanOrEqual(6);
    // Leading blank lines don't count.
    expect(excerpt("\n\n\nx\ny\n\nz", 1)).toBe("x\ny");
  });

  test("renderInline renders emphasis and safe links without a paragraph", () => {
    const html = renderInline("**b** [l](https://e.x)");
    expect(html).toContain("<strong>b</strong>");
    expect(html).toContain('target="_blank"');
    expect(html).not.toContain("<p>");
  });

  test("renderInline drops raw HTML and unsafe links", () => {
    const html = renderInline("<img src=x onerror=1> [x](javascript:alert(1))");
    expect(html).not.toContain("<img");
    // The refused link stays as plain text; what matters is that it is no link.
    expect(html).not.toMatch(/<a[\s>]|href/);
  });
});
