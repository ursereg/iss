# Web app: decisions made during the build

Decisions the design (`docs/superpowers/specs/2026-12-10-web-app-design.md`) did not
settle, places where the result differs from it, and changed existing tests. Each with
its reason. Grouped by stage.

## General

- The design's header says "draft, waiting for approval"; the user's run instructions state
  it is approved. Treated as approved; the header line was left as written.
- The mockup HTML was not copied into the repository. The frontend is built from the
  design's tokens and ASCII layout (section 2.4, 2.9), which the user said is enough.
