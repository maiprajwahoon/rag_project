"""SSE streaming generation and post-stream citation validation helpers."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Iterator, Sequence
from datetime import datetime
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
GENERAL_SENTINEL = "[[GENERAL]]"

_BRACKET_CITATION_RE = re.compile(r"(?<!!)\[([^\[\]]+)\](?!\()")
_TRAILING_REF_RE = re.compile(r"\s*\[[^\[\]]+\]")
_EXPLICIT_REFUSAL_LEAD_RE = re.compile(
    r"^(?:(?:based on|according to)\s+the\s+(?:provided|uploaded|given)\s+"
    r"(?:documents?|text|excerpts?|context|files?)[,:]?\s+)?"
    r"(?:"
    r"there is no (?:mention|information|evidence|record|data|details?)\b"
    r"|the (?:provided|uploaded|given)\s+(?:documents?|text|excerpts?|context|files?)\s+"
    r"do(?:es)? not (?:mention|contain|specify|provide|state|include)\b"
    r"|no (?:information|details?|mention|record|data)\s+(?:is|are|was|were)\s+"
    r"(?:found|provided|mentioned|available|given)\b"
    r"|i (?:could|can) ?not (?:find|determine|answer)\b"
    r")",
    re.IGNORECASE,
)


def _looks_like_explicit_refusal(raw_text: str) -> bool:
    """Detect conversational 'not mentioned / no info' refusals that omitted [[REFUSED]]."""
    cleaned = _TRAILING_REF_RE.sub("", raw_text).strip()
    if not cleaned:
        return False
    if re.search(r"\b(?:however|nevertheless)\b", cleaned, re.IGNORECASE):
        return False
    return bool(_EXPLICIT_REFUSAL_LEAD_RE.match(cleaned))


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
            if (
                not cid
                or cid.isdigit()
                or " " in cid
                or cid in {"GENERAL", "REFUSED"}
                or cid in seen
            ):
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
    chunk: Chunk,
    score: float | None = None,
    retrieval_score: float | None = None,
    retrieval_rank: int | None = None,
) -> dict[str, Any]:
    return {
        "chunk_id": chunk.chunk_id,
        "source_path": chunk.source_path,
        "heading_path": chunk.heading_path,
        "text": chunk.text,
        "score": score,
        "retrieval_score": retrieval_score,
        "retrieval_rank": retrieval_rank,
        "page_number": chunk.page_number,
        "char_start": chunk.char_start,
        "char_end": chunk.char_end,
    }


def build_replay_trace(
    raw_trace: dict[str, Any] | None,
    *,
    sent_chunks: Sequence[Chunk],
    cited_chunks: Sequence[Chunk],
    retrieval_score_map: dict[str, float] | None = None,
) -> dict[str, Any] | None:
    """Attach final sent/cited chunk IDs onto a real logged retrieval trace."""
    if not raw_trace:
        return None
    stages = [dict(st) for st in raw_trace.get("stages", [])]
    sent_ids = [c.chunk_id for c in sent_chunks] or list(
        raw_trace.get("sent_chunk_ids", [])
    )
    score_lookup: dict[str, float] = {}
    for st in stages:
        for cand in st.get("candidates", []):
            cid = str(cand.get("chunk_id", ""))
            if cid and isinstance(cand.get("score"), int | float):
                score_lookup[cid] = float(cand["score"])
    if retrieval_score_map:
        for cid, sc in retrieval_score_map.items():
            score_lookup[cid] = float(sc)

    cited_list = list(cited_chunks)
    if retrieval_score_map:
        cited_list = sorted(
            cited_list,
            key=lambda c: retrieval_score_map.get(c.chunk_id, float("-inf")),
            reverse=True,
        )
    cited_ids = [c.chunk_id for c in cited_list]
    if cited_list:
        stages.append(
            {
                "id": "cited",
                "label": "Final sources kept in the answer",
                "detail": (
                    f"{len(cited_list)} source chunk{'s' if len(cited_list) != 1 else ''} "
                    "supported the final answer"
                ),
                "candidates": [
                    {
                        "chunk_id": c.chunk_id,
                        "filename": c.source_path,
                        "page_number": c.page_number,
                        "heading_path": c.heading_path,
                        "score": round(score_lookup.get(c.chunk_id, 0.0), 4),
                        "score_label": "cited",
                    }
                    for c in cited_list
                ],
            }
        )
    else:
        stages.append(
            {
                "id": "cited",
                "label": "Checking evidence before answering",
                "detail": "No candidate chunks backed the question cleanly; refused without citing",
                "candidates": [],
            }
        )
    return {
        "stages": stages,
        "sent_chunk_ids": sent_ids,
        "cited_chunk_ids": cited_ids,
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
    allow_general: bool = False,
    retrieval_score_map: dict[str, float] | None = None,
    raw_replay_trace: dict[str, Any] | None = None,
) -> Iterator[str]:
    """Stream answer tokens, validate inline citations post-stream, and emit verification."""
    chunk_list = list(chunks)
    if not chunk_list and not allow_general:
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

    prompt_name = "uploads_hybrid_stream_v1" if allow_general else "uploads_stream_v3"
    cfg = stream_prompt or load_prompt(prompt_name)
    context_text = (
        format_context(chunk_list)
        if chunk_list
        else "(No uploaded documents yet. Answer directly using Mode B with [[GENERAL]].)"
    )
    history_block = f"Conversation history:\n{history_text}\n\n" if history_text else ""
    current_date_line = (
        f"Current local date: {datetime.now().astimezone().strftime('%A, %B %d, %Y')}.\n\n"
        if allow_general
        else ""
    )
    try:
        user_prompt = cfg.user_template.format(
            context=context_text,
            question=question,
            history_block=history_block,
            current_date_line=current_date_line,
        )
    except KeyError:
        try:
            user_prompt = cfg.user_template.format(
                context=context_text,
                question=question,
                history_block=history_block,
            )
        except KeyError:
            user_prompt = cfg.user_template.format(
                context=context_text, question=question
            )
    yield format_sse(
        "status",
        {"stage": "generating", "message": "Writing grounded answer..."},
    )

    by_id = {c.chunk_id: c for c in chunk_list}
    allowed_ids = set(by_id.keys())
    chunks_buffer: list[str] = []
    # Buffer briefly so [[REFUSED]] or [[GENERAL]] is handled before tokens appear.
    lead_buf = ""
    released_lead = False
    is_general_stream = not chunk_list and allow_general
    t_gen_start = time.perf_counter()
    first_token_recorded = False
    sentinel_buf_limit = max(len(REFUSAL_SENTINEL), len(GENERAL_SENTINEL))

    def _emit_token(text: str) -> str:
        nonlocal first_token_recorded
        if not first_token_recorded:
            record_stage_metric("ttft", (time.perf_counter() - t_gen_start) * 1000.0)
            first_token_recorded = True
        return format_sse("token", {"text": text})

    with timed_stage("generate", {"chunks": len(chunk_list), "stream": True}) as rec_gen:
        for piece in iter_llm_tokens(llm, cfg.system, user_prompt):
            chunks_buffer.append(piece)
            if not released_lead:
                lead_buf += piece
                if len(lead_buf) >= sentinel_buf_limit or "\n" in lead_buf:
                    released_lead = True
                    stripped_lead = lead_buf.lstrip()
                    if stripped_lead.startswith(REFUSAL_SENTINEL):
                        continue
                    if allow_general and stripped_lead.startswith(GENERAL_SENTINEL):
                        is_general_stream = True
                        remainder = stripped_lead[len(GENERAL_SENTINEL) :].lstrip("\r\n ")
                        if remainder:
                            yield _emit_token(remainder)
                        continue
                    yield _emit_token(lead_buf)
            else:
                yield _emit_token(piece)

        full_raw = "".join(chunks_buffer).strip()
        if not released_lead and lead_buf:
            stripped_lead = lead_buf.lstrip()
            if stripped_lead.startswith(REFUSAL_SENTINEL):
                pass
            elif allow_general and stripped_lead.startswith(GENERAL_SENTINEL):
                is_general_stream = True
                remainder = stripped_lead[len(GENERAL_SENTINEL) :].lstrip("\r\n ")
                if remainder:
                    yield _emit_token(remainder)
            else:
                yield _emit_token(lead_buf)

        rec_gen({"streamed_chars": len(full_raw)})

    if not first_token_recorded:
        record_stage_metric("ttft", (time.perf_counter() - t_gen_start) * 1000.0)

    is_refusal = (
        full_raw.startswith(REFUSAL_SENTINEL)
        or not full_raw
        or (not allow_general and _looks_like_explicit_refusal(full_raw))
    ) and not is_general_stream
    if is_refusal and allow_general and not chunk_list:
        is_refusal = True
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
                "replay_trace": build_replay_trace(
                    raw_replay_trace,
                    sent_chunks=chunk_list,
                    cited_chunks=[],
                    retrieval_score_map=retrieval_score_map,
                ),
            },
        )
        return

    if allow_general and full_raw.startswith(GENERAL_SENTINEL):
        is_general_stream = True
        full_raw = full_raw[len(GENERAL_SENTINEL) :].lstrip()
    extracted = extract_inline_citations(full_raw)
    if is_general_stream and not extracted:
        yield format_sse("citations", {"citations": []})
        yield format_sse(
            "done",
            {
                "refused": False,
                "refusal_reason": None,
                "attempts": 1,
                "retrieval_scores": retrieval_scores,
                "search_mode": "general",
            },
        )
        return

    valid_ok, cited_ids = validate_streamed_citations(full_raw, allowed_ids)
    if not valid_ok and allow_general and not extracted:
        # Model answered a general question directly without [[GENERAL]]; safe when zero IDs invented.
        yield format_sse("citations", {"citations": []})
        yield format_sse(
            "done",
            {
                "refused": False,
                "refusal_reason": None,
                "attempts": 1,
                "retrieval_scores": retrieval_scores,
                "search_mode": "general",
            },
        )
        return
    if not valid_ok:
        # Invalid or missing citations: replace streamed output with non-streamed validated reply.
        with timed_stage("generate", {"chunks": len(chunk_list), "fallback": True}):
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
                    "replay_trace": build_replay_trace(
                        raw_replay_trace,
                        sent_chunks=chunk_list,
                        cited_chunks=[],
                        retrieval_score_map=retrieval_score_map,
                    ),
                },
            )
            return

        cited_chunks = fallback.citations
        if retrieval_score_map:
            cited_chunks = sorted(
                cited_chunks,
                key=lambda c: retrieval_score_map.get(c.chunk_id, float("-inf")),
                reverse=True,
            )
        final_answer = fallback.answer
        yield format_sse(
            "replace",
            {
                "answer": final_answer,
                "refused": False,
                "refusal_reason": None,
                "citations": [
                    _citation_payload(
                        c,
                        retrieval_score=retrieval_score_map.get(c.chunk_id)
                        if retrieval_score_map
                        else None,
                        retrieval_rank=idx + 1,
                    )
                    for idx, c in enumerate(cited_chunks)
                ],
            },
        )
        attempts = 1 + fallback.attempts
    else:
        cited_chunks = [by_id[cid] for cid in cited_ids]
        if retrieval_score_map:
            cited_chunks = sorted(
                cited_chunks,
                key=lambda c: retrieval_score_map.get(c.chunk_id, float("-inf")),
                reverse=True,
            )
        final_answer = full_raw
        yield format_sse(
            "citations",
            {
                "citations": [
                    _citation_payload(
                        c,
                        retrieval_score=retrieval_score_map.get(c.chunk_id)
                        if retrieval_score_map
                        else None,
                        retrieval_rank=idx + 1,
                    )
                    for idx, c in enumerate(cited_chunks)
                ]
            },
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
            "replay_trace": build_replay_trace(
                raw_replay_trace,
                sent_chunks=chunk_list,
                cited_chunks=cited_chunks,
                retrieval_score_map=retrieval_score_map,
            ),
        },
    )
