"""Find "blocked by" ties written as prose in issue bodies.

Pure functions, no database: the same body always yields the same ties, so
inferred ties are computed on read and can never go stale.
"""

import re
from collections.abc import Iterator
from dataclasses import dataclass

# A fence opens only at the start of a line, possibly indented, quoted or in a list.
_FENCE_OPEN = re.compile(r"[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(`{3,}(?=[^`]*$)|~{3,})")
_BACKTICKS = re.compile(r"`+")

# Every repetition is bounded: bodies are untrusted and must parse in linear time.
_SLUG = r"[\w.-]{1,39}/[\w.-]{1,100}"  # GitHub's owner and repository name limits
# Pull requests share the issue numbering, and are linked as /pull/N.
_ISSUE_URL = rf"https?://github\.com/{_SLUG}/(?:issues|pull)/\d{{1,9}}\b"
_REF = re.compile(
    rf"https?://github\.com/(?P<url_repo>{_SLUG})/(?:issues|pull)/(?P<url_number>\d{{1,9}})\b"
    # "." and "-" may not precede a repo, or each would start another attempt.
    rf"|(?<![\w/&])(?:(?<![.-])(?P<repo>{_SLUG}))?#(?P<number>\d{{1,9}})\b"
)
_ISSUE_LINK = re.compile(
    rf"\[(?P<label>[^\[\]\n]{{0,300}})\]\((?P<url>{_ISSUE_URL})(?:#[\w-]{{0,100}})?\)"
)

_BLOCKED_BY = re.compile(
    r"\b(?:depends?\s+on|dependent\s+on|blocked\s+(?:by|on))\b", re.IGNORECASE
)
# "Blocks" and "Unblocks" are also ordinary verbs ("Unblocks when #20 is merged" means
# the reverse), so they only count when the reference follows immediately, or when
# a line opens with them and the references are listed below.
_BLOCKS = re.compile(
    rf"\b(?:un)?blocks\b(?=[\s:*_]*(?:https?://github\.com/|(?:{_SLUG})?#|$))", re.IGNORECASE
)
# Matched against the text before a phrase, with emphasis marks removed.
_NEGATION = re.compile(
    r"(?:\b(?:not|never|nothing|cannot|no\s+longer)|n't)(?:\s+(?:yet|currently|is|are))*\s*$",
    re.IGNORECASE,
)
_EMPHASIS = re.compile(r"[*_~]*")
_EMPHASIS_MARK = re.compile(r"[*_~]")
# What may sit between a subject and its phrase: "**#233** is still **blocked by** #189".
_LINK_TO_PHRASE = re.compile(
    r"[\s*_~]*(?:(?P<copula>is|are)\b[\s*_~]*(?:(?:still|also|currently|now)\b[\s*_~]*)?)?",
    re.IGNORECASE,
)
_NOTHING_FOLLOWS = re.compile(r"[\s:*_]*$")
# Where a list of references stops: sentence end, semicolon, spaced dash, "Related".
_STOP = re.compile(
    r"[.!?](?=[\s*_)]|$)|;|\s(?:[—–]|--?)\s|\brelated\b|\bbut\s+not\b", re.IGNORECASE
)
# "Blocked by - #12": a dash straight after the phrase introduces the list.
_LEADING_DASH = re.compile(r"^[\s:*_]*(?:[—–]|--?)(?=\s)")
_ASIDE = re.compile(r"\(\s*see\b[^()]{0,300}\)", re.IGNORECASE)
_BULLET = re.compile(r"^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?")
_MAX_EXCERPT = 160
# Bounds on references read, per phrase and per body, so one body stays cheap.
_MAX_LISTED = 500
_MAX_LISTED_PER_BODY = 5000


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


def _blank_fences(lines: list[str]) -> list[str]:
    """A fence closes on the same character, at least as long; unclosed runs to the end."""
    kept: list[str] = []
    fence = ""
    for line in lines:
        if fence:
            marks = line.strip(" \t>")
            if marks.startswith(fence) and set(marks) == {fence[0]}:
                fence = ""
            kept.append("")
        elif opening := _FENCE_OPEN.match(line):
            fence = opening[1]
            kept.append("")
        else:
            kept.append(line)
    return kept


def _blank_comments(text: str) -> str:
    """Scans forward once; a regex would rescan the body from every unclosed "<!--"."""
    pieces: list[str] = []
    copied = 0
    while (opening := text.find("<!--", copied)) >= 0:
        closing = text.find("-->", opening + 4)
        if closing < 0:
            break
        hidden = "\n" * text.count("\n", opening, closing)
        pieces += [text[copied:opening], " ", hidden]
        copied = closing + 3
    return "".join(pieces) + text[copied:]


def _blank_inline_code(line: str) -> str:
    """A run of backticks closes at the next run of the same length on the line."""
    runs = [match.span() for match in _BACKTICKS.finditer(line)]
    closers: list[int | None] = [None] * len(runs)
    next_of_length: dict[int, int] = {}
    for index in reversed(range(len(runs))):
        length = runs[index][1] - runs[index][0]
        closers[index] = next_of_length.get(length)
        next_of_length[length] = index
    pieces: list[str] = []
    copied = index = 0
    while index < len(runs):
        closer = closers[index]
        if closer is None:
            index += 1
            continue
        pieces += [line[copied : runs[index][0]], " "]
        copied = runs[closer][1]
        index = closer + 1
    return "".join(pieces) + line[copied:]


def _reduce_link(link: re.Match[str]) -> str:
    """The URL says where a link goes; the label is kept only if it states a tie."""
    label, url = link["label"], link["url"]
    states_a_tie = _BLOCKED_BY.search(label) or _BLOCKS.search(label)
    if not (states_a_tie and _REF.search(label)):
        return url
    number = int(url.rsplit("/", 1)[1])
    # "[Blocked by #5](.../5)" names one issue twice; keep only the URL.
    unrepeated = _REF.sub(
        lambda ref: "" if int(ref["number"] or ref["url_number"]) == number else ref[0], label
    )
    return f"{unrepeated} {url}"


def _searchable_lines(lines: list[str]) -> list[str]:
    """Blank what is not prose and simplify issue links, keeping line numbers."""
    text = _blank_comments("\n".join(_blank_fences(lines)))
    return [_ISSUE_LINK.sub(_reduce_link, _blank_inline_code(line)) for line in text.split("\n")]


def _to_ref(match: re.Match[str]) -> IssueRef:
    repo = match["url_repo"] or match["repo"]
    return IssueRef(repo.lower() if repo else None, int(match["url_number"] or match["number"]))


def _refs(text: str) -> list[IssueRef]:
    return [_to_ref(match) for match in _REF.finditer(text)]


def _bullet_ref(line: str) -> re.Match[str] | None:
    """The reference a bullet opens with, if any."""
    bullet = _BULLET.match(line)
    if bullet is None:
        return None
    return _REF.match(line, _EMPHASIS.match(line, bullet.end()).end())


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" \t>"))


def _following_bullets(lines: list[str], index: int, allowance: Iterator[int]) -> list[IssueRef]:
    refs: list[IssueRef] = []
    first_indent = 0
    for position in range(index + 1, len(lines)):
        line = lines[position]
        if not line.strip() and not refs:
            continue
        ref = _bullet_ref(line)
        if ref is None or (refs and _indent(line) < first_indent):
            break
        if not refs:
            first_indent = _indent(line)
        refs.append(_to_ref(ref))
        if len(refs) == _MAX_LISTED or next(allowance, None) is None:
            break
    return refs


def _opens_line(line: str, position: int) -> bool:
    """Only a bullet, heading, quote or emphasis marks come before position."""
    bullet = _BULLET.match(line)
    return not line[bullet.end() if bullet else 0 : position].strip(" \t>#*_~")


def _phrases(line: str, scan_from: int) -> list[tuple[int, int, bool]]:
    """(start, end, is_blocked_by) of every dependency phrase, in reading order."""
    return sorted(
        [(m.start(), m.end(), True) for m in _BLOCKED_BY.finditer(line, scan_from)]
        + [
            (m.start(), m.end(), False)
            for m in _BLOCKS.finditer(line, scan_from)
            # "Building blocks:" ends a line too, but does not head a list.
            if not _NOTHING_FOLLOWS.match(line, m.end()) or _opens_line(line, m.start())
        ]
    )


def _is_negated(line: str, start: int) -> bool:
    before = line[max(0, start - 60) : start]
    return bool(_NEGATION.search(_EMPHASIS_MARK.sub("", before).replace("’", "'")))


def _adjacent_ref(line: str, start: int) -> tuple[re.Match[str], re.Match[str]] | None:
    """The reference running straight into the phrase at start, and what links the two.

    Reads the line up to start, so only call it for a line's first phrase.
    """
    last = None
    for last in _REF.finditer(line, 0, start):
        pass
    link = _LINK_TO_PHRASE.fullmatch(line, last.end(), start) if last else None
    return (last, link) if link else None


def _line_ties(
    lines: list[str], index: int, allowance: Iterator[int]
) -> Iterator[tuple[IssueRef | None, IssueRef | None]]:
    """(blocker, blocked) pairs stated on one line; None is the issue itself."""
    line = lines[index]
    # In "- [ ] #233 - blocked by #189" the line is about #233, not this issue.
    opening = _bullet_ref(line)
    line_subject = _to_ref(opening) if opening else None
    phrases = _phrases(line, opening.end() if opening else 0)
    adjacent = _adjacent_ref(line, phrases[0][0]) if phrases else None
    expanded: set[bool] = set()  # directions that have already read the bullets below
    for position, (start, end, is_blocked_by) in enumerate(phrases):
        limit = phrases[position + 1][0] if position + 1 < len(phrases) else len(line)
        segment = _ASIDE.sub(_blank, line[end:limit])
        stop = _STOP.search(_LEADING_DASH.sub(_blank, segment))
        listed = segment[: stop.start()] if stop else segment
        subject = line_subject
        if position == 0 and adjacent:
            ref, link = adjacent
            # "#20 blocks #30" is about #20; in "Fix for #12 depends on #13" #12 is
            # only mentioned; "Note that #20 is blocked by #3" is not about this issue.
            if _opens_line(line, ref.start()):
                subject = _to_ref(ref)
            elif link["copula"]:
                continue
        if _is_negated(line, start):
            continue
        refs = [ref for ref, _ in zip(_refs(listed)[:_MAX_LISTED], allowance)]
        if not _LEADING_DASH.sub("", segment).strip(" \t:*_"):
            if is_blocked_by in expanded:
                continue
            expanded.add(is_blocked_by)
            refs = _following_bullets(lines, index, allowance)
        for ref in refs:
            blocker, blocked = (ref, subject) if is_blocked_by else (subject, ref)
            if blocker != blocked:
                yield blocker, blocked


def parse_ties(body: str | None) -> list[TextTie]:
    if not body:
        return []
    original = body.splitlines()
    lines = _searchable_lines(original)
    ties: dict[tuple[IssueRef | None, IssueRef | None], TextTie] = {}
    allowance = iter(range(_MAX_LISTED_PER_BODY))
    for index in range(len(lines)):
        excerpt = None
        for blocker, blocked in _line_ties(lines, index, allowance):
            excerpt = excerpt or original[index].strip()[:_MAX_EXCERPT]
            ties.setdefault((blocker, blocked), TextTie(blocker, blocked, excerpt))
    return list(ties.values())
