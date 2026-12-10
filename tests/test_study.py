"""Tests for Study Mode endpoints using in-memory fakes (no Qdrant, network, or LLM)."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from qdrant_client import QdrantClient

from rag_project import config as config_module
from rag_project.api import app
from rag_project.generation.generator import UPLOADS_REFUSAL_TEXT, Generator
from rag_project.generation.prompts import load_prompt
from rag_project.indexing.store import QdrantStore, ScopedSearcher
from rag_project.ingestion.models import Chunk
from rag_project.user_docs import (
    SessionRateLimiter,
    UserDocsRuntime,
    get_rate_limiter,
    get_user_docs_runtime,
)


def _make_store() -> QdrantStore:
    store = QdrantStore.__new__(QdrantStore)
    store._collection_name = "study_test"
    store._client = QdrantClient(":memory:")
    store.ensure_collection(vector_size=4)
    return store


class _UnitEmbedder:
    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]

    def embed_query(self, text: str, /) -> list[float]:
        if "unrelated" in text.lower():
            return [0.0, 1.0, 0.0, 0.0]
        return [1.0, 0.0, 0.0, 0.0]


class _FakeStudyLLM:
    def __init__(self, replies: list[str] | None = None) -> None:
        self.replies = list(replies or [])
        self.calls: list[tuple[str, str]] = []

    def complete(self, system: str, user: str) -> str:
        self.calls.append((system, user))
        if self.replies:
            return self.replies.pop(0)
        return json.dumps({"covered": False, "explanation": "Not covered in your notes."})


def _seed_session_chunk(
    store: QdrantStore,
    session_id: str,
    doc_id: str = "doc1",
    chunk_id: str = "doc1::0000",
    text: str = "HTTP is a stateless request-response protocol used on the web.",
) -> None:
    chunk = Chunk(
        chunk_id=chunk_id,
        source_path="lectures/http.md",
        title="HTTP Notes",
        heading_path="Lecture 1 > HTTP",
        chunk_index=0,
        text=text,
        token_count=14,
        doc_id=doc_id,
    )
    store.upsert_chunks(
        [chunk],
        [[1.0, 0.0, 0.0, 0.0]],
        extra_payload={
            "session_id": session_id,
            "doc_id": doc_id,
            "filename": "lectures/http.md",
            "uploaded_at": "2026-01-01T00:00:00Z",
        },
    )


def _make_client(store: QdrantStore, llm: _FakeStudyLLM) -> TestClient:
    gen = Generator(
        llm, prompt=load_prompt("uploads_v2"), refusal_text=UPLOADS_REFUSAL_TEXT
    )
    runtime = UserDocsRuntime(
        embedder=_UnitEmbedder(),
        user_store=store,
        fastapi_store=ScopedSearcher(store, "unused"),
        llm=llm,
        uploads_generator=gen,
        fastapi_generator=gen,
    )
    app.dependency_overrides[get_user_docs_runtime] = lambda: runtime
    app.dependency_overrides[get_rate_limiter] = SessionRateLimiter
    return TestClient(app)


@pytest.fixture(autouse=True)
def _cleanup() -> Iterator[None]:
    yield
    app.dependency_overrides.clear()
    config_module.get_settings.cache_clear()


def test_study_answer_marks_3_5_10_structures() -> None:
    """POST /study/answer returns marks-appropriate structure with verified citations."""
    store = _make_store()
    sid = str(uuid.uuid4())
    _seed_session_chunk(store, sid, chunk_id="doc1::0000")

    replies = [
        json.dumps(
            {
                "covered": True,
                "definition": "HTTP is a stateless protocol.",
                "sections": [
                    {
                        "heading": "",
                        "points": [
                            {"text": "Uses request-response.", "citations": ["doc1::0000"]},
                            {"text": "Runs over TCP.", "citations": ["doc1::0000"]},
                        ],
                    }
                ],
            }
        ),
        json.dumps(
            {
                "covered": True,
                "intro": "HTTP underpins web APIs.",
                "sections": [
                    {
                        "heading": "",
                        "points": [
                            {"text": f"Point {i}", "citations": ["doc1::0000"]}
                            for i in range(4)
                        ],
                    }
                ],
                "conclusion": "Thus HTTP enables interoperable clients.",
            }
        ),
        json.dumps(
            {
                "covered": True,
                "intro": "HTTP architecture overview.",
                "sections": [
                    {
                        "heading": "Core Properties",
                        "points": [
                            {"text": "Stateless exchange.", "citations": ["doc1::0000"]}
                        ],
                    },
                    {
                        "heading": "Semantics",
                        "points": [
                            {"text": "Standard methods.", "citations": ["doc1::0000"]}
                        ],
                    },
                ],
                "example": {
                    "text": "GET /items returns a list.",
                    "citations": ["doc1::0000"],
                },
                "conclusion": "Summary of HTTP principles.",
            }
        ),
    ]
    client = _make_client(store, _FakeStudyLLM(replies))
    headers = {"X-Session-Id": sid}

    r3 = client.post("/study/answer", headers=headers, json={"question": "Define HTTP", "marks": 3})
    assert r3.status_code == 200
    b3: dict[str, Any] = r3.json()
    assert b3["status"] == "covered"
    assert b3["definition"] == "HTTP is a stateless protocol."
    assert len(b3["sections"][0]["points"]) == 2
    assert b3["citations"][0]["chunk_id"] == "doc1::0000"

    r5 = client.post("/study/answer", headers=headers, json={"question": "Explain HTTP", "marks": 5})
    assert r5.status_code == 200
    b5 = r5.json()
    assert b5["intro"] == "HTTP underpins web APIs."
    assert len(b5["sections"][0]["points"]) == 4
    assert b5["conclusion"] == "Thus HTTP enables interoperable clients."

    r10 = client.post("/study/answer", headers=headers, json={"question": "Discuss HTTP", "marks": 10})
    assert r10.status_code == 200
    b10 = r10.json()
    assert len(b10["sections"]) == 2
    assert b10["sections"][0]["heading"] == "Core Properties"
    assert b10["example"]["text"] == "GET /items returns a list."
    assert b10["conclusion"] == "Summary of HTTP principles."


def test_study_answer_not_covered_and_citation_validation() -> None:
    """Weak retrieval skips LLM and returns not_covered; bad citations retry or refuse."""
    store = _make_store()
    sid = str(uuid.uuid4())
    client_no_docs = _make_client(store, _FakeStudyLLM())
    assert (
        client_no_docs.post(
            "/study/answer",
            headers={"X-Session-Id": sid},
            json={"question": "Define HTTP", "marks": 3},
        ).status_code
        == 409
    )

    _seed_session_chunk(store, sid, chunk_id="doc1::0000")
    llm_weak = _FakeStudyLLM()
    client_weak = _make_client(store, llm_weak)
    r_weak = client_weak.post(
        "/study/answer",
        headers={"X-Session-Id": sid},
        json={"question": "Unrelated quantum topic", "marks": 5},
    )
    assert r_weak.status_code == 200
    assert r_weak.json()["status"] == "not_covered"
    assert "not covered in your notes" in r_weak.json()["explanation"].lower()
    assert len(llm_weak.calls) == 0

    # Bad citation on first reply triggers retry, second valid reply succeeds
    llm_retry = _FakeStudyLLM(
        [
            json.dumps(
                {
                    "covered": True,
                    "definition": "HTTP",
                    "sections": [{"heading": "", "points": [{"text": "P1", "citations": ["fake-id"]}]}],
                }
            ),
            json.dumps(
                {
                    "covered": True,
                    "definition": "HTTP",
                    "sections": [{"heading": "", "points": [{"text": "P1", "citations": ["doc1::0000"]}]}],
                }
            ),
        ]
    )
    r_retry = _make_client(store, llm_retry).post(
        "/study/answer",
        headers={"X-Session-Id": sid},
        json={"question": "Define HTTP", "marks": 3},
    )
    assert r_retry.status_code == 200
    assert r_retry.json()["status"] == "covered"
    assert len(llm_retry.calls) == 2
