// Markdown from issues (descriptions and comments written by other GitLab users), rendered safely
// (Review Focus 1, Decision 2): raw HTML is disabled, so markdown-it escapes it; links are kept only
// for http:, https:, mailto: and relative targets; every link opens in a new tab without an opener.
// Images become links (no request to a remote host, no tracking pixels). The output of
// `renderMarkdown` / `renderInline` is the only issue text that may reach `innerHTML`.
import MarkdownIt from "markdown-it";
import type { ChecklistItem } from "./checklist";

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

// Task boxes (checklists spec): which list items get a box is decided by `parseChecklist` alone,
// never by markdown-it, so a box's `data-line` is the line `tickItem` flips. A list item gets one
// when its bullet line is a parsed item and its paragraph starts with the item's `[ ]`; the box is
// a token of the app's own (not HTML from the text), so raw HTML stays off.
type TaskEnv = {
  tasks?: { byLine: Map<number, ChecklistItem>; offset: number; disabled?: string };
};

const MARK = /^\[[ xX]\]\s+/;

md.core.ruler.after("block", "task_boxes", (state) => {
  const tasks = (state.env as TaskEnv).tasks;
  if (!tasks) return;
  const ts = state.tokens;
  for (let i = 0; i + 2 < ts.length; i++) {
    const li = ts[i];
    if (li.type !== "list_item_open" || !li.map) continue;
    const item = tasks.byLine.get(li.map[0] + tasks.offset);
    const inline = ts[i + 2];
    if (!item || ts[i + 1].type !== "paragraph_open" || inline.type !== "inline") continue;
    const m = MARK.exec(inline.content);
    if (!m) continue;
    inline.content = inline.content.slice(m[0].length);
    const box = new state.Token("task_box", "input", 0);
    box.meta = { line: item.line, checked: item.checked, disabled: tasks.disabled };
    ts.splice(i + 2, 0, box);
  }
});

md.renderer.rules.task_box = (tokens, idx) => {
  const { line, checked, disabled } = tokens[idx].meta as { line: number; checked: boolean; disabled?: string };
  const off = disabled === undefined ? "" : ` disabled title="${md.utils.escapeHtml(disabled)}"`;
  return `<input type="checkbox" class="md-task" data-line="${Number(line)}"${checked ? " checked" : ""}${off}>`;
};

/**
 * `renderMarkdown` with a checkbox (`input.md-task[data-line]`) for each of `items` (from
 * `parseChecklist` of the full description). `src` is the description or a part of it that starts
 * `offset` lines in (the Preview's excerpt). `disabled` disables every box, with that title.
 */
export function renderDescription(src: string, items: ChecklistItem[], opts: { offset?: number; disabled?: string } = {}): string {
  // markdown-it also breaks lines at a lone "\r", which `parseChecklist` doesn't: no boxes then.
  if (!items.length || /\r(?!\n)/.test(src)) return md.render(src);
  const env: TaskEnv = { tasks: { byLine: new Map(items.map((it) => [it.line, it])), offset: opts.offset ?? 0, disabled: opts.disabled } };
  return md.render(src, env);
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
