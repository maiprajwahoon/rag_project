# Held-Out Confirmation Set: `eval/golden_v3_confirm.jsonl`

- **Review Status**: **PENDING_MANUAL_REVIEW** (created AFTER config freeze; **NOT yet run**)
- **Size**: 35 questions (`28` answerable across previously unused FastAPI docs pages, `7` unanswerable)
- **Overlap Check**: Zero expected pages overlap with `eval/golden.jsonl` or `eval/golden_v2.jsonl`.

## Run Policy (Zero Tuning After Execution)

1. Review `eval/golden_v3_confirm.jsonl` by hand first (adjust or reject any ambiguous question before running).
2. With frozen defaults (`ENABLE_CONTEXTUAL_PREFIX=true`, all other technique flags `false`), run **once**:

```powershell
uv run python -u scripts/eval_quality.py --qdrant-url http://127.0.0.1:6333 --golden eval/golden_v3_confirm.jsonl --split test --configs candidate_ctx --out eval/ablation/generation_v3_confirm.md --json-out eval/ablation/generation_v3_confirm.json
```

3. Record the result verbatim; **do not** tune prompts, thresholds, or retrieval settings based on the confirmation result.
