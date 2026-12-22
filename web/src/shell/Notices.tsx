// The notice slot at the right of the top bar: the latest notice, errors coloured, with its action
// (Undo) when it has one. It takes the bar's free space, so nothing beside it moves.
import { createMemo, Show } from "solid-js";
import { notices } from "../data/notices";

export function Notices() {
  const notice = createMemo(() => notices().at(-1) ?? null);
  return (
    <span class="notices" classList={{ on: notice() !== null }} role="status">
      <Show when={notice()}>
        {(n) => (
          <span class="notice" classList={{ error: n().kind === "error" }}>
            <span class="notice-text" title={n().text}>
              {n().text}
            </span>
            <Show when={n().action}>
              {(a) => (
                <button class="ctl" title="Undo this change" onClick={() => a().run()}>
                  {a().label}
                </button>
              )}
            </Show>
          </span>
        )}
      </Show>
    </span>
  );
}
