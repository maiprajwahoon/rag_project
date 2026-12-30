"""Hybrid retriever with switchable modes for ablation studies."""

from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, Literal, Protocol

from rag_project.ingestion.models import Chunk
from rag_project.rag import ChunkSearcher, QueryEmbedder
from rag_project.retrieval.fusion import reciprocal_rank_fusion
from rag_project.retrieval.techniques import (
    decompose_question,
    expand_parent_child,
    fuse_subquery_results,
    mmr_diversify,
)

if TYPE_CHECKING:
    from rag_project.generation.generator import LLMClient

Mode = Literal["vector", "bm25", "hybrid", "hybrid_rerank"]


class KeywordSearcher(Protocol):
    """Anything that can search chunks by keywords."""

    def search(self, query: str, k: int, /) -> list[tuple[Chunk, float]]:
        """Return the top-k chunks with scores."""
        ...


class Reranker(Protocol):
    """Anything that can re-rank candidate chunks."""

    def rerank(
        self, query: str, chunks: Sequence[Chunk], top_k: int, /
    ) -> list[tuple[Chunk, float]]:
        """Return the top_k chunks, best first."""
        ...


class HybridRetriever:
    """Retrieve with vector search, BM25 + RRF fusion, and optional techniques."""

    def __init__(
        self,
        embedder: QueryEmbedder,
        store: ChunkSearcher,
        keyword: KeywordSearcher,
        reranker: Reranker | None = None,
        candidate_k: int = 60,
        k: int = 5,
        rrf_k: int = 60,
        *,
        all_chunks: Sequence[Chunk] | None = None,
        enable_mmr: bool = False,
        enable_parent_child: bool = False,
        enable_query_decomposition: bool = False,
        decomposition_llm: LLMClient | None = None,
    ) -> None:
        self._embedder = embedder
        self._store = store
        self._keyword = keyword
        self._reranker = reranker
        self._candidate_k = candidate_k
        self._k = k
        self._rrf_k = rrf_k
        self._all_chunks = list(all_chunks) if all_chunks is not None else []
        self._enable_mmr = enable_mmr
        self._enable_parent_child = enable_parent_child
        self._enable_query_decomposition = enable_query_decomposition
        self._decomposition_llm = decomposition_llm

    def _retrieve_base(self, query: str, mode: Mode) -> list[tuple[Chunk, float]]:
        if mode == "bm25":
            return self._keyword.search(query, self._candidate_k if (self._enable_mmr or self._enable_parent_child) else self._k)
        vector = self._embedder.embed_query(query)
        width = (
            self._candidate_k
            if (mode != "vector" or self._enable_mmr or self._enable_parent_child)
            else self._k
        )
        vector_hits = self._store.search(vector, width)
        if mode == "vector":
            return vector_hits

        keyword_hits = self._keyword.search(query, self._candidate_k)
        by_id = {c.chunk_id: c for c, _ in [*vector_hits, *keyword_hits]}
        fused = reciprocal_rank_fusion(
            [
                [c.chunk_id for c, _ in vector_hits],
                [c.chunk_id for c, _ in keyword_hits],
            ],
            self._rrf_k,
        )
        return [(by_id[cid], score) for cid, score in fused]

    def retrieve(
        self, query: str, mode: Mode = "hybrid_rerank"
    ) -> list[tuple[Chunk, float]]:
        """Return the top-k (chunk, score) pairs for the chosen mode and enabled techniques."""
        if mode == "hybrid_rerank" and self._reranker is None:
            raise ValueError("hybrid_rerank mode needs a reranker")

        if self._enable_query_decomposition:
            sub_queries = decompose_question(query, self._decomposition_llm)
        else:
            sub_queries = [query]

        if len(sub_queries) > 1:
            sub_hits = [self._retrieve_base(sq, mode) for sq in sub_queries]
            merged = fuse_subquery_results(
                sub_hits, k=self._candidate_k, rrf_k=self._rrf_k
            )
        else:
            merged = self._retrieve_base(sub_queries[0], mode)

        if mode == "hybrid_rerank" and self._reranker is not None:
            rerank_k = self._candidate_k if (self._enable_mmr or self._enable_parent_child) else self._k
            merged = self._reranker.rerank(
                query, [c for c, _ in merged[: self._candidate_k]], rerank_k
            )

        if self._enable_mmr:
            merged = mmr_diversify(merged, k=self._k)

        if self._enable_parent_child and self._all_chunks:
            merged = expand_parent_child(merged, self._all_chunks, k=self._k)

        return merged[: self._k]
