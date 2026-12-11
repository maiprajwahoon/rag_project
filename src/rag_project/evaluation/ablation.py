"""Unified ablation evaluation interface and adoption decision rules."""

from __future__ import annotations

import math
import time
from collections.abc import Callable, Sequence
from typing import Literal

from pydantic import BaseModel

from rag_project.evaluation.golden import GoldenItem
from rag_project.evaluation.metrics import (
    first_hit_rank,
    ndcg_at_k,
    page_recall,
    reciprocal_rank,
)
from rag_project.ingestion.models import Chunk

RetrievalFn = Callable[[str], Sequence[tuple[Chunk, float]]]


def filter_split(
    items: Sequence[GoldenItem],
    split: Literal["dev", "test", "all"] = "all",
    *,
    answerable_only: bool = False,
) -> list[GoldenItem]:
    """Filter golden items by split and optional answerability."""
    out: list[GoldenItem] = []
    for item in items:
        if split != "all" and item.split != split:
            continue
        if answerable_only and not item.answerable:
            continue
        out.append(item)
    return out


def percentile(values: Sequence[float], pct: float) -> float:
    """Compute linear-interpolated percentile over a sequence of floats."""
    if not values:
        return 0.0
    ordered = sorted(values)
    k = (len(ordered) - 1) * (pct / 100.0)
    lo = math.floor(k)
    hi = min(len(ordered) - 1, lo + 1)
    frac = k - lo
    return ordered[lo] + (ordered[hi] - ordered[lo]) * frac


class AblationResult(BaseModel):
    """Measured retrieval metrics and latency for one variant on one split."""

    variant: str
    mode: str
    contextual: bool
    split: str
    n: int
    recall_at_5: float
    mrr: float
    ndcg_at_10: float
    hit_rate_at_5: float
    p50_ms: float
    p95_ms: float


def evaluate_variant(
    *,
    variant: str,
    mode: str,
    contextual: bool,
    split: Literal["dev", "test", "all"],
    items: Sequence[GoldenItem],
    retrieve_fn: RetrievalFn,
    recall_k: int = 5,
    ndcg_k: int = 10,
) -> AblationResult:
    """Evaluate one retrieval function on the requested split of GoldenItem questions."""
    selected = filter_split(items, split, answerable_only=True)
    if not selected:
        raise ValueError(f"No answerable questions in split '{split}'")

    recalls: list[float] = []
    mrrs: list[float] = []
    ndcgs: list[float] = []
    hits: int = 0
    latencies_ms: list[float] = []

    for item in selected:
        t0 = time.perf_counter()
        results = retrieve_fn(item.question)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        latencies_ms.append(elapsed_ms)

        pages = [chunk.source_path for chunk, _ in results]
        top5_pages = pages[:recall_k]
        if first_hit_rank(top5_pages, item.pages) is not None:
            hits += 1
        recalls.append(page_recall(top5_pages, item.pages))
        mrrs.append(reciprocal_rank(top5_pages, item.pages))
        ndcgs.append(ndcg_at_k(pages, item.pages, k=ndcg_k))

    n = len(selected)
    return AblationResult(
        variant=variant,
        mode=mode,
        contextual=contextual,
        split=split,
        n=n,
        recall_at_5=sum(recalls) / n,
        mrr=sum(mrrs) / n,
        ndcg_at_10=sum(ndcgs) / n,
        hit_rate_at_5=hits / n,
        p50_ms=percentile(latencies_ms, 50.0),
        p95_ms=percentile(latencies_ms, 95.0),
    )


class AdoptionDecision(BaseModel):
    """Structured outcome from applying the Step 5 adoption decision rule."""

    technique: str
    adopted: bool
    reason: str
    recall_delta_pts: float
    mrr_delta_pts: float
    latency_delta_ms: float
    faithfulness_delta_pts: float = 0.0
    refusal_delta_pts: float = 0.0


def evaluate_adoption(
    *,
    technique: str,
    baseline: AblationResult,
    candidate: AblationResult,
    faithfulness_delta_pts: float = 0.0,
    refusal_delta_pts: float = 0.0,
    min_retrieval_gain_pts: float = 2.0,
    max_latency_penalty_ms: float = 300.0,
    min_generation_gain_pts: float = 5.0,
) -> AdoptionDecision:
    """Decide whether a technique meets the TEST-split quality/latency rule."""
    recall_pts = (candidate.recall_at_5 - baseline.recall_at_5) * 100.0
    mrr_pts = (candidate.mrr - baseline.mrr) * 100.0
    latency_ms = candidate.p50_ms - baseline.p50_ms

    retrieval_ok = (
        max(recall_pts, mrr_pts) + 1e-9 >= min_retrieval_gain_pts
        and latency_ms <= max_latency_penalty_ms + 1e-9
    )
    generation_ok = (
        max(faithfulness_delta_pts, refusal_delta_pts) + 1e-9 >= min_generation_gain_pts
    )
    adopted = retrieval_ok or generation_ok

    reasons: list[str] = []
    if retrieval_ok:
        reasons.append(
            f"retrieval gain (Recall@5 {recall_pts:+.2f} pts, MRR {mrr_pts:+.2f} pts) "
            f"within latency budget ({latency_ms:+.1f} ms)"
        )
    if generation_ok:
        reasons.append(
            f"generation gain (faithfulness {faithfulness_delta_pts:+.2f} pts, "
            f"refusal {refusal_delta_pts:+.2f} pts)"
        )
    if not adopted:
        if max(recall_pts, mrr_pts) >= min_retrieval_gain_pts:
            reasons.append(
                f"rejected: latency penalty {latency_ms:+.1f} ms exceeds {max_latency_penalty_ms:.0f} ms limit"
            )
        else:
            reasons.append(
                f"rejected: gains (Recall@5 {recall_pts:+.2f} pts, MRR {mrr_pts:+.2f} pts, "
                f"faith {faithfulness_delta_pts:+.2f} pts, ref {refusal_delta_pts:+.2f} pts) below threshold"
            )

    return AdoptionDecision(
        technique=technique,
        adopted=adopted,
        reason="; ".join(reasons),
        recall_delta_pts=round(recall_pts, 3),
        mrr_delta_pts=round(mrr_pts, 3),
        latency_delta_ms=round(latency_ms, 2),
        faithfulness_delta_pts=round(faithfulness_delta_pts, 3),
        refusal_delta_pts=round(refusal_delta_pts, 3),
    )


def format_ablation_markdown(
    results: Sequence[AblationResult], *, title: str = "Retrieval Ablation Results"
) -> str:
    """Format ablation variant results grouped cleanly by split."""
    lines = [f"# {title}", ""]
    for split in ("dev", "test"):
        rows = [r for r in results if r.split == split]
        if not rows:
            continue
        lines.extend(
            [
                f"## {split.upper()} Split ({rows[0].n} answerable questions)",
                "",
                "| Variant | Mode | Contextual | Recall@5 | MRR | nDCG@10 | Hit@5 | p50 (ms) | p95 (ms) |",
                "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
            ]
        )
        for r in rows:
            ctx_label = "yes" if r.contextual else "no"
            lines.append(
                f"| `{r.variant}` | `{r.mode}` | {ctx_label} "
                f"| {r.recall_at_5:.3f} | {r.mrr:.3f} | {r.ndcg_at_10:.3f} "
                f"| {r.hit_rate_at_5:.3f} | {r.p50_ms:.1f} | {r.p95_ms:.1f} |"
            )
        lines.append("")
    return "\n".join(lines)
