"""Pydantic request and response models for Study Mode endpoints."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class StudyCitationOut(BaseModel):
    """A source chunk cited in a study item."""

    chunk_id: str
    source_path: str
    heading_path: str
    text: str
    page_number: int | None = None
    char_start: int | None = None
    char_end: int | None = None


class StudyPointOut(BaseModel):
    """A single exam answer point or example with verified citations."""

    text: str
    citations: list[StudyCitationOut]


class StudySectionOut(BaseModel):
    """A thematic section containing cited exam points."""

    heading: str = ""
    points: list[StudyPointOut] = Field(default_factory=list)


class StudyAnswerRequest(BaseModel):
    """Request body for POST /study/answer."""

    question: str = Field(min_length=3, max_length=1000)
    marks: Literal[3, 5, 10] = 5
    doc_ids: list[str] | None = None


class StudyAnswerResponse(BaseModel):
    """Exam-sized structured answer or not_covered flag with explanation."""

    question: str
    marks: Literal[3, 5, 10]
    status: Literal["covered", "not_covered"]
    explanation: str = ""
    definition: str = ""
    intro: str = ""
    sections: list[StudySectionOut] = Field(default_factory=list)
    example: StudyPointOut | None = None
    conclusion: str = ""
    citations: list[StudyCitationOut] = Field(default_factory=list)
    retrieval_scores: list[float] = Field(default_factory=list)


class RawStudyPoint(BaseModel):
    """Raw LLM output for a single point."""

    text: str
    citations: list[str] = Field(default_factory=list)


class RawStudySection(BaseModel):
    """Raw LLM output for a section."""

    heading: str = ""
    points: list[RawStudyPoint] = Field(default_factory=list)


class RawStudyAnswer(BaseModel):
    """Structured JSON expected from the study_v1 prompt."""

    covered: bool = True
    explanation: str = ""
    definition: str = ""
    intro: str = ""
    sections: list[RawStudySection] = Field(default_factory=list)
    example: RawStudyPoint | None = None
    conclusion: str = ""


CoverageStatus = Literal["covered", "partial", "not_covered"]


class StudyBankItem(BaseModel):
    """Coverage assessment for one parsed question-bank item."""

    index: int
    question: str
    status: CoverageStatus
    top_score: float = 0.0
    reason: str = ""
    matched_sources: list[str] = Field(default_factory=list)


class StudyBankResponse(BaseModel):
    """Coverage report across parsed question-bank questions (max 40)."""

    items: list[StudyBankItem]
    total_parsed: int
    truncated: bool = False
    summary: dict[str, int] = Field(default_factory=dict)


class StudyBankAnswerRequest(BaseModel):
    """Batch answer generation request (capped at 5 questions per call)."""

    questions: list[str] = Field(min_length=1, max_length=5)
    marks: Literal[3, 5, 10] = 5
    doc_ids: list[str] | None = None


class StudyBankAnswerResponse(BaseModel):
    """Batch response containing exam answers for up to 5 questions."""

    answers: list[StudyAnswerResponse]


QuizDifficulty = Literal["easy", "medium", "hard"]


class StudyQuizRequest(BaseModel):
    """Request body for POST /study/quiz."""

    n: int = Field(default=5, ge=1, le=10)
    difficulty: QuizDifficulty = "medium"
    doc_ids: list[str] | None = None


class StudyQuizQuestion(BaseModel):
    """A single citation-verified multiple-choice question."""

    question: str
    options: list[str] = Field(min_length=4, max_length=4)
    correct_index: int = Field(ge=0, le=3)
    explanation: str
    citations: list[StudyCitationOut]


class StudyQuizResponse(BaseModel):
    """Verified quiz payload including dropped count from verification."""

    questions: list[StudyQuizQuestion]
    dropped: int = 0
    requested: int
    difficulty: QuizDifficulty


class StudyFlashcardsRequest(BaseModel):
    """Request body for POST /study/flashcards."""

    n: int = Field(default=10, ge=1, le=20)
    doc_ids: list[str] | None = None


class StudyFlashcard(BaseModel):
    """A single citation-verified study flashcard."""

    id: str
    question: str
    answer: str
    citations: list[StudyCitationOut]


class StudyFlashcardsResponse(BaseModel):
    """Response payload for generated flashcards."""

    cards: list[StudyFlashcard]
    dropped: int = 0
    requested: int
