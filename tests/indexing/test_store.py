"""Tests for the indexing sub-package (store, pipeline integration).

All tests use an in-memory QdrantClient and a fake embedder so they never
touch the real model or a live Qdrant server.
"""

import uuid

import pytest
from qdrant_client import QdrantClient
from qdrant_client.models import Distance, VectorParams

from rag_project.indexing.store import QdrantStore, _chunk_id_to_point_id
from rag_project.ingestion.models import Chunk

# ---------------------------------------------------------------------------
# Shared constants
# ---------------------------------------------------------------------------

_COLLECTION = "test_collection"
_DIM = 4  # tiny dimension for test vectors


# ---------------------------------------------------------------------------
# Helpers / fixtures
# ---------------------------------------------------------------------------


def _make_in_memory_store() -> QdrantStore:
    """Return a QdrantStore backed by an in-memory Qdrant client."""
    client = QdrantClient(":memory:")
    client.create_collection(
        collection_name=_COLLECTION,
        vectors_config=VectorParams(size=_DIM, distance=Distance.COSINE),
    )
    store = QdrantStore.__new__(QdrantStore)
    store._collection_name = _COLLECTION
    store._client = client
    return store


def _make_chunk(
    source_path: str = "tutorial.md",
    chunk_index: int = 0,
    text: str = "Some chunk text.",
    heading_path: str = "Tutorial",
    anchor: str | None = None,
    token_count: int = 10,
) -> Chunk:
    """Construct a minimal Chunk for testing."""
    return Chunk(
        chunk_id=f"{source_path}::{chunk_index:04d}",
        source_path=source_path,
        title="Tutorial",
        heading_path=heading_path,
        chunk_index=chunk_index,
        text=text,
        token_count=token_count,
        anchor=anchor,
    )


def _unit_vector(dim: int, hot: int) -> list[float]:
    """Return a unit vector with a 1.0 at position *hot* and 0.0 elsewhere."""
    v = [0.0] * dim
    v[hot] = 1.0
    return v


# ---------------------------------------------------------------------------
# Test: upsert is idempotent
# ---------------------------------------------------------------------------


def test_upsert_is_idempotent() -> None:
    """Running upsert twice must not create duplicate points.

    Qdrant upsert semantics: if a point with the same ID already exists it is
    overwritten, so point count must remain the same after a second upsert.
    """
    store = _make_in_memory_store()
    chunks = [
        _make_chunk(chunk_index=0, text="Alpha chunk."),
        _make_chunk(chunk_index=1, text="Beta chunk."),
    ]
    vectors = [_unit_vector(_DIM, 0), _unit_vector(_DIM, 1)]

    store.upsert_chunks(chunks, vectors)
    count_after_first = store._client.count(collection_name=_COLLECTION).count

    store.upsert_chunks(chunks, vectors)
    count_after_second = store._client.count(collection_name=_COLLECTION).count

    assert count_after_first == 2
    assert count_after_second == 2, (
        "Re-upserting the same chunks must not increase point count "
        f"(got {count_after_second})"
    )


# ---------------------------------------------------------------------------
# Test: search returns the nearest chunk
# ---------------------------------------------------------------------------


def test_search_returns_nearest_chunk() -> None:
    """The top search result must be the chunk whose vector is closest to the query.

    We store three chunks with orthogonal unit vectors; the query matches the
    second chunk exactly, so it must rank first.
    """
    store = _make_in_memory_store()
    chunks = [
        _make_chunk(chunk_index=0, text="Chunk zero."),
        _make_chunk(chunk_index=1, text="Chunk one."),
        _make_chunk(chunk_index=2, text="Chunk two."),
    ]
    vectors = [
        _unit_vector(_DIM, 0),
        _unit_vector(_DIM, 1),
        _unit_vector(_DIM, 2),
    ]
    store.upsert_chunks(chunks, vectors)

    query_vector = _unit_vector(_DIM, 1)  # identical to chunk 1's vector
    results = store.search(query_vector, k=1)

    assert len(results) == 1
    top_chunk, top_score = results[0]
    assert top_chunk.chunk_id == "tutorial.md::0001", (
        f"Expected chunk index 1, got {top_chunk.chunk_id}"
    )
    assert top_score == pytest.approx(1.0, abs=1e-5), (
        f"Expected cosine score ≈ 1.0 for exact match, got {top_score}"
    )


# ---------------------------------------------------------------------------
# Test: payload round-trips into a Chunk
# ---------------------------------------------------------------------------


def test_payload_round_trips_into_chunk() -> None:
    """Every field stored in the Qdrant payload must be faithfully reconstructed.

    This verifies that ``search`` correctly deserialises the stored payload
    back into a :class:`~rag_project.ingestion.models.Chunk` with no data loss.
    """
    store = _make_in_memory_store()
    original = _make_chunk(
        source_path="advanced/guide.md",
        chunk_index=7,
        text="Detailed explanation of path parameters.",
        heading_path="Advanced Guide > Path Parameters",
        anchor="path-parameters",
        token_count=42,
    )
    vector = _unit_vector(_DIM, 3)
    store.upsert_chunks([original], [vector])

    results = store.search(vector, k=1)
    assert len(results) == 1
    reconstructed, _ = results[0]

    assert reconstructed.chunk_id == original.chunk_id
    assert reconstructed.source_path == original.source_path
    assert reconstructed.title == original.title
    assert reconstructed.heading_path == original.heading_path
    assert reconstructed.anchor == original.anchor
    assert reconstructed.chunk_index == original.chunk_index
    assert reconstructed.text == original.text
    assert reconstructed.token_count == original.token_count


# ---------------------------------------------------------------------------
# Test: point IDs are deterministic
# ---------------------------------------------------------------------------


def test_point_ids_are_deterministic() -> None:
    """The UUID5 point ID for a given chunk_id must always be the same.

    Two calls with the same chunk_id must produce the identical UUID string,
    and different chunk_ids must produce different UUID strings.
    """
    cid_a = "tutorial.md::0000"
    cid_b = "advanced/guide.md::0007"

    id_a1 = _chunk_id_to_point_id(cid_a)
    id_a2 = _chunk_id_to_point_id(cid_a)
    id_b = _chunk_id_to_point_id(cid_b)

    # Same input → same output
    assert id_a1 == id_a2

    # Different inputs → different outputs
    assert id_a1 != id_b

    # Must be a valid UUID string
    uuid.UUID(id_a1)  # raises ValueError if invalid
    uuid.UUID(id_b)

    # Must be version 5
    assert uuid.UUID(id_a1).version == 5
    assert uuid.UUID(id_b).version == 5


def test_session_scoping_list_delete_and_scoped_searcher() -> None:
    """In-memory QdrantStore enforces session_id & doc_ids filtering and deletes."""
    from rag_project.indexing.store import ScopedSearcher

    client = QdrantClient(":memory:")
    store = QdrantStore.__new__(QdrantStore)
    store._collection_name = "user_docs_test"
    store._client = client
    store.ensure_collection(vector_size=_DIM)

    c_a1 = Chunk(
        chunk_id="docA1::0000",
        source_path="a1.txt",
        title="A1",
        heading_path="A1",
        chunk_index=0,
        text="Alpha one",
        token_count=4,
        doc_id="docA1",
    )
    c_a2 = Chunk(
        chunk_id="docA2::0000",
        source_path="a2.txt",
        title="A2",
        heading_path="A2",
        chunk_index=0,
        text="Alpha two",
        token_count=4,
        doc_id="docA2",
    )
    c_b1 = Chunk(
        chunk_id="docB1::0000",
        source_path="b1.txt",
        title="B1",
        heading_path="B1",
        chunk_index=0,
        text="Beta one",
        token_count=4,
        doc_id="docB1",
    )
    v = _unit_vector(_DIM, 0)
    store.upsert_chunks(
        [c_a1],
        [v],
        extra_payload={
            "session_id": "sess-a",
            "doc_id": "docA1",
            "filename": "a1.txt",
            "uploaded_at": "2026-01-01T00:00:00Z",
        },
    )
    store.upsert_chunks(
        [c_a2],
        [v],
        extra_payload={
            "session_id": "sess-a",
            "doc_id": "docA2",
            "filename": "a2.txt",
            "uploaded_at": "2026-01-02T00:00:00Z",
        },
    )
    store.upsert_chunks(
        [c_b1],
        [v],
        extra_payload={
            "session_id": "sess-b",
            "doc_id": "docB1",
            "filename": "b1.txt",
            "uploaded_at": "2026-01-03T00:00:00Z",
        },
    )

    docs_a = store.list_documents("sess-a")
    assert [d["doc_id"] for d in docs_a] == ["docA1", "docA2"]
    assert [d["doc_id"] for d in store.list_documents("sess-b")] == ["docB1"]

    # ScopedSearcher filters by session_id and optional doc_ids
    scoped_all = ScopedSearcher(store, "sess-a")
    assert {c.chunk_id for c, _ in scoped_all.search(v, 5)} == {
        "docA1::0000",
        "docA2::0000",
    }

    scoped_one = ScopedSearcher(store, "sess-a", doc_ids=["docA2"])
    hits_one = scoped_one.search(v, 5)
    assert [c.chunk_id for c, _ in hits_one] == ["docA2::0000"]
    assert hits_one[0][0].doc_id == "docA2"

    # Session A cannot delete Session B's doc
    store.delete_document("sess-a", "docB1")
    assert [d["doc_id"] for d in store.list_documents("sess-b")] == ["docB1"]

    # Deleting docA1 leaves docA2 intact; delete_session removes the rest
    store.delete_document("sess-a", "docA1")
    assert [d["doc_id"] for d in store.list_documents("sess-a")] == ["docA2"]
    store.delete_session("sess-a")
    assert store.list_documents("sess-a") == []
    assert [d["doc_id"] for d in store.list_documents("sess-b")] == ["docB1"]


def test_scoped_searcher_hybrid_shorthand_and_overview() -> None:
    """ScopedSearcher hybrid fusion boosts 'q1' shorthand and overview chunks."""
    from rag_project.indexing.store import ScopedSearcher

    client = QdrantClient(":memory:")
    store = QdrantStore.__new__(QdrantStore)
    store._collection_name = "user_docs_hybrid"
    store._client = client
    store.ensure_collection(vector_size=_DIM)

    c0 = Chunk(
        chunk_id="d1::0000",
        source_path="exam.pdf",
        title="Exam",
        heading_path="Page 1",
        chunk_index=0,
        text="Exam Overview\n1. Question 1 asks about algebra.",
        token_count=10,
        doc_id="d1",
    )
    c1 = Chunk(
        chunk_id="d1::0001",
        source_path="exam.pdf",
        title="Exam",
        heading_path="Page 2",
        chunk_index=1,
        text="Section 2 covers geometry.",
        token_count=6,
        doc_id="d1",
    )
    c2 = Chunk(
        chunk_id="d1::0002",
        source_path="exam.pdf",
        title="Exam",
        heading_path="Page 3",
        chunk_index=2,
        text="Ajay walked to town Q on a rainy day.",
        token_count=10,
        doc_id="d1",
    )
    # Give c2 the exact query vector so vector-only would prefer c2 over c0
    store.upsert_chunks(
        [c0, c1, c2],
        [_unit_vector(_DIM, 1), _unit_vector(_DIM, 2), _unit_vector(_DIM, 0)],
        extra_payload={
            "session_id": "s1",
            "doc_id": "d1",
            "filename": "exam.pdf",
            "uploaded_at": "2026-01-01T00:00:00Z",
        },
    )

    q_hits = ScopedSearcher(store, "s1", query_text="whats q1").search(
        _unit_vector(_DIM, 0), 2
    )
    assert any(c.chunk_id == "d1::0000" for c, _ in q_hits)

    overview_hits = ScopedSearcher(store, "s1", query_text="what does this say").search(
        _unit_vector(_DIM, 0), 2
    )
    assert overview_hits[0][0].chunk_id == "d1::0000"


def test_scoped_searcher_wider_candidate_pool_recovers_keyword_match_past_distractors() -> None:
    """Wider candidate_k (>=60) recovers a rare exact match pushed below dense top-20."""
    from rag_project.indexing.store import ScopedSearcher

    client = QdrantClient(":memory:")
    store = QdrantStore.__new__(QdrantStore)
    store._collection_name = "user_docs_wide_pool"
    store._client = client
    store.ensure_collection(vector_size=_DIM)

    q_vec = _unit_vector(_DIM, 0)
    distractors = [
        Chunk(
            chunk_id=f"big::{(idx):04d}",
            source_path="manual.pdf",
            title="Manual",
            heading_path=f"Page {idx + 1}",
            chunk_index=idx,
            text=f"Section {idx + 1} covers routine audit logs and retention policy overview.",
            token_count=12,
            doc_id="big",
        )
        for idx in range(25)
    ]
    target = Chunk(
        chunk_id="big::0025",
        source_path="manual.pdf",
        title="Manual",
        heading_path="Page 26",
        chunk_index=25,
        text="Switchgear archive logs retention period is exactly 9 years.",
        token_count=12,
        doc_id="big",
    )
    # Give all 25 distractors identical vector score to query, and target an orthogonal vector
    vecs = [q_vec for _ in distractors] + [_unit_vector(_DIM, 1)]
    store.upsert_chunks(
        [*distractors, target],
        vecs,
        extra_payload={
            "session_id": "s1",
            "doc_id": "big",
            "filename": "manual.pdf",
            "uploaded_at": "2026-01-01T00:00:00Z",
        },
    )

    hits = ScopedSearcher(
        store, "s1", query_text="How long must switchgear logs be retained?"
    ).search(q_vec, 10)
    assert any(c.chunk_id == "big::0025" for c, _ in hits)


def test_ensure_collection_indexes_and_delete_expired() -> None:
    """ensure_collection indexes session/doc/hash/expiry and delete_expired prunes old docs."""
    client = QdrantClient(":memory:")
    store = QdrantStore.__new__(QdrantStore)
    store._collection_name = "user_docs_ttl"
    store._client = client
    store.ensure_collection(vector_size=_DIM)

    vec = _unit_vector(_DIM, 0)
    old_chunk = Chunk(
        chunk_id="old::0000",
        doc_id="old",
        source_path="old.pdf",
        title="Old",
        heading_path="Old",
        chunk_index=0,
        text="Expired upload text.",
        token_count=4,
    )
    fresh_chunk = Chunk(
        chunk_id="fresh::0000",
        doc_id="fresh",
        source_path="fresh.pdf",
        title="Fresh",
        heading_path="Fresh",
        chunk_index=0,
        text="Fresh upload text.",
        token_count=4,
    )
    store.upsert_chunks(
        [old_chunk],
        [vec],
        extra_payload={
            "session_id": "sess-old",
            "doc_id": "old",
            "filename": "old.pdf",
            "expires_at_ts": 1000,
        },
    )
    store.upsert_chunks(
        [fresh_chunk],
        [vec],
        extra_payload={
            "session_id": "sess-fresh",
            "doc_id": "fresh",
            "filename": "fresh.pdf",
            "expires_at_ts": 9_999_999_999,
        },
    )

    deleted = store.delete_expired(now_ts=2000)
    assert deleted == [("sess-old", "old")]
    assert store.list_documents("sess-old") == []
    assert store.search(vec, k=5, session_id="sess-old") == []
    assert [d["doc_id"] for d in store.list_documents("sess-fresh")] == ["fresh"]
