"""Tracing must be a harmless no-op when Langfuse is not configured."""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from rag_project.api import app, get_service
from rag_project.file_store import SessionFileStore
from rag_project.generation.generator import Generator
from rag_project.generation.prompts import PromptConfig
from rag_project.ingestion.models import Chunk
from rag_project.rag import RagService
from rag_project.tracing import (
    TracedLLM,
    capture_stage_timings,
    flush,
    span,
    summarize_stage_timings,
    timed_stage,
    tracing_enabled,
)
from rag_project.user_docs import (
    SessionRateLimiter,
    UserDocsRuntime,
    get_rate_limiter,
    get_user_docs_runtime,
)


class FakeLLM:
    def complete(self, system: str, user: str) -> str:
        return f"echo:{user}"


def test_disabled_without_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LANGFUSE_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("LANGFUSE_SECRET_KEY", raising=False)
    assert tracing_enabled() is False


def test_disabled_by_switch(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LANGFUSE_PUBLIC_KEY", "pk-test")
    monkeypatch.setenv("LANGFUSE_SECRET_KEY", "sk-test")
    monkeypatch.setenv("LANGFUSE_TRACING_ENABLED", "false")
    assert tracing_enabled() is False


def test_traced_llm_passes_through(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LANGFUSE_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("LANGFUSE_SECRET_KEY", raising=False)
    assert TracedLLM(FakeLLM()).complete("sys", "hello") == "echo:hello"


def test_span_and_flush_are_noops(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LANGFUSE_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("LANGFUSE_SECRET_KEY", raising=False)
    with span("x", {"a": 1}) as record:
        record("out")
    flush()


def test_summarize_stage_timings_separates_retrieval_and_gemini() -> None:
    with capture_stage_timings() as bucket:
        bucket.add_timing("embed_query", 5.0)
        bucket.add_timing("vector_search", 12.5)
        bucket.add_timing("bm25_search", 7.5)
        bucket.add_timing("fusion", 2.0)
        bucket.add_timing("rerank", 3.0)
        # search_wall must not be double-counted when vector_search/bm25_search ran.
        bucket.add_timing("search_wall", 15.0)
        bucket.add_timing("rewrite", 40.0)
        bucket.add_timing("generate", 120.0)
        bucket.add_timing("verify", 4.0)

    summary = summarize_stage_timings(bucket, total_ms=170.0)
    assert summary["retrieval_ms"] == 30.0
    assert summary["gemini_ms"] == 160.0
    assert summary["verify_ms"] == 4.0
    assert summary["total_ms"] == 170.0

    # When only fake searcher ran (no vector_search/bm25_search), search_wall is used.
    with capture_stage_timings() as fake_bucket:
        fake_bucket.add_timing("embed_query", 4.0)
        fake_bucket.add_timing("search_wall", 18.5)
        fake_bucket.add_timing("generate", 55.0)

    fake_summary = summarize_stage_timings(fake_bucket, total_ms=80.0)
    assert fake_summary["retrieval_ms"] == 22.5
    assert fake_summary["gemini_ms"] == 55.0


def _parse_timing_line(messages: list[str], endpoint: str) -> dict[str, str]:
    line = next(
        m
        for m in messages
        if f"request_timing endpoint={endpoint} " in m
    )
    return dict(re.findall(r"(\w+)=([^\s]+)", line))


class _TimedFakeEmbedder:
    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]

    def embed_query(self, text: str) -> list[float]:
        time.sleep(0.015)
        return [1.0, 0.0, 0.0, 0.0]


class _TimedFakeSearcher:
    def __init__(self, chunk: Chunk) -> None:
        self._chunk = chunk

    def search(self, _vector: list[float], _k: int) -> list[tuple[Chunk, float]]:
        time.sleep(0.015)
        return [(self._chunk, 0.91)]


class _TimedFakeUserStore:
    def __init__(self, chunk: Chunk, session_id: str) -> None:
        self._chunk = chunk
        self._session_id = session_id

    def list_documents(self, session_id: str) -> list[dict[str, object]]:
        if session_id != self._session_id:
            return []
        return [
            {
                "doc_id": self._chunk.doc_id or "doc1",
                "filename": self._chunk.source_path,
                "chunks": 1,
                "uploaded_at": "2026-01-01T00:00:00Z",
                "content_hash": "hash1",
            }
        ]

    def session_chunks(
        self, session_id: str, doc_ids: list[str] | None = None
    ) -> list[Chunk]:
        if session_id != self._session_id:
            return []
        if doc_ids and self._chunk.doc_id not in doc_ids:
            return []
        return [self._chunk]

    def search(
        self,
        _vector: list[float],
        _k: int,
        session_id: str | None = None,
        doc_ids: list[str] | None = None,
    ) -> list[tuple[Chunk, float]]:
        with timed_stage("vector_search", {"k": _k}):
            time.sleep(0.015)
            chunks = self.session_chunks(session_id or "", doc_ids)
            return [(c, 0.92) for c in chunks]


class _TimedFakeLLM:
    def __init__(self, chunk_id: str) -> None:
        self.model = "gemini-fake"
        self._chunk_id = chunk_id

    def complete(self, _system: str, _user: str) -> str:
        time.sleep(0.035)
        return json.dumps(
            {
                "answer": "Starcite runs checks carefully.",
                "citations": [self._chunk_id],
                "refused": False,
                "refusal_reason": None,
            }
        )

    def stream_text(self, _system: str, _user: str) -> Iterator[str]:
        time.sleep(0.035)
        yield f"Starcite runs checks carefully [{self._chunk_id}]."


def test_ask_and_chat_endpoints_log_retrieval_and_gemini_separately(
    caplog: pytest.LogCaptureFixture,
    tmp_path: Path,
) -> None:
    sample_chunk = Chunk(
        chunk_id="doc1::0000",
        doc_id="doc1",
        source_path="notes.pdf",
        title="Notes",
        heading_path="Notes > Page 1",
        page_start=1,
        page_end=1,
        chunk_index=0,
        text="Starcite runs checks carefully.",
        token_count=6,
    )
    prompt = PromptConfig(
        version="test_v1",
        system="Return JSON with answer, citations, refused, refusal_reason.",
        user_template="{context}\nQuestion: {question}",
    )
    llm = _TimedFakeLLM(sample_chunk.chunk_id)
    generator = Generator(llm, prompt)
    service = RagService(
        _TimedFakeEmbedder(),
        _TimedFakeSearcher(sample_chunk),
        generator,
        k=3,
    )
    session_id = str(uuid4())
    user_store = _TimedFakeUserStore(sample_chunk, session_id)
    runtime = UserDocsRuntime(
        embedder=_TimedFakeEmbedder(),
        user_store=user_store,  # type: ignore[arg-type]
        llm=llm,
        uploads_generator=generator,
        file_store=SessionFileStore(tmp_path / "files"),
    )
    limiter = SessionRateLimiter()
    app.dependency_overrides[get_service] = lambda: service
    app.dependency_overrides[get_user_docs_runtime] = lambda: runtime
    app.dependency_overrides[get_rate_limiter] = lambda: limiter
    try:
        client = TestClient(app)
        with caplog.at_level(logging.INFO, logger="rag_project"):
            r_ask = client.post("/ask", json={"question": "How does Starcite run?"})
            assert r_ask.status_code == 200

            headers = {"X-Session-Id": session_id}
            r_chat1 = client.post(
                "/chat",
                headers=headers,
                json={"question": "How does Starcite run?", "workspace": "uploads"},
            )
            assert r_chat1.status_code == 200

            with client.stream(
                "POST",
                "/chat/stream",
                headers=headers,
                json={"question": "What checks run?", "workspace": "uploads"},
            ) as r_stream:
                assert r_stream.status_code == 200
                _ = r_stream.read()

            uncached_messages = [r.getMessage() for r in caplog.records]
            for endpoint in ("/ask", "/chat", "/chat/stream"):
                parsed = _parse_timing_line(uncached_messages, endpoint)
                assert parsed["cache_hit"] == "False"
                assert float(parsed["retrieval_ms"]) >= 15.0
                assert float(parsed["gemini_ms"]) >= 25.0
                assert float(parsed["total_ms"]) >= float(parsed["gemini_ms"])

            # Second identical /chat call hits the answer cache -> zero retrieval and zero Gemini.
            caplog.clear()
            r_chat2 = client.post(
                "/chat",
                headers=headers,
                json={"question": "How does Starcite run?", "workspace": "uploads"},
            )
            assert r_chat2.status_code == 200
            cached_parsed = _parse_timing_line(
                [r.getMessage() for r in caplog.records], "/chat"
            )
            assert cached_parsed["cache_hit"] == "True"
            assert float(cached_parsed["retrieval_ms"]) == 0.0
            assert float(cached_parsed["gemini_ms"]) == 0.0
    finally:
        app.dependency_overrides.clear()
