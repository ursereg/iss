// Builds a throwaway issues folder (local remotes only, made-up issues) and runs
// `iss serve` in it for the browser test. No network: local remotes never reach GitLab.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const PORT = process.env.E2E_PORT ?? "8798";

function issCommand() {
  if (process.env.ISS) return [process.env.ISS];
  const venv = path.join(repoRoot, ".venv", "bin", "iss");
  if (fs.existsSync(venv)) return [venv];
  return ["uv", "run", "--offline", "--project", repoRoot, "iss"];
}
const ISS = issCommand();

// The previous run's folder (on this port) is left for a look after a failure; it goes when the next run starts.
const rootFile = path.join(here, `.root-${PORT}`); // per port: parallel runs on other ports keep their own folders
if (fs.existsSync(rootFile)) {
  const old = fs.readFileSync(rootFile, "utf8").trim();
  if (path.basename(old).startsWith("iss-e2e-")) fs.rmSync(old, { recursive: true, force: true });
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iss-e2e-"));
fs.writeFileSync(rootFile, dir);

// Starting iss takes over a second and the fixture needs some 45 commands: one Python runs them all
// (`flush`) when the one iss runs in is known, or Playwright's wait for the server would run out.
const venvPython = path.join(path.dirname(ISS[0]), "python");
const python = path.isAbsolute(ISS[0]) && fs.existsSync(venvPython) ? venvPython : null;
const RUN_ALL = "import json, sys\nfrom iss.cli import main\nfor a in json.load(sys.stdin):\n    if main(a): sys.exit(f'iss {a} failed')";
let queued = [];
function iss(...args) {
  queued.push(args);
}
/** Runs the queued commands, in order. */
function flush() {
  const run = (cmd, args, input) => execFileSync(cmd, args, { cwd: dir, input, stdio: ["pipe", "ignore", "inherit"] });
  if (python) run(python, ["-c", RUN_ALL], JSON.stringify(queued));
  else for (const args of queued) run(ISS[0], [...ISS.slice(1), ...args], "");
  queued = [];
}
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

iss("init", dir);
flush();
write("iss.yaml", "remotes:\n  me:\n    local: true\n  side:\n    local: true\n");
write("work/example/project.yaml", "repos:\n  api: me:api\n  web: side:web\n");
write("home/workspace.yaml", fs.readFileSync(path.join(dir, "work/workspace.yaml"), "utf8"));
write("home/misc/project.yaml", "repos:\n  mgmt: me:mgmt\n");

// The issues the spec names (their numbers matter).
iss("new", "work/example/api", "Fix login timeout #doing #backend !! [2026-12-15] est:3h");
iss("new", "work/example/api", "Export CSV #todo");
iss("new", "work/example/api", "Old thing #done");
iss("new", "work/example/web", "Navbar overflow #todo !");
iss("new", "home/misc/mgmt", "Plan offsite #doing !!!", "-b", "Long pasted instruction");

// Filler, so density shows in the screenshots: never on the TODO, never #backend.
const filler = [
  ["api", "Rate limit the token endpoint #backlog #security !!"],
  ["api", "Paginate the audit log #todo est:5h"],
  ["api", "Drop the legacy v1 routes #backlog"],
  ["api", "Retry webhooks with backoff #doing ! [2026-12-18]"],
  ["api", "Healthcheck reports DB lag #on_hold #ops"],
  ["api", "Upgrade ORM to 3.x #backlog !!! est:2d"],
  ["api", "Cache user permissions #todo #perf"],
  ["api", "Fix flaky invoice test #doing #ci"],
  ["api", "Document error codes #backlog #docs"],
  ["api", "Remove unused feature flags #done"],
  ["api", "Timezone bug in reports #todo !! [2026-12-12]"],
  ["api", "Bulk import endpoint #backlog est:1d"],
  ["api", "Structured logging #on_hold"],
  ["api", "Rotate signing keys #todo #security ! [2027-01-05]"],
  ["api", "Slow query on /orders #doing #perf !!"],
  ["api", "Metrics for queue depth #done #ops"],
  ["api", "Validate upload size #backlog"],
  ["web", "Dark mode for settings page #backlog #ui"],
  ["web", "Keyboard shortcuts help #todo #ui !"],
  ["web", "Table header sticks under navbar #doing #ui !!"],
  ["web", "Lazy-load charts #backlog #perf"],
  ["web", "Form errors not announced #todo #a11y !!!"],
  ["web", "Bump bundler #done"],
  ["web", "Empty state for search #backlog"],
  ["web", "Date picker locale #on_hold [2026-12-30]"],
  ["web", "Remove jQuery from admin #backlog est:3d"],
  ["web", "Focus ring contrast #todo #a11y"],
  ["web", "CSV preview truncates rows #doing"],
  ["web", "Favicon for staging #done"],
  ["web", "Toast stacks off screen #backlog #ui !"],
];
for (const [repo, title] of filler) iss("new", `work/example/${repo}`, title);
iss("new", "home/misc/mgmt", "Renew domain #todo !! [2026-12-20]");
iss("new", "home/misc/mgmt", "Book dentist #backlog");
iss("new", "home/misc/mgmt", "Sort tax papers #doing est:2h");
iss("new", "home/misc/mgmt", "Fix bike brakes #on_hold");

flush();

// The TODO: the spec's two headings first, then more headings with plain tasks.
// Issue lines must match the issues' current fields, or `iss board` reads a list edit.
const todo = path.join(dir, "TODO.md");
const before = fs.existsSync(todo) ? fs.readFileSync(todo, "utf8") : "";
fs.writeFileSync(
  todo,
  before +
    `
## Now

- [/] [api#1](work/example/api/1-fix-login-timeout.md) Fix login timeout #doing #backend !! [2026-12-15] est:3h
- [ ] call bob about budget #phone !

## Later

- [/] [mgmt#1](home/misc/mgmt/1-plan-offsite.md) Plan offsite #doing !!!

## Waiting

- [h] reply from legal about the contract
- [ ] pick up parcel #errand

## Someday

- [ ] learn to sharpen knives
- [ ] read the SRE book #reading
`,
);
iss("board");
flush();

const child = spawn(ISS[0], [...ISS.slice(1), "serve", "--port", PORT], { cwd: dir, stdio: "inherit" });
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    child.kill(sig);
  });
}
child.on("exit", (code) => process.exit(code ?? 0));
