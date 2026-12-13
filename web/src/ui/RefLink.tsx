// An issue's ref as a link (usability spec "Opening issues by mouse"): a click opens the issue as
// Enter does, Ctrl/Meta+click or a middle click opens it beside. It never reaches the row, so a
// click on the ref neither moves the cursor nor toggles the selection.
import { openAside, openView } from "../lib/layout";
import { layoutStore } from "../state/layoutStore";

export function RefLink(props: { address: string; text: string; color?: string; dim?: boolean; title?: string }) {
  const view = () => ({ kind: "issue" as const, address: props.address });
  return (
    <a
      class="ref"
      classList={{ dim: !!props.dim }}
      href={"/issue?address=" + encodeURIComponent(props.address)}
      title={props.title}
      style={props.color !== undefined ? { "--ref-color": props.color } : undefined}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.ctrlKey || e.metaKey) layoutStore.update((l) => openAside(l, view()));
        else layoutStore.update((l) => openView(l, view()));
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        layoutStore.update((l) => openAside(l, view()));
      }}
      onMouseDown={(e) => {
        // No autoscroll on a middle press.
        if (e.button === 1) e.preventDefault();
      }}
    >
      {props.text}
    </a>
  );
}
