# Deployment & Cold-Start Keep-Alive Guide

The FastAPI backend (`rag_project.api:app`) loads `BAAI/bge-small-en-v1.5` (~130 MB weights plus PyTorch runtime) and warms up the demo workspace BM25 index once during server startup (`lifespan`), while `GET /health` remains completely zero-dependency and instant (`{"status": "ok"}`) without loading models or hitting Qdrant.

## Startup & Health Behavior

- **Startup warmup**: `lifespan` initializes the embedder, embeds one `"warmup query"` string to JIT-warm the inference path and prime the query-embedding LRU cache, and prebuilds the demo `fastapi_docs` BM25 index in memory when Qdrant is reachable.
- **Instant `/health`**: `GET /health` returns HTTP `200` immediately with no model initialization or vector-store round-trips, making it safe for frequent liveness/keep-alive probes.
- **Worker count**: Run with `--workers 1` on small instances (512 MB–2 GB RAM) so PyTorch/BGE is only loaded into memory once. Use async concurrency and bounded thread pools (`EXTRACT_WORKERS=4`) inside the single process.

```bash
uvicorn rag_project.api:app --host 0.0.0.0 --port 8000 --workers 1
```

## Keep-Alive Options (Avoiding Cold Starts)

Hosted free/scale-to-zero containers sleep after ~5–15 minutes of inactivity. Once asleep, the next request waits 20–60 s while the container boots and loads `BAAI/bge-small-en-v1.5`. Choose one of the options below depending on your host:

### 1. Platform Always-On / Min-Instances (Best Reliability)

- **Google Cloud Run**: set `--min-instances=1` (and `--cpu-boost` for faster startup if scaling beyond 1).
- **Fly.io**: in `fly.toml`, set `auto_stop_machines = "off"` and `min_machines_running = 1`.
- **Render / Railway**: use an always-on instance tier (`Starter` or higher on Render) so the process never suspends.

### 2. External HTTP Keep-Alive Ping on `/health` (Free Tiers)

If your host scales to zero on idle (for example Render Free, Cloud Run `min-instances=0`, or Hugging Face Spaces), ping `GET /health` every **5–10 minutes**:

- **UptimeRobot / Better Stack / Cron-Job.org**: monitor `https://<your-api-domain>/health` at a 5-minute interval expecting HTTP `200`.
- **GitHub Actions scheduled workflow**: ping `/health` via `curl -fsS --max-time 10` on a cron schedule (note: GitHub cron triggers have ±5–15 min jitter, so combine with a monitoring service if strict uptime matters).

Because `GET /health` only confirms the ASGI loop is responsive and executes no model or LLM calls, keep-alive pings consume negligible CPU and zero Gemini/Qdrant quota.

### 3. Docker Container Healthcheck

```dockerfile
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8000/health || exit 1
```

Set `--start-period` to at least `45s` so the one-time model load and warmup in `lifespan` finish before Docker counts failed health probes.

### 4. Qdrant Cloud Keep-Alive & Cold Start UI

- **Qdrant Cloud**: Free-tier clusters may pause after extended inactivity (~7 days without API requests). Re-indexing or a periodic `/documents` check prevents pausing, and the shared `QdrantClient` pool reuses TCP/TLS connections across requests.
- **Frontend cold-start notice**: The `web/` client automatically switches to a `"Waking the server up, this can take up to a minute"` message if initial requests take more than 5 seconds when hitting a sleeping instance.
