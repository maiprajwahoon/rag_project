# Latency Report (after)

- **Date**: 2026-12-11
- **Model**: `gemini-3.5-flash-lite`
- **Commit**: `b7ce7d9`
- **Questions**: n=30 (sample-level bootstrap CIs omitted here because saved JSON stores aggregate percentiles only)

| Stage | Non-zero runs (n=30) | p50 (ms) (n=30) | p95 (ms) (n=30) | p50 (s) (n=30) | p95 (s) (n=30) |
| --- | --- | --- | --- | --- | --- |
| `embed_query` | 30/30 | 38.9 | 75.5 | 0.039 | 0.075 |
| `vector_search` | 30/30 | 9.8 | 16.5 | 0.010 | 0.017 |
| `bm25_search` | 30/30 | 0.8 | 1.7 | 0.001 | 0.002 |
| `fusion` | 30/30 | 0.1 | 0.1 | 0.000 | 0.000 |
| `rewrite` | 0/30 | 0.0 | 0.0 | 0.000 | 0.000 |
| `generate` | 30/30 | 2054.2 | 6842.5 | 2.054 | 6.843 |
| `ttft` | 30/30 | 1678.1 | 6762.3 | 1.678 | 6.762 |
| `verify` | 22/30 | 0.9 | 1.6 | 0.001 | 0.002 |
| `total` | 30/30 | 2141.5 | 6931.8 | 2.142 | 6.932 |

## Before vs After Comparison

| Stage | Baseline p50 | After p50 | Baseline p95 | After p95 | p50 Change |
| --- | --- | --- | --- | --- | --- |
| `embed_query` | 48.6 ms (0.05 s) | 38.9 ms (0.04 s) | 545.5 ms (0.55 s) | 75.5 ms (0.08 s) | -20.0% |
| `vector_search` | 17.4 ms (0.02 s) | 9.8 ms (0.01 s) | 75.5 ms (0.08 s) | 16.5 ms (0.02 s) | -43.9% |
| `bm25_search` | 4.4 ms (0.00 s) | 0.8 ms (0.00 s) | 10.7 ms (0.01 s) | 1.7 ms (0.00 s) | -80.9% |
| `fusion` | 0.1 ms (0.00 s) | 0.1 ms (0.00 s) | 0.1 ms (0.00 s) | 0.1 ms (0.00 s) | -19.6% |
| `rewrite` | 0.0 ms (0.00 s) | 0.0 ms (0.00 s) | 5840.4 ms (5.84 s) | 0.0 ms (0.00 s) | n/a |
| `generate` | 1652.5 ms (1.65 s) | 2054.2 ms (2.05 s) | 11894.4 ms (11.89 s) | 6842.5 ms (6.84 s) | +24.3% |
| `ttft` | 1653.2 ms (1.65 s) | 1678.1 ms (1.68 s) | 11894.5 ms (11.89 s) | 6762.3 ms (6.76 s) | +1.5% |
| `verify` | 0.3 ms (0.00 s) | 0.9 ms (0.00 s) | 1.9 ms (0.00 s) | 1.6 ms (0.00 s) | +191.1% |
| `total` | 3940.5 ms (3.94 s) | 2141.5 ms (2.14 s) | 16043.3 ms (16.04 s) | 6931.8 ms (6.93 s) | -45.7% |
