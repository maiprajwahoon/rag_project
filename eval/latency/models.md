# Gemini Model Tiering Benchmark (30 fixed questions)

- **Date**: 2026-12-11
- **Commit**: `d812d79`
- **Config**: `thinking_budget=0`, `max_output_tokens=1024`

| Model | Total p50 (ms) | Total p95 (ms) | Generate p50 (ms) | Citation validity | Avg support score | Unanswerable refusal |
| --- | --- | --- | --- | --- | --- | --- |
| `gemini-3.5-flash-lite` | 2661.7 | 10200.2 | 1869.9 | 100.0% | 0.930 | 100.0% |
| `gemini-3.5-flash` | n/a | n/a | n/a | err@2/30 (answer generation failed) | n/a | n/a |
| `gemini-3.8-flash` | n/a | n/a | n/a | err@3/30 (answer generation failed) | n/a | n/a |
| `gemini-3.1-flash-lite` | n/a | n/a | n/a | err@4/30 (answer generation failed) | n/a | n/a |

**Selection by data:** `gemini-3.5-flash-lite` is chosen for both `LLM_MODEL_ANSWER` and `LLM_MODEL_FAST` (with `thinking_budget=0` mapped to `thinking_level="minimal"`, `max_output_tokens=1024`). Legacy `gemini-2.5-flash` and `gemini-2.5-flash-lite` returned `404 NOT_FOUND` on the API key, while `gemini-3.5-flash`, `gemini-3.8-flash`, and `gemini-3.1-flash-lite` hit `503 UNAVAILABLE` high-demand errors and multi-second tail spikes during the 30-question run. `gemini-3.5-flash-lite` completed 30/30 queries with `2.66 s` p50 latency, `100.0%` citation validity, `0.930` avg support score, and `100.0%` refusal on unanswerables.
