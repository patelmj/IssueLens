import time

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
        ("Depends on https://github.com/octo/app/pull/9", {("octo/app#9", "self")}),
        ("Depends on [the fix](https://github.com/o/r/pull/7)", {("o/r#7", "self")}),
        (
            "- [ ] [#233](https://github.com/o/r/pull/233) blocked by #189",
            {("#189", "o/r#233")},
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


OTHER_URL = "https://github.com/o/other/issues/4"


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ("- [ ] **#233** — blocked by #189", {("#189", "#233")}),
        (
            "- [ ] [#233](https://github.com/o/r/issues/233) blocked by #189",
            {("#189", "o/r#233")},
        ),
        ("#20 blocks #30", {("#20", "#30")}),
        ("#233 is blocked by #189", {("#189", "#233")}),
        ("**#233** **blocked by** #189", {("#189", "#233")}),
        ("**Blocked by:**\n\n- [ ] **#12**", {("#12", "self")}),
        ("**Blocked by:** #1. Blocks #2", {("#1", "self"), ("self", "#2")}),
        ("Blocked by #1 blocks #2", {("#1", "self"), ("self", "#2")}),
        (f"Depends on [#4]({OTHER_URL})", {("o/other#4", "self")}),
        ("Blocked by #12 - unlike #13", {("#12", "self")}),
        ("Blocked by #12 -- unlike #13", {("#12", "self")}),
        ("Blocked by #12 but not #13", {("#12", "self")}),
        ("Blocked by #12 (see #9), #13", {("#12", "self"), ("#13", "self")}),
        ("Use ``` to open a fence.\nDepends on #5", {("#5", "self")}),
        ("``` inline ``` then\nDepends on #5", {("#5", "self")}),
        ("````\n```\nDepends on #4\n````\nDepends on #5", {("#5", "self")}),
        ("> ~~~\n> Depends on #4\n> ~~~\nDepends on #5", {("#5", "self")}),
        ("- ```\n  Depends on #4\n  ```\nDepends on #5", {("#5", "self")}),
        ("Depends on:\n  - #1\n    - #2\n- #3", {("#1", "self"), ("#2", "self")}),
    ],
)
def test_reads_subjects_links_lists_and_fences(body, expected):
    assert pairs(body) == expected


@pytest.mark.parametrize(
    "body",
    [
        "Depends on #" + "1" * 5000,
        "Depends on #99999999999",
        "Depends on https://github.com/o/r/issues/99999999999",
        "**Not** blocked by #5",
        "No longer **blocked by** #5",
        "Isn’t blocked by #5",
        "Not yet blocked by #5",
        "Not currently blocked by #5",
        "Nothing depends on #5",
        "``Depends on #5``",
        "````\n```\nDepends on #5",
    ],
)
def test_ignores_more_non_ties(body):
    assert pairs(body) == set()


def test_excerpt_is_the_original_line():
    line = f"Depends on [the `parser` issue]({OTHER_URL}) <!-- x -->"
    assert parse_ties(f"intro\r\n{line}\r\n")[0].excerpt == line


@pytest.mark.parametrize(
    "body",
    [
        "depends on " * 3000 + "\n" + "- #1\n" * 3000,
        "<!--" * 15000,
        "a-a-" * 15000,
        "a.a." * 15000,
        "```" * 20000,
        "```\n" * 15000,
        "` `` " * 12000,
        "- #1 depends on\n" * 3750,
        "".join(f"- #{n} depends on\n" for n in range(3500)),
        "#1 blocks #2 " * 4600,
        "[" * 60000,
        *("#1" + pad * 32000 + "depends on " * 2900 for pad in " *_~"),
        "- #1 depends on\n" * 499 + "-" + " " * 56000 + "#2",
        "blocks:" * 9000,
    ],
    ids=[
        "phrases", "comments", "dashes", "dots", "backticks",
        "fences", "code-spans", "list-openers", "distinct-openers", "subjects", "brackets",
        "gap-spaces", "gap-stars", "gap-underscores", "gap-tildes", "long-bullet", "bare-blocks",
    ],
)
def test_hostile_bodies_parse_quickly(body):
    started = time.perf_counter()
    parse_ties(body)
    assert time.perf_counter() - started < 1


ISSUE_5 = "https://github.com/o/r/issues/5"


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ("Blocked by - #12", {("#12", "self")}),
        ("**Blocked by** - #12", {("#12", "self")}),
        ("Blocked by — #12", {("#12", "self")}),
        ("Depends on -- #5", {("#5", "self")}),
        ("Depends on: - #5", {("#5", "self")}),
        ("Blocked by - #12 - unlike #13", {("#12", "self")}),
        ("**Blocks:**\n- #1\n- #2", {("self", "#1"), ("self", "#2")}),
        ("## Unblocks\n\n- #27", {("self", "#27")}),
        (f"[Blocked by #5]({ISSUE_5})", {("o/r#5", "self")}),
        (f"[**Depends on** #5]({ISSUE_5})", {("o/r#5", "self")}),
        ("Fix for #12 depends on #13", {("#13", "self")}),
        ("## #20 blocks #30", {("#20", "#30")}),
        ("> - **#233** is blocked by #189", {("#189", "#233")}),
    ],
)
def test_reads_separators_headings_link_labels_and_line_subjects(body, expected):
    assert pairs(body) == expected


@pytest.mark.parametrize(
    "body",
    [
        "Unblocks when #20 is merged",
        "This blocks\nthe release, see #5",
        "This blocks the release:\n- #5",
        f"[Not blocked by #5]({ISSUE_5})",
    ],
)
def test_blocks_as_a_verb_is_still_ignored(body):
    assert pairs(body) == set()


def test_reads_a_long_bullet_list():
    body = "Blocked by:\n" + "".join(f"- #{n}\n" for n in range(1, 501))
    assert len(parse_ties(body)) == 500


ISSUE_12 = "https://github.com/o/r/issues/12"


@pytest.mark.parametrize(
    "body",
    [
        f"- [Support fenced code blocks]({ISSUE_12})",
        f"[What this depends on]({ISSUE_12})",
        "Building blocks:\n- #5",
        "This blocks\n- #5",
        "#1 and #2 are blocked by #3",
        "Note that #20 is blocked by #3",
        "Note that #20 is still blocked by #3",
        "Issue #233 is blocked by #189",
        "- [ ] #233 — note that #20 is blocked by #3",
    ],
)
def test_text_about_something_else_makes_no_tie(body):
    assert pairs(body) == set()


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ("- **Blocks:**\n- #5", {("self", "#5")}),
        ("> ### **Unblocks**\n- #5", {("self", "#5")}),
        ("#233 is still blocked by #189", {("#189", "#233")}),
    ],
)
def test_still_reads_openers_and_line_subjects(body, expected):
    assert pairs(body) == expected


def test_inline_references_are_bounded():
    refs = ", ".join(f"#{n}" for n in range(1, 701))
    assert len(parse_ties(f"Depends on {refs}")) == 500
    lines = "\n".join(
        "Depends on " + ", ".join(f"#{row * 400 + n}" for n in range(1, 401)) for row in range(20)
    )
    assert len(parse_ties(lines)) == 5000
