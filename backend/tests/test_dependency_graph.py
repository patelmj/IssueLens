import random

from app.dependencies.graph import analyze, reachable, successors_of


def test_states():
    result = analyze({1, 2, 3, 4}, {9}, {(1, 2), (9, 3)})
    assert result.states == {
        1: "ready", 2: "blocked", 3: "ready", 4: "standalone", 9: "done",
    }


def test_implied_tie_is_flagged_and_longest_chain_found():
    result = analyze({1, 2, 3}, set(), {(1, 2), (2, 3), (1, 3)})
    assert result.implied_ties == {(1, 3)}
    assert result.longest_chain == [1, 2, 3]


def test_loop_is_flagged_and_does_not_hang():
    result = analyze({1, 2, 3}, set(), {(1, 2), (2, 1), (2, 3)})
    assert result.loop_ties == {(1, 2), (2, 1)}
    assert result.states == {1: "loop", 2: "loop", 3: "blocked"}
    assert result.longest_chain == [2, 3]


def test_ties_into_a_loop_are_not_both_implied():
    result = analyze({1, 2, 3}, set(), {(1, 2), (1, 3), (2, 3), (3, 2)})
    assert result.implied_ties == set()


def test_done_blockers_do_not_extend_the_chain():
    result = analyze({2, 3}, {1}, {(1, 2), (2, 3)})
    assert result.longest_chain == [2, 3]


def test_empty_graph():
    assert analyze(set(), set(), set()).longest_chain == []


def test_long_chain_does_not_recurse():
    ties = {(n, n + 1) for n in range(1500)}
    assert len(analyze(set(range(1501)), set(), ties).longest_chain) == 1501


def test_implied_needs_a_route_that_does_not_go_back_through_the_blocker():
    result = analyze({1, 2, 3}, set(), {(1, 2), (2, 1), (1, 3), (2, 3)})
    assert result.implied_ties == set()


def test_a_tie_into_a_closed_issue_does_not_count_as_tied():
    assert analyze({1}, {9}, {(1, 9)}).states[1] == "standalone"


def test_longest_chain_ties_are_never_implied():
    ties = {(1, 2), (2, 5), (5, 2), (1, 4), (4, 5), (2, 3), (3, 6)}
    result = analyze({1, 2, 3, 4, 5, 6}, set(), ties)
    chain = result.longest_chain
    assert not set(zip(chain, chain[1:], strict=False)) & result.implied_ties


def test_hiding_implied_ties_keeps_reachability_on_random_graphs():
    rng = random.Random(1)
    for _ in range(500):
        nodes = range(rng.randint(2, 7))
        density = rng.random()
        ties = {(a, b) for a in nodes for b in nodes if a != b and rng.random() < density}
        open_ids = {node for node in nodes if rng.random() < 0.9}
        result = analyze(open_ids, set(nodes) - open_ids, ties)
        active = {tie for tie in ties if set(tie) <= open_ids}
        before = successors_of(active)
        after = successors_of(active - result.implied_ties)
        for node in open_ids:
            assert reachable(after, node) == reachable(before, node), ties
        chain = result.longest_chain
        assert not set(zip(chain, chain[1:], strict=False)) & result.implied_ties, ties
