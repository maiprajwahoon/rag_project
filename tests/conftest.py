"""Global test fixtures isolating persisted quota state and uploaded files."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from rag_project import config as config_module
from rag_project.user_docs import reset_default_quota_store


@pytest.fixture(autouse=True)
def _isolate_persistent_state(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> Iterator[None]:
    """Keep tests isolated from workspace data/ files and prior test quotas."""
    monkeypatch.setenv("USAGE_CAPS_PATH", str(tmp_path / "usage_caps.json"))
    monkeypatch.setenv("USER_FILES_DIR", str(tmp_path / "user_files"))
    config_module.get_settings.cache_clear()
    reset_default_quota_store()
    yield
    config_module.get_settings.cache_clear()
    reset_default_quota_store()
