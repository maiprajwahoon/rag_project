"""Optional retrieval quality techniques controlled by Settings flags."""

from __future__ import annotations

import ctypes
import math
import os
import re
import sys
import time
from collections import Counter
from collections.abc import Sequence
from threading import Lock
from typing import TYPE_CHECKING, Any

from rag_project.ingestion.models import Chunk
from rag_project.retrieval.bm25 import tokenize
from rag_project.retrieval.fusion import reciprocal_rank_fusion

if TYPE_CHECKING:
    from rag_project.generation.generator import LLMClient
    from rag_project.retrieval.reranker import CrossEncoderReranker

_MULTIHOP_STRONG_PATTERNS = (
    re.compile(r"\bversus\b", re.IGNORECASE),
    re.compile(r"\bvs\.?\b", re.IGNORECASE),
    re.compile(r"\bcompared to\b", re.IGNORECASE),
    re.compile(r"\bdifference between\b", re.IGNORECASE),
    re.compile(r"\binteract with\b", re.IGNORECASE),
    re.compile(r"\balongside\b", re.IGNORECASE),
)
_CLAUSE_AND_RE = re.compile(
    r"\b(?:and|while|plus)\b.*\b(?:how|what|why|when|where|which|does|do|is|are|can|should)\b",
    re.IGNORECASE,
)


def _current_rss_mb() -> float:
    """Best-effort current process RSS in MiB (Windows/Linux stdlib only)."""
    if sys.platform == "win32":
        class _ProcessMemoryCounters(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.c_ulong),
                ("PageFaultCount", ctypes.c_ulong),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = _ProcessMemoryCounters()
        counters.cb = ctypes.sizeof(_ProcessMemoryCounters)
        k32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        k32.GetCurrentProcess.restype = ctypes.c_void_p
        handle = k32.GetCurrentProcess()
        fn = getattr(k32, "K32GetProcessMemoryInfo", None)
        if fn is None:
            fn = ctypes.windll.psapi.GetProcessMemoryInfo  # type: ignore[attr-defined]
        fn.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong]
        fn.restype = ctypes.c_bool
        if fn(handle, ctypes.byref(counters), counters.cb):
            return counters.WorkingSetSize / (1024.0 * 1024.0)
        return 0.0

    statm = f"/proc/{os.getpid()}/statm"
    try:
        with open(statm, encoding="utf-8") as fh:
            pages = int(fh.read().split()[1])
        return (pages * os.sysconf("SC_PAGE_SIZE")) / (1024.0 * 1024.0)
    except OSError:
        return 0.0


class LazyReranker:
    """CrossEncoder reranker wrapper that defers model loading until first use."""

    def __init__(self, model_name: str | None = None) -> None:
        self._model_name = model_name
        self._lock = Lock()
        self._inner: CrossEncoderReranker | None = None
        self.load_ms: float | None = None
        self.rss_delta_mb: float | None = None

    def is_loaded(self) -> bool:
        """Return True once the underlying CrossEncoder has been initialized."""
        return self._inner is not None

    def _ensure_loaded(self) -> CrossEncoderReranker:
        if self._inner is not None:
            return self._inner
        with self._lock:
            if self._inner is None:
                from rag_project.retrieval.reranker import CrossEncoderReranker

                before_mb = _current_rss_mb()
                t0 = time.perf_counter()
                self._inner = (
                    CrossEncoderReranker(model_name=self._model_name)
                    if self._model_name
                    else CrossEncoderReranker()
                )
                self.load_ms = (time.perf_counter() - t0) * 1000.0
                after_mb = _current_rss_mb()
                if before_mb > 0.0 and after_mb >= before_mb:
                    self.rss_delta_mb = round(after_mb - before_mb, 2)
        return self._inner

    def rerank(
        self, query: str, chunks: Sequence[Chunk], top_k: int = 5
    ) -> list[tuple[Chunk, float]]:
        """Lazily load model on first call and rerank candidate chunks."""
        return self._ensure_loaded().rerank(query, chunks, top_k)


def _cosine_tf(tokens_a: Counter[str], tokens_b: Counter[str]) -> float:
    if not tokens_a or not tokens_b:
        return 0.0
    common = set(tokens_a) & set(tokens_b)
    if not common:
        return 0.0
    dot = sum(tokens_a[t] * tokens_b[t] for t in common)
    norm_a = math.sqrt(sum(v * v for v in tokens_a.values()))
    norm_b = math.sqrt(sum(v * v for v in tokens_b.values()))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def mmr_diversify(
    hits: Sequence[tuple[Chunk, float]],
    k: int,
    *,
    lambda_mult: float = 0.7,
) -> list[tuple[Chunk, float]]:
    """Select top-k diverse chunks via Maximal Marginal Relevance."""
    candidates = list(hits)
    if len(candidates) <= 1 or k <= 0:
        return candidates[: max(0, k)]

    raw_scores = [s for _, s in candidates]
    min_s = min(raw_scores)
    shifted = [s - min_s if min_s < 0.0 else s for s in raw_scores]
    max_shifted = max(shifted)
    norm_scores = [s / max_shifted if max_shifted > 1e-12 else 1.0 for s in shifted]
    tf_vecs = [Counter(tokenize(f"{c.heading_path}\n{c.text}")) for c, _ in candidates]

    selected_indices: list[int] = []
    remaining = list(range(len(candidates)))

    while remaining and len(selected_indices) < k:
        best_idx = remaining[0]
        best_mmr = -float("inf")
        for idx in remaining:
            rel = norm_scores[idx]
            if not selected_indices:
                div = 0.0
            else:
                div = max(
                    _cosine_tf(tf_vecs[idx], tf_vecs[sel])
                    for sel in selected_indices
                )
            mmr = lambda_mult * rel - (1.0 - lambda_mult) * div
            if mmr > best_mmr:
                best_mmr = mmr
                best_idx = idx
        selected_indices.append(best_idx)
        remaining.remove(best_idx)

    return [candidates[i] for i in selected_indices]


def expand_parent_child(
    hits: Sequence[tuple[Chunk, float]],
    all_chunks: Sequence[Chunk],
    *,
    k: int,
    window: int = 1,
    seed_limit: int = 3,
) -> list[tuple[Chunk, float]]:
    """Expand top retrieved small chunks with immediate sibling neighbors."""
    if not hits or not all_chunks or k <= 0:
        return list(hits)[: max(0, k)]

    by_doc_idx: dict[tuple[str, int], Chunk] = {}
    for chunk in all_chunks:
        key = chunk.doc_id or chunk.source_path
        by_doc_idx[(key, chunk.chunk_index)] = chunk

    expanded: list[tuple[Chunk, float]] = []
    seen_ids: set[str] = set()

    # Keep primary hits first so page-level top ranks stay anchored, or interleave
    # immediate sibling neighbors up to k total slots when neighbors aren't present.
    for rank, (chunk, score) in enumerate(hits):
        if len(expanded) >= k:
            break
        if chunk.chunk_id not in seen_ids:
            expanded.append((chunk, score))
            seen_ids.add(chunk.chunk_id)
        if rank < seed_limit:
            doc_key = chunk.doc_id or chunk.source_path
            for offset in range(1, window + 1):
                for idx in (chunk.chunk_index - offset, chunk.chunk_index + offset):
                    if len(expanded) >= k:
                        break
                    neighbor = by_doc_idx.get((doc_key, idx))
                    if neighbor is not None and neighbor.chunk_id not in seen_ids:
                        expanded.append((neighbor, score * 0.95))
                        seen_ids.add(neighbor.chunk_id)

    return expanded[:k]


def is_multihop_question(question: str) -> bool:
    """Cheap deterministic classifier flagging multi-hop/comparative questions."""
    stripped = question.strip()
    if not stripped:
        return False
    if stripped.count("?") >= 2:
        return True
    if any(pat.search(stripped) for pat in _MULTIHOP_STRONG_PATTERNS):
        return True
    return bool(_CLAUSE_AND_RE.search(stripped) and len(stripped.split()) >= 10)


_DECOMPOSE_SYSTEM = (
    "Split this multi-hop question into 2 short, standalone search sub-questions. "
    "Output ONLY the 2 questions on separate lines without numbering."
)


def decompose_question(
    question: str,
    llm: LLMClient | None = None,
) -> list[str]:
    """Return 2 sub-questions for flagged multi-hop queries, or [question] otherwise."""
    if not is_multihop_question(question):
        return [question]

    if llm is not None:
        raw = llm.complete(_DECOMPOSE_SYSTEM, question).strip()
        lines = [
            re.sub(r"^\s*(?:\d+[.)]|[-*])\s*", "", ln).strip()
            for ln in raw.splitlines()
            if ln.strip()
        ]
        cleaned = [ln for ln in lines if len(ln) >= 6][:2]
        if len(cleaned) >= 2:
            return cleaned

    # Deterministic fallback split on comparison/conjunction words
    for sep in (" versus ", " vs ", " compared to ", " alongside ", " and "):
        if sep in question.lower():
            idx = question.lower().index(sep)
            left = question[:idx].strip(" ?.,")
            right = question[idx + len(sep) :].strip(" ?.,")
            if len(left.split()) >= 2 and len(right.split()) >= 2:
                return [left + "?", right + "?"]
    return [question]


def fuse_subquery_results(
    hit_lists: Sequence[Sequence[tuple[Chunk, float]]],
    *,
    k: int,
    rrf_k: int = 60,
) -> list[tuple[Chunk, float]]:
    """Combine results across decomposed sub-queries using RRF."""
    by_id: dict[str, Chunk] = {}
    ranked_ids: list[list[str]] = []
    for hits in hit_lists:
        ranked_ids.append([c.chunk_id for c, _ in hits])
        for chunk, _ in hits:
            by_id.setdefault(chunk.chunk_id, chunk)
    fused = reciprocal_rank_fusion(ranked_ids, rrf_k)
    return [(by_id[cid], float(score)) for cid, score in fused[:k] if cid in by_id]


def runtime_memory_snapshot() -> dict[str, Any]:
    """Expose lightweight RSS footprint for diagnostics and ablation scripts."""
    return {"rss_mb": round(_current_rss_mb(), 2)}
