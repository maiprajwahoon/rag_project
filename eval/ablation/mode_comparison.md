# Answer Mode Comparison on `eval/bench`

- **Date**: 2026-12-29
- **Model**: `gemini-3.5-flash-lite`
- **Real uncached Gemini calls**: 0

## Test Split (n=30: 23 ans, 7 unans)

| Mode | Answer correctness | Supported-quote rate | Refusal correctness (Unans) | Wrong refusals (Ans) | Hallucination rate | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `standard` | 100.0% (n=23) | 100.0% (n=23) | 100.0% (7/7) | 0.0% (0/23) | 0.0% (n=30) | 6684.8 ms | 1.00 |
| `auto` | 100.0% (n=23) | 100.0% (n=23) | 100.0% (7/7) | 0.0% (0/23) | 0.0% (n=30) | 2014.3 ms | 1.37 |
| `exhaustive` | 95.7% (n=23) | 95.7% (n=23) | 100.0% (7/7) | 0.0% (0/23) | 0.0% (n=30) | 12942.1 ms | 3.77 |

## Dev Split (n=10: 7 ans, 3 unans)

| Mode | Answer correctness | Supported-quote rate | Refusal correctness (Unans) | Wrong refusals (Ans) | Hallucination rate | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `standard` | 100.0% (n=7) | 100.0% (n=7) | 100.0% (3/3) | 0.0% (0/7) | 0.0% (n=10) | 5863.6 ms | 1.00 |
| `auto` | 85.7% (n=7) | 85.7% (n=7) | 100.0% (3/3) | 14.3% (1/7) | 0.0% (n=10) | 3096.3 ms | 1.50 |
| `exhaustive` | 85.7% (n=7) | 85.7% (n=7) | 100.0% (3/3) | 14.3% (1/7) | 0.0% (n=10) | 9364.3 ms | 3.60 |
