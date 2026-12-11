"""Study Mode FastAPI router: exam answers, question bank, quiz, flashcards."""

from __future__ import annotations

import json
import logging
from pathlib import PurePosixPath
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from qdrant_client.http.exceptions import ResponseHandlingException

from rag_project.config import get_settings
from rag_project.indexing.store import ScopedSearcher
from rag_project.ingestion.extract import (
    SUPPORTED_EXTENSIONS,
    ExtractionError,
    extract_text,
)
from rag_project.ingestion.models import Chunk
from rag_project.study import (
    BudgetedLLM,
    LLMBudgetExceededError,
    assess_question_bank,
    generate_study_answer,
    generate_study_flashcards,
    generate_study_quiz,
    parse_questions,
)
from rag_project.study_models import (
    StudyAnswerRequest,
    StudyAnswerResponse,
    StudyBankAnswerRequest,
    StudyBankAnswerResponse,
    StudyBankResponse,
    StudyFlashcardsRequest,
    StudyFlashcardsResponse,
    StudyQuizRequest,
    StudyQuizResponse,
)
from rag_project.tracing import span
from rag_project.user_docs import (
    SessionRateLimiter,
    UserDocsRuntime,
    get_rate_limiter,
    get_session_id,
    get_user_docs_runtime,
)

logger = logging.getLogger(__name__)
_STUDY_TOP_K = 8

router = APIRouter(prefix="/study", tags=["study"])


def _enforce_study_rate_limit(
    limiter: SessionRateLimiter, session_id: str, limit_per_min: int
) -> None:
    retry_after = limiter.check_and_record("study", session_id, limit_per_min, 60)
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Study rate limit exceeded. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )


def _require_session_docs(runtime: UserDocsRuntime, session_id: str) -> None:
    docs = runtime.user_store.list_documents(session_id)
    if not docs:
        raise HTTPException(status_code=409, detail="no_documents")


def _retrieve_for_study(
    runtime: UserDocsRuntime,
    session_id: str,
    question: str,
    doc_ids: list[str] | None,
    top_k: int = _STUDY_TOP_K,
) -> tuple[list[Chunk], list[float], float]:
    vector = runtime.embedder.embed_query(question)
    raw_vector_hits = runtime.user_store.search(
        vector,
        top_k,
        session_id=session_id,
        doc_ids=doc_ids,
    )
    top_vector_score = max((score for _, score in raw_vector_hits), default=0.0)
    searcher = ScopedSearcher(
        runtime.user_store,
        session_id=session_id,
        doc_ids=doc_ids,
        query_text=question,
    )
    hits = searcher.search(vector, top_k)
    return [chunk for chunk, _ in hits], [score for _, score in hits], top_vector_score


def _parse_doc_ids_field(raw: str | None) -> list[str] | None:
    if raw is None or not raw.strip():
        return None
    cleaned = raw.strip()
    if cleaned.startswith("["):
        try:
            loaded = json.loads(cleaned)
            if isinstance(loaded, list):
                ids = [str(item).strip() for item in loaded if str(item).strip()]
                return ids or None
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=422, detail="Invalid doc_ids JSON") from exc
    ids = [part.strip() for part in cleaned.split(",") if part.strip()]
    return ids or None


def _extract_bank_file_sync(
    filename: str, data: bytes, max_upload_mb: int
) -> str:
    safe_name = PurePosixPath(filename.replace("\\", "/")).name or "questions.txt"
    ext = PurePosixPath(safe_name.lower()).suffix
    if ext not in SUPPORTED_EXTENSIONS:
        allowed = ", ".join(sorted(SUPPORTED_EXTENSIONS))
        raise HTTPException(
            status_code=415,
            detail=f"Unsupported file type '{ext or 'none'}'. Allowed: {allowed}.",
        )
    max_bytes = max_upload_mb * 1024 * 1024
    if len(data) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds the {max_upload_mb} MB limit.",
        )
    try:
        return extract_text(safe_name, data)
    except ExtractionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _collect_study_chunks(
    runtime: UserDocsRuntime,
    session_id: str,
    doc_ids: list[str] | None,
    *,
    limit: int = 24,
) -> list[Chunk]:
    session_chunks_fn = getattr(runtime.user_store, "session_chunks", None)
    if callable(session_chunks_fn):
        all_chunks = session_chunks_fn(session_id, doc_ids=doc_ids)
        if not all_chunks:
            return []
        if len(all_chunks) <= limit:
            return list(all_chunks)
        # Round-robin across documents so multiple uploaded notes get fair coverage.
        by_doc: dict[str, list[Chunk]] = {}
        for chunk in all_chunks:
            key = chunk.doc_id or chunk.source_path
            by_doc.setdefault(key, []).append(chunk)
        selected: list[Chunk] = []
        idx = 0
        doc_lists = list(by_doc.values())
        while len(selected) < limit:
            added = False
            for group in doc_lists:
                if idx < len(group):
                    selected.append(group[idx])
                    added = True
                    if len(selected) >= limit:
                        break
            if not added:
                break
            idx += 1
        return selected

    vector = runtime.embedder.embed_query("key definitions concepts examples summary")
    hits = runtime.user_store.search(
        vector, limit, session_id=session_id, doc_ids=doc_ids
    )
    return [c for c, _ in hits]


@router.post("/answer", response_model=StudyAnswerResponse)
def study_answer(
    request: StudyAnswerRequest,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> StudyAnswerResponse:
    """Generate a marks-sized, cited exam answer strictly from uploaded notes."""
    settings = get_settings()
    _enforce_study_rate_limit(limiter, session_id, settings.study_rate_limit_per_min)

    try:
        with span(
            "rag.study.answer",
            {
                "session_id": session_id,
                "question": request.question,
                "marks": request.marks,
            },
        ) as record:
            _require_session_docs(runtime, session_id)
            chunks, scores, top_vector_score = _retrieve_for_study(
                runtime, session_id, request.question, request.doc_ids
            )
            result = generate_study_answer(
                question=request.question,
                marks=request.marks,
                chunks=chunks,
                retrieval_scores=scores,
                llm=runtime.llm,
                min_top_score=settings.study_min_vector_score,
                top_vector_score=top_vector_score,
            )
            record({"status": result.status, "citations": len(result.citations)})
            return result
    except HTTPException:
        raise
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    except Exception as exc:
        logger.error("study answer failed: %s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="answer generation failed") from exc


@router.post("/bank", response_model=StudyBankResponse)
async def study_bank(
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
    text: Annotated[str | None, Form()] = None,
    doc_ids: Annotated[str | None, Form()] = None,
    file: Annotated[UploadFile | None, File()] = None,
) -> StudyBankResponse:
    """Parse up to 40 questions from pasted text or file and evaluate note coverage."""
    settings = get_settings()
    _enforce_study_rate_limit(limiter, session_id, settings.study_rate_limit_per_min)

    parsed_doc_ids = _parse_doc_ids_field(doc_ids)
    parts: list[str] = []
    if text and text.strip():
        parts.append(text.strip())
    if file is not None:
        raw_bytes = await file.read()
        if raw_bytes:
            parts.append(
                _extract_bank_file_sync(
                    file.filename or "questions.txt",
                    raw_bytes,
                    settings.max_upload_mb,
                )
            )
    combined_text = "\n".join(parts).strip()
    if not combined_text:
        raise HTTPException(
            status_code=422, detail="Provide question bank text or a readable file."
        )

    questions, truncated = parse_questions(combined_text)
    if not questions:
        raise HTTPException(
            status_code=422, detail="No valid questions could be parsed."
        )

    try:
        with span(
            "rag.study.bank",
            {"session_id": session_id, "question_count": len(questions)},
        ) as record:
            _require_session_docs(runtime, session_id)
            retrieved: list[tuple[list[Chunk], float]] = []
            for question in questions:
                vector = runtime.embedder.embed_query(question)
                raw_hits = runtime.user_store.search(
                    vector,
                    3,
                    session_id=session_id,
                    doc_ids=parsed_doc_ids,
                )
                top_score = max((score for _, score in raw_hits), default=0.0)
                retrieved.append(([c for c, _ in raw_hits], top_score))

            fast = runtime.fast_llm or runtime.llm
            budget_llm = BudgetedLLM(fast, settings.study_max_llm_calls)
            report = assess_question_bank(
                questions,
                retrieved,
                budget_llm,
                min_top_score=settings.study_min_vector_score,
            )
            report.truncated = truncated
            record(
                {
                    "total_parsed": report.total_parsed,
                    "truncated": report.truncated,
                    **report.summary,
                }
            )
            return report
    except HTTPException:
        raise
    except LLMBudgetExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    except Exception as exc:
        logger.error("study bank failed: %s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="question bank analysis failed") from exc


@router.post("/bank/answer", response_model=StudyBankAnswerResponse)
def study_bank_answer(
    request: StudyBankAnswerRequest,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> StudyBankAnswerResponse:
    """Generate cited exam answers for a batch of up to 5 chosen questions."""
    settings = get_settings()
    _enforce_study_rate_limit(limiter, session_id, settings.study_rate_limit_per_min)

    cleaned_questions = [q.strip() for q in request.questions if len(q.strip()) >= 3]
    if not cleaned_questions:
        raise HTTPException(
            status_code=422, detail="Provide 1 to 5 valid questions (min 3 chars each)."
        )

    try:
        with span(
            "rag.study.bank_answer",
            {
                "session_id": session_id,
                "batch_size": len(cleaned_questions),
                "marks": request.marks,
            },
        ) as record:
            _require_session_docs(runtime, session_id)
            budget_llm = BudgetedLLM(runtime.llm, settings.study_max_llm_calls)
            answers: list[StudyAnswerResponse] = []
            for question in cleaned_questions:
                chunks, scores, top_vector_score = _retrieve_for_study(
                    runtime, session_id, question, request.doc_ids
                )
                answers.append(
                    generate_study_answer(
                        question=question,
                        marks=request.marks,
                        chunks=chunks,
                        retrieval_scores=scores,
                        llm=budget_llm,
                        min_top_score=settings.study_min_vector_score,
                        top_vector_score=top_vector_score,
                    )
                )
            record({"answered": len(answers), "llm_calls": budget_llm.calls_used})
            return StudyBankAnswerResponse(answers=answers)
    except HTTPException:
        raise
    except LLMBudgetExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    except Exception as exc:
        logger.error("study bank answer failed: %s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="batch answer generation failed") from exc


@router.post("/quiz", response_model=StudyQuizResponse)
def study_quiz(
    request: StudyQuizRequest,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> StudyQuizResponse:
    """Generate and citation-verify multiple-choice questions strictly from user notes."""
    settings = get_settings()
    _enforce_study_rate_limit(limiter, session_id, settings.study_rate_limit_per_min)

    try:
        with span(
            "rag.study.quiz",
            {
                "session_id": session_id,
                "requested": request.n,
                "difficulty": request.difficulty,
            },
        ) as record:
            _require_session_docs(runtime, session_id)
            chunks = _collect_study_chunks(
                runtime, session_id, request.doc_ids, limit=24
            )
            budget_llm = BudgetedLLM(runtime.llm, settings.study_max_llm_calls)
            verify_budget_llm = BudgetedLLM(
                runtime.fast_llm or runtime.llm, settings.study_max_llm_calls
            )
            result = generate_study_quiz(
                n=request.n,
                difficulty=request.difficulty,
                chunks=chunks,
                llm=budget_llm,
                verify_llm=verify_budget_llm,
            )
            record(
                {
                    "kept": len(result.questions),
                    "dropped": result.dropped,
                    "llm_calls": budget_llm.calls_used,
                }
            )
            return result
    except HTTPException:
        raise
    except LLMBudgetExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    except Exception as exc:
        logger.error("study quiz failed: %s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="quiz generation failed") from exc


@router.post("/flashcards", response_model=StudyFlashcardsResponse)
def study_flashcards(
    request: StudyFlashcardsRequest,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> StudyFlashcardsResponse:
    """Generate citation-validated study flashcards strictly from uploaded notes."""
    settings = get_settings()
    _enforce_study_rate_limit(limiter, session_id, settings.study_rate_limit_per_min)

    try:
        with span(
            "rag.study.flashcards",
            {"session_id": session_id, "requested": request.n},
        ) as record:
            _require_session_docs(runtime, session_id)
            chunks = _collect_study_chunks(
                runtime, session_id, request.doc_ids, limit=30
            )
            fast = runtime.fast_llm or runtime.llm
            budget_llm = BudgetedLLM(fast, settings.study_max_llm_calls)
            result = generate_study_flashcards(
                n=request.n,
                chunks=chunks,
                llm=budget_llm,
            )
            record({"kept": len(result.cards), "dropped": result.dropped})
            return result
    except HTTPException:
        raise
    except LLMBudgetExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    except Exception as exc:
        logger.error("study flashcards failed: %s", type(exc).__name__)
        raise HTTPException(
            status_code=502, detail="flashcard generation failed"
        ) from exc
