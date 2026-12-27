"""Pydantic request and response models for the HTTP API."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class AskRequest(BaseModel):
    """A question about the FastAPI documentation."""

    question: str = Field(min_length=3, max_length=1000)


class CitationOut(BaseModel):
    """A source chunk that supports an answer from /ask."""

    chunk_id: str
    source_path: str
    heading_path: str


class AskResponse(BaseModel):
    """A cited answer, or a refusal with its reason."""

    answer: str
    refused: bool
    refusal_reason: str | None
    attempts: int
    retrieval_scores: list[float]
    citations: list[CitationOut]


DocumentIndexingStatus = Literal["processing", "ready", "failed"]


class UploadResponse(BaseModel):
    """Metadata returned after uploading and indexing a user document."""

    doc_id: str
    filename: str
    chunks: int
    deduplicated: bool = False
    replaced: bool = False
    status: DocumentIndexingStatus = "ready"


class DocumentSummary(BaseModel):
    """Summary of an uploaded document stored in a session."""

    doc_id: str
    filename: str
    chunks: int
    uploaded_at: str
    content_hash: str | None = None
    status: DocumentIndexingStatus = "ready"
    progress: int = 100
    error: str | None = None


class IndexingStatusResponse(BaseModel):
    """Progress and indexing status for a background or stored document."""

    doc_id: str
    filename: str
    status: DocumentIndexingStatus
    progress: int = Field(ge=0, le=100)
    chunks: int = 0
    error: str | None = None


class ChatMessage(BaseModel):
    """A single turn in a conversation history."""

    role: Literal["user", "assistant"]
    content: str


class ChatCitationOut(BaseModel):
    """A source chunk supporting a /chat answer, including preview text."""

    chunk_id: str
    source_path: str
    heading_path: str
    text: str
    score: float | None = None


class ChatRequest(BaseModel):
    """A chat request against either uploaded documents or FastAPI docs."""

    question: str = Field(min_length=1, max_length=1000)
    workspace: Literal["uploads", "fastapi"] = "uploads"
    doc_ids: list[str] | None = None
    history: list[ChatMessage] = Field(default_factory=list, max_length=6)
    mode: Literal["auto", "standard", "exhaustive"] = "auto"
    allow_general: bool = False


class ChatResponse(BaseModel):
    """A cited chat answer, or a refusal with its reason."""

    answer: str
    refused: bool
    refusal_reason: str | None
    attempts: int
    retrieval_scores: list[float]
    citations: list[ChatCitationOut]
    groundedness_score: float | None = None
    search_mode: str = "hybrid"
