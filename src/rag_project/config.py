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

    qdrant_path: str = ""
    """Optional local/persistent-disk path for embedded Qdrant (overrides qdrant_url when set)."""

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

    usage_caps_path: str = "data/usage_caps.json"
    """Persistent JSON file storing per-IP and global daily cap counters."""

    upload_ttl_hours: int = 24
    """Hours before uploaded files and vectors expire and are automatically deleted."""

    daily_questions_per_ip: int = 50
    """Maximum questions allowed per client IP per UTC day across sessions."""

    daily_questions_global: int = 500
    """Maximum questions allowed globally per UTC day across all users."""

    daily_uploads_per_ip: int = 20
    """Maximum document uploads allowed per client IP per UTC day across sessions."""

    daily_uploads_global: int = 100
    """Maximum document uploads allowed globally per UTC day across all users."""

    daily_ocr_pages_per_ip: int = 15
    """Maximum OCR pages allowed per client IP per UTC day across sessions."""

    daily_ocr_pages_global: int = 150
    """Maximum OCR pages allowed globally per UTC day across all users."""

    trust_proxy_headers: bool = True
    """Whether to extract client IPs from reverse-proxy headers (X-Forwarded-For)."""

    trusted_proxy_hops: int = 1
    """Number of trusted reverse-proxy hops at the right end of X-Forwarded-For."""

    s3_bucket: str = ""
    """Optional S3-compatible bucket name (e.g. Cloudflare R2 / AWS S3) for PDFs."""

    s3_endpoint_url: str = ""
    """Optional S3-compatible endpoint URL (e.g. https://<account>.r2.cloudflarestorage.com)."""

    s3_region: str = "auto"
    """Signing region for S3-compatible storage (``auto`` for Cloudflare R2)."""

    s3_access_key_id: SecretStr = SecretStr("")
    """Access key ID for optional S3-compatible object storage."""

    s3_secret_access_key: SecretStr = SecretStr("")
    """Secret access key for optional S3-compatible object storage."""

    s3_prefix: str = "user_files"
    """Key prefix for objects stored in optional S3-compatible storage."""

    enable_vision_ocr: bool = True
    """Use Gemini multimodal OCR fallback for scanned or garbled PDF pages."""

    max_ocr_pages: int = 12
    """Maximum number of PDF pages per upload sent through multimodal OCR."""

    galaxy_rate_limit_per_min: int = 60
    """Maximum Idea Galaxy and source-view requests allowed per minute per session."""

    read_rate_limit_per_min: int = 120
    """Maximum document read/status/delete requests allowed per minute per session."""

    chat_rate_limit_per_min: int = 20
    """Maximum chat requests allowed per minute per session."""

    upload_rate_limit_per_hour: int = 10
    """Maximum document upload requests allowed per hour per session."""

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

    embed_provider: str = "local"
    """Embedding backend: ``"local"`` (bge-small-en-v1.5) or ``"gemini"`` (API, low RAM)."""

    gemini_embed_model: str = "gemini-embedding-001"
    """Gemini embedding model name used when ``embed_provider="gemini"``."""

    embed_dim: int = 384
    """Embedding vector dimension (must match vector store schema; default 384)."""

    supabase_url: str = ""
    """Optional Supabase project URL for pgvector, storage, and persistent quotas."""

    supabase_service_role_key: SecretStr = SecretStr("")
    """Supabase service role key (server-side only; masked in repr/logs)."""

    supabase_bucket: str = "user_files"
    """Private Supabase Storage bucket used for uploaded PDF binaries."""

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
