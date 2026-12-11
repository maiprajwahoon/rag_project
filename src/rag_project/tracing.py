"""Optional Langfuse tracing. Everything here is a no-op unless keys are set."""

from __future__ import annotations

import os
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from threading import Lock
from typing import Any, Protocol

from dotenv import load_dotenv

load_dotenv()

Record = Callable[[Any], None]


class _StageBucket:
    """Thread-safe stage timing and metric collector for one request."""

    def __init__(self) -> None:
        self._lock = Lock()
        self.timings_ms: dict[str, float] = {}
        self.metadata: dict[str, Any] = {}

    def add_timing(self, name: str, elapsed_ms: float) -> None:
        with self._lock:
            self.timings_ms[name] = self.timings_ms.get(name, 0.0) + elapsed_ms

    def set_metric(self, name: str, value: float) -> None:
        with self._lock:
            self.timings_ms[name] = value

    def set_meta(self, name: str, value: Any) -> None:
        with self._lock:
            self.metadata[name] = value


_ACTIVE_BUCKET: ContextVar[_StageBucket | None] = ContextVar(
    "rag_stage_bucket", default=None
)


@contextmanager
def capture_stage_timings() -> Iterator[_StageBucket]:
    """Capture per-stage durations (ms) inside the current execution context."""
    bucket = _StageBucket()
    token = _ACTIVE_BUCKET.set(bucket)
    try:
        yield bucket
    finally:
        _ACTIVE_BUCKET.reset(token)


def record_stage_metric(name: str, value: float) -> None:
    """Record a numeric latency metric (such as ttft) if a collector is active."""
    bucket = _ACTIVE_BUCKET.get()
    if bucket is not None:
        bucket.set_metric(name, value)


def record_stage_meta(name: str, value: Any) -> None:
    """Attach metadata (such as cache_hit) if a stage collector is active."""
    bucket = _ACTIVE_BUCKET.get()
    if bucket is not None:
        bucket.set_meta(name, value)


@contextmanager
def timed_stage(name: str, input_data: Any = None) -> Iterator[Record]:
    """Open a Langfuse span for *name* and record elapsed ms when capturing."""
    start = time.perf_counter()
    with span(name, input_data) as record:
        try:
            yield record
        finally:
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            bucket = _ACTIVE_BUCKET.get()
            if bucket is not None:
                bucket.add_timing(name, elapsed_ms)


def _ignore(_: Any) -> None:
    return None


def tracing_enabled() -> bool:
    """True when Langfuse keys are configured and tracing is not switched off."""
    if os.getenv("LANGFUSE_TRACING_ENABLED", "true").lower() == "false":
        return False
    return bool(os.getenv("LANGFUSE_PUBLIC_KEY") and os.getenv("LANGFUSE_SECRET_KEY"))


@contextmanager
def span(name: str, input_data: Any = None) -> Iterator[Record]:
    """Trace a block of work. Yields a function that records the output."""
    if not tracing_enabled():
        yield _ignore
        return
    from langfuse import get_client

    with get_client().start_as_current_observation(
        as_type="span", name=name, input=input_data
    ) as observation:

        def record(output: Any) -> None:
            observation.update(output=output)

        yield record


@contextmanager
def generation(name: str, input_data: Any = None) -> Iterator[Record]:
    """Trace an LLM call. Yields a function that records the output."""
    if not tracing_enabled():
        yield _ignore
        return
    from langfuse import get_client

    with get_client().start_as_current_observation(
        as_type="generation", name=name, input=input_data
    ) as observation:

        def record(output: Any) -> None:
            observation.update(output=output)

        yield record


def flush() -> None:
    """Send any buffered traces (call on shutdown)."""
    if tracing_enabled():
        from langfuse import get_client

        get_client().flush()


class _Completer(Protocol):
    def complete(self, system: str, user: str) -> str: ...


class TracedLLM:
    """Wrap an LLM client so each call is recorded as a Langfuse generation."""

    def __init__(self, inner: _Completer) -> None:
        self._inner = inner

    def complete(self, system: str, user: str) -> str:
        with generation("llm.complete", {"system": system, "user": user}) as record:
            text = self._inner.complete(system, user)
            record(text)
            return text

    def stream_text(self, system: str, user: str) -> Iterator[str]:
        """Forward streaming calls with Langfuse generation tracing."""
        stream_fn = getattr(self._inner, "stream_text", None)
        if not callable(stream_fn):
            text = self.complete(system, user)
            if text:
                yield text
            return
        with generation("llm.stream", {"system": system, "user": user}) as record:
            collected: list[str] = []
            for piece in stream_fn(system, user):
                collected.append(str(piece))
                yield str(piece)
            record("".join(collected))

    def complete_with_image(
        self,
        prompt: str,
        image_bytes: bytes,
        mime_type: str = "image/png",
    ) -> str:
        """Forward multimodal calls if supported by the wrapped client."""
        image_fn = getattr(self._inner, "complete_with_image", None)
        if not callable(image_fn):
            raise NotImplementedError("Inner LLM client does not support vision calls.")
        with generation(
            "llm.complete_with_image",
            {"prompt": prompt, "mime_type": mime_type, "bytes": len(image_bytes)},
        ) as record:
            text = str(image_fn(prompt, image_bytes, mime_type=mime_type))
            record(text)
            return text
