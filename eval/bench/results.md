# Benchmark: DocChat vs. Long-Context Gemini Baseline

- **Status**: Completed (40 questions, 154 uncached calls)
- **Date**: 2026-12-11
- **Model**: `gemini-3.5-flash-lite`
- **Commit**: `6c3d85f`

## Test Split (n=30: 23 answerable, 7 unanswerable)

| System | Answer correctness (95% CI) | Supported-quote rate (95% CI) | Refusal correctness (Unans, 95% CI) | False refusal (Ans, 95% CI) | Hallucination rate (95% CI) | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DocChat (`POST /chat`) | 100.0% [85.7–100.0%] (n=23) | 100.0% [85.7–100.0%] (n=23) | 100.0% [64.6–100.0%] (7/7) | 0.0% [0.0–14.3%] (0/23) | 0.0% [0.0–11.4%] (n=30) | 4984.3 ms (n=30) | 1.37 (n=30) |
| Gemini baseline (full text) | 100.0% [85.7–100.0%] (n=23) | 100.0% [85.7–100.0%] (n=23) | 100.0% [64.6–100.0%] (7/7) | 0.0% [0.0–14.3%] (0/23) | 0.0% [0.0–11.4%] (n=30) | 5730.1 ms (n=30) | 1.0 (n=30) |

## Dev Split (n=10: 7 answerable, 3 unanswerable)

| System | Answer correctness (95% CI) | Supported-quote rate (95% CI) | Refusal correctness (Unans, 95% CI) | False refusal (Ans, 95% CI) | Hallucination rate (95% CI) | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DocChat (`POST /chat`) | 85.7% [48.7–97.4%] (n=7) | 85.7% [48.7–97.4%] (n=7) | 100.0% [43.8–100.0%] (3/3) | 14.3% [2.6–51.3%] (1/7) | 0.0% [0.0–27.8%] (n=10) | 4662.2 ms (n=10) | 1.5 (n=10) |
| Gemini baseline (full text) | 100.0% [64.6–100.0%] (n=7) | 100.0% [64.6–100.0%] (n=7) | 100.0% [43.8–100.0%] (3/3) | 0.0% [0.0–35.4%] (0/7) | 0.0% [0.0–27.8%] (n=10) | 2968.8 ms (n=10) | 1.0 (n=10) |

## Takeaway & Limitations

- On these short 2–4 page benchmark documents, DocChat (`100.0% [85.7–100.0%] (n=23)` test; `85.7% [48.7–97.4%] (n=7)` dev) matches the long-context Gemini baseline on test (`100.0% [85.7–100.0%] (n=23)`) and trails on dev due to `1/7` (`14.3% [2.6–51.3%]`) false refusal; it does not demonstrate higher answer accuracy than sending full text when everything fits comfortably in one prompt.
- Small evaluation set (40 questions: 10 `dev`, 30 `test`; 30 answerable, 10 unanswerable) with wide confidence intervals.
- Answer correctness uses an LLM judge from the same Gemini model family (`temperature=0`, `configs/prompts/bench_judge_v1.toml`).
- Documents are invented fictional scenarios (to rule out pretraining leakage) rather than noisy real-world PDFs.
- Compares against one long-context baseline configuration at matching generation settings.
- Results can change across Gemini model versions and retrieval/prompt updates.

## Judge Prompt (`bench_judge_v1`)

```text
You are an impartial answer correctness judge.
Compare a candidate answer against a reference gold answer for a question.
Mark "correct": true ONLY if the candidate answer accurately captures the key facts, entities, and numbers in the gold answer without contradicting them. Ignore formatting differences.
Reply with ONLY one valid JSON object:
{"correct": true, "reason": "brief 1-sentence reason"}

Question: {question}

Gold answer: {gold_answer}

Candidate answer: {candidate_answer}

JSON reply:
```
