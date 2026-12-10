"""Study Mode FastAPI router: exam answers, question bank, quiz, flashcards."""

from __future__ import annotations

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from qdrant_client.http.exceptions import ResponseHandlingException

from rag_project.config import get_settings
from rag_project.indexing.store import ScopedSearcher
from rag_project.study import generate_study_answer
from rag_project.study_models import StudyAnswerRequest, StudyAnswerResponse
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
            vector = runtime.embedder.embed_query(request.question)
            raw_vector_hits = runtime.user_store.search(
                vector,
                _STUDY_TOP_K,
                session_id=session_id,
                doc_ids=request.doc_ids,
            )
            top_vector_score = max(
                (score for _, score in raw_vector_hits), default=0.0
            )
            searcher = ScopedSearcher(
                runtime.user_store,
                session_id=session_id,
                doc_ids=request.doc_ids,
                query_text=request.question,
            )
            hits = searcher.search(vector, _STUDY_TOP_K)
            chunks = [chunk for chunk, _ in hits]
            scores = [score for _, score in hits]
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
