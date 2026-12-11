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
from rag_project.evaluation.golden import load_golden
from rag_project.indexing.embedder import Embedder
from rag_project.indexing.pipeline import build_index
from rag_project.indexing.store import QdrantStore
from rag_project.retrieval.bm25 import BM25Index
from rag_project.retrieval.reranker import CrossEncoderReranker
from rag_project.retrieval.retriever import HybridRetriever, Mode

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

    reranker = CrossEncoderReranker()
    reranker.rerank("warmup", plain_chunks[:2], 2)

    retrievers: dict[bool, HybridRetriever] = {
        False: HybridRetriever(
            embedder=embedder,
            store=plain_store,
            keyword=BM25Index(plain_chunks, use_contextual_prefix=False),
            reranker=reranker,
            candidate_k=20,
            k=10,
        ),
        True: HybridRetriever(
            embedder=embedder,
            store=ctx_store,
            keyword=BM25Index(ctx_chunks, use_contextual_prefix=True),
            reranker=reranker,
            candidate_k=20,
            k=10,
        ),
    }

    items = load_golden(Path(args.golden))
    modes: tuple[Mode, ...] = ("vector", "bm25", "hybrid", "hybrid_rerank")
    splits: tuple[Literal["dev", "test"], ...] = ("dev", "test")

    all_results: list[AblationResult] = []
    for split in splits:
        for contextual in (False, True):
            retriever = retrievers[contextual]
            suffix = "ctx" if contextual else "plain"
            for mode in modes:
                variant = f"{mode}_{suffix}"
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
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(md, encoding="utf-8")

    json_path = Path(args.json_out)
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(
        json.dumps([r.model_dump() for r in all_results], indent=2),
        encoding="utf-8",
    )
    print(f"Wrote {out_path} and {json_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
