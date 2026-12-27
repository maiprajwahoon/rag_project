"""Manual benchmark runner: DocChat (POST /chat path) vs long-context Gemini baseline."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

from qdrant_client.http.exceptions import ResponseHandlingException

from rag_project.api_models import ChatRequest
from rag_project.config import get_settings
from rag_project.evaluation.bench import (
    BenchCallBudgetExceeded,
    BenchQuestion,
    BenchRunRecord,
    BudgetedInnerLLM,
    CountingLLM,
    SharedCallBudget,
    build_corpus_prompt,
    evaluate_split,
    extract_doc_title,
    judge_bench_answer,
    load_bench_docs,
    load_bench_questions,
    normalize_quote,
    normalize_ws,
    run_baseline_question,
    save_bench_outputs,
    update_readme_benchmark,
)
from rag_project.evaluation.generation_eval import CachedLLM
from rag_project.generation.generator import UPLOADS_REFUSAL_TEXT, Generator
from rag_project.generation.llm import DEFAULT_MODEL, GeminiClient
from rag_project.generation.prompts import load_prompt
from rag_project.indexing.embedder import Embedder
from rag_project.indexing.store import QdrantStore
from rag_project.ingestion.chunker import chunk_documents
from rag_project.ingestion.models import Document
from rag_project.user_docs import SessionRateLimiter, UserDocsRuntime, chat

MAX_BENCH_CALLS = 200
_BENCH_DIR = Path("eval/bench")
_CACHE_DIR = Path("eval/cache")


class _UnlimitedRateLimiter(SessionRateLimiter):
    def check_and_record(
        self, bucket: str, session_id: str, limit: int, window_seconds: int
    ) -> int | None:
        return None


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


def _load_cached_runs(path: Path) -> dict[tuple[str, str], BenchRunRecord]:
    if not path.exists():
        return {}
    raw = json.loads(path.read_text(encoding="utf-8"))
    out: dict[tuple[str, str], BenchRunRecord] = {}
    for entry in raw:
        rec = BenchRunRecord.model_validate(entry)
        out[(rec.system, rec.question_id)] = rec
    return out


def _save_cached_runs(path: Path, runs: dict[tuple[str, str], BenchRunRecord]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ordered = sorted(runs.values(), key=lambda r: (r.system, r.question_id))
    path.write_text(
        json.dumps([r.model_dump() for r in ordered], indent=2),
        encoding="utf-8",
    )


def _index_bench_documents(
    docs: dict[str, str],
    session_id: str,
    store: QdrantStore,
    embedder: Embedder,
) -> None:
    store.ensure_collection()
    now_iso = datetime.now(UTC).isoformat()
    for filename, text in docs.items():
        doc_id = uuid.uuid4().hex
        document = Document(
            source_path=filename,
            title=extract_doc_title(filename, text),
            text=text,
        )
        chunks = chunk_documents([document])
        for idx, chunk in enumerate(chunks):
            chunk.doc_id = doc_id
            chunk.chunk_id = f"{doc_id}::{idx:04d}"
            chunk.chunk_index = idx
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


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--model",
        default=DEFAULT_MODEL,
        help="Gemini model used for DocChat, baseline, and judge.",
    )
    parser.add_argument(
        "--max-calls",
        type=int,
        default=int(os.environ.get("MAX_BENCH_CALLS", MAX_BENCH_CALLS)),
        help="Hard cap on real (uncached) LLM API calls per invocation.",
    )
    parser.add_argument(
        "--qdrant-url",
        default=None,
        help="Optional Qdrant URL override (defaults to Settings.qdrant_url).",
    )
    parser.add_argument(
        "--template-only",
        action="store_true",
        help="Write placeholder 'not yet run' results and README section without calling LLMs.",
    )
    parser.add_argument(
        "--rescore",
        action="store_true",
        help="Recompute metrics on saved eval/bench/results.json records with 0 LLM calls.",
    )
    return parser.parse_args()


def main() -> int:
    """Run (or resume) the DocChat vs baseline benchmark and write reports."""
    args = _parse_args()
    if args.qdrant_url:
        os.environ["QDRANT_URL"] = args.qdrant_url
        if "localhost" in args.qdrant_url or "127.0.0.1" in args.qdrant_url:
            os.environ["QDRANT_API_KEY"] = ""
        get_settings.cache_clear()
    get_settings()
    docs = load_bench_docs(_BENCH_DIR / "docs")
    questions: list[BenchQuestion] = load_bench_questions(_BENCH_DIR / "questions.jsonl")
    corpus_prompt = build_corpus_prompt(docs)
    corpus_legacy = normalize_ws("\n".join(docs.values()))
    corpus_norm = normalize_quote("\n".join(docs.values()))
    judge_prompt = load_prompt("bench_judge_v1")
    date_str = datetime.now(UTC).strftime("%Y-%m-%d")
    commit_hash = _git_commit_short()

    if args.rescore:
        existing_payload = json.loads(
            (_BENCH_DIR / "results.json").read_text(encoding="utf-8")
        )
        all_records = [
            BenchRunRecord.model_validate(r)
            for r in existing_payload.get("records", [])
        ]
        legacy_metrics = [
            evaluate_split(
                questions,
                all_records,
                corpus_legacy,
                sys_name,
                split,
                use_legacy_ws=True,
            )
            for split in ("test", "dev")
            for sys_name in ("docchat", "baseline_gemini")
        ]
        metrics = [
            evaluate_split(questions, all_records, corpus_norm, sys_name, split)
            for split in ("test", "dev")
            for sys_name in ("docchat", "baseline_gemini")
        ]
        md_path = save_bench_outputs(
            _BENCH_DIR,
            records=all_records,
            metrics=metrics,
            legacy_metrics=legacy_metrics,
            date_str=str(existing_payload.get("date", date_str)),
            model_name=str(existing_payload.get("model", args.model)),
            commit_hash=str(existing_payload.get("commit", commit_hash)),
            judge_prompt=judge_prompt,
            status_note=str(existing_payload.get("status", "Rescored (0 LLM calls)")),
        )
        update_readme_benchmark(Path("README.md"), md_path.read_text(encoding="utf-8"))
        print(f"Rescored {len(all_records)} records -> {md_path} and README.md")
        return 0

    runs_cache_path = _CACHE_DIR / "bench_runs.json"
    runs = _load_cached_runs(runs_cache_path)

    if args.template_only:
        metrics = [
            evaluate_split(questions, list(runs.values()), corpus_norm, sys_name, split)
            for split in ("test", "dev")
            for sys_name in ("docchat", "baseline_gemini")
        ]
        md_path = save_bench_outputs(
            _BENCH_DIR,
            records=list(runs.values()),
            metrics=metrics,
            date_str=date_str,
            model_name=args.model,
            commit_hash=commit_hash,
            judge_prompt=judge_prompt,
            status_note="Not yet run (awaiting Gemini / Qdrant run)",
        )
        update_readme_benchmark(Path("README.md"), md_path.read_text(encoding="utf-8"))
        print(f"Wrote template results to {md_path} and updated README.md.")
        return 0

    budget = SharedCallBudget(args.max_calls)
    gen_cached = CachedLLM(
        BudgetedInnerLLM(GeminiClient(model=args.model), budget),
        cache_path=_CACHE_DIR / f"bench_gen_{args.model}.json",
        min_interval=0.5,
        namespace=f"gen:{args.model}",
    )
    judge_cached = CachedLLM(
        BudgetedInnerLLM(GeminiClient(model=args.model, temperature=0.0), budget),
        cache_path=_CACHE_DIR / f"bench_judge_{args.model}.json",
        min_interval=0.5,
        namespace=f"judge:{args.model}",
    )
    gen_counter = CountingLLM(gen_cached)

    session_id = str(uuid.uuid4())
    user_store = QdrantStore(collection_name=f"bench_{uuid.uuid4().hex[:8]}")
    embedder = Embedder()
    fastapi_generator = Generator(gen_counter)
    uploads_generator = Generator(
        gen_counter,
        prompt=load_prompt("uploads_v2"),
        refusal_text=UPLOADS_REFUSAL_TEXT,
    )
    runtime = UserDocsRuntime(
        embedder=embedder,
        user_store=user_store,
        fastapi_store=user_store,
        llm=gen_counter,
        uploads_generator=uploads_generator,
        fastapi_generator=fastapi_generator,
    )
    limiter = _UnlimitedRateLimiter()

    interrupted = False
    try:
        need_docchat = any(("docchat", q.id) not in runs for q in questions)
        if need_docchat:
            print(f"[setup] Indexing {len(docs)} benchmark docs into temp session {session_id[:8]}...")
            _index_bench_documents(docs, session_id, user_store, embedder)

        total = len(questions)
        for idx, q in enumerate(questions, start=1):
            key = ("docchat", q.id)
            if key in runs:
                print(f"[docchat {idx}/{total}] {q.id}: cached")
                continue
            gen_counter.reset()
            t0 = time.perf_counter()
            res = chat(
                ChatRequest(question=q.question, workspace="uploads", mode="auto"),
                session_id=session_id,
                runtime=runtime,
                limiter=limiter,
            )
            dt_ms = (time.perf_counter() - t0) * 1000.0
            runs[key] = BenchRunRecord(
                question_id=q.id,
                split=q.split,
                system="docchat",
                answerable=q.answerable,
                refused=res.refused,
                answer=res.answer,
                quotes=[c.text for c in res.citations],
                latency_ms=round(dt_ms, 1),
                llm_calls=gen_counter.calls,
            )
            _save_cached_runs(runs_cache_path, runs)
            print(
                f"[docchat {idx}/{total}] {q.id} ({q.split}): "
                f"refused={res.refused}, citations={len(res.citations)}, "
                f"calls={gen_counter.calls}, {dt_ms:.0f} ms "
                f"(budget {budget.real_calls}/{budget.max_calls})"
            )

        for idx, q in enumerate(questions, start=1):
            key = ("baseline_gemini", q.id)
            if key in runs:
                print(f"[baseline {idx}/{total}] {q.id}: cached")
                continue
            gen_counter.reset()
            t0 = time.perf_counter()
            refused, answer, quotes = run_baseline_question(
                q.question, corpus_prompt, gen_counter
            )
            dt_ms = (time.perf_counter() - t0) * 1000.0
            runs[key] = BenchRunRecord(
                question_id=q.id,
                split=q.split,
                system="baseline_gemini",
                answerable=q.answerable,
                refused=refused,
                answer=answer,
                quotes=quotes,
                latency_ms=round(dt_ms, 1),
                llm_calls=gen_counter.calls,
            )
            _save_cached_runs(runs_cache_path, runs)
            print(
                f"[baseline {idx}/{total}] {q.id} ({q.split}): "
                f"refused={refused}, quotes={len(quotes)}, "
                f"calls={gen_counter.calls}, {dt_ms:.0f} ms "
                f"(budget {budget.real_calls}/{budget.max_calls})"
            )

        q_by_id = {q.id: q for q in questions}
        to_judge = [
            r
            for r in runs.values()
            if r.answerable and not r.refused and r.judged_correct is None
        ]
        for idx, rec in enumerate(to_judge, start=1):
            rec.judged_correct = judge_bench_answer(
                q_by_id[rec.question_id], rec.answer, judge_cached
            )
            _save_cached_runs(runs_cache_path, runs)
            print(
                f"[judge {idx}/{len(to_judge)}] {rec.system} {rec.question_id}: "
                f"correct={rec.judged_correct} "
                f"(budget {budget.real_calls}/{budget.max_calls})"
            )
    except BenchCallBudgetExceeded as exc:
        interrupted = True
        print(f"[stop] {exc} Partial results saved for resume.")
    finally:
        try:
            user_store.delete_session(session_id)
            user_store._client.delete_collection(user_store._collection_name)
        except (ResponseHandlingException, OSError) as exc:
            print(f"[cleanup] warning: could not remove temporary collection ({exc})")

    all_records = list(runs.values())
    metrics = [
        evaluate_split(questions, all_records, corpus_norm, sys_name, split)
        for split in ("test", "dev")
        for sys_name in ("docchat", "baseline_gemini")
    ]
    complete = len(all_records) == 2 * len(questions) and not any(
        r.answerable and not r.refused and r.judged_correct is None for r in all_records
    )
    status = (
        f"Completed ({len(questions)} questions, {budget.real_calls} uncached calls)"
        if complete and not interrupted
        else f"Partial ({len(all_records)}/{2 * len(questions)} runs cached; rerun to resume)"
    )
    md_path = save_bench_outputs(
        _BENCH_DIR,
        records=all_records,
        metrics=metrics,
        date_str=date_str,
        model_name=args.model,
        commit_hash=commit_hash,
        judge_prompt=judge_prompt,
        status_note=status,
    )
    update_readme_benchmark(Path("README.md"), md_path.read_text(encoding="utf-8"))
    print(f"Saved {md_path} and updated README.md ({status}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
