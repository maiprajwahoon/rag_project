# FastAPI Docs RAG

A retrieval-augmented generation (RAG) system that answers questions about the
[FastAPI documentation](https://github.com/fastapi/fastapi) with citations, and
**measures its own retrieval quality in CI**: a pull request that makes retrieval
worse fails the build.

## Why this project

Most RAG demos stop at "it answers questions". This one treats quality as something
to be measured and enforced:

- A golden set of questions with the expected source pages.
- Retrieval metrics (hit rate, MRR) computed on every pull request.
- A quality gate that fails CI when the metrics drop below a minimum.
- A deliberate regression, shown below, to prove the gate really catches problems.

## How it works

```
FastAPI docs (pinned commit)
        |
   load -> chunk (heading-aware, token-bounded) -> embed (BAAI/bge-small-en-v1.5)
        |
     Qdrant (vector store)
        |
   retrieve top-k chunks -> generate a cited answer (Gemini) -> refuse if unsupported
        |
   HTTP API (POST /ask)
```

- **Ingestion:** markdown docs are split by heading path, then by paragraph, with
  fenced code blocks kept intact where possible. Defaults: 450 max tokens, 60 overlap.
- **Indexing:** chunks are embedded with `BAAI/bge-small-en-v1.5` and upserted into
  Qdrant with deterministic IDs, so re-indexing is idempotent.
- **Retrieval:** dense vector search. The repo also contains BM25, rank fusion and
  a cross-encoder reranker (`src/rag_project/retrieval/`).
- **Generation:** an LLM answers only from the retrieved chunks, cites its sources,
  and refuses when the context does not support an answer.
- **Evaluation:** retrieval metrics on a golden set, plus generation evaluation with
  cached LLM calls and a faithfulness judge.

## Retrieval quality

Measured on 30 answerable golden questions, top-5 results:

| Metric   | Value | CI minimum |
|----------|-------|------------|
| hit_rate | 0.933 | 0.90       |
| MRR      | 0.750 | 0.70       |

## The CI quality gate

Every pull request runs two independent jobs:

1. **Lint, types, unit tests:** `ruff`, `mypy` and `pytest`.
2. **Retrieval quality gate:** starts Qdrant, clones the FastAPI docs at a pinned
   commit, re-indexes the corpus **from the branch's own code**, and runs
   `scripts/ci_gate.py`. The job fails if `hit_rate` or `MRR` is below its minimum.

Because the gate re-indexes from the branch, a change to chunking, embedding or
retrieval shows up in the metrics.

### Proof that the gate works

A pull request that changed the chunker defaults to `max_tokens=40` and
`overlap_tokens=10` (never merged) failed the gate:

```
vector retrieval on 30 answerable questions (k=5)
  hit_rate: 0.700 (minimum 0.90)
  mrr: 0.582 (minimum 0.70)
FAIL: hit_rate: 0.700 is below the minimum 0.900
FAIL: mrr: 0.582 is below the minimum 0.700
```

| Branch           | hit_rate | MRR   | Result |
|------------------|----------|-------|--------|
| `main`           | 0.933    | 0.750 | pass   |
| `break-chunking` | 0.700    | 0.582 | fail   |

![Failing CI check](docs/images/ci-gate-fail.png)

## API

```bash
uv run uvicorn rag_project.api:app
```

- `GET /health`: liveness check.
- `POST /ask`: answer a question with citations.

```bash
curl -X POST http://127.0.0.1:8000/ask \
  -H "Content-Type: application/json" \
  -d '{"question": "How do I declare a query parameter with validation?"}'
```

Example response (trimmed):

```json
{
  "answer": "Use Query with validation parameters, for example q: Annotated[str, Query(min_length=3)].",
  "refused": false,
  "attempts": 1,
  "retrieval_scores": [0.830, 0.809, 0.795, 0.791, 0.786],
  "citations": [
    {
      "chunk_id": "tutorial/query-params-str-validations.md::0012",
      "source_path": "tutorial/query-params-str-validations.md",
      "heading_path": "Query Parameters and String Validations > Required parameters"
    }
  ]
}
```

Errors are mapped explicitly: `503` when the vector store is unreachable, `502` when
answer generation fails.

Interactive docs: http://127.0.0.1:8000/docs

![API response](docs/images/api-response.png)

## Chat with your documents

Upload `.pdf`, `.docx`, `.txt`, or `.md` files and chat over them with session isolation. Every request to these endpoints must include an `X-Session-Id` header containing a valid UUID; each session only sees and deletes its own documents.

### Endpoints

- `POST /documents`: upload a file (`multipart/form-data` field `file`) -> `{doc_id, filename, chunks, deduplicated, replaced}`. Re-uploading identical bytes deduplicates cleanly; re-uploading updated bytes with the same filename replaces the prior version. Scanned or garbled-math PDF pages automatically fall back to Gemini Vision OCR when `ENABLE_VISION_OCR=true`.
- `GET /documents`: list documents uploaded in the current session.
- `GET /documents/{doc_id}/status`: poll background indexing progress for an uploaded document.
- `GET /documents/{doc_id}/source`: retrieve reconstructed pages (PDFs) or sections (`.docx`/`.txt`/`.md`, showing `page unavailable`) and exact character spans for source highlighting.
- `GET /galaxy`: project session document chunks (or sentences when fewer than 30 chunks) into 3D PCA coordinates with topic clusters and optional semantic search (`?q=...&doc_ids=...`).
- `POST /simplify`: rewrite selected passages or answers into plain English, Hindi, or Marathi while keeping numbers, names, and conditions intact.
- `DELETE /documents/{doc_id}`: delete a single document from the current session.
- `DELETE /session`: delete all documents in the current session.
- `POST /chat` & `POST /chat/stream`: ask a question over `"uploads"` (default) or `"fastapi"`, with optional `doc_ids` filter, `mode` (`"auto"`, `"standard"`, or `"exhaustive"` map-reduce scan), `allow_general`, and up to 6 `history` turns for standalone question rewriting. Returns `409` (`no_documents`) if the session has no uploads, `groundedness_score`, `search_mode`, and citations with `page_number` / character offsets, chunk `text`, and support `score`.

```bash
SESSION_ID="11111111-1111-4111-8111-111111111111"

curl -X POST http://127.0.0.1:8000/documents \
  -H "X-Session-Id: $SESSION_ID" \
  -F "file=@notes.txt"

curl -X POST http://127.0.0.1:8000/chat \
  -H "Content-Type: application/json" \
  -H "X-Session-Id: $SESSION_ID" \
  -d '{"question": "What does my file say?", "workspace": "uploads"}'
```

### Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `QDRANT_API_KEY` | *(empty)* | Optional API key for Qdrant (e.g. Qdrant Cloud) |
| `ALLOWED_ORIGINS` | `http://localhost:3000` | Comma-separated CORS origins allowed to send `X-Session-Id` |
| `MAX_UPLOAD_MB` | `10` | Maximum uploaded file size in MB |
| `MAX_DOCS_PER_SESSION` | `10` | Maximum documents stored per session |
| `USER_COLLECTION` | `user_docs` | Qdrant collection used for uploaded documents |
| `ENABLE_VISION_OCR` | `true` | Enable Gemini Vision OCR fallback on scanned or garbled PDF pages |
| `MAX_OCR_PAGES` | `12` | Maximum PDF pages per upload routed to multimodal OCR |
| `ENABLE_CONTEXTUAL_PREFIX` | `true` | Prepend document/section context header to indexed chunks (adopted default) |
| `ENABLE_RERANKER` | `false` | Lazy-load CrossEncoder reranker for top-k rescoring (rejected default) |
| `ENABLE_PARENT_CHILD` | `false` | Expand retrieved chunks with sibling neighbor chunks (rejected default) |
| `ENABLE_QUERY_DECOMPOSITION` | `false` | Decompose flagged multi-hop questions before retrieval (rejected default) |
| `ENABLE_MMR` | `false` | Apply Maximal Marginal Relevance diversification over candidates (rejected default) |
| `CHAT_RATE_LIMIT_PER_MIN` | `20` | Per-session `/chat` and `/chat/stream` limit per minute (`429 Retry-After`) |
| `UPLOAD_RATE_LIMIT_PER_HOUR` | `10` | Per-session `/documents` upload limit per hour (`429 Retry-After`) |
| `READ_RATE_LIMIT_PER_MIN` | `120` | Per-session document list/status/delete limit per minute |
| `GALAXY_RATE_LIMIT_PER_MIN` | `60` | Per-session `/galaxy` and `/documents/{doc_id}/source` limit per minute |
| `SIMPLIFY_RATE_LIMIT_PER_MIN` | `30` | Per-session `/simplify` limit per minute |

## Tracing with Langfuse

Each `/ask` request is traced in [Langfuse](https://langfuse.com): one `rag.ask` trace
with a nested `llm.complete` generation that records the prompt (system message,
retrieved context chunks, question) and the model's answer.

![Langfuse trace](docs/images/langfuse-trace.png)

In the trace above, the whole request took 6.45 s and the LLM call took 6.36 s, so
retrieval and everything around it cost about 0.1 s. Latency is dominated by
generation, which is where to look first when optimizing.

Tracing is optional. It is a no-op unless Langfuse keys are set, so CI and the tests
run without them. To turn it on, set the variables in your shell before starting the
API (they are read from the environment, not from `.env`):

```powershell
$env:LANGFUSE_PUBLIC_KEY = "pk-lf-..."
$env:LANGFUSE_SECRET_KEY = "sk-lf-..."
$env:LANGFUSE_BASE_URL   = "https://cloud.langfuse.com"   # US project: https://us.cloud.langfuse.com
uv run uvicorn rag_project.api:app
```

Keys only work on the Langfuse region where the project was created, so a `401 Invalid
credentials` usually means the wrong base URL.

## Run it locally

Requirements: Python (see `.python-version`), [uv](https://docs.astral.sh/uv/),
Docker, and an LLM API key.

```bash
# 1. Install dependencies
uv sync

# 2. Configure the environment
cp .env.example .env        # then set LLM_PROVIDER and LLM_API_KEY

# 3. Start Qdrant
docker compose up -d qdrant

# 4. Get the docs at the pinned commit
git clone https://github.com/fastapi/fastapi data/raw/fastapi
git -C data/raw/fastapi checkout 05e6df7e906c3decba377c37548019973f40bf15

# 5. Build the index
uv run python -m rag_project.indexing.pipeline

# 6. Ask a question or start the API
uv run python scripts/ask.py "How do I declare a query parameter with validation?"
uv run uvicorn rag_project.api:app
```

Run the same checks as CI:

```bash
uv run ruff check .
uv run mypy src
uv run pytest -q
uv run python scripts/ci_gate.py     # needs Qdrant and an index
```

## Study assistant

Session-scoped study tools built for uploaded lecture notes, slides, and question banks:

- `POST /study/answer` — Generates marks-sized (`3`, `5`, or `10` marks) exam answers strictly from your uploaded documents with per-point citation validation, returning `status: "not_covered"` with `"Not covered in your notes."` whenever retrieval support or note coverage is insufficient.
- `POST /study/bank` — Accepts pasted text or an uploaded file (`.pdf`, `.docx`, `.txt`, `.md`), parses up to 40 numbered or line-separated questions, and returns a coverage report (`covered`, `partial`, `not_covered`) using retrieval scores plus a single batched verifier call.
- `POST /study/bank/answer` — Generates cited exam answers in batches of at most 5 questions per request so the UI can track progress within LLM call caps.
- `POST /study/quiz` — Generates up to 10 multiple-choice questions (`easy`, `medium`, `hard`) and runs a verifier pass checking every answer option and explanation against its cited chunk, dropping unsupported items and reporting `dropped`.
- `POST /study/flashcards` — Generates up to 20 citation-verified Q/A flashcards with browser `localStorage` spaced repetition (`1`, `3`, `7`, `14` days via `again`, `good`, `easy`).

Environment variables in `.env` (see `.env.example`):

- `STUDY_RATE_LIMIT_PER_MIN` (default `20`) — per-session sliding-window limit across `/study/*` routes.
- `STUDY_MAX_LLM_CALLS` (default `10`) — hard cap on LLM completions per Study request.
- `STUDY_MIN_VECTOR_SCORE` (default `0.30`) — minimum top cosine score required before invoking exam answer generation.

In the web UI, switch the sidebar workspace to **Study** to use **Answer**, **Question bank** (including **"What my notes don't cover"** with one-click **Ask anyway** into chat), **Quiz**, and **Flashcards**, and export answers as Markdown (`.md`) or Save as PDF via browser print.

<!-- BENCHMARK_START -->
## Benchmark

- **Status**: Completed (40 questions, 154 uncached calls)
- **Date**: 2026-12-11
- **Model**: `gemini-3.5-flash-lite`
- **Commit**: `6c3d85f`

## Test Split (n=30: 23 answerable, 7 unanswerable)

| System | Answer correctness (95% CI) | Supported-quote rate (95% CI) | Refusal correctness (Unans, 95% CI) | False refusal (Ans, 95% CI) | Hallucination rate (95% CI) | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DocChat (`POST /chat`) | 100.0% [85.7–100.0%] (n=23) | 100.0% [85.7–100.0%] (n=23) | 100.0% [64.6–100.0%] (7/7) | 0.0% [0.0–14.3%] (0/23) | 0.0% [0.0–11.4%] (n=30) | 4984.3 ms (n=30) | 1.37 (n=30) |
| Gemini baseline (full text) | 100.0% [85.7–100.0%] (n=23) | 100.0% [85.7–100.0%] (n=23) | 100.0% [64.6–100.0%] (7/7) | 0.0% [0.0–14.3%] (0/23) | 0.0% [0.0–11.4%] (n=30) | 5730.1 ms (n=30) | 1.0 (n=30) |

## Dev Split (n=10: 7 answerable, 3 unanswerable)

| System | Answer correctness (95% CI) | Supported-quote rate (95% CI) | Refusal correctness (Unans, 95% CI) | False refusal (Ans, 95% CI) | Hallucination rate (95% CI) | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DocChat (`POST /chat`) | 85.7% [48.7–97.4%] (n=7) | 85.7% [48.7–97.4%] (n=7) | 100.0% [43.8–100.0%] (3/3) | 14.3% [2.6–51.3%] (1/7) | 0.0% [0.0–27.8%] (n=10) | 4662.2 ms (n=10) | 1.5 (n=10) |
| Gemini baseline (full text) | 100.0% [64.6–100.0%] (n=7) | 100.0% [64.6–100.0%] (n=7) | 100.0% [43.8–100.0%] (3/3) | 0.0% [0.0–35.4%] (0/7) | 0.0% [0.0–27.8%] (n=10) | 2968.8 ms (n=10) | 1.0 (n=10) |

## Takeaway & Limitations

- On these short 2–4 page benchmark documents, DocChat (`100.0% [85.7–100.0%] (n=23)` test; `85.7% [48.7–97.4%] (n=7)` dev) matches the long-context Gemini baseline on test (`100.0% [85.7–100.0%] (n=23)`) and trails on dev due to `1/7` (`14.3% [2.6–51.3%]`) false refusal; it does not demonstrate higher answer accuracy than sending full text when everything fits comfortably in one prompt.
- Small evaluation set (40 questions: 10 `dev`, 30 `test`; 30 answerable, 10 unanswerable) with wide confidence intervals.
- Answer correctness uses an LLM judge from the same Gemini model family (`temperature=0`, `configs/prompts/bench_judge_v1.toml`).
- Documents are invented fictional scenarios (to rule out pretraining leakage) rather than noisy real-world PDFs.
- Compares against one long-context baseline configuration at matching generation settings.
- Results can change across Gemini model versions and retrieval/prompt updates.

## Judge Prompt (`bench_judge_v1`)

```text
You are an impartial answer correctness judge.
Compare a candidate answer against a reference gold answer for a question.
Mark "correct": true ONLY if the candidate answer accurately captures the key facts, entities, and numbers in the gold answer without contradicting them. Ignore formatting differences.
Reply with ONLY one valid JSON object:
{"correct": true, "reason": "brief 1-sentence reason"}

Question: {question}

Gold answer: {gold_answer}

Candidate answer: {candidate_answer}

JSON reply:
```
<!-- BENCHMARK_END -->

## Performance

Measured in-process across `n=30` fixed `eval/bench` test-split questions using `scripts/latency.py` with `gemini-3.5-flash-lite` (`thinking_level="minimal"`), local Qdrant, and `POST /chat/stream` SSE streaming after all speed optimizations (see [eval/latency/report.md](eval/latency/report.md), [eval/latency/models.md](eval/latency/models.md), and [DEPLOY.md](DEPLOY.md)).

### Before vs After (n=30)

| Stage | Baseline p50 (n=30) | After p50 (n=30) | Baseline p95 (n=30) | After p95 (n=30) | p50 Change |
|-------|---------------------|------------------|---------------------|------------------|------------|
| `embed_query` | 48.6 ms (0.05 s) | 38.9 ms (0.04 s) | 545.5 ms (0.55 s) | 75.5 ms (0.08 s) | -20.0% |
| `vector_search` | 17.4 ms (0.02 s) | 9.8 ms (0.01 s) | 75.5 ms (0.08 s) | 16.5 ms (0.02 s) | -43.9% |
| `bm25_search` | 4.4 ms (0.00 s) | 0.8 ms (0.00 s) | 10.7 ms (0.01 s) | 1.7 ms (0.00 s) | -80.9% |
| `fusion` | 0.1 ms (0.00 s) | 0.1 ms (0.00 s) | 0.1 ms (0.00 s) | 0.1 ms (0.00 s) | -19.6% |
| `rewrite` | 0.0 ms (0.00 s) | 0.0 ms (0.00 s) | 5840.4 ms (5.84 s) | 0.0 ms (0.00 s) | n/a |
| `generate` | 1652.5 ms (1.65 s) | 2054.2 ms (2.05 s) | 11894.4 ms (11.89 s) | 6842.5 ms (6.84 s) | +24.3% |
| `ttft` | 1653.2 ms (1.65 s) | 1678.1 ms (1.68 s) | 11894.5 ms (11.89 s) | 6762.3 ms (6.76 s) | +1.5% |
| `verify` | 0.3 ms (0.00 s) | 0.9 ms (0.00 s) | 1.9 ms (0.00 s) | 1.6 ms (0.00 s) | +191.1% |
| `total` | 3940.5 ms (3.94 s) | 2141.5 ms (2.14 s) | 16043.3 ms (16.04 s) | 6931.8 ms (6.93 s) | -45.7% |

Budget check on the `n=30` streamed run (`gemini-3.5-flash-lite`, Commit `b7ce7d9`):
- **Total answer p50**: **2.142 s** (target `< 5.0 s` — **PASS**, `-45.7%` vs `3.941 s` baseline, `n=30`).
- **Total answer p95**: **6.932 s** (target `< 10.0 s` — **PASS**, `-56.8%` vs `16.043 s` baseline, `n=30`).
- **End-to-end TTFT p50**: **1.678 s** (target `< 1.5 s` — **MISSED by 0.178 s**, `n=30`; upstream Gemini API prefill/network latency over ~10 context chunks accounts for ~1.1–1.7 s even with `thinking_level="minimal"` and `rewrite` skipped, while TTFT p95 improved `-43.1%` from `11.895 s` to `6.762 s`).

## What worked and what didn't

Evaluated across `100` questions in [eval/golden_v2.jsonl](eval/golden_v2.jsonl) (`30` `dev` split [`25` answerable, `5` unanswerable], `70` `test` split [`60` answerable, `10` unanswerable]), without altering the legacy vector index (`fastapi_docs`) or [eval/golden.jsonl](eval/golden.jsonl). See [eval/ablation/results.md](eval/ablation/results.md), [eval/ablation/generation_dev.md](eval/ablation/generation_dev.md), and [eval/ablation/generation.md](eval/ablation/generation.md).

> **Selection-Bias / Test-Leakage Disclosure:** `ENABLE_CONTEXTUAL_PREFIX=true` was originally chosen using `golden_v2.jsonl` `test`-split metrics (`+5.6` MRR pts over `hybrid_plain` on `n=60` test questions vs `+0.7` MRR pts on `n=25` dev questions). Using `test` for selection introduces optimistic selection bias, so `golden_v2` `test` results are exploratory rather than an unbiased held-out estimate. Subsequent reranker generation comparison (`candidate_ctx_rerank`, [eval/ablation/generation_dev.md](eval/ablation/generation_dev.md)) was run strictly on `dev` (`n=30`), config was frozen (`ENABLE_CONTEXTUAL_PREFIX=true`, all other technique flags `false`), and the held-out confirmation set ([eval/golden_v3_confirm.jsonl](eval/golden_v3_confirm.jsonl), `n=35`: `28` answerable, `7` unanswerable, zero page overlap) was run once post-freeze with zero subsequent tuning: Faithfulness `0.854` (`n=27`), Answer Relevance `1.000` (`n=27`), Refusal Accuracy `0.971` `[0.855–0.995]` (`n=35`), `7/7` `[0.646–1.000]` unanswerable refused, `1/28` wrong refusal, `0/7` wrong answers, p50 latency `1589.3 ms` `[1312.6–2315.4]` (see [eval/ablation/generation_v3_confirm.md](eval/ablation/generation_v3_confirm.md)).

**Adoption rule:** adopt a technique as a default ONLY if it improves `Recall@5` or `MRR` on the evaluation split by `>= +2.0` points without adding `> 300 ms` p50 retrieval latency, OR improves generation faithfulness or refusal accuracy by `>= +5.0` points vs the default baseline (`hybrid_plain` / `default_hybrid`). Everything else remains disabled by default behind `Settings` flags.

| Technique (`Settings` flag) | Retrieval (95% CI, `n=60` test; `n=25` dev) | Generation & Refusal Breakdown (95% CI) | Latency / Memory Cost | Verdict |
| --- | --- | --- | --- | --- |
| Contextual chunk prefix (`ENABLE_CONTEXTUAL_PREFIX`) | Test (`n=60`): Recall@5 `0.983` `[0.958–1.000]`, MRR `0.921` `[0.866–0.970]`; Dev (`n=25`): Recall@5 `0.980` `[0.940–1.000]`, MRR `0.900` `[0.820–0.980]` (vs plain `0.893`) | Test (`n=70`): Faith `0.855`, Refusal `0.800` `[0.692–0.877]` (`10/10` `[0.722–1.000]` unans correct, `14/60` wrong refusals, `0/10` wrong ans); Dev (`n=30`): Faith `0.911` (`n=21`), Refusal `0.867` `[0.703–0.947]` (`5/5` unans, `4/25` wrong refusals) | Test retrieval p50 `70.0 ms` `[68.8–71.0]` (`n=60`); Dev gen p50 `171.5 ms` `[157.8–183.4]` (`n=30` cached LLM) | **Adopted (frozen)** (`true`) — note selection-bias caveat above |
| Cross-encoder rerank (`ENABLE_RERANKER`) | Test (`n=60`): `hybrid_rerank_plain` MRR `0.892` `[0.826–0.950]`, Recall@5 `0.950`; `hybrid_rerank_ctx` MRR `0.893` `[0.828–0.948]`; Dev (`n=25`): MRR `0.908` `[0.816–0.980]` | Dev (`n=30` only, post-freeze rule): Faith `0.870` (`n=21`, `-4.1` pts vs `ctx`), Refusal `0.867` `[0.703–0.947]` (`5/5` `[0.566–1.000]` unans, `4/25` wrong refusals) | **`+2,791.8 ms` to `+2,974.7 ms` p50** (`2861.8 ms` test, `3539.2 ms` dev), `2,903.4 ms` cold load, **`96.4 MiB` RSS delta**; Dev gen p50 `3948.0 ms` (`n=30`) | **Rejected** (`false`) — misses `<= 300 ms` budget (~9x over) and hurts dev faithfulness |
| Parent-child neighbors (`ENABLE_PARENT_CHILD`) | Test (`n=60`): `hybrid_parent_child_plain` Recall@5 `0.900` `[0.825–0.958]`, MRR `0.814` `[0.722–0.893]`; with `ctx`: `0.908` / `0.896` | Not run (regression on retrieval) | Test p50 `74.2 ms` `[72.9–77.9]` (`n=60`); displaces distinct pages in top-5 | **Rejected** (`false`) — hurts Recall@5 and MRR |
| Multi-hop decomposition (`ENABLE_QUERY_DECOMPOSITION`) | Test (`n=60`, det. split): `hybrid_decomp_plain` Recall@5 `0.983` `[0.958–1.000]`, MRR `0.835` `[0.771–0.900]`; with `ctx`: `0.958` / `0.905` | Not run (regression on retrieval) | Test p50 `93.9 ms` (`n=60`), plus extra fast-LLM call on flagged queries | **Rejected** (`false`) — hurts Recall@5 and MRR |
| Maximal Marginal Relevance (`ENABLE_MMR`) | Test (`n=60`): Solo Recall@5 `0.983`, MRR `0.861`; Paired (`ctx`): Recall@5 `1.000` `[1.000–1.000]`, MRR `0.928` `[0.878–0.972]` | Test (`n=70`): Faith `0.864`, Refusal `0.857` `[0.757–0.921]` (`10/10` unans correct, `10/60` wrong refusals, `0/10` wrong ans) | Test p50 `148.9 ms` solo, `136.6 ms` paired (`n=60`); Test gen p50 `2556.8 ms` (`n=70`) | **Rejected default** (`false`) — opt-in available |

### Quality Gates (CI)

- **Legacy vector gate** (`scripts/ci_gate.py`, job `retrieval-gate`): kept completely unchanged (`hit_rate: 0.933`, `mrr: 0.750` on `eval/golden.jsonl`) until the v2 hybrid gate passes on three consecutive CI runs.
- **Real-path hybrid gate** (`scripts/ci_gate_v2.py`, job `hybrid-retrieval-gate`, timeout `6 min`): evaluates the API's active hybrid + contextual configuration on the held-out `eval/golden_v2.jsonl` TEST split against `Recall@5 >= 0.93`, `MRR >= 0.87`, and `nDCG@10 >= 0.88` (measured `0.983 / 0.921 / 0.931` minus a `0.05` safety margin).

## Known limitations

- **Wrong refusals on answerable questions**: under frozen `candidate_ctx` defaults, the generator refused `4/25` answerable dev questions (`16.0% [6.4–34.7%]` on `eval/golden_v2.jsonl`), `14/60` answerable test questions (`23.3% [14.4–35.4%]` on `eval/golden_v2.jsonl`), `1/7` answerable dev questions (`14.3% [2.6–51.3%]` on `eval/bench`), and `1/28` answerable confirmation questions (`eval/golden_v3_confirm.jsonl`).
- **Known failure on `v3_c09` (`eval/golden_v3_confirm.jsonl`)**: for *"Which FastAPI installation extra includes the dependencies needed to collect default OpenTelemetry HTTP traces, metrics, and logs?"*, the merged `uploads_v3` + `candidate_k=60` configuration answered *"FastAPI Cloud with `fastapi[standard]` allows metrics to work automatically when deployed."* (`0.0` judge answer relevance, `0.75` faithfulness), moving `golden_v3_confirm` answer relevance from `1.000` (`27/27`) on the earlier `answer_v1` + `c=20` baseline to `0.964` (`27/28`) (while the earlier baseline wrongly refused `v3_c09`, giving `1/28` wrong refusals vs `0/28` after). No prompt or retrieval code was changed to chase this case.
- **Small test sets and wide confidence intervals**: `eval/bench` has only `n=30` test (`23` answerable, `7` unanswerable) and `n=10` dev (`7` answerable, `3` unanswerable) items; `eval/golden_v2.jsonl` has `n=70` test / `n=30` dev; `eval/golden_v3_confirm.jsonl` has `n=35`. Metrics carry wide Wilson 95% confidence intervals and cannot detect small differences, and on short 2–4 page docs DocChat (`100.0% [85.7–100.0%]` test, `85.7% [48.7–97.4%]` dev) does not beat a long-context Gemini prompt (`100.0%` on both) on accuracy.
- **Verifier calibration caveats**: evaluated via [scripts/eval_verifier.py](scripts/eval_verifier.py) across `n=50` audited claim/source pairs in [eval/verifier_labels.jsonl](eval/verifier_labels.jsonl) (`25` true / `25` false), `compute_groundedness` achieved `agreement=0.620`, `cohens_kappa=0.240`, `precision=0.579`, `recall=0.880`, and `f1=0.698` (`tp=22, fp=16, tn=9, fn=3`; [eval/verifier_report.md](eval/verifier_report.md)). High false positives (`16/25` negative pairs flagged supported) occur when contradictory claims share keywords with the source text, and labels were audited in-repo rather than collected from independent third-party human annotators.
- **Exploratory `golden_v2` test-split numbers**: `ENABLE_CONTEXTUAL_PREFIX=true` was selected using `golden_v2` `test` MRR (`+5.6` pts vs `+0.7` pts on `dev`), introducing optimistic selection bias; one-shot post-freeze confirmation on [eval/golden_v3_confirm.jsonl](eval/golden_v3_confirm.jsonl) (`n=35`, not used for tuning) measured `0.854` faithfulness (`n=27`) and `0.971 [0.855–0.995]` refusal accuracy (`n=35`).

## Project layout

```
src/rag_project/
  ingestion/    loading and chunking
  indexing/     embedder, Qdrant store, indexing pipeline
  retrieval/    vector search, BM25, fusion, reranker
  generation/   prompts, LLM client, answer generation
  evaluation/   golden set, metrics, quality gate
  rag.py        RagService: retrieve -> generate -> cite or refuse
  api.py        HTTP API
  tracing.py    optional Langfuse tracing (no-op without keys)
scripts/        ask, evaluation and CI gate scripts
eval/           golden questions and cached results
.github/        CI workflow
```

## Status and next steps

- [x] Ingestion, chunking, indexing
- [x] Retrieval and generation with citations and refusals
- [x] Retrieval and generation evaluation
- [x] CI quality gate, verified with a deliberate regression
- [x] HTTP API
- [x] Langfuse tracing (request trace with a nested LLM generation)
- [ ] Demo recording
