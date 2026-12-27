# Deployment & Cold-Start Guide (Meow Doc)

## Startup Behavior

- `GET /health` responds immediately without blocking on model downloads or vector queries.
- At FastAPI startup (`warmup_runtime()`), the server warms up the `BAAI/bge-small-en-v1.5` embedder once and builds the in-memory BM25 index for `fastapi_docs`.
- Run Uvicorn with `--workers 1` (`uvicorn rag_project.api:app --workers 1`) so in-process BM25, query-embedding, exact-answer caches, and per-session rate limiters stay coherent in shared memory.

## Docker Compose Deployment (Full Stack)

A production compose file (`docker-compose.prod.yml`) wires Qdrant, the FastAPI backend (`Dockerfile`), and the Next.js UI (`web/Dockerfile`):

1. Configure `.env` from `.env.example` (`LLM_PROVIDER=gemini`, `LLM_API_KEY=...`, rate-limit settings, `ALLOWED_ORIGINS=http://localhost:3000`).
2. Start all services:
   ```bash
   docker compose -f docker-compose.prod.yml up --build -d
   ```
3. Verify `http://localhost:8000/health` returns `{"status":"ok"}` and open `http://localhost:3000`.

## Cloud Deployment (Render + Vercel + Qdrant Cloud)

1. **Vector DB**: Create a free-tier cluster on **Qdrant Cloud** (`QDRANT_URL`, `QDRANT_API_KEY`). Index `fastapi_docs` once from CI or local using `uv run python -m rag_project.indexing.pipeline` if using the FastAPI demo tab.
2. **Backend (Render / Fly.io / Cloud Run)**:
   - `render.yaml` is included at the repository root pointing to `./Dockerfile` with health check `/health`.
   - Set secrets `LLM_PROVIDER`, `LLM_API_KEY`, `QDRANT_URL`, `QDRANT_API_KEY`, and `ALLOWED_ORIGINS=https://your-web-domain.vercel.app`.
   - **Cold-start mitigation**: configure an external uptime ping to `GET /health` every `5` minutes (e.g. UptimeRobot) or set `min_instances = 1`.
3. **Frontend (Vercel)**:
   - Set Root Directory to `web/`.
   - Set `NEXT_PUBLIC_API_URL=https://your-api-domain.onrender.com` so file uploads stream directly to FastAPI and bypass Vercel's 4.5 MB request body limit.
