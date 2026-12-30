"""End-to-end service: embed, retrieve, generate."""

from __future__ import annotations

import time
from typing import Protocol

from rag_project.generation.generator import Generator
from rag_project.generation.schema import AnswerResult
from rag_project.ingestion.models import Chunk
from rag_project.tracing import (
    record_stage_metric,
    record_stage_timing,
    timed_stage,
)


class QueryEmbedder(Protocol):
    """Anything that can embed a query."""

    def embed_query(self, text: str, /) -> list[float]:
        """Return the query vector."""
        ...


class ChunkSearcher(Protocol):
    """Anything that can search chunks by vector."""

    def search(self, query_vector: list[float], k: int, /) -> list[tuple[Chunk, float]]:
        """Return the top-k chunks with scores."""
        ...


class RagService:
    """Ask a question and get a cited, validated answer."""

    def __init__(
        self,
        embedder: QueryEmbedder,
        store: ChunkSearcher,
        generator: Generator,
        k: int = 5,
    ) -> None:
        self._embedder = embedder
        self._store = store
        self._generator = generator
        self._k = k

    def ask(self, question: str) -> AnswerResult:
        """Retrieve context and generate an answer."""
        with timed_stage("embed_query", {"question_len": len(question)}) as rec_emb:
            vector = self._embedder.embed_query(question)
            rec_emb({"dim": len(vector)})
        t_search = time.perf_counter()
        hits = self._store.search(vector, self._k)
        record_stage_timing("search_wall", (time.perf_counter() - t_search) * 1000.0)
        chunks = [chunk for chunk, _ in hits]
        with timed_stage("generate", {"chunks": len(chunks)}) as rec_gen:
            t_gen = time.perf_counter()
            result = self._generator.generate(question, chunks)
            rec_gen({"refused": result.refused, "citations": len(result.citations)})
        result.retrieved_ids = [chunk.chunk_id for chunk, _ in hits]
        result.retrieval_scores = [score for _, score in hits]
        record_stage_metric("ttft", (time.perf_counter() - t_gen) * 1000.0)
        return result
