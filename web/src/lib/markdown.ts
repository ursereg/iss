// Markdown from issues (descriptions and comments written by other GitLab users), rendered safely
// (Review Focus 1, Decision 2): raw HTML is disabled, so markdown-it escapes it; links are kept only
// for http:, https:, mailto: and relative targets; every link opens in a new tab without an opener.
// Images become links (no request to a remote host, no tracking pixels). The output of
// `renderMarkdown` / `renderInline` is the only issue text that may reach `innerHTML`.
import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, linkify: true, breaks: false });

const SAFE_SCHEMES = new Set(["http", "https", "mailto"]);

/** A link target is allowed when it has no scheme (relative) or one of SAFE_SCHEMES. */
export function safeLink(url: string): boolean {
  // markdown-it passes the normalized (percent-encoded) target. Strip what browsers ignore in front.
  const u = url.replace(/^[\u0000- ]+/, "");
  // Anything before the first ":" that comes ahead of "/", "?" or "#" is a scheme, whatever it looks like.
  const m = /^([^/?#]*?):/.exec(u);
  if (!m) return true;
  return SAFE_SCHEMES.has(m[1].toLowerCase());
}

md.validateLink = safeLink;

md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  tokens[idx].attrSet("target", "_blank");
  tokens[idx].attrSet("rel", "noopener noreferrer");
  return self.renderToken(tokens, idx, options);
};

md.renderer.rules.image = (tokens, idx) => {
  const t = tokens[idx];
  const src = String(t.attrGet("src") ?? "");
  const alt = md.utils.escapeHtml(t.content || "image");
  return `<a href="${md.utils.escapeHtml(src)}" target="_blank" rel="noopener noreferrer">[image: ${alt}]</a>`;
};

export function renderMarkdown(src: string): string {
  return md.render(src);
}

/** One line of issue text (a checklist item) as inline HTML: no paragraph, same safety as `renderMarkdown`. */
export function renderInline(src: string): string {
  return md.renderInline(src);
}

/**
 * The start of a text for a preview: whole paragraphs up to the first paragraph boundary at or after
 * `maxLines` lines. A paragraph that runs on is cut at twice `maxLines`. Leading blank lines are dropped.
 */
export function excerpt(src: string, maxLines = 12): string {
  const lines = src.replace(/\r\n?/g, "\n").replace(/^(\s*\n)+/, "").split("\n");
  const cap = maxLines * 2;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (i >= cap) {
      end = cap;
      break;
    }
    if (i >= maxLines && lines[i].trim() === "") {
      end = i;
      break;
    }
  }
  return lines.slice(0, end).join("\n").trimEnd();
}
