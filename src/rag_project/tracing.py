"""Optional Langfuse tracing. Everything here is a no-op unless keys are set."""

from __future__ import annotations

import logging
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

    def snapshot(self) -> tuple[dict[str, float], dict[str, Any]]:
        """Return thread-safe copies of recorded stage timings and metadata."""
        with self._lock:
            return dict(self.timings_ms), dict(self.metadata)


RETRIEVAL_STAGES: tuple[str, ...] = (
    "embed_query",
    "vector_search",
    "bm25_search",
    "fusion",
    "rerank",
)
GEMINI_STAGES: tuple[str, ...] = ("rewrite", "generate")


def record_stage_timing(name: str, elapsed_ms: float) -> None:
    """Add *elapsed_ms* to stage *name* if a request timing bucket is active."""
    bucket = _ACTIVE_BUCKET.get()
    if bucket is not None:
        bucket.add_timing(name, elapsed_ms)


def summarize_stage_timings(
    bucket: _StageBucket, total_ms: float
) -> dict[str, float]:
    """Compute separate retrieval_ms and gemini_ms totals from a stage bucket."""
    timings, _meta = bucket.snapshot()
    if "vector_search" in timings or "bm25_search" in timings:
        retrieval_ms = sum(timings.get(stage, 0.0) for stage in RETRIEVAL_STAGES)
    else:
        retrieval_ms = timings.get("embed_query", 0.0) + timings.get("search_wall", 0.0)
    gemini_ms = sum(timings.get(stage, 0.0) for stage in GEMINI_STAGES)
    verify_ms = timings.get("verify", 0.0)
    return {
        "retrieval_ms": round(retrieval_ms, 1),
        "gemini_ms": round(gemini_ms, 1),
        "verify_ms": round(verify_ms, 1),
        "total_ms": round(total_ms, 1),
    }


def log_request_timing(
    req_logger: logging.Logger,
    *,
    endpoint: str,
    bucket: _StageBucket,
    started_at: float,
    workspace: str | None = None,
    cache_hit: bool | None = None,
) -> dict[str, float]:
    """Log retrieval and Gemini durations separately for a finished request."""
    elapsed_ms = (time.perf_counter() - started_at) * 1000.0
    summary = summarize_stage_timings(bucket, elapsed_ms)
    _timings, meta = bucket.snapshot()
    resolved_cache_hit = (
        bool(meta.get("answer_cache_hit", False))
        if cache_hit is None
        else cache_hit
    )
    req_logger.info(
        "request_timing endpoint=%s workspace=%s cache_hit=%s retrieval_ms=%.1f gemini_ms=%.1f verify_ms=%.1f total_ms=%.1f",
        endpoint,
        workspace or "default",
        resolved_cache_hit,
        summary["retrieval_ms"],
        summary["gemini_ms"],
        summary["verify_ms"],
        summary["total_ms"],
    )
    return summary


_ACTIVE_BUCKET: ContextVar[_StageBucket | None] = ContextVar(
    "rag_stage_bucket", default=None
)


@contextmanager
def use_stage_bucket(bucket: _StageBucket) -> Iterator[_StageBucket]:
    """Temporarily bind *bucket* to the active stage context in one thread step."""
    token = _ACTIVE_BUCKET.set(bucket)
    try:
        yield bucket
    finally:
        _ACTIVE_BUCKET.reset(token)


@contextmanager
def capture_stage_timings() -> Iterator[_StageBucket]:
    """Capture per-stage durations (ms) inside the current execution context."""
    bucket = _StageBucket()
    with use_stage_bucket(bucket):
        yield bucket


def iter_with_stage_timings(
    build_iterator: Callable[[], Iterator[str]],
    *,
    on_complete: Callable[[_StageBucket], Any] | None = None,
) -> Iterator[str]:
    """Drive a sync generator while re-binding one stage bucket per yielded item.

    Starlette's StreamingResponse advances sync generators across separate
    anyio worker context copies, so ContextVars set inside the generator do not
    persist across yields. Binding the bucket around each next() call preserves
    every stage timing without ever resetting a ContextVar across contexts.
    """
    bucket = _StageBucket()
    with use_stage_bucket(bucket):
        iterator = iter(build_iterator())
    try:
        while True:
            with use_stage_bucket(bucket):
                try:
                    item = next(iterator)
                except StopIteration:
                    break
            yield item
    finally:
        close_fn = getattr(iterator, "close", None)
        if callable(close_fn):
            with use_stage_bucket(bucket):
                close_fn()
        if on_complete is not None:
            on_complete(bucket)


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
