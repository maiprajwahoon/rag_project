"""Application configuration powered by pydantic-settings."""

from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Central configuration for the RAG project.

    Values are loaded from environment variables and, when present, from a
    ``.env`` file located in the project root.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
    )

    llm_provider: str = ""
    """Name of the LLM provider (e.g. ``"openai"``, ``"anthropic"``)."""

    llm_api_key: SecretStr = SecretStr("")
    """API key for the configured LLM provider.  Stored as a ``SecretStr``
    so it is never leaked in logs or ``repr()`` output."""

    qdrant_url: str = "http://localhost:6333"
    """Base URL of the Qdrant vector-database instance."""

    qdrant_api_key: SecretStr | None = None
    """Optional API key for Qdrant (e.g. Qdrant Cloud). Stored as ``SecretStr``."""

    allowed_origins: str = "http://localhost:3000"
    """Comma-separated list of allowed CORS origins."""

    max_upload_mb: int = 10
    """Maximum allowed upload file size in megabytes."""

    max_docs_per_session: int = 10
    """Maximum number of uploaded documents allowed per session."""

    user_collection: str = "user_docs"
    """Name of the Qdrant collection used for user-uploaded documents."""

    user_files_dir: str = "data/user_files"
    """Private directory for session-scoped original PDFs and DOCX-to-PDF files."""

    enable_vision_ocr: bool = True
    """Use Gemini multimodal OCR fallback for scanned or garbled PDF pages."""

    max_ocr_pages: int = 12
    """Maximum number of PDF pages per upload sent through multimodal OCR."""

    study_rate_limit_per_min: int = 20
    """Maximum Study API requests allowed per minute per session."""

    galaxy_rate_limit_per_min: int = 60
    """Maximum Idea Galaxy and source-view requests allowed per minute per session."""

    simplify_rate_limit_per_min: int = 30
    """Maximum Simplify API requests allowed per minute per session."""

    read_rate_limit_per_min: int = 120
    """Maximum document read/status/delete requests allowed per minute per session."""

    chat_rate_limit_per_min: int = 20
    """Maximum chat requests allowed per minute per session."""

    upload_rate_limit_per_hour: int = 10
    """Maximum document upload requests allowed per hour per session."""

    study_max_llm_calls: int = 10
    """Maximum LLM calls allowed within a single Study request."""

    study_min_vector_score: float = 0.30
    """Minimum cosine similarity score required before generating a Study answer."""

    llm_model_answer: str = "gemini-3.5-flash-lite"
    """Primary Gemini model for grounded answer generation."""

    llm_model_fast: str = "gemini-3.5-flash-lite"
    """Fast/lightweight Gemini model for rewriting, verification, and self-tests."""

    llm_thinking_budget: int = 0
    """Reasoning token budget where supported (0 disables thinking for lower latency)."""

    llm_max_output_tokens: int = 1024
    """Maximum output tokens requested per generation call."""

    rewrite_max_words: int = 12
    """Word-count ceiling for heuristic follow-up question rewriting."""

    answer_cache_ttl_seconds: int = 300
    """TTL in seconds for exact-answer caching (0 disables answer caching)."""

    query_embed_cache_size: int = 256
    """Maximum number of normalized query vectors kept in the LRU cache."""

    extract_workers: int = 4
    """Maximum worker threads for parallel PDF page extraction and OCR."""

    embed_batch_size: int = 64
    """Batch size used when embedding uploaded document chunks."""

    bg_index_threshold_bytes: int = 262_144
    """Byte threshold above which uploads are indexed in a background task."""

    enable_contextual_prefix: bool = True
    """Prepend document/section/context lines when indexing chunks (adopted default)."""

    enable_reranker: bool = False
    """Lazily enable cross-encoder reranking during retrieval."""

    enable_parent_child: bool = False
    """Expand retrieved chunks with immediate neighbor chunks from the same doc."""

    enable_query_decomposition: bool = False
    """Decompose flagged multi-hop questions into sub-queries before retrieval."""

    enable_mmr: bool = False
    """Apply Maximal Marginal Relevance diversification to retrieved chunks."""

    max_pdf_pages: int = 200
    """Maximum number of pages allowed per uploaded PDF document."""

    max_docx_uncompressed_mb: int = 50
    """Safety limit on decompressed ZIP XML size inside uploaded DOCX archives."""


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return a cached :class:`Settings` instance.

    The settings object is created once and reused for the lifetime of the
    process, avoiding repeated reads of the ``.env`` file.
    """
    return Settings()
