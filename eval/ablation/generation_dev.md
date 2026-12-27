# Generation Quality Evaluation (2026-12-27)

- **Dataset**: `eval/golden_v2.jsonl` (`dev` split, 30 questions)
- **Answer Model**: `gemini-3.5-flash-lite`
- **Judge / Fast Model**: `gemini-3.5-flash-lite`

| Config | Split | Faithfulness (verifier) | Answer Relevance | Refusal Accuracy | Unans Refusal | Avg LLM Calls | Avg Latency | p50 Latency |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `default_hybrid` | `dev` | 0.905 | 1.000 | 0.900 | 1.000 | 1.00 | 2551.1 ms | 1775.8 ms |
| `candidate_ctx` | `dev` | 0.911 | 1.000 | 0.867 | 1.000 | 1.00 | 1531.5 ms | 1353.2 ms |
| `candidate_ctx_rerank` | `dev` | 0.870 | 1.000 | 0.867 | 1.000 | 1.00 | 4736.5 ms | 4278.1 ms |
