"""Contextual chunk prefix construction (deterministic + optional cached LLM context)."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from pathlib import Path

from rag_project.generation.generator import LLMClient
from rag_project.ingestion.models import Chunk


def build_contextual_prefix(chunk: Chunk, *, llm_context: str = "") -> str:
    """Build a compact context header prepended when indexing chunks."""
    summary = (
        llm_context.strip()
        if llm_context.strip()
        else f"This passage is from '{chunk.title}' under section '{chunk.heading_path}'."
    )
    return (
        f"Document: {chunk.title} ({chunk.source_path})\n"
        f"Section: {chunk.heading_path}\n"
        f"Context: {summary}"
    )


def contextualize_chunk_text(chunk: Chunk, *, llm_context: str = "") -> str:
    """Return chunk text prefixed with contextual metadata for embedding and BM25."""
    prefix = build_contextual_prefix(chunk, llm_context=llm_context)
    return f"{prefix}\n\n{chunk.text}"


class ChunkContextCache:
    """Hash-keyed disk cache for optional LLM-generated per-chunk context sentences."""

    def __init__(self, cache_path: Path | None = None) -> None:
        self._path = cache_path
        self._entries: dict[str, str] = {}
        if cache_path is not None and cache_path.exists():
            self._entries = json.loads(cache_path.read_text(encoding="utf-8"))

    @staticmethod
    def chunk_hash(chunk: Chunk) -> str:
        """Compute deterministic SHA-256 over chunk identity and content."""
        raw = f"{chunk.source_path}\x00{chunk.heading_path}\x00{chunk.text}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def get_or_generate(self, chunk: Chunk, llm: LLMClient | None = None) -> str:
        """Return cached sentence or ask LLM once; returns empty string if llm is None."""
        key = self.chunk_hash(chunk)
        if key in self._entries:
            return self._entries[key]
        if llm is None:
            return ""
        system = (
            "Write ONE concise factual sentence (max 25 words) situating this chunk "
            "within its document and section. Do not invent facts outside the text."
        )
        user = (
            f"Document: {chunk.title} ({chunk.source_path})\n"
            f"Section: {chunk.heading_path}\n\n"
            f"Excerpt:\n{chunk.text[:1500]}"
        )
        sentence = llm.complete(system, user).strip().replace("\n", " ")
        self._entries[key] = sentence
        if self._path is not None:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            self._path.write_text(
                json.dumps(self._entries, indent=2), encoding="utf-8"
            )
        return sentence


def build_contextual_texts(
    chunks: Sequence[Chunk],
    *,
    llm: LLMClient | None = None,
    cache: ChunkContextCache | None = None,
) -> list[str]:
    """Return contextualized embedding/BM25 strings matching the order of chunks."""
    out: list[str] = []
    for chunk in chunks:
        extra = cache.get_or_generate(chunk, llm=llm) if cache is not None else ""
        out.append(contextualize_chunk_text(chunk, llm_context=extra))
    return out
