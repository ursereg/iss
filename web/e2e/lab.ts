// A GitLab remote for the assignee specs. The fixture's remotes are all local, and a local issue has
// no assignees (assignees spec), so nothing there can be "me". `addLab` adds the remote `lab`
// (username e2e-me, a refused port: never contacted, nothing here syncs) with the project
// work/lab and four issues written as a sync writes them (file plus base snapshot, so nothing
// shows as not pushed); tool#1 also goes on the TODO under Now. `removeLab` puts everything back.
import fs from "node:fs";
import type { Page } from "@playwright/test";
import { expect, file, read, write, writeTodo } from "./helpers";

export const ME = "e2e-me";
export const LAB1 = "lab:group/tool#1"; // assigned to e2e-me and jdoe
export const LAB2 = "lab:group/tool#2"; // assigned to jdoe
export const LAB3 = "lab:group/tool#3"; // unassigned
export const LAB4 = "lab:group/tool#4"; // assigned to e2e-me

const URL = "http://127.0.0.1:1";
const REMOTE = `  lab:\n    url: "${URL}"\n    timeout: 1\n    username: ${ME}\n`;

interface LabIssue {
  iid: number;
  slug: string;
  title: string;
  column: string;
  assignees: string[];
}

const ISSUES: LabIssue[] = [
  { iid: 1, slug: "ship-the-widget", title: "Ship the widget", column: "doing", assignees: [ME, "jdoe"] },
  { iid: 2, slug: "review-the-docs", title: "Review the docs", column: "doing", assignees: ["jdoe"] },
  { iid: 3, slug: "pick-a-logo", title: "Pick a logo", column: "todo", assignees: [] },
  { iid: 4, slug: "fix-the-release-script", title: "Fix the release script", column: "todo", assignees: [ME] },
];

const updated = (i: LabIssue) => `2026-12-01T09:00:0${i.iid}.000Z`;
const url = (i: LabIssue) => `${URL}/group/tool/-/issues/${i.iid}`;

function issueFile(i: LabIssue): string {
  return [
    "---",
    `iid: ${i.iid}`,
    "repo: lab:group/tool",
    `title: ${i.title}`,
    `column: ${i.column}`,
    "closed: false",
    "tags: []",
    "priority: 0",
    "due: null",
    "estimate: null",
    `url: ${url(i)}`,
    "author: alice",
    ...(i.assignees.length ? [`assignees: [${i.assignees.join(", ")}]`] : []),
    `updated: '${updated(i)}'`,
    "---",
    "",
    "",
    "",
    "<!-- iss:comments (read-only, refreshed on sync) -->",
    "## Comments",
    "",
    "_none_",
    "",
    "<!-- iss:new-comment (write below this heading; posted on next sync) -->",
    "## New comment",
    "",
  ].join("\n");
}

function baseSnapshot(i: LabIssue): string {
  const rec = {
    closed: false,
    column: i.column,
    description: "",
    due: null,
    estimate: 0,
    meta: {
      assignees: i.assignees,
      author: "alice",
      iid: i.iid,
      labels_raw: [`status::${i.column}`],
      milestone: null,
      notes_count: 0,
      updated: updated(i),
      url: url(i),
    },
    notes: [],
    priority: 0,
    tags: [],
    title: i.title,
  };
  return JSON.stringify(rec, null, 1);
}

const TODO_LINE = "- [/] [tool#1](work/lab/tool/1-ship-the-widget.md) Ship the widget #doing";

let saved: { config: string; todo: string } | null = null;

async function addresses(page: Page): Promise<string[]> {
  const body = (await (await page.request.get("/api/issues")).json()) as { issues: { address: string }[] };
  return body.issues
    .map((s) => s.address)
    .filter((a) => a.startsWith("lab:"))
    .sort();
}

export async function addLab(page: Page): Promise<void> {
  const config = read("iss.yaml");
  const todo = read("TODO.md");
  expect(config).toMatch(/^remotes:\n/m);
  saved = { config, todo };
  for (const i of ISSUES) {
    write(`.sync/base/work/lab/tool/${i.iid}.json`, baseSnapshot(i));
    write(`work/lab/tool/${i.iid}-${i.slug}.md`, issueFile(i));
  }
  write("work/lab/project.yaml", "repos:\n  tool: lab:group/tool\n");
  write("iss.yaml", config.replace(/^remotes:\n/m, `remotes:\n${REMOTE}`));
  await expect.poll(() => addresses(page), { timeout: 10_000 }).toEqual([LAB1, LAB2, LAB3, LAB4]);
  await writeTodo(page, todo.replace("\n## Now\n\n", `\n## Now\n\n${TODO_LINE}\n`));
}

export async function removeLab(page: Page): Promise<void> {
  if (!saved) return;
  await writeTodo(page, saved.todo);
  write("iss.yaml", saved.config);
  fs.rmSync(file("work/lab"), { recursive: true, force: true });
  fs.rmSync(file(".sync/base/work/lab"), { recursive: true, force: true });
  saved = null;
  await expect.poll(() => addresses(page), { timeout: 10_000 }).toEqual([]);
}
