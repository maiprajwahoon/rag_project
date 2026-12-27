"""Thread-safe bounded caches for query embeddings, session BM25 indexes, and exact answers."""

from __future__ import annotations

import hashlib
import json
import time
from collections import OrderedDict
from collections.abc import Callable, Sequence
from threading import Lock
from typing import Any

from rag_project.ingestion.models import Chunk
from rag_project.retrieval.bm25 import BM25Index


class SessionBM25Cache:
    """Thread-safe LRU cache of per-session BM25 indexes invalidated on upload/delete."""

    def __init__(self, max_entries: int = 128) -> None:
        self._max_entries = max(1, max_entries)
        self._lock = Lock()
        self._entries: OrderedDict[
            tuple[str, tuple[str, ...]],
            tuple[list[Chunk], BM25Index, dict[str, Chunk]],
        ] = OrderedDict()

    @staticmethod
    def _make_key(
        session_id: str, doc_ids: Sequence[str] | None
    ) -> tuple[str, tuple[str, ...]]:
        scope = tuple(sorted(doc_ids)) if doc_ids is not None else ()
        return (session_id, scope)

    def get(
        self, session_id: str, doc_ids: Sequence[str] | None = None
    ) -> tuple[list[Chunk], BM25Index, dict[str, Chunk]] | None:
        """Return cached ``(chunks, index, by_id)`` for this session scope, or None."""
        key = self._make_key(session_id, doc_ids)
        with self._lock:
            hit = self._entries.get(key)
            if hit is not None:
                self._entries.move_to_end(key)
            return hit

    def set(
        self,
        session_id: str,
        doc_ids: Sequence[str] | None,
        chunks: list[Chunk],
        index: BM25Index,
    ) -> None:
        """Store built BM25 index for ``(session_id, doc_ids)``."""
        key = self._make_key(session_id, doc_ids)
        by_id = {c.chunk_id: c for c in chunks}
        with self._lock:
            self._entries[key] = (chunks, index, by_id)
            self._entries.move_to_end(key)
            while len(self._entries) > self._max_entries:
                self._entries.popitem(last=False)

    def invalidate(self, session_id: str) -> None:
        """Drop all cached BM25 entries belonging to ``session_id``."""
        with self._lock:
            stale = [k for k in self._entries if k[0] == session_id]
            for k in stale:
                del self._entries[k]

    def clear(self) -> None:
        """Clear all entries (useful in test isolation)."""
        with self._lock:
            self._entries.clear()


class QueryEmbeddingCache:
    """Thread-safe LRU cache for query embedding vectors."""

    def __init__(self, max_size: int = 256) -> None:
        self._max_size = max(0, max_size)
        self._lock = Lock()
        self._entries: OrderedDict[str, list[float]] = OrderedDict()

    def get_or_embed(
        self, query: str, embed_fn: Callable[[str], list[float]]
    ) -> tuple[list[float], bool]:
        """Return ``(vector, cache_hit)``."""
        key = " ".join(query.strip().split())
        if self._max_size > 0:
            with self._lock:
                hit = self._entries.get(key)
                if hit is not None:
                    self._entries.move_to_end(key)
                    return list(hit), True
        vec = embed_fn(query)
        if self._max_size > 0:
            with self._lock:
                self._entries[key] = list(vec)
                self._entries.move_to_end(key)
                while len(self._entries) > self._max_size:
                    self._entries.popitem(last=False)
        return vec, False

    def clear(self) -> None:
        """Empty the LRU cache."""
        with self._lock:
            self._entries.clear()


def normalize_question_key(question: str) -> str:
    """Normalize whitespace and casing for exact-answer cache lookup."""
    return " ".join(question.strip().lower().split())


def fingerprint_session_docs(docs: Sequence[dict[str, Any]]) -> str:
    """Compute a deterministic fingerprint over active session document IDs and content hashes."""
    canonical = sorted(
        (
            str(d.get("doc_id", "")),
            str(d.get("content_hash") or ""),
            int(d.get("chunks", 0) or 0),
            str(d.get("uploaded_at", "")),
        )
        for d in docs
    )
    return hashlib.sha256(json.dumps(canonical).encode()).hexdigest()[:24]


def settings_cache_fingerprint(settings: Any) -> str:
    """Hash retrieval/generation Settings flags so config toggles invalidate stale answers."""
    fields = (
        bool(getattr(settings, "enable_contextual_prefix", True)),
        bool(getattr(settings, "enable_reranker", False)),
        bool(getattr(settings, "enable_parent_child", False)),
        bool(getattr(settings, "enable_query_decomposition", False)),
        bool(getattr(settings, "enable_mmr", False)),
        int(getattr(settings, "llm_thinking_budget", 0)),
        int(getattr(settings, "llm_max_output_tokens", 1024)),
        int(getattr(settings, "rewrite_max_words", 12)),
        str(getattr(settings, "llm_model_answer", "")),
        str(getattr(settings, "llm_model_fast", "")),
    )
    return hashlib.sha256(json.dumps(fields).encode()).hexdigest()[:16]


AnswerCacheKey = tuple[
    str,
    str,
    str,
    str,
    tuple[str, ...],
    str,
    str,
    str,
    str,
]


class ExactAnswerCache:
    """Thread-safe TTL cache for identical standalone answers."""

    def __init__(
        self,
        ttl_seconds: float = 300.0,
        max_entries: int = 256,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._ttl = max(0.0, ttl_seconds)
        self._max_entries = max(1, max_entries)
        self._clock = clock
        self._lock = Lock()
        self._entries: OrderedDict[AnswerCacheKey, tuple[float, Any]] = OrderedDict()

    @staticmethod
    def build_key(
        *,
        session_id: str,
        docs_fingerprint: str,
        question: str,
        workspace: str,
        doc_ids: Sequence[str] | None,
        model: str,
        prompt_version: str,
        mode: str = "auto",
        settings_fingerprint: str = "",
    ) -> AnswerCacheKey:
        """Build structured key scoped by session, doc IDs/hashes, model, prompt, and settings."""
        scope = tuple(sorted(doc_ids)) if doc_ids else ()
        return (
            session_id,
            docs_fingerprint,
            normalize_question_key(question),
            workspace,
            scope,
            model,
            prompt_version,
            mode,
            settings_fingerprint,
        )

    def get(self, key: AnswerCacheKey) -> Any | None:
        """Return cached value if present and within TTL, else None."""
        if self._ttl <= 0:
            return None
        now = self._clock()
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            expires_at, value = entry
            if now > expires_at:
                del self._entries[key]
                return None
            self._entries.move_to_end(key)
            return value

    def set(self, key: AnswerCacheKey, value: Any) -> None:
        """Cache ``value`` under ``key`` with configured TTL."""
        if self._ttl <= 0:
            return
        expires_at = self._clock() + self._ttl
        with self._lock:
            self._entries[key] = (expires_at, value)
            self._entries.move_to_end(key)
            while len(self._entries) > self._max_entries:
                self._entries.popitem(last=False)

    def clear(self) -> None:
        """Empty the answer cache."""
        with self._lock:
            self._entries.clear()
