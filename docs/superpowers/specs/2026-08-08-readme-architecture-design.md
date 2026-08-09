# README + ARCHITECTURE.md — Design

**Issue:** #77 · **Date:** 2026-08-08 · **Status:** approved

## Problem

`README.md` is a terse quickstart; there is no architecture document. Someone landing on
the repo cannot tell what IssueLens is, what it does, or how it's built without reading
the spec and the source. The repo is cleared to go public, making this the visible blocker.

## Deliverable 1 — `README.md` (rewrite)

Structure, in order:

1. **What IssueLens is** — developer-centric intelligence dashboard over GitHub Issues.
   Lead with the problem: issue backlogs are unreadable; triage, readiness, and priority
   live in people's heads. IssueLens syncs issues and layers local-LLM intelligence on
   top — classification, readiness scoring, Eisenhower priority, draft suggestions —
   without writing anything back to GitHub unless explicitly approved.
2. **Feature tour** — Overview, Triage inbox (+readiness scoring + approve-&-push),
   Plan table/matrix/board, Analyze. Four screenshots under `docs/images/`
   (`overview.png`, `triage.png`, `matrix.png`, `board.png`), captured from the real app
   with the IssueLens repo itself as demo data.
3. **Setup** — prerequisites; `docker compose up --build` (CPU default) and the GPU
   overlay; the port map (dashboard :3005, API :8005); model download note (qwen3:14b,
   ~9 GB); the GitHub App walkthrough and the "triage push requires Issues: Read & write"
   note — both preserved from the current README (they are correct and load-bearing);
   the `.env` contract (`ISSUELENS_GITHUB_APP_ID`, `ISSUELENS_GITHUB_APP_PRIVATE_KEY_B64`,
   optional `ISSUELENS_OLLAMA_*` overrides); Ollama/GPU caveat promoted out of the
   quickstart fine print.
4. **Development loop** — host frontend against Docker backend (`npm run dev:local`),
   Windows hot-reload caveat, anon node_modules volume trap, stale-frontend restart trap,
   orphaned dev-server-on-:3005 trap.
5. **Testing** — backend pytest (needs postgres+redis up; full suite ~7 min), the
   `llm_eval` opt-in marker, frontend lint/build, Playwright e2e.
6. **Where to go next** — ARCHITECTURE.md, the product spec file, the roadmap board
   (note: private), license note (PolyForm Noncommercial, kept from current README).

Badges, license section, and task-tracking pointer from the current README are retained.

## Deliverable 2 — `ARCHITECTURE.md`

All facts verified against source (file references included where they aid navigation).
Sections:

1. **System overview** + Mermaid **container diagram**: 7 compose services — frontend
   (Next.js 16, :3005) → `/api/backend/[...path]` proxy (sole ingress; no CORS) →
   backend (FastAPI, container :8000, host :8005) → postgres (pgvector/pg17), redis,
   arq worker, ollama (0.18.1); one-shot `migrate` service (alembic upgrade head);
   volumes `pgdata`/`ollamadata`. Note the host-port remap (8005) and the local-dev
   override that points at a host Ollama.
2. **Data model** + Mermaid **ER diagram**: GitHub-synced tables (installations,
   repositories, issues) vs IssueLens-owned intelligence (issue_classifications,
   issue_readiness, issue_suggestions + sections, issue_priority, issue_priority_pins,
   issue_workflow) plus saved_views and sync_jobs (job ledger for every pipeline stage).
   Staleness watermarks (`issue_gh_updated_at`, `classification_scored_at`) explained.
   pgvector is enabled by migration 0001 but currently unused (no embedding columns) —
   reserved for duplicate detection (#11).
3. **Sync pipeline** + Mermaid **sequence diagram**: GitHub App auth (app JWT →
   installation token, 55-min cache); refresh-installations; full/incremental issue sync
   (`since` with 5-minute overlap; page-boundary caveat, webhooks as future fix — #81);
   the half-hourly staggered cron chain (`{0,30}` reconcile → `{5,35}` draft →
   `{10,40}` stuck-job sweep → `{15,45}` classify → `{20,50}` readiness →
   `{25,55}` priority); dedupe-keyed enqueues.
4. **Intelligence pipeline**: worker chain sync → classify → readiness → priority →
   draft (each stage enqueues the next); rubric-based readiness scoring (per-type
   requirement rubrics summing to 100); hybrid priority = deterministic signal scores
   (labels/milestones/age/discussion/component) ± clamped LLM adjustment, with
   `heuristic-only` fallback rows re-picked when Ollama returns; drafting with
   grounding (`grounded: false` refusal) and scaffold fallback. The one in-process
   Ollama call: `POST .../sections/{requirement_id}/regenerate` (502 mapping, no
   GitHub context). Ollama client details: structured outputs (`format` JSON schema),
   `think: false`, temperature 0, explicit `num_ctx` on every call.
5. **Trust boundary (prompt hardening, #87)**: what is untrusted (issue
   titles/bodies/labels/comments, repo names/descriptions, referenced issues, and
   laundered derivatives like known-components); the system-instructions vs
   JSON-payload split (`app/llm/prompting.py`); schema-constrained outputs +
   normalization clamps as the second line of defense; approval gate before any
   GitHub write; residual risk — persuasive *content* can still bias a local model
   even when injected *instructions* are refused; `llm_eval` adversarial evals.
6. **Frontend architecture**: app-router pages (8 routes), the proxy route contract,
   TanStack Query patterns (30s staleTime, optimistic mutations with
   cancel→patch→invalidate), Tailwind v4 with plain CSS custom properties and
   `bg-(--token)` arbitrary-value syntax, dark/light via `data-mode` + pre-paint
   script.
7. **Key design decisions & rationale**: GitHub App over PATs (least-privilege,
   installation-scoped, revocable); local LLM over hosted API (issues never leave the
   machine, zero per-token cost, offline); IssueLens-owned intelligence tables instead
   of writing back to GitHub (non-destructive, reversible, per-user opinionated);
   polling now/webhooks later (#81); heuristics+LLM hybrid for priority
   (explainability + bounded model influence).
8. **Specced but not built** — one honest list: webhook ingestion (#81), duplicate
   detection/embeddings (#11), command palette (#16), timeline roadmap (#14),
   dependency visualization (#12), initiative dimension, personal notes. Each one line,
   linked to its issue where one exists.

## Constraints

- All diagrams in ```mermaid fences (CLAUDE.md rule): container diagram (`graph`/
  `flowchart`), sync `sequenceDiagram`, data-model `erDiagram`.
- Docs reflect the code as it is on the branch (post-#87); anything specced-but-unbuilt
  is labeled as such.
- Screenshot hygiene: captures use the IssueLens repo itself as synced demo data — no
  private-repo content lands in committed PNGs.
- Push the branch and share `github.com/.../blob/<branch>/...` URLs when asking for
  review (CLAUDE.md docs rule).

## Out of scope

No code changes (screenshot tooling is throwaway, not committed); no README badges
changes beyond keeping the existing ones; no new CI.
