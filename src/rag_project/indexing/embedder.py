"""Embedding utilities supporting local bge-small-en-v1.5 and lightweight Gemini API."""

from __future__ import annotations

import math
import time
from collections.abc import Mapping
from typing import TYPE_CHECKING, Protocol

import httpx

if TYPE_CHECKING:
    from sentence_transformers import SentenceTransformer

    from rag_project.config import Settings

_BGE_QUERY_PREFIX = "Represent this sentence for searching relevant passages: "
_MODEL_NAME = "BAAI/bge-small-en-v1.5"
_BATCH_SIZE = 64
_GEMINI_EMBED_BASE = "https://generativelanguage.googleapis.com/v1beta/models"


class TextEmbedder(Protocol):
    """Protocol implemented by both local BGE and remote Gemini embedders."""

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        """Embed document chunk strings."""
        ...

    def embed_query(self, text: str) -> list[float]:
        """Embed a single query string."""
        ...


def _l2_normalize(vector: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vector))
    if norm <= 1e-12:
        return vector
    return [v / norm for v in vector]


class Embedder:
    """Wraps a SentenceTransformer model for document and query embedding."""

    def __init__(self, batch_size: int = _BATCH_SIZE) -> None:
        """Load the BAAI/bge-small-en-v1.5 model from cache (or download once)."""
        from sentence_transformers import SentenceTransformer

        self._model: SentenceTransformer = SentenceTransformer(_MODEL_NAME)
        self._batch_size = max(1, batch_size)

    def embed_documents(
        self, texts: list[str], *, batch_size: int | None = None
    ) -> list[list[float]]:
        """Embed a list of passage texts in batches with L2 normalisation."""
        effective_batch = (
            max(1, batch_size) if batch_size is not None else self._batch_size
        )
        vectors = self._model.encode(
            texts,
            batch_size=effective_batch,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        return [v.tolist() for v in vectors]

    def embed_query(self, text: str) -> list[float]:
        """Embed a single query string with the BGE instruction prefix."""
        prefixed = _BGE_QUERY_PREFIX + text
        vector = self._model.encode(
            prefixed,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        return list(vector.tolist())


class GeminiEmbedder:
    """Lightweight REST client for Gemini embeddings (fits in 512 MB RAM containers)."""

    def __init__(
        self,
        *,
        api_key: str,
        model: str = "gemini-embedding-001",
        dim: int = 384,
        batch_size: int = 32,
        client: httpx.Client | None = None,
    ) -> None:
        if not api_key.strip():
            raise ValueError("LLM_API_KEY is empty; required for EMBED_PROVIDER=gemini.")
        self._api_key = api_key.strip()
        self._model = model.strip() or "gemini-embedding-001"
        self._dim = max(64, dim)
        self._batch_size = max(1, min(batch_size, 100))
        self._client = client or httpx.Client(timeout=30.0)

    def _post_json(self, action: str, payload: Mapping[str, object]) -> dict[str, object]:
        url = f"{_GEMINI_EMBED_BASE}/{self._model}:{action}"
        headers = {"x-goog-api-key": self._api_key, "Content-Type": "application/json"}
        for attempt in range(3):
            resp = self._client.post(url, headers=headers, json=payload)
            if resp.status_code in (429, 503) and attempt < 2:
                time.sleep(1.5 * (2**attempt))
                continue
            resp.raise_for_status()
            data = resp.json()
            if isinstance(data, dict):
                return data
            raise RuntimeError("Unexpected Gemini embedding response shape.")
        raise RuntimeError("Gemini embedding request exhausted retries.")

    def embed_documents(
        self, texts: list[str], *, batch_size: int | None = None
    ) -> list[list[float]]:
        """Embed passage texts via Gemini batchEmbedContents and L2-normalize."""
        if not texts:
            return []
        step = min(100, max(1, batch_size or self._batch_size))
        model_resource = f"models/{self._model}"
        vectors: list[list[float]] = []
        for start in range(0, len(texts), step):
            batch = texts[start : start + step]
            payload = {
                "requests": [
                    {
                        "model": model_resource,
                        "content": {"parts": [{"text": text}]},
                        "taskType": "RETRIEVAL_DOCUMENT",
                        "outputDimensionality": self._dim,
                    }
                    for text in batch
                ]
            }
            data = self._post_json("batchEmbedContents", payload)
            raw_list = data.get("embeddings")
            if not isinstance(raw_list, list) or len(raw_list) != len(batch):
                raise RuntimeError("Gemini batchEmbedContents count mismatch.")
            for item in raw_list:
                vals = item.get("values") if isinstance(item, dict) else None
                if not isinstance(vals, list):
                    raise TypeError("Missing embedding values in Gemini response.")
                vectors.append(_l2_normalize([float(v) for v in vals]))
        return vectors

    def embed_query(self, text: str) -> list[float]:
        """Embed a single retrieval query via Gemini embedContent and L2-normalize."""
        payload = {
            "model": f"models/{self._model}",
            "content": {"parts": [{"text": text}]},
            "taskType": "RETRIEVAL_QUERY",
            "outputDimensionality": self._dim,
        }
        data = self._post_json("embedContent", payload)
        emb = data.get("embedding")
        vals = emb.get("values") if isinstance(emb, dict) else None
        if not isinstance(vals, list):
            raise TypeError("Missing embedding values in Gemini query response.")
        return _l2_normalize([float(v) for v in vals])


def build_embedder(settings: Settings | None = None) -> TextEmbedder:
    """Return local BGE Embedder or remote GeminiEmbedder based on Settings."""
    if settings is None:
        from rag_project.config import get_settings

        settings = get_settings()
    if settings.embed_provider.strip().lower() == "gemini":
        return GeminiEmbedder(
            api_key=settings.llm_api_key.get_secret_value(),
            model=settings.gemini_embed_model,
            dim=settings.embed_dim,
            batch_size=settings.embed_batch_size,
        )
    return Embedder(batch_size=settings.embed_batch_size)
