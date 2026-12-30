"""Session-scoped private storage for uploaded PDF (and converted DOCX->PDF) binaries."""

from __future__ import annotations

import hashlib
import hmac
import re
import shutil
import time
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol
from urllib.parse import quote, urlencode, urlparse
from uuid import UUID

import httpx
from pydantic import SecretStr

_DOC_ID_RE = re.compile(r"^[0-9a-f]{16,64}$", re.IGNORECASE)


def _validate_session_id(session_id: str) -> str:
    return str(UUID(session_id))


def _validate_doc_id(doc_id: str) -> str:
    if not _DOC_ID_RE.match(doc_id):
        raise ValueError(f"Invalid doc_id: {doc_id!r}")
    return doc_id.lower()


class FileStorage(Protocol):
    """Protocol implemented by persistent-disk and S3-compatible file stores."""

    def save_pdf(self, session_id: str, doc_id: str, data: bytes) -> object:
        """Persist raw PDF bytes under the session's private namespace."""
        ...

    def get_pdf_bytes(self, session_id: str, doc_id: str) -> bytes | None:
        """Return raw PDF bytes for ``doc_id`` if owned by ``session_id``."""
        ...

    def has_pdf(self, session_id: str, doc_id: str) -> bool:
        """Return True when the original PDF exists for ``session_id``/``doc_id``."""
        ...

    def delete_document(self, session_id: str, doc_id: str) -> None:
        """Delete the stored PDF for ``doc_id`` if owned by ``session_id``."""
        ...

    def delete_session(self, session_id: str) -> None:
        """Delete every stored file belonging to ``session_id``."""
        ...

    def delete_expired(self, ttl_seconds: int, *, now: float | None = None) -> int:
        """Delete files older than ``ttl_seconds`` and return deleted count."""
        ...


class SessionFileStore:
    """Stores original uploaded PDF files strictly isolated by session UUID on disk."""

    def __init__(self, root: Path) -> None:
        self._root = root.resolve()

    def _pdf_path(self, session_id: str, doc_id: str) -> Path:
        sid = _validate_session_id(session_id)
        did = _validate_doc_id(doc_id)
        session_dir = (self._root / sid).resolve()
        candidate = (session_dir / f"{did}.pdf").resolve()
        if session_dir.parent != self._root or candidate.parent != session_dir:
            raise ValueError("Resolved path escapes session storage root.")
        return candidate

    def save_pdf(self, session_id: str, doc_id: str, data: bytes) -> Path:
        """Persist raw PDF bytes under the session's private folder."""
        target = self._pdf_path(session_id, doc_id)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return target

    def get_pdf_path(self, session_id: str, doc_id: str) -> Path | None:
        """Return the owner session's PDF file path if it exists, else None."""
        try:
            target = self._pdf_path(session_id, doc_id)
        except ValueError:
            return None
        return target if target.is_file() else None

    def get_pdf_bytes(self, session_id: str, doc_id: str) -> bytes | None:
        """Read and return the owner session's PDF bytes if present."""
        path = self.get_pdf_path(session_id, doc_id)
        return path.read_bytes() if path is not None else None

    def has_pdf(self, session_id: str, doc_id: str) -> bool:
        """Return True if the owner session has a stored PDF on disk."""
        return self.get_pdf_path(session_id, doc_id) is not None

    def delete_document(self, session_id: str, doc_id: str) -> None:
        """Delete the stored PDF for ``doc_id`` if owned by ``session_id``."""
        try:
            target = self._pdf_path(session_id, doc_id)
        except ValueError:
            return
        if target.is_file():
            target.unlink(missing_ok=True)

    def delete_session(self, session_id: str) -> None:
        """Delete every stored file for ``session_id``."""
        try:
            sid = _validate_session_id(session_id)
        except ValueError:
            return
        session_dir = (self._root / sid).resolve()
        if session_dir.parent == self._root and session_dir.is_dir():
            shutil.rmtree(session_dir, ignore_errors=True)

    def delete_expired(self, ttl_seconds: int, *, now: float | None = None) -> int:
        """Delete stored PDFs whose modification time exceeds ``ttl_seconds``."""
        if ttl_seconds <= 0 or not self._root.is_dir():
            return 0
        cutoff = (time.time() if now is None else float(now)) - ttl_seconds
        removed = 0
        for session_dir in list(self._root.iterdir()):
            if not session_dir.is_dir():
                continue
            try:
                _validate_session_id(session_dir.name)
            except ValueError:
                continue
            for pdf_file in list(session_dir.glob("*.pdf")):
                try:
                    if pdf_file.stat().st_mtime <= cutoff:
                        pdf_file.unlink(missing_ok=True)
                        removed += 1
                except OSError:
                    continue
            try:
                if not any(session_dir.iterdir()):
                    session_dir.rmdir()
            except OSError:
                continue
        return removed


def _hmac_sha256(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


class S3SessionFileStore:
    """S3-compatible (Cloudflare R2 / AWS S3 / MinIO) session-scoped PDF store."""

    def __init__(
        self,
        *,
        bucket: str,
        endpoint_url: str,
        access_key_id: str,
        secret_access_key: str,
        region: str = "auto",
        prefix: str = "user_files",
        client: httpx.Client | None = None,
    ) -> None:
        self._bucket = bucket.strip()
        self._endpoint = endpoint_url.strip().rstrip("/")
        self._access_key_id = access_key_id.strip()
        self._secret_access_key = secret_access_key.strip()
        self._region = region.strip() or "auto"
        self._prefix = prefix.strip().strip("/")
        self._client = client or httpx.Client(timeout=30.0)

    def _object_key(self, session_id: str, doc_id: str) -> str:
        sid = _validate_session_id(session_id)
        did = _validate_doc_id(doc_id)
        return f"{self._prefix}/{sid}/{did}.pdf" if self._prefix else f"{sid}/{did}.pdf"

    def _sign_headers(
        self,
        method: str,
        path: str,
        query_params: dict[str, str] | None = None,
        payload: bytes = b"",
        content_type: str | None = None,
    ) -> tuple[str, dict[str, str]]:
        parsed = urlparse(self._endpoint)
        host = parsed.netloc
        base_path = parsed.path.rstrip("/")
        full_path = f"{base_path}/{path.lstrip('/')}"
        encoded_path = "/".join(quote(seg, safe="~._-") for seg in full_path.split("/"))
        sorted_q = sorted((query_params or {}).items())
        canonical_query = urlencode(sorted_q, quote_via=quote)
        url = f"{parsed.scheme}://{host}{encoded_path}"
        if canonical_query:
            url = f"{url}?{canonical_query}"

        now = datetime.now(UTC)
        amz_date = now.strftime("%Y%m%dT%H%M%SZ")
        date_stamp = now.strftime("%Y%m%d")
        payload_hash = hashlib.sha256(payload).hexdigest()

        headers_lower: dict[str, str] = {
            "host": host,
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
        }
        if content_type:
            headers_lower["content-type"] = content_type

        signed_keys = sorted(headers_lower.keys())
        canonical_headers = "".join(f"{k}:{headers_lower[k]}\n" for k in signed_keys)
        signed_headers = ";".join(signed_keys)
        canonical_request = (
            f"{method}\n{encoded_path}\n{canonical_query}\n"
            f"{canonical_headers}\n{signed_headers}\n{payload_hash}"
        )
        scope = f"{date_stamp}/{self._region}/s3/aws4_request"
        string_hash = hashlib.sha256(canonical_request.encode("utf-8")).hexdigest()
        string_to_sign = f"AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{string_hash}"
        k_date = _hmac_sha256(("AWS4" + self._secret_access_key).encode("utf-8"), date_stamp)
        k_region = _hmac_sha256(k_date, self._region)
        k_service = _hmac_sha256(k_region, "s3")
        k_signing = _hmac_sha256(k_service, "aws4_request")
        signature = hmac.new(
            k_signing, string_to_sign.encode("utf-8"), hashlib.sha256
        ).hexdigest()

        headers_out = {
            "x-amz-date": amz_date,
            "x-amz-content-sha256": payload_hash,
            "Authorization": (
                f"AWS4-HMAC-SHA256 Credential={self._access_key_id}/{scope}, "
                f"SignedHeaders={signed_headers}, Signature={signature}"
            ),
        }
        if content_type:
            headers_out["Content-Type"] = content_type
        return url, headers_out

    def _request(
        self,
        method: str,
        object_path: str,
        *,
        query_params: dict[str, str] | None = None,
        payload: bytes = b"",
        content_type: str | None = None,
    ) -> httpx.Response:
        url, headers = self._sign_headers(
            method,
            f"{self._bucket}/{object_path.lstrip('/')}" if object_path else self._bucket,
            query_params=query_params,
            payload=payload,
            content_type=content_type,
        )
        return self._client.request(method, url, headers=headers, content=payload or None)

    def save_pdf(self, session_id: str, doc_id: str, data: bytes) -> str:
        """Upload raw PDF bytes to the S3-compatible bucket."""
        key = self._object_key(session_id, doc_id)
        resp = self._request("PUT", key, payload=data, content_type="application/pdf")
        resp.raise_for_status()
        return key

    def get_pdf_bytes(self, session_id: str, doc_id: str) -> bytes | None:
        """Fetch raw PDF bytes from the bucket, or None if missing."""
        try:
            key = self._object_key(session_id, doc_id)
        except ValueError:
            return None
        resp = self._request("GET", key)
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        return resp.content

    def has_pdf(self, session_id: str, doc_id: str) -> bool:
        """Return True if the object exists in S3-compatible storage."""
        try:
            key = self._object_key(session_id, doc_id)
        except ValueError:
            return False
        resp = self._request("HEAD", key)
        if resp.status_code == 404:
            return False
        resp.raise_for_status()
        return True

    def delete_document(self, session_id: str, doc_id: str) -> None:
        """Delete the stored PDF object for ``doc_id`` scoped to ``session_id``."""
        try:
            key = self._object_key(session_id, doc_id)
        except ValueError:
            return
        resp = self._request("DELETE", key)
        if resp.status_code not in (200, 204, 404):
            resp.raise_for_status()

    def _list_keys(self, prefix: str) -> list[tuple[str, float]]:
        keys: list[tuple[str, float]] = []
        continuation: str | None = None
        while True:
            params: dict[str, str] = {"list-type": "2", "prefix": prefix}
            if continuation:
                params["continuation-token"] = continuation
            resp = self._request("GET", "", query_params=params)
            resp.raise_for_status()
            root = ET.fromstring(resp.text)
            for elem in root.iter():
                if elem.tag.endswith("Contents"):
                    obj_key = ""
                    mtime = 0.0
                    for child in elem:
                        if child.tag.endswith("Key") and child.text:
                            obj_key = child.text
                        elif child.tag.endswith("LastModified") and child.text:
                            parsed = datetime.fromisoformat(child.text)
                            mtime = parsed.timestamp()
                    if obj_key:
                        keys.append((obj_key, mtime))
            next_token = ""
            truncated = False
            for elem in root.iter():
                if elem.tag.endswith("IsTruncated") and elem.text == "true":
                    truncated = True
                elif elem.tag.endswith("NextContinuationToken") and elem.text:
                    next_token = elem.text
            if not truncated or not next_token:
                break
            continuation = next_token
        return keys

    def delete_session(self, session_id: str) -> None:
        """Delete all PDF objects under ``session_id``."""
        try:
            sid = _validate_session_id(session_id)
        except ValueError:
            return
        prefix = f"{self._prefix}/{sid}/" if self._prefix else f"{sid}/"
        for key, _ in self._list_keys(prefix):
            resp = self._request("DELETE", key)
            if resp.status_code not in (200, 204, 404):
                resp.raise_for_status()

    def delete_expired(self, ttl_seconds: int, *, now: float | None = None) -> int:
        """Delete S3 objects whose LastModified timestamp exceeds ``ttl_seconds``."""
        if ttl_seconds <= 0:
            return 0
        cutoff = (time.time() if now is None else float(now)) - ttl_seconds
        prefix = f"{self._prefix}/" if self._prefix else ""
        removed = 0
        for key, mtime in self._list_keys(prefix):
            if mtime and mtime <= cutoff:
                resp = self._request("DELETE", key)
                if resp.status_code in (200, 204):
                    removed += 1
        return removed


def build_file_store(settings: object) -> FileStorage:
    """Select Supabase Storage, S3-compatible object storage, or persistent disk."""
    supa_url = str(getattr(settings, "supabase_url", "") or "").strip()
    supa_raw = getattr(settings, "supabase_service_role_key", None)
    supa_key = (
        supa_raw.get_secret_value()
        if isinstance(supa_raw, SecretStr)
        else str(supa_raw or "")
    ).strip()
    if supa_url and supa_key:
        from rag_project.supabase_store import SupabaseFileStorage

        return SupabaseFileStorage(
            supabase_url=supa_url,
            service_role_key=supa_key,
            bucket=str(getattr(settings, "supabase_bucket", "user_files") or "user_files"),
        )

    bucket = str(getattr(settings, "s3_bucket", "") or "").strip()
    endpoint = str(getattr(settings, "s3_endpoint_url", "") or "").strip()
    if bucket and endpoint:
        ak = getattr(settings, "s3_access_key_id", None)
        sk = getattr(settings, "s3_secret_access_key", None)
        ak_val = ak.get_secret_value() if isinstance(ak, SecretStr) else str(ak or "")
        sk_val = sk.get_secret_value() if isinstance(sk, SecretStr) else str(sk or "")
        if ak_val and sk_val:
            return S3SessionFileStore(
                bucket=bucket,
                endpoint_url=endpoint,
                access_key_id=ak_val,
                secret_access_key=sk_val,
                region=str(getattr(settings, "s3_region", "auto") or "auto"),
                prefix=str(getattr(settings, "s3_prefix", "user_files") or "user_files"),
            )
    files_dir = str(getattr(settings, "user_files_dir", "data/user_files"))
    return SessionFileStore(Path(files_dir))
