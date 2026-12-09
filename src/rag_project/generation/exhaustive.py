"""Exhaustive map-reduce scanning over all scoped chunks for aggregate queries."""

from __future__ import annotations

import re
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor

from rag_project.generation.generator import Generator, LLMClient, format_context
from rag_project.generation.schema import AnswerResult
from rag_project.ingestion.models import Chunk
from rag_project.tracing import span

_EXHAUSTIVE_QUERY_RE = re.compile(
    r"\b(find (?:every|all)|list (?:every|all)|every (?:question|mention|item)|"
    r"all (?:questions|mentions|items)|across all|entire (?:doc|document|pdf|file)|"
    r"whole (?:doc|document|pdf|file)|how many|compare|full summary)\b",
    re.IGNORECASE,
)

_MAP_SYSTEM = (
    "You extract facts from a batch of document chunks to answer a user's question. "
    "Cite chunk IDs in square brackets like [chunk_id]. "
    "If nothing in this batch helps answer the question, reply with exactly NONE."
)

_CHUNK_ID_REF_RE = re.compile(r"\[([^\[\]\s]+)\]")


def is_exhaustive_query(question: str) -> bool:
    """Return True when the question implies scanning the full document set."""
    return bool(_EXHAUSTIVE_QUERY_RE.search(question))


def _run_map_batch(
    question: str,
    batch: Sequence[Chunk],
    llm: LLMClient,
) -> list[str]:
    """Extract relevant chunk IDs referenced in one map batch."""
    context = format_context(list(batch))
    user = (
        f"Context chunks:\n\n{context}\n\n"
        f"Question: {question}\n\n"
        "List any matching items or facts with their [chunk_id], or NONE:"
    )
    reply = llm.complete(_MAP_SYSTEM, user).strip()
    if not reply or reply.upper() == "NONE":
        return []
    allowed = {c.chunk_id for c in batch}
    referenced = [cid for cid in _CHUNK_ID_REF_RE.findall(reply) if cid in allowed]
    if referenced:
        return list(dict.fromkeys(referenced))
    # Fallback: if model returned relevant findings without bracketed IDs, keep batch chunks
    return [c.chunk_id for c in batch]


def exhaustive_answer(
    question: str,
    chunks: Sequence[Chunk],
    llm: LLMClient,
    generator: Generator,
    *,
    batch_size: int = 8,
    max_chunks: int = 120,
    max_reduce_chunks: int = 18,
) -> AnswerResult:
    """Answer an aggregate/exhaustive question via parallel map + cited reduce."""
    selected = list(chunks)[:max_chunks]
    if not selected:
        return generator.generate(question, [])

    if len(selected) <= 10:
        result = generator.generate(question, selected)
        result.search_mode = "exhaustive"
        return result

    batches = [
        selected[start : start + batch_size]
        for start in range(0, len(selected), batch_size)
    ]

    matched_ids: list[str] = []
    with span(
        "rag.exhaustive.map",
        {"question": question, "batches": len(batches), "chunks": len(selected)},
    ) as record:
        workers = min(4, len(batches))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(_run_map_batch, question, b, llm) for b in batches]
            for fut in futures:
                matched_ids.extend(fut.result())
        unique_ids = list(dict.fromkeys(matched_ids))
        record({"matched_chunks": len(unique_ids)})

    if not unique_ids:
        result = generator.generate(question, [])
        result.refusal_reason = "insufficient_evidence"
        result.attempts = len(batches)
        result.search_mode = "exhaustive"
        return result

    by_id = {c.chunk_id: c for c in selected}
    reduce_chunks = [by_id[cid] for cid in unique_ids if cid in by_id][
        :max_reduce_chunks
    ]
    result = generator.generate(question, reduce_chunks)
    result.search_mode = "exhaustive"
    result.retrieval_scores = [1.0] * len(reduce_chunks)
    return result
