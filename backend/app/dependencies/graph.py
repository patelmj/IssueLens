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
    longest_chain = _longest_chain(ordered)
    # a -> b adds nothing when another successor of a already leads to b, by a route
    # that does not loop back through a.
    implied_ties = {
        (a, b)
        for a, b in ordered
        if any(
            other != b
            and a not in downstream[other]
            and b in downstream[other]
            and other not in downstream[b]
            for other in successors[a]
        )
    }
    # The chain is drawn link by link, so none of its own ties may be hidden.
    implied_ties -= set(zip(longest_chain, longest_chain[1:], strict=False))
    in_loop = {node for tie in loop_ties for node in tie}
    waiting = {blocked for _, blocked in active}
    tied = {node for tie in ties if tie[1] in open_ids for node in tie}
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
    return GraphAnalysis(states, loop_ties, implied_ties, longest_chain)
