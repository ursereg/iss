// Dock: Conflicts helpers (design 2.5, stage 4 Decision 17): which choices a conflicting field
// offers, and the "edited value" text box — prefilled from mine, read back into the value
// `/api/issue/resolve` normalises (`ops._norm_field`, `_tags`).
import { fmtDur } from "./log";

/** The issue fields the server can write (`issuefile.FIELDS`); any other conflict key is hand-written. */
const FIELDS = ["title", "description", "column", "closed", "tags", "priority", "due", "estimate"];

/** A key that is not an issue field can only be settled with mine (the entry just goes). */
export function isIssueField(field: string): boolean {
  return FIELDS.includes(field);
}

/** Fields an edited value makes sense for (`closed` has only the two values on offer). */
export function canEdit(field: string): boolean {
  return isIssueField(field) && field !== "closed";
}

/** The edit box's starting text: mine, as one would type it. */
export function editText(field: string, mine: unknown): string {
  switch (field) {
    case "tags":
      return Array.isArray(mine) ? mine.join(" ") : "";
    case "priority":
      return typeof mine === "number" ? String(mine) : "0";
    case "estimate":
      return typeof mine === "number" ? fmtDur(mine) : typeof mine === "string" ? mine : "";
  }
  if (mine === null || mine === undefined) return "";
  return typeof mine === "string" ? mine : String(mine);
}

/** The typed text as the value to send, or why it can't be sent. */
export function editValue(field: string, text: string): { value: unknown } | { error: string } {
  switch (field) {
    case "title":
      return text.trim() ? { value: text.trim() } : { error: "The title can't be empty" };
    case "tags":
      return {
        value: text
          .split(/[\s,]+/)
          .map((t) => t.replace(/^#/, ""))
          .filter((t) => t !== ""),
      };
    case "priority": {
      const t = text.trim();
      const n = /^!{1,3}$/.test(t) ? t.length : /^[0-3]$/.test(t) ? Number(t) : null;
      return n === null ? { error: "Priority is 0 to 3 (or ! to !!!)" } : { value: n };
    }
    case "due":
    case "estimate":
      return { value: text.trim() === "" ? null : text.trim() };
    case "column":
      return { value: text.trim() };
  }
  return { value: text };
}
