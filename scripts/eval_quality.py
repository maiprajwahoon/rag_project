"""Evaluate Step 4 generation quality (faithfulness, relevance, refusal accuracy) on golden_v2."""

from __future__ import annotations

import argparse
import json
import os
from datetime import UTC, datetime
from pathlib import Path

from rag_project.config import get_settings
from rag_project.evaluation.ablation import filter_split
from rag_project.evaluation.generation_eval import (
    CachedLLM,
    QualityConfigResult,
    evaluate_generation_quality,
)
from rag_project.evaluation.golden import load_golden
from rag_project.generation.generator import Generator
from rag_project.generation.llm import GeminiClient
from rag_project.indexing.embedder import Embedder
from rag_project.indexing.store import QdrantStore
from rag_project.rag import ChunkSearcher, RagService
from rag_project.retrieval.bm25 import BM25Index
from rag_project.retrieval.retriever import HybridRetriever, Mode
from rag_project.retrieval.techniques import LazyReranker


class _RetrieverAdapter:
    """Adapt HybridRetriever into RagService's ChunkSearcher protocol."""

    def __init__(self, retriever: HybridRetriever, mode: Mode, query_fn: object = None) -> None:
        self._retriever = retriever
        self._mode = mode
        self._current_query = ""
        self._query_fn = query_fn

    def set_query(self, question: str) -> None:
        self._current_query = question

    def search(self, _vector: list[float], _k: int, /) -> list[tuple]:
        return self._retriever.retrieve(self._current_query, self._mode)


class _AdaptedService:
    def __init__(self, inner: RagService, adapter: _RetrieverAdapter) -> None:
        self._inner = inner
        self._adapter = adapter

    def ask(self, question: str):  # type: ignore[no-untyped-def]
        self._adapter.set_query(question)
        return self._inner.ask(question)


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qdrant-url", default=None, help="Override QDRANT_URL.")
    parser.add_argument("--golden", default="eval/golden_v2.jsonl")
    parser.add_argument("--split", choices=["dev", "test", "all"], default="test")
    parser.add_argument(
        "--configs",
        nargs="+",
        default=["default_hybrid", "candidate_ctx"],
        help="Configurations to evaluate.",
    )
    parser.add_argument("--out", default="eval/ablation/generation.md")
    parser.add_argument("--json-out", default="eval/ablation/generation.json")
    parser.add_argument("--interval", type=float, default=4.2)
    return parser.parse_args()


def main() -> int:
    """Run generation quality evaluation across selected configs on golden_v2."""
    args = _parse_args()
    if args.qdrant_url:
        os.environ["QDRANT_URL"] = args.qdrant_url
        if "localhost" in args.qdrant_url or "127.0.0.1" in args.qdrant_url:
            os.environ["QDRANT_API_KEY"] = ""
        get_settings.cache_clear()
    settings = get_settings()

    embedder = Embedder()
    embedder.embed_query("warmup")
    plain_store = QdrantStore(collection_name="fastapi_docs_ablate")
    ctx_store = QdrantStore(collection_name="fastapi_docs_ctx")
    plain_chunks = plain_store.all_chunks()
    ctx_chunks = ctx_store.all_chunks()
    bm25_plain = BM25Index(plain_chunks, use_contextual_prefix=False)
    bm25_ctx = BM25Index(ctx_chunks, use_contextual_prefix=True)
    reranker = LazyReranker()

    cache_path = Path("eval/cache/llm_cache.json")
    base_answer_llm = GeminiClient(
        model=settings.llm_model_answer,
        thinking_budget=settings.llm_thinking_budget,
        max_output_tokens=settings.llm_max_output_tokens,
    )
    base_fast_llm = GeminiClient(
        model=settings.llm_model_fast,
        thinking_budget=settings.llm_thinking_budget,
        max_output_tokens=256,
    )

    import time as _time

    _last_real_call: list[float | None] = [None]

    class _PacedInner:
        def __init__(self, inner: GeminiClient) -> None:
            self._inner = inner

        def complete(self, system: str, user: str) -> str:
            if _last_real_call[0] is not None and args.interval > 0:
                wait = args.interval - (_time.monotonic() - _last_real_call[0])
                if wait > 0:
                    _time.sleep(wait)
                    answer_llm.total_sleep_s += wait
            out = self._inner.complete(system, user)
            _last_real_call[0] = _time.monotonic()
            return out

    answer_llm = CachedLLM(
        _PacedInner(base_answer_llm),
        cache_path,
        min_interval=0.0,
        namespace=f"gen::{settings.llm_model_answer}::tb{settings.llm_thinking_budget}",
    )
    fast_llm = CachedLLM(
        _PacedInner(base_fast_llm),
        cache_path,
        min_interval=0.0,
        namespace=f"judge::{settings.llm_model_fast}",
    )
    generator = Generator(answer_llm)

    config_map: dict[str, tuple[HybridRetriever, Mode]] = {
        "default_hybrid": (
            HybridRetriever(
                embedder, plain_store, bm25_plain, reranker, candidate_k=20, k=5
            ),
            "hybrid",
        ),
        "candidate_ctx": (
            HybridRetriever(
                embedder, ctx_store, bm25_ctx, reranker, candidate_k=20, k=5
            ),
            "hybrid",
        ),
        "candidate_ctx_mmr": (
            HybridRetriever(
                embedder,
                ctx_store,
                bm25_ctx,
                reranker,
                candidate_k=20,
                k=5,
                enable_mmr=True,
            ),
            "hybrid",
        ),
        "candidate_ctx_parent_child": (
            HybridRetriever(
                embedder,
                ctx_store,
                bm25_ctx,
                reranker,
                candidate_k=20,
                k=5,
                all_chunks=ctx_chunks,
                enable_parent_child=True,
            ),
            "hybrid",
        ),
        "candidate_ctx_decomp": (
            HybridRetriever(
                embedder,
                ctx_store,
                bm25_ctx,
                reranker,
                candidate_k=20,
                k=5,
                enable_query_decomposition=True,
                decomposition_llm=fast_llm,
            ),
            "hybrid",
        ),
        "candidate_ctx_rerank": (
            HybridRetriever(
                embedder, ctx_store, bm25_ctx, reranker, candidate_k=20, k=5
            ),
            "hybrid_rerank",
        ),
    }

    items = filter_split(load_golden(Path(args.golden)), args.split)
    results: list[QualityConfigResult] = []

    def _call_total() -> int:
        return answer_llm.total_calls + fast_llm.total_calls

    def _sleep_total() -> float:
        return answer_llm.total_sleep_s + fast_llm.total_sleep_s

    for name in args.configs:
        if name not in config_map:
            raise ValueError(f"Unknown config: {name}")
        retriever, mode = config_map[name]
        adapter = _RetrieverAdapter(retriever, mode)
        searcher: ChunkSearcher = adapter  # type: ignore[assignment]
        service = _AdaptedService(RagService(embedder, searcher, generator, k=5), adapter)
        print(f"[eval_quality] config={name} split={args.split} ({len(items)}q) ...", flush=True)
        res = evaluate_generation_quality(
            config_name=name,
            split=args.split,
            asker=service,
            items=items,
            relevance_judge=fast_llm,
            llm_call_counter=_call_total,
            sleep_seconds_counter=_sleep_total,
            progress=lambda i, n, qid, ref, cfg=name: print(
                f"  [{cfg} {i}/{n}] {qid} refused={ref} "
                f"(real ans={answer_llm.real_calls} judge={fast_llm.real_calls})",
                flush=True,
            ),
        )
        results.append(res)

    def _fmt_ci(val: float | None, ci: tuple[float, float] | None, n: int) -> str:
        base = f"{val or 0.0:.3f}"
        if ci is not None:
            return f"{base} [{ci[0]:.3f}–{ci[1]:.3f}] (n={n})"
        return f"{base} (n={n})"

    def _fmt_ms_ci(val: float, ci: tuple[float, float] | None, n: int) -> str:
        if ci is not None:
            return f"{val:.1f} ms [{ci[0]:.1f}–{ci[1]:.1f}] (n={n})"
        return f"{val:.1f} ms (n={n})"

    date_str = datetime.now(UTC).strftime("%Y-%m-%d")
    lines = [
        f"# Generation Quality Evaluation ({date_str})",
        "",
        f"- **Dataset**: `{args.golden}` (`{args.split}` split, n={len(items)} questions)",
        f"- **Answer Model**: `{settings.llm_model_answer}`",
        f"- **Judge / Fast Model**: `{settings.llm_model_fast}`",
        "",
        "| Config | Split | Faithfulness | Answer Relevance | Refusal Accuracy (95% CI) | Correct Refusals (Unans) | Wrong Refusals (Ans) | Wrong Ans (Unans) | Avg LLM Calls | Avg Latency | p50 Latency (95% CI) |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for r in results:
        unans_ci = (
            f" [{r.unanswerable_refusal_ci[0]:.3f}–{r.unanswerable_refusal_ci[1]:.3f}]"
            if r.unanswerable_refusal_ci is not None
            else ""
        )
        lines.append(
            f"| `{r.config}` | `{r.split}` "
            f"| {r.faithfulness_verifier or 0.0:.3f} (n={r.n_faithful_scored}) "
            f"| {r.answer_relevance or 0.0:.3f} (n={r.n_relevance_scored}) "
            f"| {_fmt_ci(r.refusal_accuracy, r.refusal_accuracy_ci, r.n_total)} "
            f"| {r.unanswerable_refusal_rate or 0.0:.3f} ({r.correct_refusals}/{r.n_unanswerable}){unans_ci} "
            f"| {r.wrong_refusals}/{r.n_answerable} "
            f"| {r.wrong_answers_unanswerable}/{r.n_unanswerable} "
            f"| {r.avg_llm_calls:.2f} (n={r.n_total}) "
            f"| {r.avg_latency_ms:.1f} ms (n={r.n_total}) "
            f"| {_fmt_ms_ci(r.p50_latency_ms, r.p50_latency_ci_ms, r.n_total)} |"
        )
    lines.append("")

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines), encoding="utf-8")

    json_path = Path(args.json_out)
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(
        json.dumps([r.model_dump() for r in results], indent=2),
        encoding="utf-8",
    )
    print(f"Wrote {out_path} and {json_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
