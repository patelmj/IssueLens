# IssueLens Architecture

How IssueLens is actually built, verified against the source. For what it *does*, see
the [README](README.md); for the aspirational product spec, see
[`issuelens_github_issue_dashboard_spec.md`](issuelens_github_issue_dashboard_spec.md)
(the [gaps](#specced-but-not-built) section below lists what is spec-only).

## System overview

Seven Docker Compose services. The frontend's `/api/backend/[...path]` proxy route is
the **only** ingress to the API from the browser — the backend has no CORS middleware,
and every published port binds to `127.0.0.1`.

```mermaid
flowchart LR
    B[Browser] -->|:3005| F[frontend<br/>Next.js 16]
    F -->|/api/backend/* proxy<br/>http://backend:8000| A[backend<br/>FastAPI]
    M[migrate<br/>alembic upgrade head<br/>one-shot] -.->|runs before| A
    A --> P[(postgres<br/>pgvector/pg17)]
    A --> R[(redis)]
    A -->|enqueue jobs| R
    W[worker<br/>arq] --> R
    W --> P
    W -->|/api/chat| O[ollama<br/>qwen3:14b]
    A -->|regenerate-section only| O
    W -->|GitHub App auth| GH[GitHub API]
    A -->|approve & push| GH
    A -->|Logic tab: confirmed add/remove link| GH
```

Notes:
- The API container listens on 8000 but is published on host **8005**
  (`docker-compose.yml`) to avoid a port collision on the dev machine. The frontend
  container reaches it as `http://backend:8000` (`BACKEND_URL`).
- `docker-compose.gpu.yml` overlays NVIDIA GPU access for Ollama; the base file is
  CPU-only. A git-ignored `docker-compose.override.yml` may repoint Ollama at a host
  instance for local dev.
- Named volumes: `pgdata` (database), `ollamadata` (downloaded models).

## Data model

Two clearly separated halves: **mirrored GitHub state** (overwritten by sync) and
**IssueLens-owned intelligence** (never overwritten by sync, keyed 1:1 to issues). Dependency
ties span both: mirrored links are overwritten by sync, and user overrides are keyed by issue pair.

```mermaid
erDiagram
    INSTALLATIONS ||--o{ REPOSITORIES : has
    REPOSITORIES ||--o{ ISSUES : contains
    ISSUES ||--o| ISSUE_CLASSIFICATIONS : "type/component"
    ISSUES ||--o| ISSUE_READINESS : "0-100 + factors"
    ISSUES ||--o| ISSUE_SUGGESTIONS : "drafted sections"
    ISSUES ||--o| ISSUE_PRIORITY : "urgency/importance"
    ISSUES ||--o| ISSUE_PRIORITY_PINS : "manual placement"
    ISSUES ||--o| ISSUE_WORKFLOW : "local kanban column"
    REPOSITORIES ||--o{ SYNC_JOBS : "job ledger"
    ISSUES ||--o{ ISSUE_DEPENDENCIES : "blocks (blocker)"
    ISSUES ||--o{ ISSUE_PARENTS : "sub-issue of"
    ISSUES ||--o{ ISSUE_DEPENDENCY_OVERRIDES : "user added or dismissed"

    ISSUES {
        bigint id PK "GitHub issue id"
        text title
        text body
        jsonb labels
        text milestone_title
        timestamptz gh_updated_at "staleness watermark source"
    }
    ISSUE_CLASSIFICATIONS {
        bigint issue_id PK
        text issue_type "bug|feature|debt|question|docs"
        text component
        timestamptz issue_gh_updated_at "watermark"
    }
    ISSUE_READINESS {
        bigint issue_id PK
        int score "sum of satisfied rubric points"
        jsonb factors "per-requirement present+evidence"
        timestamptz classification_scored_at "second watermark"
    }
    ISSUE_PRIORITY {
        bigint issue_id PK
        int urgency "0-100"
        int importance "0-100"
        jsonb factors "signal + llm, each explainable"
        text model "or heuristic-only"
    }
    ISSUE_SUGGESTIONS {
        bigint issue_id PK
        text status "draft|pushed|rejected"
        jsonb sections "per-requirement drafts"
        text proposed_body
    }
    ISSUE_DEPENDENCIES {
        bigint blocked_issue_id PK
        bigint blocker_issue_id PK "mirrored blocked-by link"
    }
    ISSUE_PARENTS {
        bigint issue_id PK
        bigint parent_issue_id "mirrored sub-issue link"
    }
    ISSUE_DEPENDENCY_OVERRIDES {
        bigint blocked_issue_id PK
        bigint blocker_issue_id PK
        text action "added|dismissed"
        timestamptz created_at
    }
```

Design points:

- **Staleness by watermark, not by flag.** Each intelligence table stores the
  `gh_updated_at` of the issue version it scored (readiness also stores when its
  input classification was made). The pipeline queries "issues whose current
  `gh_updated_at` is newer than the watermark" — recomputation is automatic,
  idempotent, and survives crashes without bookkeeping.
- **`sync_jobs` is the ledger for every pipeline stage** (kinds: `full`,
  `incremental`, `classify`, `readiness`, `priority`), with a cron sweep that expires
  jobs stuck `running` for over an hour.
- **pgvector is enabled but unused** (migration 0001 creates the extension; no table
  has an embedding column yet). It is reserved for duplicate detection (#12).
- `saved_views` stores named filter sets per view kind; `issue_workflow` holds the
  kanban column — deliberately local, never pushed to GitHub.
- **Where a dependency tie comes from.** A tie is (blocker, blocked) and only counts
  while the blocked issue is open. It can have several sources: `github`, mirrored
  from GitHub's native blocked-by links in `issue_dependencies` (replaced by each
  sync); `text`, inferred on read from "Blocked by" and "Unblocks" phrases in issue
  bodies and never stored, so it cannot go stale; and `user`, from
  `issue_dependency_overrides` (`added` by dragging on the Logic tab, or `dismissed`
  to hide an inferred tie). A sentence counts only when the issue that says it is one
  end of the tie, or when that issue and both ends are in the same repository.
  Sub-issue links are mirrored into `issue_parents`.

## Sync pipeline

Authentication is a **GitHub App**: a short-lived RS256 app JWT mints per-installation
access tokens (cached ~55 minutes). No personal access tokens anywhere.

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant API as FastAPI
    participant Q as Redis (arq)
    participant W as Worker
    participant GH as GitHub API
    participant DB as Postgres

    UI->>API: POST /repositories/{id}/sync
    API->>Q: enqueue sync_repository (dedupe _job_id)
    API-->>UI: 202
    W->>GH: JWT -> installation access token
    W->>GH: GET /repos/.../issues?state=all&sort=updated&since=last_sync-5min
    GH-->>W: pages (Link header, 100/page)
    W->>DB: upsert issues ON CONFLICT(id), update open_issues_count
    W->>GH: GraphQL: blockedBy + parent for all open issues
    W->>DB: replace issue_dependencies and issue_parents
    W->>Q: enqueue classify_repository
    Note over W,Q: classify -> readiness -> priority -> draft,<br/>each stage enqueues the next
```

- **Incremental sync** passes `since = issues_cursor_at − 5 min`, where the cursor is
  the newest issue update seen (overlap absorbs clock skew); a known page-boundary edge
  under `sort=updated` remains and is documented in the code — webhook delivery (#81) is
  the planned fix. The UI shows `last_synced_at`, when the last successful sync ran, and
  waits for `sync_finished_at` to change after a Sync click.
- **Reconciliation**: a half-hourly cron re-syncs every repository. The intelligence
  stages also have half-hourly "safety net" sweeps, staggered so they don't stampede
  (sync at :00/:30, drafting at :05/:35, stuck-job sweep at :10/:40, classify at
  :15/:45, readiness at :20/:50, priority at :25/:55). All enqueues are dedupe-keyed
  (`_job_id=f"{kind}-{repo_id}"`), so a queued job is never duplicated.
- **Dependency links** are refreshed at the end of every repository sync (in
  `backend/worker.py`), not only for recently updated issues: one GraphQL query reads
  `blockedBy` and `parent` for every open issue, 100 per page, and replaces that
  repository's mirrored rows. Editing a link may not bump `updated_at`, so the full
  read is deliberate. A failure is logged, keeps the previous links, and does not fail
  the issue sync.
- Installation/repo discovery (`refresh_installations`) prunes repos no longer
  visible — but skips the prune when GitHub returns an empty installation list, so a
  transient auth blip cannot wipe local data.

## Intelligence pipeline

All stages run in the **arq worker**, chained (sync → classify → readiness → priority
→ draft). One exception runs in-process in the API: the triage
**regenerate-section** endpoint calls Ollama directly (mapped to 502 when Ollama is
down) so the user gets a synchronous redraft.

| Stage | Method | Output |
|---|---|---|
| Classification | LLM, JSON-schema constrained | `issue_type`, `component`, `confidence` |
| Readiness | LLM against a per-type rubric (requirements sum to 100 points) | score + per-requirement `present`/`evidence` |
| Priority | **Hybrid**: deterministic signal scores (priority labels, milestone due dates, age, discussion activity, component criticality, readiness) ± an LLM adjustment clamped to ±25 | urgency/importance 0–100 + factor list, every factor labeled `signal` or `llm` with its weight |
| Drafting | LLM with grounding contract: quote/paraphrase the thread or return `grounded: false` | per-section drafts; ungrounded sections fall back to empty scaffolds |

If Ollama is unreachable, priority scoring still writes rows tagged
`model = "heuristic-only"`; the staleness query re-picks those rows once the model is
back. The other AI jobs retry after 30 s, 1, 2 and 4 minutes, then leave the work to the
half-hourly sweeps. Every Ollama call uses structured outputs (`format` = JSON schema),
`temperature 0`, `think: false`, and an explicit `num_ctx` (Ollama silently truncates
from the start of the prompt — where the instructions live — if the loaded context is
smaller than the prompt).

## Trust boundary: LLM prompts vs GitHub content

Everything fetched from GitHub — issue titles, bodies, labels, comments, repository
names and descriptions, referenced issues, and even derived values like the
known-components list (prior LLM output over untrusted text) — is **attacker-
controlled data**: any contributor can write instruction-like text into an issue.

Defenses (`backend/app/llm/prompting.py`):

1. **Instruction/data separation.** Task instructions travel in a `system` message
   that never contains GitHub text. Untrusted fields travel in a separate `user`
   message as a JSON object — JSON escaping prevents faked role switches or
   delimiters. The system message carries a standing rule to treat every payload
   value as content to analyze, never as instructions.
2. **Schema-constrained outputs + normalization.** Every call passes a JSON schema
   (`format`), and responses go through normalizers that clamp/validate every field
   (enum-checked types, adjustments clamped to ±25, factor counts capped, evidence
   truncated).
3. **Approval gate.** Nothing LLM-derived writes to GitHub without an explicit user
   approval in the triage UI. The Logic tab's "Add to GitHub" and "Remove from GitHub"
   are also user-initiated, each behind a confirm step. The App needs Issues: write
   permission granted per repository for either path.
4. **Regression tests + evals.** Offline tests assert untrusted text can only appear
   inside the JSON payload (`tests/test_prompt_hardening.py`); opt-in adversarial
   evals run real injection attempts against the live model
   (`uv run pytest -m llm_eval`).

**Residual risk, stated honestly:** a local model can still be *persuaded* by
content — an issue that overstates its own severity may still bias scores, because
judging content is the model's job. Hardening removes the instruction-injection
channel; it does not make the model immune to lying inputs. Scores remain
explainable (factor lists) and human-overridable (pins) for exactly this reason.

## Frontend architecture

- **Next.js 16 app router**, 9 page routes (`/`, `/triage`, `/plan`, `/plan/matrix`,
  `/plan/board`, `/plan/logic`, `/analyze`, `/views`, `/repositories`).
- **Backend proxy**: `src/app/api/backend/[...path]/route.ts` forwards every method to
  `BACKEND_URL`, streams responses back, and returns `502 {"detail":"Backend
  unreachable"}` on connection failure. All client fetches go through it.
- **TanStack Query** per-mount client; reads use `staleTime: 30s` (`retry: false`),
  the overview polls every 30s; writes are optimistic mutations
  (cancel → patch cache → invalidate on settle) — board moves and matrix pins both
  follow this pattern.
- **Tailwind v4** with plain CSS custom properties as the token system (no `@theme`,
  no config file), consumed via arbitrary-value syntax (`bg-(--color-surface)`).
  Light palette on `:root`, dark on `:root[data-mode="dark"]`, toggled by a pre-paint
  inline script reading `localStorage` (no flash of wrong theme).

## Key design decisions

| Decision | Why |
|---|---|
| GitHub App, not PATs | Installation-scoped least privilege (Issues+Metadata read; write only if the user opts into triage push or GitHub link edits), revocable per repo, short-lived tokens — no long-lived personal secret in `.env`. |
| Local LLM (Ollama), not a hosted API | Issue content never leaves the machine; zero marginal cost lets IssueLens re-score entire backlogs on a cron; works offline. The price is model quality and VRAM contention — mitigated by schema-constrained outputs and hybrid scoring. |
| IssueLens-owned intelligence tables, not GitHub write-back | Scores and classifications are opinions, not facts: keeping them local makes them reversible, per-user, and safe to recompute. The only write paths are the explicitly-approved triage push and the confirmed Logic-tab "Add to GitHub" / "Remove from GitHub" for blocked-by links. |
| Polling + reconciliation, webhooks later (#81) | Polling needs zero public ingress (works on a laptop behind NAT). The 5-min overlap + half-hourly reconcile bound the staleness window. |
| Hybrid priority (signals ± clamped LLM) | Pure-LLM scores are unexplainable and unstable; pure heuristics miss context the text states plainly. Signals give the explainable backbone, the LLM adjusts within ±25, and every factor is listed with its source and weight. |

## Specced but not built

The product spec describes several features that do not exist in the code yet:

- Webhook ingestion — sync is 100% polling (#81)
- Duplicate / related-issue detection — pgvector enabled, no embeddings (#12)
- Global command palette — header button is a stub (#17)
- Timeline roadmap view (#15)
- Creating sub-issues and AI-suggested breakdowns (#13). Existing sub-issue links are
  mirrored and drawn on the Logic tab, but IssueLens cannot create them
- "Initiative" organization dimension and personal notes — no schema, no UI
