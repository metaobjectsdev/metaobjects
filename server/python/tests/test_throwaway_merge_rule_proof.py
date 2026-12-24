"""Throwaway proof that a failing test blocks a merge. Never merge this file."""


def test_this_fails_on_purpose_to_prove_the_merge_rule_blocks() -> None:
    assert False, "failing on purpose: this pull request proves a failing test blocks a merge"
