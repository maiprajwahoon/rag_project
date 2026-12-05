"""Tracing must be a harmless no-op when Langfuse is not configured."""

from __future__ import annotations

import pytest

from rag_project.tracing import TracedLLM, flush, span, tracing_enabled


class FakeLLM:
    def complete(self, system: str, user: str) -> str:
        return f"echo:{user}"


def test_disabled_without_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LANGFUSE_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("LANGFUSE_SECRET_KEY", raising=False)
    assert tracing_enabled() is False


def test_disabled_by_switch(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LANGFUSE_PUBLIC_KEY", "pk-test")
    monkeypatch.setenv("LANGFUSE_SECRET_KEY", "sk-test")
    monkeypatch.setenv("LANGFUSE_TRACING_ENABLED", "false")
    assert tracing_enabled() is False


def test_traced_llm_passes_through(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LANGFUSE_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("LANGFUSE_SECRET_KEY", raising=False)
    assert TracedLLM(FakeLLM()).complete("sys", "hello") == "echo:hello"


def test_span_and_flush_are_noops(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LANGFUSE_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("LANGFUSE_SECRET_KEY", raising=False)
    with span("x", {"a": 1}) as record:
        record("out")
    flush()
