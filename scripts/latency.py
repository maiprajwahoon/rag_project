"""In-process 30-question latency profiler reporting p50 and p95 per RAG stage."""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from qdrant_client.http.exceptions import ResponseHandlingException

from rag_project.api_models import ChatMessage, ChatRequest
from rag_project.config import get_settings
from rag_project.evaluation.bench import (
    extract_doc_title,
    load_bench_docs,
    load_bench_questions,
)
from rag_project.generation.generator import UPLOADS_REFUSAL_TEXT, Generator
from rag_project.generation.llm import DEFAULT_MODEL, GeminiClient
from rag_project.generation.prompts import load_prompt
from rag_project.indexing.embedder import Embedder
from rag_project.indexing.store import QdrantStore
from rag_project.ingestion.chunker import chunk_documents
from rag_project.ingestion.models import Document
from rag_project.tracing import capture_stage_timings
from rag_project.user_docs import SessionRateLimiter, UserDocsRuntime, chat

STAGES = (
    "embed_query",
    "vector_search",
    "bm25_search",
    "fusion",
    "rewrite",
    "generate",
    "ttft",
    "verify",
    "total",
)


class _UnlimitedRateLimiter(SessionRateLimiter):
    def check_and_record(
        self, bucket: str, session_id: str, limit: int, window_seconds: int
    ) -> int | None:
        return None


@dataclass(frozen=True)
class LatencyCase:
    """One fixed prompt case (optionally with conversation history)."""

    id: str
    question: str
    history: list[ChatMessage]


def build_fixed_cases() -> list[LatencyCase]:
    """Build 30 fixed reproducible questions (including 6 with chat history)."""
    test_items = [
        q for q in load_bench_questions(Path("eval/bench/questions.jsonl")) if q.split == "test"
    ][:30]

    # Attach short conversation history to 6 fixed items so rewrite latency is measured:
    # 3 standalone with unrelated history, 3 follow-ups referencing earlier turn.
    history_map: dict[int, list[ChatMessage]] = {
        0: [
            ChatMessage(role="user", content="Tell me about Brimholm ferry rules."),
            ChatMessage(role="assistant", content="Bicycles use the aft deck with a 2.50 BHM fee."),
        ],
        2: [
            ChatMessage(role="user", content="How many staff stay during Solstice Pause?"),
            ChatMessage(role="assistant", content="At most 14 staff stay on Skeleton Watch."),
        ],
        5: [
            ChatMessage(role="user", content="We were checking lost badge procedures."),
            ChatMessage(role="assistant", content="Report lost badges to Security Kiosk 2."),
        ],
        8: [
            ChatMessage(role="user", content="Explain Kestrel-4 reagents."),
            ChatMessage(role="assistant", content="PPC-7 mixes BSM-2, Thallin-B, Solvent M-19, Trehalose-R."),
        ],
        12: [
            ChatMessage(role="user", content="What about CryoStep V freezer operation?"),
            ChatMessage(role="assistant", content="CryoStep V uses nitrogen manifold pressure monitoring."),
        ],
        16: [
            ChatMessage(role="user", content="Discuss Brimholm harbor levies."),
            ChatMessage(role="assistant", content="Vessels discharging cargo pay a Pier Tonnage Levy."),
        ],
    }

    cases: list[LatencyCase] = []
    for idx, item in enumerate(test_items):
        cases.append(
            LatencyCase(
                id=item.id,
                question=item.question,
                history=history_map.get(idx, []),
            )
        )
    return cases


def percentile(values: list[float], pct: float) -> float:
    """Compute linear-interpolated percentile over a sorted/unsorted float list."""
    if not values:
        return 0.0
    ordered = sorted(values)
    k = (len(ordered) - 1) * (pct / 100.0)
    lo = math.floor(k)
    hi = min(len(ordered) - 1, lo + 1)
    frac = k - lo
    return ordered[lo] + (ordered[hi] - ordered[lo]) * frac


def _git_commit_short() -> str:
    try:
        res = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        )
        return res.stdout.strip() or "unknown"
    except (subprocess.SubprocessError, OSError):
        return "unknown"


def _index_docs(store: QdrantStore, embedder: Embedder, session_id: str) -> None:
    store.ensure_collection()
    docs = load_bench_docs(Path("eval/bench/docs"))
    now_iso = datetime.now(UTC).isoformat()
    for filename, text in docs.items():
        doc_id = uuid.uuid4().hex
        doc = Document(
            source_path=filename,
            title=extract_doc_title(filename, text),
            text=text,
        )
        chunks = chunk_documents([doc])
        for idx, ch in enumerate(chunks):
            ch.doc_id = doc_id
            ch.chunk_id = f"{doc_id}::{idx:04d}"
            ch.chunk_index = idx
        vectors = embedder.embed_documents([c.text for c in chunks])
        store.upsert_chunks(
            chunks,
            vectors,
            extra_payload={
                "session_id": session_id,
                "doc_id": doc_id,
                "filename": filename,
                "uploaded_at": now_iso,
            },
        )


def format_latency_report(
    samples: list[dict[str, float]],
    *,
    label: str,
    model_name: str,
    commit_hash: str,
    date_str: str,
) -> str:
    """Format per-stage and total p50/p95 report as markdown."""
    lines = [
        f"# Latency Report ({label})",
        "",
        f"- **Date**: {date_str}",
        f"- **Model**: `{model_name}`",
        f"- **Commit**: `{commit_hash}`",
        f"- **Questions**: {len(samples)}",
        "",
        "| Stage | Non-zero runs | p50 (ms) | p95 (ms) | p50 (s) | p95 (s) |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for stage in STAGES:
        all_vals = [s.get(stage, 0.0) for s in samples]
        nonzero = [v for v in all_vals if v > 0.0]
        p50 = percentile(all_vals, 50.0)
        p95 = percentile(all_vals, 95.0)
        lines.append(
            f"| `{stage}` | {len(nonzero)}/{len(samples)} "
            f"| {p50:.1f} | {p95:.1f} | {p50 / 1000.0:.3f} | {p95 / 1000.0:.3f} |"
        )
    lines.append("")
    return "\n".join(lines)


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qdrant-url", default=None, help="Override QDRANT_URL.")
    parser.add_argument("--model", default=DEFAULT_MODEL, help="Gemini model name.")
    parser.add_argument("--label", default="baseline", help="Report label.")
    parser.add_argument(
        "--out",
        default="eval/latency/report.md",
        help="Output markdown report path.",
    )
    parser.add_argument(
        "--json-out",
        default=None,
        help="Optional path to save raw JSON summary metrics.",
    )
    return parser.parse_args()


def main() -> int:
    """Run 30 fixed questions in-process and write p50/p95 stage timings."""
    args = _parse_args()
    if args.qdrant_url:
        os.environ["QDRANT_URL"] = args.qdrant_url
        if "localhost" in args.qdrant_url or "127.0.0.1" in args.qdrant_url:
            os.environ["QDRANT_API_KEY"] = ""
        get_settings.cache_clear()
    get_settings()

    session_id = str(uuid.uuid4())
    user_store = QdrantStore(collection_name=f"latency_{uuid.uuid4().hex[:8]}")
    embedder = Embedder()
    llm = GeminiClient(model=args.model)
    runtime = UserDocsRuntime(
        embedder=embedder,
        user_store=user_store,
        fastapi_store=user_store,
        llm=llm,
        uploads_generator=Generator(
            llm, prompt=load_prompt("uploads_v2"), refusal_text=UPLOADS_REFUSAL_TEXT
        ),
        fastapi_generator=Generator(llm),
    )
    limiter = _UnlimitedRateLimiter()
    cases = build_fixed_cases()
    samples: list[dict[str, float]] = []

    try:
        print(f"[setup] Indexing 3 docs into temp session {session_id[:8]}...")
        _index_docs(user_store, embedder, session_id)
        for idx, case in enumerate(cases, start=1):
            with capture_stage_timings() as bucket:
                t0 = time.perf_counter()
                res = chat(
                    ChatRequest(
                        question=case.question,
                        workspace="uploads",
                        history=case.history,
                        mode="auto",
                    ),
                    session_id=session_id,
                    runtime=runtime,
                    limiter=limiter,
                )
                total_ms = (time.perf_counter() - t0) * 1000.0
                bucket.set_metric("total", total_ms)
            samples.append(dict(bucket.timings_ms))
            print(
                f"[{idx}/{len(cases)}] {case.id}: total={total_ms:.0f}ms "
                f"(gen={bucket.timings_ms.get('generate', 0.0):.0f}ms, "
                f"ttft={bucket.timings_ms.get('ttft', 0.0):.0f}ms, "
                f"refused={res.refused})"
            )
    finally:
        try:
            user_store.delete_session(session_id)
            user_store._client.delete_collection(user_store._collection_name)
        except (ResponseHandlingException, OSError) as exc:
            print(f"[cleanup] warning: {exc}")

    date_str = datetime.now(UTC).strftime("%Y-%m-%d")
    commit_hash = _git_commit_short()
    report = format_latency_report(
        samples,
        label=args.label,
        model_name=args.model,
        commit_hash=commit_hash,
        date_str=date_str,
    )
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(report, encoding="utf-8")
    print(f"Wrote {out_path}")

    if args.json_out:
        summary = {
            "label": args.label,
            "model": args.model,
            "date": date_str,
            "commit": commit_hash,
            "stages": {
                stage: {
                    "p50_ms": round(percentile([s.get(stage, 0.0) for s in samples], 50.0), 1),
                    "p95_ms": round(percentile([s.get(stage, 0.0) for s in samples], 95.0), 1),
                }
                for stage in STAGES
            },
        }
        jp = Path(args.json_out)
        jp.parent.mkdir(parents=True, exist_ok=True)
        jp.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
