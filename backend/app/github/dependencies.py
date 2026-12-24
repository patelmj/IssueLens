"""Mirror GitHub's native "blocked by" and sub-issue links for one repository."""

import logging
from typing import Any

import httpx
from sqlalchemy import delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.github.auth import get_installation_token
from app.github.client import GitHubRateLimited
from app.models import Issue, IssueDependency, IssueParent, Repository

logger = logging.getLogger(__name__)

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


def _is_unreadable_link(error: dict[str, Any]) -> bool:
    """True for an error confined to one field of one issue: something the App can't read."""
    path = error.get("path") or []
    return (
        error.get("type") in ("FORBIDDEN", "NOT_FOUND")
        and path[:3] == ["repository", "issues", "nodes"]
        and len(path) > 4
    )


async def _query_links(
    client: httpx.AsyncClient, repo: Repository, cursor: str | None
) -> dict[str, Any]:
    """One page of issues. Unlike installation_graphql, keeps data that came with errors."""
    token = await get_installation_token(repo.installation_id, client)
    variables = {"owner": repo.owner, "name": repo.name, "cursor": cursor}
    resp = await client.post(
        "/graphql",
        json={"query": LINKS_QUERY, "variables": variables},
        headers={"Authorization": f"Bearer {token}"},
    )
    if resp.status_code == 403 and resp.headers.get("x-ratelimit-remaining") == "0":
        raise GitHubRateLimited(int(resp.headers.get("x-ratelimit-reset", "0")))
    resp.raise_for_status()
    payload = resp.json()
    data = payload.get("data")
    page = ((data or {}).get("repository") or {}).get("issues")
    if errors := payload.get("errors"):
        if not page or not all(_is_unreadable_link(error) for error in errors):
            raise RuntimeError(f"GitHub GraphQL request failed: {errors}")
        logger.warning("%s: %s linked issue(s) not readable", repo.full_name, len(errors))
    return page


async def _fetch_open_issue_links(
    client: httpx.AsyncClient, repo: Repository
) -> list[dict[str, Any]]:
    nodes: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        page = await _query_links(client, repo, cursor)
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
    await session.commit()  # hold no transaction open while GitHub answers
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
            for blocker in node["blockedBy"]["nodes"] or []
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
    # Only open issues were read, so a closed issue keeps its parent.
    read_ids = [node["databaseId"] for node in nodes]
    reread_ids = repo_issue_ids.where(or_(Issue.state == "open", Issue.id.in_(read_ids)))
    await session.execute(delete(IssueParent).where(IssueParent.issue_id.in_(reread_ids)))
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
