"""Combine GitHub links, inferred mentions and the user's edits into one set of ties."""

import logging
from collections.abc import Iterable
from dataclasses import dataclass, field

import httpx
from sqlalchemy import BigInteger, ColumnElement, any_, delete, func, literal, or_, select, tuple_
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.dependencies.graph import Tie, reachable, successors_of
from app.dependencies.text import IssueRef, parse_ties
from app.github.client import (
    GitHubRateLimited,
    installation_delete,
    installation_get_paginated,
    installation_post,
    make_http_client,
)
from app.models import Issue, IssueDependency, IssueDependencyOverride, Repository

logger = logging.getLogger(__name__)

# asyncpg allows 32767 bind parameters per query; each reference takes two.
_REF_CHUNK = 1000
_MAX_GITHUB_MESSAGE = 200


class TieNotFound(Exception):
    pass


class TieConflict(Exception):
    pass


class TieWriteError(Exception):
    pass


@dataclass(frozen=True)
class Mention:
    """The sentence behind an inferred tie and the issue it is written in."""

    excerpt: str
    author: Issue
    author_repo: str  # "owner/name"


@dataclass
class TieInfo:
    sources: list[str] = field(default_factory=list)  # any of: github, user, text
    mention: Mention | None = None


@dataclass
class RepoTies:
    ties: dict[Tie, TieInfo]
    issues: dict[int, Issue]  # every open issue in the repo plus both ends of every tie


def id_in(column: InstrumentedAttribute[int], ids: Iterable[int]) -> ColumnElement[bool]:
    """column IN ids, bound as one array so the number of ids is unlimited."""
    return column == any_(literal(list(ids), ARRAY(BigInteger)))


async def _resolve_refs(
    session: AsyncSession, refs: set[tuple[str, int]]
) -> dict[tuple[str, int], Issue]:
    repo_name = func.lower(Repository.full_name)
    ordered = sorted(refs)
    resolved: dict[tuple[str, int], Issue] = {}
    for start in range(0, len(ordered), _REF_CHUNK):
        rows = await session.execute(
            select(repo_name, Issue)
            .join(Repository, Repository.id == Issue.repository_id)
            .where(tuple_(repo_name, Issue.number).in_(ordered[start : start + _REF_CHUNK]))
        )
        resolved |= {(name, issue.number): issue for name, issue in rows}
    return resolved


async def _mentioning_issues(session: AsyncSession, repo: Repository) -> list[tuple[Issue, str]]:
    """Open issues of other repos, hidden ones included, whose body names this repo."""
    rows = await session.execute(
        select(Issue, Repository.full_name)
        .join(Repository, Repository.id == Issue.repository_id)
        .where(
            Issue.repository_id != repo.id,
            Issue.state == "open",
            Issue.is_pull_request.is_(False),
            Issue.body.icontains(repo.full_name, autoescape=True),
        )
    )
    return [(issue, full_name) for issue, full_name in rows]


async def _inferred_ties(
    session: AsyncSession, repo: Repository, authored: list[tuple[Issue, str]]
) -> tuple[dict[Tie, Mention], dict[int, Issue]]:
    """Ties with an end in repo, read from (issue, its repo's full name) pairs.

    Text may only speak for its own issue or repo: a tie counts when the author is one
    end, or shares a repo with both. Where several issues state it, the lowest id is quoted.
    """

    def key(ref: IssueRef | None, author: Issue, home: str) -> tuple[str, int]:
        # A bare "#5" means issue 5 of the repo whose body it is written in.
        home = home.lower()
        return (home, author.number) if ref is None else (ref.repo or home, ref.number)

    mentions = [
        (
            key(tie.blocker, issue, home),
            key(tie.blocked, issue, home),
            Mention(tie.excerpt, issue, home),
        )
        for issue, home in sorted(authored, key=lambda pair: pair[0].id)
        for tie in parse_ties(issue.body)
    ]
    resolved = await _resolve_refs(
        session, {ref for blocker, blocked, _ in mentions for ref in (blocker, blocked)}
    )
    ties: dict[Tie, Mention] = {}
    issues: dict[int, Issue] = {}
    for blocker_ref, blocked_ref, mention in mentions:
        blocker, blocked = resolved.get(blocker_ref), resolved.get(blocked_ref)
        if blocker is None or blocked is None or blocker.id == blocked.id:
            continue
        if repo.id not in (blocker.repository_id, blocked.repository_id):
            continue
        author = mention.author
        if author.id not in (blocker.id, blocked.id) and not (
            author.repository_id == blocker.repository_id == blocked.repository_id
        ):
            continue
        ties.setdefault((blocker.id, blocked.id), mention)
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
    authored = [(issue, repo.full_name) for issue in open_issues]
    authored += await _mentioning_issues(session, repo)
    inferred, issues = await _inferred_ties(session, repo, authored)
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
    for tie, mention in inferred.items():
        if tie in dismissed:
            continue
        info = ties.setdefault(tie, TieInfo())
        info.sources.append("text")
        info.mention = mention

    missing = {id_ for tie in ties for id_ in tie} - issues.keys()
    if missing:
        rows = await session.execute(select(Issue).where(id_in(Issue.id, missing)))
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


async def _clear_added_override(session: AsyncSession, tie: Tie) -> None:
    """Drop a local add. A dismissal stays, or the mention it hides would come back."""
    await session.execute(
        delete(IssueDependencyOverride).where(
            IssueDependencyOverride.blocker_issue_id == tie[0],
            IssueDependencyOverride.blocked_issue_id == tie[1],
            IssueDependencyOverride.action == "added",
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
    blocker, blocker_repo = await _issue_with_repo(session, blocker_id)
    blocked, repo = await _issue_with_repo(session, blocked_id)
    if blocked.state != "open" or blocked.is_pull_request:
        raise TieConflict(f"#{blocked.number} is not an open issue")
    # Both ends' ties, so a chain running through either repo is seen.
    ties = set((await load_ties(session, repo)).ties)
    if blocker_repo.id != repo.id:
        ties |= set((await load_ties(session, blocker_repo)).ties)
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
        await _clear_added_override(session, tie)


async def remove_tie(session: AsyncSession, blocker_id: int, blocked_id: int) -> None:
    tie = (blocker_id, blocked_id)
    info, _, _ = await _existing_tie(session, tie)
    if "github" in info.sources:
        raise TieConflict("This tie is linked on GitHub; remove it there")
    await _forget_locally(session, tie, info)
    await session.commit()


def _github_message(response: httpx.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return ""
    message = payload.get("message") if isinstance(payload, dict) else None
    return str(message or "")[:_MAX_GITHUB_MESSAGE]


def _describe_write_failure(exc: httpx.HTTPError | GitHubRateLimited) -> str:
    if isinstance(exc, GitHubRateLimited):
        return "GitHub rate limit reached; try again later"
    if not isinstance(exc, httpx.HTTPStatusError):
        return f"GitHub did not answer ({type(exc).__name__}); sync to see whether it applied"
    response = exc.response
    status, message = response.status_code, _github_message(response)
    throttled = (
        "retry-after" in response.headers
        or response.headers.get("x-ratelimit-remaining") == "0"
        or "rate limit" in message.lower()
    )
    if status == 429 or (status == 403 and throttled):
        return "GitHub rate limit reached; try again later"
    detail = f"GitHub refused with {status}: {message}" if message else f"GitHub refused ({status})"
    if status == 403:
        detail += " - ensure the App has Issues: write permission"
    return detail


def _write_error(action: str, tie: Tie, exc: httpx.HTTPError | GitHubRateLimited) -> TieWriteError:
    detail = _describe_write_failure(exc)
    logger.warning("GitHub %s of tie %s -> %s failed: %s", action, *tie, detail)
    return TieWriteError(detail)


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
        raise _write_error("link", tie, exc) from exc
    await session.execute(
        pg_insert(IssueDependency)
        .values(blocker_issue_id=blocker_id, blocked_issue_id=blocked_id)
        .on_conflict_do_nothing()
    )
    await _clear_added_override(session, tie)
    await session.commit()


async def _delete_github_link(
    client: httpx.AsyncClient, repo: Repository, blocked: Issue, tie: Tie
) -> None:
    """Succeeds if the link is gone, whether or not this call removed it."""
    path, blocker_id = _links_path(repo, blocked), tie[0]
    try:
        await installation_delete(client, repo.installation_id, f"{path}/{blocker_id}")
        return
    except httpx.HTTPStatusError as exc:
        # Only the DELETE itself can say so; the token request before it cannot.
        status = exc.response.status_code
        if exc.request.method != "DELETE" or status not in (404, 410):
            raise
    # GitHub also answers 404 for what the App may not see, so ask what is linked.
    if status == 404:
        linked = await installation_get_paginated(client, repo.installation_id, path)
        if any(item["id"] == blocker_id for item in linked):
            raise TieWriteError("GitHub still lists this link, so it was not removed")
    logger.warning(
        "GitHub returned %s unlinking tie %s -> %s; treating it as already gone", status, *tie
    )


async def unlink_tie(session: AsyncSession, blocker_id: int, blocked_id: int) -> None:
    """Remove the link on GitHub. Only ever called from an explicit user action."""
    tie = (blocker_id, blocked_id)
    info, blocked, repo = await _existing_tie(session, tie)
    if "github" not in info.sources:
        raise TieConflict("This tie is not linked on GitHub")
    try:
        async with make_http_client() as client:
            await _delete_github_link(client, repo, blocked, tie)
    except (httpx.HTTPError, GitHubRateLimited) as exc:
        raise _write_error("unlink", tie, exc) from exc
    await session.execute(
        delete(IssueDependency).where(
            IssueDependency.blocker_issue_id == blocker_id,
            IssueDependency.blocked_issue_id == blocked_id,
        )
    )
    await _forget_locally(session, tie, info)
    await session.commit()
