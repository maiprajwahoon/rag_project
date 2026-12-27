"""Unit tests for head-to-head benchmark scoring, split handling, and cache resume."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from rag_project.evaluation.bench import (
    BenchCallBudgetExceeded,
    BenchQuestion,
    BenchRunRecord,
    BudgetedInnerLLM,
    SharedCallBudget,
    evaluate_split,
    format_results_markdown,
    is_hallucination,
    is_quote_supported,
    is_refusal_correct,
    judge_bench_answer,
    load_bench_docs,
    load_bench_questions,
    normalize_quote,
    normalize_ws,
    run_baseline_question,
    update_readme_benchmark,
)
from rag_project.evaluation.generation_eval import CachedLLM
from rag_project.generation.prompts import load_prompt


class _FakeLLM:
    def __init__(self, replies: list[str] | None = None) -> None:
        self.replies = list(replies or [])
        self.calls: list[tuple[str, str]] = []

    def complete(self, system: str, user: str) -> str:
        self.calls.append((system, user))
        if self.replies:
            return self.replies.pop(0)
        return json.dumps({"refused": True, "answer": "", "quotes": []})


def test_bench_dataset_counts_and_verbatim_quotes() -> None:
    """Dataset has 40 items (10 dev / 30 test, 30 answerable / 10 unanswerable) and exact quotes."""
    docs = load_bench_docs(Path("eval/bench/docs"))
    questions = load_bench_questions(Path("eval/bench/questions.jsonl"))
    assert len(docs) == 3
    assert len(questions) == 40
    assert sum(1 for q in questions if q.split == "dev") == 10
    assert sum(1 for q in questions if q.split == "test") == 30
    assert sum(1 for q in questions if q.answerable) == 30
    assert sum(1 for q in questions if not q.answerable) == 10

    full_corpus = normalize_ws("\n".join(docs.values()))
    for q in questions:
        if q.answerable:
            assert q.gold_quotes, f"{q.id} missing gold_quotes"
            for quote in q.gold_quotes:
                assert normalize_ws(quote) in full_corpus, f"{q.id}: {quote}"


def test_quote_matching_for_docchat_and_baseline() -> None:
    """DocChat matches cited chunks against gold quotes; baseline checks verbatim corpus match."""
    corpus_norm = normalize_ws(
        "The shift differential for K9-Delta is 418 Credits per rotation. "
        "Solvent M-19 must be chilled to 4.0 C."
    )
    multi_item = BenchQuestion(
        id="q1",
        split="test",
        answerable=True,
        question="Compare differential and temp",
        gold_answer="418 Credits and 4.0 C",
        gold_quotes=[
            "differential for K9-Delta is 418 Credits",
            "Solvent M-19 must be chilled to 4.0 C.",
        ],
    )

    # DocChat passes only when BOTH gold quotes are present in cited chunks
    assert (
        is_quote_supported(
            multi_item,
            "docchat",
            refused=False,
            quotes=[
                "Chunk A: The shift differential for K9-Delta is 418 Credits per rotation.",
                "Chunk B: Solvent M-19 must be chilled to 4.0 C.",
            ],
            corpus_norm=corpus_norm,
        )
        is True
    )
    assert (
        is_quote_supported(
            multi_item,
            "docchat",
            refused=False,
            quotes=["Chunk A: The shift differential for K9-Delta is 418 Credits."],
            corpus_norm=corpus_norm,
        )
        is False
    )

    # Baseline passes when non-empty quotes appear verbatim in corpus
    assert (
        is_quote_supported(
            multi_item,
            "baseline_gemini",
            refused=False,
            quotes=["K9-Delta is 418 Credits per rotation."],
            corpus_norm=corpus_norm,
        )
        is True
    )
    assert (
        is_quote_supported(
            multi_item,
            "baseline_gemini",
            refused=False,
            quotes=["Fabricated quote not in document."],
            corpus_norm=corpus_norm,
        )
        is False
    )


def test_refusal_correctness_and_hallucination_logic() -> None:
    """Hallucination triggers on answered unanswerables or ungrounded/missing quotes."""
    corpus_norm = normalize_ws("Exact sentence inside document.")
    ans = BenchQuestion(
        id="a1",
        split="dev",
        answerable=True,
        question="Q?",
        gold_answer="Exact",
        gold_quotes=["Exact sentence inside document."],
    )
    unans = BenchQuestion(id="u1", split="dev", answerable=False, question="Missing?")

    assert is_refusal_correct(ans, refused=True) is None
    assert is_refusal_correct(unans, refused=True) is True
    assert is_refusal_correct(unans, refused=False) is False

    raw_doc = (
        "- **Violet Strip**: Use `PPC-7` and `foo_bar * 2` when stirring **two stalls**."
    )
    stripped = (
        "Violet Strip: Use PPC-7 and foo_bar * 2 when stirring two stalls."
    )
    broken_code = (
        "Violet Strip: Use PPC-7 and foobar2 when stirring two stalls."
    )
    norm_doc = normalize_quote(raw_doc)
    assert normalize_quote(stripped) == norm_doc
    assert normalize_quote(broken_code) != norm_doc
    assert "foo_bar * 2" in norm_doc
    code_item = BenchQuestion(
        id="q_code",
        split="test",
        answerable=True,
        question="Check quote",
        gold_quotes=[raw_doc],
    )
    assert (
        is_quote_supported(
            code_item,
            "baseline_gemini",
            refused=False,
            quotes=[stripped],
            corpus_norm=norm_doc,
        )
        is True
    )
    assert (
        is_quote_supported(
            code_item, "docchat", refused=False, quotes=[stripped], corpus_norm=norm_doc
        )
        is True
    )
    assert (
        is_hallucination(
            code_item, refused=False, quotes=[broken_code], corpus_norm=norm_doc
        )
        is True
    )

    assert is_hallucination(unans, refused=True, quotes=[], corpus_norm=corpus_norm) is False
    assert is_hallucination(unans, refused=False, quotes=[], corpus_norm=corpus_norm) is True
    assert is_hallucination(ans, refused=True, quotes=[], corpus_norm=corpus_norm) is False
    assert is_hallucination(ans, refused=False, quotes=[], corpus_norm=corpus_norm) is True
    assert (
        is_hallucination(
            ans,
            refused=False,
            quotes=["Sentence NOT in document."],
            corpus_norm=corpus_norm,
        )
        is True
    )
    assert (
        is_hallucination(
            ans,
            refused=False,
            quotes=["Exact sentence inside document."],
            corpus_norm=corpus_norm,
        )
        is False
    )


def test_split_isolation_baseline_judge_and_readme_generation(tmp_path: Path) -> None:
    """evaluate_split keeps dev and test independent and renders README sections idempotently."""
    corpus_norm = normalize_ws("Bylaw 1 costs 24 BHM. Reagent holds at 3.0 C.")
    items = [
        BenchQuestion(
            id="d1",
            split="dev",
            answerable=True,
            question="Dev Q",
            gold_answer="24 BHM",
            gold_quotes=["Bylaw 1 costs 24 BHM."],
        ),
        BenchQuestion(
            id="t1",
            split="test",
            answerable=True,
            question="Test Q",
            gold_answer="3.0 C",
            gold_quotes=["Reagent holds at 3.0 C."],
        ),
        BenchQuestion(
            id="t2",
            split="test",
            answerable=False,
            question="Test Unans",
        ),
    ]
    records = [
        BenchRunRecord(
            question_id="d1",
            split="dev",
            system="docchat",
            answerable=True,
            refused=False,
            answer="24 BHM",
            quotes=["Bylaw 1 costs 24 BHM."],
            latency_ms=100.0,
            llm_calls=1,
            judged_correct=True,
        ),
        BenchRunRecord(
            question_id="t1",
            split="test",
            system="docchat",
            answerable=True,
            refused=True,
            answer="",
            quotes=[],
            latency_ms=80.0,
            llm_calls=1,
            judged_correct=False,
        ),
        BenchRunRecord(
            question_id="t2",
            split="test",
            system="docchat",
            answerable=False,
            refused=True,
            answer="",
            quotes=[],
            latency_ms=90.0,
            llm_calls=1,
        ),
    ]

    dev_m = evaluate_split(items, records, corpus_norm, "docchat", "dev")
    test_m = evaluate_split(items, records, corpus_norm, "docchat", "test")
    assert dev_m.answer_correctness == 1.0
    assert test_m.answer_correctness == 0.0
    assert test_m.refusal_correctness == 1.0
    assert test_m.hallucination_rate == 0.0

    # Baseline and judge helpers parse JSON cleanly
    fake_base = _FakeLLM(
        [json.dumps({"refused": False, "answer": "3.0 C", "quotes": ["Reagent holds at 3.0 C."]})]
    )
    refused, ans, quotes = run_baseline_question("Test Q", corpus_norm, fake_base)
    assert refused is False and ans == "3.0 C" and quotes == ["Reagent holds at 3.0 C."]

    fake_judge = _FakeLLM([json.dumps({"correct": True, "reason": "Exact value."})])
    assert judge_bench_answer(items[1], ans, fake_judge) is True

    md = format_results_markdown(
        [dev_m, test_m],
        date_str="2026-12-11",
        model_name="gemini-fake",
        commit_hash="abc1234",
        judge_prompt=load_prompt("bench_judge_v1"),
        status_note="Completed",
    )
    assert "Limitations" in md
    assert "gemini-fake" in md

    readme = tmp_path / "README.md"
    readme.write_text("# Title\n\n## Project layout\n", encoding="utf-8")
    update_readme_benchmark(readme, md)
    update_readme_benchmark(readme, md)
    content = readme.read_text(encoding="utf-8")
    assert content.count("<!-- BENCHMARK_START -->") == 1
    assert "## Benchmark" in content


def test_resume_from_cache_and_max_bench_calls_guard(tmp_path: Path) -> None:
    """CachedLLM resumes without spending budget on hits and stops at MAX_BENCH_CALLS."""
    cache_file = tmp_path / "bench_cache.json"
    fake1 = _FakeLLM(["reply-1", "reply-2", "reply-3"])
    budget1 = SharedCallBudget(max_calls=2)
    cached1 = CachedLLM(BudgetedInnerLLM(fake1, budget1), cache_path=cache_file)

    assert cached1.complete("sys", "q1") == "reply-1"
    assert cached1.complete("sys", "q2") == "reply-2"
    # Re-asking q1 hits cache and costs 0 budget
    assert cached1.complete("sys", "q1") == "reply-1"
    assert budget1.real_calls == 2
    assert len(fake1.calls) == 2

    # Uncached q3 hits SharedCallBudget cap
    with pytest.raises(BenchCallBudgetExceeded):
        cached1.complete("sys", "q3")

    # Resuming with a new process/CachedLLM uses cached q1/q2 cleanly and completes q3
    fake2 = _FakeLLM(["reply-3"])
    budget2 = SharedCallBudget(max_calls=1)
    cached2 = CachedLLM(BudgetedInnerLLM(fake2, budget2), cache_path=cache_file)
    assert cached2.complete("sys", "q1") == "reply-1"
    assert cached2.complete("sys", "q2") == "reply-2"
    assert budget2.real_calls == 0
    assert cached2.complete("sys", "q3") == "reply-3"
    assert budget2.real_calls == 1
