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
from app.github.auth import GitHubAppNotConfigured
from app.models import IssueClassification, IssueParent, IssueReadiness, Repository

router = APIRouter(tags=["dependencies"])


class DependencyNodeOut(BaseModel):
    issue_id: int
    number: int
    title: str
    external_repo: str | None  # set only when the issue lives in another repository
    is_pull_request: bool
    state: Literal["done", "loop", "blocked", "ready", "standalone", "external"]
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
    mentioned_in: str | None  # issue the excerpt is from: "#12" here, else "owner/repo#12"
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
                    service.id_in(IssueClassification.issue_id, issues)
                )
            )
        ).tuples().all()
    )
    scores = dict(
        (
            await session.execute(
                select(IssueReadiness.issue_id, IssueReadiness.score).where(
                    service.id_in(IssueReadiness.issue_id, issues)
                )
            )
        ).tuples().all()
    )
    states = dict(analysis.states)
    # Only ties touching this repository are loaded, so another repository's open
    # issue cannot be called ready: what else blocks it is unknown here.
    for id_, issue in issues.items():
        if issue.repository_id != repo_id and states[id_] in ("ready", "standalone"):
            states[id_] = "external"
    other_repos = {i.repository_id for i in issues.values()} - {repo_id}
    repo_names = dict(
        (
            await session.execute(
                select(Repository.id, Repository.full_name).where(
                    service.id_in(Repository.id, other_repos)
                )
            )
        ).tuples().all()
    )
    parents = (
        await session.execute(
            select(IssueParent).where(
                service.id_in(IssueParent.issue_id, issues),
                service.id_in(IssueParent.parent_issue_id, issues),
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
            state=states[id_],
            issue_type=types.get(id_),
            readiness_score=scores.get(id_),
            open_blockers=sum(1 for a, b in loaded.ties if b == id_ and a in open_ids),
            total_blockers=sum(1 for _, b in loaded.ties if b == id_),
            unblocks=sum(1 for a, _ in loaded.ties if a == id_),
        )
        for id_, issue in sorted(issues.items(), key=lambda item: (item[1].number, item[0]))
    ]
    def mentioned_in(mention: service.Mention | None) -> str | None:
        if mention is None:
            return None
        here = mention.author.repository_id == repo_id
        return f"{'' if here else mention.author_repo}#{mention.author.number}"

    ties = [
        DependencyTieOut(
            blocker_id=tie[0],
            blocked_id=tie[1],
            sources=info.sources,
            excerpt=info.mention.excerpt if info.mention else None,
            mentioned_in=mentioned_in(info.mention),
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
    except GitHubAppNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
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
