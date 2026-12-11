"""Gemini chat client with rate-limit backoff."""

from __future__ import annotations

import base64
import time
from collections.abc import Iterator
from typing import Any

from langchain_core.messages import HumanMessage
from langchain_google_genai import ChatGoogleGenerativeAI
from pydantic import SecretStr

from rag_project.config import get_settings

DEFAULT_MODEL = "gemini-3.5-flash-lite"


def to_text(content: str | list[Any]) -> str:
    """Flatten a LangChain message content (string or block list) to text."""
    if isinstance(content, str):
        return content
    parts: list[str] = []
    for part in content:
        if isinstance(part, str):
            parts.append(part)
        elif isinstance(part, dict) and part.get("type") == "text":
            parts.append(str(part.get("text", "")))
    return "".join(parts)


class GeminiClient:
    """LLMClient implementation backed by Google Gemini."""

    def __init__(
        self,
        model: str = DEFAULT_MODEL,
        max_attempts: int = 4,
        base_delay: float = 5.0,
        temperature: float | None = None,
        thinking_budget: int | None = None,
        max_output_tokens: int | None = None,
    ) -> None:
        key = get_settings().llm_api_key.get_secret_value()
        if not key:
            raise ValueError("LLM_API_KEY is empty. Set it in .env")
        self.model = model
        self.temperature = temperature
        self.thinking_budget = thinking_budget
        self.max_output_tokens = max_output_tokens
        kwargs: dict[str, Any] = {
            "model": model,
            "google_api_key": SecretStr(key),
            "timeout": 30.0,
            "max_retries": 1,
        }
        if temperature is not None:
            kwargs["temperature"] = temperature
        if thinking_budget is not None:
            if "gemini-3.5" in model:
                if thinking_budget <= 0:
                    kwargs["thinking_config"] = {"thinking_level": "minimal"}
            elif "gemini-2.5" in model or "gemini-3.1" in model:
                kwargs["thinking_budget"] = thinking_budget
        if max_output_tokens is not None and max_output_tokens > 0:
            kwargs["max_output_tokens"] = max_output_tokens
        self._llm = ChatGoogleGenerativeAI(**kwargs)
        self._max_attempts = max_attempts
        self._base_delay = base_delay

    def stream_text(self, system: str, user: str) -> Iterator[str]:
        """Yield text chunks incrementally from Gemini streaming responses."""
        messages = [("system", system), ("human", user)]
        for attempt in range(self._max_attempts):
            yielded = False
            try:
                for chunk in self._llm.stream(messages):
                    piece = to_text(chunk.content)
                    if piece:
                        yielded = True
                        yield piece
                return
            except Exception as exc:
                msg = str(exc)
                transient = (
                    "429" in msg
                    or "RESOURCE_EXHAUSTED" in msg
                    or "503" in msg
                    or "UNAVAILABLE" in msg
                )
                if yielded or not transient or attempt == self._max_attempts - 1:
                    raise
                time.sleep(self._base_delay * (2**attempt))

    def complete(self, system: str, user: str) -> str:
        """Send a system and user message, retrying on rate limits."""
        messages = [("system", system), ("human", user)]
        for attempt in range(self._max_attempts):
            try:
                return to_text(self._llm.invoke(messages).content)
            except Exception as exc:
                msg = str(exc)
                transient = (
                    "429" in msg
                    or "RESOURCE_EXHAUSTED" in msg
                    or "503" in msg
                    or "UNAVAILABLE" in msg
                )
                if not transient or attempt == self._max_attempts - 1:
                    raise
                time.sleep(self._base_delay * (2**attempt))
        raise RuntimeError("unreachable")

    def complete_with_image(
        self,
        prompt: str,
        image_bytes: bytes,
        mime_type: str = "image/png",
    ) -> str:
        """Send a multimodal prompt with an inline image, retrying on rate limits."""
        encoded = base64.b64encode(image_bytes).decode("ascii")
        message = HumanMessage(
            content=[
                {"type": "text", "text": prompt},
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{mime_type};base64,{encoded}"},
                },
            ]
        )
        for attempt in range(self._max_attempts):
            try:
                return to_text(self._llm.invoke([message]).content)
            except Exception as exc:
                msg = str(exc)
                transient = (
                    "429" in msg
                    or "RESOURCE_EXHAUSTED" in msg
                    or "503" in msg
                    or "UNAVAILABLE" in msg
                )
                if not transient or attempt == self._max_attempts - 1:
                    raise
                time.sleep(self._base_delay * (2**attempt))
        raise RuntimeError("unreachable")
