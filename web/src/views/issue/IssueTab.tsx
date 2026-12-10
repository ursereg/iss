// The issue editor tab (design 2.5 Issue editor; stage 4 Decisions 3, 5, 23): fields, the
// not-pushed strip, description and comments (side by side from 1100 px tab width), read-only
// facts. Every change is written when the field is left; no Save button. The editor's state is
// kept per tab (editorStore) and follows the tab when the issue is renamed.
import { Show, onCleanup, onMount } from "solid-js";
import type { Tab } from "../../lib/layout";
import { closeTab } from "../../lib/layout";
import { registerCommands } from "../../state/commands";
import { pruneEditors } from "../../state/editorStore";
import { layoutStore } from "../../state/layoutStore";
import { CommentsPane } from "./CommentsPane";
import { DescriptionPane } from "./DescriptionPane";
import { EditorFields } from "./EditorFields";
import { IssueFacts } from "./IssueFacts";
import { NotPushedStrip } from "./NotPushedStrip";
import { useEditor } from "./useEditor";
import "./editor.css";

function focusField(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.focus();
  if (el instanceof HTMLInputElement) el.select();
}

export function IssueTab(props: { tab: Tab; focused: boolean }) {
  const ed = useEditor(() => props.tab);
  const id = ed.tabId;

  onMount(() => {
    pruneEditors(new Set(Object.keys(layoutStore.layout().tabs)));
    const prio = (p: number) => () => ed.issue() && ed.commit("priority", p);
    onCleanup(
      registerCommands(id, {
        editTitle: () => focusField(`title-${id}`),
        close: () => ed.issue() && ed.toggleClosed(),
        prio0: prio(0),
        prio1: prio(1),
        prio2: prio(2),
        prio3: prio(3),
        due: () => focusField(`due-${id}`),
        estimate: () => focusField(`est-${id}`),
        tags: () => focusField(`tags-${id}`),
        open: () => focusField(`desc-${id}`),
      }),
    );
  });

  return (
    <div class="view editor-view" data-tab-view={id}>
      <Show
        when={ed.issue()}
        fallback={
          <Show when={ed.gone()}>
            <div class="row">
              <span>This issue no longer exists</span>
              <button class="ctl" onClick={() => layoutStore.update((l) => closeTab(l, id))}>
                Close tab
              </button>
            </div>
          </Show>
        }
      >
        {(issue) => (
          <div class="editor" classList={{ closed: issue().closed }} data-address={ed.address()}>
            <EditorFields ed={ed} />
            <NotPushedStrip ed={ed} />
            <div class="ed-body">
              <DescriptionPane ed={ed} />
              <CommentsPane ed={ed} />
            </div>
            <IssueFacts issue={issue()} />
          </div>
        )}
      </Show>
    </div>
  );
}
