"""Idea Galaxy builder: sentence granularity (<30 chunks), 3D PCA, clustering, and search."""

from __future__ import annotations

import math
import re
from collections import Counter
from typing import Protocol

import numpy as np

from rag_project.api_models import (
    GalaxyClusterOut,
    GalaxyDocumentOption,
    GalaxyResponse,
    GalaxyStarOut,
)
from rag_project.ingestion.models import Chunk

_CLUSTER_PALETTE = (
    "#60a5fa",  # soft sky blue
    "#a78bfa",  # violet
    "#34d399",  # emerald
    "#f472b6",  # rose
    "#fbbf24",  # amber
    "#38bdf8",  # cyan
)

_STOPWORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "been",
        "by",
        "can",
        "for",
        "from",
        "has",
        "have",
        "in",
        "into",
        "is",
        "it",
        "its",
        "may",
        "more",
        "no",
        "not",
        "of",
        "on",
        "or",
        "page",
        "section",
        "that",
        "the",
        "their",
        "there",
        "these",
        "this",
        "to",
        "was",
        "were",
        "when",
        "where",
        "which",
        "who",
        "will",
        "with",
        "you",
        "your",
    }
)

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9(\"'`])")
_TOKEN_RE = re.compile(r"[a-zA-Z][a-zA-Z0-9_-]{2,}")
_SENTENCE_CHUNK_THRESHOLD = 30
_MAX_SENTENCE_STARS = 180


class _GalaxyEmbedder(Protocol):
    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    def embed_query(self, text: str, /) -> list[float]: ...


def split_chunk_into_sentences(text: str) -> list[tuple[str, int, int]]:
    """Split chunk text into substantive sentences with local character spans."""
    cleaned = text.strip()
    if not cleaned:
        return []

    spans: list[tuple[str, int, int]] = []
    # Split paragraphs/lines first so bullet lists stay cleanly separated.
    offset = 0
    for block in re.split(r"(\n+)", text):
        block_len = len(block)
        if not block.strip() or block.strip().startswith(("```", "~~~")):
            offset += block_len
            continue
        sub_cursor = 0
        for part in _SENTENCE_SPLIT_RE.split(block):
            seg = part.strip()
            if not seg:
                continue
            found = block.find(seg, sub_cursor)
            if found == -1:
                found = sub_cursor
            sub_cursor = found + len(seg)
            if len(seg) >= 12 or len(spans) == 0:
                spans.append((seg, offset + found, offset + found + len(seg)))
        offset += block_len

    if not spans:
        idx = text.find(cleaned)
        start = max(idx, 0)
        return [(cleaned, start, start + len(cleaned))]
    return spans


def project_pca_3d(vectors: np.ndarray, scale: float = 10.0) -> np.ndarray:
    """Deterministically project (N, D) embeddings into centered [-scale, scale]^3 space."""
    n_items = int(vectors.shape[0])
    if n_items == 0:
        return np.zeros((0, 3), dtype=np.float64)
    if n_items == 1:
        return np.zeros((1, 3), dtype=np.float64)

    centered = vectors.astype(np.float64) - np.mean(vectors, axis=0, keepdims=True)
    # SVD on (N, D) produces deterministic principal axes up to sign.
    _u, _s, vt = np.linalg.svd(centered, full_matrices=False)
    components = min(3, vt.shape[0])
    projected = centered @ vt[:components].T
    if components < 3:
        pad = np.zeros((n_items, 3 - components), dtype=np.float64)
        projected = np.hstack([projected, pad])

    # Deterministic sign convention: largest magnitude element per axis is positive.
    for col in range(3):
        column = projected[:, col]
        max_idx = int(np.argmax(np.abs(column)))
        if column[max_idx] < 0:
            projected[:, col] = -column

    max_abs = float(np.max(np.abs(projected)))
    if max_abs > 1e-8:
        projected = (projected / max_abs) * scale
    return projected


def cluster_embeddings(
    vectors: np.ndarray,
    texts: list[str],
) -> tuple[list[int], list[GalaxyClusterOut]]:
    """Assign deterministic spherical k-means topic clusters and keyword labels."""
    n_items = int(vectors.shape[0])
    if n_items == 0:
        return [], []

    k = min(len(_CLUSTER_PALETTE), max(2, round(math.sqrt(n_items / 2))))
    k = min(n_items, k)

    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    normed = np.divide(
        vectors.astype(np.float64),
        np.where(norms > 1e-8, norms, 1.0),
    )

    # Deterministic farthest-first seed initialization starting from index 0.
    centroid_indices = [0]
    while len(centroid_indices) < k:
        chosen = normed[centroid_indices]
        sims = normed @ chosen.T
        best_sim = np.max(sims, axis=1)
        next_idx = int(np.argmin(best_sim))
        if next_idx in centroid_indices:
            break
        centroid_indices.append(next_idx)

    k = len(centroid_indices)
    centroids = normed[centroid_indices].copy()
    labels = np.zeros(n_items, dtype=np.int64)

    for _ in range(12):
        sims = normed @ centroids.T
        new_labels = np.argmax(sims, axis=1)
        if np.array_equal(new_labels, labels) and _ > 0:
            break
        labels = new_labels
        for cid in range(k):
            mask = labels == cid
            if np.any(mask):
                mean_vec = np.mean(normed[mask], axis=0)
                c_norm = float(np.linalg.norm(mean_vec))
                centroids[cid] = mean_vec / c_norm if c_norm > 1e-8 else mean_vec

    # Build distinctive topic labels per cluster using TF-IDF weighting.
    doc_freq: Counter[str] = Counter()
    cluster_tf: list[Counter[str]] = [Counter() for _ in range(k)]
    for idx, text in enumerate(texts):
        cid = int(labels[idx])
        tokens = [
            tok.lower()
            for tok in _TOKEN_RE.findall(text)
            if tok.lower() not in _STOPWORDS
        ]
        cluster_tf[cid].update(tokens)
        doc_freq.update(set(tokens))

    clusters: list[GalaxyClusterOut] = []
    for cid in range(k):
        count = int(np.sum(labels == cid))
        if count == 0:
            continue
        scored_terms = sorted(
            cluster_tf[cid].items(),
            key=lambda kv: (
                kv[1] * math.log((n_items + 1.0) / (doc_freq[kv[0]] + 0.5)),
                kv[0],
            ),
            reverse=True,
        )
        top_words = [word for word, _ in scored_terms[:3]]
        topic = " · ".join(top_words) if top_words else f"Topic {cid + 1}"
        clusters.append(
            GalaxyClusterOut(
                cluster_id=cid,
                label=topic,
                color=_CLUSTER_PALETTE[cid % len(_CLUSTER_PALETTE)],
                count=count,
            )
        )

    return [int(x) for x in labels.tolist()], clusters


def _extract_highlight(text: str, query: str) -> str:
    """Return a concise excerpt centered around the first matching query term."""
    clean = " ".join(text.split())
    if not clean:
        return ""
    if not query.strip():
        return clean[:220]
    terms = [
        tok.lower()
        for tok in _TOKEN_RE.findall(query)
        if tok.lower() not in _STOPWORDS
    ] or [query.strip().lower()]
    lower = clean.lower()
    best_idx = -1
    for term in terms:
        pos = lower.find(term)
        if pos != -1 and (best_idx == -1 or pos < best_idx):
            best_idx = pos
    if best_idx == -1 or len(clean) <= 220:
        return clean[:220]
    start = max(0, best_idx - 60)
    prefix = "…" if start > 0 else ""
    suffix = "…" if start + 220 < len(clean) else ""
    return f"{prefix}{clean[start : start + 220]}{suffix}"


def build_idea_galaxy(
    points: list[tuple[Chunk, list[float]]],
    *,
    docs: list[dict[str, object]],
    embedder: _GalaxyEmbedder,
    query: str | None = None,
) -> GalaxyResponse:
    """Construct the 3D Idea Galaxy payload with optional search scoring."""
    doc_options = [
        GalaxyDocumentOption(
            doc_id=str(d.get("doc_id") or ""),
            filename=str(d.get("filename") or ""),
            chunks=int(str(d.get("chunks") or 0)),
        )
        for d in docs
        if d.get("doc_id")
    ]
    filename_by_doc = {opt.doc_id: opt.filename for opt in doc_options}

    if not points:
        return GalaxyResponse(
            granularity="chunk",
            total_chunks=0,
            total_stars=0,
            query=query.strip() if query else None,
            documents=doc_options,
            clusters=[],
            stars=[],
        )

    ordered = sorted(
        points, key=lambda pair: (pair[0].doc_id or "", pair[0].chunk_index, pair[0].chunk_id)
    )
    total_chunks = len(ordered)

    records: list[dict[str, object]] = []
    vectors_list: list[list[float]] = []

    if total_chunks < _SENTENCE_CHUNK_THRESHOLD:
        granularity: str = "sentence"
        pending_texts: list[str] = []
        for chunk, _vec in ordered:
            doc_id = chunk.doc_id or chunk.chunk_id.split("::")[0]
            sent_spans = split_chunk_into_sentences(chunk.text)
            for s_idx, (sent_text, loc_start, loc_end) in enumerate(sent_spans):
                if len(records) >= _MAX_SENTENCE_STARS:
                    break
                abs_start = (
                    chunk.char_start + loc_start
                    if chunk.char_start is not None
                    else None
                )
                abs_end = (
                    chunk.char_start + loc_end if chunk.char_start is not None else None
                )
                records.append(
                    {
                        "star_id": f"{chunk.chunk_id}::s{s_idx:03d}",
                        "chunk_id": chunk.chunk_id,
                        "doc_id": doc_id,
                        "filename": filename_by_doc.get(doc_id, chunk.source_path),
                        "heading_path": chunk.heading_path,
                        "page_number": chunk.page_number,
                        "char_start": abs_start,
                        "char_end": abs_end,
                        "text": sent_text,
                    }
                )
                pending_texts.append(sent_text)
            if len(records) >= _MAX_SENTENCE_STARS:
                break

        vectors_list = (
            embedder.embed_documents(pending_texts) if pending_texts else []
        )
    else:
        granularity = "chunk"
        for chunk, vec in ordered:
            doc_id = chunk.doc_id or chunk.chunk_id.split("::")[0]
            records.append(
                {
                    "star_id": chunk.chunk_id,
                    "chunk_id": chunk.chunk_id,
                    "doc_id": doc_id,
                    "filename": filename_by_doc.get(doc_id, chunk.source_path),
                    "heading_path": chunk.heading_path,
                    "page_number": chunk.page_number,
                    "char_start": chunk.char_start,
                    "char_end": chunk.char_end,
                    "text": chunk.text,
                }
            )
            vectors_list.append(list(vec))

    mat = np.asarray(vectors_list, dtype=np.float64)
    coords = project_pca_3d(mat)
    texts = [str(r["text"]) for r in records]
    cluster_ids, clusters = cluster_embeddings(mat, texts)
    cluster_by_id = {c.cluster_id: c for c in clusters}

    clean_query = query.strip() if query else ""
    scores: list[float] | None = None
    matched_flags: list[bool] = [False] * len(records)
    if clean_query:
        q_vec = np.asarray(embedder.embed_query(clean_query), dtype=np.float64)
        q_norm = float(np.linalg.norm(q_vec))
        q_unit = q_vec / q_norm if q_norm > 1e-8 else q_vec
        mat_norms = np.linalg.norm(mat, axis=1, keepdims=True)
        mat_unit = np.divide(mat, np.where(mat_norms > 1e-8, mat_norms, 1.0))
        cos_sims = (mat_unit @ q_unit).tolist()

        q_terms = {
            t.lower() for t in _TOKEN_RE.findall(clean_query) if t.lower() not in _STOPWORDS
        }
        q_lower = clean_query.lower()
        scores = []
        for idx, sim in enumerate(cos_sims):
            txt_lower = texts[idx].lower()
            exact_phrase = 0.25 if q_lower in txt_lower else 0.0
            overlap = (
                sum(1 for t in q_terms if t in txt_lower) / max(len(q_terms), 1)
                if q_terms
                else 0.0
            )
            blended = float(sim) + exact_phrase + 0.15 * overlap
            scores.append(blended)

        sorted_scores = sorted(scores, reverse=True)
        top_score = sorted_scores[0] if sorted_scores else 0.0
        cutoff = max(0.32, top_score * 0.72)
        for idx, val in enumerate(scores):
            txt_lower = texts[idx].lower()
            has_term = bool(q_lower in txt_lower or any(t in txt_lower for t in q_terms))
            if val >= cutoff or (has_term and val >= top_score * 0.55):
                matched_flags[idx] = True

        # Ensure at least top 3 stars light up if any query was entered.
        if not any(matched_flags) and scores:
            top_indices = sorted(
                range(len(scores)), key=lambda i: scores[i], reverse=True
            )[:3]
            for i in top_indices:
                matched_flags[i] = True

    stars: list[GalaxyStarOut] = []
    for idx, rec in enumerate(records):
        cid = cluster_ids[idx]
        cluster = cluster_by_id[cid]
        raw_page = rec["page_number"]
        raw_cs = rec["char_start"]
        raw_ce = rec["char_end"]
        stars.append(
            GalaxyStarOut(
                star_id=str(rec["star_id"]),
                chunk_id=str(rec["chunk_id"]),
                doc_id=str(rec["doc_id"]),
                filename=str(rec["filename"]),
                heading_path=str(rec["heading_path"]),
                page_number=int(str(raw_page)) if raw_page is not None else None,
                char_start=int(str(raw_cs)) if raw_cs is not None else None,
                char_end=int(str(raw_ce)) if raw_ce is not None else None,
                text=str(rec["text"]),
                highlight=_extract_highlight(str(rec["text"]), clean_query),
                x=round(float(coords[idx, 0]), 4),
                y=round(float(coords[idx, 1]), 4),
                z=round(float(coords[idx, 2]), 4),
                cluster_id=cid,
                cluster_label=cluster.label,
                color=cluster.color,
                score=round(scores[idx], 4) if scores is not None else None,
                matched=matched_flags[idx],
            )
        )

    return GalaxyResponse(
        granularity="sentence" if granularity == "sentence" else "chunk",
        total_chunks=total_chunks,
        total_stars=len(stars),
        query=clean_query or None,
        documents=doc_options,
        clusters=clusters,
        stars=stars,
    )
