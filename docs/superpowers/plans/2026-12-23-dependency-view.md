# Dependency View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Logic tab that shows which issues must finish before others.

**Architecture:** Pure text parsing and graph analysis feed a service that merges GitHub links, inferred mentions and user edits. One GET returns an analysed graph; the frontend lays it out as HTML nodes over SVG arrows.

**Tech Stack:** FastAPI, SQLAlchemy async, Alembic, arq, Next.js 16, TanStack Query, Tailwind v4, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-23-dependency-view-design.md`

## Global Constraints

- No new dependencies.
- Ties are always ordered (blocker, blocked).
- Nothing is written to GitHub except from the two explicit GitHub endpoints.
- Tailwind custom properties use `bg-(--x)`, never `bg-[--x]`. No hardcoded colors.
- Errors are surfaced or logged, never swallowed.
- Commit messages carry no AI attribution. Commit only the files your task names (`git commit -- <paths>`).
- Run pytest in the foreground with a 600000 ms timeout.

## Review Focus

- A loop in the data (A waits on B waits on A) must not hang or crash: Tasks 1 and 4.
- "Unblocks when #20 is merged" must not reverse the arrow: Task 1.
- A failed GitHub read must not wipe existing links or fail the issue sync: Task 2.
- A dismissed mention must not reappear on reload: Task 3.
- Adding a tie must not touch GitHub until confirmed: Tasks 3 and 4.

---

### Task 1: Text parser and graph analysis

**Files:**
- Create: `backend/app/dependencies/__init__.py` (empty), `backend/app/dependencies/text.py`, `backend/app/dependencies/graph.py`
- Test: `backend/tests/test_dependency_text.py`, `backend/tests/test_dependency_graph.py`

**Interfaces:**
- Produces: `parse_ties(body) -> list[TextTie]`, `IssueRef(repo, number)`, `Tie`, `analyze(open_ids, done_ids, ties) -> GraphAnalysis`, `reachable(successors, start)`, `successors_of(ties)`

- [ ] **Step 1: Write the tests**

`backend/tests/test_dependency_text.py`:

````python
import pytest

from app.dependencies.text import IssueRef, parse_ties


def pairs(body: str | None) -> set[tuple[str, str]]:
    def name(ref: IssueRef | None) -> str:
        return "self" if ref is None else f"{ref.repo or ''}#{ref.number}"

    return {(name(tie.blocker), name(tie.blocked)) for tie in parse_ties(body)}


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ("Depends on #7", {("#7", "self")}),
        ("**Blocked by:** #12, #15", {("#12", "self"), ("#15", "self")}),
        ("> **Blocked on #20** — replaces #99", {("#20", "self")}),
        ("**Unblocks:** #27, #28", {("self", "#27"), ("self", "#28")}),
        ("- **Blocks:** #82\r\n", {("self", "#82")}),
        ("depends on #80 (menu), #85 (icons) being ready", {("#80", "self"), ("#85", "self")}),
        ("Depends on: login page (#50, done).", {("#50", "self")}),
        ("Depends on octo/App#4", {("octo/app#4", "self")}),
        (
            "Blocked by https://github.com/octo/app/issues/9",
            {("octo/app#9", "self")},
        ),
        ("Depends on:\n\n- #12\n- [ ] #13 tables\n\nSee #14", {("#12", "self"), ("#13", "self")}),
        # The line is about #233, not the issue whose body contains it.
        ("- [ ] #233 — icons (**blocked by #189**)", {("#189", "#233")}),
        ("Blocked by #1. Blocks #2", {("#1", "self"), ("self", "#2")}),
    ],
)
def test_finds_ties(body, expected):
    assert pairs(body) == expected


@pytest.mark.parametrize(
    "body",
    [
        None,
        "",
        "Related to #5",
        "Unblocks when #20 is merged",
        "Not blocked by #5",
        "This no longer depends on #5",
        "Depends on: login page, colour themes. Related: #49",
        "Depends on the login page; see #3",
        "```\nDepends on #5\n```",
        "`Depends on #5`",
        "<!-- Depends on #5 -->",
        "Depends on:\n\nSee #14",
    ],
)
def test_ignores_non_ties(body):
    assert pairs(body) == set()


def test_keeps_the_sentence_as_evidence_and_dedupes():
    ties = parse_ties("Depends on #7\nBlocked by #7")
    assert len(ties) == 1
    assert ties[0].excerpt == "Depends on #7"


def test_excerpt_is_capped():
    assert len(parse_ties("Depends on #7 " + "x" * 500)[0].excerpt) == 160
````

`backend/tests/test_dependency_graph.py`:

````python
from app.dependencies.graph import analyze


def test_states():
    result = analyze({1, 2, 3, 4}, {9}, {(1, 2), (9, 3)})
    assert result.states == {
        1: "ready", 2: "blocked", 3: "ready", 4: "standalone", 9: "done",
    }


def test_implied_tie_is_flagged_and_longest_chain_found():
    result = analyze({1, 2, 3}, set(), {(1, 2), (2, 3), (1, 3)})
    assert result.implied_ties == {(1, 3)}
    assert result.longest_chain == [1, 2, 3]


def test_loop_is_flagged_and_does_not_hang():
    result = analyze({1, 2, 3}, set(), {(1, 2), (2, 1), (2, 3)})
    assert result.loop_ties == {(1, 2), (2, 1)}
    assert result.states == {1: "loop", 2: "loop", 3: "blocked"}
    assert result.longest_chain == [2, 3]


def test_ties_into_a_loop_are_not_both_implied():
    result = analyze({1, 2, 3}, set(), {(1, 2), (1, 3), (2, 3), (3, 2)})
    assert result.implied_ties == set()


def test_done_blockers_do_not_extend_the_chain():
    result = analyze({2, 3}, {1}, {(1, 2), (2, 3)})
    assert result.longest_chain == [2, 3]


def test_empty_graph():
    assert analyze(set(), set(), set()).longest_chain == []


def test_long_chain_does_not_recurse():
    ties = {(n, n + 1) for n in range(1500)}
    assert len(analyze(set(range(1501)), set(), ties).longest_chain) == 1501
````

- [ ] **Step 2: Run them.** `cd backend && uv run pytest tests/test_dependency_text.py tests/test_dependency_graph.py -q`. Expected: import errors.
- [ ] **Step 3: Implement**

`backend/app/dependencies/text.py`:

````python
"""Find "blocked by" ties written as prose in issue bodies.

Pure functions, no database: the same body always yields the same ties, so
inferred ties are computed on read and can never go stale.
"""

import re
from dataclasses import dataclass

_FENCE = re.compile(r"(```|~~~).*?(?:\1|\Z)", re.DOTALL)
_COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
_INLINE_CODE = re.compile(r"`[^`\n]*`")

_REF = re.compile(
    r"https?://github\.com/(?P<url_repo>[\w.-]+/[\w.-]+)/issues/(?P<url_number>\d+)"
    r"|(?<![\w/&])(?P<repo>[\w.-]+/[\w.-]+)?#(?P<number>\d+)\b"
)
_NEGATED = r"(?<!not )(?<!never )(?<!no longer )(?<!n't )"
_BLOCKED_BY = re.compile(
    _NEGATED + r"\b(?:depends?\s+on|dependent\s+on|blocked\s+(?:by|on))\b", re.IGNORECASE
)
# "Blocks" and "Unblocks" are also ordinary verbs ("Unblocks when #20 is merged" means
# the reverse), so they only count when the reference follows immediately.
_BLOCKS = re.compile(
    _NEGATED + r"\b(?:un)?blocks\b(?=[\s:*_]*(?:https?://github\.com/|[\w.-]+/[\w.-]+#|#)\d*)",
    re.IGNORECASE,
)
# Where a list of references stops: sentence end, semicolon, spaced dash, "Related".
_STOP = re.compile(r"[.!?](?=[\s*_)]|$)|;|\s[—–]\s|\brelated\b", re.IGNORECASE)
_BULLET = re.compile(r"^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?")
_MAX_EXCERPT = 160


@dataclass(frozen=True)
class IssueRef:
    repo: str | None  # lower-cased "owner/name"; None means the same repository
    number: int


@dataclass(frozen=True)
class TextTie:
    blocker: IssueRef | None  # None means the issue whose body this is
    blocked: IssueRef | None
    excerpt: str


def _blank(match: re.Match[str]) -> str:
    return re.sub(r"[^\n]", " ", match.group())


def _to_ref(match: re.Match[str]) -> IssueRef:
    repo = match["url_repo"] or match["repo"]
    return IssueRef(repo.lower() if repo else None, int(match["url_number"] or match["number"]))


def _refs(text: str) -> list[IssueRef]:
    return [_to_ref(match) for match in _REF.finditer(text)]


def _line_subject(line: str) -> tuple[IssueRef | None, int]:
    """In "- [ ] #233 - blocked by #189" the line is about #233, not this issue."""
    bullet = _BULLET.match(line)
    if bullet is None:
        return None, 0
    ref = _REF.match(line, bullet.end())
    return (_to_ref(ref), ref.end()) if ref else (None, 0)


def _following_bullets(lines: list[str], index: int) -> list[IssueRef]:
    refs: list[IssueRef] = []
    for line in lines[index + 1 :]:
        if not line.strip() and not refs:
            continue
        bullet = _BULLET.match(line)
        ref = _REF.match(line, bullet.end()) if bullet else None
        if ref is None:
            break
        refs.append(_to_ref(ref))
    return refs


def parse_ties(body: str | None) -> list[TextTie]:
    if not body:
        return []
    text = _INLINE_CODE.sub(_blank, _COMMENT.sub(_blank, _FENCE.sub(_blank, body)))
    lines = text.splitlines()
    ties: dict[tuple[IssueRef | None, IssueRef | None], TextTie] = {}
    for index, line in enumerate(lines):
        subject, scan_from = _line_subject(line)
        phrases = sorted(
            [(m.start(), m.end(), True) for m in _BLOCKED_BY.finditer(line, scan_from)]
            + [(m.start(), m.end(), False) for m in _BLOCKS.finditer(line, scan_from)]
        )
        for position, (_, end, is_blocked_by) in enumerate(phrases):
            limit = phrases[position + 1][0] if position + 1 < len(phrases) else len(line)
            segment = line[end:limit]
            stop = _STOP.search(segment)
            refs = _refs(segment[: stop.start()] if stop else segment)
            if not segment.strip(" \t:*_"):
                refs = _following_bullets(lines, index)
            for ref in refs:
                blocker, blocked = (ref, subject) if is_blocked_by else (subject, ref)
                if blocker != blocked:
                    excerpt = line.strip()[:_MAX_EXCERPT]
                    ties.setdefault((blocker, blocked), TextTie(blocker, blocked, excerpt))
    return list(ties.values())
````

`backend/app/dependencies/graph.py`:

````python
"""Order, loops and longest chain over blocker -> blocked ties. Pure functions."""

from collections import deque
from dataclasses import dataclass

Tie = tuple[int, int]  # (blocker_issue_id, blocked_issue_id)


@dataclass(frozen=True)
class GraphAnalysis:
    states: dict[int, str]  # done | loop | blocked | ready | standalone
    loop_ties: set[Tie]
    implied_ties: set[Tie]
    longest_chain: list[int]


def successors_of(ties: set[Tie]) -> dict[int, list[int]]:
    successors: dict[int, list[int]] = {}
    for blocker, blocked in sorted(ties):
        successors.setdefault(blocker, []).append(blocked)
    return successors


def reachable(successors: dict[int, list[int]], start: int) -> set[int]:
    """Everything downstream of start; contains start itself only if start is in a loop."""
    seen: set[int] = set()
    stack = list(successors.get(start, []))
    while stack:
        node = stack.pop()
        if node not in seen:
            seen.add(node)
            stack.extend(successors.get(node, []))
    return seen


def _longest_chain(ties: set[Tie]) -> list[int]:
    """Longest path by issue count. ties must be loop-free; lowest ids win draws."""
    successors = successors_of(ties)
    waiting: dict[int, int] = {}
    for blocker, blocked in ties:
        waiting.setdefault(blocker, 0)
        waiting[blocked] = waiting.get(blocked, 0) + 1
    length = dict.fromkeys(waiting, 1)
    previous: dict[int, int] = {}
    queue = deque(sorted(node for node, count in waiting.items() if count == 0))
    while queue:
        node = queue.popleft()
        for after in successors.get(node, []):
            if length[node] + 1 > length[after]:
                length[after] = length[node] + 1
                previous[after] = node
            waiting[after] -= 1
            if waiting[after] == 0:
                queue.append(after)
    if not length:
        return []
    node = min(length, key=lambda item: (-length[item], item))
    chain = [node]
    while node in previous:
        node = previous[node]
        chain.append(node)
    return chain[::-1]


def analyze(open_ids: set[int], done_ids: set[int], ties: set[Tie]) -> GraphAnalysis:
    active = {tie for tie in ties if tie[0] in open_ids and tie[1] in open_ids}
    successors = successors_of(active)
    downstream = {node: reachable(successors, node) for node in open_ids}
    loop_ties = {(a, b) for a, b in active if a in downstream[b]}
    ordered = active - loop_ties
    # a -> b adds nothing when another successor of a already leads to b.
    implied_ties = {
        (a, b)
        for a, b in ordered
        if any(
            other != b and b in downstream[other] and other not in downstream[b]
            for other in successors[a]
        )
    }
    in_loop = {node for tie in loop_ties for node in tie}
    waiting = {blocked for _, blocked in active}
    tied = {node for tie in ties for node in tie}
    states = dict.fromkeys(done_ids, "done")
    for node in open_ids:
        if node in in_loop:
            states[node] = "loop"
        elif node in waiting:
            states[node] = "blocked"
        elif node in tied:
            states[node] = "ready"
        else:
            states[node] = "standalone"
    return GraphAnalysis(states, loop_ties, implied_ties, _longest_chain(ordered))
````

- [ ] **Step 4: Run the tests again plus `uv run ruff check .`.** Expected: all pass.
- [ ] **Step 5: Commit** `feat: parse issue ties from text and analyse the graph`

### Task 2: Mirror GitHub links

**Files:**
- Create: `backend/alembic/versions/0014_issue_dependencies.py`, `backend/app/github/dependencies.py`
- Modify: `backend/app/models.py`, `backend/worker.py`, `backend/tests/conftest.py`
- Test: `backend/tests/test_dependency_sync.py`

**Interfaces:**
- Produces: models `IssueDependency`, `IssueParent`, `IssueDependencyOverride`; `Repository.dependencies_synced_at`; `sync_repository_dependencies(session, client, repo_id) -> int`

- [ ] **Step 1: Write the test**

`backend/tests/test_dependency_sync.py`:

````python
import json
from datetime import datetime, timezone

import httpx
import pytest
import respx
from sqlalchemy import select

import worker
from app.db import get_sessionmaker
from app.github.client import make_http_client
from app.github.dependencies import sync_repository_dependencies
from app.models import Installation, Issue, IssueDependency, IssueParent, Repository
from tests.test_github_auth import app_creds  # noqa: F401 - reused fixture

JULY_1 = datetime(2026, 7, 1, tzinfo=timezone.utc)
GRAPHQL = "https://api.github.com/graphql"


def _token_route():
    respx.post("https://api.github.com/app/installations/42/access_tokens").mock(
        return_value=httpx.Response(
            201, json={"token": "ghs_test", "expires_at": "2099-01-01T00:00:00Z"}
        )
    )


def node(id_: int, blocked_by: tuple = (), parent: int | None = None) -> dict:
    return {
        "databaseId": id_,
        "parent": {"databaseId": parent} if parent else None,
        "blockedBy": {"nodes": [{"databaseId": b} if b else None for b in blocked_by]},
    }


def page(nodes: list[dict], cursor: str | None = None) -> httpx.Response:
    info = {"hasNextPage": cursor is not None, "endCursor": cursor}
    return httpx.Response(
        200, json={"data": {"repository": {"issues": {"pageInfo": info, "nodes": nodes}}}}
    )


async def seed(session) -> None:
    session.add(Installation(id=42, account_login="o"))
    await session.flush()
    session.add(Repository(id=500, installation_id=42, full_name="o/r", owner="o", name="r"))
    await session.flush()
    for id_ in (1, 2, 3):
        session.add(Issue(id=id_, repository_id=500, number=id_, title=f"Issue {id_}",
                          state="open", gh_created_at=JULY_1, gh_updated_at=JULY_1))
    await session.commit()


async def links(session) -> set[tuple[int, int]]:
    rows = (await session.execute(select(IssueDependency))).scalars()
    return {(row.blocker_issue_id, row.blocked_issue_id) for row in rows}


@respx.mock
async def test_mirrors_links_across_pages_and_skips_unknown(app_creds, clean_db):  # noqa: F811
    _token_route()
    route = respx.post(GRAPHQL).mock(
        side_effect=[page([node(1)], cursor="c1"), page([node(2, (1, 999, None), parent=3)])]
    )
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        assert await sync_repository_dependencies(session, client, 500) == 1
        assert await links(session) == {(1, 2)}
        parent = (await session.execute(select(IssueParent))).scalar_one()
        assert (parent.issue_id, parent.parent_issue_id) == (2, 3)
        repo = (await session.execute(select(Repository))).scalar_one()
        await session.refresh(repo)
        assert repo.dependencies_synced_at is not None
    assert json.loads(route.calls[1].request.content)["variables"]["cursor"] == "c1"


@respx.mock
async def test_link_removed_on_github_disappears(app_creds, clean_db):  # noqa: F811
    _token_route()
    respx.post(GRAPHQL).mock(side_effect=[page([node(2, (1,))]), page([node(2)])])
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        await sync_repository_dependencies(session, client, 500)
        await sync_repository_dependencies(session, client, 500)
        assert await links(session) == set()


@respx.mock
async def test_failed_fetch_keeps_existing_links(app_creds, clean_db):  # noqa: F811
    _token_route()
    respx.post(GRAPHQL).mock(side_effect=[page([node(2, (1,))]), httpx.Response(500)])
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        await sync_repository_dependencies(session, client, 500)
        with pytest.raises(httpx.HTTPStatusError):
            await sync_repository_dependencies(session, client, 500)
        assert await links(session) == {(1, 2)}


async def test_worker_logs_link_failure_but_finishes_the_sync(monkeypatch, caplog):
    async def fake_issues(session, client, repo_id, full=False):
        return 7

    async def broken_links(session, client, repo_id):
        raise RuntimeError("graphql down")

    monkeypatch.setattr(worker, "sync_repository_issues", fake_issues)
    monkeypatch.setattr(worker, "sync_repository_dependencies", broken_links)
    assert await worker.sync_repository({}, 500) == 7
    assert "dependency link sync failed for repo 500" in caplog.text
````

- [ ] **Step 2: Run it.** `uv run pytest tests/test_dependency_sync.py -q`. Expected: import errors.
- [ ] **Step 3: Add the migration**

`backend/alembic/versions/0014_issue_dependencies.py`:

````python
"""issue dependencies, parents, and local overrides

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-23
"""

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def _issue_fk(name: str, **kwargs) -> sa.Column:
    return sa.Column(
        name, sa.BigInteger(), sa.ForeignKey("issues.id", ondelete="CASCADE"), **kwargs
    )


def upgrade() -> None:
    op.create_table(
        "issue_dependencies",
        _issue_fk("blocked_issue_id", primary_key=True),
        _issue_fk("blocker_issue_id", primary_key=True),
    )
    op.create_index(
        "ix_issue_dependencies_blocker_issue_id", "issue_dependencies", ["blocker_issue_id"]
    )
    op.create_table(
        "issue_parents",
        _issue_fk("issue_id", primary_key=True),
        _issue_fk("parent_issue_id", nullable=False),
    )
    op.create_index("ix_issue_parents_parent_issue_id", "issue_parents", ["parent_issue_id"])
    op.create_table(
        "issue_dependency_overrides",
        _issue_fk("blocked_issue_id", primary_key=True),
        _issue_fk("blocker_issue_id", primary_key=True),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "action IN ('added', 'dismissed')", name="ck_issue_dependency_overrides_action"
        ),
    )
    op.create_index(
        "ix_issue_dependency_overrides_blocker_issue_id",
        "issue_dependency_overrides",
        ["blocker_issue_id"],
    )
    op.add_column(
        "repositories",
        sa.Column("dependencies_synced_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("repositories", "dependencies_synced_at")
    op.drop_table("issue_dependency_overrides")
    op.drop_table("issue_parents")
    op.drop_table("issue_dependencies")
````

- [ ] **Step 4: Add the models.** In `models.py` import `CheckConstraint`, add this to `Repository` after `visible`, and add the classes before `SavedView`:

```python
    dependencies_synced_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
```

`backend/app/models.py (additions)`:

````python
class IssueDependency(Base):
    """A "blocked by" link mirrored from GitHub; replaced wholesale by each sync."""

    __tablename__ = "issue_dependencies"

    blocked_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    blocker_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class IssueParent(Base):
    """GitHub sub-issue link, mirrored by sync."""

    __tablename__ = "issue_parents"

    issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    parent_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), index=True
    )


class IssueDependencyOverride(Base):
    """The user's own edits: a tie added in IssueLens, or an inferred one dismissed."""

    __tablename__ = "issue_dependency_overrides"
    __table_args__ = (
        CheckConstraint(
            "action IN ('added', 'dismissed')", name="ck_issue_dependency_overrides_action"
        ),
    )

    blocked_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    blocker_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    action: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
````

- [ ] **Step 5: Add the sync**

`backend/app/github/dependencies.py`:

````python
"""Mirror GitHub's native "blocked by" and sub-issue links for one repository."""

from typing import Any

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.github.client import installation_graphql
from app.models import Issue, IssueDependency, IssueParent, Repository

# Editing a link does not reliably bump an issue's updated_at, so every open issue
# is read each time instead of only recently updated ones (one request per 100).
LINKS_QUERY = """
query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 100, after: $cursor, states: OPEN) {
      pageInfo { hasNextPage endCursor }
      nodes {
        databaseId
        parent { databaseId }
        blockedBy(first: 100) { nodes { databaseId } }
      }
    }
  }
}
"""


async def _fetch_open_issue_links(
    client: httpx.AsyncClient, repo: Repository
) -> list[dict[str, Any]]:
    nodes: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        data = await installation_graphql(
            client,
            repo.installation_id,
            LINKS_QUERY,
            {"owner": repo.owner, "name": repo.name, "cursor": cursor},
        )
        page = data["repository"]["issues"]
        nodes.extend(page["nodes"])
        if not page["pageInfo"]["hasNextPage"]:
            return nodes
        cursor = page["pageInfo"]["endCursor"]


async def sync_repository_dependencies(
    session: AsyncSession, client: httpx.AsyncClient, repo_id: int
) -> int:
    """Replace the repository's mirrored links; returns how many "blocked by" links exist."""
    repo = (
        await session.execute(select(Repository).where(Repository.id == repo_id))
    ).scalar_one()
    nodes = await _fetch_open_issue_links(client, repo)

    blocked_by: set[tuple[int, int]] = set()
    parents: dict[int, int] = {}
    for node in nodes:
        issue_id = node["databaseId"]
        if node["parent"]:
            parents[issue_id] = node["parent"]["databaseId"]
        # GitHub returns null for a blocker in a repository the App cannot read.
        blocked_by |= {
            (issue_id, blocker["databaseId"])
            for blocker in node["blockedBy"]["nodes"]
            if blocker
        }

    mentioned = {id_ for pair in blocked_by for id_ in pair} | set(parents) | set(parents.values())
    known = set(
        (await session.execute(select(Issue.id).where(Issue.id.in_(mentioned)))).scalars()
    )
    dependency_rows = [
        {"blocked_issue_id": blocked, "blocker_issue_id": blocker}
        for blocked, blocker in sorted(blocked_by)
        if blocked in known and blocker in known
    ]
    parent_rows = [
        {"issue_id": child, "parent_issue_id": parent}
        for child, parent in sorted(parents.items())
        if child in known and parent in known
    ]

    repo_issue_ids = select(Issue.id).where(Issue.repository_id == repo_id)
    await session.execute(
        delete(IssueDependency).where(IssueDependency.blocked_issue_id.in_(repo_issue_ids))
    )
    await session.execute(delete(IssueParent).where(IssueParent.issue_id.in_(repo_issue_ids)))
    # DO NOTHING: a manual sync can overlap the half-hourly one.
    if dependency_rows:
        await session.execute(
            pg_insert(IssueDependency).values(dependency_rows).on_conflict_do_nothing()
        )
    if parent_rows:
        await session.execute(
            pg_insert(IssueParent).values(parent_rows).on_conflict_do_nothing()
        )
    repo.dependencies_synced_at = func.now()
    await session.commit()
    return len(dependency_rows)
````

- [ ] **Step 6: Call it from the worker.** Import `sync_repository_dependencies` in `worker.py`, add this helper above `sync_repository`, and call `await _sync_dependency_links(repo_id)` in `sync_repository` right after the `async with` block that syncs issues:

```python
async def _sync_dependency_links(repo_id: int) -> None:
    """Links are an extra: a failure here keeps the old ones and never fails the issue sync."""
    try:
        async with get_sessionmaker()() as session, make_http_client() as client:
            await sync_repository_dependencies(session, client, repo_id)
    except Exception:
        logger.exception("dependency link sync failed for repo %s", repo_id)
```

- [ ] **Step 7: Add the three new tables to the TRUNCATE list in `conftest.py`.**
- [ ] **Step 8: Run** `uv run pytest tests/test_dependency_sync.py tests/test_sync.py tests/test_worker.py tests/test_worker_jobs.py tests/test_models.py -q` and `uv run ruff check .`. Check that any other test calling `worker.sync_repository` still passes (grep for all callers). Verify the downgrade: against the test database, `alembic downgrade 0013` then `alembic upgrade head`.
- [ ] **Step 9: Commit** `feat: mirror GitHub blocked-by and sub-issue links on sync`

### Task 3: Dependencies API

**Files:**
- Create: `backend/app/dependencies/service.py`, `backend/app/routers/dependencies.py`
- Modify: `backend/app/github/client.py`, `backend/app/main.py`, `backend/app/routers/views.py`
- Test: `backend/tests/test_api_dependencies.py`

**Interfaces:**
- Consumes: Tasks 1 and 2
- Produces: `load_ties(session, repo) -> RepoTies`; `GET /repositories/{id}/dependencies`; `POST /dependencies`; `DELETE /dependencies/{blocker}/{blocked}`; `PUT` and `DELETE /dependencies/{blocker}/{blocked}/github`

- [ ] **Step 1: Write the test**

`backend/tests/test_api_dependencies.py`:

````python
import json
from datetime import datetime, timezone

import httpx
import pytest
import respx

from app.db import get_sessionmaker
from app.main import app
from app.models import (
    Installation,
    Issue,
    IssueClassification,
    IssueDependency,
    IssueParent,
    IssueReadiness,
    Repository,
)
from tests.test_github_auth import app_creds  # noqa: F401 - reused fixture

JULY_1 = datetime(2026, 7, 1, tzinfo=timezone.utc)
LINKS = "https://api.github.com/repos/o/r/issues/12/dependencies/blocked_by"


@pytest.fixture
async def client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


def issue(id_: int, body: str = "", **over) -> Issue:
    values = dict(
        id=id_, repository_id=500, number=id_ + 10, title=f"Issue {id_ + 10}", body=body,
        state="open", gh_created_at=JULY_1, gh_updated_at=JULY_1,
    )
    return Issue(**{**values, **over})


@pytest.fixture
async def seeded(clean_db):
    """#11 -> #12 (GitHub), #12 -> #13 and done #14 -> #13 (text), #15 alone, #17 waits on o/other#90."""
    async with get_sessionmaker()() as session:
        session.add(Installation(id=42, account_login="o"))
        await session.flush()
        session.add(Repository(id=500, installation_id=42, full_name="o/r", owner="o", name="r"))
        session.add(
            Repository(id=600, installation_id=42, full_name="o/Other", owner="o", name="Other")
        )
        await session.flush()
        session.add_all([
            issue(1),
            issue(2),
            issue(3, body="Depends on: #12, #14"),
            issue(4, state="closed", gh_closed_at=JULY_1),
            issue(5, body="Depends on #999"),
            issue(6, is_pull_request=True),
            issue(7, body="Blocked by o/other#90"),
            issue(8, repository_id=600, number=90, title="Elsewhere"),
        ])
        await session.flush()
        session.add(IssueDependency(blocker_issue_id=1, blocked_issue_id=2))
        session.add(IssueParent(issue_id=5, parent_issue_id=1))
        session.add(IssueClassification(issue_id=2, issue_type="bug", confidence=0.9, model="m",
                                        issue_gh_updated_at=JULY_1))
        session.add(IssueReadiness(issue_id=2, issue_type="bug", score=80, factors=[], model="m",
                                   issue_gh_updated_at=JULY_1, classification_scored_at=JULY_1))
        await session.commit()


async def graph(client) -> dict:
    response = await client.get("/repositories/500/dependencies")
    assert response.status_code == 200
    return response.json()


def sources(data: dict) -> dict[tuple[int, int], list[str]]:
    return {(t["blocker_id"], t["blocked_id"]): t["sources"] for t in data["ties"]}


async def test_graph_payload(client, seeded):
    data = await graph(client)
    nodes = {n["number"]: n for n in data["nodes"]}
    assert {number: n["state"] for number, n in nodes.items()} == {
        11: "ready", 12: "blocked", 13: "blocked", 14: "done", 15: "standalone",
        17: "blocked", 90: "ready",
    }
    assert sources(data) == {
        (1, 2): ["github"], (2, 3): ["text"], (4, 3): ["text"], (8, 7): ["text"],
    }
    assert nodes[90]["external_repo"] == "o/Other"
    assert nodes[11]["external_repo"] is None
    assert (nodes[12]["issue_type"], nodes[12]["readiness_score"]) == ("bug", 80)
    assert (nodes[13]["open_blockers"], nodes[13]["total_blockers"]) == (1, 2)
    assert nodes[11]["unblocks"] == 1
    assert data["longest_chain"] == [1, 2, 3]
    assert data["parents"] == [{"parent_id": 1, "child_id": 5}]
    assert data["github_synced_at"] is None


async def test_unknown_repository(client, clean_db):
    assert (await client.get("/repositories/1/dependencies")).status_code == 404


async def test_add_then_remove_local_tie(client, seeded):
    tie = {"blocker_id": 3, "blocked_id": 5}
    assert (await client.post("/dependencies", json=tie)).status_code == 204
    assert sources(await graph(client))[(3, 5)] == ["user"]
    assert (await client.post("/dependencies", json=tie)).status_code == 409
    assert (await client.delete("/dependencies/3/5")).status_code == 204
    assert (3, 5) not in sources(await graph(client))
    assert (await client.delete("/dependencies/3/5")).status_code == 404


@pytest.mark.parametrize(
    ("blocker", "blocked", "status", "detail"),
    [
        (3, 1, 409, "loop"),
        (1, 1, 409, "itself"),
        (1, 4, 409, "not an open issue"),
        (1, 6, 409, "not an open issue"),
        (1, 777, 404, "Unknown issue"),
    ],
)
async def test_add_rejects(client, seeded, blocker, blocked, status, detail):
    response = await client.post(
        "/dependencies", json={"blocker_id": blocker, "blocked_id": blocked}
    )
    assert response.status_code == status
    assert detail in response.json()["detail"]


async def test_dismissed_mention_stays_gone_until_added_back(client, seeded):
    assert (await client.delete("/dependencies/2/3")).status_code == 204
    assert (2, 3) not in sources(await graph(client))
    await client.post("/dependencies", json={"blocker_id": 2, "blocked_id": 3})
    assert sources(await graph(client))[(2, 3)] == ["user", "text"]


async def test_github_tie_is_not_removed_locally(client, seeded):
    response = await client.delete("/dependencies/1/2")
    assert response.status_code == 409
    assert (1, 2) in sources(await graph(client))


def _token_route():
    respx.post("https://api.github.com/app/installations/42/access_tokens").mock(
        return_value=httpx.Response(
            201, json={"token": "ghs_test", "expires_at": "2099-01-01T00:00:00Z"}
        )
    )


@respx.mock
async def test_push_creates_github_link(client, seeded, app_creds):  # noqa: F811
    _token_route()
    route = respx.post(LINKS).mock(return_value=httpx.Response(201, json={}))
    await client.post("/dependencies", json={"blocker_id": 5, "blocked_id": 2})
    assert not route.called  # adding a tie never writes to GitHub by itself
    assert (await client.put("/dependencies/5/2/github")).status_code == 204
    assert json.loads(route.calls.last.request.content) == {"issue_id": 5}
    assert sources(await graph(client))[(5, 2)] == ["github"]
    assert (await client.put("/dependencies/5/2/github")).status_code == 409


@respx.mock
async def test_push_failure_keeps_tie_local(client, seeded, app_creds):  # noqa: F811
    _token_route()
    respx.post(LINKS).mock(return_value=httpx.Response(403, json={}))
    await client.post("/dependencies", json={"blocker_id": 5, "blocked_id": 2})
    response = await client.put("/dependencies/5/2/github")
    assert response.status_code == 502
    assert "Issues: write" in response.json()["detail"]
    assert sources(await graph(client))[(5, 2)] == ["user"]


@pytest.mark.parametrize("github_status", [200, 404])
@respx.mock
async def test_unlink_removes_github_link(client, seeded, app_creds, github_status):  # noqa: F811
    _token_route()
    route = respx.delete(f"{LINKS}/1").mock(return_value=httpx.Response(github_status, json={}))
    assert (await client.delete("/dependencies/1/2/github")).status_code == 204
    assert route.called
    assert (1, 2) not in sources(await graph(client))


@respx.mock
async def test_unlink_failure_keeps_link(client, seeded, app_creds):  # noqa: F811
    _token_route()
    respx.delete(f"{LINKS}/1").mock(return_value=httpx.Response(500, json={}))
    assert (await client.delete("/dependencies/1/2/github")).status_code == 502
    assert (1, 2) in sources(await graph(client))


async def test_logic_views_can_be_saved(client, seeded):
    response = await client.post(
        "/views", json={"name": "Bugs", "view_kind": "logic", "repository_id": 500}
    )
    assert response.status_code == 201
````

- [ ] **Step 2: Run it.** Expected: 404s and an import error.
- [ ] **Step 3: Add the two GitHub helpers to `client.py`**, after `installation_patch`:

```python
async def installation_post(
    client: httpx.AsyncClient, installation_id: int, path: str, json: dict[str, Any]
) -> None:
    token = await get_installation_token(installation_id, client)
    resp = await client.post(path, json=json, headers={"Authorization": f"Bearer {token}"})
    _check_rate_limit(resp)
    resp.raise_for_status()


async def installation_delete(
    client: httpx.AsyncClient, installation_id: int, path: str
) -> None:
    token = await get_installation_token(installation_id, client)
    resp = await client.delete(path, headers={"Authorization": f"Bearer {token}"})
    _check_rate_limit(resp)
    resp.raise_for_status()
```

- [ ] **Step 4: Add the service**

`backend/app/dependencies/service.py`:

````python
"""Combine GitHub links, inferred mentions and the user's edits into one set of ties."""

from dataclasses import dataclass, field

import httpx
from sqlalchemy import delete, func, or_, select, tuple_
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.graph import Tie, reachable, successors_of
from app.dependencies.text import IssueRef, parse_ties
from app.github.client import (
    GitHubRateLimited,
    installation_delete,
    installation_post,
    make_http_client,
)
from app.models import Issue, IssueDependency, IssueDependencyOverride, Repository


class TieNotFound(Exception):
    pass


class TieConflict(Exception):
    pass


class TieWriteError(Exception):
    pass


@dataclass
class TieInfo:
    sources: list[str] = field(default_factory=list)  # any of: github, user, text
    excerpt: str | None = None


@dataclass
class RepoTies:
    ties: dict[Tie, TieInfo]
    issues: dict[int, Issue]  # every open issue in the repo plus both ends of every tie


async def _resolve_refs(
    session: AsyncSession, refs: set[tuple[str, int]]
) -> dict[tuple[str, int], Issue]:
    if not refs:
        return {}
    repo_name = func.lower(Repository.full_name)
    rows = await session.execute(
        select(repo_name, Issue)
        .join(Repository, Repository.id == Issue.repository_id)
        .where(tuple_(repo_name, Issue.number).in_(sorted(refs)))
    )
    return {(name, issue.number): issue for name, issue in rows}


async def _inferred_ties(
    session: AsyncSession, repo: Repository, open_issues: list[Issue]
) -> tuple[dict[Tie, str], dict[int, Issue]]:
    home = repo.full_name.lower()

    def key(ref: IssueRef | None, author: Issue) -> tuple[str, int]:
        return (home, author.number) if ref is None else (ref.repo or home, ref.number)

    mentions = [
        (key(tie.blocker, issue), key(tie.blocked, issue), tie.excerpt)
        for issue in open_issues
        for tie in parse_ties(issue.body)
    ]
    resolved = await _resolve_refs(
        session, {ref for blocker, blocked, _ in mentions for ref in (blocker, blocked)}
    )
    ties: dict[Tie, str] = {}
    issues: dict[int, Issue] = {}
    for blocker_ref, blocked_ref, excerpt in mentions:
        blocker, blocked = resolved.get(blocker_ref), resolved.get(blocked_ref)
        if blocker is None or blocked is None or blocker.id == blocked.id:
            continue
        ties.setdefault((blocker.id, blocked.id), excerpt)
        issues |= {blocker.id: blocker, blocked.id: blocked}
    return ties, issues


async def load_ties(session: AsyncSession, repo: Repository) -> RepoTies:
    """Every tie touching the repo whose blocked issue is still open."""
    open_issues = list(
        (
            await session.execute(
                select(Issue).where(
                    Issue.repository_id == repo.id,
                    Issue.state == "open",
                    Issue.is_pull_request.is_(False),
                )
            )
        ).scalars()
    )
    inferred, issues = await _inferred_ties(session, repo, open_issues)
    issues |= {issue.id: issue for issue in open_issues}

    in_repo = select(Issue.id).where(Issue.repository_id == repo.id)
    mirrored = (
        await session.execute(
            select(IssueDependency).where(
                or_(
                    IssueDependency.blocked_issue_id.in_(in_repo),
                    IssueDependency.blocker_issue_id.in_(in_repo),
                )
            )
        )
    ).scalars()
    overrides = (
        await session.execute(
            select(IssueDependencyOverride).where(
                or_(
                    IssueDependencyOverride.blocked_issue_id.in_(in_repo),
                    IssueDependencyOverride.blocker_issue_id.in_(in_repo),
                )
            )
        )
    ).scalars()

    ties: dict[Tie, TieInfo] = {}
    for row in mirrored:
        ties.setdefault((row.blocker_issue_id, row.blocked_issue_id), TieInfo()).sources.append(
            "github"
        )
    dismissed: set[Tie] = set()
    for row in overrides:
        tie = (row.blocker_issue_id, row.blocked_issue_id)
        if row.action == "added":
            ties.setdefault(tie, TieInfo()).sources.append("user")
        else:
            dismissed.add(tie)
    for tie, excerpt in inferred.items():
        if tie in dismissed:
            continue
        info = ties.setdefault(tie, TieInfo())
        info.sources.append("text")
        info.excerpt = excerpt

    missing = {id_ for tie in ties for id_ in tie} - issues.keys()
    if missing:
        rows = await session.execute(select(Issue).where(Issue.id.in_(missing)))
        issues |= {issue.id: issue for issue in rows.scalars()}
    live = {tie: info for tie, info in ties.items() if issues[tie[1]].state == "open"}
    return RepoTies(ties=live, issues=issues)


async def _issue_with_repo(session: AsyncSession, issue_id: int) -> tuple[Issue, Repository]:
    row = (
        await session.execute(
            select(Issue, Repository)
            .join(Repository, Repository.id == Issue.repository_id)
            .where(Issue.id == issue_id)
        )
    ).first()
    if row is None:
        raise TieNotFound("Unknown issue")
    return row[0], row[1]


async def _set_override(session: AsyncSession, tie: Tie, action: str) -> None:
    await session.execute(
        pg_insert(IssueDependencyOverride)
        .values(blocker_issue_id=tie[0], blocked_issue_id=tie[1], action=action)
        .on_conflict_do_update(
            index_elements=["blocked_issue_id", "blocker_issue_id"], set_={"action": action}
        )
    )


async def _clear_override(session: AsyncSession, tie: Tie) -> None:
    await session.execute(
        delete(IssueDependencyOverride).where(
            IssueDependencyOverride.blocker_issue_id == tie[0],
            IssueDependencyOverride.blocked_issue_id == tie[1],
        )
    )


async def _existing_tie(session: AsyncSession, tie: Tie) -> tuple[TieInfo, Issue, Repository]:
    blocked, repo = await _issue_with_repo(session, tie[1])
    info = (await load_ties(session, repo)).ties.get(tie)
    if info is None:
        raise TieNotFound("These issues are not tied")
    return info, blocked, repo


async def add_tie(session: AsyncSession, blocker_id: int, blocked_id: int) -> None:
    if blocker_id == blocked_id:
        raise TieConflict("An issue can't block itself")
    blocker, _ = await _issue_with_repo(session, blocker_id)
    blocked, repo = await _issue_with_repo(session, blocked_id)
    if blocked.state != "open" or blocked.is_pull_request:
        raise TieConflict(f"#{blocked.number} is not an open issue")
    ties = set((await load_ties(session, repo)).ties)
    if (blocker_id, blocked_id) in ties:
        raise TieConflict("Those issues are already tied")
    if blocker_id in reachable(successors_of(ties), blocked_id):
        raise TieConflict(
            f"#{blocked.number} already comes before #{blocker.number}, so this would make a loop"
        )
    await _set_override(session, (blocker_id, blocked_id), "added")
    await session.commit()


async def _forget_locally(session: AsyncSession, tie: Tie, info: TieInfo) -> None:
    """Drop our copy; a tie still written in an issue body has to stay dismissed."""
    if "text" in info.sources:
        await _set_override(session, tie, "dismissed")
    else:
        await _clear_override(session, tie)


async def remove_tie(session: AsyncSession, blocker_id: int, blocked_id: int) -> None:
    tie = (blocker_id, blocked_id)
    info, _, _ = await _existing_tie(session, tie)
    if "github" in info.sources:
        raise TieConflict("This tie is linked on GitHub; remove it there")
    await _forget_locally(session, tie, info)
    await session.commit()


def _links_path(repo: Repository, blocked: Issue) -> str:
    return f"/repos/{repo.full_name}/issues/{blocked.number}/dependencies/blocked_by"


async def push_tie(session: AsyncSession, blocker_id: int, blocked_id: int) -> None:
    """Create the link on GitHub. Only ever called from an explicit user action."""
    tie = (blocker_id, blocked_id)
    info, blocked, repo = await _existing_tie(session, tie)
    if "github" in info.sources:
        raise TieConflict("This tie is already linked on GitHub")
    try:
        async with make_http_client() as client:
            await installation_post(
                client, repo.installation_id, _links_path(repo, blocked), {"issue_id": blocker_id}
            )
    except (httpx.HTTPError, GitHubRateLimited) as exc:
        raise TieWriteError(
            f"GitHub rejected the link; ensure the App has Issues: write permission ({exc})"
        ) from exc
    await session.execute(
        pg_insert(IssueDependency)
        .values(blocker_issue_id=blocker_id, blocked_issue_id=blocked_id)
        .on_conflict_do_nothing()
    )
    await _clear_override(session, tie)
    await session.commit()


async def unlink_tie(session: AsyncSession, blocker_id: int, blocked_id: int) -> None:
    """Remove the link on GitHub. Only ever called from an explicit user action."""
    tie = (blocker_id, blocked_id)
    info, blocked, repo = await _existing_tie(session, tie)
    if "github" not in info.sources:
        raise TieConflict("This tie is not linked on GitHub")
    try:
        async with make_http_client() as client:
            await installation_delete(
                client, repo.installation_id, f"{_links_path(repo, blocked)}/{blocker_id}"
            )
    except httpx.HTTPStatusError as exc:
        # 404/410: someone already removed it on GitHub, which is the goal.
        if exc.response.status_code not in (404, 410):
            raise TieWriteError(f"GitHub rejected the removal ({exc})") from exc
    except (httpx.HTTPError, GitHubRateLimited) as exc:
        raise TieWriteError(f"GitHub rejected the removal ({exc})") from exc
    await session.execute(
        delete(IssueDependency).where(
            IssueDependency.blocker_issue_id == blocker_id,
            IssueDependency.blocked_issue_id == blocked_id,
        )
    )
    await _forget_locally(session, tie, info)
    await session.commit()
````

- [ ] **Step 5: Add the router**, include it in `main.py` next to the others (alphabetical), and add `"logic"` to `VIEW_KINDS` in `views.py`.

`backend/app/routers/dependencies.py`:

````python
from collections.abc import Awaitable
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_session
from app.dependencies import service
from app.dependencies.graph import analyze
from app.models import IssueClassification, IssueParent, IssueReadiness, Repository

router = APIRouter(tags=["dependencies"])


class DependencyNodeOut(BaseModel):
    issue_id: int
    number: int
    title: str
    external_repo: str | None  # set only when the issue lives in another repository
    is_pull_request: bool
    state: Literal["done", "loop", "blocked", "ready", "standalone"]
    issue_type: str | None
    readiness_score: int | None
    open_blockers: int
    total_blockers: int
    unblocks: int


class DependencyTieOut(BaseModel):
    blocker_id: int
    blocked_id: int
    sources: list[str]
    excerpt: str | None
    loop: bool
    implied: bool


class ParentLinkOut(BaseModel):
    parent_id: int
    child_id: int


class DependenciesOut(BaseModel):
    nodes: list[DependencyNodeOut]
    ties: list[DependencyTieOut]
    parents: list[ParentLinkOut]
    longest_chain: list[int]
    github_synced_at: datetime | None


class TieIn(BaseModel):
    blocker_id: int
    blocked_id: int


@router.get("/repositories/{repo_id}/dependencies", response_model=DependenciesOut)
async def repository_dependencies(
    repo_id: int, session: AsyncSession = Depends(get_session)
) -> DependenciesOut:
    repo = (
        await session.execute(select(Repository).where(Repository.id == repo_id))
    ).scalar_one_or_none()
    if repo is None:
        raise HTTPException(status_code=404, detail="Unknown repository")
    loaded = await service.load_ties(session, repo)
    tied = {id_ for tie in loaded.ties for id_ in tie}
    issues = {
        id_: issue
        for id_, issue in loaded.issues.items()
        if id_ in tied
        or (issue.repository_id == repo_id and issue.state == "open" and not issue.is_pull_request)
    }
    open_ids = {id_ for id_, issue in issues.items() if issue.state == "open"}
    analysis = analyze(open_ids, issues.keys() - open_ids, set(loaded.ties))

    types = dict(
        (
            await session.execute(
                select(IssueClassification.issue_id, IssueClassification.issue_type).where(
                    IssueClassification.issue_id.in_(issues)
                )
            )
        ).tuples().all()
    )
    scores = dict(
        (
            await session.execute(
                select(IssueReadiness.issue_id, IssueReadiness.score).where(
                    IssueReadiness.issue_id.in_(issues)
                )
            )
        ).tuples().all()
    )
    other_repos = {i.repository_id for i in issues.values()} - {repo_id}
    repo_names = dict(
        (
            await session.execute(
                select(Repository.id, Repository.full_name).where(Repository.id.in_(other_repos))
            )
        ).tuples().all()
    )
    parents = (
        await session.execute(
            select(IssueParent).where(
                IssueParent.issue_id.in_(issues), IssueParent.parent_issue_id.in_(issues)
            )
        )
    ).scalars()

    nodes = [
        DependencyNodeOut(
            issue_id=id_,
            number=issue.number,
            title=issue.title,
            external_repo=repo_names.get(issue.repository_id),
            is_pull_request=issue.is_pull_request,
            state=analysis.states[id_],
            issue_type=types.get(id_),
            readiness_score=scores.get(id_),
            open_blockers=sum(1 for a, b in loaded.ties if b == id_ and a in open_ids),
            total_blockers=sum(1 for _, b in loaded.ties if b == id_),
            unblocks=sum(1 for a, _ in loaded.ties if a == id_),
        )
        for id_, issue in sorted(issues.items(), key=lambda item: (item[1].number, item[0]))
    ]
    ties = [
        DependencyTieOut(
            blocker_id=tie[0],
            blocked_id=tie[1],
            sources=info.sources,
            excerpt=info.excerpt,
            loop=tie in analysis.loop_ties,
            implied=tie in analysis.implied_ties,
        )
        for tie, info in sorted(loaded.ties.items())
    ]
    return DependenciesOut(
        nodes=nodes,
        ties=ties,
        parents=[
            ParentLinkOut(parent_id=row.parent_issue_id, child_id=row.issue_id) for row in parents
        ],
        longest_chain=analysis.longest_chain,
        github_synced_at=repo.dependencies_synced_at,
    )


async def _run(action: Awaitable[None]) -> Response:
    try:
        await action
    except service.TieNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except service.TieConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except service.TieWriteError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return Response(status_code=204)


@router.post("/dependencies", status_code=204)
async def add_dependency(body: TieIn, session: AsyncSession = Depends(get_session)) -> Response:
    return await _run(service.add_tie(session, body.blocker_id, body.blocked_id))


@router.delete("/dependencies/{blocker_id}/{blocked_id}", status_code=204)
async def remove_dependency(
    blocker_id: int, blocked_id: int, session: AsyncSession = Depends(get_session)
) -> Response:
    return await _run(service.remove_tie(session, blocker_id, blocked_id))


@router.put("/dependencies/{blocker_id}/{blocked_id}/github", status_code=204)
async def link_on_github(
    blocker_id: int, blocked_id: int, session: AsyncSession = Depends(get_session)
) -> Response:
    return await _run(service.push_tie(session, blocker_id, blocked_id))


@router.delete("/dependencies/{blocker_id}/{blocked_id}/github", status_code=204)
async def unlink_on_github(
    blocker_id: int, blocked_id: int, session: AsyncSession = Depends(get_session)
) -> Response:
    return await _run(service.unlink_tie(session, blocker_id, blocked_id))
````

- [ ] **Step 6: Run** the new test file, `tests/test_api_views.py` and `uv run ruff check .`, then the full suite once.
- [ ] **Step 7: Commit** `feat: dependency graph API with local edits and explicit GitHub links`

### Task 4: Logic tab

**Files:**
- Create in `frontend/src/app/plan/logic/`: `page.tsx`, `logic-client.tsx`, `logic-canvas.tsx`, `tie-popover.tsx`, `logic-layout.ts`, `logic-types.ts`
- Modify: `frontend/src/components/issue-detail-panel.tsx`, `frontend/src/app/plan/plan-tabs.tsx`, `frontend/src/components/sidenav.tsx`, `frontend/src/lib/views.ts`, `frontend/e2e/global-setup.ts`, `frontend/e2e/shell.spec.ts`
- Test: `frontend/e2e/logic.spec.ts`

**Interfaces:**
- Consumes: the Task 3 endpoints (stubbed in e2e)

- [ ] **Step 1: Write the test**

`frontend/e2e/logic.spec.ts`:

````ts
import { expect, test, type Page } from "@playwright/test";
import { chainOf, layoutLogic } from "../src/app/plan/logic/logic-layout";

const node = (id: number, state: string, over: Record<string, unknown> = {}) => ({
  issue_id: id,
  number: id + 10,
  title: `Issue ${id + 10}`,
  external_repo: null,
  is_pull_request: false,
  state,
  issue_type: "feature",
  readiness_score: 85,
  open_blockers: state === "blocked" ? 1 : 0,
  total_blockers: state === "blocked" ? 1 : 0,
  unblocks: 0,
  ...over,
});

const tie = (from: number, to: number, over: Record<string, unknown> = {}) => ({
  blocker_id: from,
  blocked_id: to,
  sources: ["github"],
  excerpt: null,
  loop: false,
  implied: false,
  ...over,
});

const payload = {
  nodes: [
    node(1, "ready", { unblocks: 2 }),
    node(2, "blocked", { issue_type: "bug", unblocks: 1 }),
    node(3, "blocked", { open_blockers: 2, total_blockers: 3 }),
    node(4, "done"),
    node(5, "standalone", { issue_type: "bug" }),
    node(6, "standalone"),
    node(7, "loop"),
    node(8, "loop"),
  ],
  ties: [
    tie(1, 2),
    tie(2, 3, { sources: ["text"], excerpt: "Depends on: #12" }),
    tie(1, 3, { implied: true }),
    tie(4, 3),
    tie(7, 8, { loop: true }),
    tie(8, 7, { loop: true }),
  ],
  parents: [{ parent_id: 6, child_id: 5 }],
  longest_chain: [1, 2, 3],
  github_synced_at: "2026-12-23T00:00:00Z",
};

type Call = { method: string; path: string; body: unknown };

async function openLogic(page: Page, { search = "", data = payload as unknown, status = 204 } = {}) {
  const calls: Call[] = [];
  await page.route(/\/api\/backend\/repositories$/, (route) =>
    route.fulfill({ json: [{ id: 500, full_name: "octo/app" }] }),
  );
  await page.route(/\/api\/backend\/views$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/backend\/repositories\/500\/dependencies$/, (route) =>
    route.fulfill({ json: data }),
  );
  await page.route(/\/api\/backend\/dependencies(\/.*)?$/, (route) => {
    const request = route.request();
    calls.push({
      method: request.method(),
      path: new URL(request.url()).pathname.replace("/api/backend", ""),
      body: request.postDataJSON(),
    });
    return status === 204
      ? route.fulfill({ status })
      : route.fulfill({ status, json: { detail: "this would make a loop" } });
  });
  await page.goto(`/plan/logic?repo_id=500${search}`);
  return calls;
}

test("layout puts issues after their blockers and survives loops", () => {
  const { positions, columns } = layoutLogic(
    [1, 2, 3, 7, 8],
    [
      { from: 1, to: 2 },
      { from: 2, to: 3 },
      { from: 1, to: 3 },
      { from: 7, to: 8 },
      { from: 8, to: 7 },
    ],
  );
  expect(columns).toBe(3);
  expect(positions.get(1)!.x).toBeLessThan(positions.get(2)!.x);
  expect(positions.get(2)!.x).toBeLessThan(positions.get(3)!.x);
  expect(new Set([...positions.values()].map((p) => `${p.x},${p.y}`)).size).toBe(5);
});

test("chainOf follows both directions but not siblings", () => {
  const arrows = [
    { from: 1, to: 2 },
    { from: 2, to: 3 },
    { from: 1, to: 9 },
  ];
  expect([...chainOf(2, arrows)].sort()).toEqual([1, 2, 3]);
});

test("shows ready, waiting, loops, the longest chain and standalone issues", async ({ page }) => {
  await openLogic(page);
  await expect(page.getByTestId("node-11")).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("node-13")).toContainText("Waiting on 2");
  await expect(page.getByTestId("node-17")).toContainText("In a loop");
  await expect(page.getByTestId("tie-1-2")).toHaveAttribute("data-tone", "chain");
  await expect(page.getByTestId("tie-7-8")).toHaveAttribute("data-tone", "loop");
  await expect(page.getByTestId("logic-longest")).toHaveText("Longest chain: 3 issues");
  await expect(page.getByTestId("logic-summary")).toHaveText(
    "1 ready · 2 waiting · 2 standalone · 2 in a loop",
  );
  await expect(page.getByTestId("standalone-15")).toBeVisible();
  await expect(page.getByTestId("node-15")).toHaveCount(0);
});

test("finished, implied and sub-issue lines are opt-in", async ({ page }) => {
  await openLogic(page);
  await expect(page.getByTestId("node-11")).toBeVisible();
  await expect(page.getByTestId("node-14")).toHaveCount(0);
  await expect(page.getByTestId("tie-1-3")).toHaveCount(0);
  await page.getByTestId("toggle-done").click();
  await expect(page.getByTestId("node-14")).toBeVisible();
  await page.getByTestId("toggle-implied").click();
  await expect(page.getByTestId("tie-1-3")).toHaveCount(1);
  await page.getByTestId("toggle-subissues").click();
  await expect(page.getByTestId("subissue-5")).toHaveCount(1);
  await expect(page.getByTestId("node-15")).toBeVisible();
});

test("type filter dims the graph and narrows the standalone list", async ({ page }) => {
  await openLogic(page, { search: "&types=bug" });
  await expect(page.getByTestId("node-11")).toHaveAttribute("data-dim", "true");
  await expect(page.getByTestId("node-12")).not.toHaveAttribute("data-dim", "true");
  await expect(page.getByTestId("standalone-15")).toBeVisible();
  await expect(page.getByTestId("standalone-16")).toHaveCount(0);
});

test("selecting an issue fades everything outside its chain", async ({ page }) => {
  await openLogic(page);
  await page.getByTestId("node-12").click();
  await expect(page.getByTestId("node-17")).toHaveAttribute("data-dim", "true");
  await expect(page.getByTestId("node-13")).not.toHaveAttribute("data-dim", "true");
  await expect(page.getByTestId("issue-detail-panel")).toBeVisible();
});

test("dragging from a dot adds a local tie", async ({ page }) => {
  const calls = await openLogic(page);
  await page.getByTestId("node-11").hover();
  const from = (await page.getByTestId("port-11").boundingBox())!;
  const to = (await page.getByTestId("node-17").boundingBox())!;
  await page.mouse.move(from.x + 8, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + 20, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() => calls)
    .toEqual([
      { method: "POST", path: "/dependencies", body: { blocker_id: 1, blocked_id: 7 } },
    ]);
});

test("a rejected tie shows the reason", async ({ page }) => {
  await openLogic(page, { status: 409 });
  await page.getByTestId("tie-2-3").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("tie-remove").click();
  await expect(page.getByTestId("tie-error")).toHaveText("this would make a loop");
});

test("an inferred tie shows its evidence and needs a confirm before GitHub", async ({ page }) => {
  const calls = await openLogic(page);
  await page.getByTestId("tie-2-3").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tie-popover")).toContainText("Depends on: #12");
  await page.getByTestId("tie-github").click();
  expect(calls).toEqual([]);
  await page.getByTestId("tie-github-confirm").click();
  await expect
    .poll(() => calls)
    .toEqual([{ method: "PUT", path: "/dependencies/2/3/github", body: null }]);
});

test("a GitHub link can only be removed on GitHub", async ({ page }) => {
  const calls = await openLogic(page);
  await page.getByTestId("tie-1-2").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tie-remove")).toHaveCount(0);
  await page.getByTestId("tie-github").click();
  await page.getByTestId("tie-github-confirm").click();
  await expect
    .poll(() => calls)
    .toEqual([{ method: "DELETE", path: "/dependencies/1/2/github", body: null }]);
});

test("a repository without ties explains how to add them", async ({ page }) => {
  await openLogic(page, {
    data: { ...payload, nodes: [node(5, "standalone")], ties: [], parents: [], longest_chain: [] },
  });
  await expect(page.getByTestId("logic-empty")).toContainText("Depends on #12");
  await expect(page.getByTestId("standalone-15")).toBeVisible();
});
````

- [ ] **Step 2: Wire up the route everywhere the board is registered** (grep for `plan/board` in `src` and `e2e`):
  - `plan-tabs.tsx`, `sidenav.tsx` children: `{ label: "Logic", href: "/plan/logic" }` after Board
  - `sidenav.tsx` `canonicalSearch`: treat `/plan/logic` like `/plan/matrix`
  - `views.ts`: a `logic` kind, label `Logic`, same filter helpers as `matrix`, route `/plan/logic`
  - `global-setup.ts` and `shell.spec.ts` route lists (h1 is `Plan`)
  - `issue-detail-panel.tsx`: optional prop `backLabel = "← Queue"`, rendered in the back button
- [ ] **Step 3: Add the page**

`frontend/src/app/plan/logic/page.tsx`:

````tsx
import { Suspense } from "react";
import { LogicClient } from "./logic-client";

export default function LogicPage() {
  return (
    <Suspense fallback={null}>
      <LogicClient />
    </Suspense>
  );
}
````

`frontend/src/app/plan/logic/logic-types.ts`:

````ts
export type NodeState = "done" | "loop" | "blocked" | "ready" | "standalone";

export type LogicNode = {
  issue_id: number;
  number: number;
  title: string;
  external_repo: string | null;
  is_pull_request: boolean;
  state: NodeState;
  issue_type: string | null;
  readiness_score: number | null;
  open_blockers: number;
  total_blockers: number;
  unblocks: number;
};

export type LogicTie = {
  blocker_id: number;
  blocked_id: number;
  sources: ("github" | "user" | "text")[];
  excerpt: string | null;
  loop: boolean;
  implied: boolean;
};

export type LogicPayload = {
  nodes: LogicNode[];
  ties: LogicTie[];
  parents: { parent_id: number; child_id: number }[];
  longest_chain: number[];
  github_synced_at: string | null;
};

export const tieKey = (from: number, to: number) => `${from}-${to}`;

/** "#12", or "owner/repo#12" for an issue in another repository. */
export const nodeRef = (node: LogicNode) => `${node.external_repo ?? ""}#${node.number}`;

/** One line under the title saying where the issue stands. */
export function nodeStatus(node: LogicNode): string {
  const unblocks = node.unblocks ? ` · unblocks ${node.unblocks}` : "";
  switch (node.state) {
    case "done":
      return "Done";
    case "loop":
      return "In a loop";
    case "blocked":
      return `Waiting on ${node.open_blockers}${unblocks}`;
    default:
      return `Ready${unblocks}`;
  }
}
````

`frontend/src/app/plan/logic/logic-layout.ts`:

````ts
export const NODE_WIDTH = 184;
export const NODE_HEIGHT = 58;
const GAP_X = 64;
const GAP_Y = 14;
const GROUP_GAP = 26;
const PAD = 20;
export const HEADER_HEIGHT = 28;

export type Arrow = { from: number; to: number };
export type Point = { x: number; y: number };
export type LogicLayout = {
  positions: Map<number, Point>;
  width: number;
  height: number;
  columns: number;
};

export const columnX = (column: number) => PAD + column * (NODE_WIDTH + GAP_X);

function connectedGroups(ids: number[], arrows: Arrow[]): number[][] {
  const neighbours = new Map<number, number[]>(ids.map((id) => [id, []]));
  for (const { from, to } of arrows) {
    neighbours.get(from)?.push(to);
    neighbours.get(to)?.push(from);
  }
  const seen = new Set<number>();
  const groups: number[][] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const group = [id];
    for (let i = 0; i < group.length; i += 1) {
      for (const next of neighbours.get(group[i]) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        group.push(next);
      }
    }
    groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length);
}

/**
 * Left-to-right layout: an issue sits one column after its last blocker, and
 * unrelated groups stack vertically so their arrows never cross.
 */
export function layoutLogic(ids: number[], allArrows: Arrow[]): LogicLayout {
  const known = new Set(ids);
  const arrows = allArrows.filter((a) => known.has(a.from) && known.has(a.to));
  const blockers = new Map<number, number[]>(ids.map((id) => [id, []]));
  for (const { from, to } of arrows) blockers.get(to)?.push(from);

  const depths = new Map<number, number>();
  const visiting = new Set<number>();
  const depthOf = (id: number): number => {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    visiting.add(id);
    let depth = 0;
    for (const blocker of blockers.get(id) ?? []) {
      // A blocker still being visited closes a loop; ignore that arrow for depth.
      if (!visiting.has(blocker)) depth = Math.max(depth, depthOf(blocker) + 1);
    }
    visiting.delete(id);
    depths.set(id, depth);
    return depth;
  };
  ids.forEach(depthOf);

  const positions = new Map<number, Point>();
  let top = HEADER_HEIGHT + GROUP_GAP / 2;
  let columns = 0;
  for (const group of connectedGroups(ids, arrows)) {
    const byColumn: number[][] = [];
    for (const id of group) (byColumn[depthOf(id)] ??= []).push(id);
    const rows = new Map<number, number>();
    let tallest = 0;
    Array.from(byColumn, (column) => column ?? []).forEach((column, columnIndex) => {
      // Line each issue up with the average row of its blockers to limit crossings.
      const target = (id: number) => {
        const placed = (blockers.get(id) ?? []).flatMap((b) => rows.get(b) ?? []);
        return placed.length ? placed.reduce((sum, row) => sum + row, 0) / placed.length : 0;
      };
      const targets = new Map(column.map((id) => [id, target(id)]));
      column.sort((a, b) => targets.get(a)! - targets.get(b)! || a - b);
      column.forEach((id, row) => {
        rows.set(id, row);
        positions.set(id, { x: columnX(columnIndex), y: top + row * (NODE_HEIGHT + GAP_Y) });
      });
      tallest = Math.max(tallest, column.length);
    });
    columns = Math.max(columns, byColumn.length);
    top += tallest * (NODE_HEIGHT + GAP_Y) + GROUP_GAP;
  }
  return { positions, columns, width: columnX(columns) - GAP_X + PAD, height: top };
}

/** Every issue upstream or downstream of `start`, including itself. */
export function chainOf(start: number, arrows: Arrow[]): Set<number> {
  const chain = new Set([start]);
  const walk = (near: "from" | "to", far: "from" | "to") => {
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const id = queue.pop()!;
      for (const arrow of arrows) {
        if (arrow[near] !== id || seen.has(arrow[far])) continue;
        seen.add(arrow[far]);
        chain.add(arrow[far]);
        queue.push(arrow[far]);
      }
    }
  };
  walk("from", "to");
  walk("to", "from");
  return chain;
}

export function arrowPath(from: Point, to: Point): string {
  const x1 = from.x + NODE_WIDTH;
  const y1 = from.y + NODE_HEIGHT / 2;
  const y2 = to.y + NODE_HEIGHT / 2;
  const bend = to.x > x1 ? Math.max(28, (to.x - x1) / 2) : 60;
  return `M${x1},${y1} C${x1 + bend},${y1} ${to.x - bend},${y2} ${to.x},${y2}`;
}
````

`frontend/src/app/plan/logic/logic-canvas.tsx`:

````tsx
"use client";

import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  arrowPath,
  columnX,
  HEADER_HEIGHT,
  NODE_HEIGHT,
  NODE_WIDTH,
  type LogicLayout,
  type Point,
} from "./logic-layout";
import { nodeRef, nodeStatus, tieKey, type LogicNode, type LogicTie } from "./logic-types";

const NODE_TONE: Record<LogicNode["state"], string> = {
  ready: "border-(--type-question)",
  standalone: "border-(--type-question)",
  blocked: "border-(--color-border)",
  loop: "border-(--color-danger)",
  done: "border-(--color-border) border-dashed",
};

const STATUS_TONE: Record<LogicNode["state"], string> = {
  ready: "text-(--type-question)",
  standalone: "text-(--type-question)",
  blocked: "text-(--color-text-muted)",
  loop: "text-(--color-danger)",
  done: "text-(--color-text-muted)",
};

type Wire = { from: number; end: Point; over: number | null };

export function LogicCanvas({
  nodes,
  ties,
  subIssues,
  layout,
  chainKeys,
  focus,
  matches,
  selectedId,
  selectedTie,
  onSelectNode,
  onSelectTie,
  onConnect,
  children,
}: {
  nodes: LogicNode[];
  ties: LogicTie[];
  subIssues: { parent_id: number; child_id: number }[];
  layout: LogicLayout;
  /** tieKey()s on the longest chain. */
  chainKeys: Set<string>;
  /** Issues to keep bright, or null when nothing is selected. */
  focus: Set<number> | null;
  matches: (node: LogicNode) => boolean;
  selectedId: number | null;
  selectedTie: string | null;
  onSelectNode: (id: number | null) => void;
  onSelectTie: (tie: LogicTie, at: Point) => void;
  onConnect: (from: number, to: number) => void;
  /** Popover anchored in canvas coordinates. */
  children?: ReactNode;
}) {
  const canvas = useRef<HTMLDivElement>(null);
  const [wire, setWire] = useState<Wire | null>(null);
  const { positions, width, height, columns } = layout;
  const byId = new Map(nodes.map((node) => [node.issue_id, node]));

  const pointOf = (e: PointerEvent): Point => {
    const box = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const startWire = (e: PointerEvent<HTMLElement>, from: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setWire({ from, end: pointOf(e), over: null });
  };
  const moveWire = (e: PointerEvent) => {
    if (!wire) return;
    const target = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>("[data-logic-node]");
    const over = target ? Number(target.dataset.logicNode) : null;
    setWire({ ...wire, end: pointOf(e), over: over === wire.from ? null : over });
  };
  const endWire = () => {
    if (!wire) return;
    setWire(null);
    if (wire.over != null) onConnect(wire.from, wire.over);
  };

  const wireStart = wire ? positions.get(wire.from) : undefined;

  return (
    <div
      ref={canvas}
      className="relative"
      style={{ width, height }}
      data-testid="logic-canvas"
      onPointerMove={moveWire}
      onPointerUp={endWire}
      onPointerCancel={() => setWire(null)}
      onClick={(e) => {
        if (e.target === e.currentTarget) onSelectNode(null);
      }}
    >
      {Array.from({ length: columns }, (_, column) => (
        <div
          key={column}
          className="pointer-events-none absolute top-2 text-[10px] font-semibold tracking-[0.08em] text-(--color-text-muted) uppercase"
          style={{ left: columnX(column), height: HEADER_HEIGHT }}
        >
          Step {column + 1}
        </div>
      ))}

      <svg
        width={width}
        height={height}
        className="pointer-events-none absolute inset-0 overflow-visible"
      >
        <defs>
          {[
            ["muted", "var(--color-text-muted)"],
            ["chain", "var(--color-primary)"],
            ["loop", "var(--color-danger)"],
          ].map(([name, color]) => (
            <marker
              key={name}
              id={`logic-arrow-${name}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M0,0 L10,5 L0,10 z" fill={color} />
            </marker>
          ))}
        </defs>

        {subIssues.map(({ parent_id, child_id }) => {
          const from = positions.get(child_id);
          const to = positions.get(parent_id);
          if (!from || !to) return null;
          return (
            <path
              key={`sub-${child_id}`}
              data-testid={`subissue-${child_id}`}
              d={arrowPath(from, to)}
              fill="none"
              stroke="var(--color-text-muted)"
              strokeOpacity={0.5}
              strokeDasharray="2 4"
            />
          );
        })}

        {ties.map((tie) => {
          const from = positions.get(tie.blocker_id);
          const to = positions.get(tie.blocked_id);
          const blocker = byId.get(tie.blocker_id);
          const blocked = byId.get(tie.blocked_id);
          if (!from || !to || !blocker || !blocked) return null;
          const key = tieKey(tie.blocker_id, tie.blocked_id);
          const tone = tie.loop ? "loop" : chainKeys.has(key) ? "chain" : "muted";
          const stroke = {
            loop: "var(--color-danger)",
            chain: "var(--color-primary)",
            muted: "var(--color-text-muted)",
          }[tone];
          const dim = focus && !(focus.has(tie.blocker_id) && focus.has(tie.blocked_id));
          const inferred = tie.sources.length === 1 && tie.sources[0] === "text";
          const path = arrowPath(from, to);
          const select = () =>
            onSelectTie(tie, {
              x: (from.x + NODE_WIDTH + to.x) / 2,
              y: (from.y + to.y + NODE_HEIGHT) / 2,
            });
          return (
            <g key={key} opacity={dim ? 0.12 : 1}>
              <path
                d={path}
                fill="none"
                stroke={stroke}
                strokeWidth={selectedTie === key ? 3 : tone === "muted" ? 1.25 : 2.25}
                strokeOpacity={tone === "muted" ? 0.7 : 1}
                strokeDasharray={inferred ? "6 3" : undefined}
                markerEnd={`url(#logic-arrow-${tone})`}
              />
              <path
                d={path}
                fill="none"
                stroke="transparent"
                strokeWidth={14}
                className="pointer-events-auto cursor-pointer outline-none"
                style={{ pointerEvents: "stroke" }}
                role="button"
                tabIndex={0}
                aria-label={`${nodeRef(blocker)} blocks ${nodeRef(blocked)}`}
                data-testid={`tie-${key}`}
                data-tone={tone}
                onClick={select}
                onKeyDown={(e) => {
                  if (e.key === "Enter") select();
                }}
              />
            </g>
          );
        })}

        {wire && wireStart ? (
          <path
            d={`M${wireStart.x + NODE_WIDTH},${wireStart.y + NODE_HEIGHT / 2} L${wire.end.x},${wire.end.y}`}
            stroke="var(--color-primary)"
            strokeWidth={2}
            strokeDasharray="5 4"
            fill="none"
          />
        ) : null}
      </svg>

      {nodes.map((node) => {
        const at = positions.get(node.issue_id);
        if (!at) return null;
        const dim = (focus && !focus.has(node.issue_id)) || !matches(node);
        const selected = selectedId === node.issue_id;
        const target = wire?.over === node.issue_id;
        return (
          <div
            key={node.issue_id}
            data-logic-node={node.issue_id}
            className={`group absolute transition-opacity duration-150 ${dim ? "opacity-25" : ""}`}
            style={{ left: at.x, top: at.y, width: NODE_WIDTH, height: NODE_HEIGHT }}
          >
            <button
              type="button"
              data-testid={`node-${node.number}`}
              data-state={node.state}
              data-dim={dim ? "true" : undefined}
              aria-pressed={selected}
              title={`${nodeRef(node)} ${node.title}`}
              onClick={() => onSelectNode(selected ? null : node.issue_id)}
              className={`flex h-full w-full flex-col justify-between rounded-[10px] border border-l-[3px] px-2.5 py-1.5 text-left shadow-(--shadow-card) transition-all duration-150 ${NODE_TONE[node.state]} ${
                selected || target
                  ? "bg-(--flash) outline-2 outline-(--color-primary)"
                  : "bg-(--color-surface)"
              }`}
            >
              <span className="line-clamp-2 text-xs leading-tight">
                <span className="text-(--color-text-muted)">{nodeRef(node)}</span> {node.title}
              </span>
              <span className={`truncate text-[10px] ${STATUS_TONE[node.state]}`}>
                {node.is_pull_request ? "PR · " : ""}
                {nodeStatus(node)}
              </span>
            </button>
            <span
              title="Drag to the issue that has to wait for this one"
              data-testid={`port-${node.number}`}
              onPointerDown={(e) => startWire(e, node.issue_id)}
              className="absolute top-1/2 -right-2 size-4 -translate-y-1/2 cursor-crosshair touch-none rounded-full border-2 border-(--color-surface) bg-(--color-text-muted) opacity-40 transition-all duration-150 group-hover:bg-(--color-primary) group-hover:opacity-100"
            />
          </div>
        );
      })}

      {children}
    </div>
  );
}
````

`frontend/src/app/plan/logic/tie-popover.tsx`:

````tsx
"use client";

import { useState } from "react";
import { btn } from "../../../lib/ui";
import { nodeRef, type LogicNode, type LogicTie } from "./logic-types";

export type TieAction = "remove" | "link" | "unlink";

const SOURCE_TEXT: Record<LogicTie["sources"][number], string> = {
  github: "Linked on GitHub.",
  user: "Added in IssueLens.",
  text: "Read from an issue’s text:",
};

export function TiePopover({
  tie,
  blocker,
  blocked,
  at,
  busy,
  onAction,
  onClose,
}: {
  tie: LogicTie;
  blocker: LogicNode;
  blocked: LogicNode;
  at: { x: number; y: number };
  busy: boolean;
  onAction: (action: TieAction) => void;
  onClose: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const onGitHub = tie.sources.includes("github");
  const githubAction: TieAction = onGitHub ? "unlink" : "link";

  return (
    <div
      role="dialog"
      aria-label="Tie details"
      data-testid="tie-popover"
      className="absolute z-20 flex w-64 flex-col gap-2 rounded-[10px] border border-(--color-border) bg-(--color-surface) p-3 shadow-(--shadow-card)"
      style={{ left: at.x, top: at.y }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="font-medium">
          {nodeRef(blocker)} comes before {nodeRef(blocked)}
        </span>
        <button
          type="button"
          aria-label="Close"
          className="text-(--color-text-muted) hover:text-(--color-text)"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {tie.loop ? (
        <span className="text-(--color-danger)">
          Part of a loop: these issues wait on each other.
        </span>
      ) : null}
      {tie.sources.map((source) => (
        <span key={source} className="text-(--color-text-muted)">
          {SOURCE_TEXT[source]}
        </span>
      ))}
      {tie.excerpt ? (
        <q className="line-clamp-3 border-l-2 border-(--color-border) pl-2 text-(--color-text-muted)">
          {tie.excerpt}
        </q>
      ) : null}
      {confirming ? (
        <>
          <span>
            {onGitHub ? "Remove the link from" : "Add a “blocked by” link to"} {nodeRef(blocked)} on
            GitHub?
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              className={btn}
              disabled={busy}
              data-testid="tie-github-confirm"
              onClick={() => onAction(githubAction)}
            >
              {busy ? "Working…" : "Confirm"}
            </button>
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <div className="flex gap-2">
          <button
            type="button"
            className={btn}
            data-testid="tie-github"
            onClick={() => setConfirming(true)}
          >
            {onGitHub ? "Remove from GitHub" : "Add to GitHub"}
          </button>
          {onGitHub ? null : (
            <button
              type="button"
              className={btn}
              disabled={busy}
              data-testid="tie-remove"
              onClick={() => onAction("remove")}
            >
              Remove tie
            </button>
          )}
        </div>
      )}
    </div>
  );
}
````

`frontend/src/app/plan/logic/logic-client.tsx`:

````tsx
"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { FilterChips } from "../../../components/filter-chips";
import { IssueDetailPanel } from "../../../components/issue-detail-panel";
import { RightRail } from "../../../components/right-rail";
import { SaveViewButton } from "../../../components/save-view";
import { getJson, sendJson } from "../../../lib/api";
import {
  filtersToSearch,
  hasActiveFilters,
  matchesFilters,
  parseFilters,
  type MatrixFilters,
} from "../../../lib/matrix-filters";
import { card } from "../../../lib/ui";
import { PlanTabs } from "../plan-tabs";
import { LogicCanvas } from "./logic-canvas";
import { chainOf, layoutLogic, type Point } from "./logic-layout";
import { nodeRef, tieKey, type LogicPayload } from "./logic-types";
import { TiePopover, type TieAction } from "./tie-popover";

type Repo = { id: number; full_name: string };

type TieChange = { action: "add" | TieAction; from: number; to: number };

const EMPTY: LogicPayload = {
  nodes: [],
  ties: [],
  parents: [],
  longest_chain: [],
  github_synced_at: null,
};

function sendTieChange({ action, from, to }: TieChange): Promise<void> {
  const path = `/api/backend/dependencies/${from}/${to}`;
  if (action === "add") {
    return sendJson("/api/backend/dependencies", "POST", { blocker_id: from, blocked_id: to });
  }
  if (action === "remove") return sendJson(path, "DELETE");
  return sendJson(`${path}/github`, action === "link" ? "PUT" : "DELETE");
}

function Toggle({
  label,
  pressed,
  testId,
  title,
  onToggle,
}: {
  label: string;
  pressed: boolean;
  testId: string;
  title: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      data-testid={testId}
      title={title}
      onClick={onToggle}
      className={`rounded-lg border px-2.5 py-1.5 transition-all duration-150 ${
        pressed
          ? "border-transparent bg-(--accent-tint) font-medium text-(--color-primary)"
          : "border-(--color-border) bg-(--color-surface) text-(--color-text-muted) hover:text-(--color-text)"
      }`}
    >
      {label}
    </button>
  );
}

export function LogicClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const { data: repos, isPending: reposPending } = useQuery({
    queryKey: ["repositories"],
    queryFn: () => getJson<Repo[]>("/api/backend/repositories"),
  });
  const repoParam = searchParams.get("repo_id");
  const repoId = repoParam ? Number(repoParam) : (repos?.[0]?.id ?? null);
  const filters = parseFilters(searchParams);
  const logicKey = ["dependencies", repoId] as const;

  const { data, error, isPending } = useQuery({
    queryKey: logicKey,
    queryFn: () => getJson<LogicPayload>(`/api/backend/repositories/${repoId}/dependencies`),
    enabled: repoId != null,
    placeholderData: keepPreviousData,
  });
  const graph = data ?? EMPTY;

  const [showDone, setShowDone] = useState(false);
  const [showImplied, setShowImplied] = useState(false);
  const [showSubIssues, setShowSubIssues] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedTie, setSelectedTie] = useState<{ key: string; at: Point } | null>(null);

  const change = useMutation({
    mutationFn: sendTieChange,
    onSuccess: () => setSelectedTie(null),
    onSettled: () => queryClient.invalidateQueries({ queryKey: logicKey }),
  });

  const view = useMemo(() => {
    const byId = new Map(graph.nodes.map((node) => [node.issue_id, node]));
    const visible = (id: number) => showDone || byId.get(id)?.state !== "done";
    const ties = graph.ties.filter(
      (tie) =>
        (showImplied || !tie.implied) && visible(tie.blocker_id) && visible(tie.blocked_id),
    );
    const subIssues = showSubIssues ? graph.parents : [];
    const inSubIssue = new Set(subIssues.flatMap((p) => [p.parent_id, p.child_id]));
    const inGraph = graph.nodes.filter(
      (node) =>
        visible(node.issue_id) &&
        (node.state !== "standalone" || inSubIssue.has(node.issue_id)),
    );
    const standalone = graph.nodes.filter(
      (node) => node.state === "standalone" && !inSubIssue.has(node.issue_id),
    );
    const arrows = [
      ...ties.map((tie) => ({ from: tie.blocker_id, to: tie.blocked_id })),
      ...subIssues.map((p) => ({ from: p.child_id, to: p.parent_id })),
    ];
    const layout = layoutLogic(
      inGraph.map((node) => node.issue_id),
      arrows,
    );
    return { byId, ties, subIssues, inGraph, standalone, arrows, layout };
  }, [graph, showDone, showImplied, showSubIssues]);

  const chainKeys = useMemo(
    () =>
      new Set(graph.longest_chain.slice(1).map((id, i) => tieKey(graph.longest_chain[i], id))),
    [graph.longest_chain],
  );
  const focus =
    selectedId != null && view.layout.positions.has(selectedId)
      ? chainOf(selectedId, view.arrows)
      : null;

  const navigateWith = (nextRepoId: number | null, next: MatrixFilters) => {
    if (nextRepoId !== repoId) {
      setSelectedId(null);
      setSelectedTie(null);
      change.reset();
    }
    const search = filtersToSearch(nextRepoId, next);
    router.replace(search ? `/plan/logic?${search}` : "/plan/logic", { scroll: false });
  };

  const count = (state: string) => graph.nodes.filter((n) => n.state === state).length;
  const implied = graph.ties.filter((tie) => tie.implied).length;
  const standaloneShown = view.standalone.filter((node) => matchesFilters(node, filters));
  const openTie = selectedTie
    ? view.ties.find((tie) => tieKey(tie.blocker_id, tie.blocked_id) === selectedTie.key)
    : undefined;

  return (
    <div className="flex flex-col gap-4" data-testid="logic-content">
      <div className="flex items-baseline gap-3">
        <h1 className="text-lg font-semibold tracking-[-0.01em]">Plan</h1>
        <span className="text-(--color-text-muted)">What has to happen before what</span>
        <div className="grow" />
        <PlanTabs />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Repository"
          className="rounded-lg border border-(--color-border) bg-(--color-surface) px-2.5 py-1.5"
          value={repoId ?? ""}
          onChange={(e) => navigateWith(Number(e.target.value), filters)}
        >
          {(repos ?? []).map((repo) => (
            <option key={repo.id} value={repo.id}>
              {repo.full_name}
            </option>
          ))}
        </select>
        <FilterChips filters={filters} onChange={(next) => navigateWith(repoId, next)} />
        <SaveViewButton
          viewKind="logic"
          repositoryId={repoId}
          canSave={repoId != null && hasActiveFilters(filters)}
          filters={{ types: filters.types, readiness: filters.readiness }}
        />
      </div>

      {reposPending || (repoId != null && isPending) ? (
        <div className={`${card} px-6 py-16 text-center text-(--color-text-muted)`}>
          Loading dependencies…
        </div>
      ) : error ? (
        <div className={`${card} px-6 py-16 text-center`}>
          <div className="text-sm font-medium">Backend unavailable</div>
          <div className="pt-1.5 text-(--color-text-muted)">{error.message}</div>
        </div>
      ) : repos && repos.length === 0 ? (
        <div className={`${card} flex flex-col items-center gap-1.5 px-6 py-16 text-center`}>
          <div className="text-sm font-medium">No repositories connected</div>
          <Link className="pt-2 text-(--color-primary) hover:underline" href="/repositories">
            Go to Repositories →
          </Link>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span data-testid="logic-summary">
              <span className="text-(--type-question)">{count("ready")} ready</span>
              {" · "}
              {count("blocked")} waiting
              {" · "}
              {count("standalone")} standalone
              {count("loop") ? (
                <span className="text-(--color-danger)"> · {count("loop")} in a loop</span>
              ) : null}
            </span>
            {graph.longest_chain.length > 1 ? (
              <span className="text-(--color-primary)" data-testid="logic-longest">
                Longest chain: {graph.longest_chain.length} issues
              </span>
            ) : null}
            <div className="grow" />
            <Toggle
              label="Finished"
              testId="toggle-done"
              title="Show closed issues that were blocking open ones"
              pressed={showDone}
              onToggle={() => setShowDone(!showDone)}
            />
            <Toggle
              label={`Implied (${implied})`}
              testId="toggle-implied"
              title="Show ties already covered by a longer path"
              pressed={showImplied}
              onToggle={() => setShowImplied(!showImplied)}
            />
            <Toggle
              label={`Sub-issues (${graph.parents.length})`}
              testId="toggle-subissues"
              title="Show dotted lines from sub-issues to their parent"
              pressed={showSubIssues}
              onToggle={() => setShowSubIssues(!showSubIssues)}
            />
          </div>

          {change.isError ? (
            <div role="alert" className="text-(--color-danger)" data-testid="tie-error">
              {change.error.message}
            </div>
          ) : null}

          <section className={`${card} overflow-hidden`} aria-label="Dependency graph">
            {view.inGraph.length ? (
              <div className="max-h-[70vh] overflow-auto">
                <LogicCanvas
                  nodes={view.inGraph}
                  ties={view.ties}
                  subIssues={view.subIssues}
                  layout={view.layout}
                  chainKeys={chainKeys}
                  focus={focus}
                  matches={(node) => matchesFilters(node, filters)}
                  selectedId={selectedId}
                  selectedTie={selectedTie?.key ?? null}
                  onSelectNode={(id) => {
                    setSelectedTie(null);
                    setSelectedId(id);
                  }}
                  onSelectTie={(tie, at) =>
                    setSelectedTie({ key: tieKey(tie.blocker_id, tie.blocked_id), at })
                  }
                  onConnect={(from, to) => change.mutate({ action: "add", from, to })}
                >
                  {selectedTie && openTie ? (
                    <TiePopover
                      key={selectedTie.key}
                      tie={openTie}
                      blocker={view.byId.get(openTie.blocker_id)!}
                      blocked={view.byId.get(openTie.blocked_id)!}
                      at={selectedTie.at}
                      busy={change.isPending}
                      onAction={(action) =>
                        change.mutate({
                          action,
                          from: openTie.blocker_id,
                          to: openTie.blocked_id,
                        })
                      }
                      onClose={() => setSelectedTie(null)}
                    />
                  ) : null}
                </LogicCanvas>
              </div>
            ) : (
              <div className="px-6 py-12 text-center" data-testid="logic-empty">
                <div className="text-sm font-medium">No dependencies found</div>
                <div className="pt-1.5 text-(--color-text-muted)">
                  Write “Depends on #12” in an issue, or link issues on GitHub, and they’ll show up
                  here.
                </div>
              </div>
            )}
            <div className="border-t border-(--color-border) px-3 py-2 text-[11px] text-(--color-text-muted)">
              Drag from an issue’s dot to the issue that has to wait for it. Click an arrow to see
              where it came from. Dashed arrows were read from issue text.
              {graph.github_synced_at ? null : " GitHub links appear after the next sync."}
            </div>
          </section>

          <section className={`${card} p-3`} aria-label="Standalone issues">
            <div className="flex items-baseline gap-2 pb-2">
              <h2 className="font-semibold">Standalone</h2>
              <span className="text-(--color-text-muted)">
                No ties, so these can be done in any order ({standaloneShown.length})
              </span>
            </div>
            <ul
              className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1.5"
              data-testid="standalone-list"
            >
              {standaloneShown.map((node) => (
                <li key={node.issue_id}>
                  <button
                    type="button"
                    data-testid={`standalone-${node.number}`}
                    aria-pressed={selectedId === node.issue_id}
                    title={node.title}
                    onClick={() =>
                      setSelectedId(selectedId === node.issue_id ? null : node.issue_id)
                    }
                    className={`w-full truncate rounded-lg border border-(--color-border) px-2.5 py-1.5 text-left transition-all duration-150 hover:bg-(--accent-tint) ${
                      selectedId === node.issue_id ? "bg-(--accent-tint)" : ""
                    }`}
                  >
                    <span className="text-(--color-text-muted)">{nodeRef(node)}</span> {node.title}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {selectedId != null ? (
        <RightRail>
          <div className="rail-slide-in">
            <IssueDetailPanel
              issueId={selectedId}
              backLabel="← Close"
              onBack={() => setSelectedId(null)}
            />
          </div>
        </RightRail>
      ) : null}
    </div>
  );
}
````

- [ ] **Step 4: Check.** `npm run lint`, `npx tsc --noEmit`, `docker compose restart frontend`, wait for http://localhost:3005/plan/logic, then `npx playwright test e2e/logic.spec.ts e2e/shell.spec.ts e2e/views.spec.ts e2e/matrix-pins.spec.ts`.
- [ ] **Step 5: Commit** `feat: Logic tab showing which issues come before others`

### Task 5: Docs

**Files:** Modify `ARCHITECTURE.md`, `README.md`

- [ ] **Step 1:** In `ARCHITECTURE.md`, add the three tables to the ER diagram, one bullet under the data model on where ties come from (mirrored, inferred on read, user overrides), the link refresh in the sync section, and `/plan/logic` in the route list (9 page routes).
- [ ] **Step 2:** In `README.md`, mention the Logic view in the sentence after the feature-tour table, and note that adding or removing GitHub links also needs Issues: Read & write.
- [ ] **Step 3: Commit** `docs: describe the dependency view`
