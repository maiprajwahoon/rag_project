"""Study assistant generation, parsing, and citation validation logic."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Sequence
from typing import Literal

from pydantic import BaseModel, Field, ValidationError

from rag_project.generation.generator import LLMClient, format_context
from rag_project.generation.prompts import PromptConfig, load_prompt
from rag_project.ingestion.models import Chunk
from rag_project.study_models import (
    CoverageStatus,
    QuizDifficulty,
    RawStudyAnswer,
    RawStudyPoint,
    StudyAnswerResponse,
    StudyBankItem,
    StudyBankResponse,
    StudyCitationOut,
    StudyFlashcard,
    StudyFlashcardsResponse,
    StudyPointOut,
    StudyQuizQuestion,
    StudyQuizResponse,
    StudySectionOut,
)

NOT_COVERED_PREFIX = "Not covered in your notes."

_MARKS_GUIDES: dict[int, str] = {
    3: "3 marks: Provide a crisp definition and 1 section (empty heading) with 2 to 3 cited points. No intro, conclusion, or example.",
    5: "5 marks: Provide a brief intro, 1 section (empty heading) with 4 to 5 cited points, and a short conclusion. No definition or example.",
    10: "10 marks: Provide an intro, 2 to 4 titled sections with detailed cited points, an example ONLY if explicitly present in the notes (else null), and a conclusion.",
}


def _extract_json_block(raw: str) -> str:
    """Extract the outermost JSON object or array from an LLM reply."""
    obj_start = raw.find("{")
    arr_start = raw.find("[")
    if obj_start == -1 and arr_start == -1:
        raise ValueError("no JSON found in reply")
    if arr_start != -1 and (obj_start == -1 or arr_start < obj_start):
        end = raw.rfind("]")
        if end <= arr_start:
            raise ValueError("unterminated JSON array in reply")
        return raw[arr_start : end + 1]
    end = raw.rfind("}")
    if end <= obj_start:
        raise ValueError("unterminated JSON object in reply")
    return raw[obj_start : end + 1]


def parse_study_answer(raw: str) -> RawStudyAnswer:
    """Parse and validate RawStudyAnswer JSON from an LLM reply."""
    return RawStudyAnswer.model_validate_json(_extract_json_block(raw))


def _check_raw_study_answer(
    parsed: RawStudyAnswer, allowed_ids: set[str]
) -> str | None:
    """Validate that every generated point and example has valid citations."""
    if not parsed.covered:
        return None
    points = [p for sec in parsed.sections for p in sec.points if p.text.strip()]
    if not points:
        return "covered is true but no points were generated"
    for point in points:
        if not point.citations:
            return "a generated point has no citations"
        unknown = [c for c in point.citations if c not in allowed_ids]
        if unknown:
            return f"unknown citation ids: {unknown}"
    if parsed.example is not None and parsed.example.text.strip():
        if not parsed.example.citations:
            return "example has no citations"
        unknown_ex = [c for c in parsed.example.citations if c not in allowed_ids]
        if unknown_ex:
            return f"unknown example citation ids: {unknown_ex}"
    return None


def _to_citation_out(chunk: Chunk) -> StudyCitationOut:
    return StudyCitationOut(
        chunk_id=chunk.chunk_id,
        source_path=chunk.source_path,
        heading_path=chunk.heading_path,
        text=chunk.text,
        page_number=chunk.page_number,
        char_start=chunk.char_start,
        char_end=chunk.char_end,
    )


def _not_covered_response(
    question: str,
    marks: Literal[3, 5, 10],
    explanation: str,
    retrieval_scores: list[float],
) -> StudyAnswerResponse:
    msg = explanation.strip()
    if not msg.lower().startswith("not covered in your notes"):
        msg = f"{NOT_COVERED_PREFIX} {msg}".strip()
    return StudyAnswerResponse(
        question=question,
        marks=marks,
        status="not_covered",
        explanation=msg,
        retrieval_scores=retrieval_scores,
    )


def generate_study_answer(
    question: str,
    marks: Literal[3, 5, 10],
    chunks: Sequence[Chunk],
    retrieval_scores: list[float],
    llm: LLMClient,
    *,
    prompt: PromptConfig | None = None,
    max_retries: int = 1,
    min_top_score: float = 0.30,
    top_vector_score: float | None = None,
) -> StudyAnswerResponse:
    """Generate a marks-sized, citation-verified exam answer or not_covered."""
    if not chunks:
        return _not_covered_response(
            question,
            marks,
            "No matching passages were found in your uploaded notes.",
            retrieval_scores,
        )

    effective_top = (
        top_vector_score
        if top_vector_score is not None
        else max(retrieval_scores, default=0.0)
    )
    if effective_top < min_top_score:
        return _not_covered_response(
            question,
            marks,
            "Your notes have very weak retrieval support for this topic.",
            retrieval_scores,
        )

    cfg = prompt or load_prompt("study_v1")
    chunk_list = list(chunks)
    by_id = {c.chunk_id: c for c in chunk_list}
    allowed_ids = set(by_id.keys())
    user_base = cfg.user_template.format(
        marks=marks,
        marks_guide=_MARKS_GUIDES[marks],
        context=format_context(chunk_list),
        question=question,
    )

    note = ""
    parsed: RawStudyAnswer | None = None
    for _ in range(max_retries + 1):
        raw = llm.complete(cfg.system, user_base + note)
        try:
            candidate = parse_study_answer(raw)
        except ValueError as exc:
            problem: str | None = f"invalid JSON ({str(exc)[:120]})"
        else:
            problem = _check_raw_study_answer(candidate, allowed_ids)
            if problem is None:
                parsed = candidate
                break
        note = (
            f"\n\nYour previous reply was rejected: {problem}. "
            "Reply again with one valid JSON object following all citation rules."
        )

    if parsed is None:
        return _not_covered_response(
            question,
            marks,
            "Could not verify citations from your notes for this answer.",
            retrieval_scores,
        )

    if not parsed.covered:
        return _not_covered_response(
            question,
            marks,
            parsed.explanation or "The retrieved notes do not cover this question.",
            retrieval_scores,
        )

    cited_map: dict[str, StudyCitationOut] = {}

    def _convert_point(raw_pt: RawStudyPoint) -> StudyPointOut:
        cits: list[StudyCitationOut] = []
        for cid in dict.fromkeys(raw_pt.citations):
            cit = _to_citation_out(by_id[cid])
            cited_map.setdefault(cid, cit)
            cits.append(cit)
        return StudyPointOut(text=raw_pt.text.strip(), citations=cits)

    sections_out: list[StudySectionOut] = []
    for sec in parsed.sections:
        pts = [_convert_point(p) for p in sec.points if p.text.strip()]
        if pts:
            sections_out.append(
                StudySectionOut(heading=sec.heading.strip(), points=pts)
            )

    example_out: StudyPointOut | None = None
    if parsed.example is not None and parsed.example.text.strip():
        example_out = _convert_point(parsed.example)

    return StudyAnswerResponse(
        question=question,
        marks=marks,
        status="covered",
        explanation=parsed.explanation.strip(),
        definition=parsed.definition.strip() if marks == 3 else "",
        intro=parsed.intro.strip() if marks in (5, 10) else "",
        sections=sections_out,
        example=example_out if marks == 10 else None,
        conclusion=parsed.conclusion.strip() if marks in (5, 10) else "",
        citations=list(cited_map.values()),
        retrieval_scores=retrieval_scores,
    )


MAX_BANK_QUESTIONS = 40
MAX_BANK_BATCH_ANSWERS = 5

_NUMBERED_PREFIX_RE = re.compile(
    r"^\s*(?:Q\.?\s*\d+[\.):\-]|\(\d+\)|\d+[\.):])\s+", re.IGNORECASE
)
_BULLET_PREFIX_RE = re.compile(r"^\s*(?:[-*]|\u2022)\s+")


class LLMBudgetExceededError(RuntimeError):
    """Raised when a study operation exceeds the configured per-request LLM call cap."""


class BudgetedLLM:
    """Wrap an LLMClient and enforce a hard per-request call limit."""

    def __init__(self, inner: LLMClient, max_calls: int) -> None:
        self._inner = inner
        self._max_calls = max(1, max_calls)
        self.calls_used = 0

    def complete(self, system: str, user: str) -> str:
        """Forward completion while incrementing and enforcing the call cap."""
        if self.calls_used >= self._max_calls:
            raise LLMBudgetExceededError(
                f"LLM call cap ({self._max_calls}) reached for this request."
            )
        self.calls_used += 1
        return self._inner.complete(system, user)


def parse_questions(
    raw_text: str, max_questions: int = MAX_BANK_QUESTIONS
) -> tuple[list[str], bool]:
    """Parse numbered or line-separated questions from text, capped at max_questions.

    Returns ``(questions, truncated)`` where ``truncated`` is True if more
    than ``max_questions`` unique questions were found.
    """
    lines = [line.strip() for line in raw_text.splitlines() if line.strip()]
    if not lines:
        return [], False

    numbered_count = sum(1 for line in lines if _NUMBERED_PREFIX_RE.match(line))
    grouped: list[str] = []

    if numbered_count >= 2:
        current: list[str] = []
        for line in lines:
            if _NUMBERED_PREFIX_RE.match(line):
                if current:
                    grouped.append(" ".join(current))
                cleaned = _NUMBERED_PREFIX_RE.sub("", line, count=1).strip()
                current = [cleaned] if cleaned else []
            elif current:
                current.append(_BULLET_PREFIX_RE.sub("", line, count=1).strip())
            else:
                # Leading unnumbered line before numbered items start
                cleaned = _BULLET_PREFIX_RE.sub("", line, count=1).strip()
                if cleaned:
                    grouped.append(cleaned)
        if current:
            grouped.append(" ".join(current))
    else:
        for line in lines:
            cleaned = _NUMBERED_PREFIX_RE.sub("", line, count=1)
            cleaned = _BULLET_PREFIX_RE.sub("", cleaned, count=1).strip()
            if cleaned:
                grouped.append(cleaned)

    seen: set[str] = set()
    unique: list[str] = []
    for item in grouped:
        normalized = re.sub(r"\s+", " ", item).strip()
        if len(normalized) < 3:
            continue
        key = normalized.lower()
        if key in seen:
            continue
        seen.add(key)
        unique.append(normalized)

    truncated = len(unique) > max_questions
    return unique[:max_questions], truncated


class _RawBankCoverageEntry(BaseModel):
    index: int
    status: CoverageStatus
    reason: str = ""


class _RawBankCoverageResponse(BaseModel):
    results: list[_RawBankCoverageEntry] = Field(default_factory=list)


def _fallback_status(top_score: float, min_top_score: float) -> CoverageStatus:
    if top_score < min_top_score:
        return "not_covered"
    if top_score >= min_top_score + 0.15:
        return "covered"
    return "partial"


def assess_question_bank(
    questions: Sequence[str],
    retrieved_per_question: Sequence[tuple[list[Chunk], float]],
    llm: LLMClient,
    *,
    min_top_score: float = 0.30,
    prompt: PromptConfig | None = None,
) -> StudyBankResponse:
    """Assess question coverage using retrieval scores plus one batched verifier call."""
    items: list[StudyBankItem] = []
    candidates: list[tuple[int, str, list[Chunk], float]] = []

    for idx, (question, (chunks, top_score)) in enumerate(
        zip(questions, retrieved_per_question, strict=True)
    ):
        sources = list(dict.fromkeys(c.source_path for c in chunks if c.source_path))
        if not chunks or top_score < min_top_score:
            reason = (
                "No relevant passages matched in your notes."
                if not chunks
                else f"Low retrieval support (score {top_score:.2f} < {min_top_score:.2f})."
            )
            items.append(
                StudyBankItem(
                    index=idx,
                    question=question,
                    status="not_covered",
                    top_score=round(top_score, 4),
                    reason=reason,
                    matched_sources=sources,
                )
            )
        else:
            candidates.append((idx, question, chunks, top_score))
            items.append(
                StudyBankItem(
                    index=idx,
                    question=question,
                    status=_fallback_status(top_score, min_top_score),
                    top_score=round(top_score, 4),
                    reason="Verified via retrieval support.",
                    matched_sources=sources,
                )
            )

    if candidates:
        cfg = prompt or load_prompt("study_bank_coverage_v1")
        blocks: list[str] = []
        for idx, question, chunks, top_score in candidates:
            excerpts = "\n".join(
                f"  - [{c.chunk_id}] ({c.source_path}): {c.text[:350].replace(chr(10), ' ')}"
                for c in chunks[:2]
            )
            blocks.append(
                f"Index {idx} (top_score={top_score:.2f}): {question}\n{excerpts}"
            )
        raw_reply = llm.complete(
            cfg.system, cfg.user_template.format(items_block="\n\n".join(blocks))
        )
        verdict_map: dict[int, _RawBankCoverageEntry] = {}
        try:
            block = _extract_json_block(raw_reply)
            parsed_json = json.loads(block)
            if isinstance(parsed_json, list):
                parsed = _RawBankCoverageResponse.model_validate(
                    {"results": parsed_json}
                )
            else:
                parsed = _RawBankCoverageResponse.model_validate(parsed_json)
            verdict_map = {entry.index: entry for entry in parsed.results}
        except (ValueError, ValidationError):
            verdict_map = {}

        for item in items:
            if item.index in verdict_map and item.top_score >= min_top_score:
                entry = verdict_map[item.index]
                item.status = entry.status
                if entry.reason.strip():
                    item.reason = entry.reason.strip()

    summary = {"covered": 0, "partial": 0, "not_covered": 0}
    for item in items:
        summary[item.status] += 1

    return StudyBankResponse(
        items=items,
        total_parsed=len(items),
        truncated=False,
        summary=summary,
    )


class _RawQuizItem(BaseModel):
    question: str
    options: list[str] = Field(default_factory=list)
    correct_index: int
    explanation: str = ""
    citations: list[str] = Field(default_factory=list)


class _RawQuizPayload(BaseModel):
    questions: list[_RawQuizItem] = Field(default_factory=list)


class _RawQuizVerifyItem(BaseModel):
    index: int
    supported: bool
    reason: str = ""


class _RawQuizVerifyPayload(BaseModel):
    results: list[_RawQuizVerifyItem] = Field(default_factory=list)


def generate_study_quiz(
    n: int,
    difficulty: QuizDifficulty,
    chunks: Sequence[Chunk],
    llm: LLMClient,
    *,
    verify_llm: LLMClient | None = None,
    quiz_prompt: PromptConfig | None = None,
    verify_prompt: PromptConfig | None = None,
) -> StudyQuizResponse:
    """Generate n MCQs strictly from notes, then verify and drop unsupported items."""
    chunk_list = list(chunks)
    if not chunk_list:
        return StudyQuizResponse(
            questions=[], dropped=0, requested=n, difficulty=difficulty
        )

    by_id = {c.chunk_id: c for c in chunk_list}
    allowed_ids = set(by_id.keys())
    cfg = quiz_prompt or load_prompt("study_quiz_v1")
    raw_reply = llm.complete(
        cfg.system,
        cfg.user_template.format(
            difficulty=difficulty, n=n, context=format_context(chunk_list)
        ),
    )

    try:
        block = _extract_json_block(raw_reply)
        raw_obj = json.loads(block)
        parsed = (
            _RawQuizPayload.model_validate({"questions": raw_obj})
            if isinstance(raw_obj, list)
            else _RawQuizPayload.model_validate(raw_obj)
        )
    except (ValueError, ValidationError):
        return StudyQuizResponse(
            questions=[], dropped=0, requested=n, difficulty=difficulty
        )

    candidates: list[tuple[int, _RawQuizItem, list[StudyCitationOut]]] = []
    dropped = 0
    for item in parsed.questions[:n]:
        options = [opt.strip() for opt in item.options if opt.strip()]
        valid_cits = [
            cid for cid in dict.fromkeys(item.citations) if cid in allowed_ids
        ]
        if (
            not item.question.strip()
            or len(options) != 4
            or len({o.lower() for o in options}) != 4
            or not (0 <= item.correct_index <= 3)
            or not item.explanation.strip()
            or not valid_cits
        ):
            dropped += 1
            continue
        item.options = options
        candidates.append(
            (
                len(candidates),
                item,
                [_to_citation_out(by_id[cid]) for cid in valid_cits],
            )
        )

    if not candidates:
        return StudyQuizResponse(
            questions=[], dropped=dropped, requested=n, difficulty=difficulty
        )

    v_cfg = verify_prompt or load_prompt("study_quiz_verify_v1")
    verify_blocks: list[str] = []
    for idx, item, cits in candidates:
        excerpts = "\n".join(
            f"  - [{c.chunk_id}]: {c.text[:500].replace(chr(10), ' ')}" for c in cits
        )
        verify_blocks.append(
            f"Index {idx}:\n"
            f"  Question: {item.question.strip()}\n"
            f"  Marked correct option: {item.options[item.correct_index]}\n"
            f"  Explanation: {item.explanation.strip()}\n"
            f"  Cited excerpts:\n{excerpts}"
        )

    verifier = verify_llm or llm
    verify_reply = verifier.complete(
        v_cfg.system,
        v_cfg.user_template.format(items_block="\n\n".join(verify_blocks)),
    )
    supported_by_idx: dict[int, bool] = {}
    try:
        v_block = _extract_json_block(verify_reply)
        v_obj = json.loads(v_block)
        v_parsed = (
            _RawQuizVerifyPayload.model_validate({"results": v_obj})
            if isinstance(v_obj, list)
            else _RawQuizVerifyPayload.model_validate(v_obj)
        )
        supported_by_idx = {r.index: r.supported for r in v_parsed.results}
    except (ValueError, ValidationError):
        supported_by_idx = {}

    verified_questions: list[StudyQuizQuestion] = []
    for idx, item, cits in candidates:
        if supported_by_idx.get(idx) is True:
            verified_questions.append(
                StudyQuizQuestion(
                    question=item.question.strip(),
                    options=item.options,
                    correct_index=item.correct_index,
                    explanation=item.explanation.strip(),
                    citations=cits,
                )
            )
        else:
            dropped += 1

    return StudyQuizResponse(
        questions=verified_questions,
        dropped=dropped,
        requested=n,
        difficulty=difficulty,
    )


class _RawFlashcardItem(BaseModel):
    question: str
    answer: str
    citations: list[str] = Field(default_factory=list)


class _RawFlashcardsPayload(BaseModel):
    cards: list[_RawFlashcardItem] = Field(default_factory=list)


def generate_study_flashcards(
    n: int,
    chunks: Sequence[Chunk],
    llm: LLMClient,
    *,
    prompt: PromptConfig | None = None,
) -> StudyFlashcardsResponse:
    """Generate up to n flashcards strictly from notes and drop uncited cards."""
    chunk_list = list(chunks)
    if not chunk_list:
        return StudyFlashcardsResponse(cards=[], dropped=0, requested=n)

    by_id = {c.chunk_id: c for c in chunk_list}
    allowed_ids = set(by_id.keys())
    cfg = prompt or load_prompt("study_flashcards_v1")
    raw_reply = llm.complete(
        cfg.system,
        cfg.user_template.format(n=n, context=format_context(chunk_list)),
    )

    try:
        block = _extract_json_block(raw_reply)
        raw_obj = json.loads(block)
        parsed = (
            _RawFlashcardsPayload.model_validate({"cards": raw_obj})
            if isinstance(raw_obj, list)
            else _RawFlashcardsPayload.model_validate(raw_obj)
        )
    except (ValueError, ValidationError):
        return StudyFlashcardsResponse(cards=[], dropped=0, requested=n)

    cards: list[StudyFlashcard] = []
    dropped = 0
    for item in parsed.cards[:n]:
        q_text = item.question.strip()
        a_text = item.answer.strip()
        valid_cits = [
            cid for cid in dict.fromkeys(item.citations) if cid in allowed_ids
        ]
        if not q_text or not a_text or not valid_cits:
            dropped += 1
            continue
        card_key = f"{q_text}|{valid_cits[0]}".encode()
        card_id = hashlib.sha256(card_key).hexdigest()[:12]
        cards.append(
            StudyFlashcard(
                id=card_id,
                question=q_text,
                answer=a_text,
                citations=[_to_citation_out(by_id[cid]) for cid in valid_cits],
            )
        )

    return StudyFlashcardsResponse(cards=cards, dropped=dropped, requested=n)
