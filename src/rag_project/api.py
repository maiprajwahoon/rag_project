"""HTTP API for the RAG service."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from qdrant_client.http.exceptions import ResponseHandlingException

from rag_project.api_models import AskRequest, AskResponse, CitationOut
from rag_project.config import get_settings
from rag_project.rag import RagService
from rag_project.retrieval.bm25 import BM25Index
from rag_project.study_router import router as study_router
from rag_project.tracing import TracedLLM, flush, span
from rag_project.user_docs import (
    SessionRateLimiter,
    UserDocsRuntime,
)
from rag_project.user_docs import (
    router as user_docs_router,
)

logger = logging.getLogger(__name__)


def build_runtime() -> tuple[RagService, UserDocsRuntime]:
    """Build the FastAPI RAG service and user-docs runtime once at startup."""
    from rag_project.generation.generator import UPLOADS_REFUSAL_TEXT, Generator
    from rag_project.generation.llm import GeminiClient
    from rag_project.generation.prompts import load_prompt
    from rag_project.indexing.embedder import Embedder
    from rag_project.indexing.store import QdrantStore

    settings = get_settings()
    embedder = Embedder(batch_size=settings.embed_batch_size)
    answer_llm = TracedLLM(
        GeminiClient(
            model=settings.llm_model_answer,
            thinking_budget=settings.llm_thinking_budget,
            max_output_tokens=settings.llm_max_output_tokens,
        )
    )
    fast_llm = TracedLLM(
        GeminiClient(
            model=settings.llm_model_fast,
            thinking_budget=settings.llm_thinking_budget,
            max_output_tokens=min(settings.llm_max_output_tokens, 512),
        )
    )
    fastapi_store = QdrantStore()
    user_store = QdrantStore(collection_name=settings.user_collection)
    fastapi_generator = Generator(answer_llm)
    uploads_generator = Generator(
        answer_llm,
        prompt=load_prompt("uploads_v2"),
        refusal_text=UPLOADS_REFUSAL_TEXT,
    )
    service = RagService(embedder, fastapi_store, fastapi_generator)
    user_docs_runtime = UserDocsRuntime(
        embedder=embedder,
        user_store=user_store,
        fastapi_store=fastapi_store,
        llm=answer_llm,
        uploads_generator=uploads_generator,
        fastapi_generator=fastapi_generator,
        fast_llm=fast_llm,
    )
    return service, user_docs_runtime


def build_service() -> RagService:
    """Build the RAG service. Heavy imports stay here so importing the API is cheap."""
    service, _ = build_runtime()
    return service


def warmup_runtime(runtime: UserDocsRuntime) -> dict[str, object]:
    """Warm up the embedding path and prebuild the demo workspace BM25 index."""
    embedded = False
    demo_chunks = 0
    try:
        if runtime.embed_cache is not None:
            runtime.embed_cache.get_or_embed(
                "warmup query", runtime.embedder.embed_query
            )
        else:
            runtime.embedder.embed_query("warmup query")
        embedded = True
    except Exception as exc:  # noqa: BLE001
        logger.warning("Startup embedder warmup skipped: %s", type(exc).__name__)

    try:
        all_chunks_fn = getattr(runtime.fastapi_store, "all_chunks", None)
        if callable(all_chunks_fn):
            chunks = list(all_chunks_fn())
            if chunks:
                bm25_index = BM25Index(chunks)
                runtime.bm25_cache.set("__demo_fastapi__", None, chunks, bm25_index)
                demo_chunks = len(chunks)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Startup demo BM25 warmup skipped: %s", type(exc).__name__)

    return {"embedded": embedded, "demo_chunks": demo_chunks}


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Load models once at startup, run warmup, and keep services on app.state."""
    service, user_docs_runtime = build_runtime()
    warmup_runtime(user_docs_runtime)
    app.state.service = service
    app.state.user_docs_runtime = user_docs_runtime
    app.state.rate_limiter = SessionRateLimiter()
    yield
    flush()


app = FastAPI(title="FastAPI Docs RAG", version="0.1.0", lifespan=lifespan)

_allowed_origins = [
    origin.strip()
    for origin in get_settings().allowed_origins.split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Session-Id"],
)

app.include_router(user_docs_router)
app.include_router(study_router)


def get_service(request: Request) -> RagService:
    """Return the service loaded at startup, or 503 if it is not ready."""
    service: RagService | None = getattr(request.app.state, "service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="service is not ready")
    return service


@app.get("/health")
def health() -> dict[str, str]:
    """Liveness check."""
    return {"status": "ok"}


@app.post("/ask", response_model=AskResponse)
def ask(
    request: AskRequest, service: Annotated[RagService, Depends(get_service)]
) -> AskResponse:
    """Answer a question from the indexed documentation, with citations."""
    try:
        with span("rag.ask", {"question": request.question}) as record:
            result = service.ask(request.question)
            record(result.answer)
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    except Exception as exc:
        logger.error("answer generation failed: %s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="answer generation failed") from exc
    return AskResponse(
        answer=result.answer,
        refused=result.refused,
        refusal_reason=result.refusal_reason,
        attempts=result.attempts,
        retrieval_scores=result.retrieval_scores,
        citations=[
            CitationOut(
                chunk_id=c.chunk_id,
                source_path=c.source_path,
                heading_path=c.heading_path,
            )
            for c in result.citations
        ],
    )
