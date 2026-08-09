# README + ARCHITECTURE.md (#77) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the terse quickstart README with a real one (problem-first, feature tour with screenshots, setup, dev loop, testing) and add a source-verified ARCHITECTURE.md with Mermaid diagrams.

**Architecture:** Docs-only branch. Task 1 captures four PNGs from the live app via Playwright CLI (throwaway script, only the PNGs are committed). Tasks 2–3 write the two documents — their full content is IN THIS PLAN; the implementer transcribes, fills the two measured values marked ⟦VERIFY⟧ by checking the named source file, and commits.

**Tech Stack:** Markdown + Mermaid (GitHub-rendered), Playwright CLI for captures.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-08-08-readme-architecture-design.md`.
- All diagrams MUST be ```mermaid fenced blocks (CLAUDE.md rule).
- Docs must reflect the code as it is on THIS branch (post-#87 prompt hardening). Anything specced-but-unbuilt is labeled as such.
- Screenshots must contain only IssueLens-repo demo data (repo is going public; no private-repo content in PNGs).
- No code changes. No new dependencies. Throwaway capture scripts stay uncommitted.
- Commit messages: no AI-attribution/Co-Authored-By lines.
- Keep the existing README badges, license section, and GitHub App instructions (they are correct and load-bearing) — fold, don't discard.

---

### Task 1: Capture four app screenshots

**Files:**
- Create: `docs/images/overview.png`, `docs/images/triage.png`, `docs/images/matrix.png`, `docs/images/board.png`
- Throwaway (do NOT commit): `frontend/e2e/capture-docs.spec.ts`

**Interfaces:**
- Produces: the four PNG paths above, referenced verbatim by Task 2's README content.

- [ ] **Step 1: Preconditions**

From repo root: `docker compose up -d postgres redis backend worker frontend`, wait for `curl -s http://localhost:8005/healthz` → `{"status":"ok","database":"ok"}` and `curl -s -o /dev/null -w '%{http_code}' http://localhost:3005/` → `200` (the frontend container can take ~30s to compile; retry a few times). Then verify demo data exists: `curl -s "http://localhost:8005/repositories"` must list the IssueLens repo with issues synced (`open_issues_count` > 0). If the repo is missing or empty, STOP and report BLOCKED — the controller decides whether to sync (needs the GitHub App .env) rather than you improvising.

- [ ] **Step 2: Write the throwaway capture spec**

Create `frontend/e2e/capture-docs.spec.ts`:

```ts
import { test } from "@playwright/test";

const shots: Array<{ path: string; out: string; readySelector: string }> = [
  { path: "/", out: "../docs/images/overview.png", readySelector: "main" },
  { path: "/triage", out: "../docs/images/triage.png", readySelector: "main" },
  { path: "/plan/matrix", out: "../docs/images/matrix.png", readySelector: "main" },
  { path: "/plan/board", out: "../docs/images/board.png", readySelector: "main" },
];

test.describe("docs captures", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  for (const shot of shots) {
    test(`capture ${shot.path}`, async ({ page }) => {
      await page.goto(shot.path);
      await page.waitForSelector(shot.readySelector);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1500); // let entrance animations settle
      await page.screenshot({ path: shot.out, fullPage: false });
    });
  }
});
```

Before running, replace each `readySelector` with a data-loaded selector you confirm exists on that page (grep the page's client component for a `data-testid` that only renders with data — e.g. a matrix bubble, a board card, a triage row). `"main"` alone is NOT acceptable for the final captures: the screenshot must show real data, not skeletons.

- [ ] **Step 3: Capture**

From `frontend/`: `npx playwright test e2e/capture-docs.spec.ts --project=chromium` (foreground). Inspect all four PNGs (Read tool renders images): each must show populated data, dark theme, no dev-error overlays, no empty states. Re-capture until they do.

- [ ] **Step 4: Clean up and commit**

Delete `frontend/e2e/capture-docs.spec.ts`. Then:

```bash
git add docs/images/overview.png docs/images/triage.png docs/images/matrix.png docs/images/board.png
git commit -m "docs: add app screenshots for README (#77)"
```

---

### Task 2: README.md

**Files:**
- Modify: `README.md` (full rewrite; keep badges/license/GitHub-App content as folded below)

**Interfaces:**
- Consumes: `docs/images/*.png` from Task 1.
- Produces: a `## Architecture` pointer consumed by readers; ARCHITECTURE.md is Task 3.

- [ ] **Step 1: Replace README.md with exactly this content**

(One ⟦VERIFY⟧ marker: confirm the dev-loop command name against `frontend/package.json` scripts before committing; if it differs, use the real one and note it in your report.)

```markdown
# IssueLens

[![GitHub stars](https://img.shields.io/github/stars/patelmj/IssueLens?style=flat&logo=github)](https://github.com/patelmj/IssueLens/stargazers)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE.md)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/patelmj)

**A developer-centric intelligence dashboard over GitHub Issues.**

Issue backlogs go stale because the knowledge needed to act on them — what kind of
issue is this, is it actually ready to work on, how urgent is it really — lives in
people's heads. IssueLens syncs your GitHub issues into a local database and layers
LLM-powered intelligence on top, computed entirely on your machine by a local model:

- **Classification** — every issue typed (`bug` / `feature` / `debt` / `question` /
  `docs`) and mapped to a component, automatically after each sync.
- **Readiness scoring** — a per-type rubric ("does this bug report have repro steps?
  an expected behavior? logs?") scores 0–100 how workable an issue is, with evidence
  for every requirement it found.
- **Priority assessment** — deterministic signals (labels, milestones, age, activity)
  plus a bounded LLM adjustment place every issue on an urgency × importance matrix,
  with the contributing factors listed, never a black-box score.
- **Triage drafting** — for issues missing template sections, IssueLens drafts them
  from the issue's own thread (grounded in what the reporter actually said — it
  refuses to invent), and pushes back to GitHub only when you approve.

Everything IssueLens computes stays in its own database. Your issues are never
modified unless you explicitly approve a push.

## Feature tour

| | |
|---|---|
| ![Overview](docs/images/overview.png) **Overview** — 30-day activity, portfolio mix, and repo health at a glance. | ![Triage](docs/images/triage.png) **Triage inbox** — readiness-scored issues with drafted missing sections; approve & push writes back to GitHub. |
| ![Matrix](docs/images/matrix.png) **Priority matrix** — every open issue on an Eisenhower urgency/importance grid with explainable factors; drag to pin your own placement. | ![Board](docs/images/board.png) **Plan board** — kanban with swimlanes by type or component; column moves stay local to IssueLens. |

Plus a filterable plan table, saved views, and completed-work analytics (`/analyze`).

## Setup

Prerequisites:

- **Docker** (Docker Desktop on Windows/macOS) with Compose v2
- **Node.js 20+** — only for the host dev loop and frontend tests
- **[uv](https://docs.astral.sh/uv/)** — only for running backend tests on the host

```sh
# CPU-only (portable default)
docker compose up --build

# NVIDIA GPU acceleration (requires NVIDIA Container Toolkit)
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build
```

This starts Postgres (pgvector), Redis, Ollama, the API (host port **8005**), the
background worker, and the frontend:

- Dashboard: http://localhost:3005
- API health: http://localhost:8005/healthz

Database migrations run automatically on every `docker compose up` (a one-shot
`migrate` service applies `alembic upgrade head` before the backend and worker start).

> **First-run model download:** the first classification run pulls the local LLM
> (`qwen3:14b`, ~9 GB) into the `ollamadata` volume. Watch progress with
> `docker compose logs -f ollama`. The base compose file runs Ollama on CPU — use the
> GPU overlay above when available; no tracked config files need editing.

### GitHub App setup (one-time)

IssueLens authenticates as a GitHub App (no personal access tokens). ~5 minutes:

1. GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**
2. Name: `issuelens-local` (any unique name). Homepage URL: `http://localhost:3005`
3. **Webhook: uncheck "Active"** (polling only for now)
4. Permissions → Repository: **Issues: Read-only**, **Metadata: Read-only**
5. Create the app, note the **App ID**, then **Generate a private key** (.pem downloads)
6. Install the App on the repositories you want to sync
7. In repo-root `.env` (never committed):

   ```sh
   ISSUELENS_GITHUB_APP_ID=<your app id>
   ISSUELENS_GITHUB_APP_PRIVATE_KEY_B64=<base64 of the .pem file contents>
   ```

   PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("path\to\key.pem"))`
8. `docker compose up -d --build backend worker`, open
   http://localhost:3005/repositories, click **Refresh from GitHub**, then **Sync** on
   a repo. Issues land in Postgres; a reconciliation job re-syncs every 30 minutes,
   and classification → readiness → priority → drafting run automatically after each
   sync.

#### Triage push requires write permission

The triage inbox can push scaffolded section changes back to an issue's body. This
needs the GitHub App to hold **Issues: Read & write** (the sync path only needs Read).
After changing the permission in the App settings, **re-accept the installation** on
each repository (GitHub emails the owner a permission-update prompt). Until then,
generating, editing, and saving suggestions still work; only **Approve & push** fails,
with a clear "ensure the App has Issues: write permission" message.

## Development loop

The Dockerized frontend dev server does NOT reliably hot-reload host file edits on
Windows volume mounts. The primary dev loop is a host dev server against the Docker
backend:

```sh
docker compose up -d postgres redis backend worker
cd frontend && npm install           # first time only
npm run dev:local                    # ⟦VERIFY against frontend/package.json⟧ clears .next, runs next dev on the host
```

### Known traps

- After adding a frontend dependency, the anonymous node_modules volume shadows the
  image. Fix: `docker compose up -d --build --renew-anon-volumes frontend`
- If the Dockerized frontend serves stale code after edits:
  `docker compose restart frontend`
- Stopping a host dev server on Windows can orphan the node child on port 3005 —
  check `netstat -ano | findstr :3005` and stop the PID if a listener remains.

## Testing

```sh
# Backend (needs: docker compose up -d postgres redis — migrations apply automatically;
# the full suite takes ~7 minutes)
cd backend && uv run pytest -v

# Adversarial LLM evals (opt-in; needs a reachable Ollama with the model pulled)
cd backend && uv run pytest -m llm_eval

# Frontend lint + types
cd frontend && npm run lint && npm run build

# UI smoke (Playwright CLI; first run: npx playwright install chromium)
cd frontend && npm run test:e2e
```

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system design: compose topology, data
model, sync and intelligence pipelines, the LLM trust boundary, and the reasoning
behind the key decisions. The original product spec lives in
[`issuelens_github_issue_dashboard_spec.md`](issuelens_github_issue_dashboard_spec.md).

## Task tracking

Work is planned on a private IssueLens Roadmap project board backed by issues in this
repository — see `CLAUDE.md` (Task Tracking).

## License

Free for personal and noncommercial use under the
[PolyForm Noncommercial License 1.0.0](LICENSE.md) — contact me for commercial
licensing.

Required Notice: Copyright (c) 2026 patelmj (https://github.com/patelmj)
```

- [ ] **Step 2: Verify**

- Resolve the ⟦VERIFY⟧ marker against `frontend/package.json`.
- Every relative link target exists on this branch (`ARCHITECTURE.md` will land in Task 3 — that's fine, note it; `LICENSE.md`, spec file, all four PNGs must exist NOW).
- Check the rendered table layout locally if possible (`grip` not required; eyeball the markdown).

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: rewrite README as a problem-first tour with setup and dev loop (#77)"
```

---

### Task 3: ARCHITECTURE.md

**Files:**
- Create: `ARCHITECTURE.md`

**Interfaces:**
- Consumes: nothing new; README links to it.

- [ ] **Step 1: Create ARCHITECTURE.md with exactly this content**

(One ⟦VERIFY⟧ marker: the six cron minute-offsets — confirm against `backend/worker.py` `WorkerSettings.cron_jobs` before committing.)

```markdown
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
**IssueLens-owned intelligence** (never overwritten by sync, keyed 1:1 to issues).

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
  has an embedding column yet). It is reserved for duplicate detection (#11).
- `saved_views` stores named filter sets per view kind; `issue_workflow` holds the
  kanban column — deliberately local, never pushed to GitHub.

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
    W->>Q: enqueue classify_repository
    Note over W,Q: classify -> readiness -> priority -> draft,<br/>each stage enqueues the next
```

- **Incremental sync** passes `since = last_synced_at − 5 min` (overlap absorbs clock
  skew); a known page-boundary edge under `sort=updated` remains and is documented in
  the code — webhook delivery (#81) is the planned fix.
- **Reconciliation**: a half-hourly cron re-syncs every repository. The intelligence
  stages also have half-hourly "safety net" sweeps, staggered so they don't stampede
  (sync at :00/:30, drafting at :05/:35, stuck-job sweep at :10/:40, classify at
  :15/:45, readiness at :20/:50, priority at :25/:55). ⟦VERIFY offsets against
  backend/worker.py cron_jobs⟧ All enqueues are dedupe-keyed
  (`_job_id=f"{kind}-{repo_id}"`), so a queued job is never duplicated.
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
back. Every Ollama call uses structured outputs (`format` = JSON schema),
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
3. **Approval gate.** Nothing writes to GitHub without an explicit user approval in
   the triage UI, and the App needs Issues: write permission granted per repository.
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

- **Next.js 16 app router**, 8 page routes (`/`, `/triage`, `/plan`, `/plan/matrix`,
  `/plan/board`, `/analyze`, `/views`, `/repositories`).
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
| GitHub App, not PATs | Installation-scoped least privilege (Issues+Metadata read; write only if the user opts into triage push), revocable per repo, short-lived tokens — no long-lived personal secret in `.env`. |
| Local LLM (Ollama), not a hosted API | Issue content never leaves the machine; zero marginal cost lets IssueLens re-score entire backlogs on a cron; works offline. The price is model quality and VRAM contention — mitigated by schema-constrained outputs and hybrid scoring. |
| IssueLens-owned intelligence tables, not GitHub write-back | Scores and classifications are opinions, not facts: keeping them local makes them reversible, per-user, and safe to recompute. The only write path is the explicitly-approved triage push. |
| Polling + reconciliation, webhooks later (#81) | Polling needs zero public ingress (works on a laptop behind NAT). The 5-min overlap + half-hourly reconcile bound the staleness window. |
| Hybrid priority (signals ± clamped LLM) | Pure-LLM scores are unexplainable and unstable; pure heuristics miss context the text states plainly. Signals give the explainable backbone, the LLM adjusts within ±25, and every factor is listed with its source and weight. |

## Specced but not built

The product spec describes several features that do not exist in the code yet:

- Webhook ingestion — sync is 100% polling (#81)
- Duplicate / related-issue detection — pgvector enabled, no embeddings (#11)
- Global command palette — header button is a stub (#16)
- Timeline roadmap view (#14)
- Dependency visualization & sub-issue relationships (#12)
- "Initiative" organization dimension and personal notes — no schema, no UI
```

- [ ] **Step 2: Verify**

- Resolve the ⟦VERIFY⟧ marker: read `backend/worker.py` `WorkerSettings.cron_jobs` and confirm (or correct) the six minute-offsets, then DELETE the marker text from the doc.
- Validate all three Mermaid blocks parse: paste each into a quick check with `npx -y @mermaid-js/mermaid-cli --version` available? NO — no new dependencies. Instead, carefully hand-check against Mermaid syntax (each `erDiagram` attribute line is `type name` or `type name PK "comment"`; `sequenceDiagram` notes use `Note over A,B: text`; flowchart edge labels use `-->|label|`). Report any construct you were unsure about.
- Confirm every issue number referenced (#81, #11, #16, #14, #12) is a real open issue: `gh issue view <n> --repo patelmj/IssueLens --json title -q .title`.
- Confirm `backend/app/llm/prompting.py` and `tests/test_prompt_hardening.py` exist on this branch (they come from the #87 branch this one builds on).

- [ ] **Step 3: Commit**

```bash
git add ARCHITECTURE.md
git commit -m "docs: add ARCHITECTURE.md with topology, data model, pipelines, trust boundary (#77)"
```
