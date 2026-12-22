// One group's tab strip: click activates, × or middle-click closes, tabs drag between strips;
// after `+`, "split" splits the group's active tab aside (as Ctrl+\).
import { draggable, dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { createMemo, createSignal, For, onCleanup, onMount } from "solid-js";
import type { ConfigView } from "../api/types";
import { useConfig, useIssueMap } from "../data/queries";
import { tip } from "../lib/actions";
import { activateTab, closeTab, moveTab, splitAside } from "../lib/layout";
import { viewTitle } from "../lib/views";
import { dropTab } from "../state/selectionStore";
import { layoutStore } from "../state/layoutStore";
import { dragData, readDrag } from "./dnd";
import { ViewMenu } from "./ViewMenu";

const EMPTY_CONFIG: ConfigView = { error: null, ignore_synced: false, marks: {}, remotes: [], workspaces: [] };

export function closeTabById(id: string): void {
  layoutStore.update((l) => closeTab(l, id));
  dropTab(id);
}

function TabItem(props: { id: string; active: boolean; title: string; dropBefore: boolean }) {
  let el!: HTMLDivElement;
  onMount(() => {
    onCleanup(
      combine(
        draggable({
          element: el,
          getInitialData: () => dragData({ type: "tab", tabId: props.id }),
        }),
      ),
    );
  });
  return (
    <div
      ref={el}
      class="tab"
      classList={{ active: props.active, "drop-before": props.dropBefore }}
      data-tab-id={props.id}
      role="tab"
      aria-selected={props.active}
      title={props.title}
      onClick={() => layoutStore.update((l) => activateTab(l, props.id))}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault(); // no autoscroll
      }}
      onAuxClick={(e) => {
        if (e.button === 1) closeTabById(props.id);
      }}
    >
      <span class="tab-title">{props.title}</span>
      <button
        class="tab-close hit"
        title="Close"
        aria-label={`Close ${props.title}`}
        onClick={(e) => {
          e.stopPropagation();
          closeTabById(props.id);
        }}
      >
        ×
      </button>
    </div>
  );
}

export function TabStrip(props: { groupId: string; focused: boolean }) {
  const config = useConfig();
  const issueMap = useIssueMap();
  const group = createMemo(() => layoutStore.layout().groups.find((g) => g.id === props.groupId));
  const tabIds = createMemo(() => group()?.tabs ?? [], undefined, {
    equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]),
  });
  const title = (id: string) => {
    const t = layoutStore.layout().tabs[id];
    return t ? viewTitle(t.view, config.data ?? EMPTY_CONFIG, issueMap()) : "";
  };
  // Insertion index while a tab is dragged over the strip (index among the other tabs).
  const [insertAt, setInsertAt] = createSignal<{ index: number; dragged: string } | null>(null);

  let el!: HTMLDivElement;

  const indexAt = (x: number, dragged: string): number => {
    const tabs = Array.from(el.querySelectorAll<HTMLElement>(".tab")).filter((t) => t.dataset.tabId !== dragged);
    let i = 0;
    for (const t of tabs) {
      const r = t.getBoundingClientRect();
      if (x > r.left + r.width / 2) i++;
    }
    return i;
  };

  onMount(() => {
    onCleanup(
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) => readDrag(source)?.type === "tab",
        onDrag: ({ source, location }) => {
          const d = readDrag(source);
          if (d?.type === "tab") setInsertAt({ index: indexAt(location.current.input.clientX, d.tabId), dragged: d.tabId });
        },
        onDragLeave: () => setInsertAt(null),
        onDrop: ({ source, location }) => {
          setInsertAt(null);
          const d = readDrag(source);
          if (d?.type !== "tab") return;
          const index = indexAt(location.current.input.clientX, d.tabId);
          layoutStore.update((l) => {
            const gi = l.groups.findIndex((g) => g.id === props.groupId);
            return gi < 0 ? l : moveTab(l, d.tabId, gi, index);
          });
        },
      }),
    );
  });

  // The tab id the insertion bar is drawn before (null: at the end, or no drag).
  const dropBeforeId = () => {
    const ins = insertAt();
    if (!ins) return null;
    const others = tabIds().filter((t) => t !== ins.dragged);
    return others[ins.index] ?? null;
  };

  return (
    <div
      ref={el}
      class="tabstrip"
      classList={{ focused: props.focused, "drop-end": insertAt() !== null && dropBeforeId() === null }}
      role="tablist"
    >
      <For each={tabIds()}>
        {(id) => <TabItem id={id} active={group()?.active === id} title={title(id)} dropBefore={dropBeforeId() === id} />}
      </For>
      <ViewMenu groupId={props.groupId} />
      <button
        class="tab-add tab-split hit"
        title={tip("Split aside", "splitAside")}
        aria-label="Split aside"
        disabled={!group()?.active}
        onClick={() => {
          const id = group()?.active;
          if (id) layoutStore.update((l) => splitAside(l, id));
        }}
      >
        split
      </button>
    </div>
  );
}
