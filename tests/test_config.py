"""Tests for :mod:`rag_project.config`."""

from rag_project.config import Settings


def test_default_qdrant_url() -> None:
    """The default Qdrant URL should point to localhost:6333."""
    settings = Settings()
    assert settings.qdrant_url == "http://localhost:6333"


def test_api_key_not_exposed_in_repr() -> None:
    """The ``llm_api_key`` value must never appear in ``repr(settings)``."""
    secret: str = "super-secret-key-12345"
    settings = Settings(llm_api_key=secret)  # type: ignore[arg-type]
    assert secret not in repr(settings)


def test_user_docs_settings_defaults_and_qdrant_api_key_masked() -> None:
    """New user-docs Settings fields have expected defaults and mask qdrant_api_key."""
    secret = "qdrant-secret-999"
    settings = Settings(qdrant_api_key=secret)  # type: ignore[arg-type]
    assert secret not in repr(settings)
    assert settings.allowed_origins == "http://localhost:3000"
    assert settings.max_upload_mb == 10
    assert settings.max_docs_per_session == 10
    assert settings.user_collection == "user_docs"
