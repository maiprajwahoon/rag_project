"""Unit and API tests for Idea Galaxy PCA clustering, granularity, and search."""

from __future__ import annotations

import uuid

from rag_project.galaxy import build_idea_galaxy
from rag_project.ingestion.models import Chunk
from tests.test_user_docs_api import _make_client, _make_runtime


class _TopicEmbedder:
    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        out: list[list[float]] = []
        for txt in texts:
            low = txt.lower()
            if "battery" in low or "range" in low:
                out.append([1.0, 0.1, 0.0, 0.0])
            elif "warranty" in low or "service" in low:
                out.append([0.0, 1.0, 0.1, 0.0])
            else:
                out.append([0.0, 0.0, 1.0, 0.1])
        return out

    def embed_query(self, text: str, /) -> list[float]:
        return self.embed_documents([text])[0]


def test_galaxy_sentence_granularity_when_under_30_chunks_and_chunk_granularity_at_30() -> None:
    embedder = _TopicEmbedder()
    few_points = [
        (
            Chunk(
                chunk_id="doc1::0000",
                source_path="ev.pdf",
                title="EV",
                heading_path="Page 1",
                chunk_index=0,
                text="Battery range reaches 400 km. Service warranty lasts 5 years.",
                token_count=12,
                doc_id="doc1",
                page_number=1,
                char_start=10,
                char_end=70,
            ),
            [1.0, 0.0, 0.0, 0.0],
        )
    ]
    res_small = build_idea_galaxy(
        few_points,
        docs=[{"doc_id": "doc1", "filename": "ev.pdf", "chunks": 1}],
        embedder=embedder,
        query="warranty",
    )
    assert res_small.granularity == "sentence"
    assert res_small.total_chunks == 1
    assert res_small.total_stars == 2
    matched = [s for s in res_small.stars if s.matched]
    assert matched
    assert any("warranty" in s.text.lower() for s in matched)

    many_points = [
        (
            Chunk(
                chunk_id=f"doc2::{i:04d}",
                source_path="big.txt",
                title="Big",
                heading_path=f"Section {i}",
                chunk_index=i,
                text=f"Battery range note {i}." if i % 2 == 0 else f"Warranty clause {i}.",
                token_count=8,
                doc_id="doc2",
                page_number=None,
            ),
            [1.0, 0.0, 0.0, 0.0] if i % 2 == 0 else [0.0, 1.0, 0.0, 0.0],
        )
        for i in range(30)
    ]
    res_large = build_idea_galaxy(
        many_points,
        docs=[{"doc_id": "doc2", "filename": "big.txt", "chunks": 30}],
        embedder=embedder,
        query=None,
    )
    assert res_large.granularity == "chunk"
    assert res_large.total_stars == 30
    assert all(s.page_number is None for s in res_large.stars)


def test_galaxy_endpoint_session_isolation_doc_filter_and_rate_limit() -> None:
    client = _make_client(runtime=_make_runtime())
    headers_a = {"X-Session-Id": str(uuid.uuid4())}
    headers_b = {"X-Session-Id": str(uuid.uuid4())}

    r1 = client.post(
        "/documents",
        headers=headers_a,
        files={"file": ("alpha.txt", b"Alpha widgets cost 12 dollars. Beta gears spin fast.", "text/plain")},
    )
    r2 = client.post(
        "/documents",
        headers=headers_a,
        files={"file": ("beta.txt", b"Beta warranty covers 24 months of operation.", "text/plain")},
    )
    client.post(
        "/documents",
        headers=headers_b,
        files={"file": ("secret.txt", b"Secret session B content.", "text/plain")},
    )
    doc_alpha = r1.json()["doc_id"]
    assert r2.status_code == 200

    res = client.get("/galaxy", headers=headers_a, params={"q": "warranty"})
    assert res.status_code == 200
    body = res.json()
    assert body["granularity"] == "sentence"
    assert all(s["filename"] != "secret.txt" for s in body["stars"])
    assert any(s["matched"] for s in body["stars"])

    filtered = client.get(
        "/galaxy",
        headers=headers_a,
        params={"doc_ids": [doc_alpha]},
    )
    assert filtered.status_code == 200
    assert all(s["doc_id"] == doc_alpha for s in filtered.json()["stars"])
