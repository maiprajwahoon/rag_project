# Deployment & Cost Guide (Starcite)

## Measured Memory & Startup Behavior

- `GET /health` responds immediately without blocking on model downloads or vector queries.
- Startup (`warmup_runtime()`) loads `BAAI/bge-small-en-v1.5`, ensures `user_docs` payload indexes on Qdrant (`session_id`, `doc_id`, `content_hash`, `expires_at_ts`), and sweeps expired uploads.
- **Measured process RAM after startup + embedder warmup** (single-worker Python process):
  - **Working set (`WorkingSet64`)**: `~656 MiB` (`688,156,672` bytes)
  - **Committed private memory (`PrivateMemorySize64`)**: `~1,107 MiB` (`1,160,810,496` bytes)
- Run Uvicorn with `--workers 1` so in-process BM25, query-embedding, exact-answer caches, and per-session rate limiters remain coherent.
- Per-IP and global daily caps (`questions`, `uploads`, `ocr_pages`) are persisted atomically in `USAGE_CAPS_PATH` (`data/usage_caps.json` locally; `/var/data/usage_caps.json` on Render persistent disk) with no external SQL database needed.
- Uploaded files and Qdrant vectors automatically expire and are deleted after `UPLOAD_TTL_HOURS=24` via a background sweep (every 5 minutes) plus lazy request checks.

---

## Hosting Limits, Pricing & Cheapest Working Setup

| Service | Free Tier Limits | Smallest Working Paid Tier | Price | Why Needed / Caveat |
| --- | --- | --- | --- | --- |
| **Qdrant Cloud** | **1 GB RAM, 4 GB disk, 0.5 vCPU** (~1M 384-d vectors); sleeps after 7 days idle, deleted after 4 weeks idle; card required | Paid cluster (starts ~$25+/mo) | **$0/mo** (Free tier) | Hosts `user_docs` with keyword/int payload indexes (`session_id`, `doc_id`, `content_hash`, `expires_at_ts`) |
| **Render (Backend API)** | Free tier has **512 MB RAM**, sleeps after 15 min idle, **no persistent disk** | **Standard (2 GB RAM, 1 CPU)** + **2 GB Persistent Disk** (`$0.25/GB/mo`) | **$25.50/mo** (`$25` + `$0.50` disk) | Free (`512 MB`) and Starter (`$7/mo`, `512 MB`) will OOM loading PyTorch + `bge-small-en-v1.5` (`~656 MiB` WS / `~1.1 GiB` commit) |
| **Vercel (Frontend)** | **Hobby**: 100 GB/mo bandwidth, 4.5 MB body limit, non-commercial only | Pro (`$20/mo/seat`, 1 TB bandwidth) | **$0/mo** (Hobby) | Browser uploads call Render directly, bypassing Vercel's 4.5 MB function limit |
| **Cloudflare R2** *(optional S3)* | **10 GB-months storage**, 1M Class A + 10M Class B ops/mo, **$0 egress** | Pay-as-you-go (`$0.0185/GB-mo`) | **$0/mo** | Optional S3 storage (`S3_BUCKET`, `S3_ENDPOINT_URL`); Render disk still recommended for `USAGE_CAPS_PATH` |

**Cheapest cloud setup that works reliably:** **$25.50/month** — **Vercel Hobby ($0)** + **Render Standard 2 GB ($25/mo)** with a **2 GB Render Persistent Disk ($0.50/mo)** + embedded `QDRANT_PATH=/var/data/qdrant` (no Qdrant Cloud card needed) + your Gemini API quota.

**Zero-card ($0, no credit card on any provider) live setup:**
Every card-free cloud container tier we checked either caps RAM at ~512 MB (Render Free `512 MB`, Railway Free `505 MB`, Fly.io Free `256/512 MB` — too small for `PyTorch` + `BAAI/bge-small-en-v1.5`) or requires a paid subscription/card (Render Standard `$25/mo`, Qdrant billing verification, HF Docker Spaces `$9/mo PRO`, Koyeb card + `$29` hold). To host publicly with **zero credit cards anywhere**:
1. Deploy `web/` on **Vercel Hobby** (`$0`, no card needed).
2. Run the backend locally (Docker Compose `docker compose -f docker-compose.prod.yml up --build -d`, or `uv run uvicorn rag_project.api:app --host 127.0.0.1 --port 8000 --workers 1` with `QDRANT_PATH=data/qdrant`).
3. Expose port `8000` over HTTPS with **Cloudflare Quick Tunnel** (`cloudflared tunnel --url http://localhost:8000`, free, no account/card) or Tailscale Funnel, and set `NEXT_PUBLIC_API_URL` in Vercel + `ALLOWED_ORIGINS` locally.

---

## Step-by-Step Deployment

### 1. Vector Database — Embedded Disk (`QDRANT_PATH`, No Card) or Qdrant Cloud

- **Option A — Embedded Persistent Qdrant (no Qdrant Cloud account or card)**:
  - Set `QDRANT_PATH=/var/data/qdrant` (already preconfigured in `render.yaml`) or `QDRANT_PATH=data/qdrant` locally, and leave `QDRANT_URL` / `QDRANT_API_KEY` empty.
- **Option B — Qdrant Cloud Free Tier (`1 GB RAM / 4 GB disk`, `$0/mo`)**:
  1. Sign in at Qdrant Cloud and create a **Free Tier** cluster (note: some accounts/regions ask for a card for verification; use Option A if you want no card).
  2. Copy its HTTPS URL as `QDRANT_URL`, generate an API key as `QDRANT_API_KEY`, and leave `QDRANT_PATH` empty.
  3. On startup, the API calls `ensure_collection()` on `USER_COLLECTION` (`user_docs`) to create keyword indexes on `session_id`, `doc_id`, `content_hash` and an integer index on `expires_at_ts`.

### 2. Backend API — Render (`render.yaml` + Persistent Disk)

1. Push your branch to GitHub, open Render Dashboard -> **New** -> **Blueprint** (or **Web Service** using `Dockerfile`).
2. Ensure **Standard (2 GB RAM)** plan is selected (do not use 512 MB Free/Starter), Docker runtime, health check path `/health`.
3. Attach a **Persistent Disk** mounted at `/var/data` (`sizeGB: 2`).
4. Set environment variables (preconfigured in `render.yaml`):
   - **Secrets** (enter manually in Render):
     - `LLM_PROVIDER=gemini`
     - `LLM_API_KEY=<your Gemini API key>`
   - **Vectors, Storage, TTL & CORS**:
     - `QDRANT_PATH=/var/data/qdrant` (or clear `QDRANT_PATH` and set `QDRANT_URL` + `QDRANT_API_KEY` for Qdrant Cloud)
     - `ALLOWED_ORIGINS=https://<your-vercel-domain>.vercel.app`
     - `USER_FILES_DIR=/var/data/user_files`
     - `USAGE_CAPS_PATH=/var/data/usage_caps.json`
     - `UPLOAD_TTL_HOURS=24`
   - **Non-session-bypassable daily caps & reverse-proxy IP extraction**:
     - `TRUST_PROXY_HEADERS=true` and `TRUSTED_PROXY_HOPS=1`
     - `DAILY_QUESTIONS_PER_IP=50`, `DAILY_QUESTIONS_GLOBAL=500`
     - `DAILY_UPLOADS_PER_IP=20`, `DAILY_UPLOADS_GLOBAL=100`
     - `DAILY_OCR_PAGES_PER_IP=15`, `DAILY_OCR_PAGES_GLOBAL=150`
   - *(Optional S3/R2 instead of disk PDFs)*: set `S3_BUCKET`, `S3_ENDPOINT_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION=auto`.
5. Deploy and verify `https://<your-api>.onrender.com/health` returns `{"status":"ok"}`.

### 3. Frontend — Vercel (`web/`)

1. Import the repo in Vercel -> **Add New Project**.
2. Set **Root Directory** to `web`.
3. Add environment variable:
   - `NEXT_PUBLIC_API_URL=https://<your-api>.onrender.com`
4. Deploy. Once Vercel gives your production URL (e.g. `https://starcite-web.vercel.app`), update Render's `ALLOWED_ORIGINS` to that exact URL (no trailing slash) and redeploy/save Render env.
5. Verify in a clean browser profile: upload a small PDF, ask a cited question, open the PDF viewer, refresh and confirm `GET /documents` persists, and check `Usage` / `429` limits.
