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
    retrieval_score: float | None = None
    retrieval_rank: int | None = None
    page_number: int | None = None
    char_start: int | None = None
    char_end: int | None = None


class SourceChunkSpan(BaseModel):
    """A chunk positioned inside its reconstructed page or section text."""

    chunk_id: str
    chunk_index: int
    heading_path: str
    page_number: int | None = None
    char_start: int | None = None
    char_end: int | None = None
    local_start: int
    local_end: int
    text: str


class DocumentSourceBlock(BaseModel):
    """One logical page (for PDFs) or section (for unpaged files) of a source doc."""

    key: str
    page_number: int | None = None
    heading_path: str
    text: str
    chunks: list[SourceChunkSpan] = Field(default_factory=list)


class DocumentSourceResponse(BaseModel):
    """Full source view payload for 'Open source' passage highlighting."""

    doc_id: str
    filename: str
    has_pages: bool
    has_pdf: bool = False
    blocks: list[DocumentSourceBlock] = Field(default_factory=list)


class GalaxyDocumentOption(BaseModel):
    """Document metadata available in the Idea Galaxy filter bar."""

    doc_id: str
    filename: str
    chunks: int


class GalaxyClusterOut(BaseModel):
    """One deterministic topic cluster inside the 3D Idea Galaxy."""

    cluster_id: int
    label: str
    color: str
    count: int


class GalaxyGroupOut(BaseModel):
    """One document rendered as its own distinct 3D star cluster/galaxy."""

    doc_id: str
    filename: str
    color: str
    granularity: Literal["sentence", "chunk"]
    chunk_count: int
    star_count: int
    center_x: float
    center_y: float
    center_z: float
    radius: float


class GalaxyStarOut(BaseModel):
    """Single 3D point representing a document chunk or sentence."""

    star_id: str
    chunk_id: str
    doc_id: str
    filename: str
    heading_path: str
    page_number: int | None = None
    char_start: int | None = None
    char_end: int | None = None
    text: str
    highlight: str
    x: float
    y: float
    z: float
    cluster_id: int
    cluster_label: str
    color: str
    score: float | None = None
    matched: bool = False


class GalaxyResponse(BaseModel):
    """3D Idea Galaxy payload returned by GET /galaxy."""

    granularity: Literal["sentence", "chunk"]
    total_chunks: int
    total_stars: int
    query: str | None = None
    documents: list[GalaxyDocumentOption] = Field(default_factory=list)
    galaxies: list[GalaxyGroupOut] = Field(default_factory=list)
    clusters: list[GalaxyClusterOut] = Field(default_factory=list)
    stars: list[GalaxyStarOut] = Field(default_factory=list)


class ChatRequest(BaseModel):
    """A chat request against uploaded session documents."""

    question: str = Field(min_length=1, max_length=1000)
    workspace: Literal["uploads"] = "uploads"
    doc_ids: list[str] | None = None
    history: list[ChatMessage] = Field(default_factory=list, max_length=6)
    allow_general: bool = False


class ReplayCandidateOut(BaseModel):
    """One real candidate chunk recorded during a retrieval stage."""

    chunk_id: str
    filename: str
    page_number: int | None = None
    heading_path: str = ""
    score: float
    score_label: str = ""


class ReplayStageOut(BaseModel):
    """One logged stage from retrieval/generation for client-side replay."""

    id: str
    label: str
    detail: str
    candidates: list[ReplayCandidateOut] = Field(default_factory=list)


class ReplayTraceOut(BaseModel):
    """Exact logged trace of retrieval candidates, stages, and final sources."""

    stages: list[ReplayStageOut] = Field(default_factory=list)
    sent_chunk_ids: list[str] = Field(default_factory=list)
    cited_chunk_ids: list[str] = Field(default_factory=list)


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
    replay_trace: ReplayTraceOut | None = None
