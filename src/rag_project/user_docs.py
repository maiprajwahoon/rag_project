"""Session-scoped document upload, management, and chat router."""

from __future__ import annotations

import hashlib
import logging
import math
import re
import time
from collections import defaultdict, deque
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from threading import Lock
from typing import Annotated, Any, Protocol
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Header, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from qdrant_client.http.exceptions import ResponseHandlingException

from rag_project.api_models import (
    ChatCitationOut,
    ChatMessage,
    ChatRequest,
    ChatResponse,
    DocumentSummary,
    UploadResponse,
)
from rag_project.cache import (
    ExactAnswerCache,
    QueryEmbeddingCache,
    SessionBM25Cache,
    fingerprint_session_docs,
)
from rag_project.config import get_settings
from rag_project.generation.exhaustive import exhaustive_answer, is_exhaustive_query
from rag_project.generation.generator import (
    REFUSAL_TEXT,
    UPLOADS_REFUSAL_TEXT,
    Generator,
    LLMClient,
)
from rag_project.generation.verifier import compute_groundedness
from rag_project.indexing.store import ScopedSearcher
from rag_project.ingestion.chunker import chunk_documents
from rag_project.ingestion.extract import (
    SUPPORTED_EXTENSIONS,
    ExtractionError,
    VisionExtractor,
    extract_text,
)
from rag_project.ingestion.models import Chunk, Document
from rag_project.rag import ChunkSearcher, RagService
from rag_project.streaming import format_sse, stream_rag_events
from rag_project.tracing import (
    record_stage_meta,
    record_stage_metric,
    span,
    timed_stage,
)

logger = logging.getLogger(__name__)

_CHAT_RATE_LIMIT = 20
_CHAT_WINDOW_SECONDS = 60
_UPLOAD_RATE_LIMIT = 10
_UPLOAD_WINDOW_SECONDS = 3600
_UPLOADS_TOP_K = 10

_H1_PATTERN = re.compile(r"^#\s+(.+)$", re.MULTILINE)

_REWRITE_SYSTEM = (
    "You rewrite a follow-up question into a self-contained standalone question "
    "using the conversation history. Output only the rewritten question and nothing else."
)


class DocumentEmbedder(Protocol):
    """Protocol for embedding both documents and queries."""

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        """Embed passage texts."""
        ...

    def embed_query(self, text: str, /) -> list[float]:
        """Embed a query string."""
        ...


class UserDocStore(Protocol):
    """Protocol for session-scoped document storage."""

    def ensure_collection(self, vector_size: int = 384) -> None:
        """Create collection and payload indexes if missing."""
        ...

    def upsert_chunks(
        self,
        chunks: Sequence[Chunk],
        vectors: Sequence[list[float]],
        extra_payload: dict[str, object] | None = None,
    ) -> None:
        """Store chunks and vectors with optional extra payload fields."""
        ...

    def search(
        self,
        query_vector: list[float],
        k: int = 5,
        session_id: str | None = None,
        doc_ids: list[str] | None = None,
    ) -> list[tuple[Chunk, float]]:
        """Search chunks filtered by session and optional doc IDs."""
        ...

    def list_documents(self, session_id: str) -> list[dict[str, Any]]:
        """Return document summaries for a session."""
        ...

    def delete_document(self, session_id: str, doc_id: str) -> None:
        """Delete a single document owned by the session."""
        ...

    def delete_session(self, session_id: str) -> None:
        """Delete all documents owned by the session."""
        ...


@dataclass
class UserDocsRuntime:
    """Dependencies required by the user-documents and chat endpoints."""

    embedder: DocumentEmbedder
    user_store: UserDocStore
    fastapi_store: ChunkSearcher
    llm: LLMClient
    uploads_generator: Generator
    fastapi_generator: Generator
    fast_llm: LLMClient | None = None
    bm25_cache: SessionBM25Cache = field(default_factory=SessionBM25Cache)
    embed_cache: QueryEmbeddingCache | None = None
    answer_cache: ExactAnswerCache | None = None

    def __post_init__(self) -> None:
        settings = get_settings()
        if self.embed_cache is None:
            self.embed_cache = QueryEmbeddingCache(
                max_size=settings.query_embed_cache_size
            )
        if self.answer_cache is None:
            self.answer_cache = ExactAnswerCache(
                ttl_seconds=settings.answer_cache_ttl_seconds
            )


class _CachedQueryEmbedder:
    """QueryEmbedder adapter backed by QueryEmbeddingCache."""

    def __init__(self, runtime: UserDocsRuntime) -> None:
        self._runtime = runtime

    def embed_query(self, text: str, /) -> list[float]:
        cache = self._runtime.embed_cache
        if cache is None:
            return self._runtime.embedder.embed_query(text)
        vec, hit = cache.get_or_embed(text, self._runtime.embedder.embed_query)
        record_stage_meta("embed_cache_hit", hit)
        return vec


def _fast_llm(runtime: UserDocsRuntime) -> LLMClient:
    return runtime.fast_llm or runtime.llm


class SessionRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter per session."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = Lock()
        self._events: dict[tuple[str, str], deque[float]] = defaultdict(deque)

    def check_and_record(
        self,
        bucket: str,
        session_id: str,
        limit: int,
        window_seconds: int,
    ) -> int | None:
        """Return Retry-After seconds when over limit, else record hit and return None."""
        now = self._clock()
        cutoff = now - window_seconds
        key = (bucket, session_id)
        with self._lock:
            queue = self._events[key]
            while queue and queue[0] <= cutoff:
                queue.popleft()
            if len(queue) >= limit:
                return max(1, math.ceil(queue[0] + window_seconds - now))
            queue.append(now)
            return None


_DEFAULT_RATE_LIMITER = SessionRateLimiter()


def get_session_id(
    x_session_id: Annotated[UUID, Header(alias="X-Session-Id")],
) -> str:
    """Validate and return the caller's X-Session-Id UUID header as a string."""
    return str(x_session_id)


def get_user_docs_runtime(request: Request) -> UserDocsRuntime:
    """Return the user-docs runtime loaded at startup, or 503 if unavailable."""
    runtime: UserDocsRuntime | None = getattr(
        request.app.state, "user_docs_runtime", None
    )
    if runtime is None:
        raise HTTPException(status_code=503, detail="service is not ready")
    return runtime


def get_rate_limiter(request: Request) -> SessionRateLimiter:
    """Return the app's SessionRateLimiter (creating/falling back if needed)."""
    limiter: SessionRateLimiter | None = getattr(request.app.state, "rate_limiter", None)
    if limiter is None:
        return _DEFAULT_RATE_LIMITER
    return limiter


def _safe_filename(raw_name: str | None) -> str:
    """Return a clean basename without path traversal or directory components."""
    name = (raw_name or "document.txt").replace("\\", "/").rsplit("/", 1)[-1].strip()
    return name or "document.txt"


def _extension_of(filename: str) -> str:
    """Return the lowercase extension of a filename."""
    if "." not in filename:
        return ""
    return "." + filename.rsplit(".", 1)[-1].lower()


def _extract_title(markdown_text: str, fallback: str) -> str:
    """Extract the first # heading from markdown text, or use fallback."""
    match = _H1_PATTERN.search(markdown_text)
    if match:
        title = match.group(1).strip()
        if title:
            return title
    return fallback


_FOLLOWUP_PRONOUNS = frozenset(
    {
        "it",
        "its",
        "they",
        "them",
        "their",
        "theirs",
        "he",
        "she",
        "his",
        "her",
        "this",
        "that",
        "these",
        "those",
        "there",
        "same",
        "former",
        "latter",
        "above",
        "both",
        "either",
        "ones",
    }
)
_CONTINUATION_PREFIXES = ("what about", "how about", "and ")
_ELLIPTICAL_SHORT = frozenset(
    {"why?", "when?", "where?", "explain more", "tell me more", "more details"}
)
_MID_ENTITY_RE = re.compile(r"\b[A-Z][a-z0-9]{2,}\b|\b[A-Z]{2,}[-\dA-Za-z]*\b")


def needs_rewrite(
    question: str,
    history: Sequence[ChatMessage],
    *,
    max_words: int = 12,
) -> bool:
    """Return True iff history exists and the question looks like a follow-up."""
    if not history:
        return False
    stripped = question.strip()
    if not stripped:
        return False
    lower = stripped.lower()
    if any(lower.startswith(prefix) for prefix in _CONTINUATION_PREFIXES):
        return True
    words = re.findall(r"[a-zA-Z0-9'-]+", stripped)
    if len(words) > max_words:
        return False
    tokens = [w.lower() for w in words]
    tail_text = stripped[len(words[0]) :] if words else stripped
    has_named_entity = bool(_MID_ENTITY_RE.search(tail_text))
    has_pronoun = any(t in _FOLLOWUP_PRONOUNS for t in tokens)
    if has_named_entity and not has_pronoun:
        return False
    return has_pronoun or len(words) <= 4 or lower in _ELLIPTICAL_SHORT


def _rewrite_question(
    llm: LLMClient,
    question: str,
    history: list[ChatMessage],
) -> str:
    """Rewrite a follow-up question into a standalone question using chat history."""
    formatted_history = "\n".join(
        f"{msg.role.capitalize()}: {msg.content}" for msg in history
    )
    user_prompt = (
        f"Conversation history:\n{formatted_history}\n\n"
        f"Follow-up question: {question}\n\nStandalone question:"
    )
    with timed_stage(
        "rewrite", {"question": question, "history_len": len(history)}
    ) as record:
        rewritten = llm.complete(_REWRITE_SYSTEM, user_prompt).strip()
        record(rewritten)
    return rewritten or question


router = APIRouter()


@router.post("/documents", response_model=UploadResponse)
def upload_document(
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
    file: Annotated[UploadFile, File(...)],
) -> UploadResponse:
    """Extract, chunk, embed, and store an uploaded document for this session."""
    settings = get_settings()
    filename = _safe_filename(file.filename)
    ext = _extension_of(filename)
    if ext not in SUPPORTED_EXTENSIONS:
        raise HTTPException(
            status_code=415,
            detail=(
                f"Unsupported file type '{ext or 'none'}'. "
                "Allowed: .pdf, .docx, .txt, .md"
            ),
        )

    max_bytes = settings.max_upload_mb * 1024 * 1024
    data = file.file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds maximum size of {settings.max_upload_mb} MB",
        )

    retry_after = limiter.check_and_record(
        "upload", session_id, _UPLOAD_RATE_LIMIT, _UPLOAD_WINDOW_SECONDS
    )
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Upload rate limit exceeded. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )

    try:
        existing_docs = runtime.user_store.list_documents(session_id)
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc

    content_hash = hashlib.sha256(data).hexdigest()
    duplicate = next(
        (d for d in existing_docs if d.get("content_hash") == content_hash),
        None,
    )
    if duplicate is not None:
        return UploadResponse(
            doc_id=str(duplicate["doc_id"]),
            filename=str(duplicate["filename"]),
            chunks=int(duplicate["chunks"]),
            deduplicated=True,
        )

    replacing_doc = next(
        (d for d in existing_docs if d.get("filename") == filename),
        None,
    )
    if replacing_doc is None and len(existing_docs) >= settings.max_docs_per_session:
        raise HTTPException(
            status_code=429,
            detail=(
                f"Session document limit reached (maximum {settings.max_docs_per_session} "
                "documents per session). Delete a document before uploading another."
            ),
        )

    vision_extractor: VisionExtractor | None = None
    image_fn = getattr(runtime.llm, "complete_with_image", None)
    if settings.enable_vision_ocr and callable(image_fn):

        def _vision_ocr(png_bytes: bytes, page_num: int) -> str:
            return str(
                image_fn(
                    (
                        f"Transcribe page {page_num} faithfully into clean Markdown. "
                        "Preserve all questions, numbers, tables (as Markdown tables), "
                        "and mathematical equations (using $...$ LaTeX). "
                        "Output only the transcribed page content."
                    ),
                    png_bytes,
                    mime_type="image/png",
                )
            )

        vision_extractor = _vision_ocr

    try:
        extracted = extract_text(
            filename,
            data,
            vision_extractor=vision_extractor,
            max_ocr_pages=settings.max_ocr_pages,
        )
    except ExtractionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    doc_id = uuid4().hex
    title = _extract_title(extracted, filename)
    doc = Document(
        source_path=filename,
        title=title,
        text=extracted,
        doc_id=doc_id,
    )

    try:
        with span(
            "rag.upload", {"session_id": session_id, "filename": filename}
        ) as record:
            chunks = chunk_documents([doc])
            if not chunks:
                raise HTTPException(
                    status_code=422,
                    detail="Document produced no usable text chunks.",
                )
            vectors = runtime.embedder.embed_documents([c.text for c in chunks])
            uploaded_at = datetime.now(UTC).isoformat()
            extra_payload: dict[str, object] = {
                "session_id": session_id,
                "doc_id": doc_id,
                "filename": filename,
                "uploaded_at": uploaded_at,
                "content_hash": content_hash,
            }
            runtime.user_store.ensure_collection()
            runtime.user_store.upsert_chunks(
                chunks, vectors, extra_payload=extra_payload
            )
            if replacing_doc is not None:
                runtime.user_store.delete_document(
                    session_id, str(replacing_doc["doc_id"])
                )
            runtime.bm25_cache.invalidate(session_id)
            record({"doc_id": doc_id, "chunks": len(chunks)})
    except HTTPException:
        raise
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    except Exception as exc:
        logger.error("document indexing failed: %s", type(exc).__name__)
        raise HTTPException(status_code=500, detail="document indexing failed") from exc

    return UploadResponse(
        doc_id=doc_id,
        filename=filename,
        chunks=len(chunks),
        replaced=replacing_doc is not None,
    )


@router.get("/documents", response_model=list[DocumentSummary])
def list_session_documents(
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
) -> list[DocumentSummary]:
    """List documents uploaded in the caller's session."""
    try:
        docs = runtime.user_store.list_documents(session_id)
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    return [DocumentSummary.model_validate(d) for d in docs]


@router.delete("/documents/{doc_id}")
def delete_session_document(
    doc_id: str,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
) -> dict[str, str]:
    """Delete one document belonging to the caller's session."""
    try:
        runtime.user_store.delete_document(session_id, doc_id)
        runtime.bm25_cache.invalidate(session_id)
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    return {"status": "deleted", "doc_id": doc_id}


@router.delete("/session")
def delete_entire_session(
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
) -> dict[str, str]:
    """Delete all uploaded documents belonging to the caller's session."""
    try:
        runtime.user_store.delete_session(session_id)
        runtime.bm25_cache.invalidate(session_id)
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    return {"status": "deleted", "session_id": session_id}


@router.post("/chat", response_model=ChatResponse)
def chat(
    request: ChatRequest,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> ChatResponse:
    """Answer a question over the caller's uploaded documents or FastAPI docs."""
    retry_after = limiter.check_and_record(
        "chat", session_id, _CHAT_RATE_LIMIT, _CHAT_WINDOW_SECONDS
    )
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Chat rate limit exceeded. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )

    try:
        with span(
            "rag.chat",
            {
                "session_id": session_id,
                "workspace": request.workspace,
                "question": request.question,
            },
        ) as record:
            docs_fp = "fastapi"
            if request.workspace == "uploads":
                docs = runtime.user_store.list_documents(session_id)
                if not docs:
                    raise HTTPException(status_code=409, detail="no_documents")
                docs_fp = fingerprint_session_docs(docs)

            max_rw = get_settings().rewrite_max_words
            rewritten_used = needs_rewrite(
                request.question, request.history, max_words=max_rw
            )
            standalone_question = (
                _rewrite_question(_fast_llm(runtime), request.question, request.history)
                if rewritten_used
                else request.question
            )

            settings = get_settings()
            prompt_ver = (
                runtime.uploads_generator._prompt.version
                if request.workspace == "uploads"
                else runtime.fastapi_generator._prompt.version
            )
            model_id = str(getattr(runtime.llm, "model", settings.llm_model_answer))
            ans_cache_key = (
                ExactAnswerCache.build_key(
                    docs_fingerprint=docs_fp,
                    question=standalone_question,
                    workspace=request.workspace,
                    doc_ids=request.doc_ids if request.workspace == "uploads" else None,
                    model=model_id,
                    prompt_version=prompt_ver,
                    mode=request.mode,
                )
                if not request.history or not rewritten_used
                else None
            )
            if ans_cache_key is not None and runtime.answer_cache is not None:
                cached_resp = runtime.answer_cache.get(ans_cache_key)
                if isinstance(cached_resp, ChatResponse):
                    record_stage_meta("answer_cache_hit", True)
                    record({"cache_hit": True, "answer": cached_resp.answer})
                    return cached_resp

            record_stage_meta("answer_cache_hit", False)
            query_embedder = _CachedQueryEmbedder(runtime)

            if request.workspace == "uploads":
                use_exhaustive = request.mode == "exhaustive" or (
                    request.mode == "auto" and is_exhaustive_query(standalone_question)
                )
                session_chunks_fn = getattr(
                    runtime.user_store, "session_chunks", None
                )
                if use_exhaustive and callable(session_chunks_fn):
                    all_chunks: list[Chunk] = session_chunks_fn(
                        session_id, request.doc_ids
                    )
                    if len(all_chunks) > _UPLOADS_TOP_K:
                        with timed_stage("generate", {"exhaustive": len(all_chunks)}):
                            t_ex = time.perf_counter()
                            result = exhaustive_answer(
                                standalone_question,
                                all_chunks,
                                _fast_llm(runtime),
                                runtime.uploads_generator,
                            )
                            record_stage_metric(
                                "ttft", (time.perf_counter() - t_ex) * 1000.0
                            )
                    else:
                        searcher: ChunkSearcher = ScopedSearcher(
                            runtime.user_store,
                            session_id=session_id,
                            doc_ids=request.doc_ids,
                            query_text=standalone_question,
                            bm25_cache=runtime.bm25_cache,
                        )
                        service = RagService(
                            query_embedder,
                            searcher,
                            runtime.uploads_generator,
                            k=_UPLOADS_TOP_K,
                        )
                        result = service.ask(standalone_question)
                        result.search_mode = (
                            "exhaustive" if request.mode == "exhaustive" else "hybrid"
                        )
                else:
                    searcher = ScopedSearcher(
                        runtime.user_store,
                        session_id=session_id,
                        doc_ids=request.doc_ids,
                        query_text=standalone_question,
                        bm25_cache=runtime.bm25_cache,
                    )
                    service = RagService(
                        query_embedder,
                        searcher,
                        runtime.uploads_generator,
                        k=_UPLOADS_TOP_K,
                    )
                    result = service.ask(standalone_question)
                    result.search_mode = "hybrid"
            else:
                service = RagService(
                    query_embedder,
                    runtime.fastapi_store,
                    runtime.fastapi_generator,
                )
                result = service.ask(standalone_question)
                result.search_mode = "vector"

            if not result.refused and result.citations:
                with timed_stage("verify", {"citations": len(result.citations)}) as rec_v:
                    report = compute_groundedness(result.answer, result.citations)
                    rec_v({"score": report.score})
                result.groundedness_score = report.score
                citation_scores = report.citation_scores
            else:
                citation_scores = {}

            record(result.answer)
    except HTTPException:
        raise
    except ResponseHandlingException as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    except Exception as exc:
        logger.error("answer generation failed: %s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="answer generation failed") from exc

    response = ChatResponse(
        answer=result.answer,
        refused=result.refused,
        refusal_reason=result.refusal_reason,
        attempts=result.attempts,
        retrieval_scores=result.retrieval_scores,
        citations=[
            ChatCitationOut(
                chunk_id=c.chunk_id,
                source_path=c.source_path,
                heading_path=c.heading_path,
                text=c.text,
                score=citation_scores.get(c.chunk_id),
            )
            for c in result.citations
        ],
        groundedness_score=result.groundedness_score,
        search_mode=result.search_mode,
    )
    if ans_cache_key is not None and runtime.answer_cache is not None:
        runtime.answer_cache.set(ans_cache_key, response)
    return response


@router.post("/chat/stream")
def chat_stream(
    request: ChatRequest,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> StreamingResponse:
    """Stream grounded chat answers over SSE with post-stream citation validation."""
    retry_after = limiter.check_and_record(
        "chat", session_id, _CHAT_RATE_LIMIT, _CHAT_WINDOW_SECONDS
    )
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Chat rate limit exceeded. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )

    docs_fp = "fastapi"
    if request.workspace == "uploads":
        try:
            docs = runtime.user_store.list_documents(session_id)
        except ResponseHandlingException as exc:
            logger.error("vector store unavailable: %s", type(exc).__name__)
            raise HTTPException(
                status_code=503, detail="vector store unavailable"
            ) from exc
        if not docs:
            raise HTTPException(status_code=409, detail="no_documents")
        docs_fp = fingerprint_session_docs(docs)

    def _event_iterator() -> Iterator[str]:
        try:
            with span(
                "rag.chat.stream",
                {
                    "session_id": session_id,
                    "workspace": request.workspace,
                    "question": request.question,
                },
            ) as record:
                settings = get_settings()
                max_rw = settings.rewrite_max_words
                rewritten_used = needs_rewrite(
                    request.question, request.history, max_words=max_rw
                )
                if rewritten_used:
                    yield format_sse(
                        "status",
                        {"stage": "rewriting", "message": "Understanding question..."},
                    )
                    standalone_question = _rewrite_question(
                        _fast_llm(runtime), request.question, request.history
                    )
                else:
                    standalone_question = request.question

                model_id = str(getattr(runtime.llm, "model", settings.llm_model_answer))
                stream_key = (
                    ExactAnswerCache.build_key(
                        docs_fingerprint=docs_fp,
                        question=standalone_question,
                        workspace=request.workspace,
                        doc_ids=request.doc_ids if request.workspace == "uploads" else None,
                        model=model_id,
                        prompt_version="uploads_stream_v1",
                        mode="stream",
                    )
                    if not request.history or not rewritten_used
                    else None
                )
                if stream_key is not None and runtime.answer_cache is not None:
                    cached_frames = runtime.answer_cache.get(stream_key)
                    if isinstance(cached_frames, list):
                        record_stage_meta("answer_cache_hit", True)
                        record_stage_metric("ttft", 0.1)
                        record({"cache_hit": True, "events": len(cached_frames)})
                        for frame in cached_frames:
                            yield str(frame)
                        return

                record_stage_meta("answer_cache_hit", False)
                yield format_sse(
                    "status",
                    {"stage": "searching", "message": "Searching your documents..."},
                )
                query_embedder = _CachedQueryEmbedder(runtime)

                if request.workspace == "uploads":
                    with timed_stage(
                        "embed_query", {"question_len": len(standalone_question)}
                    ) as rec_emb:
                        vector = query_embedder.embed_query(standalone_question)
                        rec_emb({"dim": len(vector)})

                    searcher = ScopedSearcher(
                        runtime.user_store,
                        session_id=session_id,
                        doc_ids=request.doc_ids,
                        query_text=standalone_question,
                        bm25_cache=runtime.bm25_cache,
                    )
                    hits = searcher.search(vector, _UPLOADS_TOP_K)
                    chunks = [c for c, _ in hits]
                    scores = [s for _, s in hits]
                    fallback_gen = runtime.uploads_generator
                    refusal_text = UPLOADS_REFUSAL_TEXT
                    search_mode = "hybrid"
                else:
                    with timed_stage(
                        "embed_query", {"question_len": len(standalone_question)}
                    ) as rec_emb:
                        vector = query_embedder.embed_query(standalone_question)
                        rec_emb({"dim": len(vector)})
                    with timed_stage("vector_search", {"k": 5}) as rec_vec:
                        hits = runtime.fastapi_store.search(vector, 5)
                        rec_vec({"hits": len(hits)})
                    chunks = [c for c, _ in hits]
                    scores = [s for _, s in hits]
                    fallback_gen = runtime.fastapi_generator
                    refusal_text = REFUSAL_TEXT
                    search_mode = "vector"

                collected_out: list[str] = []
                for frame in stream_rag_events(
                    question=standalone_question,
                    chunks=chunks,
                    retrieval_scores=scores,
                    search_mode=search_mode,
                    llm=runtime.llm,
                    fallback_generator=fallback_gen,
                    refusal_text=refusal_text,
                ):
                    collected_out.append(frame)
                    yield frame
                if stream_key is not None and runtime.answer_cache is not None and collected_out:
                    runtime.answer_cache.set(stream_key, collected_out)
                record({"cache_hit": False, "events": len(collected_out)})
        except ResponseHandlingException as exc:
            logger.error("vector store unavailable: %s", type(exc).__name__)
            yield format_sse(
                "error", {"status": 503, "detail": "vector store unavailable"}
            )
        # SSE generator cannot raise HTTPException mid-stream; translate into an error event.
        except Exception as exc:  # noqa: BLE001
            logger.error("stream generation failed: %s", type(exc).__name__)
            yield format_sse(
                "error", {"status": 502, "detail": "answer generation failed"}
            )

    return StreamingResponse(
        _event_iterator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
