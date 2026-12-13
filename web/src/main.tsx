import "./styles/fonts";
import "./styles/tokens.css";
import "./styles/base.css";
import "./shell/shell.css";
import { QueryClientProvider, type QueryClient } from "@tanstack/solid-query";
import { RouterProvider } from "@tanstack/solid-router";
import { render } from "solid-js/web";
import { connectEvents, noteRenamed } from "./data/events";
import { onRenamed } from "./data/mutations";
import { createIssQueryClient } from "./data/queryClient";
import { renameAddresses } from "./lib/layout";
import { router, startUrlSync } from "./router";
import { StreamStatusContext } from "./shell/StatusLine";
import { installKeyboard } from "./shell/keyboard";
import { layoutStore } from "./state/layoutStore";
import { renameInSelections } from "./state/selectionStore";
import "./state/settingsStore";

const qc = createIssQueryClient();
const followRenames = (map: Record<string, string>) => {
  layoutStore.update((l) => renameAddresses(l, map));
  renameInSelections(map);
};
onRenamed((map) => {
  noteRenamed(qc, map);
  followRenames(map);
});
const events = connectEvents(qc, { renamed: followRenames });
installKeyboard();

const root = document.getElementById("app");
if (root) {
  render(
    () => (
      <QueryClientProvider client={qc as QueryClient}>
        <StreamStatusContext.Provider value={events.status}>
          <RouterProvider router={router} />
        </StreamStatusContext.Provider>
      </QueryClientProvider>
    ),
    root,
  );
  startUrlSync();
}
