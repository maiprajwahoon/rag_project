"""Hybrid retrieval quality gate for the API's active configuration on golden_v2 TEST split."""

from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

from rag_project.config import get_settings
from rag_project.evaluation.ablation import evaluate_variant
from rag_project.evaluation.gate import check_thresholds
from rag_project.evaluation.golden import load_golden
from rag_project.indexing.embedder import Embedder
from rag_project.indexing.pipeline import build_index
from rag_project.indexing.store import QdrantStore
from rag_project.retrieval.bm25 import BM25Index
from rag_project.retrieval.retriever import HybridRetriever
from rag_project.retrieval.techniques import LazyReranker

COLLECTION_V2 = "fastapi_docs_ctx"

# Thresholds derived from measured hybrid_ctx TEST-split ablation results
# (Recall@5=0.983, MRR=0.921, nDCG@10=0.931) minus a 0.05 safety margin.
MINIMUMS = {
    "recall_at_5": 0.93,
    "mrr": 0.87,
    "ndcg_at_10": 0.88,
}


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qdrant-url", default=None, help="Override QDRANT_URL.")
    parser.add_argument("--golden", default="eval/golden_v2.jsonl")
    parser.add_argument("--collection", default=COLLECTION_V2)
    return parser.parse_args()


def main() -> int:
    """Index contextual FastAPI collection if missing and verify TEST-split thresholds."""
    t_start = time.perf_counter()
    args = _parse_args()
    if args.qdrant_url:
        os.environ["QDRANT_URL"] = args.qdrant_url
        if "localhost" in args.qdrant_url or "127.0.0.1" in args.qdrant_url:
            os.environ["QDRANT_API_KEY"] = ""
        get_settings.cache_clear()
    settings = get_settings()

    embedder = Embedder()
    embedder.embed_query("warmup")
    store = QdrantStore(collection_name=args.collection)

    if not store._client.collection_exists(args.collection):
        cwd = Path.cwd()
        build_index(
            docs_root=cwd / "data" / "raw" / "fastapi" / "docs" / "en" / "docs",
            docs_src_root=cwd / "data" / "raw" / "fastapi" / "docs" / "en" / "docs_src",
            collection_name=args.collection,
            contextual_prefix=settings.enable_contextual_prefix,
            embedder=embedder,
        )

    chunks = store.all_chunks()
    bm25 = BM25Index(chunks, use_contextual_prefix=settings.enable_contextual_prefix)
    reranker = LazyReranker() if settings.enable_reranker else None
    mode = "hybrid_rerank" if settings.enable_reranker else "hybrid"

    retriever = HybridRetriever(
        embedder=embedder,
        store=store,
        keyword=bm25,
        reranker=reranker,
        candidate_k=60,
        k=10,
        all_chunks=chunks if settings.enable_parent_child else None,
        enable_mmr=settings.enable_mmr,
        enable_parent_child=settings.enable_parent_child,
        enable_query_decomposition=settings.enable_query_decomposition,
    )

    items = load_golden(Path(args.golden))
    result = evaluate_variant(
        variant=f"api_real_path_ctx_{settings.enable_contextual_prefix}",
        mode=mode,
        contextual=settings.enable_contextual_prefix,
        split="test",
        items=items,
        retrieve_fn=lambda q: retriever.retrieve(q, mode),  # type: ignore[arg-type]
    )

    metrics = {
        "recall_at_5": result.recall_at_5,
        "mrr": result.mrr,
        "ndcg_at_10": result.ndcg_at_10,
    }
    elapsed_s = time.perf_counter() - t_start
    print(
        f"hybrid retrieval ({mode}, contextual={settings.enable_contextual_prefix}) "
        f"on {result.n} golden_v2 TEST questions in {elapsed_s:.1f}s:"
    )
    for name, value in metrics.items():
        print(f"  {name}: {value:.3f} (minimum {MINIMUMS[name]:.2f})")
    print(f"  p50_ms: {result.p50_ms:.1f}")

    failures = check_thresholds(metrics, MINIMUMS)
    for failure in failures:
        print("FAIL:", failure)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
