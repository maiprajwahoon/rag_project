# Retrieval Ablation Results (2026-12-11)

## DEV Split (25 answerable questions)

| Variant | Mode | Contextual | Recall@5 | MRR | nDCG@10 | Hit@5 | p50 (ms) | p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `vector_plain` | `vector` | no | 1.000 | 0.933 | 0.945 | 1.000 | 41.6 | 58.5 |
| `bm25_plain` | `bm25` | no | 0.900 | 0.863 | 0.863 | 0.960 | 9.1 | 15.1 |
| `hybrid_plain` | `hybrid` | no | 1.000 | 0.893 | 0.908 | 1.000 | 50.2 | 72.0 |
| `hybrid_rerank_plain` | `hybrid_rerank` | no | 0.980 | 0.928 | 0.940 | 1.000 | 2137.2 | 2344.9 |
| `vector_ctx` | `vector` | yes | 0.980 | 0.900 | 0.916 | 1.000 | 58.6 | 80.6 |
| `bm25_ctx` | `bm25` | yes | 0.920 | 0.843 | 0.856 | 0.960 | 10.2 | 17.1 |
| `hybrid_ctx` | `hybrid` | yes | 0.980 | 0.900 | 0.919 | 1.000 | 67.1 | 85.4 |
| `hybrid_rerank_ctx` | `hybrid_rerank` | yes | 0.980 | 0.908 | 0.918 | 1.000 | 2451.3 | 2900.3 |

## TEST Split (60 answerable questions)

| Variant | Mode | Contextual | Recall@5 | MRR | nDCG@10 | Hit@5 | p50 (ms) | p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `vector_plain` | `vector` | no | 0.950 | 0.863 | 0.891 | 0.967 | 45.7 | 64.7 |
| `bm25_plain` | `bm25` | no | 0.983 | 0.842 | 0.871 | 1.000 | 6.4 | 10.3 |
| `hybrid_plain` | `hybrid` | no | 0.992 | 0.865 | 0.889 | 1.000 | 57.2 | 75.9 |
| `hybrid_rerank_plain` | `hybrid_rerank` | no | 0.950 | 0.892 | 0.915 | 0.967 | 2087.4 | 2510.2 |
| `vector_ctx` | `vector` | yes | 0.975 | 0.910 | 0.915 | 0.983 | 50.8 | 70.5 |
| `bm25_ctx` | `bm25` | yes | 0.975 | 0.864 | 0.885 | 1.000 | 7.4 | 11.3 |
| `hybrid_ctx` | `hybrid` | yes | 0.983 | 0.921 | 0.931 | 1.000 | 52.7 | 90.7 |
| `hybrid_rerank_ctx` | `hybrid_rerank` | yes | 0.967 | 0.893 | 0.910 | 0.983 | 2171.5 | 2547.6 |
