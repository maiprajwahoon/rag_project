"""In-process 30-question latency profiler reporting p50 and p95 per RAG stage."""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import subprocess
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from fastapi import HTTPException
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
from rag_project.user_docs import SessionRateLimiter, UserDocsRuntime, chat, chat_stream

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
    before_json: Path | None = None,
) -> str:
    """Format per-stage and total p50/p95 report (and optional comparison) as markdown."""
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
    after_stats: dict[str, tuple[float, float]] = {}
    for stage in STAGES:
        all_vals = [s.get(stage, 0.0) for s in samples]
        nonzero = [v for v in all_vals if v > 0.0]
        p50 = percentile(all_vals, 50.0)
        p95 = percentile(all_vals, 95.0)
        after_stats[stage] = (p50, p95)
        lines.append(
            f"| `{stage}` | {len(nonzero)}/{len(samples)} "
            f"| {p50:.1f} | {p95:.1f} | {p50 / 1000.0:.3f} | {p95 / 1000.0:.3f} |"
        )
    if before_json is not None and before_json.exists():
        baseline = json.loads(before_json.read_text(encoding="utf-8"))
        base_stages = baseline.get("stages", {})
        lines.extend(
            [
                "",
                "## Before vs After Comparison",
                "",
                "| Stage | Baseline p50 | After p50 | Baseline p95 | After p95 | p50 Change |",
                "| --- | --- | --- | --- | --- | --- |",
            ]
        )
        for stage in STAGES:
            b_p50 = float(base_stages.get(stage, {}).get("p50_ms", 0.0))
            b_p95 = float(base_stages.get(stage, {}).get("p95_ms", 0.0))
            a_p50, a_p95 = after_stats[stage]
            if b_p50 > 0:
                delta_pct = ((a_p50 - b_p50) / b_p50) * 100.0
                delta_str = f"{delta_pct:+.1f}%"
            else:
                delta_str = "n/a"
            lines.append(
                f"| `{stage}` | {b_p50:.1f} ms ({b_p50/1000:.2f} s) "
                f"| {a_p50:.1f} ms ({a_p50/1000:.2f} s) "
                f"| {b_p95:.1f} ms ({b_p95/1000:.2f} s) "
                f"| {a_p95:.1f} ms ({a_p95/1000:.2f} s) | {delta_str} |"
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
    parser.add_argument(
        "--compare-models",
        nargs="+",
        default=None,
        help="Benchmark multiple candidate Gemini models on the 30 fixed questions.",
    )
    parser.add_argument(
        "--models-out",
        default="eval/latency/models.md",
        help="Output markdown path for --compare-models comparison table.",
    )
    parser.add_argument(
        "--thinking-budget",
        type=int,
        default=0,
        help="Thinking token budget passed to GeminiClient during benchmarking.",
    )
    parser.add_argument(
        "--max-output-tokens",
        type=int,
        default=1024,
        help="Max output tokens passed to GeminiClient during benchmarking.",
    )
    parser.add_argument(
        "--pace-seconds",
        type=float,
        default=4.2,
        help="Delay between calls (excluded from measured latency) to respect 15 RPM.",
    )
    parser.add_argument(
        "--stream",
        action="store_true",
        help="Measure POST /chat/stream SSE end-to-end TTFT and completion latency.",
    )
    parser.add_argument(
        "--compare-before",
        default=None,
        help="Optional baseline JSON path to render a Before vs After table.",
    )
    return parser.parse_args()


_MODELS_CACHE_PATH = Path("eval/cache/models_bench.json")


def _load_models_cache() -> dict[str, dict[str, object]]:
    if not _MODELS_CACHE_PATH.exists():
        return {}
    return json.loads(_MODELS_CACHE_PATH.read_text(encoding="utf-8"))  # type: ignore[no-any-return]


def _save_models_cache(cache: dict[str, dict[str, object]]) -> None:
    _MODELS_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    _MODELS_CACHE_PATH.write_text(json.dumps(cache, indent=2), encoding="utf-8")


def _benchmark_single_model(
    model_name: str,
    cases: list[LatencyCase],
    user_store: QdrantStore,
    embedder: Embedder,
    session_id: str,
    limiter: SessionRateLimiter,
    thinking_budget: int | None,
    max_output_tokens: int | None,
    pace_seconds: float,
) -> dict[str, float | str]:
    llm = GeminiClient(
        model=model_name,
        thinking_budget=thinking_budget,
        max_output_tokens=max_output_tokens,
    )
    runtime = UserDocsRuntime(
        embedder=embedder,
        user_store=user_store,
        fastapi_store=user_store,
        llm=llm,
        uploads_generator=Generator(
            llm, prompt=load_prompt("uploads_v2"), refusal_text=UPLOADS_REFUSAL_TEXT
        ),
        fastapi_generator=Generator(llm),
        fast_llm=llm,
    )
    cache = _load_models_cache()
    totals: list[float] = []
    gen_times: list[float] = []
    valid_citations = 0
    answered = 0
    support_scores: list[float] = []
    unanswerable_ids = {f"b{i}" for i in range(34, 41)}
    unans_total = 0
    unans_refused = 0

    for idx, case in enumerate(cases, start=1):
        cache_key = f"{model_name}::{case.id}"
        if cache_key in cache:
            rec = cache[cache_key]
            dt_ms = float(str(rec["dt_ms"]))
            gen_ms = float(str(rec["gen_ms"]))
            refused = bool(rec["refused"])
            valid_cit = bool(rec["valid_cit"])
            support = rec["support"]
            print(f"[{model_name} {idx}/{len(cases)}] {case.id}: cached ({dt_ms:.0f}ms)")
        else:
            try:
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
                    dt_ms = (time.perf_counter() - t0) * 1000.0
            except HTTPException as exc:
                print(f"[{model_name} {idx}/{len(cases)}] {case.id}: ERROR {exc.status_code} ({exc.detail})")
                return {
                    "model": model_name,
                    "p50_ms": "n/a",
                    "p95_ms": "n/a",
                    "gen_p50_ms": "n/a",
                    "citation_validity": f"err@{idx}/{len(cases)} ({exc.detail})",
                    "avg_support_score": "n/a",
                    "unans_refusal": "n/a",
                }
            gen_ms = bucket.timings_ms.get("generate", 0.0)
            refused = res.refused
            valid_cit = bool(
                res.citations and all(c.chunk_id and c.text for c in res.citations)
            )
            support = res.groundedness_score
            cache[cache_key] = {
                "dt_ms": round(dt_ms, 1),
                "gen_ms": round(gen_ms, 1),
                "refused": refused,
                "valid_cit": valid_cit,
                "support": support,
            }
            _save_models_cache(cache)
            print(
                f"[{model_name} {idx}/{len(cases)}] {case.id}: "
                f"{dt_ms:.0f}ms refused={refused} support={support}"
            )
            if pace_seconds > 0 and idx < len(cases):
                # Extra pause after exhaustive/multi-call turns so we stay under 15 RPM
                extra = pace_seconds * 2.0 if res.search_mode == "exhaustive" else pace_seconds
                time.sleep(extra)

        totals.append(dt_ms)
        gen_times.append(gen_ms)
        if case.id in unanswerable_ids:
            unans_total += 1
            if refused:
                unans_refused += 1
        if not refused:
            answered += 1
            if valid_cit:
                valid_citations += 1
            if isinstance(support, (int, float)):
                support_scores.append(float(support))

    cit_rate = (valid_citations / answered * 100.0) if answered else 0.0
    avg_support = sum(support_scores) / len(support_scores) if support_scores else 0.0
    ref_rate = (unans_refused / unans_total * 100.0) if unans_total else 0.0
    return {
        "model": model_name,
        "p50_ms": round(percentile(totals, 50.0), 1),
        "p95_ms": round(percentile(totals, 95.0), 1),
        "gen_p50_ms": round(percentile(gen_times, 50.0), 1),
        "citation_validity": f"{cit_rate:.1f}%",
        "avg_support_score": f"{avg_support:.3f}",
        "unans_refusal": f"{ref_rate:.1f}%",
    }


async def _consume_stream_timing(
    resp: object, t0: float
) -> tuple[float | None, bool]:
    first_visible_ms: float | None = None
    refused = False
    body_iter = resp.body_iterator  # type: ignore[attr-defined]
    async for raw_chunk in body_iter:
        chunk_str = (
            raw_chunk.decode("utf-8") if isinstance(raw_chunk, bytes) else str(raw_chunk)
        )
        if first_visible_ms is None and (
            "event: token\n" in chunk_str or "event: replace\n" in chunk_str
        ):
            first_visible_ms = (time.perf_counter() - t0) * 1000.0
        if "event: done\n" in chunk_str and '"refused": true' in chunk_str:
            refused = True
    return first_visible_ms, refused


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
    limiter = _UnlimitedRateLimiter()
    cases = build_fixed_cases()

    if args.compare_models:
        rows: list[dict[str, float | str]] = []
        try:
            print(f"[setup] Indexing 3 docs into temp session {session_id[:8]}...")
            _index_docs(user_store, embedder, session_id)
            for model_name in args.compare_models:
                rows.append(
                    _benchmark_single_model(
                        model_name,
                        cases,
                        user_store,
                        embedder,
                        session_id,
                        limiter,
                        args.thinking_budget,
                        args.max_output_tokens,
                        args.pace_seconds,
                    )
                )
        finally:
            try:
                user_store.delete_session(session_id)
                user_store._client.delete_collection(user_store._collection_name)
            except (ResponseHandlingException, OSError) as exc:
                print(f"[cleanup] warning: {exc}")

        date_str = datetime.now(UTC).strftime("%Y-%m-%d")
        commit_hash = _git_commit_short()
        lines = [
            "# Gemini Model Tiering Benchmark (30 fixed questions)",
            "",
            f"- **Date**: {date_str}",
            f"- **Commit**: `{commit_hash}`",
            f"- **Config**: `thinking_budget={args.thinking_budget}`, `max_output_tokens={args.max_output_tokens}`",
            "",
            "| Model | Total p50 (ms) | Total p95 (ms) | Generate p50 (ms) | Citation validity | Avg support score | Unanswerable refusal |",
            "| --- | --- | --- | --- | --- | --- | --- |",
        ]
        for r in rows:
            lines.append(
                f"| `{r['model']}` | {r['p50_ms']} | {r['p95_ms']} | {r['gen_p50_ms']} "
                f"| {r['citation_validity']} | {r['avg_support_score']} | {r['unans_refusal']} |"
            )
        lines.append("")
        models_path = Path(args.models_out)
        models_path.parent.mkdir(parents=True, exist_ok=True)
        models_path.write_text("\n".join(lines), encoding="utf-8")
        print(f"Wrote {models_path}")
        return 0

    llm = GeminiClient(
        model=args.model,
        thinking_budget=args.thinking_budget,
        max_output_tokens=args.max_output_tokens,
    )
    runtime = UserDocsRuntime(
        embedder=embedder,
        user_store=user_store,
        fastapi_store=user_store,
        llm=llm,
        uploads_generator=Generator(
            llm, prompt=load_prompt("uploads_v2"), refusal_text=UPLOADS_REFUSAL_TEXT
        ),
        fastapi_generator=Generator(llm),
        fast_llm=llm,
    )
    samples: list[dict[str, float]] = []

    try:
        print(f"[setup] Indexing 3 docs into temp session {session_id[:8]}...")
        _index_docs(user_store, embedder, session_id)
        embedder.embed_query("warmup query")
        for idx, case in enumerate(cases, start=1):
            with capture_stage_timings() as bucket:
                t0 = time.perf_counter()
                refused = False
                if args.stream:
                    resp = chat_stream(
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
                    first_visible_ms, refused = asyncio.run(
                        _consume_stream_timing(resp, t0)
                    )
                    total_ms = (time.perf_counter() - t0) * 1000.0
                    if first_visible_ms is not None:
                        bucket.set_metric("ttft", first_visible_ms)
                    bucket.set_metric("total", total_ms)
                else:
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
                    refused = res.refused
                    total_ms = (time.perf_counter() - t0) * 1000.0
                    bucket.set_metric("total", total_ms)
            samples.append(dict(bucket.timings_ms))
            print(
                f"[{idx}/{len(cases)}] {case.id}: total={total_ms:.0f}ms "
                f"(gen={bucket.timings_ms.get('generate', 0.0):.0f}ms, "
                f"ttft={bucket.timings_ms.get('ttft', 0.0):.0f}ms, "
                f"refused={refused})"
            )
            if args.pace_seconds > 0 and idx < len(cases):
                time.sleep(args.pace_seconds)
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
        before_json=Path(args.compare_before) if args.compare_before else None,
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
