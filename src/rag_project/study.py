"""Study assistant generation, parsing, and citation validation logic."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Literal

from rag_project.generation.generator import LLMClient, format_context
from rag_project.generation.prompts import PromptConfig, load_prompt
from rag_project.ingestion.models import Chunk
from rag_project.study_models import (
    RawStudyAnswer,
    RawStudyPoint,
    StudyAnswerResponse,
    StudyCitationOut,
    StudyPointOut,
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
