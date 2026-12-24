# Dependency view (Logic tab): design

Implements roadmap issue #95. Modeled on the Logic view of the construction
scheduling demo.

## Why

IssueLens shows what matters (matrix) and what state work is in (board), but not
what has to happen first. The view answers "what can I start right now, and what
does it unlock?"

## #95 vs. #13

#95 is the detailed design of the graph. #13 also covers creating sub-issues and
AI-suggested breakdowns. This work builds #95; those parts of #13 stay separate.

## What was measured first (2026-12-23)

- GitHub's own "blocked by" links are used in two repositories (28 blocked issues
  in one, 1 in another) and unused in the rest. The App can read them.
- Issue text carries far more: 293 mentions such as `Blocked by: #1, #2` and
  `Unblocks: #27`. Text is therefore a first-class source.
- Lists often spell out indirect blockers too, so arrows implied by a longer path
  are hidden by default.
- Two issues in one repository name each other as blockers, so loops are real.

## Goals

- One graph per repository at `/plan/logic`, blockers on the left.
- Ready, waiting, finished and looping issues are distinguishable at a glance.
- The longest open chain is highlighted. Issues with no ties are listed separately.
- Every arrow can say where it came from.

## Non-goals

Durations and dates (#15), priority scoring (#40), kanban counts (#46), creating
sub-issues (#13). #40 and #46 should reuse `load_ties`.

## Decisions

| Topic | Decision |
|---|---|
| Direction | A tie is (blocker, blocked). Only ties whose blocked issue is open count. |
| Sources | `github` (mirrored), `text` (inferred on read), `user` (added in IssueLens). A tie can have several. |
| Storage | GitHub links and user edits have tables. Inferred ties are computed on read, so they never go stale. |
| Refresh | Every sync re-reads links for all open issues, because editing a link may not bump `updated_at`. A failure is logged, keeps the old links, and does not fail the issue sync. |
| Sub-issues | Shown as optional dotted lines. They do not make an issue "waiting" and do not count in the longest chain. |
| Editing | Dragging adds a local tie, from or to graph and listed issues alike. Ties that would form a loop are rejected. Removing an inferred tie dismisses it; dragging it again brings it back. |
| Writing to GitHub | Only from "Add to GitHub" or "Remove from GitHub", each with a confirm step. |
| Layout | Columns follow dependency order. Within them, items are ordered to reduce crossings, and an arrow that spans several columns runs in a lane between issues, never behind them. Long arrows from or to the same issue share a lane; only the unshared part of an arrow is clickable. |
| Unblocked issues | An open issue whose blockers are all finished has no visible arrow, so it is listed under "Unblocked" instead of taking up graph space. |
| Whose text counts | A sentence makes a tie when its author is one end of it, or when the author and both ends are in the same repository. Each inferred arrow names the issue it was read from. |
| Other repositories' issues | Only ties touching the viewed repository are loaded, so an open issue elsewhere is never called ready: it shows as "Open in owner/repo" unless the loaded ties block it or put it in a loop. With no arrow on screen it is left out, and the summary counts neither these nor pull requests. |
| Full view | The graph covers the window, zoomed with Fit width, Fit all or 100%. Escape cancels a drag, then closes the popover, then leaves. The Unblocked and Standalone lists are not shown; the summary says how many ready issues that hides. |
| Filters | Type and readiness chips dim graph nodes, so chains stay readable, and narrow the standalone list. Saved views use kind `logic`. |

## Approaches considered

1. **Hand-rolled SVG and layout (chosen).** Matches the construction view, adds no
   dependency, and the layout is small.
2. **React Flow.** Pan and zoom for free, but a new dependency.
3. **Mermaid.** Cheapest, but no drag-to-tie and little styling control.

## Known limits

- Text parsing can misread prose. The arrow is dashed, shows its sentence, and can
  be dismissed.
- Blockers in repositories IssueLens does not sync are not shown.
