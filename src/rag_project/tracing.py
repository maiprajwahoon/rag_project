"""Optional Langfuse tracing. Everything here is a no-op unless keys are set."""

from __future__ import annotations

import os
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any, Protocol

from dotenv import load_dotenv

load_dotenv()

Record = Callable[[Any], None]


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
