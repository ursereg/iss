// "Not pushed yet" (design 2.5; stage 4 Decision 8): the fields that differ from the last sync,
// each with its old value and Revert; the description as +/− line counts with a diff. An issue not
// in GitLab yet is one line: every field differs and there is nothing to revert to. Values and
// diff lines are text nodes.
import { For, Match, Show, Switch, createSignal } from "solid-js";
import { stripRows } from "./description";
import type { Editor } from "./useEditor";

export function NotPushedStrip(props: { ed: Editor }) {
  const rows = () => {
    const issue = props.ed.issue();
    return issue ? stripRows(issue) : [];
  };
  const [diffOpen, setDiffOpen] = createSignal(false);

  const revert = (field: string) => (
    <button class="ctl" onClick={() => props.ed.revert(field)} disabled={props.ed.busy()}>
      Revert
    </button>
  );

  return (
    <Show when={rows().length > 0}>
      <div class="ed-unpushed pending" role="group" aria-label="not pushed">
        <For each={rows()}>
          {(r) => (
            <Switch>
              <Match when={r.kind === "new"}>
                <div class="row np-row">Not in GitLab yet: created on the next sync</div>
              </Match>
              <Match when={r.kind === "field" && r}>
                {(f) => (
                  <div class="row np-row" data-field={f().field}>
                    <span class="np-text">
                      {f().field}: <span class="dim">{f().old}</span> → {f().now}
                    </span>
                    {revert(f().field)}
                  </div>
                )}
              </Match>
              <Match when={r.kind === "description" && r}>
                {(d) => (
                  <>
                    <div class="row np-row" data-field="description">
                      <span class="np-text">
                        description: +{d().added} −{d().removed} lines
                      </span>
                      <button class="ctl" aria-expanded={diffOpen()} onClick={() => setDiffOpen((o) => !o)}>
                        Diff
                      </button>
                      {revert("description")}
                    </div>
                    <Show when={diffOpen()}>
                      <div class="np-diff mono">
                        <For each={d().lines}>
                          {(l) =>
                            "skip" in l ? (
                              <div class="dim">… {l.skip} lines</div>
                            ) : (
                              <div class={`np-${l.op}`}>
                                {l.op === "add" ? "+" : l.op === "del" ? "-" : " "}
                                {l.text}
                              </div>
                            )
                          }
                        </For>
                      </div>
                    </Show>
                  </>
                )}
              </Match>
            </Switch>
          )}
        </For>
      </div>
    </Show>
  );
}
