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
    limiter = SessionRateLimiter()
    app.dependency_overrides[get_user_docs_runtime] = lambda: runtime
    app.dependency_overrides[get_rate_limiter] = lambda: limiter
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


def test_parse_questions_numbered_lines_and_cap() -> None:
    """parse_questions supports numbered and line-separated text and enforces cap 40."""
    from rag_project.study import parse_questions

    numbered = """
    1. What is HTTP?
    Explain its statelessness.
    2) Explain REST methods.
    Q3: What is TLS?
    """
    qs, truncated = parse_questions(numbered)
    assert truncated is False
    assert qs == [
        "What is HTTP? Explain its statelessness.",
        "Explain REST methods.",
        "What is TLS?",
    ]

    many = "\n".join(f"{i}. Sample study question number {i}" for i in range(1, 55))
    capped, was_truncated = parse_questions(many)
    assert len(capped) == 40
    assert was_truncated is True


def test_study_bank_coverage_and_batch_answering() -> None:
    """POST /study/bank parses paste/file (1 batched LLM call) and /bank/answer caps at 5."""
    store = _make_store()
    sid = str(uuid.uuid4())
    _seed_session_chunk(store, sid, chunk_id="doc1::0000")

    bank_reply = json.dumps(
        {
            "results": [
                {"index": 0, "status": "covered", "reason": "Directly covered."},
                {"index": 1, "status": "partial", "reason": "Mentioned briefly."},
            ]
        }
    )
    llm_bank = _FakeStudyLLM([bank_reply])
    client_bank = _make_client(store, llm_bank)
    headers = {"X-Session-Id": sid}

    r_bank = client_bank.post(
        "/study/bank",
        headers=headers,
        data={
            "text": "1. Define HTTP protocol\n2. Explain HTTP caching",
        },
        files={
            "file": ("bank.txt", b"3. Unrelated quantum entanglement question", "text/plain"),
        },
    )
    assert r_bank.status_code == 200
    body = r_bank.json()
    assert body["total_parsed"] == 3
    assert [item["status"] for item in body["items"]] == [
        "covered",
        "partial",
        "not_covered",
    ]
    assert body["summary"] == {"covered": 1, "partial": 1, "not_covered": 1}
    assert len(llm_bank.calls) == 1

    # > 5 questions must return 422
    too_many = client_bank.post(
        "/study/bank/answer",
        headers=headers,
        json={"questions": [f"Question number {i}?" for i in range(6)], "marks": 3},
    )
    assert too_many.status_code == 422

    # <= 5 questions batch succeeds
    batch_llm = _FakeStudyLLM(
        [
            json.dumps(
                {
                    "covered": True,
                    "definition": "HTTP is stateless.",
                    "sections": [
                        {"heading": "", "points": [{"text": "P1", "citations": ["doc1::0000"]}]}
                    ],
                }
            ),
        ]
    )
    r_batch = _make_client(store, batch_llm).post(
        "/study/bank/answer",
        headers=headers,
        json={"questions": ["Define HTTP", "Unrelated physics"], "marks": 3},
    )
    assert r_batch.status_code == 200
    answers = r_batch.json()["answers"]
    assert len(answers) == 2
    assert answers[0]["status"] == "covered"
    assert answers[1]["status"] == "not_covered"


def test_study_quiz_verifier_drops_invalid_items() -> None:
    """POST /study/quiz drops unverified or invalidly cited MCQs and reports dropped."""
    store = _make_store()
    sid = str(uuid.uuid4())
    _seed_session_chunk(
        store,
        sid,
        chunk_id="doc1::0000",
        text="HTTP is a stateless request-response protocol running over TCP.",
    )

    quiz_reply = json.dumps(
        {
            "questions": [
                {
                    "question": "What protocol is HTTP?",
                    "options": ["Stateless", "Stateful", "Binary-only", "UDP-only"],
                    "correct_index": 0,
                    "explanation": "Notes define HTTP as stateless.",
                    "citations": ["doc1::0000"],
                },
                {
                    "question": "Unsupported hallucinated claim?",
                    "options": ["Port 9999", "Port 80", "Port 443", "Port 21"],
                    "correct_index": 0,
                    "explanation": "Unsupported port claim.",
                    "citations": ["doc1::0000"],
                },
                {
                    "question": "Missing citation item?",
                    "options": ["A", "B", "C", "D"],
                    "correct_index": 1,
                    "explanation": "No valid citation.",
                    "citations": ["nonexistent::9999"],
                },
            ]
        }
    )
    verify_reply = json.dumps(
        {
            "results": [
                {"index": 0, "supported": True, "reason": "Directly stated."},
                {"index": 1, "supported": False, "reason": "Not in excerpt."},
            ]
        }
    )
    llm = _FakeStudyLLM([quiz_reply, verify_reply])
    client = _make_client(store, llm)

    resp = client.post(
        "/study/quiz",
        headers={"X-Session-Id": sid},
        json={"n": 3, "difficulty": "easy"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["requested"] == 3
    assert body["dropped"] == 2
    assert len(body["questions"]) == 1
    assert body["questions"][0]["question"] == "What protocol is HTTP?"
    assert body["questions"][0]["citations"][0]["chunk_id"] == "doc1::0000"
    assert len(llm.calls) == 2


def test_study_rate_limit_and_llm_budget_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    """Study endpoints enforce STUDY_RATE_LIMIT_PER_MIN and BudgetedLLM caps."""
    from rag_project.study import BudgetedLLM, LLMBudgetExceededError

    monkeypatch.setenv("STUDY_RATE_LIMIT_PER_MIN", "1")
    config_module.get_settings.cache_clear()

    store = _make_store()
    sid = str(uuid.uuid4())
    _seed_session_chunk(store, sid, chunk_id="doc1::0000")
    client = _make_client(
        store,
        _FakeStudyLLM(
            [
                json.dumps(
                    {
                        "covered": True,
                        "definition": "HTTP",
                        "sections": [
                            {"heading": "", "points": [{"text": "P1", "citations": ["doc1::0000"]}]}
                        ],
                    }
                )
            ]
        ),
    )
    headers = {"X-Session-Id": sid}
    assert (
        client.post(
            "/study/answer", headers=headers, json={"question": "Define HTTP", "marks": 3}
        ).status_code
        == 200
    )
    limited = client.post(
        "/study/answer", headers=headers, json={"question": "Define HTTP", "marks": 3}
    )
    assert limited.status_code == 429
    assert "Retry-After" in limited.headers

    budget = BudgetedLLM(_FakeStudyLLM(["a", "b"]), max_calls=1)
    assert budget.complete("s", "u") == "a"
    with pytest.raises(LLMBudgetExceededError):
        budget.complete("s", "u")


def test_study_flashcards_citation_validation_and_limit() -> None:
    """POST /study/flashcards enforces n<=20, validates citations, and drops invalid cards."""
    store = _make_store()
    sid = str(uuid.uuid4())
    _seed_session_chunk(store, sid, chunk_id="doc1::0000")

    cards_reply = json.dumps(
        {
            "cards": [
                {
                    "question": "What does HTTP stand for in these notes?",
                    "answer": "A stateless request-response protocol used on the web.",
                    "citations": ["doc1::0000"],
                },
                {
                    "question": "Uncited card",
                    "answer": "Should be dropped",
                    "citations": ["bad::0001"],
                },
            ]
        }
    )
    client = _make_client(store, _FakeStudyLLM([cards_reply]))
    headers = {"X-Session-Id": sid}

    over_limit = client.post("/study/flashcards", headers=headers, json={"n": 21})
    assert over_limit.status_code == 422

    resp = client.post("/study/flashcards", headers=headers, json={"n": 5})
    assert resp.status_code == 200
    body = resp.json()
    assert body["requested"] == 5
    assert body["dropped"] == 1
    assert len(body["cards"]) == 1
    assert body["cards"][0]["id"]
    assert body["cards"][0]["citations"][0]["chunk_id"] == "doc1::0000"
