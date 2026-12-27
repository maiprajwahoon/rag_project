"""Deterministic claim-level groundedness verification against cited chunks."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from rag_project.ingestion.models import Chunk

_TOKEN_RE = re.compile(r"[a-z0-9]+")
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+|\n+")
_CITATION_MARKER_RE = re.compile(
    r"\[[a-zA-Z0-9_.:/\-]+(?:\s*,\s*[a-zA-Z0-9_.:/\-]+)*\]"
)

_STOPWORDS = frozenset(
    {
        "a",
        "about",
        "an",
        "and",
        "answer",
        "are",
        "as",
        "at",
        "based",
        "be",
        "been",
        "being",
        "by",
        "can",
        "contain",
        "contains",
        "could",
        "cover",
        "covered",
        "covers",
        "did",
        "do",
        "document",
        "documents",
        "does",
        "explains",
        "finding",
        "first",
        "for",
        "from",
        "had",
        "has",
        "have",
        "in",
        "include",
        "including",
        "into",
        "is",
        "it",
        "its",
        "may",
        "mention",
        "mentioned",
        "mentions",
        "more",
        "most",
        "of",
        "on",
        "or",
        "proper",
        "provided",
        "question",
        "questions",
        "regarding",
        "retrieved",
        "second",
        "section",
        "sections",
        "several",
        "should",
        "shows",
        "such",
        "text",
        "than",
        "that",
        "the",
        "their",
        "them",
        "there",
        "these",
        "they",
        "this",
        "to",
        "topic",
        "topics",
        "uploaded",
        "was",
        "were",
        "which",
        "while",
        "with",
        "would",
    }
)


@dataclass(frozen=True)
class ClaimVerification:
    """Verification status for a single sentence or claim in an answer."""

    sentence: str
    score: float
    supported: bool


@dataclass(frozen=True)
class GroundednessReport:
    """Summary of how strongly an answer's claims are grounded in its citations."""

    score: float
    verified_claims: int
    total_claims: int
    citation_scores: dict[str, float]
    claims: tuple[ClaimVerification, ...] = ()


def _content_tokens(text: str) -> set[str]:
    """Return non-stopword alphanumeric tokens (keeping all numeric tokens)."""
    tokens: set[str] = set()
    for tok in _TOKEN_RE.findall(text.lower()):
        if tok.isdigit() or (len(tok) >= 3 and tok not in _STOPWORDS):
            tokens.add(tok)
    return tokens


def compute_groundedness(
    answer: str,
    citations: Sequence[Chunk],
) -> GroundednessReport:
    """Score lexical claim overlap between *answer* and its cited *citations*."""
    if not answer.strip() or not citations:
        return GroundednessReport(
            score=0.0, verified_claims=0, total_claims=0, citation_scores={}
        )

    cleaned_answer = _CITATION_MARKER_RE.sub("", answer).strip()
    if not cleaned_answer:
        return GroundednessReport(
            score=0.0, verified_claims=0, total_claims=0, citation_scores={}
        )

    chunk_tokens_by_id = {
        c.chunk_id: _content_tokens(f"{c.heading_path}\n{c.text}") for c in citations
    }
    union_tokens: set[str] = set().union(*chunk_tokens_by_id.values())
    answer_tokens = _content_tokens(cleaned_answer)

    # Keep colon lead-ins (e.g. "The correct option is:\nA...") attached to their body.
    normalized_answer = re.sub(r":\s*\n+", ": ", cleaned_answer)
    claims = [
        line.strip(" -*\t")
        for line in _SENTENCE_SPLIT_RE.split(normalized_answer)
        if len(_content_tokens(line)) >= 2
    ]

    if not claims:
        overlap = (
            len(answer_tokens & union_tokens) / len(answer_tokens)
            if answer_tokens
            else 0.0
        )
        per_chunk = {
            cid: round(
                len(answer_tokens & toks) / len(answer_tokens)
                if answer_tokens
                else 0.0,
                3,
            )
            for cid, toks in chunk_tokens_by_id.items()
        }
        return GroundednessReport(
            score=round(overlap, 3),
            verified_claims=1 if overlap >= 0.4 else 0,
            total_claims=1 if answer_tokens else 0,
            citation_scores=per_chunk,
        )

    claim_ratios: list[float] = []
    verified_claims = 0
    claim_details: list[ClaimVerification] = []
    for claim in claims:
        tokens = _content_tokens(claim)
        if not tokens:
            continue
        ratio = len(tokens & union_tokens) / len(tokens)
        claim_ratios.append(ratio)
        supported = ratio >= 0.45
        if supported:
            verified_claims += 1
        claim_details.append(
            ClaimVerification(
                sentence=claim,
                score=round(min(1.0, ratio), 3),
                supported=supported,
            )
        )

    overall = sum(claim_ratios) / len(claim_ratios) if claim_ratios else 0.0
    per_chunk_scores = {
        cid: round(
            len(answer_tokens & toks) / len(answer_tokens) if answer_tokens else 0.0,
            3,
        )
        for cid, toks in chunk_tokens_by_id.items()
    }
    return GroundednessReport(
        score=round(min(1.0, overall), 3),
        verified_claims=verified_claims,
        total_claims=len(claim_ratios),
        citation_scores=per_chunk_scores,
        claims=tuple(claim_details),
    )
