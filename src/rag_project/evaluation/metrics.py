"""Retrieval metrics computed at page level."""

from __future__ import annotations

import math
from collections.abc import Sequence


def first_hit_rank(
    retrieved_pages: Sequence[str], expected_pages: Sequence[str]
) -> int | None:
    """Return the 1-based rank of the first chunk on an expected page, or None."""
    expected = set(expected_pages)
    for rank, page in enumerate(retrieved_pages, start=1):
        if page in expected:
            return rank
    return None


def page_recall(retrieved_pages: Sequence[str], expected_pages: Sequence[str]) -> float:
    """Fraction of expected pages that appear among the retrieved pages."""
    expected = set(expected_pages)
    if not expected:
        raise ValueError("expected_pages must not be empty")
    return len(expected & set(retrieved_pages)) / len(expected)


def reciprocal_rank(
    retrieved_pages: Sequence[str], expected_pages: Sequence[str]
) -> float:
    """Return 1/rank of the first hit, or 0.0 when nothing matches."""
    rank = first_hit_rank(retrieved_pages, expected_pages)
    return 0.0 if rank is None else 1.0 / rank


def ndcg_at_k(
    retrieved_pages: Sequence[str], expected_pages: Sequence[str], k: int = 10
) -> float:
    """Compute unique-page binary nDCG@k over retrieved page paths."""
    expected = set(expected_pages)
    if not expected:
        raise ValueError("expected_pages must not be empty")
    if k <= 0:
        raise ValueError("k must be positive")
    seen_hits: set[str] = set()
    dcg = 0.0
    for rank, page in enumerate(retrieved_pages[:k], start=1):
        if page in expected and page not in seen_hits:
            seen_hits.add(page)
            dcg += 1.0 / math.log2(rank + 1)
    ideal_hits = min(len(expected), k)
    idcg = sum(1.0 / math.log2(rank + 1) for rank in range(1, ideal_hits + 1))
    return dcg / idcg if idcg > 0.0 else 0.0
