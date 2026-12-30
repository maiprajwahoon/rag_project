"""Tests for public deployment safety: Qdrant indexes, persistence, TTL expiry, and quotas."""

from __future__ import annotations

import json
import os
import uuid
import xml.etree.ElementTree as ET
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient
from qdrant_client import QdrantClient

from rag_project import config as config_module
from rag_project.api import app
from rag_project.file_store import S3SessionFileStore, SessionFileStore
from rag_project.generation.generator import UPLOADS_REFUSAL_TEXT, Generator
from rag_project.generation.prompts import load_prompt
from rag_project.indexing.embedder import GeminiEmbedder
from rag_project.indexing.store import QdrantStore
from rag_project.ingestion.models import Chunk
from rag_project.quota import PersistentDailyQuotaStore
from rag_project.supabase_store import (
    SupabaseFileStorage,
    SupabaseQuotaStore,
    SupabaseVectorStore,
    _base_headers,
)
from rag_project.user_docs import (
    SessionRateLimiter,
    UserDocsRuntime,
    get_quota_store,
    get_rate_limiter,
    get_user_docs_runtime,
    purge_expired_uploads,
)


class _DeterministicEmbedder:
    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]

    def embed_query(self, text: str) -> list[float]:
        return [1.0, 0.0, 0.0, 0.0]


class _CitingFakeLLM:
    def __init__(self, chunk_id_hint: str = "", ocr_text: str = "Scanned OCR line") -> None:
        self.model = "gemini-fake"
        self.ocr_calls = 0
        self.ocr_text = ocr_text
        self.chunk_id_hint = chunk_id_hint

    def complete(self, _system: str, user: str) -> str:
        if self.chunk_id_hint:
            cid = self.chunk_id_hint
        else:
            # Extract the first chunk id present in the formatted context.
            import re

            m = re.search(r"([0-9a-f]{32}::\d{4})", user)
            cid = m.group(1) if m else "missing"
        return json.dumps(
            {
                "answer": f"Grounded answer [{cid}].",
                "citations": [cid] if cid != "missing" else [],
                "refused": cid == "missing",
                "refusal_reason": "insufficient_evidence" if cid == "missing" else None,
            }
        )

    def complete_with_image(
        self, _prompt: str, _image_bytes: bytes, mime_type: str = "image/png"
    ) -> str:
        self.ocr_calls += 1
        return self.ocr_text


def _make_scanned_pdf_bytes(pages: int = 1) -> bytes:
    """Create a valid PDF with drawn visual content and no text (needs Vision OCR)."""
    doc = pymupdf.open()
    for _ in range(pages):
        page = doc.new_page()
        page.draw_rect(pymupdf.Rect(50, 50, 300, 200))
    data = doc.tobytes()
    doc.close()
    return data


def _make_text_pdf_bytes(text: str = "Restart persistence verification note.") -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def _disk_backed_qdrant_store(qdrant_dir: Path, collection: str = "user_docs") -> QdrantStore:
    """Construct a QdrantStore backed by local persistent storage (no server needed)."""
    client = QdrantClient(path=str(qdrant_dir))
    store = QdrantStore.__new__(QdrantStore)
    store._collection_name = collection
    store._client = client
    from rag_project.cache import SessionBM25Cache

    store._bm25_cache = SessionBM25Cache()
    store.ensure_collection(vector_size=4)
    return store


def _make_runtime(
    *,
    user_store: QdrantStore,
    file_store: SessionFileStore,
    quota_store: PersistentDailyQuotaStore,
    llm: _CitingFakeLLM | None = None,
) -> UserDocsRuntime:
    active_llm = llm or _CitingFakeLLM()
    gen = Generator(
        active_llm,
        prompt=load_prompt("uploads_v3"),
        refusal_text=UPLOADS_REFUSAL_TEXT,
    )
    return UserDocsRuntime(
        embedder=_DeterministicEmbedder(),
        user_store=user_store,
        llm=active_llm,
        uploads_generator=gen,
        file_store=file_store,
        quota_store=quota_store,
    )


def _wire_app(runtime: UserDocsRuntime, quota_store: PersistentDailyQuotaStore) -> TestClient:
    limiter = SessionRateLimiter()
    app.dependency_overrides[get_user_docs_runtime] = lambda: runtime
    app.dependency_overrides[get_rate_limiter] = lambda: limiter
    app.dependency_overrides[get_quota_store] = lambda: quota_store
    return TestClient(app)


def test_quota_survives_restart_and_resets_at_utc_midnight(tmp_path: Path) -> None:
    caps_path = tmp_path / "usage_caps.json"
    day1 = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
    store1 = PersistentDailyQuotaStore(caps_path, now_fn=lambda: day1)

    ok, detail, _ = store1.check_and_consume(
        "203.0.113.10", "questions", per_ip_limit=2, global_limit=5
    )
    assert ok and detail is None
    ok, detail, _ = store1.check_and_consume(
        "203.0.113.10", "questions", per_ip_limit=2, global_limit=5
    )
    assert ok and detail is None

    # Simulate server restart: new instance pointing to same file must still enforce IP cap.
    store2 = PersistentDailyQuotaStore(caps_path, now_fn=lambda: day1)
    ok_after, detail_after, retry = store2.check_and_consume(
        "203.0.113.10", "questions", per_ip_limit=2, global_limit=5
    )
    assert not ok_after
    assert detail_after is not None and "IP" in detail_after
    assert retry > 0

    # Different UTC day resets cleanly without SQL.
    day2 = day1 + timedelta(days=1)
    store3 = PersistentDailyQuotaStore(caps_path, now_fn=lambda: day2)
    ok_next_day, _, _ = store3.check_and_consume(
        "203.0.113.10", "questions", per_ip_limit=2, global_limit=5
    )
    assert ok_next_day


def test_per_ip_and_global_daily_caps_cannot_be_bypassed_by_new_session(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("DAILY_QUESTIONS_PER_IP", "2")
    monkeypatch.setenv("DAILY_QUESTIONS_GLOBAL", "3")
    monkeypatch.setenv("DAILY_UPLOADS_PER_IP", "2")
    monkeypatch.setenv("DAILY_UPLOADS_GLOBAL", "3")
    monkeypatch.setenv("DAILY_OCR_PAGES_PER_IP", "2")
    monkeypatch.setenv("DAILY_OCR_PAGES_GLOBAL", "3")
    monkeypatch.setenv("TRUST_PROXY_HEADERS", "true")
    monkeypatch.setenv("TRUSTED_PROXY_HOPS", "1")
    config_module.get_settings.cache_clear()

    qdrant_dir = tmp_path / "qdrant"
    files_dir = tmp_path / "files"
    caps_path = tmp_path / "caps.json"

    user_store = _disk_backed_qdrant_store(qdrant_dir)
    file_store = SessionFileStore(files_dir)
    quota_store = PersistentDailyQuotaStore(caps_path)
    llm = _CitingFakeLLM()
    runtime = _make_runtime(
        user_store=user_store, file_store=file_store, quota_store=quota_store, llm=llm
    )
    client = _wire_app(runtime, quota_store)
    try:
        ip1_headers = {
            "X-Session-Id": str(uuid.uuid4()),
            # Spoofed leftmost IP must be ignored; rightmost IP (198.51.100.1) is enforced.
            "X-Forwarded-For": "10.0.0.99, 198.51.100.1",
        }
        # Upload #1 from IP1 (session A)
        r_u1 = client.post(
            "/documents",
            headers=ip1_headers,
            files={"file": ("a.txt", b"Alpha fact 42.", "text/plain")},
        )
        assert r_u1.status_code == 200

        # Upload #2 from IP1 using a BRAND NEW session ID & spoofed leftmost XFF
        ip1_new_sess = {
            "X-Session-Id": str(uuid.uuid4()),
            "X-Forwarded-For": "2.2.2.2, 198.51.100.1",
        }
        r_u2 = client.post(
            "/documents",
            headers=ip1_new_sess,
            files={"file": ("b.txt", b"Beta fact 99.", "text/plain")},
        )
        assert r_u2.status_code == 200

        # Upload #3 from IP1 with another new session -> blocked by per-IP daily upload cap (2)
        ip1_sess3 = {
            "X-Session-Id": str(uuid.uuid4()),
            "X-Forwarded-For": "3.3.3.3, 198.51.100.1",
        }
        r_u3 = client.post(
            "/documents",
            headers=ip1_sess3,
            files={"file": ("c.txt", b"Gamma.", "text/plain")},
        )
        assert r_u3.status_code == 429
        assert "Retry-After" in r_u3.headers

        # IP2 can still upload once (global=3), then IP3 hits global upload cap (3)
        ip2_headers = {
            "X-Session-Id": str(uuid.uuid4()),
            "X-Forwarded-For": "198.51.100.2",
        }
        assert (
            client.post(
                "/documents",
                headers=ip2_headers,
                files={"file": ("d.txt", b"Delta.", "text/plain")},
            ).status_code
            == 200
        )
        ip3_headers = {
            "X-Session-Id": str(uuid.uuid4()),
            "X-Forwarded-For": "198.51.100.3",
        }
        r_global_up = client.post(
            "/documents",
            headers=ip3_headers,
            files={"file": ("e.txt", b"Epsilon.", "text/plain")},
        )
        assert r_global_up.status_code == 429
        assert "Global" in r_global_up.json()["detail"]

        # Question daily cap (per_ip=2, global=3): new session on IP1 cannot bypass!
        assert (
            client.post(
                "/chat", headers=ip1_headers, json={"question": "What is alpha?"}
            ).status_code
            == 200
        )
        assert (
            client.post(
                "/chat", headers=ip1_new_sess, json={"question": "What is beta?"}
            ).status_code
            == 200
        )
        r_q_ip = client.post(
            "/chat",
            headers=ip1_sess3,
            json={"question": "Can a third session ask?", "allow_general": True},
        )
        assert r_q_ip.status_code == 429
        assert "Retry-After" in r_q_ip.headers

        # IP2 takes the 3rd global question slot; IP3 hits global question limit.
        assert (
            client.post(
                "/chat", headers=ip2_headers, json={"question": "What is delta?"}
            ).status_code
            == 200
        )
        r_q_global = client.post(
            "/chat",
            headers=ip3_headers,
            json={"question": "Global question cap?", "allow_general": True},
        )
        assert r_q_global.status_code == 429
        assert "Global" in r_q_global.json()["detail"]
    finally:
        user_store._client.close()
        app.dependency_overrides.clear()


def test_daily_ocr_cap_blocks_excess_ocr_across_sessions(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("DAILY_OCR_PAGES_PER_IP", "2")
    monkeypatch.setenv("DAILY_OCR_PAGES_GLOBAL", "10")
    monkeypatch.setenv("DAILY_UPLOADS_PER_IP", "10")
    monkeypatch.setenv("ENABLE_VISION_OCR", "true")
    monkeypatch.setenv("BG_INDEX_THRESHOLD_BYTES", "1000000")
    config_module.get_settings.cache_clear()

    user_store = _disk_backed_qdrant_store(tmp_path / "qdrant")
    file_store = SessionFileStore(tmp_path / "files")
    quota_store = PersistentDailyQuotaStore(tmp_path / "caps.json")
    llm = _CitingFakeLLM(ocr_text="Recovered OCR equation x = 7.")
    runtime = _make_runtime(
        user_store=user_store, file_store=file_store, quota_store=quota_store, llm=llm
    )
    client = _wire_app(runtime, quota_store)
    try:
        scanned_2_pages = _make_scanned_pdf_bytes(pages=2)
        scanned_1_page = _make_scanned_pdf_bytes(pages=1)

        r1 = client.post(
            "/documents",
            headers={"X-Session-Id": str(uuid.uuid4()), "X-Forwarded-For": "203.0.113.55"},
            files={"file": ("scan2.pdf", scanned_2_pages, "application/pdf")},
        )
        assert r1.status_code == 200
        assert llm.ocr_calls == 2

        # New session from same IP requesting OCR gets 429 without calling Gemini Vision again.
        r2 = client.post(
            "/documents",
            headers={"X-Session-Id": str(uuid.uuid4()), "X-Forwarded-For": "203.0.113.55"},
            files={"file": ("scan1.pdf", scanned_1_page, "application/pdf")},
        )
        assert r2.status_code == 429
        assert "Retry-After" in r2.headers
        assert llm.ocr_calls == 2
    finally:
        user_store._client.close()
        app.dependency_overrides.clear()


def test_data_survives_restart_isolated_across_sessions_and_expires_after_24h(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("UPLOAD_TTL_HOURS", "24")
    monkeypatch.setenv("BG_INDEX_THRESHOLD_BYTES", "1000000")
    config_module.get_settings.cache_clear()

    qdrant_dir = tmp_path / "qdrant"
    files_dir = tmp_path / "files"
    caps_path = tmp_path / "caps.json"

    sess_a = str(uuid.uuid4())
    sess_b = str(uuid.uuid4())
    pdf_bytes = _make_text_pdf_bytes("Starcite keeps private session data intact on disk.")

    # Phase 1: Start app runtime, upload PDF in session A, ask a question.
    store_1 = _disk_backed_qdrant_store(qdrant_dir)
    files_1 = SessionFileStore(files_dir)
    caps_1 = PersistentDailyQuotaStore(caps_path)
    rt_1 = _make_runtime(user_store=store_1, file_store=files_1, quota_store=caps_1)
    client_1 = _wire_app(rt_1, caps_1)
    try:
        up = client_1.post(
            "/documents",
            headers={"X-Session-Id": sess_a, "X-Forwarded-For": "198.51.100.44"},
            files={"file": ("private_report.pdf", pdf_bytes, "application/pdf")},
        )
        assert up.status_code == 200
        doc_id = up.json()["doc_id"]

        # Session B cannot see or download Session A's document.
        assert client_1.get("/documents", headers={"X-Session-Id": sess_b}).json() == []
        assert (
            client_1.get(
                f"/documents/{doc_id}/file", headers={"X-Session-Id": sess_b}
            ).status_code
            == 404
        )
    finally:
        store_1._client.close()
        app.dependency_overrides.clear()

    # Phase 2: Full simulated restart with brand-new instances reading persisted paths.
    store_2 = _disk_backed_qdrant_store(qdrant_dir)
    files_2 = SessionFileStore(files_dir)
    caps_2 = PersistentDailyQuotaStore(caps_path)
    rt_2 = _make_runtime(user_store=store_2, file_store=files_2, quota_store=caps_2)
    client_2 = _wire_app(rt_2, caps_2)
    try:
        # Data survives restart: doc list, original PDF, and cited /chat answer work.
        docs_after_restart = client_2.get(
            "/documents", headers={"X-Session-Id": sess_a}
        ).json()
        assert len(docs_after_restart) == 1
        assert docs_after_restart[0]["doc_id"] == doc_id

        pdf_resp = client_2.get(
            f"/documents/{doc_id}/file", headers={"X-Session-Id": sess_a}
        )
        assert pdf_resp.status_code == 200
        assert pdf_resp.content == pdf_bytes

        chat_resp = client_2.post(
            "/chat",
            headers={"X-Session-Id": sess_a, "X-Forwarded-For": "198.51.100.44"},
            json={"question": "What does private_report say?"},
        )
        assert chat_resp.status_code == 200
        assert chat_resp.json()["citations"][0]["chunk_id"].startswith(f"{doc_id}::")

        # Quota persisted across restart (1 upload + 1 question recorded from before/after).
        snap = caps_2.snapshot()
        assert snap["ips"]["198.51.100.44"]["uploads"] == 1
        assert snap["ips"]["198.51.100.44"]["questions"] == 1

        # Phase 3: Advance time > 24h -> both file and vectors are purged cleanly.
        future_ts = int(datetime.now(UTC).timestamp()) + (24 * 3600 + 120)
        stored_pdf = files_2.get_pdf_path(sess_a, doc_id)
        assert stored_pdf is not None
        os.utime(stored_pdf, (future_ts - (25 * 3600), future_ts - (25 * 3600)))

        purged = purge_expired_uploads(rt_2, now_ts=future_ts, force=True)
        assert purged["vectors_docs"] == 1
        assert not files_2.has_pdf(sess_a, doc_id)
        assert store_2.list_documents(sess_a) == []
        assert store_2.session_chunks(sess_a) == []
    finally:
        store_2._client.close()
        app.dependency_overrides.clear()


def test_s3_session_file_store_put_get_delete_and_expiry() -> None:
    objects: dict[str, tuple[bytes, datetime]] = {}
    auth_headers: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        auth_headers.append(request.headers.get("Authorization", ""))
        assert request.headers.get("x-amz-date")
        assert request.headers.get("x-amz-content-sha256")
        path = request.url.path.lstrip("/")
        # path = "<bucket>/<key>" or "<bucket>" for list-type=2
        if request.method == "GET" and request.url.params.get("list-type") == "2":
            prefix = request.url.params.get("prefix", "")
            root = ET.Element("ListBucketResult")
            ET.SubElement(root, "IsTruncated").text = "false"
            for key, (_, mtime) in sorted(objects.items()):
                if key.startswith(prefix):
                    contents = ET.SubElement(root, "Contents")
                    ET.SubElement(contents, "Key").text = key
                    ET.SubElement(contents, "LastModified").text = mtime.isoformat().replace(
                        "+00:00", "Z"
                    )
            return httpx.Response(200, text=ET.tostring(root, encoding="unicode"))

        _, _, key = path.partition("/")
        if request.method == "PUT":
            objects[key] = (request.content, datetime.now(UTC) - timedelta(hours=30))
            return httpx.Response(200)
        if request.method == "HEAD":
            return httpx.Response(200 if key in objects else 404)
        if request.method == "GET":
            if key not in objects:
                return httpx.Response(404)
            return httpx.Response(200, content=objects[key][0])
        if request.method == "DELETE":
            objects.pop(key, None)
            return httpx.Response(204)
        return httpx.Response(405)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    s3 = S3SessionFileStore(
        bucket="starcite-bucket",
        endpoint_url="https://example.r2.cloudflarestorage.com",
        access_key_id="AKIA_TEST",
        secret_access_key="SECRET_TEST",
        client=client,
    )
    sid = str(uuid.uuid4())
    did = "a" * 32
    s3.save_pdf(sid, did, b"%PDF-1.4\nhello")
    assert s3.has_pdf(sid, did)
    assert s3.get_pdf_bytes(sid, did) == b"%PDF-1.4\nhello"
    assert all(h.startswith("AWS4-HMAC-SHA256 ") for h in auth_headers)

    # Objects older than 24h are removed cleanly by delete_expired.
    removed = s3.delete_expired(ttl_seconds=24 * 3600)
    assert removed == 1
    assert not s3.has_pdf(sid, did)


def test_qdrant_path_persists_without_qdrant_cloud(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Setting QDRANT_PATH uses embedded disk Qdrant with zero external server or API key."""
    qdir = tmp_path / "embedded_qdrant"
    monkeypatch.setenv("QDRANT_PATH", str(qdir))
    monkeypatch.setenv("QDRANT_URL", "")
    monkeypatch.setenv("QDRANT_API_KEY", "")
    config_module.get_settings.cache_clear()

    store1 = QdrantStore(collection_name="no_card_docs")
    store1.ensure_collection(vector_size=4)
    chunk = Chunk(
        chunk_id="doc9::0000",
        doc_id="doc9",
        source_path="notes.txt",
        title="Notes",
        heading_path="Notes",
        chunk_index=0,
        text="Embedded Qdrant persists across restarts.",
        token_count=5,
    )
    store1.upsert_chunks(
        [chunk],
        [[1.0, 0.0, 0.0, 0.0]],
        extra_payload={
            "session_id": "sess-1",
            "doc_id": "doc9",
            "filename": "notes.txt",
            "uploaded_at": "2026-12-30T00:00:00Z",
            "expires_at_ts": 9_999_999_999,
        },
    )
    store1._client.close()

    # Clear pooled client so a fresh instance opens the persisted directory from disk.
    from rag_project.indexing import store as store_module

    store_module._CLIENT_POOL.clear()
    store2 = QdrantStore(collection_name="no_card_docs")
    try:
        docs = store2.list_documents("sess-1")
        assert [d["doc_id"] for d in docs] == ["doc9"]
        hits = store2.search([1.0, 0.0, 0.0, 0.0], k=3, session_id="sess-1")
        assert len(hits) == 1
        assert hits[0][0].text == "Embedded Qdrant persists across restarts."
    finally:
        store2._client.close()
        store_module._CLIENT_POOL.clear()


def test_gemini_embedder_batches_and_normalizes_query_and_docs() -> None:
    """GeminiEmbedder calls REST batchEmbedContents/embedContent and L2-normalizes."""
    seen_actions: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_actions.append(request.url.path.split(":")[-1])
        body = json.loads(request.content.decode("utf-8"))
        if request.url.path.endswith(":batchEmbedContents"):
            reqs = body["requests"]
            assert all(r["taskType"] == "RETRIEVAL_DOCUMENT" for r in reqs)
            return httpx.Response(
                200,
                json={"embeddings": [{"values": [3.0, 4.0, 0.0, 0.0]} for _ in reqs]},
            )
        if request.url.path.endswith(":embedContent"):
            assert body["taskType"] == "RETRIEVAL_QUERY"
            return httpx.Response(200, json={"embedding": {"values": [0.0, 3.0, 4.0, 0.0]}})
        return httpx.Response(404)

    embedder = GeminiEmbedder(
        api_key="test-key",
        dim=64,
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    doc_vecs = embedder.embed_documents(["alpha", "beta"])
    q_vec = embedder.embed_query("alpha question")
    assert seen_actions == ["batchEmbedContents", "embedContent"]
    assert len(doc_vecs) == 2
    assert pytest.approx(doc_vecs[0][0], abs=1e-6) == 0.6
    assert pytest.approx(doc_vecs[0][1], abs=1e-6) == 0.8
    assert pytest.approx(q_vec[1], abs=1e-6) == 0.6


def test_supabase_vector_storage_and_quota_adapters() -> None:
    """Supabase pgvector, Storage, and atomic quota adapters isolate sessions and persist."""
    stored_rows: dict[str, dict[str, object]] = {}
    stored_files: dict[str, tuple[bytes, datetime]] = {}
    quota_state: dict[tuple[str, str], dict[str, int]] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/rest/v1/rpc/consume_daily_quota":
            payload = json.loads(request.content.decode("utf-8"))
            day = payload["p_day"]
            ip = payload["p_ip"]
            metric = payload["p_metric"]
            amt = payload["p_amount"]
            g_lim = payload["p_global_limit"]
            ip_lim = payload["p_per_ip_limit"]
            g_row = quota_state.setdefault((day, "global"), {"questions": 0, "uploads": 0, "ocr_pages": 0})
            ip_row = quota_state.setdefault((day, f"ip:{ip}"), {"questions": 0, "uploads": 0, "ocr_pages": 0})
            if g_lim > 0 and g_row[metric] + amt > g_lim:
                return httpx.Response(200, json=[{"allowed": False, "scope": "global"}])
            if ip_lim > 0 and ip_row[metric] + amt > ip_lim:
                return httpx.Response(200, json=[{"allowed": False, "scope": "ip"}])
            g_row[metric] += amt
            ip_row[metric] += amt
            return httpx.Response(200, json=[{"allowed": True, "scope": "ok"}])

        if path == "/rest/v1/rpc/match_document_chunks":
            payload = json.loads(request.content.decode("utf-8"))
            sid = payload["p_session_id"]
            now_ts = payload["now_ts"]
            matched = []
            for row in stored_rows.values():
                if row["session_id"] == sid and int(row["expires_at_ts"]) >= now_ts:  # type: ignore[arg-type]
                    matched.append({**row, "similarity": 0.93})
            return httpx.Response(200, json=matched[: payload["match_count"]])

        if path == "/rest/v1/document_chunks":
            if request.method == "POST":
                for row in json.loads(request.content.decode("utf-8")):
                    stored_rows[row["chunk_id"]] = row
                return httpx.Response(201, text="")
            if request.method == "GET":
                params = dict(request.url.params.multi_items())
                if "expires_at_ts" in params and params["expires_at_ts"].startswith("lt."):
                    cutoff = int(params["expires_at_ts"].removeprefix("lt."))
                    rows = [r for r in stored_rows.values() if int(r["expires_at_ts"]) < cutoff]  # type: ignore[arg-type]
                    return httpx.Response(200, json=rows)
                sid_eq = params.get("session_id", "")
                sid = sid_eq.removeprefix("eq.")
                rows = [r for r in stored_rows.values() if r["session_id"] == sid]
                return httpx.Response(200, json=rows)
            if request.method == "DELETE":
                params = dict(request.url.params.multi_items())
                if "expires_at_ts" in params and params["expires_at_ts"].startswith("lt."):
                    cutoff = int(params["expires_at_ts"].removeprefix("lt."))
                    for cid in [k for k, v in stored_rows.items() if int(v["expires_at_ts"]) < cutoff]:  # type: ignore[arg-type]
                        stored_rows.pop(cid, None)
                return httpx.Response(204)

        if path.startswith("/storage/v1/object/list/"):
            body = json.loads(request.content.decode("utf-8"))
            prefix = body.get("prefix", "")
            if prefix == "":
                folders = sorted({k.split("/")[0] for k in stored_files})
                return httpx.Response(200, json=[{"name": f} for f in folders])
            items = [
                {
                    "name": k.split("/", 1)[1],
                    "created_at": dt.isoformat(),
                }
                for k, (_, dt) in stored_files.items()
                if k.startswith(f"{prefix}/")
            ]
            return httpx.Response(200, json=items)

        if path.startswith("/storage/v1/object/user_files"):
            key = path.removeprefix("/storage/v1/object/user_files").lstrip("/")
            if request.method == "POST":
                stored_files[key] = (
                    request.content,
                    datetime.now(UTC) - timedelta(hours=30),
                )
                return httpx.Response(200, json={"Key": key})
            if request.method == "GET":
                if key not in stored_files:
                    return httpx.Response(404)
                return httpx.Response(200, content=stored_files[key][0])
            if request.method == "DELETE":
                body = json.loads(request.content.decode("utf-8"))
                for pref in body.get("prefixes", []):
                    stored_files.pop(pref, None)
                return httpx.Response(200, json=[])
        return httpx.Response(404)

    http = httpx.Client(transport=httpx.MockTransport(handler))
    vstore = SupabaseVectorStore(
        supabase_url="https://demo.supabase.co",
        service_role_key="service-secret",
        client=http,
    )
    fstore = SupabaseFileStorage(
        supabase_url="https://demo.supabase.co",
        service_role_key="service-secret",
        client=http,
    )
    qstore = SupabaseQuotaStore(
        supabase_url="https://demo.supabase.co",
        service_role_key="service-secret",
        client=http,
    )

    sid_a = str(uuid.uuid4())
    sid_b = str(uuid.uuid4())
    did_a = "b" * 32
    chunk_a = Chunk(
        chunk_id=f"{did_a}::0000",
        doc_id=did_a,
        source_path="notes.pdf",
        title="Notes",
        heading_path="Notes > Page 1",
        chunk_index=0,
        text="Supabase free tier vector row.",
        token_count=6,
    )
    vstore.upsert_chunks(
        [chunk_a],
        [[1.0, 0.0, 0.0, 0.0]],
        extra_payload={
            "session_id": sid_a,
            "doc_id": did_a,
            "filename": "notes.pdf",
            "uploaded_at": "2026-12-30T00:00:00Z",
            "expires_at_ts": 1000,
        },
    )
    fstore.save_pdf(sid_a, did_a, b"%PDF-1.4\nhello")
    assert fstore.has_pdf(sid_a, did_a)
    assert fstore.get_pdf_bytes(sid_a, did_a) == b"%PDF-1.4\nhello"
    assert not fstore.has_pdf(sid_b, did_a)
    assert vstore.search([1.0, 0.0, 0.0, 0.0], 5, session_id=sid_b) == []

    # Quota RPC enforces IP & global caps atomically
    ok1, _, _ = qstore.check_and_consume("198.51.100.7", "questions", per_ip_limit=1, global_limit=2)
    assert ok1
    ok2, detail2, _ = qstore.check_and_consume("198.51.100.7", "questions", per_ip_limit=1, global_limit=2)
    assert not ok2 and detail2 is not None and "IP" in detail2

    # Expired purge removes both DB chunks and stored PDF objects
    deleted = vstore.delete_expired(now_ts=2000)
    assert deleted == [(sid_a, did_a)]
    assert fstore.delete_expired(ttl_seconds=24 * 3600) == 1
    assert not fstore.has_pdf(sid_a, did_a)


def test_supabase_base_headers_handles_sb_secret_and_legacy_jwt() -> None:
    """Opaque sb_secret_ keys must use apikey only; legacy JWTs include Bearer."""
    modern = _base_headers("sb_secret_example_opaque_key")
    assert modern == {"apikey": "sb_secret_example_opaque_key"}
    assert "Authorization" not in modern

    legacy = _base_headers("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig")
    assert legacy["apikey"].startswith("eyJ")
    assert legacy["Authorization"] == "Bearer " + legacy["apikey"]
