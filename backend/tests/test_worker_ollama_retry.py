import httpx
import pytest
from arq import Retry

import worker

AI_JOBS = [
    ("classify_repository", "classify_repository_issues"),
    ("score_readiness_repository", "score_repository_issues"),
    ("draft_suggestions_repository", "draft_repository_suggestions"),
]


class FakeRedis:
    def __init__(self):
        self.calls = []

    async def enqueue_job(self, *args, **kwargs):
        self.calls.append((args, kwargs))
        return object()


def _fail_with(monkeypatch, target: str, exc: Exception) -> None:
    async def failing(*args):
        raise exc

    monkeypatch.setattr(worker, target, failing)


@pytest.mark.parametrize("job_name, target", AI_JOBS)
@pytest.mark.parametrize("error", [httpx.ConnectError, httpx.ConnectTimeout])
async def test_unreachable_ollama_defers_the_job(monkeypatch, job_name, target, error):
    _fail_with(monkeypatch, target, error("ollama down"))
    redis = FakeRedis()

    with pytest.raises(Retry) as raised:
        await getattr(worker, job_name)({"redis": redis, "job_try": 1}, 500)

    assert raised.value.defer_score == worker.OLLAMA_RETRY_DELAYS_SECONDS[0] * 1000
    assert redis.calls == []


async def test_retry_delay_grows_with_each_attempt(monkeypatch):
    _fail_with(monkeypatch, "classify_repository_issues", httpx.ConnectError("down"))

    for attempt, delay in enumerate(worker.OLLAMA_RETRY_DELAYS_SECONDS, start=1):
        with pytest.raises(Retry) as raised:
            await worker.classify_repository({"job_try": attempt}, 500)
        assert raised.value.defer_score == delay * 1000


async def test_last_attempt_reports_the_real_error(monkeypatch):
    _fail_with(monkeypatch, "classify_repository_issues", httpx.ConnectError("down"))

    with pytest.raises(httpx.ConnectError):
        await worker.classify_repository({"job_try": worker.WorkerSettings.max_tries}, 500)


async def test_other_errors_are_not_retried(monkeypatch):
    _fail_with(monkeypatch, "classify_repository_issues", RuntimeError("bug"))

    with pytest.raises(RuntimeError):
        await worker.classify_repository({"job_try": 1}, 500)
