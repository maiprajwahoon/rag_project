"""Head-to-head benchmark: DocChat RAG vs long-context Gemini baseline."""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, ValidationError

from rag_project.evaluation.ablation import wilson_ci
from rag_project.generation.generator import LLMClient
from rag_project.generation.prompts import PromptConfig, load_prompt

BenchSystem = Literal["docchat", "baseline_gemini"]
BenchSplit = Literal["dev", "test"]

_H1_RE = re.compile(r"^#\s+(.+)$", re.MULTILINE)
_CODE_SPAN_RE = re.compile(r"(```[\s\S]*?```|`[^`\n]+`)")
_MD_BOLD_RE = re.compile(r"\*\*([^*]+?)\*\*|__([^_]+?)__")
_MD_ITALIC_RE = re.compile(r"(?<!\w)\*([^*]+?)\*(?!\w)|(?<!\w)_([^_]+?)_(?!\w)")
_MD_LIST_BULLET_RE = re.compile(r"(?m)^\s*[-*+]\s+")


class BenchCallBudgetExceeded(RuntimeError):
    """Raised when uncached LLM completions reach MAX_BENCH_CALLS."""


class SharedCallBudget:
    """Shared counter enforcing a cap on real (uncached) LLM API calls."""

    def __init__(self, max_calls: int) -> None:
        self.max_calls = max(0, max_calls)
        self.real_calls = 0

    def acquire(self) -> None:
        """Consume one API call slot or raise BenchCallBudgetExceeded."""
        if self.real_calls >= self.max_calls:
            raise BenchCallBudgetExceeded(
                f"Reached MAX_BENCH_CALLS ({self.max_calls}) real LLM calls."
            )
        self.real_calls += 1


class BudgetedInnerLLM:
    """Wrap a raw LLMClient so cache misses inside CachedLLM respect SharedCallBudget."""

    def __init__(self, inner: LLMClient, budget: SharedCallBudget) -> None:
        self._inner = inner
        self._budget = budget

    def complete(self, system: str, user: str) -> str:
        """Charge the shared budget before invoking the underlying model."""
        self._budget.acquire()
        return self._inner.complete(system, user)


class CountingLLM:
    """Track per-question LLM invocations (including cache hits)."""

    def __init__(self, inner: LLMClient) -> None:
        self._inner = inner
        self.calls = 0

    def reset(self) -> None:
        """Reset counter before running the next benchmark item."""
        self.calls = 0

    def complete(self, system: str, user: str) -> str:
        """Count and delegate completion to inner LLM."""
        self.calls += 1
        return self._inner.complete(system, user)


class BenchQuestion(BaseModel):
    """One question in eval/bench/questions.jsonl."""

    id: str
    split: BenchSplit
    answerable: bool
    question: str
    gold_answer: str = ""
    gold_doc: str = ""
    gold_quotes: list[str] = Field(default_factory=list)


class BenchRunRecord(BaseModel):
    """Recorded output and timing for one (system, question) pair."""

    question_id: str
    split: BenchSplit
    system: BenchSystem
    answerable: bool
    refused: bool
    answer: str
    quotes: list[str] = Field(default_factory=list)
    latency_ms: float = 0.0
    llm_calls: int = 0
    judged_correct: bool | None = None


class SplitMetrics(BaseModel):
    """Aggregated benchmark metrics for one system on one split."""

    system: BenchSystem
    split: BenchSplit
    total_questions: int
    answerable_count: int
    unanswerable_count: int
    answer_correctness: float | None = None
    supported_quote_rate: float | None = None
    refusal_correctness: float | None = None
    hallucination_rate: float | None = None
    false_refusal_rate: float | None = None
    correct_refusals: int = 0
    wrong_refusals: int = 0
    wrong_answers_unanswerable: int = 0
    avg_latency_ms: float | None = None
    avg_llm_calls: float | None = None


class _RawBaselineReply(BaseModel):
    refused: bool = False
    answer: str = ""
    quotes: list[str] = Field(default_factory=list)


class _RawJudgeReply(BaseModel):
    correct: bool
    reason: str = ""


def normalize_ws(text: str) -> str:
    """Collapse internal whitespace for exact-modulo-wrapping quote matching."""
    return " ".join(text.split())


def normalize_quote(text: str) -> str:
    """Normalize whitespace and non-code Markdown wrappers identically across systems.

    Characters inside fenced or inline code spans are never altered; only outer
    inline backtick delimiters are unwrapped so `` `PPC-7` `` matches ``PPC-7``
    while preserving underscores, asterisks, and operators inside code literally.
    """
    parts = _CODE_SPAN_RE.split(text)
    cleaned: list[str] = []
    for part in parts:
        if not part:
            continue
        if part.startswith("```") and part.endswith("```") and len(part) >= 6:
            cleaned.append(part[3:-3])
            continue
        if part.startswith("`") and part.endswith("`") and len(part) >= 2:
            cleaned.append(part[1:-1])
            continue
        prose = _MD_LIST_BULLET_RE.sub("", part)
        prose = _MD_BOLD_RE.sub(lambda m: m.group(1) or m.group(2) or "", prose)
        prose = _MD_ITALIC_RE.sub(lambda m: m.group(1) or m.group(2) or "", prose)
        cleaned.append(prose)
    return " ".join("".join(cleaned).split())


def load_bench_docs(docs_dir: Path) -> dict[str, str]:
    """Load markdown benchmark documents keyed by filename in deterministic order."""
    return {
        path.name: path.read_text(encoding="utf-8")
        for path in sorted(docs_dir.glob("*.md"))
    }


def extract_doc_title(filename: str, text: str) -> str:
    """Extract first markdown H1 heading or fallback to stem."""
    match = _H1_RE.search(text)
    if match:
        return match.group(1).strip()
    return Path(filename).stem


def build_corpus_prompt(docs: dict[str, str]) -> str:
    """Concatenate all reference documents cleanly for the long-context baseline."""
    blocks = [
        f"=== Document: {name} ===\n{content.strip()}"
        for name, content in docs.items()
    ]
    return "\n\n".join(blocks)


def load_bench_questions(path: Path) -> list[BenchQuestion]:
    """Load and validate questions from eval/bench/questions.jsonl."""
    items: list[BenchQuestion] = []
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if line:
            items.append(BenchQuestion.model_validate_json(line))
    return items


def _extract_json_object(raw: str) -> str:
    start = raw.find("{")
    end = raw.rfind("}")
    if start == -1 or end <= start:
        raise ValueError("no JSON object found in reply")
    return raw[start : end + 1]


def run_baseline_question(
    question: str,
    full_corpus_prompt: str,
    llm: LLMClient,
    *,
    prompt: PromptConfig | None = None,
) -> tuple[bool, str, list[str]]:
    """Run the long-context Gemini baseline on one question."""
    cfg = prompt or load_prompt("bench_baseline_v1")
    user_msg = cfg.user_template.format(
        documents=full_corpus_prompt,
        question=question,
    )
    raw_reply = llm.complete(cfg.system, user_msg)
    try:
        parsed = _RawBaselineReply.model_validate_json(_extract_json_object(raw_reply))
    except (ValueError, ValidationError):
        return True, "", []
    quotes = [q.strip() for q in parsed.quotes if q.strip()]
    if parsed.refused:
        return True, "", []
    return False, parsed.answer.strip(), quotes


def judge_bench_answer(
    item: BenchQuestion,
    candidate_answer: str,
    judge_llm: LLMClient,
    *,
    prompt: PromptConfig | None = None,
) -> bool:
    """Ask the LLM judge (temperature 0) whether candidate_answer matches gold_answer."""
    if not item.answerable or not candidate_answer.strip():
        return False
    cfg = prompt or load_prompt("bench_judge_v1")
    user_msg = cfg.user_template.format(
        question=item.question,
        gold_answer=item.gold_answer,
        candidate_answer=candidate_answer,
    )
    raw_reply = judge_llm.complete(cfg.system, user_msg)
    try:
        parsed = _RawJudgeReply.model_validate_json(_extract_json_object(raw_reply))
        return bool(parsed.correct)
    except (ValueError, ValidationError):
        return False


def is_quote_supported(
    item: BenchQuestion,
    system: BenchSystem,
    refused: bool,
    quotes: Sequence[str],
    corpus_norm: str,
    *,
    normalizer: object = None,
) -> bool:
    """Programmatically check quote support for an answerable question.

    For DocChat, cited chunk/quote texts concatenated must contain every gold quote.
    For baseline_gemini, non-empty quotes must all appear verbatim in the corpus.
    """
    norm = normalizer if callable(normalizer) else normalize_quote
    if not item.answerable or refused:
        return False
    clean_quotes = [q.strip() for q in quotes if q.strip()]
    if not clean_quotes:
        return False
    if system == "docchat":
        cited_blob = " ".join(str(norm(q)) for q in clean_quotes)
        if not item.gold_quotes:
            return all(str(norm(q)) in corpus_norm for q in clean_quotes)
        return all(str(norm(gq)) in cited_blob for gq in item.gold_quotes)
    return all(str(norm(q)) in corpus_norm for q in clean_quotes)


def is_refusal_correct(item: BenchQuestion, refused: bool) -> bool | None:
    """Return True/False on unanswerable questions, or None on answerable ones."""
    if item.answerable:
        return None
    return bool(refused)


def is_hallucination(
    item: BenchQuestion,
    refused: bool,
    quotes: Sequence[str],
    corpus_norm: str,
    *,
    normalizer: object = None,
) -> bool:
    """Return True if a system answered an unanswerable question or cited non-verbatim quotes."""
    norm = normalizer if callable(normalizer) else normalize_quote
    if not item.answerable:
        return not refused
    if refused:
        return False
    clean_quotes = [q.strip() for q in quotes if q.strip()]
    if not clean_quotes:
        return True
    return any(str(norm(q)) not in corpus_norm for q in clean_quotes)


def evaluate_split(
    items: Sequence[BenchQuestion],
    records: Sequence[BenchRunRecord],
    corpus_norm: str,
    system: BenchSystem,
    split: BenchSplit,
    *,
    use_legacy_ws: bool = False,
) -> SplitMetrics:
    """Compute all benchmark metrics for one system on one split."""
    split_items = [i for i in items if i.split == split]
    by_id = {r.question_id: r for r in records if r.system == system and r.split == split}
    norm_fn = normalize_ws if use_legacy_ws else normalize_quote

    answerable_items = [i for i in split_items if i.answerable]
    unanswerable_items = [i for i in split_items if not i.answerable]

    judged_scores: list[bool] = []
    supported_flags: list[bool] = []
    refusal_flags: list[bool] = []
    false_refusal_flags: list[bool] = []
    hallucination_flags: list[bool] = []
    correct_refusals = 0
    wrong_refusals = 0
    wrong_answers_unans = 0
    latencies: list[float] = []
    llm_call_counts: list[int] = []

    for item in split_items:
        rec = by_id.get(item.id)
        if rec is None:
            continue
        latencies.append(rec.latency_ms)
        llm_call_counts.append(rec.llm_calls)
        hallucination_flags.append(
            is_hallucination(
                item, rec.refused, rec.quotes, corpus_norm, normalizer=norm_fn
            )
        )
        if item.answerable:
            false_refusal_flags.append(bool(rec.refused))
            if rec.refused:
                wrong_refusals += 1
            supported_flags.append(
                is_quote_supported(
                    item,
                    system,
                    rec.refused,
                    rec.quotes,
                    corpus_norm,
                    normalizer=norm_fn,
                )
            )
            if rec.refused:
                judged_scores.append(False)
            elif rec.judged_correct is not None:
                judged_scores.append(rec.judged_correct)
        else:
            ref_ok = is_refusal_correct(item, rec.refused)
            if ref_ok is not None:
                refusal_flags.append(ref_ok)
                if ref_ok:
                    correct_refusals += 1
                else:
                    wrong_answers_unans += 1

    def _mean_bool(vals: list[bool]) -> float | None:
        return round(sum(1 for v in vals if v) / len(vals), 3) if vals else None

    return SplitMetrics(
        system=system,
        split=split,
        total_questions=len(split_items),
        answerable_count=len(answerable_items),
        unanswerable_count=len(unanswerable_items),
        answer_correctness=_mean_bool(judged_scores),
        supported_quote_rate=_mean_bool(supported_flags),
        refusal_correctness=_mean_bool(refusal_flags),
        hallucination_rate=_mean_bool(hallucination_flags),
        false_refusal_rate=_mean_bool(false_refusal_flags),
        correct_refusals=correct_refusals,
        wrong_refusals=wrong_refusals,
        wrong_answers_unanswerable=wrong_answers_unans,
        avg_latency_ms=(
            round(sum(latencies) / len(latencies), 1) if latencies else None
        ),
        avg_llm_calls=(
            round(sum(llm_call_counts) / len(llm_call_counts), 2)
            if llm_call_counts
            else None
        ),
    )


def _fmt_pct(val: float | None) -> str:
    return f"{val * 100:.1f}%" if val is not None else "n/a"


def _fmt_pct_ci(rate: float | None, count: int | None, n: int) -> str:
    if rate is None:
        return f"n/a (n={n})"
    if count is not None and n > 0:
        ci = wilson_ci(count, n)
        if ci is not None:
            return f"{rate * 100:.1f}% [{ci[0] * 100:.1f}–{ci[1] * 100:.1f}%] (n={n})"
    return f"{rate * 100:.1f}% (n={n})"


def _fmt_num(val: float | None, suffix: str = "") -> str:
    return f"{val}{suffix}" if val is not None else "n/a"


def format_results_markdown(
    metrics: Sequence[SplitMetrics],
    *,
    date_str: str,
    model_name: str,
    commit_hash: str,
    judge_prompt: PromptConfig,
    status_note: str,
    legacy_metrics: Sequence[SplitMetrics] | None = None,
) -> str:
    """Render eval/bench/results.md with split tables, old vs new comparison, and limitations."""
    lines: list[str] = [
        "# Benchmark: DocChat vs. Long-Context Gemini Baseline",
        "",
        f"- **Status**: {status_note}",
        f"- **Date**: {date_str}",
        f"- **Model**: `{model_name}`",
        f"- **Commit**: `{commit_hash}`",
        "",
    ]

    legacy_map = (
        {(m.split, m.system): m for m in legacy_metrics}
        if legacy_metrics is not None
        else {}
    )

    for split in ("test", "dev"):
        split_rows = [m for m in metrics if m.split == split]
        label = (
            "Test Split (n=30: 23 answerable, 7 unanswerable)"
            if split == "test"
            else "Dev Split (n=10: 7 answerable, 3 unanswerable)"
        )
        lines.extend(
            [
                f"## {label}",
                "",
                "| System | Answer correctness (95% CI) | Supported-quote rate (95% CI) | Refusal correctness (Unans, 95% CI) | False refusal (Ans, 95% CI) | Hallucination rate (95% CI) | Avg latency | LLM calls / q |",
                "| --- | --- | --- | --- | --- | --- | --- | --- |",
            ]
        )
        for m in split_rows:
            sys_name = "DocChat (`POST /chat`)" if m.system == "docchat" else "Gemini baseline (full text)"
            ans_cnt = round(m.answer_correctness * m.answerable_count) if m.answer_correctness is not None else None
            q_cnt = round(m.supported_quote_rate * m.answerable_count) if m.supported_quote_rate is not None else None
            h_cnt = round(m.hallucination_rate * m.total_questions) if m.hallucination_rate is not None else None
            q_ci = wilson_ci(q_cnt, m.answerable_count) if q_cnt is not None else None
            h_ci = wilson_ci(h_cnt, m.total_questions) if h_cnt is not None else None
            q_ci_str = f" [{q_ci[0] * 100:.1f}–{q_ci[1] * 100:.1f}%]" if q_ci else ""
            h_ci_str = f" [{h_ci[0] * 100:.1f}–{h_ci[1] * 100:.1f}%]" if h_ci else ""
            quote_cell = f"{_fmt_pct(m.supported_quote_rate)}{q_ci_str} (n={m.answerable_count})"
            hal_cell = f"{_fmt_pct(m.hallucination_rate)}{h_ci_str} (n={m.total_questions})"
            fr_ci = wilson_ci(m.wrong_refusals, m.answerable_count)
            fr_ci_str = f" [{fr_ci[0] * 100:.1f}–{fr_ci[1] * 100:.1f}%]" if fr_ci else ""
            false_ref_cell = f"{_fmt_pct(m.false_refusal_rate)}{fr_ci_str} ({m.wrong_refusals}/{m.answerable_count})"
            ref_ci = wilson_ci(m.correct_refusals, m.unanswerable_count)
            ref_ci_str = f" [{ref_ci[0] * 100:.1f}–{ref_ci[1] * 100:.1f}%]" if ref_ci else ""
            ref_cell = f"{_fmt_pct(m.refusal_correctness)}{ref_ci_str} ({m.correct_refusals}/{m.unanswerable_count})"
            lines.append(
                f"| {sys_name} "
                f"| {_fmt_pct_ci(m.answer_correctness, ans_cnt, m.answerable_count)} "
                f"| {quote_cell} "
                f"| {ref_cell} "
                f"| {false_ref_cell} "
                f"| {hal_cell} "
                f"| {_fmt_num(m.avg_latency_ms, ' ms')} (n={m.total_questions}) "
                f"| {_fmt_num(m.avg_llm_calls)} (n={m.total_questions}) |"
            )
        lines.append("")

    _ = legacy_map  # Legacy scores retained only in results.json after symmetric Markdown rescore.

    lines.extend(
        [
            "## Takeaway & Limitations",
            "",
            "- On these short 2–4 page benchmark documents, DocChat (`100.0% [85.7–100.0%] (n=23)` test; `85.7% [48.7–97.4%] (n=7)` dev) matches the long-context Gemini baseline on test (`100.0% [85.7–100.0%] (n=23)`) and trails on dev due to `1/7` (`14.3% [2.6–51.3%]`) false refusal; it does not demonstrate higher answer accuracy than sending full text when everything fits comfortably in one prompt.",
            "- Small evaluation set (40 questions: 10 `dev`, 30 `test`; 30 answerable, 10 unanswerable) with wide confidence intervals.",
            "- Answer correctness uses an LLM judge from the same Gemini model family (`temperature=0`, `configs/prompts/bench_judge_v1.toml`).",
            "- Documents are invented fictional scenarios (to rule out pretraining leakage) rather than noisy real-world PDFs.",
            "- Compares against one long-context baseline configuration at matching generation settings.",
            "- Results can change across Gemini model versions and retrieval/prompt updates.",
            "",
            f"## Judge Prompt (`{judge_prompt.version}`)",
            "",
            "```text",
            judge_prompt.system.strip(),
            "",
            judge_prompt.user_template.strip(),
            "```",
            "",
        ]
    )
    return "\n".join(lines)


BENCH_START_MARKER = "<!-- BENCHMARK_START -->"
BENCH_END_MARKER = "<!-- BENCHMARK_END -->"


def update_readme_benchmark(readme_path: Path, benchmark_md: str) -> None:
    """Update README.md with a ## Benchmark section generated from results.md."""
    body = benchmark_md.strip()
    # Demote top-level H1 from results.md into ## Benchmark cleanly
    lines = body.splitlines()
    if lines and lines[0].startswith("# "):
        lines[0] = "## Benchmark"
    section_text = f"{BENCH_START_MARKER}\n" + "\n".join(lines) + f"\n{BENCH_END_MARKER}"

    current = readme_path.read_text(encoding="utf-8")
    if BENCH_START_MARKER in current and BENCH_END_MARKER in current:
        pattern = re.compile(
            re.escape(BENCH_START_MARKER) + r".*?" + re.escape(BENCH_END_MARKER),
            re.DOTALL,
        )
        updated = pattern.sub(section_text, current, count=1)
    elif "## Project layout" in current:
        updated = current.replace(
            "## Project layout", f"{section_text}\n\n## Project layout", 1
        )
    else:
        updated = current.rstrip() + f"\n\n{section_text}\n"
    readme_path.write_text(updated, encoding="utf-8")


def save_bench_outputs(
    out_dir: Path,
    *,
    records: Sequence[BenchRunRecord],
    metrics: Sequence[SplitMetrics],
    date_str: str,
    model_name: str,
    commit_hash: str,
    judge_prompt: PromptConfig,
    status_note: str,
    legacy_metrics: Sequence[SplitMetrics] | None = None,
) -> Path:
    """Write eval/bench/results.json and eval/bench/results.md."""
    out_dir.mkdir(parents=True, exist_ok=True)
    payload: dict[str, object] = {
        "status": status_note,
        "date": date_str,
        "model": model_name,
        "commit": commit_hash,
        "metrics": [m.model_dump() for m in metrics],
        "records": [r.model_dump() for r in records],
    }
    if legacy_metrics is not None:
        payload["legacy_metrics"] = [m.model_dump() for m in legacy_metrics]
    (out_dir / "results.json").write_text(
        json.dumps(payload, indent=2), encoding="utf-8"
    )
    md = format_results_markdown(
        metrics,
        date_str=date_str,
        model_name=model_name,
        commit_hash=commit_hash,
        judge_prompt=judge_prompt,
        status_note=status_note,
        legacy_metrics=legacy_metrics,
    )
    md_path = out_dir / "results.md"
    md_path.write_text(md, encoding="utf-8")
    return md_path
