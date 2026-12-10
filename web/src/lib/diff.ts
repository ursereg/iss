// Line diff for descriptions (not-pushed strip), log hunks and conflict values.
// Longest common subsequence over lines; falls back to "replace everything" when too large.
import type { Hunk } from "../api/types";

export interface DiffLine {
  op: "same" | "del" | "add";
  /** The line without its line end. */
  text: string;
  /** 1-based line number in the old text, null for added lines and separators. */
  a: number | null;
  /** 1-based line number in the new text, null for deleted lines and separators. */
  b: number | null;
}

export type Shown = DiffLine | { skip: number };

/** Above this many cells (old lines × new lines, after the common ends) the LCS is not computed. */
const MAX_CELLS = 4_000_000;

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function diffArrays(a: string[], b: string[], aStart = 1, bStart = 1): DiffLine[] {
  const out: DiffLine[] = [];
  // Common prefix and suffix are cheap and keep the LCS table small for typical edits.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  for (let k = 0; k < pre; k++) out.push({ op: "same", text: a[k], a: aStart + k, b: bStart + k });

  const ma = a.slice(pre, a.length - suf);
  const mb = b.slice(pre, b.length - suf);
  const n = ma.length;
  const m = mb.length;
  const ao = aStart + pre;
  const bo = bStart + pre;
  if (n * m > MAX_CELLS) {
    ma.forEach((text, k) => out.push({ op: "del", text, a: ao + k, b: null }));
    mb.forEach((text, k) => out.push({ op: "add", text, a: null, b: bo + k }));
  } else if (n > 0 || m > 0) {
    // dp[i*(m+1)+j] = LCS length of ma[i:] and mb[j:].
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] =
          ma[i] === mb[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && ma[i] === mb[j]) {
        out.push({ op: "same", text: ma[i], a: ao + i, b: bo + j });
        i++;
        j++;
      } else if (j >= m || (i < n && dp[(i + 1) * w + j] >= dp[i * w + j + 1])) {
        out.push({ op: "del", text: ma[i], a: ao + i, b: null });
        i++;
      } else {
        out.push({ op: "add", text: mb[j], a: null, b: bo + j });
        j++;
      }
    }
  }

  const sa = a.length - suf;
  const sb = b.length - suf;
  for (let k = 0; k < suf; k++) out.push({ op: "same", text: a[sa + k], a: aStart + sa + k, b: bStart + sb + k });
  return out;
}

/** Line diff of two texts (`\r\n` read as `\n`). */
export function lineDiff(a: string, b: string): DiffLine[] {
  return diffArrays(splitLines(a), splitLines(b));
}

const SEPARATOR: DiffLine = { op: "same", text: "…", a: null, b: null };

/**
 * The log's description hunks (textpatch.make_patch) as diff lines. `start` is the 0-based
 * position in the old text; the new text's position is shifted by the earlier hunks' size change.
 */
export function hunkLines(hunks: Hunk[]): DiffLine[] {
  const out: DiffLine[] = [];
  let shift = 0;
  hunks.forEach((h, k) => {
    if (k > 0) out.push({ ...SEPARATOR });
    const oldLines = splitLines(h.old.join(""));
    const newLines = splitLines(h.new.join(""));
    out.push(...diffArrays(oldLines, newLines, h.start + 1, h.start + shift + 1));
    shift += newLines.length - oldLines.length;
  });
  return out;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.op === "add") added++;
    else if (l.op === "del") removed++;
  }
  return { added, removed };
}

function isContext(l: DiffLine): boolean {
  return l.op === "same" && l.a !== null;
}

/**
 * Long runs of unchanged lines folded into `{skip}`: `context` lines are kept next to each
 * change; a run at the start or end keeps only the side facing a change. A skip always hides
 * at least two lines. Without any change the lines are returned as they are.
 */
export function collapse(lines: DiffLine[], context = 2): Shown[] {
  if (!lines.some((l) => l.op !== "same")) return lines.slice();
  const out: Shown[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!isContext(lines[i])) {
      out.push(lines[i]);
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && isContext(lines[j])) j++;
    const run = lines.slice(i, j);
    const head = i === 0 ? 0 : context;
    const tail = j === lines.length ? 0 : context;
    const hidden = run.length - head - tail;
    if (hidden >= 2) {
      out.push(...run.slice(0, head), { skip: hidden }, ...run.slice(run.length - tail));
    } else {
      out.push(...run);
    }
    i = j;
  }
  return out;
}
