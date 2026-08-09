import json
import logging
from typing import Any

import httpx

from app.config import get_settings
from app.llm.ollama import chat_options
from app.llm.prompting import UNTRUSTED_DATA_RULE, Prompt

logger = logging.getLogger(__name__)

MAX_DRAFT_CHARS = 2000
MAX_BODY_CHARS = 4000
MAX_COMMENT_CHARS = 500


class DraftError(Exception):
    """The model returned output we could not use for section drafting."""


def draft_schema(requirement_ids: list[str]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            rid: {
                "type": "object",
                "properties": {
                    "grounded": {"type": "boolean"},
                    "body_md": {"type": "string"},
                },
                "required": ["grounded", "body_md"],
            }
            for rid in requirement_ids
        },
        "required": list(requirement_ids),
    }


SYSTEM_TEMPLATE = """You are helping complete a GitHub {issue_type} issue that is \
missing template sections.

{untrusted_rule}

The JSON object has these fields: "repository" (a short repository card), \
"issue_title", "issue_labels", "issue_body", "comments" (recent comments, oldest \
first), "referenced_issues" (issues referenced in the thread).

Draft content ONLY when the data clearly supports it. Prefer quoting or tightly \
paraphrasing the reporter's own words. If the data does not contain the information \
a section needs, return "grounded": false with an empty "body_md" — never invent \
or guess.

Missing sections to draft — return one object per key:
{requirements}

For each section return:
- "grounded": true only if the data above contains the information for it.
- "body_md": the drafted markdown content for that section (do NOT repeat the \
section heading), or "" when grounded is false.
{steer}"""


def build_draft_prompt(
    issue_type: str,
    title: str,
    labels: list[str],
    body: str,
    comments: list[str],
    repo_card: str,
    references: list[str],
    requirements: list[tuple[str, str]],
    steer: str | None = None,
) -> Prompt:
    requirement_lines = "\n".join(f'- "{rid}": {label}' for rid, label in requirements)
    steer_line = (
        f"\nThe local IssueLens user adds this trusted steering note: {steer}"
        if steer
        else ""
    )
    return Prompt(
        system=SYSTEM_TEMPLATE.format(
            issue_type=issue_type,
            untrusted_rule=UNTRUSTED_DATA_RULE,
            requirements=requirement_lines,
            steer=steer_line,
        ),
        payload={
            "repository": repo_card,
            "issue_title": title,
            "issue_labels": labels,
            "issue_body": (body or "")[:MAX_BODY_CHARS],
            "comments": [c[:MAX_COMMENT_CHARS] for c in comments if c.strip()],
            "referenced_issues": references,
        },
    )


def _normalize_drafts(raw: Any, requirement_ids: list[str]) -> dict[str, dict]:
    if not isinstance(raw, dict):
        raise DraftError(f"expected object, got {type(raw).__name__}")
    result: dict[str, dict] = {}
    for rid in requirement_ids:
        item = raw.get(rid)
        if not isinstance(item, dict):
            result[rid] = {"grounded": False, "body_md": ""}
            continue
        body_md = item.get("body_md")
        body_md = body_md.strip()[:MAX_DRAFT_CHARS] if isinstance(body_md, str) else ""
        grounded = bool(item.get("grounded", False)) and bool(body_md)
        result[rid] = {"grounded": grounded, "body_md": body_md if grounded else ""}
    return result


async def draft_sections(
    client: httpx.AsyncClient, prompt: Prompt, requirement_ids: list[str]
) -> dict[str, dict]:
    resp = await client.post(
        "/api/chat",
        json={
            "model": get_settings().ollama_model,
            "messages": prompt.messages(),
            "stream": False,
            "think": False,
            "format": draft_schema(requirement_ids),
            "options": chat_options(prompt.approx_text()),
        },
    )
    resp.raise_for_status()
    content = resp.json()["message"]["content"]
    try:
        raw = json.loads(content)
    except json.JSONDecodeError as exc:
        raise DraftError(f"model returned non-JSON: {content[:200]!r}") from exc
    return _normalize_drafts(raw, requirement_ids)
