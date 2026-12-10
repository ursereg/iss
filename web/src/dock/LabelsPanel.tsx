// Dock: Labels (design 2.5): what `iss labels` reports, and a `--create-group` button per GitLab
// remote. The check calls every GitLab server, so it runs only when asked (stage 4 Decision 16).
// The create-group confirm is inline (Decision 7). Report text is rendered as text nodes.
import { createSignal, For, Show } from "solid-js";
import { getLabels } from "../api/client";
import type { LabelsView } from "../api/types";
import { createGroupLabels } from "../data/mutations";
import { useConfig } from "../data/queries";
import { extraReport, gitlabRemotes } from "./labels";

const row = { display: "flex", "align-items": "center", gap: "6px", height: "var(--row)", padding: "0 6px" };
const nowrap = { "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis", "min-width": "0" };
const warn = { color: "var(--warn)" };

export function LabelsPanel() {
  const config = useConfig();
  const [result, setResult] = createSignal<LabelsView | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [confirm, setConfirm] = createSignal<string | null>(null);

  const remotes = () => gitlabRemotes(config.data);

  const check = async () => {
    if (busy()) return;
    setBusy(true);
    setConfirm(null);
    try {
      setResult(await getLabels({}));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const create = async (remote: string) => {
    if (busy()) return;
    setConfirm(null);
    setBusy(true);
    const r = await createGroupLabels(remote);
    setBusy(false);
    if (r.ok) {
      setResult(r.value);
      setError(null);
    } else setError(r.error.message);
  };

  return (
    <div class="labels-panel" style={{ height: "100%", overflow: "auto" }}>
      <div style={{ ...row, "border-bottom": "var(--line-w) solid var(--line)", "white-space": "nowrap" }}>
        <button
          class="ctl"
          disabled={busy()}
          title="Ask every GitLab server which column and priority labels each repo lacks"
          onClick={() => void check()}
        >
          Check labels
        </button>
        <For each={remotes()}>
          {(name) => (
            <button
              class="ctl"
              disabled={busy()}
              title={`iss labels --create-group on ${name}`}
              onClick={() => setConfirm(name)}
            >
              Create missing as group labels on {name}
            </button>
          )}
        </For>
        <Show when={busy()}>
          <span class="dim">asking GitLab…</span>
        </Show>
      </div>

      <Show when={confirm()}>
        {(name) => (
          <div class="lb-confirm pending" role="group" aria-label="Confirm" style={row}>
            <span style={nowrap}>Create the missing labels as group labels on {name()}?</span>
            <button class="ctl" onClick={() => void create(name())}>
              Create
            </button>
            <button class="ctl" onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </div>
        )}
      </Show>

      <Show when={config.data && remotes().length === 0}>
        <div class="lb-local dim" style={row}>
          Only local remotes: tags are free there, nothing to check.
        </div>
      </Show>

      <Show when={error()}>
        {(msg) => (
          <div class="lb-error" role="alert" style={{ ...row, ...warn }}>
            <span style={nowrap}>{msg()}</span>
          </div>
        )}
      </Show>

      <Show when={result()}>
        {(v) => (
          <div class="lb-result" aria-label="Labels report">
            <Show
              when={v().repos.length > 0 || extraReport(v()).length > 0}
              fallback={
                <div class="lb-empty dim" style={row}>
                  No GitLab repo lacks a label
                </div>
              }
            >
              <For each={v().repos}>
                {(r) => (
                  <div class="lb-repo">
                    <div style={row}>
                      <span>{r.repo}</span>
                      <Show when={!r.missing.length && !r.project_only.length && !r.created.length}>
                        <span class="dim">all labels present</span>
                      </Show>
                    </div>
                    <Show when={r.missing.length}>
                      <div class="lb-missing" style={{ ...row, ...warn, "padding-left": "18px" }}>
                        <span class="dim">missing</span>
                        <span style={nowrap}>{r.missing.join(", ")}</span>
                      </div>
                    </Show>
                    <Show when={r.project_only.length}>
                      <div class="lb-project-only" style={{ ...row, "padding-left": "18px" }}>
                        <span class="dim">project-level only</span>
                        <span style={nowrap}>{r.project_only.join(", ")}</span>
                      </div>
                    </Show>
                    <Show when={r.created.length}>
                      <div class="lb-created" style={{ ...row, "padding-left": "18px" }}>
                        <span class="dim">created</span>
                        <span style={nowrap}>{r.created.join(", ")}</span>
                      </div>
                    </Show>
                  </div>
                )}
              </For>
              <For each={extraReport(v())}>
                {(e) => (
                  <div class="lb-entry" style={{ ...row, ...(e.msg.startsWith("✗") ? warn : {}) }}>
                    <span class="dim">{e.where || "general"}</span>
                    <span style={nowrap}>{e.msg}</span>
                  </div>
                )}
              </For>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
