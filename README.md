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
- `DELETE /documents/{doc_id}`: delete a single document from the current session.
- `DELETE /session`: delete all documents in the current session.
- `POST /chat`: ask a question over `"uploads"` (default) or `"fastapi"`, with optional `doc_ids` filter, `mode` (`"auto"`, `"standard"`, or `"exhaustive"` map-reduce scan), and up to 6 `history` turns for standalone question rewriting. Returns `409` (`no_documents`) if the session has no uploads, `groundedness_score`, `search_mode`, and citations with chunk `text` and support `score`.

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

- **Status**: Completed (40 questions, 140 uncached calls; cached resume ready)
- **Date**: 2026-12-11
- **Model**: `gemini-3.5-flash-lite`
- **Commit**: `6c3d85f`

## Test Split (30 questions)

| System | Answer correctness | Supported-quote rate | Refusal correctness | Hallucination rate | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- |
| DocChat (`POST /chat`) | 100.0% | 100.0% | 100.0% | 0.0% | 4984.3 ms | 1.37 |
| Gemini baseline (full text) | 100.0% | 65.2% | 100.0% | 26.7% | 6831.9 ms | 1.0 |

## Dev Split (10 questions)

| System | Answer correctness | Supported-quote rate | Refusal correctness | Hallucination rate | Avg latency | LLM calls / q |
| --- | --- | --- | --- | --- | --- | --- |
| DocChat (`POST /chat`) | 85.7% | 85.7% | 100.0% | 0.0% | 4662.2 ms | 1.5 |
| Gemini baseline (full text) | 100.0% | 71.4% | 100.0% | 20.0% | 2968.8 ms | 1.0 |

## Limitations

- Small evaluation set (40 questions: 10 `dev`, 30 `test`; 30 answerable, 10 unanswerable).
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
