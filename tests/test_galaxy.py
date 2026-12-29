"""Unit and API tests for Idea Galaxy chunk-star PCA projection, isolation, and matching."""

from __future__ import annotations

import uuid

import numpy as np

from rag_project.galaxy import build_idea_galaxy, project_pca_3d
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
        low = text.lower()
        if "unrelated" in low or "quantum" in low:
            return [0.0, 0.0, 0.0, 1.0]
        return self.embed_documents([text])[0]


def test_galaxy_uses_one_star_per_chunk_and_pure_embedding_positions() -> None:
    embedder = _TopicEmbedder()
    points = [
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
        ),
        (
            Chunk(
                chunk_id="doc1::0001",
                source_path="ev.pdf",
                title="EV",
                heading_path="Page 2",
                chunk_index=1,
                text="Warranty covers inverter and charger modules.",
                token_count=9,
                doc_id="doc1",
                page_number=2,
                char_start=80,
                char_end=125,
            ),
            [0.0, 1.0, 0.0, 0.0],
        ),
        (
            Chunk(
                chunk_id="doc2::0000",
                source_path="guide.md",
                title="Guide",
                heading_path="Intro",
                chunk_index=0,
                text="Charging adapter uses 240V AC input.",
                token_count=8,
                doc_id="doc2",
                page_number=None,
            ),
            [0.0, 0.0, 1.0, 0.0],
        ),
    ]

    res = build_idea_galaxy(
        points,
        docs=[
            {"doc_id": "doc1", "filename": "ev.pdf", "chunks": 2},
            {"doc_id": "doc2", "filename": "guide.md", "chunks": 1},
        ],
        embedder=embedder,
        query="warranty",
    )

    assert res.granularity == "chunk"
    assert res.total_chunks == 3
    assert res.total_stars == 3
    assert {s.star_id for s in res.stars} == {"doc1::0000", "doc1::0001", "doc2::0000"}
    assert all(s.star_id == s.chunk_id for s in res.stars)

    # Coordinates must match pure PCA on stored embeddings without distortion
    raw_coords = project_pca_3d(np.asarray([v for _, v in points], dtype=np.float64), scale=10.0)
    by_id = {s.star_id: s for s in res.stars}
    for idx, (chunk, _) in enumerate(points):
        star = by_id[chunk.chunk_id]
        assert abs(star.x - round(float(raw_coords[idx, 0]), 4)) < 1e-3
        assert abs(star.y - round(float(raw_coords[idx, 1]), 4)) < 1e-3
        assert abs(star.z - round(float(raw_coords[idx, 2]), 4)) < 1e-3

    matched = [s for s in res.stars if s.matched]
    assert matched
    assert any("warranty" in s.text.lower() for s in matched)

    # When nothing matches, no stars are highlighted
    unmatched_res = build_idea_galaxy(
        points,
        docs=[
            {"doc_id": "doc1", "filename": "ev.pdf", "chunks": 2},
            {"doc_id": "doc2", "filename": "guide.md", "chunks": 1},
        ],
        embedder=embedder,
        query="unrelated quantum paradox",
    )
    assert [s for s in unmatched_res.stars if s.matched] == []


def test_galaxy_endpoint_session_isolation_and_doc_filter() -> None:
    client = _make_client(runtime=_make_runtime())
    headers_a = {"X-Session-Id": str(uuid.uuid4())}
    headers_b = {"X-Session-Id": str(uuid.uuid4())}

    r1 = client.post(
        "/documents",
        headers=headers_a,
        files={
            "file": (
                "alpha.txt",
                b"Alpha widgets cost 12 dollars. Beta gears spin fast.",
                "text/plain",
            )
        },
    )
    r2 = client.post(
        "/documents",
        headers=headers_a,
        files={
            "file": (
                "beta.txt",
                b"Beta warranty covers 24 months of operation.",
                "text/plain",
            )
        },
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
    assert body["granularity"] == "chunk"
    assert body["total_stars"] == body["total_chunks"]
    assert all(s["filename"] != "secret.txt" for s in body["stars"])
    assert any(s["matched"] for s in body["stars"])

    filtered = client.get(
        "/galaxy",
        headers=headers_a,
        params={"doc_ids": [doc_alpha]},
    )
    assert filtered.status_code == 200
    assert all(s["doc_id"] == doc_alpha for s in filtered.json()["stars"])
