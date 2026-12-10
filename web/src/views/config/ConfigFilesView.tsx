// Config files, read-only (design Non-goals; stage 4 Decision 20): iss.yaml, each workspace.yaml
// and its project.yaml files as the server serves them, `token:` values already redacted there.
// No editing control; a `config` event refetches the list (data/events.ts).
import { For, Match, Switch } from "solid-js";
import { notify } from "../../data/notices";
import { useConfigFiles } from "../../data/queries";
import type { Tab } from "../../lib/layout";
import "./config.css";

function copyPath(path: string): void {
  navigator.clipboard
    .writeText(path)
    .then(() => notify(`Copied ${path}.`))
    .catch(() => notify("Couldn't copy; select the path instead.", "error"));
}

export function ConfigFilesView(props: { tab: Tab; focused: boolean }) {
  const files = useConfigFiles();
  return (
    <div class="view config-view" data-tab-view={props.tab.id}>
      <div class="view-head">
        <span class="view-title">config files</span>
        <span class="dim">Read-only here; edit them in your editor (the YAML schema helps).</span>
      </div>
      <div class="view-body">
        <Switch>
          <Match when={files.isError}>
            <div class="view-empty dim">{files.error?.message ?? "The config files could not be read"}</div>
          </Match>
          <Match when={files.data?.length === 0}>
            <div class="view-empty dim">No config files.</div>
          </Match>
          <Match when={files.data}>
            {(list) => (
              <For each={list()}>
                {(f) => (
                  <section class="config-file">
                    <div class="config-file-head">
                      <span class="config-path mono">{f.path}</span>
                      <button class="ctl" title="Copy the path" onClick={() => copyPath(f.path)}>
                        Copy
                      </button>
                    </div>
                    <pre class="mono">{f.text}</pre>
                  </section>
                )}
              </For>
            )}
          </Match>
        </Switch>
      </div>
    </div>
  );
}
