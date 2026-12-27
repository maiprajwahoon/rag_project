# Retrieval Ablation Results (2026-12-27)

## DEV Split (25 answerable questions)

| Variant | Mode | Contextual | Recall@5 | MRR | nDCG@10 | Hit@5 | p50 (ms) | p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `vector_plain` | `vector` | no | 1.000 | 0.933 | 0.945 | 1.000 | 44.4 | 57.3 |
| `bm25_plain` | `bm25` | no | 0.900 | 0.863 | 0.863 | 0.960 | 9.4 | 12.6 |
| `hybrid_plain` | `hybrid` | no | 1.000 | 0.893 | 0.908 | 1.000 | 55.5 | 108.6 |
| `hybrid_rerank_plain` | `hybrid_rerank` | no | 0.980 | 0.928 | 0.940 | 1.000 | 2414.6 | 4598.4 |
| `vector_ctx` | `vector` | yes | 0.980 | 0.900 | 0.916 | 1.000 | 72.1 | 200.6 |
| `bm25_ctx` | `bm25` | yes | 0.920 | 0.843 | 0.856 | 0.960 | 14.3 | 21.5 |
| `hybrid_ctx` | `hybrid` | yes | 0.980 | 0.900 | 0.919 | 1.000 | 76.1 | 156.9 |
| `hybrid_rerank_ctx` | `hybrid_rerank` | yes | 0.980 | 0.908 | 0.918 | 1.000 | 3179.0 | 4474.1 |
| `hybrid_mmr_plain` | `hybrid` | no | 1.000 | 0.887 | 0.912 | 1.000 | 142.1 | 287.6 |
| `hybrid_mmr_ctx` | `hybrid` | yes | 0.980 | 0.887 | 0.907 | 1.000 | 147.7 | 215.0 |
| `hybrid_parent_child_plain` | `hybrid` | no | 0.900 | 0.853 | 0.861 | 1.000 | 88.5 | 143.6 |
| `hybrid_parent_child_ctx` | `hybrid` | yes | 0.960 | 0.867 | 0.870 | 1.000 | 91.9 | 211.7 |
| `hybrid_decomp_plain` | `hybrid` | no | 0.980 | 0.867 | 0.893 | 1.000 | 60.9 | 4664.6 |
| `hybrid_decomp_ctx` | `hybrid` | yes | 0.980 | 0.873 | 0.890 | 1.000 | 69.1 | 155.8 |

## TEST Split (60 answerable questions)

| Variant | Mode | Contextual | Recall@5 | MRR | nDCG@10 | Hit@5 | p50 (ms) | p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `vector_plain` | `vector` | no | 0.950 | 0.863 | 0.891 | 0.967 | 54.4 | 68.5 |
| `bm25_plain` | `bm25` | no | 0.983 | 0.842 | 0.871 | 1.000 | 8.1 | 14.1 |
| `hybrid_plain` | `hybrid` | no | 0.992 | 0.865 | 0.889 | 1.000 | 64.9 | 204.1 |
| `hybrid_rerank_plain` | `hybrid_rerank` | no | 0.950 | 0.892 | 0.915 | 0.967 | 2716.7 | 3776.1 |
| `vector_ctx` | `vector` | yes | 0.975 | 0.910 | 0.915 | 0.983 | 52.7 | 93.6 |
| `bm25_ctx` | `bm25` | yes | 0.975 | 0.864 | 0.885 | 1.000 | 13.7 | 32.3 |
| `hybrid_ctx` | `hybrid` | yes | 0.983 | 0.921 | 0.931 | 1.000 | 70.0 | 125.9 |
| `hybrid_rerank_ctx` | `hybrid_rerank` | yes | 0.967 | 0.893 | 0.910 | 0.983 | 2732.5 | 4198.9 |
| `hybrid_mmr_plain` | `hybrid` | no | 0.983 | 0.861 | 0.881 | 1.000 | 98.3 | 137.9 |
| `hybrid_mmr_ctx` | `hybrid` | yes | 1.000 | 0.928 | 0.940 | 1.000 | 92.1 | 133.2 |
| `hybrid_parent_child_plain` | `hybrid` | no | 0.900 | 0.814 | 0.847 | 0.933 | 52.3 | 60.7 |
| `hybrid_parent_child_ctx` | `hybrid` | yes | 0.908 | 0.896 | 0.899 | 0.950 | 54.2 | 70.3 |
| `hybrid_decomp_plain` | `hybrid` | no | 0.975 | 0.840 | 0.871 | 0.983 | 85.5 | 6004.0 |
| `hybrid_decomp_ctx` | `hybrid` | yes | 0.958 | 0.901 | 0.918 | 0.967 | 66.9 | 156.2 |

## Reranker Lazy-Load Overhead

- Cold load latency: `3828.3 ms`
- RSS memory delta: `None MiB`
