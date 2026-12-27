# Generation Quality Evaluation (2026-12-27)

- **Dataset**: `eval/golden_v2.jsonl` (`dev` split, n=30 questions)
- **Answer Model**: `gemini-3.5-flash-lite`
- **Judge / Fast Model**: `gemini-3.5-flash-lite`

| Config | Split | Faithfulness | Answer Relevance | Refusal Accuracy (95% CI) | Correct Refusals (Unans) | Wrong Refusals (Ans) | Wrong Ans (Unans) | Avg LLM Calls | Avg Latency | p50 Latency (95% CI) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `default_hybrid` | `dev` | 0.905 (n=22) | 1.000 (n=22) | 0.900 [0.744–0.965] (n=30) | 1.000 (5/5) [0.566–1.000] | 3/25 | 0/5 | 1.00 (n=30) | 210.3 ms (n=30) | 194.6 ms [177.4–207.5] (n=30) |
| `candidate_ctx` | `dev` | 0.911 (n=21) | 1.000 (n=21) | 0.867 [0.703–0.947] (n=30) | 1.000 (5/5) [0.566–1.000] | 4/25 | 0/5 | 1.00 (n=30) | 202.7 ms (n=30) | 171.5 ms [157.8–183.4] (n=30) |
| `candidate_ctx_rerank` | `dev` | 0.870 (n=21) | 1.000 (n=21) | 0.867 [0.703–0.947] (n=30) | 1.000 (5/5) [0.566–1.000] | 4/25 | 0/5 | 1.00 (n=30) | 4028.8 ms (n=30) | 3948.0 ms [3732.0–4221.6] (n=30) |
