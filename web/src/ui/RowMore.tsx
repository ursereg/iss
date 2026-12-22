// The row's "⋯" button (usability spec "Row menu"): opens the row menu at its bottom-left. It sits
// right after the row's title, taking the title's room only, and shows only on the cursor row and
// the hovered row (rowMenu.css), so rows get no permanent button strip and no flag is covered.
import { tip } from "../lib/actions";

export function RowMore(props: { onOpen(x: number, y: number): void }) {
  return (
    <button
      type="button"
      class="row-more hit"
      aria-label="Row actions"
      title={tip("Actions", "rowMenu")}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        props.onOpen(r.left, r.bottom);
      }}
    >
      ⋯
    </button>
  );
}
