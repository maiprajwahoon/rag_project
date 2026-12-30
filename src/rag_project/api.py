"""HTTP API for the RAG service."""

from __future__ import annotations

import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from threading import Event, Thread
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from qdrant_client.http.exceptions import ResponseHandlingException

from rag_project.api_models import AskRequest, AskResponse, CitationOut
from rag_project.config import get_settings
from rag_project.file_store import build_file_store
from rag_project.quota import DailyQuotaStore, build_quota_store
from rag_project.rag import RagService
from rag_project.supabase_store import SupabaseStoreError, SupabaseVectorStore
from rag_project.tracing import (
    TracedLLM,
    capture_stage_timings,
    flush,
    log_request_timing,
    span,
)
from rag_project.user_docs import (
    SessionRateLimiter,
    UserDocsRuntime,
    enforce_daily_quota,
    get_client_ip,
    get_quota_store,
    purge_expired_uploads,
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
    from rag_project.indexing.embedder import build_embedder
    from rag_project.indexing.store import QdrantStore
    from rag_project.user_docs import UserDocStore

    settings = get_settings()
    embedder = build_embedder(settings)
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
    supa_url = settings.supabase_url.strip()
    supa_key = settings.supabase_service_role_key.get_secret_value().strip()
    user_store: UserDocStore
    if supa_url and supa_key:
        user_store = SupabaseVectorStore(
            supabase_url=supa_url,
            service_role_key=supa_key,
        )
    else:
        user_store = QdrantStore(collection_name=settings.user_collection)
    fastapi_generator = Generator(answer_llm)
    uploads_generator = Generator(
        answer_llm,
        prompt=load_prompt("uploads_v3"),
        refusal_text=UPLOADS_REFUSAL_TEXT,
    )
    service = RagService(embedder, fastapi_store, fastapi_generator)
    user_docs_runtime = UserDocsRuntime(
        embedder=embedder,
        user_store=user_store,
        llm=answer_llm,
        uploads_generator=uploads_generator,
        fast_llm=fast_llm,
        file_store=build_file_store(settings),
        quota_store=build_quota_store(settings),
    )
    return service, user_docs_runtime


def build_service() -> RagService:
    """Build the RAG service. Heavy imports stay here so importing the API is cheap."""
    service, _ = build_runtime()
    return service


def warmup_runtime(runtime: UserDocsRuntime) -> dict[str, object]:
    """Warm up embeddings, ensure Qdrant Cloud indexes, and purge expired uploads."""
    embedded = False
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
        runtime.user_store.ensure_collection()
    except Exception as exc:  # noqa: BLE001
        logger.warning("Qdrant index check skipped at startup: %s", type(exc).__name__)

    purge_expired_uploads(runtime, force=True)
    return {"embedded": embedded}


def _expiry_sweep_loop(runtime: UserDocsRuntime, stop_event: Event) -> None:
    while not stop_event.wait(300.0):
        purge_expired_uploads(runtime, force=True)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Load models once at startup, run warmup, and keep services on app.state."""
    service, user_docs_runtime = build_runtime()
    warmup_runtime(user_docs_runtime)
    app.state.service = service
    app.state.user_docs_runtime = user_docs_runtime
    app.state.rate_limiter = SessionRateLimiter()
    app.state.quota_store = user_docs_runtime.quota_store
    stop_sweep = Event()
    sweep_thread = Thread(
        target=_expiry_sweep_loop,
        args=(user_docs_runtime, stop_sweep),
        daemon=True,
        name="upload-ttl-sweeper",
    )
    sweep_thread.start()
    try:
        yield
    finally:
        stop_sweep.set()
        sweep_thread.join(timeout=2.0)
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
    request: AskRequest,
    service: Annotated[RagService, Depends(get_service)],
    client_ip: Annotated[str, Depends(get_client_ip)],
    quota_store: Annotated[DailyQuotaStore, Depends(get_quota_store)],
) -> AskResponse:
    """Answer a question from the indexed documentation, with citations."""
    settings = get_settings()
    enforce_daily_quota(
        quota_store,
        client_ip,
        "questions",
        per_ip_limit=settings.daily_questions_per_ip,
        global_limit=settings.daily_questions_global,
    )
    started_at = time.perf_counter()
    with capture_stage_timings() as timing_bucket:
        try:
            with span("rag.ask", {"question": request.question}) as record:
                result = service.ask(request.question)
                record(result.answer)
        except (ResponseHandlingException, SupabaseStoreError) as exc:
            logger.error("vector store unavailable: %s", type(exc).__name__)
            raise HTTPException(status_code=503, detail="vector store unavailable") from exc
        except Exception as exc:
            logger.error("answer generation failed: %s", type(exc).__name__)
            raise HTTPException(status_code=502, detail="answer generation failed") from exc
        finally:
            log_request_timing(
                logger,
                endpoint="/ask",
                bucket=timing_bucket,
                started_at=started_at,
                workspace="fastapi",
            )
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
