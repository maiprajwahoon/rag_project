# Generation Quality Evaluation (2026-12-27)

- **Dataset**: `eval/golden_v2.jsonl` (`test` split, 70 questions)
- **Answer Model**: `gemini-3.5-flash-lite`
- **Judge / Fast Model**: `gemini-3.5-flash-lite`

| Config | Split | Faithfulness (verifier) | Answer Relevance | Refusal Accuracy | Unans Refusal | Avg LLM Calls | Avg Latency | p50 Latency |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `default_hybrid` | `test` | 0.870 | 1.000 | 0.829 | 1.000 | 1.00 | 2337.8 ms | 2097.9 ms |
| `candidate_ctx` | `test` | 0.855 | 1.000 | 0.800 | 1.000 | 1.00 | 2048.5 ms | 1666.1 ms |
| `candidate_ctx_mmr` | `test` | 0.864 | 1.000 | 0.857 | 1.000 | 1.00 | 2674.4 ms | 2556.8 ms |
