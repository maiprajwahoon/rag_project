"""Unit tests for Step 3-7 latency optimization and SSE streaming features (fakes only)."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator, Sequence
from typing import Any

import pytest
from fastapi.testclient import TestClient

from rag_project import config as config_module
from rag_project.api import app, warmup_runtime
from rag_project.cache import (
    ExactAnswerCache,
    QueryEmbeddingCache,
    SessionBM25Cache,
    fingerprint_session_docs,
    settings_cache_fingerprint,
)
from rag_project.generation.generator import UPLOADS_REFUSAL_TEXT, Generator
from rag_project.generation.prompts import load_prompt
from rag_project.ingestion.models import Chunk
from rag_project.retrieval.bm25 import BM25Index
from rag_project.user_docs import (
    ChatMessage,
    SessionRateLimiter,
    UserDocsRuntime,
    get_rate_limiter,
    get_user_docs_runtime,
    needs_rewrite,
)


class _SpeedEmbedder:
    """Deterministic fake embedder tracking call counts."""

    def __init__(self) -> None:
        self.query_calls: list[str] = []
        self.doc_batches: list[int] = []

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.doc_batches.append(len(texts))
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]

    def embed_query(self, text: str, /) -> list[float]:
        self.query_calls.append(text)
        return [1.0, 0.0, 0.0, 0.0]


class _FakeStreamStore:
    """Session-isolated fake store implementing list/search/upsert/delete/session_chunks."""

    def __init__(self) -> None:
        self.points: dict[str, tuple[Chunk, list[float], dict[str, Any]]] = {}

    def ensure_collection(self, vector_size: int = 384) -> None:
        return None

    def upsert_chunks(
        self,
        chunks: Sequence[Chunk],
        vectors: Sequence[list[float]],
        extra_payload: dict[str, object] | None = None,
    ) -> None:
        for ch, vec in zip(chunks, vectors, strict=True):
            payload: dict[str, Any] = {
                "chunk_id": ch.chunk_id,
                "source_path": ch.source_path,
                "title": ch.title,
                "heading_path": ch.heading_path,
                "chunk_index": ch.chunk_index,
                "token_count": ch.token_count,
                "text": ch.text,
                "doc_id": ch.doc_id,
            }
            if extra_payload:
                payload.update(extra_payload)
            self.points[ch.chunk_id] = (ch, list(vec), payload)

    def search(
        self,
        query_vector: list[float],
        k: int = 5,
        session_id: str | None = None,
        doc_ids: list[str] | None = None,
    ) -> list[tuple[Chunk, float]]:
        hits: list[tuple[Chunk, float]] = []
        for ch, vec, payload in self.points.values():
            if session_id is not None and payload.get("session_id") != session_id:
                continue
            if doc_ids is not None and payload.get("doc_id") not in doc_ids:
                continue
            score = sum(a * b for a, b in zip(query_vector, vec, strict=True))
            hits.append((ch, float(score)))
        hits.sort(key=lambda pair: pair[1], reverse=True)
        return hits[:k]

    def session_chunks(
        self, session_id: str, doc_ids: list[str] | None = None
    ) -> list[Chunk]:
        out: list[Chunk] = []
        for ch, _, payload in self.points.values():
            if payload.get("session_id") != session_id:
                continue
            if doc_ids is not None and payload.get("doc_id") not in doc_ids:
                continue
            out.append(ch)
        return out

    def list_documents(self, session_id: str) -> list[dict[str, Any]]:
        docs: dict[str, dict[str, Any]] = {}
        for _, _, payload in self.points.values():
            if payload.get("session_id") != session_id:
                continue
            did = str(payload.get("doc_id") or "")
            if did not in docs:
                docs[did] = {
                    "doc_id": did,
                    "filename": str(payload.get("filename") or ""),
                    "chunks": 0,
                    "uploaded_at": str(payload.get("uploaded_at") or ""),
                    "content_hash": payload.get("content_hash"),
                }
            docs[did]["chunks"] += 1
        return list(docs.values())

    def delete_document(self, session_id: str, doc_id: str) -> None:
        for cid in [
            k
            for k, (_, _, p) in self.points.items()
            if p.get("session_id") == session_id and p.get("doc_id") == doc_id
        ]:
            del self.points[cid]

    def delete_session(self, session_id: str) -> None:
        for cid in [
            k
            for k, (_, _, p) in self.points.items()
            if p.get("session_id") == session_id
        ]:
            del self.points[cid]


class _StreamingFakeLLM:
    def __init__(
        self,
        *,
        stream_tokens: list[str],
        complete_json: str,
    ) -> None:
        self.stream_tokens = stream_tokens
        self.complete_json = complete_json
        self.complete_calls = 0

    def stream_text(self, system: str, user: str) -> Iterator[str]:
        yield from self.stream_tokens

    def complete(self, system: str, user: str) -> str:
        self.complete_calls += 1
        return self.complete_json


def _parse_sse(raw_body: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw_body.strip().split("\n\n"):
        if not block.strip():
            continue
        ev_name = ""
        data_raw = ""
        for line in block.splitlines():
            if line.startswith("event:"):
                ev_name = line[6:].strip()
            elif line.startswith("data:"):
                data_raw = line[5:].strip()
        if ev_name and data_raw:
            events.append((ev_name, json.loads(data_raw)))
    return events


@pytest.fixture(autouse=True)
def _reset_overrides() -> Iterator[None]:
    yield
    app.dependency_overrides.clear()
    config_module.get_settings.cache_clear()


def _setup_runtime(llm: Any, store: _FakeStreamStore) -> tuple[UserDocsRuntime, str]:
    embedder = _SpeedEmbedder()
    runtime = UserDocsRuntime(
        embedder=embedder,
        user_store=store,
        llm=llm,
        uploads_generator=Generator(
            llm, prompt=load_prompt("uploads_v2"), refusal_text=UPLOADS_REFUSAL_TEXT
        ),
        fast_llm=llm,
    )
    app.dependency_overrides[get_user_docs_runtime] = lambda: runtime
    app.dependency_overrides[get_rate_limiter] = SessionRateLimiter
    return runtime, str(uuid.uuid4())


def test_sse_stream_event_order_valid_citations() -> None:
    store = _FakeStreamStore()
    sid = str(uuid.uuid4())
    chunk = Chunk(
        chunk_id="doc1::0000",
        doc_id="doc1",
        source_path="handbook.md",
        title="Handbook",
        heading_path="Ferry Rules",
        chunk_index=0,
        text="Bicycles travel on the aft deck for a 2.50 BHM fee.",
        token_count=12,
    )
    store.upsert_chunks(
        [chunk],
        [[1.0, 0.0, 0.0, 0.0]],
        extra_payload={
            "session_id": sid,
            "doc_id": "doc1",
            "filename": "handbook.md",
            "uploaded_at": "2026-12-11T00:00:00Z",
        },
    )
    llm = _StreamingFakeLLM(
        stream_tokens=["Bicycles ride on the ", "aft deck [doc1::0000]."],
        complete_json=json.dumps({"refused": False, "answer": "ok", "citations": ["doc1::0000"]}),
    )
    _setup_runtime(llm, store)

    client = TestClient(app)
    resp = client.post(
        "/chat/stream",
        headers={"X-Session-Id": sid},
        json={"question": "Where do bicycles travel?", "workspace": "uploads"},
    )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    names = [name for name, _ in events]
    assert names == [
        "status",
        "status",
        "token",
        "token",
        "citations",
        "status",
        "verify",
        "done",
    ]
    assert events[4][1]["citations"][0]["chunk_id"] == "doc1::0000"
    assert events[5][1]["stage"] == "verifying"
    assert events[7][1]["refused"] is False
    replay_trace = events[7][1].get("replay_trace")
    assert isinstance(replay_trace, dict)
    stage_ids = [s["id"] for s in replay_trace["stages"]]
    assert "candidates" in stage_ids
    assert "cited" in stage_ids
    # Default config has enable_reranker=False -> must never invent a rerank stage
    assert "rerank" not in stage_ids
    assert replay_trace["cited_chunk_ids"] == ["doc1::0000"]


def test_sse_stream_invalid_citation_emits_replace_event() -> None:
    store = _FakeStreamStore()
    sid = str(uuid.uuid4())
    chunk = Chunk(
        chunk_id="doc2::0000",
        doc_id="doc2",
        source_path="notes.txt",
        title="Notes",
        heading_path="Hours",
        chunk_index=0,
        text="The gate opens at 08:00 daily.",
        token_count=8,
    )
    store.upsert_chunks(
        [chunk],
        [[1.0, 0.0, 0.0, 0.0]],
        extra_payload={
            "session_id": sid,
            "doc_id": "doc2",
            "filename": "notes.txt",
            "uploaded_at": "2026-12-11T00:00:00Z",
        },
    )
    llm = _StreamingFakeLLM(
        stream_tokens=["Gate opens at 08:00 [fake::9999]."],
        complete_json=json.dumps(
            {
                "refused": False,
                "answer": "The gate opens at 08:00 daily [doc2::0000].",
                "citations": ["doc2::0000"],
            }
        ),
    )
    _setup_runtime(llm, store)

    client = TestClient(app)
    resp = client.post(
        "/chat/stream",
        headers={"X-Session-Id": sid},
        json={"question": "When does the gate open?", "workspace": "uploads"},
    )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    names = [name for name, _ in events]
    assert "replace" in names
    assert "done" in names
    replace_payload = dict(events)[  # type: ignore[arg-type]
        "replace"
    ]
    assert replace_payload["citations"][0]["chunk_id"] == "doc2::0000"
    assert llm.complete_calls == 1


def test_caches_lru_invalidation_and_fingerprint() -> None:
    embedder = _SpeedEmbedder()
    lru = QueryEmbeddingCache(max_size=2)
    _, hit1 = lru.get_or_embed("alpha", embedder.embed_query)
    _, hit2 = lru.get_or_embed("alpha", embedder.embed_query)
    lru.get_or_embed("beta", embedder.embed_query)
    lru.get_or_embed("gamma", embedder.embed_query)
    _, hit_evicted = lru.get_or_embed("alpha", embedder.embed_query)
    assert hit1 is False
    assert hit2 is True
    assert hit_evicted is False

    bm25_cache = SessionBM25Cache()
    c = Chunk(
        chunk_id="d1::0000",
        doc_id="d1",
        source_path="a.txt",
        title="A",
        heading_path="A",
        chunk_index=0,
        text="hello",
        token_count=1,
    )
    bm25_cache.set("s1", None, [c], BM25Index([c]))
    assert bm25_cache.get("s1", None) is not None
    bm25_cache.invalidate("s1")
    assert bm25_cache.get("s1", None) is None

    ans_cache = ExactAnswerCache(ttl_seconds=60)
    fp1 = fingerprint_session_docs([{"doc_id": "d1", "chunks": 1, "content_hash": "h1"}])
    fp2 = fingerprint_session_docs(
        [
            {"doc_id": "d1", "chunks": 1, "content_hash": "h1"},
            {"doc_id": "d2", "chunks": 2, "content_hash": "h2"},
        ]
    )
    k1 = ExactAnswerCache.build_key(
        session_id="sess-a",
        docs_fingerprint=fp1,
        question="What Is Policy?",
        workspace="uploads",
        doc_ids=None,
        model="gemini-3.5-flash-lite",
        prompt_version="uploads_v2",
        mode="auto",
        settings_fingerprint="cfg1",
    )
    k2 = ExactAnswerCache.build_key(
        session_id="sess-a",
        docs_fingerprint=fp2,
        question="what is policy?",
        workspace="uploads",
        doc_ids=None,
        model="gemini-3.5-flash-lite",
        prompt_version="uploads_v2",
        mode="auto",
        settings_fingerprint="cfg1",
    )
    k_other_session = ExactAnswerCache.build_key(
        session_id="sess-b",
        docs_fingerprint=fp1,
        question="what is policy?",
        workspace="uploads",
        doc_ids=None,
        model="gemini-3.5-flash-lite",
        prompt_version="uploads_v2",
        mode="auto",
        settings_fingerprint="cfg1",
    )
    k_other_cfg = ExactAnswerCache.build_key(
        session_id="sess-a",
        docs_fingerprint=fp1,
        question="what is policy?",
        workspace="uploads",
        doc_ids=None,
        model="gemini-3.5-flash-lite",
        prompt_version="uploads_v2",
        mode="auto",
        settings_fingerprint="cfg2",
    )
    ans_cache.set(k1, "cached")
    assert ans_cache.get(k1) == "cached"
    assert ans_cache.get(k2) is None
    assert ans_cache.get(k_other_session) is None
    assert ans_cache.get(k_other_cfg) is None


def test_answer_cache_cross_session_reupload_edit_delete_and_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _FakeStreamStore()
    llm = _StreamingFakeLLM(
        stream_tokens=[],
        complete_json=json.dumps(
            {
                "refused": False,
                "answer": "Cached answer [placeholder].",
                "citations": [],
            }
        ),
    )

    class _DynamicLLM(_StreamingFakeLLM):
        def complete(self, system: str, user: str) -> str:
            self.complete_calls += 1
            # Extract first valid chunk_id from context header so citations validate.
            import re

            m = re.search(r"\[([a-f0-9]+::\d{4})\]", user)
            cid = m.group(1) if m else "demo::0000"
            return json.dumps(
                {
                    "refused": False,
                    "answer": f"Versioned reply #{self.complete_calls} [{cid}].",
                    "citations": [cid],
                }
            )

    dyn_llm = _DynamicLLM(stream_tokens=[], complete_json="{}")
    _runtime, sid_a = _setup_runtime(dyn_llm, store)
    sid_b = str(uuid.uuid4())
    client = TestClient(app)

    # 1. Cross-session isolation on identical uploaded content
    client.post(
        "/documents",
        headers={"X-Session-Id": sid_a},
        files={"file": ("shared.txt", b"Shared baseline fact alpha.", "text/plain")},
    )
    client.post(
        "/documents",
        headers={"X-Session-Id": sid_b},
        files={"file": ("shared.txt", b"Shared baseline fact alpha.", "text/plain")},
    )
    r_fa = client.post(
        "/chat",
        headers={"X-Session-Id": sid_a},
        json={"question": "What is the shared baseline fact?"},
    )
    r_fb = client.post(
        "/chat",
        headers={"X-Session-Id": sid_b},
        json={"question": "What is the shared baseline fact?"},
    )
    assert r_fa.status_code == 200 and r_fb.status_code == 200
    assert dyn_llm.complete_calls == 2  # Not shared across sessions

    # Repeat for sid_a hits cache
    r_fa2 = client.post(
        "/chat",
        headers={"X-Session-Id": sid_a},
        json={"question": "What is the shared baseline fact?"},
    )
    assert r_fa2.json()["answer"] == r_fa.json()["answer"]
    assert dyn_llm.complete_calls == 2

    # 2. Upload v1 for sid_a -> warm cache -> re-upload same filename with edited content -> stale miss
    client.post(
        "/documents",
        headers={"X-Session-Id": sid_a},
        files={"file": ("notes.txt", b"Policy version one content alpha.", "text/plain")},
    )
    r_u1 = client.post(
        "/chat",
        headers={"X-Session-Id": sid_a},
        json={"question": "What does policy say?"},
    )
    calls_after_u1 = dyn_llm.complete_calls
    client.post(
        "/chat",
        headers={"X-Session-Id": sid_a},
        json={"question": "What does policy say?"},
    )
    assert dyn_llm.complete_calls == calls_after_u1  # Cache hit

    # Re-upload edited content under same filename
    client.post(
        "/documents",
        headers={"X-Session-Id": sid_a},
        files={"file": ("notes.txt", b"Policy version two edited content beta.", "text/plain")},
    )
    r_u2 = client.post(
        "/chat",
        headers={"X-Session-Id": sid_a},
        json={"question": "What does policy say?"},
    )
    assert dyn_llm.complete_calls == calls_after_u1 + 1
    assert r_u2.json()["answer"] != r_u1.json()["answer"]

    # 3. Direct in-store document edit (same doc_id, new content_hash) misses cache
    docs_a = store.list_documents(sid_a)
    doc_id_a = str(docs_a[0]["doc_id"])
    for key, (ch, vec, payload) in list(store.points.items()):
        if payload.get("doc_id") == doc_id_a:
            new_payload = dict(payload)
            new_payload["content_hash"] = "edited_hash_v3"
            store.points[key] = (ch, vec, new_payload)
    r_u3 = client.post(
        "/chat",
        headers={"X-Session-Id": sid_a},
        json={"question": "What does policy say?"},
    )
    assert dyn_llm.complete_calls == calls_after_u1 + 2
    assert r_u3.json()["answer"] != r_u2.json()["answer"]

    # 4. Settings change invalidates cached answer cleanly
    s1 = config_module.get_settings()
    fp_s1 = settings_cache_fingerprint(s1)
    monkeypatch.setenv("ENABLE_MMR", "true")
    config_module.get_settings.cache_clear()
    s2 = config_module.get_settings()
    assert settings_cache_fingerprint(s2) != fp_s1
    r_u4 = client.post(
        "/chat",
        headers={"X-Session-Id": sid_a},
        json={"question": "What does policy say?"},
    )
    assert dyn_llm.complete_calls == calls_after_u1 + 3
    assert r_u4.json()["answer"] != r_u3.json()["answer"]

    # 5. Delete documents -> no stale cached answer returned (409 no_documents)
    for d in docs_a:
        client.delete(f"/documents/{d['doc_id']}", headers={"X-Session-Id": sid_a})
    r_del = client.post(
        "/chat",
        headers={"X-Session-Id": sid_a},
        json={"question": "What does policy say?"},
    )
    assert r_del.status_code == 409
    assert llm.complete_calls == 0


def test_followup_rewrite_heuristic() -> None:
    history = [
        ChatMessage(role="user", content="Tell me about Brimholm ferry."),
        ChatMessage(role="assistant", content="Bicycles cost 2.50 BHM."),
    ]
    assert needs_rewrite("What about its hours?", []) is False
    assert needs_rewrite("What about its fee?", history) is True
    assert needs_rewrite("Explain more", history) is True
    assert (
        needs_rewrite(
            "What is the annual maintenance fee for Harbor Crane B in Brimholm?",
            history,
        )
        is False
    )


def test_background_upload_threshold_and_status_endpoint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("BG_INDEX_THRESHOLD_BYTES", "50")
    config_module.get_settings.cache_clear()

    store = _FakeStreamStore()
    llm = _StreamingFakeLLM(stream_tokens=["ok"], complete_json="{}")
    runtime, sid = _setup_runtime(llm, store)
    client = TestClient(app)

    payload_text = ("# Policy\n\nAll badges must be displayed on the lanyard.\n" * 4).encode(
        "utf-8"
    )
    up_resp = client.post(
        "/documents",
        headers={"X-Session-Id": sid},
        files={"file": ("policy.md", payload_text, "text/markdown")},
    )
    assert up_resp.status_code == 200
    body = up_resp.json()
    assert body["status"] == "processing"

    status_resp = client.get(
        f"/documents/{body['doc_id']}/status",
        headers={"X-Session-Id": sid},
    )
    assert status_resp.status_code == 200
    sbody = status_resp.json()
    assert sbody["status"] == "ready"
    assert sbody["progress"] == 100
    assert sbody["chunks"] >= 1
    assert len(runtime.user_store.list_documents(sid)) == 1


def test_startup_warmup_populates_caches() -> None:
    store = _FakeStreamStore()
    llm = _StreamingFakeLLM(stream_tokens=[], complete_json="{}")
    runtime, _ = _setup_runtime(llm, store)
    summary = warmup_runtime(runtime)
    assert summary["embedded"] is True


def test_stream_conversational_refusal_emits_replace_and_refused_true() -> None:
    store = _FakeStreamStore()
    sid = str(uuid.uuid4())
    chunk = Chunk(
        chunk_id="doc1::0000",
        doc_id="doc1",
        source_path="spec.docx",
        title="Spec",
        heading_path="Vault",
        chunk_index=0,
        text="The Zephyr Vault stores bryophyte spores at -192 C.",
        token_count=12,
    )
    store.upsert_chunks(
        [chunk],
        [[1.0, 0.0, 0.0, 0.0]],
        {"session_id": sid, "doc_id": "doc1", "filename": "spec.docx", "uploaded_at": "2026-12-30T00:00:00Z"},
    )
    llm = _StreamingFakeLLM(
        stream_tokens=[
            "Based on the provided documents, there is no mention of who manufactured the pumps [doc1::0000]."
        ],
        complete_json="{}",
    )
    _setup_runtime(llm, store)
    client = TestClient(app)

    resp = client.post(
        "/chat/stream",
        headers={"X-Session-Id": sid},
        json={"question": "Who manufactured the pumps?", "workspace": "uploads"},
    )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    replace_ev = next(d for name, d in events if name == "replace")
    done_ev = next(d for name, d in events if name == "done")
    assert replace_ev["refused"] is True
    assert replace_ev["citations"] == []
    assert done_ev["refused"] is True
    assert llm.complete_calls == 0


def test_uploads_v3_prompts_preserve_contradictions_with_both_citations() -> None:
    for pname in ("uploads_v3", "uploads_stream_v3"):
        cfg = load_prompt(pname)
        assert "disagree" in cfg.system.lower()
        assert "supersedes" in cfg.system.lower()

    store = _FakeStreamStore()
    sid = str(uuid.uuid4())
    old_c = Chunk(
        chunk_id="old::0000",
        doc_id="old",
        source_path="policy_2028.txt",
        title="Old",
        heading_path="Overtime",
        chunk_index=0,
        text="Weekend dispatch overtime multiplier is 1.5x standard hourly pay.",
        token_count=12,
    )
    new_c = Chunk(
        chunk_id="new::0000",
        doc_id="new",
        source_path="policy_2029.md",
        title="New",
        heading_path="Overtime",
        chunk_index=0,
        text="Weekend dispatch overtime multiplier is 2.25x and overrides all 2028 memos.",
        token_count=14,
    )
    store.upsert_chunks(
        [old_c, new_c],
        [[1.0, 0.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0]],
        {"session_id": sid, "doc_id": "old", "filename": "policy_2028.txt", "uploaded_at": "2026-12-30T00:00:00Z"},
    )
    llm = _StreamingFakeLLM(
        stream_tokens=[
            "The 2028 policy states 1.5x [old::0000], whereas the 2029 directive states 2.25x and supersedes all 2028 memos [new::0000]."
        ],
        complete_json="{}",
    )
    _setup_runtime(llm, store)
    client = TestClient(app)
    resp = client.post(
        "/chat/stream",
        headers={"X-Session-Id": sid},
        json={"question": "What is the overtime multiplier?", "workspace": "uploads"},
    )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    cit_ev = next(d for name, d in events if name == "citations")
    cited_ids = [c["chunk_id"] for c in cit_ev["citations"]]
    assert set(cited_ids) == {"old::0000", "new::0000"}
