import asyncio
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


def with_errors(response: httpx.Response, *errors: dict) -> httpx.Response:
    return httpx.Response(200, json={**response.json(), "errors": list(errors)})


def forbidden(*path) -> dict:
    return {"type": "FORBIDDEN", "path": list(path), "message": "not accessible"}


async def add_second_repo(session) -> None:
    session.add(Repository(id=600, installation_id=42, full_name="o/s", owner="o", name="s"))
    await session.flush()
    for id_ in (11, 12):
        session.add(Issue(id=id_, repository_id=600, number=id_, title=f"Issue {id_}",
                          state="open", gh_created_at=JULY_1, gh_updated_at=JULY_1))
    await session.commit()


async def parents(session) -> set[tuple[int, int]]:
    rows = (await session.execute(select(IssueParent))).scalars()
    return {(row.issue_id, row.parent_issue_id) for row in rows}


@respx.mock
async def test_closed_issue_keeps_its_parent(app_creds, clean_db):  # noqa: F811
    _token_route()
    respx.post(GRAPHQL).mock(side_effect=[page([node(2, parent=3)]), page([node(1)])])
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        await sync_repository_dependencies(session, client, 500)
        (await session.get(Issue, 2)).state = "closed"
        await session.commit()
        await sync_repository_dependencies(session, client, 500)
        assert await parents(session) == {(2, 3)}


@respx.mock
async def test_parent_removed_from_open_issue_disappears(app_creds, clean_db):  # noqa: F811
    _token_route()
    respx.post(GRAPHQL).mock(side_effect=[page([node(2, parent=3)]), page([node(2)])])
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        await sync_repository_dependencies(session, client, 500)
        await sync_repository_dependencies(session, client, 500)
        assert await parents(session) == set()


@respx.mock
async def test_no_transaction_is_held_during_the_fetch(app_creds, clean_db):  # noqa: F811
    _token_route()
    open_transactions = []
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)

        def respond(request):
            open_transactions.append(session.in_transaction())
            return page([node(2, (1,))])

        respx.post(GRAPHQL).mock(side_effect=respond)
        await sync_repository_dependencies(session, client, 500)
    assert open_transactions == [False]


@respx.mock
async def test_other_repository_links_survive(app_creds, clean_db):  # noqa: F811
    _token_route()
    respx.post(GRAPHQL).mock(
        side_effect=[page([node(12, (11,), parent=11)]), page([node(2, (1,))])]
    )
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        await add_second_repo(session)
        await sync_repository_dependencies(session, client, 600)
        await sync_repository_dependencies(session, client, 500)
        assert await links(session) == {(11, 12), (1, 2)}
        assert await parents(session) == {(12, 11)}


@respx.mock
async def test_cross_repository_blocker_is_kept(app_creds, clean_db):  # noqa: F811
    _token_route()
    respx.post(GRAPHQL).mock(side_effect=[page([node(2, (11,))])])
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        await add_second_repo(session)
        assert await sync_repository_dependencies(session, client, 500) == 1
        assert await links(session) == {(11, 2)}


@respx.mock
async def test_unreadable_linked_issues_do_not_fail_the_sync(app_creds, clean_db):  # noqa: F811
    _token_route()
    unreadable_list = node(3)
    unreadable_list["blockedBy"]["nodes"] = None
    partial = with_errors(
        page([node(2, (1, None)), unreadable_list]),
        forbidden("repository", "issues", "nodes", 0, "blockedBy", "nodes", 1),
        {**forbidden("repository", "issues", "nodes", 0, "parent"), "type": "NOT_FOUND"},
        forbidden("repository", "issues", "nodes", 1, "blockedBy", "nodes"),
    )
    respx.post(GRAPHQL).mock(side_effect=[partial])
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        assert await sync_repository_dependencies(session, client, 500) == 1
        assert await links(session) == {(1, 2)}


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, json={"data": None, "errors": [{"type": "RATE_LIMITED"}]}),
        httpx.Response(200, json={"data": {"repository": None},
                                  "errors": [forbidden("repository")]}),
        with_errors(page([]), {"message": "something broke"}),
        with_errors(page([]), forbidden("repository", "issues")),
        with_errors(
            page([]),
            forbidden("repository", "issues", "nodes", 0, "parent"),
            {"type": "INTERNAL", "path": ["repository", "issues", "nodes", 0, "parent"]},
        ),
    ],
)
@respx.mock
async def test_fatal_graphql_errors_keep_existing_links(
    app_creds, clean_db, response  # noqa: F811
):
    _token_route()
    respx.post(GRAPHQL).mock(side_effect=[page([node(2, (1,))]), response])
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        await sync_repository_dependencies(session, client, 500)
        with pytest.raises(RuntimeError, match="GraphQL request failed"):
            await sync_repository_dependencies(session, client, 500)
        assert await links(session) == {(1, 2)}


@respx.mock
async def test_failure_on_a_later_page_keeps_existing_links(app_creds, clean_db):  # noqa: F811
    _token_route()
    respx.post(GRAPHQL).mock(
        side_effect=[page([node(2, (1,))]), page([node(3, (1,))], cursor="c1"),
                     httpx.Response(500)]
    )
    async with get_sessionmaker()() as session, make_http_client() as client:
        await seed(session)
        await sync_repository_dependencies(session, client, 500)
        with pytest.raises(httpx.HTTPStatusError):
            await sync_repository_dependencies(session, client, 500)
        assert await links(session) == {(1, 2)}


def _fake_sync_with_hanging_links(monkeypatch, started: asyncio.Event) -> None:
    async def fake_issues(session, client, repo_id, full=False):
        return 7

    async def hanging_links(session, client, repo_id):
        started.set()
        await asyncio.sleep(5)

    monkeypatch.setattr(worker, "sync_repository_issues", fake_issues)
    monkeypatch.setattr(worker, "sync_repository_dependencies", hanging_links)


async def test_worker_gives_up_on_a_slow_link_sync(monkeypatch, caplog):
    _fake_sync_with_hanging_links(monkeypatch, asyncio.Event())
    monkeypatch.setattr(worker, "LINK_SYNC_TIMEOUT_SECONDS", 0.01)
    assert await asyncio.wait_for(worker.sync_repository({}, 500), 2) == 7
    assert "dependency link sync failed for repo 500" in caplog.text


async def test_worker_job_cancellation_still_propagates(monkeypatch):
    started = asyncio.Event()
    _fake_sync_with_hanging_links(monkeypatch, started)
    job = asyncio.create_task(worker.sync_repository({}, 500))
    await asyncio.wait_for(started.wait(), 2)
    job.cancel()
    with pytest.raises(asyncio.CancelledError):
        await job
