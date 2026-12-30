# Deployment & Cost Guide (Starcite)

## Measured Memory & Startup Behavior

- `GET /health` responds immediately without blocking on model downloads or database queries.
- Startup (`warmup_runtime()`) loads the embedder, verifies vector store setup (`ensure_collection()`), and sweeps uploads older than `UPLOAD_TTL_HOURS=24`.
- **Two runtime profiles**:
  1. **Zero-card slim 512 MB Cloud mode (`Dockerfile.free`, `EMBED_PROVIDER=gemini`)**: drops `PyTorch` and `transformers`, using Gemini embeddings over HTTPS + `tokenizers` (`~153 MiB` working set / `~367 MiB` commit at startup). Fits comfortably inside **Render Free (`512 MB` RAM)** or **Railway Free (`505 MB` RAM)**.
  2. **Local / Full BGE mode (`Dockerfile`, `EMBED_PROVIDER=local`)**: loads `BAAI/bge-small-en-v1.5` (`~656 MiB` working set / `~1,107 MiB` commit at startup); used locally and for `ci_gate.py`.
- Run Uvicorn with `--workers 1` so in-process BM25, query-embedding, and exact-answer caches stay coherent.

---

## Hosting Limits, Pricing & Zero-Card Option

| Service | Free Tier Limits | Card Required? | Role in $0 Stack |
| --- | --- | --- | --- |
| **Vercel (Frontend)** | Hobby: **100 GB/mo** bandwidth, **4.5 MB** serverless body cap, non-commercial only | **No** | Hosts `web/` (uploads talk directly to Render) |
| **Render (Backend API)** | Free: **512 MB RAM**, sleeps after **15 min** idle (~45s wake-up), **750 hrs/mo**, ephemeral disk | **No** (for `plan: free`) | Runs `Dockerfile.free` (`~153 MiB` WS) 24/7 with no card |
| **Supabase (Storage + pgvector + Quotas)** | Free: **500 MB** Postgres (`pgvector`), **1 GB** Storage, `5 GB` egress/mo; pauses after **7 days** of zero traffic | **No** (up to 2 projects) | Persists uploaded PDFs, embeddings, and daily IP/global quotas across Render sleeps |

> If you instead want **no 15-minute Render Free cold-start sleep and no 7-day Supabase idle pause**, use `Dockerfile` + a persistent disk on **Render Standard (`$25.50/mo`)** (`2 GB RAM` + `2 GB` disk with `QDRANT_PATH=/var/data/qdrant`) or a `2 GB` Linux VPS (`$4–$6/mo`) running `docker compose -f docker-compose.prod.yml up --build -d`.

---

## Step-by-Step Deployment ($0, Zero Credit Cards, Stays Online 24/7)

### 1. Supabase Free (`$0`, No Card) — Database, Storage & Daily Quotas

1. Create a free Supabase project at https://supabase.com (no card required).
2. Open **SQL Editor -> New query**, paste the full contents of `configs/supabase_schema.sql`, and click **Run**.
   - This creates `vector(384)` storage (`document_chunks`), `match_document_chunks`, `daily_usage_caps` + `consume_daily_quota` RPC, and the private `user_files` bucket.
3. Open **Project Settings -> API** and copy:
   - **Project URL** -> `SUPABASE_URL`
   - **`service_role` secret key** -> `SUPABASE_SERVICE_ROLE_KEY`

### 2. Render Free (`$0`, No Card) — Python Backend (`render.yaml`)

1. Open Render Dashboard -> **New -> Blueprint** and select your GitHub repo (`maiprajwahoon/rag_project`, `main` branch).
   - `render.yaml` automatically picks `plan: free`, `dockerfilePath: ./Dockerfile.free`, `EMBED_PROVIDER=gemini`, and `UPLOAD_TTL_HOURS=24`.
2. Fill in the 3 secret env vars when prompted:
   - `LLM_API_KEY`: your Gemini API key from Google AI Studio (keep AI Studio on Free tier if you don't want billing)
   - `SUPABASE_URL`: your Supabase Project URL
   - `SUPABASE_SERVICE_ROLE_KEY`: your Supabase `service_role` key
3. Wait for deploy to finish and verify `https://<your-render-service>.onrender.com/health` returns `{"status":"ok"}`.

### 3. Vercel Hobby (`$0`, No Card) — Next.js Frontend (`web/`)

1. In Vercel -> **Add New Project**, import `maiprajwahoon/rag_project`.
2. Set **Root Directory** to `web` and confirm **Framework / Application Preset** is **Next.js**.
3. Add environment variable:
   - `NEXT_PUBLIC_API_URL=https://<your-render-service>.onrender.com` (no trailing slash).
4. Click **Deploy**.

### 4. Connect CORS Back on Render

1. Copy your Vercel URL (e.g. `https://starcite.vercel.app`, no trailing slash).
2. In Render -> your service -> **Environment**, update `ALLOWED_ORIGINS` to that exact Vercel URL and save.
3. Test in an incognito tab: upload a small PDF, ask a question, click the citation to confirm PDF rendering, wait/refresh to confirm Supabase persistence, and verify a second browser profile cannot see the first session's docs.
