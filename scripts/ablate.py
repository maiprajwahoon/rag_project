"""Run retrieval variant ablations on golden_v2.jsonl (never modifying fastapi_docs)."""

from __future__ import annotations

import argparse
import json
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from rag_project.config import get_settings
from rag_project.evaluation.ablation import (
    AblationResult,
    evaluate_variant,
    format_ablation_markdown,
)
from rag_project.evaluation.generation_eval import CachedLLM
from rag_project.evaluation.golden import load_golden
from rag_project.generation.llm import GeminiClient
from rag_project.indexing.embedder import Embedder
from rag_project.indexing.pipeline import build_index
from rag_project.indexing.store import QdrantStore
from rag_project.retrieval.bm25 import BM25Index
from rag_project.retrieval.retriever import HybridRetriever, Mode
from rag_project.retrieval.techniques import LazyReranker

_PLAIN_COLLECTION = "fastapi_docs_ablate"
_CTX_COLLECTION = "fastapi_docs_ctx"


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qdrant-url", default=None, help="Override QDRANT_URL.")
    parser.add_argument(
        "--golden", default="eval/golden_v2.jsonl", help="Golden v2 JSONL path."
    )
    parser.add_argument(
        "--out", default="eval/ablation/results.md", help="Markdown report path."
    )
    parser.add_argument(
        "--json-out",
        default="eval/ablation/results.json",
        help="JSON results path.",
    )
    parser.add_argument(
        "--reindex",
        action="store_true",
        help="Rebuild ablation collections even if they already exist.",
    )
    parser.add_argument(
        "--no-llm-decomp",
        action="store_true",
        help="Skip LLM decomposition and use deterministic query splitter.",
    )
    return parser.parse_args()


def _ensure_ablation_collections(embedder: Embedder, *, force: bool) -> None:
    cwd = Path.cwd()
    docs_root = cwd / "data" / "raw" / "fastapi" / "docs" / "en" / "docs"
    docs_src_root = cwd / "data" / "raw" / "fastapi" / "docs" / "en" / "docs_src"

    plain_store = QdrantStore(collection_name=_PLAIN_COLLECTION)
    if force or not plain_store._client.collection_exists(_PLAIN_COLLECTION):
        build_index(
            docs_root=docs_root,
            docs_src_root=docs_src_root,
            collection_name=_PLAIN_COLLECTION,
            contextual_prefix=False,
            embedder=embedder,
        )

    ctx_store = QdrantStore(collection_name=_CTX_COLLECTION)
    if force or not ctx_store._client.collection_exists(_CTX_COLLECTION):
        build_index(
            docs_root=docs_root,
            docs_src_root=docs_src_root,
            collection_name=_CTX_COLLECTION,
            contextual_prefix=True,
            embedder=embedder,
        )


def main() -> int:
    """Index plain and contextual collections, run 8 retrieval variants, write report."""
    args = _parse_args()
    if args.qdrant_url:
        os.environ["QDRANT_URL"] = args.qdrant_url
        if "localhost" in args.qdrant_url or "127.0.0.1" in args.qdrant_url:
            os.environ["QDRANT_API_KEY"] = ""
        get_settings.cache_clear()
    get_settings()

    embedder = Embedder()
    embedder.embed_query("warmup")
    _ensure_ablation_collections(embedder, force=args.reindex)

    plain_store = QdrantStore(collection_name=_PLAIN_COLLECTION)
    ctx_store = QdrantStore(collection_name=_CTX_COLLECTION)
    plain_chunks = plain_store.all_chunks()
    ctx_chunks = ctx_store.all_chunks()

    reranker = LazyReranker()
    reranker.rerank("warmup", plain_chunks[:2], 2)

    decomp_llm: CachedLLM | None = None
    settings = get_settings()
    if not args.no_llm_decomp and settings.llm_api_key.get_secret_value():
        decomp_llm = CachedLLM(
            GeminiClient(
                model=settings.llm_model_fast,
                thinking_budget=settings.llm_thinking_budget,
                max_output_tokens=128,
            ),
            Path("eval/cache/llm_cache.json"),
            min_interval=4.2,
            namespace=f"decomp::{settings.llm_model_fast}",
        )

    bm25_plain = BM25Index(plain_chunks, use_contextual_prefix=False)
    bm25_ctx = BM25Index(ctx_chunks, use_contextual_prefix=True)

    variant_configs: list[tuple[str, Mode, bool, HybridRetriever]] = [
        (
            "vector_plain",
            "vector",
            False,
            HybridRetriever(
                embedder, plain_store, bm25_plain, reranker, candidate_k=20, k=10
            ),
        ),
        (
            "bm25_plain",
            "bm25",
            False,
            HybridRetriever(
                embedder, plain_store, bm25_plain, reranker, candidate_k=20, k=10
            ),
        ),
        (
            "hybrid_plain",
            "hybrid",
            False,
            HybridRetriever(
                embedder, plain_store, bm25_plain, reranker, candidate_k=20, k=10
            ),
        ),
        (
            "hybrid_rerank_plain",
            "hybrid_rerank",
            False,
            HybridRetriever(
                embedder, plain_store, bm25_plain, reranker, candidate_k=20, k=10
            ),
        ),
        (
            "vector_ctx",
            "vector",
            True,
            HybridRetriever(
                embedder, ctx_store, bm25_ctx, reranker, candidate_k=20, k=10
            ),
        ),
        (
            "bm25_ctx",
            "bm25",
            True,
            HybridRetriever(
                embedder, ctx_store, bm25_ctx, reranker, candidate_k=20, k=10
            ),
        ),
        (
            "hybrid_ctx",
            "hybrid",
            True,
            HybridRetriever(
                embedder, ctx_store, bm25_ctx, reranker, candidate_k=20, k=10
            ),
        ),
        (
            "hybrid_rerank_ctx",
            "hybrid_rerank",
            True,
            HybridRetriever(
                embedder, ctx_store, bm25_ctx, reranker, candidate_k=20, k=10
            ),
        ),
        (
            "hybrid_mmr_plain",
            "hybrid",
            False,
            HybridRetriever(
                embedder,
                plain_store,
                bm25_plain,
                reranker,
                candidate_k=20,
                k=10,
                enable_mmr=True,
            ),
        ),
        (
            "hybrid_mmr_ctx",
            "hybrid",
            True,
            HybridRetriever(
                embedder,
                ctx_store,
                bm25_ctx,
                reranker,
                candidate_k=20,
                k=10,
                enable_mmr=True,
            ),
        ),
        (
            "hybrid_parent_child_plain",
            "hybrid",
            False,
            HybridRetriever(
                embedder,
                plain_store,
                bm25_plain,
                reranker,
                candidate_k=20,
                k=10,
                all_chunks=plain_chunks,
                enable_parent_child=True,
            ),
        ),
        (
            "hybrid_parent_child_ctx",
            "hybrid",
            True,
            HybridRetriever(
                embedder,
                ctx_store,
                bm25_ctx,
                reranker,
                candidate_k=20,
                k=10,
                all_chunks=ctx_chunks,
                enable_parent_child=True,
            ),
        ),
        (
            "hybrid_decomp_plain",
            "hybrid",
            False,
            HybridRetriever(
                embedder,
                plain_store,
                bm25_plain,
                reranker,
                candidate_k=20,
                k=10,
                enable_query_decomposition=True,
                decomposition_llm=decomp_llm,
            ),
        ),
        (
            "hybrid_decomp_ctx",
            "hybrid",
            True,
            HybridRetriever(
                embedder,
                ctx_store,
                bm25_ctx,
                reranker,
                candidate_k=20,
                k=10,
                enable_query_decomposition=True,
                decomposition_llm=decomp_llm,
            ),
        ),
    ]

    items = load_golden(Path(args.golden))
    splits: tuple[Literal["dev", "test"], ...] = ("dev", "test")

    all_results: list[AblationResult] = []
    for split in splits:
        for variant, mode, contextual, retriever in variant_configs:
            print(f"[ablate] split={split} variant={variant} ...", flush=True)
            res = evaluate_variant(
                variant=variant,
                mode=mode,
                contextual=contextual,
                split=split,
                items=items,
                retrieve_fn=lambda q, r=retriever, m=mode: r.retrieve(q, m),  # type: ignore[misc]
            )
            all_results.append(res)
            print(
                f"  -> Recall@5={res.recall_at_5:.3f} MRR={res.mrr:.3f} "
                f"nDCG@10={res.ndcg_at_10:.3f} p50={res.p50_ms:.1f}ms",
                flush=True,
            )

    date_str = datetime.now(UTC).strftime("%Y-%m-%d")
    md = format_ablation_markdown(
        all_results, title=f"Retrieval Ablation Results ({date_str})"
    )
    rss_str = (
        f"{reranker.rss_delta_mb:.1f} MiB"
        if reranker.rss_delta_mb is not None
        else "n/a"
    )
    md += (
        "\n## Reranker Lazy-Load Overhead\n\n"
        f"- Cold load latency: `{reranker.load_ms:.1f} ms`\n"
        f"- RSS memory delta: `{rss_str}`\n"
        if reranker.load_ms is not None
        else ""
    )
    md += (
        "\n## Selection Bias & Test Leakage Note\n\n"
        "- `ENABLE_CONTEXTUAL_PREFIX=true` was originally selected using the `golden_v2.jsonl` `test` split "
        "(where `hybrid_ctx` improved `MRR` by `+5.6` pts over `hybrid_plain`, vs only `+0.7` pts on the `dev` split). "
        "Because using `test` to pick a default introduces selection bias, `golden_v2` `test` metrics below "
        "must not be read as an unbiased held-out estimate; see `eval/golden_v3_confirm.jsonl` for an untouched confirmation set.\n"
    )
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(md, encoding="utf-8")

    json_path = Path(args.json_out)
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(
        json.dumps(
            {
                "reranker_load_ms": reranker.load_ms,
                "reranker_rss_delta_mb": reranker.rss_delta_mb,
                "results": [r.model_dump() for r in all_results],
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"Wrote {out_path} and {json_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
