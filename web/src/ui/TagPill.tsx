// A tag as a small coloured pill (usability Task 13): its GitLab label's colour when the repo
// knows one (tinted for the shown theme, text at ≥ 4.5:1), else a palette hue from its name.
import type { JSX } from "solid-js";
import { pillColors } from "../lib/tagColor";
import { shownTheme } from "../state/settingsStore";
import { type TagColorOf, useTagColor } from "../state/tagColors";
import "./tagPill.css";

export function TagPill(props: { tag: string; repo: string | null; class?: string; colorOf?: TagColorOf }) {
  const colorOf = props.colorOf ?? useTagColor();
  const color = () => colorOf(props.tag, props.repo);
  const style = (): JSX.CSSProperties | undefined => {
    const c = color();
    if (c.kind !== "label") return undefined;
    const p = pillColors(c.color, shownTheme());
    return { background: p.bg, color: p.fg };
  };
  const cls = () => {
    const c = color();
    return `tag-pill${c.kind === "hue" ? ` tag-h${c.hue}` : ""}${props.class ? ` ${props.class}` : ""}`;
  };
  return (
    <span class={cls()} data-tag={props.tag} style={style()}>
      #{props.tag}
    </span>
  );
}

/** The CSS of a tag's pill colours, for text that can't take the pill's padding (the editor mirror). */
export function tagPillStyle(colorOf: TagColorOf, tag: string, repo: string | null): JSX.CSSProperties {
  const c = colorOf(tag, repo);
  if (c.kind === "hue") return { background: `var(--tag-${c.hue}-bg)`, color: `var(--tag-${c.hue}-fg)` };
  const p = pillColors(c.color, shownTheme());
  return { background: p.bg, color: p.fg };
}
