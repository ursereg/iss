// A 4 px draggable border. Reports the pointer's movement since the drag began.
import { createSignal } from "solid-js";

export function Splitter(props: {
  dir: "v" | "h"; // v: a vertical bar between groups (drags x); h: a horizontal bar (drags y)
  onStart: () => void;
  onMove: (delta: number) => void;
  label?: string;
}) {
  const [dragging, setDragging] = createSignal(false);
  let start = 0;

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    start = props.dir === "v" ? e.clientX : e.clientY;
    setDragging(true);
    props.onStart();
  };
  const move = (e: PointerEvent) => {
    if (!dragging()) return;
    props.onMove((props.dir === "v" ? e.clientX : e.clientY) - start);
  };
  const up = (e: PointerEvent) => {
    if (!dragging()) return;
    setDragging(false);
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
  };

  return (
    <div
      class={`grab ${props.dir}`}
      classList={{ dragging: dragging() }}
      role="separator"
      aria-orientation={props.dir === "v" ? "vertical" : "horizontal"}
      aria-label={props.label}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
  );
}
