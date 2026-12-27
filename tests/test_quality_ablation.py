"""Tests for golden_v2 scoring, split handling, retrieval techniques, and decision rules (fakes only)."""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from rag_project.evaluation.ablation import (
    AblationResult,
    bootstrap_ci,
    evaluate_adoption,
    evaluate_variant,
    filter_split,
    wilson_ci,
)
from rag_project.evaluation.generation_eval import (
    evaluate_generation_quality,
    parse_relevance_verdict,
)
from rag_project.evaluation.golden import GoldenItem
from rag_project.evaluation.metrics import ndcg_at_k
from rag_project.generation.schema import AnswerResult
from rag_project.ingestion.contextual import (
    ChunkContextCache,
    build_contextual_prefix,
    contextualize_chunk_text,
)
from rag_project.ingestion.models import Chunk
from rag_project.retrieval.bm25 import BM25Index
from rag_project.retrieval.retriever import HybridRetriever
from rag_project.retrieval.techniques import (
    LazyReranker,
    decompose_question,
    expand_parent_child,
    fuse_subquery_results,
    is_multihop_question,
    mmr_diversify,
)


def _chunk(
    cid: str,
    page: str,
    text: str,
    *,
    idx: int = 0,
    heading: str = "Section",
    title: str = "Doc",
) -> Chunk:
    return Chunk(
        chunk_id=cid,
        doc_id=page,
        source_path=page,
        title=title,
        heading_path=heading,
        chunk_index=idx,
        text=text,
        token_count=max(1, len(text.split())),
    )


def test_ndcg_at_k_unique_page_gains_and_validation() -> None:
    assert ndcg_at_k(["a.md", "b.md"], ["a.md"], k=10) == pytest.approx(1.0)
    # Repeated copies of a.md must NOT score 1.0 when b.md is also expected
    repeated = ndcg_at_k(["a.md", "a.md", "a.md"], ["a.md", "b.md"], k=10)
    ideal_two = 1.0 / math.log2(2) + 1.0 / math.log2(3)
    assert repeated == pytest.approx((1.0 / math.log2(2)) / ideal_two)

    lower_rank = ndcg_at_k(["x.md", "a.md"], ["a.md"], k=10)
    assert lower_rank == pytest.approx(1.0 / math.log2(3))
    assert ndcg_at_k(["x.md", "a.md"], ["a.md"], k=1) == pytest.approx(0.0)

    with pytest.raises(ValueError):
        ndcg_at_k(["a.md"], [], k=10)
    with pytest.raises(ValueError):
        ndcg_at_k(["a.md"], ["a.md"], k=0)


def test_split_handling_filters_dev_test_and_answerable() -> None:
    items = [
        GoldenItem(id="d1", question="q1", pages=["a.md"], answerable=True, split="dev"),
        GoldenItem(id="d2", question="q2", pages=[], answerable=False, split="dev"),
        GoldenItem(id="t1", question="q3", pages=["b.md"], answerable=True, split="test"),
        GoldenItem(id="t2", question="q4", pages=["c.md"], answerable=True, split="test"),
    ]
    assert [i.id for i in filter_split(items, "dev")] == ["d1", "d2"]
    assert [i.id for i in filter_split(items, "dev", answerable_only=True)] == ["d1"]
    assert [i.id for i in filter_split(items, "test")] == ["t1", "t2"]
    assert len(filter_split(items, "all", answerable_only=True)) == 3


def test_decision_rule_adoption_and_rejections() -> None:
    base = AblationResult(
        variant="hybrid_plain",
        mode="hybrid",
        contextual=False,
        split="test",
        n=60,
        recall_at_5=0.900,
        mrr=0.850,
        ndcg_at_10=0.870,
        hit_rate_at_5=0.950,
        p50_ms=50.0,
        p95_ms=90.0,
    )

    # +3 pts MRR and +10 ms latency -> adopt
    good_ctx = base.model_copy(update={"mrr": 0.880, "p50_ms": 60.0})
    d_ok = evaluate_adoption(technique="contextual_prefix", baseline=base, candidate=good_ctx)
    assert d_ok.adopted is True
    assert d_ok.mrr_delta_pts == pytest.approx(3.0)

    # +3 pts MRR but +450 ms latency -> reject (> 300 ms limit)
    slow_rerank = base.model_copy(update={"mrr": 0.880, "p50_ms": 500.0})
    d_slow = evaluate_adoption(technique="reranker", baseline=base, candidate=slow_rerank)
    assert d_slow.adopted is False
    assert "exceeds 300 ms" in d_slow.reason

    # Marginal retrieval gain but +6 pts faithfulness -> adopt via generation rule
    faith_boost = base.model_copy(update={"mrr": 0.855, "p50_ms": 100.0})
    d_faith = evaluate_adoption(
        technique="faith_helper",
        baseline=base,
        candidate=faith_boost,
        faithfulness_delta_pts=6.0,
    )
    assert d_faith.adopted is True

    # Below all thresholds -> reject
    tiny = base.model_copy(update={"recall_at_5": 0.905, "mrr": 0.855, "p50_ms": 55.0})
    d_tiny = evaluate_adoption(technique="mmr", baseline=base, candidate=tiny)
    assert d_tiny.adopted is False


def test_evaluate_variant_computes_all_metrics() -> None:
    items = [
        GoldenItem(id="1", question="alpha", pages=["a.md"], answerable=True, split="test"),
        GoldenItem(
            id="2",
            question="beta",
            pages=["b.md", "c.md"],
            answerable=True,
            split="test",
        ),
    ]
    c_a = _chunk("a::0", "a.md", "alpha text")
    c_b = _chunk("b::0", "b.md", "beta text")
    c_x = _chunk("x::0", "x.md", "noise")

    def fake_retrieve(q: str) -> list[tuple[Chunk, float]]:
        if q == "alpha":
            return [(c_a, 0.9), (c_x, 0.1)]
        return [(c_x, 0.9), (c_b, 0.8)]

    res = evaluate_variant(
        variant="fake_hybrid",
        mode="hybrid",
        contextual=False,
        split="test",
        items=items,
        retrieve_fn=fake_retrieve,
    )
    assert res.n == 2
    assert res.hit_rate_at_5 == pytest.approx(1.0)
    assert res.recall_at_5 == pytest.approx((1.0 + 0.5) / 2)
    assert res.mrr == pytest.approx((1.0 + 0.5) / 2)
    assert 0.0 < res.ndcg_at_10 <= 1.0


def test_contextual_prefix_and_hash_cache(tmp_path: Path) -> None:
    chunk = _chunk("c1", "cors.md", "Enable CORSMiddleware.", title="CORS")
    prefix = build_contextual_prefix(chunk)
    assert "Document: CORS (cors.md)" in prefix
    assert "Section: Section" in prefix
    assert "Enable CORSMiddleware." in contextualize_chunk_text(chunk)

    calls = 0

    class _FakeContextLLM:
        def complete(self, system: str, user: str) -> str:
            nonlocal calls
            calls += 1
            return "Explains how to enable CORS headers in FastAPI."

    cache = ChunkContextCache(tmp_path / "ctx_cache.json")
    s1 = cache.get_or_generate(chunk, llm=_FakeContextLLM())
    s2 = cache.get_or_generate(chunk, llm=_FakeContextLLM())
    assert s1 == s2
    assert calls == 1


def test_techniques_mmr_parent_child_decomp_and_bm25_mode() -> None:
    c0 = _chunk("doc::0", "doc.md", "fast api python web", idx=0)
    c1 = _chunk("doc::1", "doc.md", "fast api python web duplicate content", idx=1)
    c2 = _chunk("doc::2", "doc.md", "closing cleanup note", idx=2)
    c_other = _chunk("other::0", "other.md", "oauth bearer token scopes security", idx=0)

    # MMR picks c0 first, then prefers c_other over near-duplicate c1
    diversified = mmr_diversify([(c0, 0.95), (c1, 0.94), (c_other, 0.90)], k=2, lambda_mult=0.5)
    assert [c.chunk_id for c, _ in diversified] == ["doc::0", "other::0"]

    # Parent-child expands c1 with c0 and c2
    expanded = expand_parent_child([(c1, 0.9)], [c0, c1, c2], k=3, window=1)
    assert {c.chunk_id for c, _ in expanded} == {"doc::0", "doc::1", "doc::2"}

    # Multihop classifier and decomposition
    assert is_multihop_question("How does FastAPI dependency caching work?") is False
    assert is_multihop_question("Compare APIRouter versus sub-application mounts") is True
    assert len(decompose_question("Compare APIRouter versus sub-application mounts?")) == 2

    fused = fuse_subquery_results([[(c0, 0.9)], [(c_other, 0.8), (c0, 0.7)]], k=2)
    assert fused[0][0].chunk_id == "doc::0"

    # HybridRetriever bm25 mode without hitting store
    class _FailingStore:
        def search(self, query_vector: list[float], k: int, /) -> list[tuple[Chunk, float]]:
            raise AssertionError("BM25 mode should not call vector store")

    class _NoopEmbedder:
        def embed_query(self, text: str, /) -> list[float]:
            raise AssertionError("BM25 mode should not call embedder")

    bm25 = BM25Index([c0, c1, c2, c_other])
    retriever = HybridRetriever(
        embedder=_NoopEmbedder(),
        store=_FailingStore(),
        keyword=bm25,
        k=2,
    )
    bm25_hits = retriever.retrieve("oauth bearer token", mode="bm25")
    assert bm25_hits[0][0].chunk_id == "other::0"

    lazy = LazyReranker()
    assert lazy.is_loaded() is False


def test_generation_quality_metrics_and_relevance_parser() -> None:
    parsed = parse_relevance_verdict('Result: {"relevant": true, "reason": "direct"}')
    assert parsed.relevant is True

    c = _chunk("a::0", "a.md", "FastAPI returns 413 Content Too Large when exceeded.")
    items = [
        GoldenItem(id="1", question="What code?", pages=["a.md"], answerable=True, split="test"),
        GoldenItem(id="2", question="Mars rover price?", pages=[], answerable=False, split="test"),
    ]

    class _FakeAsker:
        def ask(self, q: str) -> AnswerResult:
            if "Mars" in q:
                return AnswerResult(
                    question=q,
                    answer="Not supported.",
                    refused=True,
                    refusal_reason="insufficient_evidence",
                    attempts=1,
                )
            return AnswerResult(
                question=q,
                answer="FastAPI returns 413 Content Too Large [a::0].",
                refused=False,
                citations=[c],
                attempts=1,
            )

    class _FakeJudge:
        def complete(self, system: str, user: str) -> str:
            return json.dumps({"relevant": True, "reason": "answers directly"})

    summary = evaluate_generation_quality(
        config_name="fake",
        split="test",
        asker=_FakeAsker(),
        items=items,
        relevance_judge=_FakeJudge(),
    )
    assert summary.refusal_accuracy == pytest.approx(1.0)
    assert summary.unanswerable_refusal_rate == pytest.approx(1.0)
    assert summary.answer_relevance == pytest.approx(1.0)
    assert summary.faithfulness_verifier is not None and summary.faithfulness_verifier > 0.5
    assert summary.avg_llm_calls == pytest.approx(1.0)


def test_verifier_strips_inline_hex_citations_and_grouped_stream_ids() -> None:
    from rag_project.generation.verifier import compute_groundedness
    from rag_project.streaming import (
        extract_inline_citations,
        validate_streamed_citations,
    )

    cid1 = "67ab7429fa304ad0bc261e1706d11327::0001"
    cid2 = "67ab7429fa304ad0bc261e1706d11327::0003"
    extracted = extract_inline_citations(
        f"Artists reveal political sentiments [{cid1}]. Covers VARC and Quant [{cid1}, {cid2}]."
    )
    assert extracted == [cid1, cid2]
    ok, valid_ids = validate_streamed_citations(f"Summary [{cid1}, {cid2}].", {cid1, cid2})
    assert ok is True
    assert valid_ids == [cid1, cid2]

    c1 = _chunk(
        cid1,
        "paper.pdf",
        "Rearrange sentences 1 2 3 4 into a coherent paragraph about artists making political sentiments known.",
    )
    c2 = _chunk(
        cid2,
        "paper.pdf",
        "VARC reading comprehension passages and Quant arithmetic percentage algebra distance speed time.",
    )
    ans = (
        f"The first question is about finding the sequence of sentences regarding artists making political sentiments known [{cid1}]. "
        f"The exam covers VARC reading comprehension passages and Quant arithmetic percentage problems [{cid1}, {cid2}]."
    )
    report = compute_groundedness(ans, [c1, c2])
    assert report.score >= 0.75
    assert report.verified_claims == 2


def test_verifier_blind_labels_and_metrics_calculation(tmp_path: Path) -> None:
    import sys

    sys.path.insert(0, str(Path("scripts").resolve()))
    import eval_verifier

    labels_file = Path("eval/verifier_labels.jsonl")
    items = eval_verifier.load_label_items(labels_file)
    assert len(items) == 50
    raw_lines = labels_file.read_text(encoding="utf-8").splitlines()
    for line in raw_lines:
        obj = json.loads(line)
        assert "predicted_supported" not in obj
        assert "score" not in obj
        assert isinstance(obj["label"], bool)

    assert Path("eval/verifier_predictions.jsonl").exists()

    sample = [
        eval_verifier.VerifierLabelItem(
            id="s1", source_text="A", claim="A", label=True
        ),
        eval_verifier.VerifierLabelItem(
            id="s2", source_text="B", claim="B", label=True
        ),
        eval_verifier.VerifierLabelItem(
            id="s3", source_text="C", claim="X", label=False
        ),
        eval_verifier.VerifierLabelItem(
            id="s4", source_text="D", claim="D", label=False
        ),
    ]
    preds = {"s1": True, "s2": False, "s3": False, "s4": True}
    # tp=1 (s1), fn=1 (s2), tn=1 (s3), fp=1 (s4) -> agreement=0.5, precision=0.5, recall=0.5, kappa=0.0
    m = eval_verifier.score_verifier_labels(sample, preds)
    assert m.n_labeled == 4
    assert m.agreement == pytest.approx(0.5)
    assert m.precision == pytest.approx(0.5)
    assert m.recall == pytest.approx(0.5)
    assert m.cohens_kappa == pytest.approx(0.0)
    assert m.tp == 1 and m.fp == 1 and m.tn == 1 and m.fn == 1

    # write_predictions_file writes separate JSONL without mutating labels file
    out_preds = tmp_path / "preds.jsonl"
    eval_verifier.write_predictions_file(sample[:2], out_preds)
    assert len(out_preds.read_text(encoding="utf-8").splitlines()) == 2


def test_wilson_and_bootstrap_ci_and_refusal_counts() -> None:
    assert wilson_ci(0, 0) is None
    lo, hi = wilson_ci(23, 23) or (0.0, 0.0)
    assert 0.80 < lo < hi <= 1.0
    lo_b, hi_b = bootstrap_ci([10.0, 20.0, 30.0, 40.0, 50.0], "median") or (0.0, 0.0)
    assert lo_b <= 30.0 <= hi_b

    items = [
        GoldenItem(id="q1", question="A1", pages=["a.md"], answerable=True, split="dev"),
        GoldenItem(id="q2", question="A2", pages=["a.md"], answerable=True, split="dev"),
        GoldenItem(id="u1", question="U1", pages=[], answerable=False, split="dev"),
        GoldenItem(id="u2", question="U2", pages=[], answerable=False, split="dev"),
    ]

    class _MixedAsker:
        def ask(self, q: str) -> AnswerResult:
            # A1 answered, A2 wrong refusal, U1 correct refusal, U2 wrong answer
            refused = q in {"A2", "U1"}
            return AnswerResult(
                question=q,
                answer="Refused" if refused else "Answer [c::0]",
                refused=refused,
                refusal_reason="insufficient_evidence" if refused else None,
                citations=[] if refused else [_chunk("c::0", "a.md", "fact")],
                attempts=1,
            )

    res = evaluate_generation_quality(
        config_name="test_cfg",
        split="dev",
        asker=_MixedAsker(),
        items=items,
    )
    assert res.n_total == 4
    assert res.correct_refusals == 1
    assert res.wrong_refusals == 1
    assert res.wrong_answers_unanswerable == 1
    assert res.refusal_accuracy_ci is not None
    assert res.unanswerable_refusal_ci is not None
    assert res.p50_latency_ci_ms is not None


def test_golden_v3_confirm_no_overlap_with_v1_or_v2() -> None:
    from rag_project.evaluation.golden import load_golden

    v1 = load_golden(Path("eval/golden.jsonl"))
    v2 = load_golden(Path("eval/golden_v2.jsonl"))
    v3 = load_golden(Path("eval/golden_v3_confirm.jsonl"))
    assert len(v3) == 35
    assert sum(1 for i in v3 if i.answerable) == 28
    assert sum(1 for i in v3 if not i.answerable) == 7

    prior_pages = {p for item in (*v1, *v2) for p in item.pages}
    prior_questions = {item.question.strip().lower() for item in (*v1, *v2)}
    for item in v3:
        assert item.question.strip().lower() not in prior_questions
        assert not (set(item.pages) & prior_pages)

    docs_root = Path("data/raw/fastapi/docs/en/docs")
    if docs_root.exists():
        for item in v3:
            for page in item.pages:
                assert (docs_root / page).is_file(), f"Missing page {page}"


def test_verifier_merges_colon_leadin_with_body() -> None:
    from rag_project.generation.verifier import compute_groundedness

    chunk = _chunk("q47::0", "cat.pdf", "47. Ajay and Brinda answer is option A 2/(x+1).")
    ans = "The correct option is:\nA. 2/(x+1) for Brinda [q47::0]"
    report = compute_groundedness(ans, [chunk])
    assert report.verified_claims == report.total_claims
    assert all(c.supported for c in report.claims)
    assert report.score >= 0.45
