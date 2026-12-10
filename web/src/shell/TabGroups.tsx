// Tab groups side by side (design 2.4): at most three, 4 px draggable borders between them.
// A group's body edges (15 %) take a dragged tab to split it off to that side.
import { dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { focusGroup, MIN_SIZE, setSizes, splitTo } from "../lib/layout";
import { layoutStore } from "../state/layoutStore";
import { viewComponent } from "../views/registry";
import { readDrag } from "./dnd";
import { Splitter } from "./Splitter";
import { TabStrip } from "./TabStrip";

const EDGE = 0.15;

function GroupBody(props: { groupId: string; index: number; focused: boolean }) {
  const group = createMemo(() => layoutStore.layout().groups.find((g) => g.id === props.groupId));
  const activeId = createMemo(() => group()?.active ?? null);
  const [edge, setEdge] = createSignal<"left" | "right" | null>(null);
  let el!: HTMLDivElement;

  const sideAt = (x: number): "left" | "right" | null => {
    const r = el.getBoundingClientRect();
    if (x < r.left + r.width * EDGE) return "left";
    if (x > r.right - r.width * EDGE) return "right";
    return null;
  };

  onMount(() => {
    onCleanup(
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) => readDrag(source)?.type === "tab",
        onDrag: ({ location }) => setEdge(sideAt(location.current.input.clientX)),
        onDragLeave: () => setEdge(null),
        onDrop: ({ source, location }) => {
          setEdge(null);
          const d = readDrag(source);
          const side = sideAt(location.current.input.clientX);
          if (d?.type !== "tab" || !side) return;
          layoutStore.update((l) => {
            const gi = l.groups.findIndex((g) => g.id === props.groupId);
            return gi < 0 ? l : splitTo(l, d.tabId, gi, side);
          });
        },
      }),
    );
  });

  return (
    <div ref={el} class="group-body">
      <Show when={activeId()} keyed>
        {(id) => {
          // A memo: the view sees a new tab only when that tab changes. Read straight from the
          // layout, every layout change (a group focused by the first click in it, a resize)
          // re-ran the view's memos; the board rebuilt its rows from the fresh arrays, so the row
          // under the pointer was replaced between pointerdown and click and the click was lost.
          const tab = createMemo(() => layoutStore.layout().tabs[id]);
          const kind = createMemo(() => tab()?.view.kind);
          const component = createMemo(() => {
            const t = tab();
            return kind() && t ? viewComponent(t.view) : undefined;
          });
          return (
            <Show when={component()}>
              {(c) => <Dynamic component={c()} tab={tab()} focused={props.focused} />}
            </Show>
          );
        }}
      </Show>
      <Show when={edge()}>{(side) => <div class={`split-bar ${side()}`} />}</Show>
    </div>
  );
}

export function TabGroups() {
  const layout = layoutStore.layout;
  const ids = createMemo(() => layout().groups.map((g) => g.id), undefined, {
    equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]),
  });
  let el!: HTMLDivElement;
  let startSizes: number[] = [];

  const resize = (i: number, dx: number) => {
    const width = el.getBoundingClientRect().width;
    if (width <= 0) return;
    const sizes = startSizes.slice();
    const pair = sizes[i - 1] + sizes[i];
    const left = Math.min(pair - MIN_SIZE, Math.max(MIN_SIZE, sizes[i - 1] + dx / width));
    sizes[i - 1] = left;
    sizes[i] = pair - left;
    layoutStore.update((l) => setSizes(l, sizes));
  };

  return (
    <div ref={el} class="groups">
      <For each={ids()}>
        {(gid, i) => {
          const focused = () => layout().focus === i();
          return (
            <>
              <Show when={i() > 0}>
                <Splitter
                  dir="v"
                  label="Resize tab groups"
                  onStart={() => (startSizes = layout().sizes.slice())}
                  onMove={(dx) => resize(i(), dx)}
                />
              </Show>
              <div
                class="group"
                classList={{ focused: focused() }}
                style={{ flex: `${layout().sizes[i()] ?? 1} 1 0px` }}
                onPointerDown={() => layoutStore.update((l) => focusGroup(l, i()))}
              >
                <TabStrip groupId={gid} focused={focused()} />
                <GroupBody groupId={gid} index={i()} focused={focused()} />
              </div>
            </>
          );
        }}
      </For>
    </div>
  );
}
