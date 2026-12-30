"""Session-scoped document upload, management, and chat router."""

from __future__ import annotations

import hashlib
import logging
import math
import re
import time
import traceback
from collections import defaultdict, deque
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from threading import Lock
from typing import Annotated, Any, Protocol
from uuid import UUID, uuid4

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import StreamingResponse
from qdrant_client.http.exceptions import ResponseHandlingException

from rag_project.api_models import (
    ChatCitationOut,
    ChatMessage,
    ChatRequest,
    ChatResponse,
    DocumentIndexingStatus,
    DocumentSourceBlock,
    DocumentSourceResponse,
    DocumentSummary,
    GalaxyResponse,
    IndexingStatusResponse,
    ReplayTraceOut,
    SourceChunkSpan,
    UploadResponse,
)
from rag_project.cache import (
    ExactAnswerCache,
    QueryEmbeddingCache,
    SessionBM25Cache,
    fingerprint_session_docs,
    settings_cache_fingerprint,
)
from rag_project.config import get_settings
from rag_project.file_store import FileStorage, build_file_store
from rag_project.galaxy import build_idea_galaxy
from rag_project.generation.generator import (
    UPLOADS_REFUSAL_TEXT,
    Generator,
    LLMClient,
)
from rag_project.generation.verifier import compute_groundedness
from rag_project.indexing.store import ScopedSearcher
from rag_project.ingestion.chunker import chunk_documents
from rag_project.ingestion.contextual import build_contextual_texts
from rag_project.ingestion.extract import (
    SUPPORTED_EXTENSIONS,
    ExtractionError,
    VisionExtractor,
    convert_docx_to_pdf,
    detect_prompt_injection,
    extract_text,
)
from rag_project.ingestion.models import Chunk, Document
from rag_project.quota import (
    DailyQuotaStore,
    QuotaExceededError,
    QuotaMetric,
    build_quota_store,
    extract_client_ip,
)
from rag_project.rag import ChunkSearcher, RagService
from rag_project.retrieval.techniques import (
    LazyReranker,
    decompose_question,
    fuse_subquery_results,
)
from rag_project.streaming import build_replay_trace, format_sse, stream_rag_events
from rag_project.supabase_store import SupabaseStoreError
from rag_project.tracing import (
    capture_stage_timings,
    iter_with_stage_timings,
    log_request_timing,
    record_stage_meta,
    record_stage_metric,
    record_stage_timing,
    span,
    timed_stage,
)

logger = logging.getLogger(__name__)


def _exc_summary(exc: Exception) -> str:
    """Return a concise secret-free error location + message summary for logs."""
    frames = traceback.extract_tb(exc.__traceback__)
    if frames:
        last = frames[-1]
        filename = last.filename.replace("\\", "/").rsplit("/", 1)[-1]
        loc = f"{filename}:{last.lineno} in {last.name}"
    else:
        loc = "unknown"
    detail = str(exc).replace("\n", " ").strip()[:180]
    return f"{type(exc).__name__} ({loc}): {detail}"

_UPLOAD_WINDOW_SECONDS = 3600
_READ_WINDOW_SECONDS = 60
_UPLOADS_TOP_K = 10


def _enforce_rate_limit(
    limiter: SessionRateLimiter,
    bucket: str,
    session_id: str,
    limit: int,
    window_seconds: int,
    detail: str,
) -> None:
    retry_after = limiter.check_and_record(bucket, session_id, limit, window_seconds)
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail=detail,
            headers={"Retry-After": str(retry_after)},
        )

_H1_PATTERN = re.compile(r"^#\s+(.+)$", re.MULTILINE)

_REWRITE_SYSTEM = (
    "You rewrite a follow-up question into a self-contained standalone question "
    "using the conversation history. Resolve pronouns ('it', 'that') and numbered citations "
    "([1], [2]) using [Cited sources] in history into specific topic names, question numbers, "
    "and entities. For meta/verification questions (e.g., 'how sure are you about the correct "
    "answer?', 'explain why'), keep the underlying problem topic and ask for its answer key, "
    "worked solution, or supporting evidence from the documents. Output only the rewritten question."
)

_GENERAL_CHAT_SYSTEM = (
    "You are Meow Doc, a helpful and concise AI assistant. Answer the user's question "
    "directly from general knowledge without inventing or citing document chunk IDs."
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


class IndexingTracker:
    """Thread-safe tracker for background document extraction and indexing status."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._jobs: dict[tuple[str, str], dict[str, Any]] = {}

    def set_status(
        self,
        session_id: str,
        doc_id: str,
        filename: str,
        status: DocumentIndexingStatus,
        progress: int,
        *,
        chunks: int = 0,
        error: str | None = None,
        uploaded_at: str | None = None,
        content_hash: str | None = None,
    ) -> None:
        """Create or update a document's indexing status scoped to session_id."""
        with self._lock:
            existing = self._jobs.get((session_id, doc_id), {})
            self._jobs[(session_id, doc_id)] = {
                "doc_id": doc_id,
                "filename": filename,
                "status": status,
                "progress": max(0, min(100, int(progress))),
                "chunks": chunks,
                "error": error,
                "uploaded_at": uploaded_at
                or existing.get("uploaded_at")
                or datetime.now(UTC).isoformat(),
                "content_hash": (
                    content_hash
                    if content_hash is not None
                    else existing.get("content_hash")
                ),
            }

    def get_status(self, session_id: str, doc_id: str) -> dict[str, Any] | None:
        """Return status dict for (session_id, doc_id), or None if unknown."""
        with self._lock:
            job = self._jobs.get((session_id, doc_id))
            return dict(job) if job is not None else None

    def list_pending(self, session_id: str) -> list[dict[str, Any]]:
        """Return active processing/failed document entries for a session."""
        with self._lock:
            return [
                dict(job)
                for (sid, _), job in self._jobs.items()
                if sid == session_id and job.get("status") in {"processing", "failed"}
            ]

    def delete(self, session_id: str, doc_id: str) -> None:
        """Remove a tracked job for (session_id, doc_id)."""
        with self._lock:
            self._jobs.pop((session_id, doc_id), None)

    def clear_session(self, session_id: str) -> None:
        """Remove all tracked jobs belonging to session_id."""
        with self._lock:
            keys = [key for key in self._jobs if key[0] == session_id]
            for key in keys:
                self._jobs.pop(key, None)


@dataclass
class UserDocsRuntime:
    """Dependencies required by the user-documents, galaxy, and chat endpoints."""

    embedder: DocumentEmbedder
    user_store: UserDocStore
    llm: LLMClient
    uploads_generator: Generator
    fast_llm: LLMClient | None = None
    bm25_cache: SessionBM25Cache = field(default_factory=SessionBM25Cache)
    embed_cache: QueryEmbeddingCache | None = None
    answer_cache: ExactAnswerCache | None = None
    indexing_tracker: IndexingTracker = field(default_factory=IndexingTracker)
    reranker: LazyReranker = field(default_factory=LazyReranker)
    file_store: FileStorage | None = None
    quota_store: DailyQuotaStore | None = None
    _purge_lock: Lock = field(default_factory=Lock, init=False, repr=False)
    _last_purge_monotonic: float = field(default=0.0, init=False, repr=False)

    def __post_init__(self) -> None:
        settings = get_settings()
        if self.file_store is None:
            self.file_store = build_file_store(settings)
        if self.quota_store is None:
            self.quota_store = build_quota_store(settings)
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
_DEFAULT_QUOTA_LOCK = Lock()
_DEFAULT_QUOTA_STORE: DailyQuotaStore | None = None
_DEFAULT_QUOTA_PATH: str | None = None


def reset_default_quota_store() -> None:
    """Clear the lazily initialized default quota store (useful in tests)."""
    global _DEFAULT_QUOTA_STORE, _DEFAULT_QUOTA_PATH
    with _DEFAULT_QUOTA_LOCK:
        _DEFAULT_QUOTA_STORE = None
        _DEFAULT_QUOTA_PATH = None


def get_client_ip(request: Request) -> str:
    """Extract the caller's IP address for non-session-bypassable daily caps."""
    settings = get_settings()
    return extract_client_ip(
        request,
        trust_proxy_headers=settings.trust_proxy_headers,
        trusted_proxy_hops=settings.trusted_proxy_hops,
    )


def get_quota_store(request: Request) -> DailyQuotaStore:
    """Return the app's persistent daily quota store (or lazily construct one)."""
    global _DEFAULT_QUOTA_STORE, _DEFAULT_QUOTA_PATH
    store: DailyQuotaStore | None = getattr(
        request.app.state, "quota_store", None
    )
    if store is not None:
        return store
    runtime: UserDocsRuntime | None = getattr(
        request.app.state, "user_docs_runtime", None
    )
    if runtime is not None and runtime.quota_store is not None:
        return runtime.quota_store
    settings = get_settings()
    configured_key = f"{settings.supabase_url}|{settings.usage_caps_path}"
    with _DEFAULT_QUOTA_LOCK:
        if _DEFAULT_QUOTA_STORE is None or _DEFAULT_QUOTA_PATH != configured_key:
            _DEFAULT_QUOTA_STORE = build_quota_store(settings)
            _DEFAULT_QUOTA_PATH = configured_key
        return _DEFAULT_QUOTA_STORE


def enforce_daily_quota(
    quota_store: DailyQuotaStore,
    client_ip: str,
    metric: QuotaMetric,
    *,
    per_ip_limit: int,
    global_limit: int,
    amount: int = 1,
) -> None:
    """Enforce persistent per-IP and global daily limits, raising 429 on breach."""
    try:
        allowed, detail, retry_after = quota_store.check_and_consume(
            client_ip,
            metric,
            per_ip_limit=per_ip_limit,
            global_limit=global_limit,
            amount=amount,
        )
    except SupabaseStoreError as exc:
        logger.error("quota store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=detail or "Daily limit exceeded. Try again tomorrow.",
            headers={"Retry-After": str(retry_after)},
        )


def purge_expired_uploads(
    runtime: UserDocsRuntime,
    *,
    now_ts: int | None = None,
    force: bool = False,
) -> dict[str, int]:
    """Delete expired vectors and original uploaded files older than ``upload_ttl_hours``."""
    settings = get_settings()
    ttl_hours = settings.upload_ttl_hours
    if ttl_hours <= 0:
        return {"vectors_docs": 0, "files": 0}
    ttl_seconds = ttl_hours * 3600

    with runtime._purge_lock:
        monotonic_now = time.monotonic()
        if not force and (monotonic_now - runtime._last_purge_monotonic) < 60.0:
            return {"vectors_docs": 0, "files": 0}
        runtime._last_purge_monotonic = monotonic_now

        deleted_docs: list[tuple[str, str]] = []
        delete_expired_fn = getattr(runtime.user_store, "delete_expired", None)
        if callable(delete_expired_fn):
            try:
                deleted_docs = list(delete_expired_fn(now_ts=now_ts))
            except (ResponseHandlingException, SupabaseStoreError) as exc:
                logger.warning(
                    "Expired vector cleanup skipped (vector store unreachable): %s",
                    type(exc).__name__,
                )

        removed_files = 0
        for sid, did in deleted_docs:
            runtime.indexing_tracker.delete(sid, did)
            runtime.bm25_cache.invalidate(sid)
            if runtime.file_store is not None:
                try:
                    runtime.file_store.delete_document(sid, did)
                except Exception as exc:  # noqa: BLE001
                    logger.warning(
                        "Failed deleting expired file %s/%s: %s",
                        sid[:8],
                        did,
                        type(exc).__name__,
                    )
        if deleted_docs and runtime.answer_cache is not None:
            runtime.answer_cache.clear()

        if runtime.file_store is not None:
            try:
                removed_files = int(
                    runtime.file_store.delete_expired(ttl_seconds, now=now_ts)
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("Expired file sweep failed: %s", type(exc).__name__)

        if deleted_docs or removed_files:
            logger.info(
                "expired_upload_purge docs=%d files=%d",
                len(deleted_docs),
                removed_files,
            )
        return {"vectors_docs": len(deleted_docs), "files": removed_files}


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
_CITATION_REF_RE = re.compile(r"\[\d+(?:\s*,\s*\d+)*\]")


def _expand_split_neighbors(
    chunks: list[Chunk],
    session_chunks: Sequence[Chunk],
    *,
    max_extras: int = 2,
) -> list[Chunk]:
    """Append immediate next sibling chunk when a top chunk appears split mid-sentence."""
    if not chunks or not session_chunks:
        return chunks
    by_doc_idx: dict[tuple[str, int], Chunk] = {
        (c.doc_id or c.source_path, c.chunk_index): c for c in session_chunks
    }
    seen_ids = {c.chunk_id for c in chunks}
    extras: list[Chunk] = []
    for chunk in chunks[:3]:
        tail = chunk.text.rstrip()
        if not tail or tail[-1] in ".!?:`)]\"'":
            continue
        nxt = by_doc_idx.get((chunk.doc_id or chunk.source_path, chunk.chunk_index + 1))
        if nxt is not None and nxt.chunk_id not in seen_ids:
            seen_ids.add(nxt.chunk_id)
            extras.append(nxt)
            if len(extras) >= max_extras:
                break
    return [*chunks, *extras]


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
    if _CITATION_REF_RE.search(stripped):
        return True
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


def _build_vision_extractor(
    runtime: UserDocsRuntime,
    *,
    client_ip: str = "unknown",
) -> VisionExtractor | None:
    """Build optional multimodal OCR callback bounded by daily OCR quotas."""
    settings = get_settings()
    image_fn = getattr(runtime.llm, "complete_with_image", None)
    if not (settings.enable_vision_ocr and callable(image_fn)):
        return None
    quota_store = runtime.quota_store

    def _vision_ocr(png_bytes: bytes, page_num: int) -> str:
        if quota_store is not None:
            allowed, detail, retry_after = quota_store.check_and_consume(
                client_ip,
                "ocr_pages",
                per_ip_limit=settings.daily_ocr_pages_per_ip,
                global_limit=settings.daily_ocr_pages_global,
                amount=1,
            )
            if not allowed:
                raise QuotaExceededError(
                    detail or "Daily OCR page limit reached. Try again tomorrow.",
                    retry_after,
                )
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

    return _vision_ocr


def _run_index_pipeline(
    runtime: UserDocsRuntime,
    *,
    session_id: str,
    doc_id: str,
    filename: str,
    data: bytes,
    content_hash: str,
    uploaded_at: str,
    replacing_doc_id: str | None,
    track_progress: bool = False,
    client_ip: str = "unknown",
) -> int:
    """Extract, chunk, embed, and store a document; returns chunk count."""
    settings = get_settings()
    tracker = runtime.indexing_tracker

    def _mark(
        status: DocumentIndexingStatus,
        progress: int,
        *,
        chunks: int = 0,
        error: str | None = None,
    ) -> None:
        if track_progress:
            tracker.set_status(
                session_id,
                doc_id,
                filename,
                status,
                progress,
                chunks=chunks,
                error=error,
                uploaded_at=uploaded_at,
                content_hash=content_hash,
            )

    _mark("processing", 15)
    vision_extractor = _build_vision_extractor(runtime, client_ip=client_ip)
    ext = _extension_of(filename)
    stored_pdf_bytes: bytes | None = None
    has_pages = False
    if ext == ".pdf":
        stored_pdf_bytes = data
        has_pages = True
        extracted = extract_text(
            filename,
            data,
            vision_extractor=vision_extractor,
            max_ocr_pages=settings.max_ocr_pages,
            workers=settings.extract_workers,
            max_pdf_pages=settings.max_pdf_pages,
            max_docx_uncompressed_mb=settings.max_docx_uncompressed_mb,
        )
    elif ext == ".docx":
        stored_pdf_bytes = convert_docx_to_pdf(
            data,
            max_uncompressed_mb=settings.max_docx_uncompressed_mb,
            max_pages=settings.max_pdf_pages,
        )
        has_pages = True
        extracted = extract_text(
            f"{filename}.pdf",
            stored_pdf_bytes,
            vision_extractor=vision_extractor,
            max_ocr_pages=settings.max_ocr_pages,
            workers=settings.extract_workers,
            max_pdf_pages=settings.max_pdf_pages,
            max_docx_uncompressed_mb=settings.max_docx_uncompressed_mb,
        )
    else:
        extracted = extract_text(
            filename,
            data,
            vision_extractor=vision_extractor,
            max_ocr_pages=settings.max_ocr_pages,
            workers=settings.extract_workers,
            max_pdf_pages=settings.max_pdf_pages,
            max_docx_uncompressed_mb=settings.max_docx_uncompressed_mb,
        )
    injection_flags = detect_prompt_injection(extracted)
    if injection_flags:
        logger.warning(
            "Potential prompt-injection markers flagged in uploaded doc %s (session=%s): %s",
            doc_id,
            session_id[:8],
            ",".join(injection_flags),
        )
    _mark("processing", 45)

    title = _extract_title(extracted, filename)
    doc = Document(
        source_path=filename,
        title=title,
        text=extracted,
        doc_id=doc_id,
        has_pages=has_pages,
    )

    with span("rag.upload", {"session_id": session_id, "filename": filename}) as record:
        chunks = chunk_documents([doc])
        if not chunks:
            raise ExtractionError("Document produced no usable text chunks.")
        _mark("processing", 65, chunks=len(chunks))

        texts_to_embed = (
            build_contextual_texts(chunks)
            if settings.enable_contextual_prefix
            else [c.text for c in chunks]
        )
        vectors = runtime.embedder.embed_documents(texts_to_embed)
        _mark("processing", 85, chunks=len(chunks))

        try:
            uploaded_ts = int(datetime.fromisoformat(uploaded_at).timestamp())
        except ValueError:
            uploaded_ts = int(time.time())
        expires_at_ts = uploaded_ts + max(1, settings.upload_ttl_hours) * 3600

        extra_payload: dict[str, object] = {
            "session_id": session_id,
            "doc_id": doc_id,
            "filename": filename,
            "uploaded_at": uploaded_at,
            "expires_at_ts": expires_at_ts,
            "content_hash": content_hash,
        }
        runtime.user_store.ensure_collection()
        runtime.user_store.upsert_chunks(chunks, vectors, extra_payload=extra_payload)
        if stored_pdf_bytes is not None and runtime.file_store is not None:
            runtime.file_store.save_pdf(session_id, doc_id, stored_pdf_bytes)
        if replacing_doc_id is not None:
            runtime.user_store.delete_document(session_id, replacing_doc_id)
            if runtime.file_store is not None:
                runtime.file_store.delete_document(session_id, replacing_doc_id)
        runtime.bm25_cache.invalidate(session_id)
        record({"doc_id": doc_id, "chunks": len(chunks)})

    _mark("ready", 100, chunks=len(chunks))
    return len(chunks)


def _background_index_document(
    runtime: UserDocsRuntime,
    *,
    session_id: str,
    doc_id: str,
    filename: str,
    data: bytes,
    content_hash: str,
    uploaded_at: str,
    replacing_doc_id: str | None,
    client_ip: str = "unknown",
) -> None:
    """Background task runner that captures failures into IndexingTracker."""
    try:
        _run_index_pipeline(
            runtime,
            session_id=session_id,
            doc_id=doc_id,
            filename=filename,
            data=data,
            content_hash=content_hash,
            uploaded_at=uploaded_at,
            replacing_doc_id=replacing_doc_id,
            track_progress=True,
            client_ip=client_ip,
        )
    except QuotaExceededError as exc:
        logger.warning("background OCR quota reached for %s: %s", doc_id, exc.detail)
        runtime.indexing_tracker.set_status(
            session_id,
            doc_id,
            filename,
            "failed",
            100,
            error=exc.detail,
            uploaded_at=uploaded_at,
        )
    except ExtractionError as exc:
        logger.warning("background extraction failed for %s: %s", doc_id, exc)
        runtime.indexing_tracker.set_status(
            session_id,
            doc_id,
            filename,
            "failed",
            100,
            error=str(exc),
            uploaded_at=uploaded_at,
        )
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable in background: %s", type(exc).__name__)
        runtime.indexing_tracker.set_status(
            session_id,
            doc_id,
            filename,
            "failed",
            100,
            error="vector store unavailable",
            uploaded_at=uploaded_at,
        )
    except Exception as exc:  # noqa: BLE001
        logger.error("background indexing failed: %s", _exc_summary(exc))
        runtime.indexing_tracker.set_status(
            session_id,
            doc_id,
            filename,
            "failed",
            100,
            error="document indexing failed",
            uploaded_at=uploaded_at,
        )


@router.post("/documents", response_model=UploadResponse)
def upload_document(
    background_tasks: BackgroundTasks,
    session_id: Annotated[str, Depends(get_session_id)],
    client_ip: Annotated[str, Depends(get_client_ip)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
    quota_store: Annotated[DailyQuotaStore, Depends(get_quota_store)],
    file: Annotated[UploadFile, File(...)],
) -> UploadResponse:
    """Extract, chunk, embed, and store an uploaded document for this session."""
    purge_expired_uploads(runtime)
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

    _enforce_rate_limit(
        limiter,
        "upload",
        session_id,
        settings.upload_rate_limit_per_hour,
        _UPLOAD_WINDOW_SECONDS,
        "Upload rate limit exceeded. Try again later.",
    )
    enforce_daily_quota(
        quota_store,
        client_ip,
        "uploads",
        per_ip_limit=settings.daily_uploads_per_ip,
        global_limit=settings.daily_uploads_global,
    )

    try:
        existing_docs = runtime.user_store.list_documents(session_id)
    except (ResponseHandlingException, SupabaseStoreError) as exc:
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
            status="ready",
        )

    pending = [
        j
        for j in runtime.indexing_tracker.list_pending(session_id)
        if j.get("status") == "processing"
    ]
    pending_dup = next(
        (j for j in pending if j.get("content_hash") == content_hash),
        None,
    )
    if pending_dup is not None:
        return UploadResponse(
            doc_id=str(pending_dup["doc_id"]),
            filename=str(pending_dup["filename"]),
            chunks=int(pending_dup.get("chunks", 0)),
            deduplicated=True,
            status="processing",
        )

    replacing_doc = next(
        (d for d in existing_docs if d.get("filename") == filename),
        None,
    )
    active_ids = {str(d["doc_id"]) for d in existing_docs} | {
        str(j["doc_id"]) for j in pending
    }
    if replacing_doc is None and len(active_ids) >= settings.max_docs_per_session:
        raise HTTPException(
            status_code=429,
            detail=(
                f"Session document limit reached (maximum {settings.max_docs_per_session} "
                "documents per session). Delete a document before uploading another."
            ),
        )

    doc_id = uuid4().hex
    uploaded_at = datetime.now(UTC).isoformat()
    replacing_id = str(replacing_doc["doc_id"]) if replacing_doc is not None else None

    if len(data) > settings.bg_index_threshold_bytes:
        runtime.indexing_tracker.set_status(
            session_id,
            doc_id,
            filename,
            "processing",
            10,
            uploaded_at=uploaded_at,
            content_hash=content_hash,
        )
        background_tasks.add_task(
            _background_index_document,
            runtime,
            session_id=session_id,
            doc_id=doc_id,
            filename=filename,
            data=data,
            content_hash=content_hash,
            uploaded_at=uploaded_at,
            replacing_doc_id=replacing_id,
            client_ip=client_ip,
        )
        return UploadResponse(
            doc_id=doc_id,
            filename=filename,
            chunks=0,
            replaced=replacing_doc is not None,
            status="processing",
        )

    try:
        chunk_count = _run_index_pipeline(
            runtime,
            session_id=session_id,
            doc_id=doc_id,
            filename=filename,
            data=data,
            content_hash=content_hash,
            uploaded_at=uploaded_at,
            replacing_doc_id=replacing_id,
            track_progress=False,
            client_ip=client_ip,
        )
    except QuotaExceededError as exc:
        raise HTTPException(
            status_code=429,
            detail=exc.detail,
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc
    except ExtractionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    except Exception as exc:
        logger.error("document indexing failed: %s", _exc_summary(exc))
        raise HTTPException(status_code=500, detail="document indexing failed") from exc

    return UploadResponse(
        doc_id=doc_id,
        filename=filename,
        chunks=chunk_count,
        replaced=replacing_doc is not None,
        status="ready",
    )


@router.get("/documents", response_model=list[DocumentSummary])
def list_session_documents(
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> list[DocumentSummary]:
    """List documents uploaded in the caller's session."""
    _enforce_rate_limit(
        limiter,
        "docs_read",
        session_id,
        get_settings().read_rate_limit_per_min,
        _READ_WINDOW_SECONDS,
        "Too many document list requests. Try again shortly.",
    )
    purge_expired_uploads(runtime)
    try:
        docs = runtime.user_store.list_documents(session_id)
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc

    summaries = [DocumentSummary.model_validate(d) for d in docs]
    stored_ids = {s.doc_id for s in summaries}
    for pending in runtime.indexing_tracker.list_pending(session_id):
        if str(pending["doc_id"]) not in stored_ids:
            summaries.append(
                DocumentSummary(
                    doc_id=str(pending["doc_id"]),
                    filename=str(pending["filename"]),
                    chunks=int(pending.get("chunks", 0)),
                    uploaded_at=str(pending.get("uploaded_at", "")),
                    content_hash=pending.get("content_hash"),
                    status=pending["status"],
                    progress=int(pending.get("progress", 0)),
                    error=pending.get("error"),
                )
            )
    return summaries


@router.get("/documents/{doc_id}/status", response_model=IndexingStatusResponse)
def get_document_status(
    doc_id: str,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> IndexingStatusResponse:
    """Return indexing status and progress for one document in the caller's session."""
    _enforce_rate_limit(
        limiter,
        "docs_read",
        session_id,
        get_settings().read_rate_limit_per_min,
        _READ_WINDOW_SECONDS,
        "Too many status polling requests. Try again shortly.",
    )
    tracked = runtime.indexing_tracker.get_status(session_id, doc_id)
    if tracked is not None:
        return IndexingStatusResponse(
            doc_id=str(tracked["doc_id"]),
            filename=str(tracked["filename"]),
            status=tracked["status"],
            progress=int(tracked.get("progress", 0)),
            chunks=int(tracked.get("chunks", 0)),
            error=tracked.get("error"),
        )

    try:
        docs = runtime.user_store.list_documents(session_id)
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc

    match = next((d for d in docs if str(d.get("doc_id")) == doc_id), None)
    if match is None:
        raise HTTPException(status_code=404, detail="Document not found")

    return IndexingStatusResponse(
        doc_id=str(match["doc_id"]),
        filename=str(match["filename"]),
        status="ready",
        progress=100,
        chunks=int(match.get("chunks", 0)),
    )


def _stitch_chunks_into_block(
    key: str,
    page_number: int | None,
    heading_path: str,
    chunks: list[Chunk],
) -> DocumentSourceBlock:
    """Reconstruct ordered page/section text and local highlight spans for chunks."""
    parts: list[str] = []
    spans: list[SourceChunkSpan] = []
    cursor_text = ""
    prev_end: int | None = None

    for chunk in chunks:
        text = chunk.text
        overlap_len = 0
        if (
            prev_end is not None
            and chunk.char_start is not None
            and chunk.char_start < prev_end
            and cursor_text
        ):
            candidate_overlap = prev_end - chunk.char_start
            if 0 < candidate_overlap <= len(text) and cursor_text.endswith(
                text[:candidate_overlap]
            ):
                overlap_len = candidate_overlap

        if overlap_len > 0:
            local_start = len(cursor_text) - overlap_len
            addition = text[overlap_len:]
            cursor_text += addition
            parts.append(addition)
            local_end = local_start + len(text)
        else:
            if parts:
                cursor_text += "\n\n"
                parts.append("\n\n")
            local_start = len(cursor_text)
            cursor_text += text
            parts.append(text)
            local_end = local_start + len(text)

        prev_end = chunk.char_end
        spans.append(
            SourceChunkSpan(
                chunk_id=chunk.chunk_id,
                chunk_index=chunk.chunk_index,
                heading_path=chunk.heading_path,
                page_number=chunk.page_number,
                char_start=chunk.char_start,
                char_end=chunk.char_end,
                local_start=local_start,
                local_end=local_end,
                text=text,
            )
        )

    return DocumentSourceBlock(
        key=key,
        page_number=page_number,
        heading_path=heading_path,
        text="".join(parts),
        chunks=spans,
    )


def _build_document_source(
    doc_id: str,
    filename: str,
    chunks: list[Chunk],
) -> DocumentSourceResponse:
    """Group a document's ordered chunks into pages (for PDFs) or sections."""
    ordered = sorted(chunks, key=lambda c: (c.chunk_index, c.chunk_id))
    has_pages = any(c.page_number is not None for c in ordered)
    blocks: list[DocumentSourceBlock] = []
    current_key: str | None = None
    current_page: int | None = None
    current_heading = ""
    current_group: list[Chunk] = []

    for chunk in ordered:
        key = (
            f"page:{chunk.page_number}"
            if chunk.page_number is not None
            else f"sec:{chunk.heading_path or 'body'}"
        )
        if current_key is not None and key != current_key and current_group:
            blocks.append(
                _stitch_chunks_into_block(
                    current_key, current_page, current_heading, current_group
                )
            )
            current_group = []
        if not current_group:
            current_key = key
            current_page = chunk.page_number
            current_heading = chunk.heading_path
        current_group.append(chunk)

    if current_group and current_key is not None:
        blocks.append(
            _stitch_chunks_into_block(
                current_key, current_page, current_heading, current_group
            )
        )

    return DocumentSourceResponse(
        doc_id=doc_id,
        filename=filename,
        has_pages=has_pages,
        blocks=blocks,
    )


@router.get("/galaxy", response_model=GalaxyResponse)
def get_idea_galaxy(
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
    doc_ids: Annotated[list[str] | None, Query()] = None,
    q: Annotated[str | None, Query(max_length=300)] = None,
) -> GalaxyResponse:
    """Return 3D PCA coordinates, topic clusters, and search scores for session docs."""
    retry_after = limiter.check_and_record(
        "galaxy", session_id, get_settings().galaxy_rate_limit_per_min, _READ_WINDOW_SECONDS
    )
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many Idea Galaxy requests. Try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )

    purge_expired_uploads(runtime)
    clean_doc_ids = [d.strip() for d in doc_ids if d.strip()] if doc_ids else None
    try:
        docs = runtime.user_store.list_documents(session_id)
        session_points_fn = getattr(runtime.user_store, "session_points", None)
        if callable(session_points_fn):
            points = list(session_points_fn(session_id, clean_doc_ids))
        else:
            session_chunks_fn = getattr(runtime.user_store, "session_chunks", None)
            chunks = (
                list(session_chunks_fn(session_id, clean_doc_ids))
                if callable(session_chunks_fn)
                else []
            )
            vectors = (
                runtime.embedder.embed_documents([c.text for c in chunks])
                if chunks
                else []
            )
            points = list(zip(chunks, vectors, strict=True))
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc

    return build_idea_galaxy(
        points,
        docs=docs,
        embedder=runtime.embedder,
        query=q,
    )


@router.get("/documents/{doc_id}/source", response_model=DocumentSourceResponse)
def get_document_source(
    doc_id: str,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> DocumentSourceResponse:
    """Return reconstructed pages/sections and chunk spans for source tracing."""
    retry_after = limiter.check_and_record(
        "read", session_id, get_settings().galaxy_rate_limit_per_min, _READ_WINDOW_SECONDS
    )
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many source requests. Try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )

    try:
        docs = runtime.user_store.list_documents(session_id)
        doc_meta = next((d for d in docs if str(d.get("doc_id")) == doc_id), None)
        if doc_meta is None:
            raise HTTPException(status_code=404, detail="Document not found")
        session_chunks_fn = getattr(runtime.user_store, "session_chunks", None)
        chunks: list[Chunk] = (
            list(session_chunks_fn(session_id, [doc_id]))
            if callable(session_chunks_fn)
            else []
        )
    except HTTPException:
        raise
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc

    if not chunks:
        raise HTTPException(status_code=404, detail="Document not found")

    filename = str(doc_meta.get("filename") or chunks[0].source_path)
    src_resp = _build_document_source(doc_id, filename, chunks)
    src_resp.has_pdf = (
        runtime.file_store is not None
        and runtime.file_store.has_pdf(session_id, doc_id)
    )
    return src_resp


@router.get("/documents/{doc_id}/file")
def get_document_file(
    doc_id: str,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> Response:
    """Serve the owner session's private original PDF (or converted DOCX PDF)."""
    _enforce_rate_limit(
        limiter,
        "docs_read",
        session_id,
        get_settings().read_rate_limit_per_min,
        _READ_WINDOW_SECONDS,
        "Too many document file requests. Try again shortly.",
    )
    purge_expired_uploads(runtime)
    try:
        docs = runtime.user_store.list_documents(session_id)
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc

    doc_meta = next((d for d in docs if str(d.get("doc_id")) == doc_id), None)
    if doc_meta is None:
        raise HTTPException(status_code=404, detail="Document not found")

    pdf_bytes = (
        runtime.file_store.get_pdf_bytes(session_id, doc_id)
        if runtime.file_store is not None
        else None
    )
    if pdf_bytes is None:
        raise HTTPException(
            status_code=404,
            detail="Original PDF file unavailable; please re-upload this document.",
        )

    raw_name = str(doc_meta.get("filename") or f"{doc_id}.pdf")
    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", raw_name).strip("._") or doc_id
    if not safe_stem.lower().endswith(".pdf"):
        safe_stem = f"{safe_stem}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{safe_stem}"',
            "Cache-Control": "private, max-age=300",
        },
    )


@router.delete("/documents/{doc_id}")
def delete_session_document(
    doc_id: str,
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> dict[str, str]:
    """Delete one document belonging to the caller's session."""
    _enforce_rate_limit(
        limiter,
        "docs_read",
        session_id,
        get_settings().read_rate_limit_per_min,
        _READ_WINDOW_SECONDS,
        "Too many document mutation requests. Try again shortly.",
    )
    try:
        runtime.user_store.delete_document(session_id, doc_id)
        runtime.indexing_tracker.delete(session_id, doc_id)
        runtime.bm25_cache.invalidate(session_id)
        if runtime.file_store is not None:
            runtime.file_store.delete_document(session_id, doc_id)
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    return {"status": "deleted", "doc_id": doc_id}


@router.delete("/session")
def delete_entire_session(
    session_id: Annotated[str, Depends(get_session_id)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
) -> dict[str, str]:
    """Delete all uploaded documents belonging to the caller's session."""
    _enforce_rate_limit(
        limiter,
        "docs_read",
        session_id,
        get_settings().read_rate_limit_per_min,
        _READ_WINDOW_SECONDS,
        "Too many session delete requests. Try again shortly.",
    )
    try:
        runtime.user_store.delete_session(session_id)
        runtime.indexing_tracker.clear_session(session_id)
        runtime.bm25_cache.invalidate(session_id)
        if runtime.file_store is not None:
            runtime.file_store.delete_session(session_id)
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="vector store unavailable") from exc
    return {"status": "deleted", "session_id": session_id}


def _build_uploads_searcher(
    runtime: UserDocsRuntime,
    *,
    session_id: str,
    doc_ids: list[str] | None,
    question: str,
) -> ChunkSearcher:
    """Construct ScopedSearcher wired with active Settings quality flags."""
    settings = get_settings()
    base = ScopedSearcher(
        runtime.user_store,
        session_id=session_id,
        doc_ids=doc_ids,
        query_text=question,
        bm25_cache=runtime.bm25_cache,
        reranker=runtime.reranker if settings.enable_reranker else None,
        enable_mmr=settings.enable_mmr,
        enable_parent_child=settings.enable_parent_child,
        contextual_prefix=settings.enable_contextual_prefix,
    )
    if not settings.enable_query_decomposition:
        return base

    with timed_stage("rewrite", {"decompose": True}):
        sub_queries = decompose_question(question, _fast_llm(runtime))
    if len(sub_queries) <= 1:
        return base

    class _DecomposedSearcher:
        def search(self, _primary_vector: list[float], k: int, /) -> list[tuple[Chunk, float]]:
            embedder = _CachedQueryEmbedder(runtime)
            hit_lists: list[list[tuple[Chunk, float]]] = []
            for sq in sub_queries:
                sq_searcher = ScopedSearcher(
                    runtime.user_store,
                    session_id=session_id,
                    doc_ids=doc_ids,
                    query_text=sq,
                    bm25_cache=runtime.bm25_cache,
                    reranker=runtime.reranker if settings.enable_reranker else None,
                    enable_mmr=settings.enable_mmr,
                    enable_parent_child=settings.enable_parent_child,
                    contextual_prefix=settings.enable_contextual_prefix,
                )
                sq_vec = embedder.embed_query(sq)
                hit_lists.append(sq_searcher.search(sq_vec, k))
            return fuse_subquery_results(hit_lists, k=k)

    return _DecomposedSearcher()


@router.post("/chat", response_model=ChatResponse)
def chat(
    request: ChatRequest,
    session_id: Annotated[str, Depends(get_session_id)],
    client_ip: Annotated[str, Depends(get_client_ip)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
    quota_store: Annotated[DailyQuotaStore, Depends(get_quota_store)],
) -> ChatResponse:
    """Answer a question over the caller's uploaded documents or FastAPI docs."""
    settings = get_settings()
    _enforce_rate_limit(
        limiter,
        "chat",
        session_id,
        settings.chat_rate_limit_per_min,
        _READ_WINDOW_SECONDS,
        "Chat rate limit exceeded. Try again later.",
    )
    enforce_daily_quota(
        quota_store,
        client_ip,
        "questions",
        per_ip_limit=settings.daily_questions_per_ip,
        global_limit=settings.daily_questions_global,
    )
    purge_expired_uploads(runtime)

    started_at = time.perf_counter()
    with capture_stage_timings() as timing_bucket:
        try:
            with span(
                "rag.chat",
                {
                    "session_id": session_id,
                    "workspace": request.workspace,
                    "question": request.question,
                },
            ) as record:
                docs = runtime.user_store.list_documents(session_id)
                has_uploads_docs = bool(docs)
                if not docs:
                    if not request.allow_general:
                        raise HTTPException(status_code=409, detail="no_documents")
                    docs_fp = "no_docs"
                else:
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
                prompt_ver = f"{runtime.uploads_generator._prompt.version}::gen={request.allow_general}"
                model_id = str(getattr(runtime.llm, "model", settings.llm_model_answer))
                ans_cache_key = (
                    ExactAnswerCache.build_key(
                        session_id=session_id,
                        docs_fingerprint=docs_fp,
                        question=standalone_question,
                        workspace=request.workspace,
                        doc_ids=request.doc_ids,
                        model=model_id,
                        prompt_version=prompt_ver,
                        mode="standard",
                        settings_fingerprint=settings_cache_fingerprint(settings),
                    )
                    if not request.history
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

                raw_chat_trace: dict[str, Any] | None = None
                if not has_uploads_docs and request.allow_general:
                    hist_prefix = (
                        "Conversation history:\n"
                        + "\n".join(
                            f"{m.role.capitalize()}: {m.content[:400]}"
                            for m in request.history[-4:]
                        )
                        + "\n\n"
                        if request.history
                        else ""
                    )
                    today_str = datetime.now().astimezone().strftime("%A, %B %d, %Y")
                    with timed_stage("generate", {"mode": "general"}):
                        general_ans = runtime.llm.complete(
                            _GENERAL_CHAT_SYSTEM,
                            f"Current local date: {today_str}.\n\n{hist_prefix}Question: {standalone_question}",
                        ).strip()
                    from rag_project.generation.schema import AnswerResult

                    result = AnswerResult(
                        question=standalone_question,
                        answer=general_ans,
                        refused=False,
                        refusal_reason=None,
                        attempts=1,
                        citations=[],
                        retrieval_scores=[],
                        search_mode="general",
                    )
                else:
                    searcher = _build_uploads_searcher(
                        runtime,
                        session_id=session_id,
                        doc_ids=request.doc_ids,
                        question=standalone_question,
                    )
                    service = RagService(
                        query_embedder,
                        searcher,
                        runtime.uploads_generator,
                        k=_UPLOADS_TOP_K,
                    )
                    result = service.ask(standalone_question)
                    result.search_mode = "hybrid"
                    raw_chat_trace = getattr(searcher, "last_trace", None)

                    if result.refused and request.allow_general:
                        hist_prefix = (
                            "Conversation history:\n"
                            + "\n".join(
                                f"{m.role.capitalize()}: {m.content[:400]}"
                                for m in request.history[-4:]
                            )
                            + "\n\n"
                            if request.history
                            else ""
                        )
                        today_str = datetime.now().astimezone().strftime("%A, %B %d, %Y")
                        with timed_stage("generate", {"mode": "general"}):
                            general_ans = runtime.llm.complete(
                                _GENERAL_CHAT_SYSTEM,
                                f"Current local date: {today_str}.\n\n{hist_prefix}Question: {standalone_question}",
                            ).strip()
                        result.answer = general_ans
                        result.refused = False
                        result.refusal_reason = None
                        result.citations = []
                        result.search_mode = "general"

                if not result.refused and result.citations:
                    with timed_stage("verify", {"citations": len(result.citations)}) as rec_v:
                        report = compute_groundedness(result.answer, result.citations)
                        rec_v({"score": report.score})
                    result.groundedness_score = report.score
                    citation_scores = report.citation_scores
                else:
                    citation_scores = {}
                    result.citations = []

                record(result.answer)
        except HTTPException:
            raise
        except (ResponseHandlingException, SupabaseStoreError) as exc:
            logger.error("vector store unavailable: %s", type(exc).__name__)
            raise HTTPException(status_code=503, detail="vector store unavailable") from exc
        except Exception as exc:
            logger.error("answer generation failed: %s", _exc_summary(exc))
            raise HTTPException(status_code=502, detail="answer generation failed") from exc
        finally:
            log_request_timing(
                logger,
                endpoint="/chat",
                bucket=timing_bucket,
                started_at=started_at,
                workspace=request.workspace,
            )

    retrieval_score_map: dict[str, float] = {
        cid: float(sc)
        for cid, sc in zip(result.retrieved_ids, result.retrieval_scores, strict=False)
    }
    ordered_citations = (
        sorted(
            result.citations,
            key=lambda c: retrieval_score_map.get(c.chunk_id, float("-inf")),
            reverse=True,
        )
        if retrieval_score_map
        else list(result.citations)
    )

    replay_dict = build_replay_trace(
        raw_chat_trace,
        sent_chunks=[],
        cited_chunks=ordered_citations,
        retrieval_score_map=retrieval_score_map,
    )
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
                retrieval_score=retrieval_score_map.get(c.chunk_id),
                retrieval_rank=idx + 1,
                page_number=c.page_number,
                char_start=c.char_start,
                char_end=c.char_end,
            )
            for idx, c in enumerate(ordered_citations)
        ],
        groundedness_score=result.groundedness_score,
        search_mode=result.search_mode,
        replay_trace=(
            ReplayTraceOut.model_validate(replay_dict)
            if replay_dict is not None
            else None
        ),
    )
    if ans_cache_key is not None and runtime.answer_cache is not None:
        runtime.answer_cache.set(ans_cache_key, response)
    return response


@router.post("/chat/stream")
def chat_stream(
    request: ChatRequest,
    session_id: Annotated[str, Depends(get_session_id)],
    client_ip: Annotated[str, Depends(get_client_ip)],
    runtime: Annotated[UserDocsRuntime, Depends(get_user_docs_runtime)],
    limiter: Annotated[SessionRateLimiter, Depends(get_rate_limiter)],
    quota_store: Annotated[DailyQuotaStore, Depends(get_quota_store)],
) -> StreamingResponse:
    """Stream grounded chat answers over SSE with post-stream citation validation."""
    settings = get_settings()
    _enforce_rate_limit(
        limiter,
        "chat",
        session_id,
        settings.chat_rate_limit_per_min,
        _READ_WINDOW_SECONDS,
        "Chat rate limit exceeded. Try again later.",
    )
    enforce_daily_quota(
        quota_store,
        client_ip,
        "questions",
        per_ip_limit=settings.daily_questions_per_ip,
        global_limit=settings.daily_questions_global,
    )
    purge_expired_uploads(runtime)

    try:
        docs = runtime.user_store.list_documents(session_id)
    except (ResponseHandlingException, SupabaseStoreError) as exc:
        logger.error("vector store unavailable: %s", type(exc).__name__)
        raise HTTPException(
            status_code=503, detail="vector store unavailable"
        ) from exc
    has_uploads_docs = bool(docs)
    if not docs:
        if not request.allow_general:
            raise HTTPException(status_code=409, detail="no_documents")
        docs_fp = "no_docs"
    else:
        docs_fp = fingerprint_session_docs(docs)

    started_at = time.perf_counter()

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
                stream_prompt_ver = (
                    "uploads_hybrid_stream_v1"
                    if request.allow_general
                    else "uploads_stream_v3"
                )
                stream_key = (
                    ExactAnswerCache.build_key(
                        session_id=session_id,
                        docs_fingerprint=docs_fp,
                        question=standalone_question,
                        workspace=request.workspace,
                        doc_ids=request.doc_ids,
                        model=model_id,
                        prompt_version=stream_prompt_ver,
                        mode="stream",
                        settings_fingerprint=settings_cache_fingerprint(settings),
                    )
                    if not request.history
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

                retrieval_score_map: dict[str, float] = {}
                raw_stream_trace: dict[str, Any] | None = None
                if not has_uploads_docs and request.allow_general:
                    chunks = []
                    scores = []
                    fallback_gen = runtime.uploads_generator
                    refusal_text = UPLOADS_REFUSAL_TEXT
                    search_mode = "general"
                else:
                    with timed_stage(
                        "embed_query", {"question_len": len(standalone_question)}
                    ) as rec_emb:
                        vector = query_embedder.embed_query(standalone_question)
                        rec_emb({"dim": len(vector)})

                    stream_searcher = _build_uploads_searcher(
                        runtime,
                        session_id=session_id,
                        doc_ids=request.doc_ids,
                        question=standalone_question,
                    )
                    t_search = time.perf_counter()
                    hits = stream_searcher.search(vector, _UPLOADS_TOP_K)
                    record_stage_timing(
                        "search_wall", (time.perf_counter() - t_search) * 1000.0
                    )
                    raw_stream_trace = getattr(stream_searcher, "last_trace", None)
                    retrieval_score_map = {
                        c.chunk_id: float(s) for c, s in hits
                    }
                    chunks = [c for c, _ in hits]
                    session_chunks_fn = getattr(
                        runtime.user_store, "session_chunks", None
                    )
                    if callable(session_chunks_fn):
                        chunks = _expand_split_neighbors(
                            chunks, session_chunks_fn(session_id, request.doc_ids)
                        )
                    scores = [s for _, s in hits]
                    fallback_gen = runtime.uploads_generator
                    refusal_text = UPLOADS_REFUSAL_TEXT
                    search_mode = "hybrid"

                history_text = "\n".join(
                    f"{msg.role.capitalize()}: {msg.content[:600]}"
                    for msg in request.history[-4:]
                )
                collected_out: list[str] = []
                for frame in stream_rag_events(
                    question=standalone_question,
                    chunks=chunks,
                    retrieval_scores=scores,
                    search_mode=search_mode,
                    llm=runtime.llm,
                    fallback_generator=fallback_gen,
                    refusal_text=refusal_text,
                    history_text=history_text,
                    allow_general=request.allow_general,
                    retrieval_score_map=retrieval_score_map,
                    raw_replay_trace=raw_stream_trace,
                ):
                    collected_out.append(frame)
                    yield frame
                if stream_key is not None and runtime.answer_cache is not None and collected_out:
                    runtime.answer_cache.set(stream_key, collected_out)
                record({"cache_hit": False, "events": len(collected_out)})
        except (ResponseHandlingException, SupabaseStoreError) as exc:
            logger.error("vector store unavailable: %s", type(exc).__name__)
            yield format_sse(
                "error", {"status": 503, "detail": "vector store unavailable"}
            )
        # SSE generator cannot raise HTTPException mid-stream; translate into an error event.
        except Exception as exc:  # noqa: BLE001
            logger.error("stream generation failed: %s", _exc_summary(exc))
            yield format_sse(
                "error", {"status": 502, "detail": "answer generation failed"}
            )

    return StreamingResponse(
        iter_with_stage_timings(
            _event_iterator,
            on_complete=lambda bucket: log_request_timing(
                logger,
                endpoint="/chat/stream",
                bucket=bucket,
                started_at=started_at,
                workspace=request.workspace,
            ),
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
