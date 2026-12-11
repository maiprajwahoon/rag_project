# Benchmark: DocChat vs. Long-Context Gemini Baseline

- **Status**: Completed (40 questions, 140 uncached calls; cached resume ready)
- **Date**: 2026-12-11
- **Model**: `gemini-3.5-flash-lite`
- **Commit**: `6c3d85f`

## Test Split (30 questions)

| System | Answer correctness | Supported-quote rate | Refusal correctness | Hallucination rate | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- |
| DocChat (`POST /chat`) | 100.0% | 100.0% | 100.0% | 0.0% | 4984.3 ms | 1.37 |
| Gemini baseline (full text) | 100.0% | 65.2% | 100.0% | 26.7% | 6831.9 ms | 1.0 |

## Dev Split (10 questions)

| System | Answer correctness | Supported-quote rate | Refusal correctness | Hallucination rate | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- |
| DocChat (`POST /chat`) | 85.7% | 85.7% | 100.0% | 0.0% | 4662.2 ms | 1.5 |
| Gemini baseline (full text) | 100.0% | 71.4% | 100.0% | 20.0% | 2968.8 ms | 1.0 |

## Limitations

- Small evaluation set (40 questions: 10 `dev`, 30 `test`; 30 answerable, 10 unanswerable).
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
