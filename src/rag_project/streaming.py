"""SSE streaming generation and post-stream citation validation helpers."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Iterator, Sequence
from typing import Any

from rag_project.generation.generator import (
    UPLOADS_REFUSAL_TEXT,
    Generator,
    LLMClient,
    format_context,
)
from rag_project.generation.prompts import PromptConfig, load_prompt
from rag_project.generation.verifier import compute_groundedness
from rag_project.ingestion.models import Chunk
from rag_project.tracing import record_stage_metric, timed_stage

REFUSAL_SENTINEL = "[[REFUSED]]"

_BRACKET_CITATION_RE = re.compile(r"(?<!!)\[([^\[\]]+)\](?!\()")


def format_sse(event: str, data: dict[str, Any]) -> str:
    """Format one server-sent event frame."""
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


def extract_inline_citations(text: str) -> list[str]:
    """Extract non-numeric inline [chunk_id] or [id1, id2] markers in order."""
    found: list[str] = []
    seen: set[str] = set()
    for match in _BRACKET_CITATION_RE.finditer(text):
        inner = match.group(1).strip()
        if not inner:
            continue
        for raw_part in inner.split(","):
            cid = raw_part.strip()
            if not cid or cid.isdigit() or " " in cid or cid in seen:
                continue
            seen.add(cid)
            found.append(cid)
    return found


def validate_streamed_citations(
    raw_text: str, allowed_ids: set[str]
) -> tuple[bool, list[str]]:
    """Validate whether streamed inline citations exist in retrieved chunks."""
    stripped = raw_text.strip()
    if not stripped or REFUSAL_SENTINEL in stripped:
        return True, []
    extracted = extract_inline_citations(stripped)
    if not extracted:
        return False, []
    if any(cid not in allowed_ids for cid in extracted):
        return False, []
    return True, extracted


def iter_llm_tokens(llm: LLMClient, system: str, user: str) -> Iterator[str]:
    """Yield incremental tokens using llm.stream_text when available."""
    stream_fn = getattr(llm, "stream_text", None)
    if callable(stream_fn):
        for piece in stream_fn(system, user):
            if piece:
                yield str(piece)
        return
    full = llm.complete(system, user)
    for match in re.finditer(r"\S+\s*", full):
        yield match.group(0)


def _citation_payload(
    chunk: Chunk, score: float | None = None
) -> dict[str, Any]:
    return {
        "chunk_id": chunk.chunk_id,
        "source_path": chunk.source_path,
        "heading_path": chunk.heading_path,
        "text": chunk.text,
        "score": score,
    }


def stream_rag_events(
    *,
    question: str,
    chunks: Sequence[Chunk],
    retrieval_scores: list[float],
    search_mode: str,
    llm: LLMClient,
    fallback_generator: Generator,
    refusal_text: str = UPLOADS_REFUSAL_TEXT,
    stream_prompt: PromptConfig | None = None,
    history_text: str = "",
) -> Iterator[str]:
    """Stream answer tokens, validate inline citations post-stream, and emit verification."""
    chunk_list = list(chunks)
    if not chunk_list:
        yield format_sse(
            "replace",
            {
                "answer": refusal_text,
                "refused": True,
                "refusal_reason": "no_context",
                "citations": [],
            },
        )
        yield format_sse(
            "done",
            {
                "refused": True,
                "refusal_reason": "no_context",
                "attempts": 0,
                "retrieval_scores": retrieval_scores,
                "search_mode": search_mode,
            },
        )
        return

    cfg = stream_prompt or load_prompt("uploads_stream_v2")
    history_block = f"Conversation history:\n{history_text}\n\n" if history_text else ""
    try:
        user_prompt = cfg.user_template.format(
            context=format_context(chunk_list),
            question=question,
            history_block=history_block,
        )
    except KeyError:
        user_prompt = cfg.user_template.format(
            context=format_context(chunk_list), question=question
        )
    yield format_sse(
        "status",
        {"stage": "generating", "message": "Writing grounded answer..."},
    )

    by_id = {c.chunk_id: c for c in chunk_list}
    allowed_ids = set(by_id.keys())
    chunks_buffer: list[str] = []
    # Buffer briefly so [[REFUSED]] is detected before tokens appear on screen.
    lead_buf = ""
    released_lead = False
    t_gen_start = time.perf_counter()
    first_token_recorded = False

    with timed_stage("generate", {"chunks": len(chunk_list), "stream": True}) as rec_gen:
        for piece in iter_llm_tokens(llm, cfg.system, user_prompt):
            chunks_buffer.append(piece)
            if not released_lead:
                lead_buf += piece
                if len(lead_buf) >= len(REFUSAL_SENTINEL) or "\n" in lead_buf:
                    released_lead = True
                    if lead_buf.lstrip().startswith(REFUSAL_SENTINEL):
                        continue
                    if not first_token_recorded:
                        record_stage_metric(
                            "ttft", (time.perf_counter() - t_gen_start) * 1000.0
                        )
                        first_token_recorded = True
                    yield format_sse("token", {"text": lead_buf})
            else:
                if not first_token_recorded:
                    record_stage_metric(
                        "ttft", (time.perf_counter() - t_gen_start) * 1000.0
                    )
                    first_token_recorded = True
                yield format_sse("token", {"text": piece})

        full_raw = "".join(chunks_buffer).strip()
        if not released_lead and lead_buf and not full_raw.startswith(REFUSAL_SENTINEL):
            if not first_token_recorded:
                record_stage_metric(
                    "ttft", (time.perf_counter() - t_gen_start) * 1000.0
                )
                first_token_recorded = True
            yield format_sse("token", {"text": lead_buf})

        rec_gen({"streamed_chars": len(full_raw)})

    if not first_token_recorded:
        record_stage_metric("ttft", (time.perf_counter() - t_gen_start) * 1000.0)

    is_refusal = full_raw.startswith(REFUSAL_SENTINEL) or not full_raw
    if is_refusal:
        yield format_sse(
            "replace",
            {
                "answer": refusal_text,
                "refused": True,
                "refusal_reason": "insufficient_evidence",
                "citations": [],
            },
        )
        yield format_sse(
            "done",
            {
                "refused": True,
                "refusal_reason": "insufficient_evidence",
                "attempts": 1,
                "retrieval_scores": retrieval_scores,
                "search_mode": search_mode,
            },
        )
        return

    valid_ok, cited_ids = validate_streamed_citations(full_raw, allowed_ids)
    if not valid_ok:
        # Invalid or missing citations: replace streamed output with non-streamed validated reply.
        fallback = fallback_generator.generate(question, chunk_list)
        if fallback.refused:
            yield format_sse(
                "replace",
                {
                    "answer": fallback.answer,
                    "refused": True,
                    "refusal_reason": fallback.refusal_reason or "invalid_output",
                    "citations": [],
                },
            )
            yield format_sse(
                "done",
                {
                    "refused": True,
                    "refusal_reason": fallback.refusal_reason or "invalid_output",
                    "attempts": 1 + fallback.attempts,
                    "retrieval_scores": retrieval_scores,
                    "search_mode": search_mode,
                },
            )
            return

        cited_chunks = fallback.citations
        final_answer = fallback.answer
        yield format_sse(
            "replace",
            {
                "answer": final_answer,
                "refused": False,
                "refusal_reason": None,
                "citations": [_citation_payload(c) for c in cited_chunks],
            },
        )
        attempts = 1 + fallback.attempts
    else:
        cited_chunks = [by_id[cid] for cid in cited_ids]
        final_answer = full_raw
        yield format_sse(
            "citations",
            {"citations": [_citation_payload(c) for c in cited_chunks]},
        )
        attempts = 1

    yield format_sse(
        "status",
        {"stage": "verifying", "message": "Verifying claims..."},
    )
    with timed_stage("verify", {"citations": len(cited_chunks)}) as rec_v:
        report = compute_groundedness(final_answer, cited_chunks)
        rec_v({"score": report.score})

    yield format_sse(
        "verify",
        {
            "groundedness_score": report.score,
            "verified_claims": report.verified_claims,
            "total_claims": report.total_claims,
            "citation_scores": report.citation_scores,
            "claims": [
                {
                    "sentence": cl.sentence,
                    "score": cl.score,
                    "supported": cl.supported,
                }
                for cl in report.claims
            ],
        },
    )
    yield format_sse(
        "done",
        {
            "refused": False,
            "refusal_reason": None,
            "attempts": attempts,
            "retrieval_scores": retrieval_scores,
            "search_mode": search_mode,
        },
    )
