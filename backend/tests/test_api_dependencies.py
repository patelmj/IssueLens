import json
import logging
from datetime import datetime, timezone

import httpx
import pytest
import respx
from sqlalchemy import text, update

from app.db import get_sessionmaker
from app.github.auth import clear_token_cache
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
    """#11->#12 (GitHub), #12 and done #14->#13 (text), #15 alone, #17 waits on o/other#90."""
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
        17: "blocked", 90: "external",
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


async def test_other_repository_issue_is_not_called_ready(client, seeded):
    """Only ties touching the viewed repo are loaded: what else blocks it is unknown."""
    states = {n["number"]: n["state"] for n in (await graph(client))["nodes"]}
    assert (states[90], states[17]) == ("external", "blocked")
    # Seen from its own repository it is ready, and the other side is external.
    other = (await client.get("/repositories/600/dependencies")).json()
    states = {n["number"]: n["state"] for n in other["nodes"]}
    assert (states[90], states[17]) == ("ready", "blocked")


async def test_other_repository_issue_still_shows_blocked_and_looping(client, seeded):
    assert (await client.post("/dependencies", json={"blocker_id": 1, "blocked_id": 8})).is_success
    states = {n["number"]: n["state"] for n in (await graph(client))["nodes"]}
    assert states[90] == "blocked"
    # A mention in #90's own body closes a loop with #17.
    await set_body(8, "Blocked by o/r#17")
    states = {n["number"]: n["state"] for n in (await graph(client))["nodes"]}
    assert (states[90], states[17]) == ("loop", "loop")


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
    respx.get(LINKS).mock(return_value=httpx.Response(200, json=[]))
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


async def mirror_from_github(blocker_id: int, blocked_id: int) -> None:
    """What a sync does when the link turns up on GitHub."""
    async with get_sessionmaker()() as session:
        session.add(IssueDependency(blocker_issue_id=blocker_id, blocked_issue_id=blocked_id))
        await session.commit()


@respx.mock
async def test_unlink_does_not_revive_local_tie(client, seeded, app_creds):  # noqa: F811
    _token_route()
    respx.delete("https://api.github.com/repos/o/r/issues/15/dependencies/blocked_by/3").mock(
        return_value=httpx.Response(200, json={})
    )
    await client.post("/dependencies", json={"blocker_id": 3, "blocked_id": 5})
    await mirror_from_github(3, 5)
    assert sources(await graph(client))[(3, 5)] == ["github", "user"]
    assert (await client.delete("/dependencies/3/5/github")).status_code == 204
    assert (3, 5) not in sources(await graph(client))


@respx.mock
async def test_unlink_keeps_dismissed_mention_dismissed(client, seeded, app_creds):  # noqa: F811
    _token_route()
    respx.delete("https://api.github.com/repos/o/r/issues/13/dependencies/blocked_by/2").mock(
        return_value=httpx.Response(200, json={})
    )
    assert (await client.delete("/dependencies/2/3")).status_code == 204
    await mirror_from_github(2, 3)
    assert (await client.delete("/dependencies/2/3/github")).status_code == 204
    assert (2, 3) not in sources(await graph(client))


async def test_tie_written_in_another_repo_can_be_removed(client, seeded):
    async with get_sessionmaker()() as session:
        await session.execute(update(Issue).where(Issue.id == 8).values(body="Blocks o/r#15"))
        await session.commit()

    async def other_ties() -> dict[tuple[int, int], list[str]]:
        return sources((await client.get("/repositories/600/dependencies")).json())

    assert (await other_ties())[(8, 5)] == ["text"]
    tie = {"blocker_id": 8, "blocked_id": 5}
    assert (await client.post("/dependencies", json=tie)).status_code == 409
    assert (await client.delete("/dependencies/8/5")).status_code == 204
    assert (8, 5) not in await other_ties()


async def set_body(issue_id: int, body: str) -> None:
    async with get_sessionmaker()() as session:
        await session.execute(update(Issue).where(Issue.id == issue_id).values(body=body))
        await session.commit()


async def ties_of(client, repo_id: int) -> dict[tuple[int, int], list[str]]:
    response = await client.get(f"/repositories/{repo_id}/dependencies")
    assert response.status_code == 200
    return sources(response.json())


async def add_tracking_repo(body: str) -> None:
    async with get_sessionmaker()() as session:
        session.add(
            Repository(id=700, installation_id=42, full_name="o/track", owner="o", name="track")
        )
        await session.flush()
        session.add(issue(9, repository_id=700, number=1, body=body))
        await session.commit()


async def test_mention_in_another_repo_shows_from_blocked_side(client, seeded):
    await set_body(8, "Blocks O/R#15")
    async with get_sessionmaker()() as session:
        await session.execute(update(Repository).where(Repository.id == 600).values(visible=False))
        await session.commit()
    data = await graph(client)
    assert sources(data)[(8, 5)] == ["text"]
    nodes = {n["number"]: n for n in data["nodes"]}
    assert (nodes[15]["state"], nodes[90]["external_repo"]) == ("blocked", "o/Other")


async def test_bare_number_in_another_repo_is_its_own(client, seeded):
    await set_body(8, "Unrelated to o/r. Blocked by #15")
    assert (8, 8) not in await ties_of(client, 500)
    assert (5, 8) not in await ties_of(client, 500)


async def test_third_repo_cannot_tie_other_issues(client, seeded):
    await add_tracking_repo("- [ ] o/r#15 blocked by o/r#11\n- [ ] o/r#12 blocked by o/other#90")
    for repo_id in (500, 600, 700):
        ties = await ties_of(client, repo_id)
        assert (1, 5) not in ties
        assert (8, 2) not in ties


async def test_tracking_issue_ties_local_issues_only(client, seeded):
    async with get_sessionmaker()() as session:
        body = "- [ ] #15 blocked by #11\n- [ ] #12 blocked by o/other#90"
        session.add(issue(9, body=body))
        await session.commit()
    assert (await ties_of(client, 500))[(1, 5)] == ["text"]
    assert (8, 2) not in await ties_of(client, 500)
    assert (8, 2) not in await ties_of(client, 600)


async def test_dismissal_holds_in_both_graphs(client, seeded):
    await set_body(8, "Blocks o/r#15")
    assert (await client.delete("/dependencies/8/5")).status_code == 204
    assert (8, 5) not in await ties_of(client, 500)
    assert (8, 5) not in await ties_of(client, 600)


async def test_cross_repo_loop_is_rejected(client, seeded):
    await set_body(8, "Blocks o/r#15")
    response = await client.post("/dependencies", json={"blocker_id": 5, "blocked_id": 8})
    assert response.status_code == 409
    assert "loop" in response.json()["detail"]


async def test_more_mentions_than_one_query_can_bind(client, seeded):
    async with get_sessionmaker()() as session:
        for n in range(40):
            refs = ", ".join(f"#{1000 + n * 500 + i}" for i in range(500))
            session.add(issue(100 + n, body=f"Blocked by {refs}"))
        await session.commit()
    assert (await client.get("/repositories/500/dependencies")).status_code == 200


async def test_more_issues_than_one_query_can_bind(client, seeded):
    async with get_sessionmaker()() as session:
        await session.execute(text(
            "INSERT INTO issues (id, repository_id, number, title, body, state, is_pull_request,"
            " gh_created_at, gh_updated_at) SELECT g, 500, g, 'x', '', 'open', false, now(), now()"
            " FROM generate_series(1000, 34000) g"
        ))
        await session.commit()
    assert len((await graph(client))["nodes"]) > 33000


async def test_unlink_github_and_text_tie_stays_gone(client, seeded, app_creds):  # noqa: F811
    with respx.mock:
        _token_route()
        respx.delete("https://api.github.com/repos/o/r/issues/13/dependencies/blocked_by/2").mock(
            return_value=httpx.Response(200, json={})
        )
        await mirror_from_github(2, 3)
        assert sources(await graph(client))[(2, 3)] == ["github", "text"]
        assert (await client.delete("/dependencies/2/3/github")).status_code == 204
    assert (2, 3) not in sources(await graph(client))


@pytest.mark.parametrize(("method", "tie"), [("put", "5/2"), ("delete", "1/2")])
async def test_github_app_not_configured(client, seeded, method, tie):
    clear_token_cache()
    await client.post("/dependencies", json={"blocker_id": 5, "blocked_id": 2})
    response = await getattr(client, method)(f"/dependencies/{tie}/github")
    assert response.status_code == 503
    assert "not configured" in response.json()["detail"]


@pytest.mark.parametrize(
    ("reply", "expected", "hint"),
    [
        (httpx.Response(403, json={"message": "Resource not accessible"}),
         "403: Resource not accessible", True),
        (httpx.Response(403, headers={"x-ratelimit-remaining": "0"}, json={}), "rate limit", False),
        (httpx.Response(403, headers={"retry-after": "60"}, json={}), "rate limit", False),
        (httpx.Response(429, json={}), "rate limit", False),
        (httpx.Response(403, json={"message": "You exceeded a secondary rate limit"}),
         "rate limit", False),
        (httpx.Response(422, json={"message": "y" * 999}), "422: " + "y" * 200, False),
        (httpx.Response(502, text="<html>"), "502", False),
    ],
)
@pytest.mark.parametrize("method", ["put", "delete"])
async def test_github_write_errors(
    client, seeded, app_creds, caplog, method, reply, expected, hint  # noqa: F811
):
    tie = "5/2" if method == "put" else "1/2"
    await client.post("/dependencies", json={"blocker_id": 5, "blocked_id": 2})
    with respx.mock, caplog.at_level(logging.WARNING, logger="app.dependencies.service"):
        _token_route()
        respx.post(LINKS).mock(return_value=reply)
        respx.delete(f"{LINKS}/1").mock(return_value=reply)
        response = await getattr(client, method)(f"/dependencies/{tie}/github")
    detail = response.json()["detail"]
    assert response.status_code == 502
    assert expected in detail
    assert ("Issues: write" in detail) is hint
    assert len(detail) < 400
    assert detail in caplog.text
    assert "ghs_test" not in caplog.text


@pytest.mark.parametrize("github_status", [404, 410])
async def test_unlink_already_gone_is_logged(
    client, seeded, app_creds, caplog, github_status  # noqa: F811
):
    with respx.mock, caplog.at_level(logging.WARNING, logger="app.dependencies.service"):
        _token_route()
        respx.delete(f"{LINKS}/1").mock(return_value=httpx.Response(github_status, json={}))
        respx.get(LINKS).mock(return_value=httpx.Response(200, json=[]))
        assert (await client.delete("/dependencies/1/2/github")).status_code == 204
    assert "already gone" in caplog.text


@pytest.mark.parametrize(
    ("listed", "expected"),
    [
        (httpx.Response(404, json={"message": "Not Found"}), "404: Not Found"),
        (httpx.Response(500, json={}), "500"),
        (httpx.Response(200, json=[{"id": 1}]), "still lists"),
    ],
)
@respx.mock
async def test_unlink_404_is_not_believed_without_the_list(
    client, seeded, app_creds, listed, expected  # noqa: F811
):
    _token_route()
    respx.delete(f"{LINKS}/1").mock(return_value=httpx.Response(404, json={}))
    respx.get(LINKS).mock(return_value=listed)
    response = await client.delete("/dependencies/1/2/github")
    assert response.status_code == 502
    assert expected in response.json()["detail"]
    assert sources(await graph(client))[(1, 2)] == ["github"]


@pytest.mark.parametrize("token_status", [404, 410])
@respx.mock
async def test_unlink_token_failure_keeps_link(
    client, seeded, app_creds, token_status  # noqa: F811
):
    clear_token_cache()
    respx.post("https://api.github.com/app/installations/42/access_tokens").mock(
        return_value=httpx.Response(token_status, json={"message": "Not Found"})
    )
    response = await client.delete("/dependencies/1/2/github")
    assert response.status_code == 502
    assert sources(await graph(client))[(1, 2)] == ["github"]


async def provenance(client, repo_id: int, tie: tuple[int, int]) -> tuple[str | None, str | None]:
    data = (await client.get(f"/repositories/{repo_id}/dependencies")).json()
    found = next(t for t in data["ties"] if (t["blocker_id"], t["blocked_id"]) == tie)
    return found["mentioned_in"], found["excerpt"]


async def test_mentioned_in_names_the_quoted_issue(client, seeded):
    assert await provenance(client, 500, (2, 3)) == ("#13", "Depends on: #12, #14")
    assert await provenance(client, 500, (1, 2)) == (None, None)
    await set_body(2, "Blocks #13")  # a second mention; the lower issue id is quoted
    for _ in range(2):
        assert await provenance(client, 500, (2, 3)) == ("#12", "Blocks #13")


async def test_mentioned_in_is_qualified_outside_the_viewed_repo(client, seeded):
    await set_body(8, "Blocks o/r#15")
    await set_body(5, "Blocked by o/other#90")
    assert await provenance(client, 500, (8, 5)) == ("#15", "Blocked by o/other#90")
    assert await provenance(client, 600, (8, 5)) == ("o/r#15", "Blocked by o/other#90")
    await set_body(5, "")
    assert await provenance(client, 500, (8, 5)) == ("o/Other#90", "Blocks o/r#15")
    assert await provenance(client, 600, (8, 5)) == ("#90", "Blocks o/r#15")
