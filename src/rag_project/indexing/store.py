"""Qdrant vector store wrapper for chunk upsert, search, session scoping, and export."""

from __future__ import annotations

import re
import time
import uuid
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from threading import Lock
from typing import Any, Protocol

from qdrant_client import QdrantClient
from qdrant_client.models import (
    Distance,
    FieldCondition,
    Filter,
    FilterSelector,
    MatchAny,
    MatchValue,
    PayloadSchemaType,
    PointStruct,
    Range,
    VectorParams,
)

from rag_project.cache import SessionBM25Cache
from rag_project.config import get_settings
from rag_project.ingestion.models import Chunk
from rag_project.retrieval.bm25 import BM25Index
from rag_project.retrieval.fusion import reciprocal_rank_fusion
from rag_project.retrieval.techniques import expand_parent_child, mmr_diversify
from rag_project.tracing import record_stage_meta, timed_stage

_QUESTION_SHORTHAND_RE = re.compile(r"\bq\.?\s*(\d+)\b", re.IGNORECASE)
_OVERVIEW_QUERY_RE = re.compile(
    r"\b(summar(?:y|ize|ise)|overview|what(?:'s| is) (?:this|the) "
    r"(?:doc|document|pdf|file|paper)|what does (?:this|it) say|"
    r"contents|topics|outline)\b",
    re.IGNORECASE,
)

_UPSERT_BATCH_SIZE = 256
_SCROLL_BATCH_SIZE = 256
_NAMESPACE_UUID = uuid.UUID(
    "6ba7b810-9dad-11d1-80b4-00c04fd430c8"
)  # uuid.NAMESPACE_URL


def _chunk_id_to_point_id(chunk_id: str) -> str:
    """Derive a deterministic UUID5 point ID from a chunk's string ID."""
    return str(uuid.uuid5(_NAMESPACE_UUID, chunk_id))


def _payload_to_chunk(payload: dict[str, Any]) -> Chunk:
    """Rebuild a Chunk from a stored Qdrant payload."""
    raw_doc_id = payload.get("doc_id")
    raw_page = payload.get("page_number")
    raw_start = payload.get("char_start")
    raw_end = payload.get("char_end")
    return Chunk(
        chunk_id=str(payload["chunk_id"]),
        source_path=str(payload["source_path"]),
        title=str(payload["title"]),
        heading_path=str(payload["heading_path"]),
        anchor=payload.get("anchor"),
        chunk_index=int(payload["chunk_index"]),
        text=str(payload["text"]),
        token_count=int(payload["token_count"]),
        doc_id=str(raw_doc_id) if raw_doc_id is not None else None,
        page_number=int(raw_page) if raw_page is not None else None,
        char_start=int(raw_start) if raw_start is not None else None,
        char_end=int(raw_end) if raw_end is not None else None,
    )


def _build_filter(
    session_id: str | None = None,
    doc_ids: list[str] | None = None,
) -> Filter | None:
    """Build a Qdrant payload filter for session_id and/or doc_ids, or None."""
    conditions: list[FieldCondition] = []
    if session_id is not None:
        conditions.append(
            FieldCondition(key="session_id", match=MatchValue(value=session_id))
        )
    if doc_ids is not None:
        conditions.append(
            FieldCondition(key="doc_id", match=MatchAny(any=doc_ids))
        )
    if not conditions:
        return None
    return Filter(must=list(conditions))


_CLIENT_POOL_LOCK = Lock()
_CLIENT_POOL: dict[tuple[str, str], QdrantClient] = {}


def _get_shared_qdrant_client(
    url: str, api_key: str, path: str = ""
) -> QdrantClient:
    """Reuse persistent QdrantClient instances per (url, api_key) or disk *path*."""
    clean_path = path.strip()
    if clean_path:
        key = ("path:" + clean_path, "")
        with _CLIENT_POOL_LOCK:
            client = _CLIENT_POOL.get(key)
            if client is None:
                client = QdrantClient(path=clean_path)
                _CLIENT_POOL[key] = client
            return client
    key = (url.rstrip("/"), api_key)
    with _CLIENT_POOL_LOCK:
        client = _CLIENT_POOL.get(key)
        if client is None:
            client = (
                QdrantClient(url=url, api_key=api_key, timeout=30)
                if api_key
                else QdrantClient(url=url, timeout=30)
            )
            _CLIENT_POOL[key] = client
        return client


class QdrantStore:
    """Wraps a Qdrant collection for chunk storage and retrieval.

    Args:
        collection_name: Name of the Qdrant collection to operate on.
            Defaults to ``"fastapi_docs"``.
    """

    def __init__(self, collection_name: str = "fastapi_docs") -> None:
        """Initialise the store with a pooled Qdrant client and collection name."""
        settings = get_settings()
        self._collection_name = collection_name
        self._bm25_cache = SessionBM25Cache()
        api_key = (
            settings.qdrant_api_key.get_secret_value()
            if settings.qdrant_api_key is not None
            else ""
        )
        self._client = _get_shared_qdrant_client(
            settings.qdrant_url, api_key, settings.qdrant_path
        )

    def _get_bm25_cache(self) -> SessionBM25Cache:
        cache = getattr(self, "_bm25_cache", None)
        if cache is None:
            cache = SessionBM25Cache()
            self._bm25_cache = cache
        return cache

    def ensure_collection(self, vector_size: int = 384) -> None:
        """Create the collection if missing and ensure keyword payload indexes."""
        existing = {c.name for c in self._client.get_collections().collections}
        if self._collection_name not in existing:
            self._client.create_collection(
                collection_name=self._collection_name,
                vectors_config=VectorParams(size=vector_size, distance=Distance.COSINE),
            )
        for field_name in ("session_id", "doc_id", "content_hash"):
            self._client.create_payload_index(
                collection_name=self._collection_name,
                field_name=field_name,
                field_schema=PayloadSchemaType.KEYWORD,
            )
        self._client.create_payload_index(
            collection_name=self._collection_name,
            field_name="expires_at_ts",
            field_schema=PayloadSchemaType.INTEGER,
        )

    def upsert_chunks(
        self,
        chunks: Sequence[Chunk],
        vectors: Sequence[list[float]],
        extra_payload: dict[str, object] | None = None,
    ) -> None:
        """Upsert chunks with their vectors; idempotent via UUID5 point IDs."""
        points: list[PointStruct] = []
        for chunk, vector in zip(chunks, vectors, strict=True):
            payload: dict[str, object] = {
                "chunk_id": chunk.chunk_id,
                "source_path": chunk.source_path,
                "title": chunk.title,
                "heading_path": chunk.heading_path,
                "anchor": chunk.anchor,
                "chunk_index": chunk.chunk_index,
                "token_count": chunk.token_count,
                "text": chunk.text,
            }
            if chunk.doc_id is not None:
                payload["doc_id"] = chunk.doc_id
            if chunk.page_number is not None:
                payload["page_number"] = chunk.page_number
            if chunk.char_start is not None:
                payload["char_start"] = chunk.char_start
            if chunk.char_end is not None:
                payload["char_end"] = chunk.char_end
            if extra_payload:
                payload.update(extra_payload)
            points.append(
                PointStruct(
                    id=_chunk_id_to_point_id(chunk.chunk_id),
                    vector=vector,
                    payload=payload,
                )
            )

        for start in range(0, len(points), _UPSERT_BATCH_SIZE):
            batch = points[start : start + _UPSERT_BATCH_SIZE]
            self._client.upsert(collection_name=self._collection_name, points=batch)

        if extra_payload and extra_payload.get("session_id"):
            self._get_bm25_cache().invalidate(str(extra_payload["session_id"]))

    @staticmethod
    def _is_expired_payload(payload: dict[str, Any], now_ts: int) -> bool:
        raw_exp = payload.get("expires_at_ts")
        if isinstance(raw_exp, int) and not isinstance(raw_exp, bool):
            return raw_exp < now_ts
        return False

    def search(
        self,
        query_vector: list[float],
        k: int = 5,
        session_id: str | None = None,
        doc_ids: list[str] | None = None,
    ) -> list[tuple[Chunk, float]]:
        """Return the k nearest chunks with cosine similarity scores."""
        if doc_ids is not None and not doc_ids:
            return []
        query_filter = _build_filter(session_id=session_id, doc_ids=doc_ids)
        with timed_stage("vector_search", {"k": k}) as rec_vec:
            results = self._client.query_points(
                collection_name=self._collection_name,
                query=query_vector,
                query_filter=query_filter,
                limit=k,
                with_payload=True,
            )
            rec_vec({"hits": len(results.points)})
        now_ts = int(time.time())
        return [
            (_payload_to_chunk(hit.payload or {}), hit.score)
            for hit in results.points
            if not self._is_expired_payload(hit.payload or {}, now_ts)
        ]

    def list_documents(self, session_id: str) -> list[dict[str, Any]]:
        """List unique uploaded documents belonging to ``session_id``."""
        if not self._client.collection_exists(self._collection_name):
            return []
        session_filter = Filter(
            must=[FieldCondition(key="session_id", match=MatchValue(value=session_id))]
        )
        now_ts = int(time.time())
        docs: dict[str, dict[str, Any]] = {}
        offset: Any = None
        while True:
            records, offset = self._client.scroll(
                collection_name=self._collection_name,
                scroll_filter=session_filter,
                limit=_SCROLL_BATCH_SIZE,
                offset=offset,
                with_payload=True,
                with_vectors=False,
            )
            for record in records:
                payload = record.payload or {}
                if self._is_expired_payload(payload, now_ts):
                    continue
                doc_id = str(payload.get("doc_id") or "")
                if not doc_id:
                    continue
                if doc_id not in docs:
                    raw_hash = payload.get("content_hash")
                    docs[doc_id] = {
                        "doc_id": doc_id,
                        "filename": str(
                            payload.get("filename") or payload.get("source_path") or ""
                        ),
                        "chunks": 0,
                        "uploaded_at": str(payload.get("uploaded_at") or ""),
                        "content_hash": str(raw_hash) if raw_hash is not None else None,
                    }
                docs[doc_id]["chunks"] += 1
            if offset is None:
                break
        return sorted(
            docs.values(),
            key=lambda d: (str(d["uploaded_at"]), str(d["filename"]), str(d["doc_id"])),
        )

    def delete_expired(self, now_ts: int | None = None) -> list[tuple[str, str]]:
        """Delete expired points (``expires_at_ts < now_ts``) and return (session_id, doc_id)."""
        if not self._client.collection_exists(self._collection_name):
            return []
        cutoff = int(time.time()) if now_ts is None else int(now_ts)
        expired_filter = Filter(
            must=[FieldCondition(key="expires_at_ts", range=Range(lt=cutoff))]
        )
        expired_docs: set[tuple[str, str]] = set()
        offset: Any = None
        while True:
            records, offset = self._client.scroll(
                collection_name=self._collection_name,
                scroll_filter=expired_filter,
                limit=_SCROLL_BATCH_SIZE,
                offset=offset,
                with_payload=True,
                with_vectors=False,
            )
            for record in records:
                payload = record.payload or {}
                sid = str(payload.get("session_id") or "")
                did = str(payload.get("doc_id") or "")
                if sid and did:
                    expired_docs.add((sid, did))
            if offset is None:
                break
        self._client.delete(
            collection_name=self._collection_name,
            points_selector=FilterSelector(filter=expired_filter),
        )
        cache = self._get_bm25_cache()
        for sid, _ in expired_docs:
            cache.invalidate(sid)
        return sorted(expired_docs)

    def delete_document(self, session_id: str, doc_id: str) -> None:
        """Delete all points for ``doc_id`` scoped strictly to ``session_id``."""
        if not self._client.collection_exists(self._collection_name):
            return
        self._client.delete(
            collection_name=self._collection_name,
            points_selector=FilterSelector(
                filter=Filter(
                    must=[
                        FieldCondition(
                            key="session_id", match=MatchValue(value=session_id)
                        ),
                        FieldCondition(key="doc_id", match=MatchValue(value=doc_id)),
                    ]
                )
            ),
        )
        self._get_bm25_cache().invalidate(session_id)

    def delete_session(self, session_id: str) -> None:
        """Delete all points belonging to ``session_id``."""
        if not self._client.collection_exists(self._collection_name):
            return
        self._client.delete(
            collection_name=self._collection_name,
            points_selector=FilterSelector(
                filter=Filter(
                    must=[
                        FieldCondition(
                            key="session_id", match=MatchValue(value=session_id)
                        )
                    ]
                )
            ),
        )
        self._get_bm25_cache().invalidate(session_id)

    def all_chunks(self) -> list[Chunk]:
        """Load every stored chunk, sorted by chunk_id for determinism."""
        if not self._client.collection_exists(self._collection_name):
            return []
        chunks: list[Chunk] = []
        offset: Any = None
        while True:
            records, offset = self._client.scroll(
                collection_name=self._collection_name,
                limit=_SCROLL_BATCH_SIZE,
                offset=offset,
                with_payload=True,
                with_vectors=False,
            )
            chunks.extend(_payload_to_chunk(r.payload or {}) for r in records)
            if offset is None:
                break
        chunks.sort(key=lambda c: c.chunk_id)
        return chunks

    def session_chunks(
        self,
        session_id: str,
        doc_ids: list[str] | None = None,
    ) -> list[Chunk]:
        """Load all chunks for a session (and optional doc_ids) sorted deterministically."""
        if doc_ids is not None and not doc_ids:
            return []
        if not self._client.collection_exists(self._collection_name):
            return []
        scroll_filter = _build_filter(session_id=session_id, doc_ids=doc_ids)
        chunks: list[Chunk] = []
        offset: Any = None
        while True:
            records, offset = self._client.scroll(
                collection_name=self._collection_name,
                scroll_filter=scroll_filter,
                limit=_SCROLL_BATCH_SIZE,
                offset=offset,
                with_payload=True,
                with_vectors=False,
            )
            chunks.extend(_payload_to_chunk(r.payload or {}) for r in records)
            if offset is None:
                break
        chunks.sort(key=lambda c: (c.doc_id or "", c.chunk_index, c.chunk_id))
        return chunks

    def session_points(
        self,
        session_id: str,
        doc_ids: list[str] | None = None,
    ) -> list[tuple[Chunk, list[float]]]:
        """Load chunks together with their stored vectors for Idea Galaxy projection."""
        if doc_ids is not None and not doc_ids:
            return []
        if not self._client.collection_exists(self._collection_name):
            return []
        scroll_filter = _build_filter(session_id=session_id, doc_ids=doc_ids)
        points: list[tuple[Chunk, list[float]]] = []
        offset: Any = None
        while True:
            records, offset = self._client.scroll(
                collection_name=self._collection_name,
                scroll_filter=scroll_filter,
                limit=_SCROLL_BATCH_SIZE,
                offset=offset,
                with_payload=True,
                with_vectors=True,
            )
            for rec in records:
                vec = rec.vector
                if not isinstance(vec, list):
                    continue
                points.append(
                    (
                        _payload_to_chunk(rec.payload or {}),
                        [float(v) for v in vec if isinstance(v, int | float)],
                    )
                )
            if offset is None:
                break
        points.sort(
            key=lambda pair: (pair[0].doc_id or "", pair[0].chunk_index, pair[0].chunk_id)
        )
        return points


class _ScopedStore(Protocol):
    """Minimal store interface required by ScopedSearcher."""

    def search(
        self,
        query_vector: list[float],
        k: int = 5,
        session_id: str | None = None,
        doc_ids: list[str] | None = None,
    ) -> list[tuple[Chunk, float]]:
        """Search chunks filtered by session and optional doc IDs."""
        ...


def _expand_query_for_bm25(query: str) -> str:
    """Expand shorthand like 'q1' into 'q1 1 question 1' for exact keyword matching."""
    return _QUESTION_SHORTHAND_RE.sub(
        lambda m: f"q{m.group(1)} {m.group(1)} question {m.group(1)}", query
    )


class _ScopedReranker(Protocol):
    """Minimal reranker interface required by ScopedSearcher."""

    def rerank(
        self, query: str, chunks: Sequence[Chunk], top_k: int = 5
    ) -> list[tuple[Chunk, float]]:
        """Rerank candidate chunks for a query."""
        ...


class ScopedSearcher:
    """ChunkSearcher adapter that scopes searches to a session and optional doc IDs."""

    def __init__(
        self,
        store: _ScopedStore,
        session_id: str,
        doc_ids: list[str] | None = None,
        query_text: str | None = None,
        bm25_cache: SessionBM25Cache | None = None,
        *,
        reranker: _ScopedReranker | None = None,
        enable_mmr: bool = False,
        enable_parent_child: bool = False,
        contextual_prefix: bool | None = None,
    ) -> None:
        self._store = store
        self._session_id = session_id
        self._doc_ids = doc_ids
        self._query_text = query_text
        self._bm25_cache: SessionBM25Cache | None = (
            bm25_cache or getattr(store, "_bm25_cache", None)
        )
        self._reranker = reranker
        self._enable_mmr = enable_mmr
        self._enable_parent_child = enable_parent_child
        self._contextual_prefix = contextual_prefix
        self.last_trace: dict[str, Any] | None = None

    @staticmethod
    def _trace_candidate(
        chunk: Chunk, score: float, score_label: str
    ) -> dict[str, Any]:
        return {
            "chunk_id": chunk.chunk_id,
            "filename": chunk.source_path,
            "page_number": chunk.page_number,
            "heading_path": chunk.heading_path,
            "score": round(float(score), 4),
            "score_label": score_label,
        }

    def search(
        self, query_vector: list[float], k: int, /
    ) -> list[tuple[Chunk, float]]:
        """Return the top-k chunks matching the scoped session and document filter."""
        if not self._query_text:
            hits = self._store.search(
                query_vector,
                k,
                session_id=self._session_id,
                doc_ids=self._doc_ids,
            )
            self.last_trace = {
                "stages": [
                    {
                        "id": "candidates",
                        "label": "Searching your documents",
                        "detail": f"Found {len(hits)} matching chunk{'s' if len(hits) != 1 else ''} by meaning",
                        "candidates": [
                            self._trace_candidate(c, s, "vector") for c, s in hits
                        ],
                    }
                ],
                "sent_chunk_ids": [c.chunk_id for c, _ in hits],
            }
            return hits

        candidate_k = max(k * 6, 60)
        use_ctx = (
            get_settings().enable_contextual_prefix
            if self._contextual_prefix is None
            else self._contextual_prefix
        )
        session_chunks_fn = getattr(self._store, "session_chunks", None)
        if not callable(session_chunks_fn):
            raw_hits = self._store.search(
                query_vector,
                candidate_k,
                session_id=self._session_id,
                doc_ids=self._doc_ids,
            )
            kept = raw_hits[:k]
            self.last_trace = {
                "stages": [
                    {
                        "id": "candidates",
                        "label": "Searching candidate passages",
                        "detail": f"Scored {len(raw_hits)} candidate chunk{'s' if len(raw_hits) != 1 else ''} by meaning",
                        "candidates": [
                            self._trace_candidate(c, s, "vector") for c, s in raw_hits
                        ],
                    },
                    {
                        "id": "context",
                        "label": "Choosing top passages for the answer",
                        "detail": f"Kept top {len(kept)} passage{'s' if len(kept) != 1 else ''}",
                        "candidates": [
                            self._trace_candidate(c, s, "vector") for c, s in kept
                        ],
                    },
                ],
                "sent_chunk_ids": [c.chunk_id for c, _ in kept],
            }
            return kept

        ctx_vec = copy_context()
        ctx_bm25 = copy_context()

        def _run_vector() -> list[tuple[Chunk, float]]:
            return self._store.search(
                query_vector,
                candidate_k,
                session_id=self._session_id,
                doc_ids=self._doc_ids,
            )

        def _run_bm25() -> tuple[list[Chunk], dict[str, Chunk], list[tuple[Chunk, float]]]:
            expanded = _expand_query_for_bm25(self._query_text or "")
            cached = (
                self._bm25_cache.get(self._session_id, self._doc_ids)
                if self._bm25_cache is not None
                else None
            )
            if cached is not None:
                chunks, bm25_index, cached_by_id = cached
                record_stage_meta("bm25_cache_hit", True)
                with timed_stage("bm25_search", {"chunks": len(chunks), "cache_hit": True}) as rec_bm25:
                    kw_hits = bm25_index.search(expanded, k=candidate_k)
                    rec_bm25({"hits": len(kw_hits), "cache_hit": True})
                return chunks, cached_by_id, kw_hits

            record_stage_meta("bm25_cache_hit", False)
            chunks = list(session_chunks_fn(self._session_id, self._doc_ids))
            if not chunks:
                return [], {}, []
            with timed_stage("bm25_search", {"chunks": len(chunks), "cache_hit": False}) as rec_bm25:
                bm25_index = BM25Index(chunks, use_contextual_prefix=use_ctx)
                if self._bm25_cache is not None:
                    self._bm25_cache.set(
                        self._session_id, self._doc_ids, chunks, bm25_index
                    )
                kw_hits = bm25_index.search(expanded, k=candidate_k)
                rec_bm25({"hits": len(kw_hits), "cache_hit": False})
            return chunks, {c.chunk_id: c for c in chunks}, kw_hits

        with ThreadPoolExecutor(max_workers=2) as pool:
            fut_vec = pool.submit(ctx_vec.run, _run_vector)
            fut_bm25 = pool.submit(ctx_bm25.run, _run_bm25)
            vector_hits = fut_vec.result()
            all_chunks, by_id, keyword_hits = fut_bm25.result()

        if not all_chunks:
            kept = vector_hits[:k]
            self.last_trace = {
                "stages": [
                    {
                        "id": "candidates",
                        "label": "Searching candidate passages",
                        "detail": f"Scored {len(vector_hits)} candidate chunk{'s' if len(vector_hits) != 1 else ''}",
                        "candidates": [
                            self._trace_candidate(c, s, "vector")
                            for c, s in vector_hits
                        ],
                    },
                    {
                        "id": "context",
                        "label": "Choosing top passages for the answer",
                        "detail": f"Kept {len(kept)} passage{'s' if len(kept) != 1 else ''}",
                        "candidates": [
                            self._trace_candidate(c, s, "vector") for c, s in kept
                        ],
                    },
                ],
                "sent_chunk_ids": [c.chunk_id for c, _ in kept],
            }
            return kept

        stages: list[dict[str, Any]] = []
        seen_cand_ids: set[str] = set()
        candidate_entries: list[dict[str, Any]] = []
        for c, s in vector_hits:
            if c.chunk_id not in seen_cand_ids:
                seen_cand_ids.add(c.chunk_id)
                candidate_entries.append(self._trace_candidate(c, s, "meaning"))
        for c, s in keyword_hits:
            if c.chunk_id not in seen_cand_ids:
                seen_cand_ids.add(c.chunk_id)
                candidate_entries.append(self._trace_candidate(c, s, "keyword"))
        stages.append(
            {
                "id": "candidates",
                "label": "Searching meaning & keywords",
                "detail": (
                    f"{len(vector_hits)} meaning match{'es' if len(vector_hits) != 1 else ''} + "
                    f"{len(keyword_hits)} keyword match{'es' if len(keyword_hits) != 1 else ''} "
                    f"({len(candidate_entries)} unique)"
                ),
                "candidates": candidate_entries,
            }
        )

        with timed_stage("fusion") as rec_fuse:
            fused_ids = reciprocal_rank_fusion(
                [
                    [c.chunk_id for c, _ in vector_hits],
                    [c.chunk_id for c, _ in keyword_hits],
                ]
            )
            rec_fuse({"fused": len(fused_ids)})
        merged: list[tuple[Chunk, float]] = [
            (by_id[cid], score) for cid, score in fused_ids if cid in by_id
        ]

        overview_boosted = False
        if _OVERVIEW_QUERY_RE.search(self._query_text):
            overview_boosted = True
            intro_chunks = [c for c in all_chunks if c.chunk_index <= 1]
            seen = {c.chunk_id for c in intro_chunks}
            prioritized: list[tuple[Chunk, float]] = [(c, 1.0) for c in intro_chunks[:4]]
            for chunk, score in merged:
                if chunk.chunk_id not in seen:
                    prioritized.append((chunk, score))
                    seen.add(chunk.chunk_id)
            merged = prioritized

        stages.append(
            {
                "id": "fusion",
                "label": "Combining meaning & keyword ranks",
                "detail": (
                    f"Merged into {len(merged)} ranked candidate{'s' if len(merged) != 1 else ''}"
                    + (" (including opening overview sections)" if overview_boosted else "")
                ),
                "candidates": [
                    self._trace_candidate(c, s, "combined")
                    for c, s in merged[: max(k * 2, 20)]
                ],
            }
        )

        score_label = "combined"
        if self._reranker is not None:
            rerank_k = candidate_k if self._enable_mmr else k
            with timed_stage("rerank", {"candidates": min(len(merged), candidate_k)}):
                merged = self._reranker.rerank(
                    self._query_text,
                    [c for c, _ in merged[:candidate_k]],
                    rerank_k,
                )
            score_label = "rerank"
            stages.append(
                {
                    "id": "rerank",
                    "label": "Re-scoring best matches closely",
                    "detail": f"Re-ranked top {len(merged)} passage{'s' if len(merged) != 1 else ''} against the question",
                    "candidates": [
                        self._trace_candidate(c, s, "rerank") for c, s in merged
                    ],
                }
            )

        if self._enable_mmr:
            merged = mmr_diversify(merged, k=k)

        if self._enable_parent_child:
            merged = expand_parent_child(merged, all_chunks, k=k)

        kept = merged[:k]
        stages.append(
            {
                "id": "context",
                "label": "Sending top passages to the answer model",
                "detail": f"Selected {len(kept)} of {len(candidate_entries)} candidate{'s' if len(candidate_entries) != 1 else ''}",
                "candidates": [
                    self._trace_candidate(c, s, score_label) for c, s in kept
                ],
            }
        )
        self.last_trace = {
            "stages": stages,
            "sent_chunk_ids": [c.chunk_id for c, _ in kept],
        }
        return kept
