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
modified unless you explicitly approve a push or confirm a blocked-by link change on
the Logic tab.

## Feature tour

| | |
|---|---|
| ![Overview](docs/images/overview.png) **Overview** — 30-day activity, portfolio mix, and repo health at a glance. | ![Triage](docs/images/triage.png) **Triage inbox** — readiness-scored issues with drafted missing sections; approve & push writes back to GitHub. |
| ![Matrix](docs/images/matrix.png) **Priority matrix** — every open issue on an Eisenhower urgency/importance grid with explainable factors; drag to pin your own placement. | ![Board](docs/images/board.png) **Plan board** — kanban with swimlanes by type or component; column moves stay local to IssueLens. |

Plus a filterable plan table, a Logic view (`/plan/logic`) that graphs which issues have
to come before others (one graph per repository), saved views, and completed-work
analytics (`/analyze`). The Logic view can cover the whole window (**Full view**), and
lists under **Unblocked** the issues whose blockers are all finished.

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

Containers restart if they crash. If you stop them, or stop Docker Desktop with
`docker desktop stop`, they stay off until the next `docker compose up -d`.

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
   # optional overrides: ISSUELENS_OLLAMA_URL (point at an existing Ollama),
   # ISSUELENS_OLLAMA_MODEL, ISSUELENS_OLLAMA_NUM_CTX
   ```

   PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("path\to\key.pem"))`
8. `docker compose up -d --build backend worker`, open
   http://localhost:3005/repositories, click **Refresh from GitHub**, then **Sync** on
   a repo. Issues land in Postgres; a reconciliation job re-syncs every 30 minutes,
   and classification → readiness → priority → drafting run automatically after each
   sync.

#### Writing to GitHub requires write permission

The triage inbox can push scaffolded section changes back to an issue's body, and the
Logic tab can add or remove GitHub blocked-by links (**Add to GitHub** / **Remove from
GitHub**, each behind a confirm step). Both need the GitHub App to hold **Issues: Read &
write** (the sync path only needs Read). After changing the permission in the App
settings, **re-accept the installation** on each repository (GitHub emails the owner a
permission-update prompt). Until then, generating, editing, and saving suggestions still
work; only **Approve & push** and the Logic tab's GitHub actions fail, with a clear
"ensure the App has Issues: write permission" message.

## Development loop

The Dockerized frontend dev server does NOT reliably hot-reload host file edits on
Windows volume mounts. The primary dev loop is a host dev server against the Docker
backend:

```sh
docker compose up -d postgres redis backend worker
cd frontend && npm install           # first time only
npm run dev:local                    # clears .next, runs next dev on the host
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
