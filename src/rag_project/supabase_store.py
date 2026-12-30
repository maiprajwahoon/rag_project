"""Supabase REST adapters for pgvector chunks, private PDF storage, and daily quotas."""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from typing import Any, NoReturn
from urllib.parse import quote

import httpx
from pydantic import SecretStr

from rag_project.cache import SessionBM25Cache
from rag_project.file_store import _validate_doc_id, _validate_session_id
from rag_project.ingestion.models import Chunk
from rag_project.quota import QuotaMetric, _seconds_until_utc_midnight

_METRIC_LABELS: dict[QuotaMetric, str] = {
    "questions": "question",
    "uploads": "upload",
    "ocr_pages": "OCR page",
}
logger = logging.getLogger(__name__)
_UPSERT_BATCH = 64


def _raise_supabase_error(op: str, exc: httpx.HTTPError) -> NoReturn:
    """Log non-secret HTTP status/reason and raise SupabaseStoreError."""
    if isinstance(exc, httpx.HTTPStatusError):
        detail = exc.response.text[:240].replace("\n", " ").strip()
        logger.error("Supabase %s HTTP %d: %s", op, exc.response.status_code, detail)
    else:
        logger.error("Supabase %s error: %s", op, type(exc).__name__)
    raise SupabaseStoreError(f"Supabase {op} error: {type(exc).__name__}") from exc


class SupabaseStoreError(Exception):
    """Raised when a Supabase REST or Storage API request fails."""


def _supabase_configured(settings: object) -> tuple[str, str, str] | None:
    url = str(getattr(settings, "supabase_url", "") or "").strip().rstrip("/")
    raw_key = getattr(settings, "supabase_service_role_key", None)
    key = (
        raw_key.get_secret_value()
        if isinstance(raw_key, SecretStr)
        else str(raw_key or "")
    ).strip()
    bucket = str(getattr(settings, "supabase_bucket", "user_files") or "user_files").strip()
    if url and key:
        return url, key, bucket
    return None


def _base_headers(api_key: str) -> dict[str, str]:
    headers = {"apikey": api_key}
    # Legacy JWT service_role keys require Bearer auth; opaque sb_secret_ keys
    # are rejected by PostgREST/Storage if placed in Authorization: Bearer.
    if not api_key.startswith("sb_"):
        headers["Authorization"] = f"Bearer {api_key}"
    return headers


def _vec_to_pgvector(vec: Sequence[float]) -> str:
    return "[" + ",".join(f"{float(v):.8f}" for v in vec) + "]"


def _parse_pgvector(raw: object) -> list[float]:
    if isinstance(raw, list):
        return [float(v) for v in raw]
    if isinstance(raw, str):
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [float(v) for v in parsed]
    return []


def _row_to_chunk(row: dict[str, Any]) -> Chunk:
    return Chunk(
        chunk_id=str(row["chunk_id"]),
        doc_id=str(row["doc_id"]) if row.get("doc_id") is not None else None,
        source_path=str(row.get("source_path") or row.get("filename") or ""),
        title=str(row.get("title") or ""),
        heading_path=str(row.get("heading_path") or ""),
        anchor=str(row["anchor"]) if row.get("anchor") is not None else None,
        chunk_index=int(row.get("chunk_index", 0)),
        token_count=int(row.get("token_count", 0)),
        text=str(row.get("text") or ""),
        page_number=int(row["page_number"]) if row.get("page_number") is not None else None,
        char_start=int(row["char_start"]) if row.get("char_start") is not None else None,
        char_end=int(row["char_end"]) if row.get("char_end") is not None else None,
    )


class SupabaseVectorStore:
    """UserDocStore implementation backed by Supabase Postgres + pgvector REST RPC."""

    def __init__(
        self,
        *,
        supabase_url: str,
        service_role_key: str,
        client: httpx.Client | None = None,
    ) -> None:
        self._base_url = supabase_url.rstrip("/")
        self._api_key = service_role_key.strip()
        self._client = client or httpx.Client(timeout=30.0)
        self._bm25_cache = SessionBM25Cache()

    def _rest(
        self,
        method: str,
        path: str,
        *,
        params: list[tuple[str, str]] | dict[str, str] | None = None,
        json_body: object | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> httpx.Response:
        headers = _base_headers(self._api_key)
        if json_body is not None:
            headers["Content-Type"] = "application/json"
        if extra_headers:
            headers.update(extra_headers)
        url = f"{self._base_url}/rest/v1/{path.lstrip('/')}"
        if isinstance(params, dict):
            query: httpx.QueryParams | None = httpx.QueryParams(params)
        elif params is not None:
            query = httpx.QueryParams(list(params))
        else:
            query = None
        try:
            resp = self._client.request(
                method, url, headers=headers, params=query, json=json_body
            )
            resp.raise_for_status()
            return resp
        except httpx.HTTPError as exc:
            _raise_supabase_error(f"REST {method} {path}", exc)

    def ensure_collection(self, vector_size: int = 384) -> None:
        """Verify the document_chunks table exists in Supabase Postgres."""
        _ = vector_size
        self._rest("GET", "document_chunks", params={"select": "chunk_id", "limit": "1"})

    def upsert_chunks(
        self,
        chunks: Sequence[Chunk],
        vectors: Sequence[list[float]],
        extra_payload: dict[str, object] | None = None,
    ) -> None:
        """Insert or update chunks and embeddings scoped to a session."""
        meta = extra_payload or {}
        session_id = str(meta.get("session_id") or "")
        doc_id = str(meta.get("doc_id") or "")
        filename = str(meta.get("filename") or "")
        uploaded_at = str(meta.get("uploaded_at") or "")
        raw_exp = meta.get("expires_at_ts")
        expires_at_ts = (
            int(raw_exp)
            if isinstance(raw_exp, int) and not isinstance(raw_exp, bool)
            else int(time.time()) + 24 * 3600
        )
        content_hash = (
            str(meta["content_hash"]) if meta.get("content_hash") is not None else None
        )

        rows: list[dict[str, Any]] = []
        for chunk, vec in zip(chunks, vectors, strict=True):
            rows.append(
                {
                    "chunk_id": chunk.chunk_id,
                    "session_id": session_id,
                    "doc_id": chunk.doc_id or doc_id,
                    "filename": filename or chunk.source_path,
                    "source_path": chunk.source_path,
                    "title": chunk.title,
                    "heading_path": chunk.heading_path,
                    "anchor": chunk.anchor,
                    "chunk_index": chunk.chunk_index,
                    "token_count": chunk.token_count,
                    "text": chunk.text,
                    "page_number": chunk.page_number,
                    "char_start": chunk.char_start,
                    "char_end": chunk.char_end,
                    "uploaded_at": uploaded_at,
                    "expires_at_ts": expires_at_ts,
                    "content_hash": content_hash,
                    "embedding": _vec_to_pgvector(vec),
                }
            )

        for start in range(0, len(rows), _UPSERT_BATCH):
            self._rest(
                "POST",
                "document_chunks",
                params={"on_conflict": "chunk_id"},
                json_body=rows[start : start + _UPSERT_BATCH],
                extra_headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
            )
        if session_id:
            self._bm25_cache.invalidate(session_id)

    def search(
        self,
        query_vector: list[float],
        k: int = 5,
        session_id: str | None = None,
        doc_ids: list[str] | None = None,
    ) -> list[tuple[Chunk, float]]:
        """Query top-k non-expired chunks strictly filtered by session_id."""
        if doc_ids is not None and not doc_ids:
            return []
        resp = self._rest(
            "POST",
            "rpc/match_document_chunks",
            json_body={
                "query_embedding": _vec_to_pgvector(query_vector),
                "p_session_id": session_id or "",
                "p_doc_ids": doc_ids,
                "match_count": max(1, k),
                "now_ts": int(time.time()),
            },
        )
        rows = resp.json()
        if not isinstance(rows, list):
            return []
        return [(_row_to_chunk(r), float(r.get("similarity", 0.0))) for r in rows]

    def list_documents(self, session_id: str) -> list[dict[str, Any]]:
        """List non-expired uploaded documents for ``session_id``."""
        now_ts = int(time.time())
        resp = self._rest(
            "GET",
            "document_chunks",
            params=[
                ("select", "doc_id,filename,uploaded_at,content_hash"),
                ("session_id", f"eq.{session_id}"),
                ("expires_at_ts", f"gte.{now_ts}"),
            ],
        )
        rows = resp.json()
        if not isinstance(rows, list):
            return []
        docs: dict[str, dict[str, Any]] = {}
        for r in rows:
            did = str(r.get("doc_id") or "")
            if not did:
                continue
            if did not in docs:
                raw_hash = r.get("content_hash")
                docs[did] = {
                    "doc_id": did,
                    "filename": str(r.get("filename") or ""),
                    "chunks": 0,
                    "uploaded_at": str(r.get("uploaded_at") or ""),
                    "content_hash": str(raw_hash) if raw_hash is not None else None,
                }
            docs[did]["chunks"] += 1
        return sorted(
            docs.values(),
            key=lambda d: (str(d["uploaded_at"]), str(d["filename"]), str(d["doc_id"])),
        )

    def delete_document(self, session_id: str, doc_id: str) -> None:
        """Delete all chunks for ``doc_id`` strictly within ``session_id``."""
        self._rest(
            "DELETE",
            "document_chunks",
            params=[("session_id", f"eq.{session_id}"), ("doc_id", f"eq.{doc_id}")],
        )
        self._bm25_cache.invalidate(session_id)

    def delete_session(self, session_id: str) -> None:
        """Delete all chunks belonging to ``session_id``."""
        self._rest(
            "DELETE",
            "document_chunks",
            params=[("session_id", f"eq.{session_id}")],
        )
        self._bm25_cache.invalidate(session_id)

    def _fetch_session_rows(
        self,
        session_id: str,
        doc_ids: list[str] | None,
        *,
        include_embedding: bool,
    ) -> list[dict[str, Any]]:
        if doc_ids is not None and not doc_ids:
            return []
        cols = (
            "chunk_id,doc_id,source_path,title,heading_path,anchor,chunk_index,"
            "token_count,text,page_number,char_start,char_end"
        )
        if include_embedding:
            cols += ",embedding"
        params: list[tuple[str, str]] = [
            ("select", cols),
            ("session_id", f"eq.{session_id}"),
            ("expires_at_ts", f"gte.{int(time.time())}"),
        ]
        if doc_ids is not None:
            joined = ",".join(doc_ids)
            params.append(("doc_id", f"in.({joined})"))
        resp = self._rest("GET", "document_chunks", params=params)
        rows = resp.json()
        return rows if isinstance(rows, list) else []

    def session_chunks(
        self,
        session_id: str,
        doc_ids: list[str] | None = None,
    ) -> list[Chunk]:
        """Return sorted non-expired chunks for a session."""
        rows = self._fetch_session_rows(
            session_id, doc_ids, include_embedding=False
        )
        chunks = [_row_to_chunk(r) for r in rows]
        chunks.sort(key=lambda c: (c.doc_id or "", c.chunk_index, c.chunk_id))
        return chunks

    def session_points(
        self,
        session_id: str,
        doc_ids: list[str] | None = None,
    ) -> list[tuple[Chunk, list[float]]]:
        """Return chunks paired with stored embedding vectors for Idea Galaxy."""
        rows = self._fetch_session_rows(session_id, doc_ids, include_embedding=True)
        points = [
            (_row_to_chunk(r), _parse_pgvector(r.get("embedding")))
            for r in rows
        ]
        points.sort(
            key=lambda p: (p[0].doc_id or "", p[0].chunk_index, p[0].chunk_id)
        )
        return points

    def delete_expired(self, now_ts: int | None = None) -> list[tuple[str, str]]:
        """Delete expired rows from document_chunks and return (session_id, doc_id)."""
        cutoff = int(time.time()) if now_ts is None else int(now_ts)
        resp = self._rest(
            "GET",
            "document_chunks",
            params=[
                ("select", "session_id,doc_id"),
                ("expires_at_ts", f"lt.{cutoff}"),
            ],
        )
        rows = resp.json()
        expired: set[tuple[str, str]] = set()
        if isinstance(rows, list):
            for row in rows:
                sid = str(row.get("session_id") or "")
                did = str(row.get("doc_id") or "")
                if sid and did:
                    expired.add((sid, did))
        self._rest(
            "DELETE",
            "document_chunks",
            params=[("expires_at_ts", f"lt.{cutoff}")],
        )
        for sid, _ in expired:
            self._bm25_cache.invalidate(sid)
        return sorted(expired)


class SupabaseFileStorage:
    """Private per-session PDF storage backed by Supabase Storage HTTP API."""

    def __init__(
        self,
        *,
        supabase_url: str,
        service_role_key: str,
        bucket: str = "user_files",
        client: httpx.Client | None = None,
    ) -> None:
        self._base_url = supabase_url.rstrip("/")
        self._api_key = service_role_key.strip()
        self._bucket = bucket.strip() or "user_files"
        self._client = client or httpx.Client(timeout=30.0)

    def _object_url(self, session_id: str, doc_id: str) -> str:
        sid = _validate_session_id(session_id)
        did = _validate_doc_id(doc_id)
        return (
            f"{self._base_url}/storage/v1/object/"
            f"{quote(self._bucket, safe='')}/{sid}/{did}.pdf"
        )

    def save_pdf(self, session_id: str, doc_id: str, data: bytes) -> str:
        """Upload PDF bytes to Supabase Storage under the session folder."""
        url = self._object_url(session_id, doc_id)
        headers = {
            **_base_headers(self._api_key),
            "Content-Type": "application/pdf",
            "x-upsert": "true",
        }
        try:
            resp = self._client.post(url, headers=headers, content=data)
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            raise SupabaseStoreError(f"Supabase upload failed: {exc}") from exc
        return url

    def get_pdf_bytes(self, session_id: str, doc_id: str) -> bytes | None:
        """Download raw PDF bytes if owned by ``session_id``."""
        try:
            url = self._object_url(session_id, doc_id)
        except ValueError:
            return None
        try:
            resp = self._client.get(url, headers=_base_headers(self._api_key))
            if resp.status_code in (400, 404):
                return None
            resp.raise_for_status()
            return resp.content
        except httpx.HTTPError as exc:
            raise SupabaseStoreError(f"Supabase file fetch failed: {exc}") from exc

    def has_pdf(self, session_id: str, doc_id: str) -> bool:
        """Return True if the session PDF exists in Supabase Storage."""
        try:
            sid = _validate_session_id(session_id)
            did = _validate_doc_id(doc_id)
        except ValueError:
            return False
        list_url = (
            f"{self._base_url}/storage/v1/object/list/{quote(self._bucket, safe='')}"
        )
        headers = {**_base_headers(self._api_key), "Content-Type": "application/json"}
        try:
            resp = self._client.post(
                list_url,
                headers=headers,
                json={"prefix": sid, "search": f"{did}.pdf", "limit": 10},
            )
            if resp.status_code in (400, 404):
                return False
            resp.raise_for_status()
            items = resp.json()
            return isinstance(items, list) and any(
                str(item.get("name") or "") == f"{did}.pdf" for item in items
            )
        except httpx.HTTPError:
            return False

    def delete_document(self, session_id: str, doc_id: str) -> None:
        """Delete one stored PDF scoped to ``session_id``."""
        try:
            sid = _validate_session_id(session_id)
            did = _validate_doc_id(doc_id)
        except ValueError:
            return
        self._delete_prefixes([f"{sid}/{did}.pdf"])

    def _delete_prefixes(self, prefixes: list[str]) -> None:
        if not prefixes:
            return
        url = f"{self._base_url}/storage/v1/object/{quote(self._bucket, safe='')}"
        headers = {**_base_headers(self._api_key), "Content-Type": "application/json"}
        try:
            resp = self._client.request("DELETE", url, headers=headers, json={"prefixes": prefixes})
            if resp.status_code not in (200, 204, 400, 404):
                resp.raise_for_status()
        except httpx.HTTPError as exc:
            raise SupabaseStoreError(f"Supabase file delete failed: {exc}") from exc

    def _list_folder(self, prefix: str) -> list[dict[str, Any]]:
        url = f"{self._base_url}/storage/v1/object/list/{quote(self._bucket, safe='')}"
        headers = {**_base_headers(self._api_key), "Content-Type": "application/json"}
        try:
            resp = self._client.post(
                url,
                headers=headers,
                json={"prefix": prefix, "limit": 1000},
            )
            if resp.status_code in (400, 404):
                return []
            resp.raise_for_status()
            data = resp.json()
            return data if isinstance(data, list) else []
        except httpx.HTTPError:
            return []

    def delete_session(self, session_id: str) -> None:
        """Delete every PDF object belonging to ``session_id``."""
        try:
            sid = _validate_session_id(session_id)
        except ValueError:
            return
        items = self._list_folder(sid)
        prefixes = [
            f"{sid}/{item['name']}"
            for item in items
            if isinstance(item, dict) and item.get("name")
        ]
        self._delete_prefixes(prefixes)

    def delete_expired(self, ttl_seconds: int, *, now: float | None = None) -> int:
        """Delete stored objects older than ``ttl_seconds``."""
        if ttl_seconds <= 0:
            return 0
        cutoff = (time.time() if now is None else float(now)) - ttl_seconds
        to_delete: list[str] = []
        for top in self._list_folder(""):
            if not isinstance(top, dict) or not top.get("name"):
                continue
            sid = str(top["name"])
            for obj in self._list_folder(sid):
                if not isinstance(obj, dict) or not obj.get("name"):
                    continue
                stamp = obj.get("updated_at") or obj.get("created_at")
                if not isinstance(stamp, str) or not stamp:
                    continue
                try:
                    ts = datetime.fromisoformat(stamp).timestamp()
                except ValueError:
                    continue
                if ts <= cutoff:
                    to_delete.append(f"{sid}/{obj['name']}")
        if to_delete:
            self._delete_prefixes(to_delete)
        return len(to_delete)


class SupabaseQuotaStore:
    """Persistent daily per-IP and global quotas stored atomically in Supabase Postgres."""

    def __init__(
        self,
        *,
        supabase_url: str,
        service_role_key: str,
        client: httpx.Client | None = None,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._base_url = supabase_url.rstrip("/")
        self._api_key = service_role_key.strip()
        self._client = client or httpx.Client(timeout=20.0)
        self._now_fn = now_fn or (lambda: datetime.now(UTC))

    def check_and_consume(
        self,
        client_ip: str,
        metric: QuotaMetric,
        *,
        per_ip_limit: int,
        global_limit: int,
        amount: int = 1,
    ) -> tuple[bool, str | None, int]:
        """Atomically check and increment daily counters via Supabase RPC."""
        if amount <= 0:
            return True, None, 0
        now = self._now_fn()
        now_utc = now.replace(tzinfo=UTC) if now.tzinfo is None else now.astimezone(UTC)
        today_key = now_utc.strftime("%Y-%m-%d")
        ip_key = client_ip.strip() or "unknown"
        url = f"{self._base_url}/rest/v1/rpc/consume_daily_quota"
        headers = {**_base_headers(self._api_key), "Content-Type": "application/json"}
        try:
            resp = self._client.post(
                url,
                headers=headers,
                json={
                    "p_day": today_key,
                    "p_ip": ip_key,
                    "p_metric": metric,
                    "p_amount": amount,
                    "p_per_ip_limit": per_ip_limit,
                    "p_global_limit": global_limit,
                },
            )
            resp.raise_for_status()
            rows = resp.json()
        except httpx.HTTPError as exc:
            raise SupabaseStoreError(f"Supabase quota RPC failed: {exc}") from exc

        row = rows[0] if isinstance(rows, list) and rows else {}
        allowed = bool(row.get("allowed", False))
        if allowed:
            return True, None, 0

        label = _METRIC_LABELS[metric]
        scope = str(row.get("scope") or "ip")
        retry_after = _seconds_until_utc_midnight(now_utc)
        if scope == "global":
            return (
                False,
                f"Global daily {label} limit ({global_limit}) reached. Try again tomorrow.",
                retry_after,
            )
        return (
            False,
            f"Daily {label} limit ({per_ip_limit}) reached for your IP address. Try again tomorrow.",
            retry_after,
        )
