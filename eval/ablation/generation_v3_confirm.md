# Generation Quality Evaluation (2026-12-27)

- **Dataset**: `eval/golden_v3_confirm.jsonl` (`test` split, n=35 questions)
- **Answer Model**: `gemini-3.5-flash-lite`
- **Judge / Fast Model**: `gemini-3.5-flash-lite`

| Config | Split | Faithfulness | Answer Relevance | Refusal Accuracy (95% CI) | Correct Refusals (Unans) | Wrong Refusals (Ans) | Wrong Ans (Unans) | Avg LLM Calls | Avg Latency | p50 Latency (95% CI) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `candidate_ctx` | `test` | 0.854 (n=27) | 1.000 (n=27) | 0.971 [0.855–0.995] (n=35) | 1.000 (7/7) [0.646–1.000] | 1/28 | 0/7 | 1.00 (n=35) | 2422.5 ms (n=35) | 1589.3 ms [1312.6–2315.4] (n=35) |
