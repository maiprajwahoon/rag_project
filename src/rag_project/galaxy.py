"""Idea Galaxy builder: one star per chunk, pure embedding 3D PCA, and retrieval scoring."""

from __future__ import annotations

import math
import re
from collections import Counter
from typing import Protocol

import numpy as np

from rag_project.api_models import (
    GalaxyClusterOut,
    GalaxyDocumentOption,
    GalaxyGroupOut,
    GalaxyResponse,
    GalaxyStarOut,
)
from rag_project.ingestion.models import Chunk

# Natural stellar color temperatures (O/B blue-white through G/K/M warm gold)
_CLUSTER_PALETTE = (
    "#9bbcff",  # class O/B cool blue-white
    "#cad7ff",  # class A crisp white-blue
    "#f8f7ff",  # class F pure white
    "#fff4ea",  # class G solar warm white
    "#ffd2a1",  # class K soft gold
    "#ffcc6f",  # class M amber star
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

_TOKEN_RE = re.compile(r"[a-zA-Z][a-zA-Z0-9_-]{2,}")


class _GalaxyEmbedder(Protocol):
    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    def embed_query(self, text: str, /) -> list[float]: ...


def project_pca_3d(vectors: np.ndarray, scale: float = 10.0) -> np.ndarray:
    """Deterministically project (N, D) embeddings into centered [-scale, scale]^3 space."""
    n_items = int(vectors.shape[0])
    if n_items == 0:
        return np.zeros((0, 3), dtype=np.float64)
    if n_items == 1:
        return np.zeros((1, 3), dtype=np.float64)

    centered = vectors.astype(np.float64) - np.mean(vectors, axis=0, keepdims=True)
    _u, _s, vt = np.linalg.svd(centered, full_matrices=False)
    components = min(3, vt.shape[0])
    projected = centered @ vt[:components].T
    if components < 3:
        pad = np.zeros((n_items, 3 - components), dtype=np.float64)
        projected = np.hstack([projected, pad])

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

    for it in range(12):
        sims = normed @ centroids.T
        new_labels = np.argmax(sims, axis=1)
        if np.array_equal(new_labels, labels) and it > 0:
            break
        labels = new_labels
        for cid in range(k):
            mask = labels == cid
            if np.any(mask):
                mean_vec = np.mean(normed[mask], axis=0)
                c_norm = float(np.linalg.norm(mean_vec))
                centroids[cid] = mean_vec / c_norm if c_norm > 1e-8 else mean_vec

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
        topic = " · ".join(top_words) if top_words else f"Cluster {cid + 1}"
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
    """Build one star per chunk at pure embedding PCA coordinates."""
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
            galaxies=[],
            clusters=[],
            stars=[],
        )

    ordered = sorted(
        points,
        key=lambda pair: (pair[0].doc_id or "", pair[0].chunk_index, pair[0].chunk_id),
    )
    total_chunks = len(ordered)

    chunks_list = [pair[0] for pair in ordered]
    vectors_list = [list(pair[1]) for pair in ordered]
    mat = np.asarray(vectors_list, dtype=np.float64)

    # Pure embedding PCA projection — never distort or shift data stars artificially.
    coords = project_pca_3d(mat, scale=10.0)
    texts = [chunk.text for chunk in chunks_list]
    cluster_ids, clusters = cluster_embeddings(mat, texts)
    cluster_by_id = {c.cluster_id: c for c in clusters}

    clean_query = query.strip() if query else ""
    scores: list[float] | None = None
    matched_flags: list[bool] = [False] * total_chunks
    if clean_query:
        q_vec = np.asarray(embedder.embed_query(clean_query), dtype=np.float64)
        q_norm = float(np.linalg.norm(q_vec))
        q_unit = q_vec / q_norm if q_norm > 1e-8 else q_vec
        mat_norms = np.linalg.norm(mat, axis=1, keepdims=True)
        mat_unit = np.divide(mat, np.where(mat_norms > 1e-8, mat_norms, 1.0))
        cos_sims = (mat_unit @ q_unit).tolist()

        q_terms = {
            t.lower()
            for t in _TOKEN_RE.findall(clean_query)
            if t.lower() not in _STOPWORDS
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
            scores.append(float(sim) + exact_phrase + 0.15 * overlap)

        sorted_scores = sorted(scores, reverse=True)
        top_score = sorted_scores[0] if sorted_scores else 0.0
        # If nothing meets a meaningful similarity/term match, highlight nothing.
        if top_score >= 0.32 or any(
            q_lower in t.lower() or any(term in t.lower() for term in q_terms)
            for t in texts
        ):
            cutoff = max(0.32, top_score * 0.72)
            for idx, val in enumerate(scores):
                txt_lower = texts[idx].lower()
                has_term = bool(
                    q_lower in txt_lower or any(t in txt_lower for t in q_terms)
                )
                if val >= cutoff or (has_term and val >= max(0.22, top_score * 0.55)):
                    matched_flags[idx] = True

    stars: list[GalaxyStarOut] = []
    indices_by_doc: dict[str, list[int]] = {}
    for idx, chunk in enumerate(chunks_list):
        did = chunk.doc_id or chunk.chunk_id.split("::")[0]
        indices_by_doc.setdefault(did, []).append(idx)
        cid = cluster_ids[idx]
        cluster = cluster_by_id[cid]
        stars.append(
            GalaxyStarOut(
                star_id=chunk.chunk_id,
                chunk_id=chunk.chunk_id,
                doc_id=did,
                filename=filename_by_doc.get(did, chunk.source_path),
                heading_path=chunk.heading_path,
                page_number=chunk.page_number,
                char_start=chunk.char_start,
                char_end=chunk.char_end,
                text=chunk.text,
                highlight=_extract_highlight(chunk.text, clean_query),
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

    # Summarize each document's natural embedding centroid without altering any star coordinates.
    galaxies: list[GalaxyGroupOut] = []
    for g_idx, did in enumerate(
        sorted(indices_by_doc.keys(), key=lambda d: (filename_by_doc.get(d, "").lower(), d))
    ):
        idxs = indices_by_doc[did]
        sub_coords = coords[idxs]
        centroid = np.mean(sub_coords, axis=0)
        dists = np.linalg.norm(sub_coords - centroid, axis=1)
        radius = float(np.max(dists)) if len(dists) > 0 else 1.0
        galaxies.append(
            GalaxyGroupOut(
                doc_id=did,
                filename=filename_by_doc.get(did, stars[idxs[0]].filename),
                color=_CLUSTER_PALETTE[g_idx % len(_CLUSTER_PALETTE)],
                granularity="chunk",
                chunk_count=len(idxs),
                star_count=len(idxs),
                center_x=round(float(centroid[0]), 4),
                center_y=round(float(centroid[1]), 4),
                center_z=round(float(centroid[2]), 4),
                radius=round(max(1.0, radius), 4),
            )
        )

    return GalaxyResponse(
        granularity="chunk",
        total_chunks=total_chunks,
        total_stars=len(stars),
        query=clean_query or None,
        documents=doc_options,
        galaxies=galaxies,
        clusters=clusters,
        stars=stars,
    )
