# Held-Out Confirmation Set: `eval/golden_v3_confirm.jsonl`

- **Review Status**: **COMPLETED (one-shot held-out confirmation)** — audited set run once against frozen defaults (`ENABLE_CONTEXTUAL_PREFIX=true`, all other technique flags `false`) with **zero post-run tuning**.
- **Size**: 35 questions (`28` answerable across previously unused FastAPI docs pages, `7` unanswerable)
- **Overlap Check**: Zero expected pages overlap with `eval/golden.jsonl` or `eval/golden_v2.jsonl`.

## Run Command (Reproducible via `eval/cache`)

```powershell
uv run python -u scripts/eval_quality.py --qdrant-url http://127.0.0.1:6333 --golden eval/golden_v3_confirm.jsonl --split test --configs candidate_ctx --out eval/ablation/generation_v3_confirm.md --json-out eval/ablation/generation_v3_confirm.json
```

## Recorded Results (Verbatim from `eval/ablation/generation_v3_confirm.md`)

- **Model**: `gemini-3.5-flash-lite` (answer & judge)
- **Faithfulness**: `0.854` (`n=27` answered questions)
- **Answer Relevance**: `1.000` (`n=27`)
- **Refusal Accuracy (95% Wilson CI)**: `0.971 [0.855–0.995]` (`n=35`)
- **Correct Refusals (Unanswerable)**: `1.000 (7/7) [0.646–1.000]`
- **Wrong Refusals (Answerable)**: `1/28` (`v3_c09`)
- **Wrong Answers (Unanswerable)**: `0/7`
- **Avg LLM Calls / Avg Latency / p50 Latency**: `1.00 (n=35)` / `2422.5 ms (n=35)` / `1589.3 ms [1312.6–2315.4] (n=35)`

> **Zero-tuning guarantee:** No retrieval flags, prompts, or refusal thresholds were altered after running this confirmation set.
