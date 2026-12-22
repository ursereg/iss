// Dock: Preview (design 2.5): what the focused tab's cursor is on. An issue: header, the quick
// fields (editable in place), not-pushed fields, the start of the description and the latest
// comment; Enter opens it as a tab. Nothing when the focused tab is an issue: it would only repeat
// it (the dock keeps its height, so nothing under the pointer moves as the focus does). A plain task: its parts, editable, and "Into a local issue…".
// `IssueContent` is shared with the issue tab (stage 3 shows it full width there).
// Issue text reaches innerHTML only through renderMarkdown (raw HTML off, safe links only).
import { useQueryClient } from "@tanstack/solid-query";
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on } from "solid-js";
import type { Comment, ConfigView, IssueSummary, RepoView, TodoLineView, TodoView } from "../api/types";
import { applyIssueField, applyTaskField, type QuickField } from "../data/actions";
import { todoTaskToIssue } from "../data/mutations";
import { notify } from "../data/notices";
import { qk, useConfig, useIssue, useIssueMap, useTodo } from "../data/queries";
import { focusedTab, openView } from "../lib/layout";
import { excerpt, renderMarkdown } from "../lib/markdown";
import { DescriptionHtml } from "../ui/DescriptionHtml";
import { findLine, lineRef, type LineRef } from "../lib/todo";
import { dashedIn, remoteColorVar, taskMarks, workspaceMarks } from "../lib/views";
import { layoutStore } from "../state/layoutStore";
import { cursor, cursorRef, setCursor } from "../state/selectionStore";
import { DueCell } from "../ui/quick/DueCell";
import { EstCell } from "../ui/quick/EstCell";
import { InlineEdit } from "../ui/quick/InlineEdit";
import { MarkCell } from "../ui/quick/MarkCell";
import { PriorityCell } from "../ui/quick/PriorityCell";
import { RepoPicker } from "../ui/quick/RepoPicker";
import { TagsCell } from "../ui/quick/TagsCell";
import "./preview.css";

type Target = { kind: "shown" } | { kind: "issue"; address: string } | { kind: "line"; tabId: string; ref: LineRef } | null;

function parseLineRef(c: string): LineRef | null {
  try {
    const r: unknown = JSON.parse(c.slice("line:".length));
    return typeof r === "object" && r !== null ? (r as LineRef) : null;
  } catch {
    return null;
  }
}

export function Preview() {
  const target = createMemo<Target>(() => {
    const tab = focusedTab(layoutStore.layout());
    if (!tab) return null;
    if (tab.view.kind === "issue") return { kind: "shown" };
    const c = cursor(tab.id);
    if (!c) return null;
    if (!c.startsWith("line:")) return { kind: "issue", address: c };
    const ref = parseLineRef(c);
    return ref ? { kind: "line", tabId: tab.id, ref } : null;
  });
  const issueAddress = () => {
    const t = target();
    return t?.kind === "issue" ? t.address : null;
  };
  const lineTarget = () => {
    const t = target();
    return t?.kind === "line" ? t : null;
  };

  return (
    <div class="preview">
      <Switch fallback={<Nothing />}>
        <Match when={target()?.kind === "shown"}>
          <div class="view-empty dim">The focused tab shows this issue in full.</div>
        </Match>
        <Match when={issueAddress()}>{(a) => <IssueContent address={a()} />}</Match>
        <Match when={lineTarget()}>{(t) => <TaskContent tabId={t().tabId} at={t().ref} />}</Match>
      </Switch>
    </div>
  );
}

function Nothing() {
  return <div class="view-empty dim">Select an issue or task to preview it.</div>;
}

/** An issue: header, quick fields, description and comments. `full` is the issue tab's variant. */
export function IssueContent(props: { address: string; full?: boolean }) {
  const qc = useQueryClient();
  const config = useConfig();
  const map = useIssueMap();
  const issue = useIssue(() => props.address);

  // The list (kept current by events) is the truth for the quick fields; the full issue adds text.
  const s = createMemo<IssueSummary | undefined>(() => map().get(props.address) ?? issue.data);
  // The full issue isn't patched by events: refetch it when the issue's revision moves on.
  createEffect(
    on(
      () => s()?.revision,
      (rev) => {
        if (rev && issue.data && issue.data.revision !== rev && !issue.isFetching) void issue.refetch();
      },
    ),
  );

  const comments = createMemo<Comment[]>(() => {
    const cs = [...(issue.data?.comments ?? [])];
    cs.sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
    return props.full ? cs : cs.slice(-1);
  });
  const description = () => {
    const d = issue.data?.description ?? "";
    return props.full ? d : excerpt(d);
  };
  // The excerpt drops leading blank lines: its line 0 is this line of the description.
  const offset = () => {
    const lead = props.full ? null : /^(\s*\n)+/.exec(issue.data?.description ?? "");
    return lead ? lead[0].split("\n").length - 1 : 0;
  };
  const cut = () => !props.full && excerpt(issue.data?.description ?? "") !== (issue.data?.description ?? "").trim();

  return (
    <Show
      when={config.data && s()}
      fallback={
        <div class="view-empty dim">
          {issue.isError ? `No issue ${props.address}.` : issue.isLoading || !config.data ? "" : "Select an issue or task to preview it."}
        </div>
      }
    >
      {(_) => {
        const cfg = () => config.data as ConfigView;
        const cur = () => s() as IssueSummary;
        const apply = (field: QuickField, value: string | number) => void applyIssueField(qc, cur(), field, value, cfg());
        const [titleEdit, setTitleEdit] = createSignal(false);
        return (
          <div class="pv-issue" classList={{ full: !!props.full }} data-address={cur().address}>
            <div class="row pv-head">
              <MarkCell
                mark={cur().mark}
                marks={workspaceMarks(cfg(), cur().workspace)}
                column={cur().column}
                dashed={dashedIn(cfg(), cur().workspace, cur().column)}
                onPick={(m) => apply("column", m.label)}
              />
              <span class="ref" style={{ "--ref-color": remoteColorVar(cur().remote, cfg()) }}>
                {cur().short_ref}
              </span>
              <InlineEdit
                value={cur().title}
                editing={titleEdit()}
                grow
                class="pv-title"
                textClass={cur().closed ? "struck" : ""}
                onStart={() => setTitleEdit(true)}
                onCommit={(v) => {
                  setTitleEdit(false);
                  apply("title", v);
                }}
                onCancel={() => setTitleEdit(false)}
              />
            </div>
            <div class="row pv-meta dim">
              <span>{cur().column}</span>
              <span classList={{ "pv-closed": cur().closed }}>{cur().closed ? "closed" : "open"}</span>
              <span>{cur().remote}</span>
              <Show when={cur().url}>
                {(u) => (
                  <a href={u()} target="_blank" rel="noopener noreferrer">
                    GitLab
                  </a>
                )}
              </Show>
              <span class="mono pv-path" title={cur().path}>
                {cur().path}
              </span>
            </div>
            <div class="row pv-fields">
              <span class="dim">priority</span>
              <PriorityCell value={cur().priority} onPick={(p) => apply("priority", p)} />
              <span class="dim">due</span>
              <DueCell value={cur().due} onCommit={(v) => apply("due", v)} />
              <span class="dim">est</span>
              <EstCell value={cur().estimate_text} onCommit={(v) => apply("estimate", v)} />
              <span class="dim">tags</span>
              <TagsCell tags={cur().tags} repo={cur().repo} onCommit={(v) => apply("tags", v)} />
              <Show when={cur().on_todo}>
                <span class="dim">on the TODO{cur().todo_heading ? ` under ${cur().todo_heading}` : ""}</span>
              </Show>
            </div>
            <Show when={cur().unpushed.length > 0 || cur().conflict}>
              <div class="row">
                <Show when={cur().unpushed.length > 0}>
                  <span class="prio">not pushed: {cur().unpushed.join(", ")}</span>
                </Show>
                <Show when={cur().conflict}>
                  <span class="pv-conflict">conflict</span>
                </Show>
              </div>
            </Show>
            <Show when={description().trim() !== ""}>
              <DescriptionHtml class="pv-desc" classList={{ cut: cut() }} src={description()} offset={offset()} issue={issue.data} />
            </Show>
            <Show when={issue.data && description().trim() === ""}>
              <div class="row dim">No description.</div>
            </Show>
            <For each={comments()}>
              {(c) => (
                <div class="pv-comment">
                  <div class="row dim">
                    <span class="pv-author">{c.author}</span>
                    <span>{c.created.replace("T", " ").slice(0, 16)}</span>
                    <Show when={!props.full && cur().comment_count > 1}>
                      <span>· {cur().comment_count} comments</span>
                    </Show>
                  </div>
                  <div class="pv-md" innerHTML={renderMarkdown(c.body)} />
                </div>
              )}
            </For>
            <Show when={!props.full}>
              <div class="row dim">
                <button class="pv-open" onClick={() => layoutStore.update((l) => openView(l, { kind: "issue", address: cur().address }))}>
                  Enter
                </button>
                opens it as a tab
              </div>
            </Show>
          </div>
        );
      }}
    </Show>
  );
}

/** Repos a task can become a local issue in, from every workspace (each once). */
function localRepos(config: ConfigView): RepoView[] {
  const out = new Map<string, RepoView>();
  for (const w of config.workspaces) for (const p of w.projects) for (const r of p.repos) if (r.local) out.set(r.key, r);
  return [...out.values()];
}

/** Marks a task line can carry: those of the config, labelled by the columns they set. */
function TaskContent(props: { tabId: string; at: LineRef }) {
  const qc = useQueryClient();
  const config = useConfig();
  const todo = useTodo();
  const line = createMemo<TodoLineView | null>(() => {
    const lines = todo.data?.lines;
    if (!lines) return null;
    const i = findLine(lines, props.at);
    return i === null ? null : lines[i];
  });

  return (
    <Show when={config.data && todo.data && line()?.kind === "task" ? line() : null} fallback={<Nothing />}>
      {(l) => {
        const cfg = () => config.data as ConfigView;
        const t = () => todo.data as TodoView;
        const [titleEdit, setTitleEdit] = createSignal(false);
        const [picking, setPicking] = createSignal(false);
        const repos = createMemo(() => localRepos(cfg()));

        // The cursor names a task line by its text, which an edit changes: follow the line by index.
        const follow = (next: TodoView | undefined, index: number) => {
          const nl = next?.lines[index];
          if (nl) setCursor(props.tabId, cursorRef(lineRef(nl)));
        };
        const apply = async (field: QuickField, value: string | number) => {
          const index = l().index;
          if (await applyTaskField(qc, l(), t().revision, field, value)) follow(qc.getQueryData<TodoView>(qk.todo), index);
        };
        const intoIssue = async (repo: string) => {
          setPicking(false);
          const index = l().index;
          const r = await todoTaskToIssue(qc, { line: index, repo, revision: t().revision });
          if (r.ok) follow(r.value.todo, index);
        };

        return (
          <div class="pv-task">
            <div class="row pv-head">
              <MarkCell mark={l().mark ?? " "} marks={taskMarks(cfg())} onPick={(m) => void apply("mark", m.mark)} />
              <span class="dim">task</span>
              <InlineEdit
                value={l().title ?? l().text}
                editing={titleEdit()}
                grow
                class="pv-title"
                textClass={l().struck ? "struck" : ""}
                onStart={() => setTitleEdit(true)}
                onCommit={(v) => {
                  setTitleEdit(false);
                  void apply("title", v);
                }}
                onCancel={() => setTitleEdit(false)}
              />
            </div>
            <div class="row pv-fields">
              <span class="dim">priority</span>
              <PriorityCell value={l().priority ?? 0} onPick={(p) => void apply("priority", p)} />
              <span class="dim">due</span>
              <DueCell value={l().due ?? null} onCommit={(v) => void apply("due", v)} />
              <span class="dim">est</span>
              <EstCell value={l().est ?? null} onCommit={(v) => void apply("estimate", v)} />
              <span class="dim">tags</span>
              <TagsCell tags={l().tags ?? []} onCommit={(v) => void apply("tags", v)} />
            </div>
            <div class="row">
              <span class="pv-anchor">
                <button
                  class="ctl"
                  disabled={repos().length === 0}
                  title={repos().length === 0 ? "No local repo in the config" : "Make this task a local issue (i)"}
                  onClick={() => (repos().length ? setPicking(true) : notify("No local repo to make an issue in"))}
                >
                  Into a local issue…
                </button>
                <RepoPicker repos={repos()} open={picking()} onPick={(k) => void intoIssue(k)} onClose={() => setPicking(false)} />
              </span>
            </div>
          </div>
        );
      }}
    </Show>
  );
}
