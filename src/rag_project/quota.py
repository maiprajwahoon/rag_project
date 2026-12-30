"""Persistent per-IP and global daily quota tracking without a SQL database."""

from __future__ import annotations

import ipaddress
import json
import os
import tempfile
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Lock
from typing import Any, Literal, Protocol

from fastapi import Request
from pydantic import SecretStr

QuotaMetric = Literal["questions", "uploads", "ocr_pages"]


class DailyQuotaStore(Protocol):
    """Protocol implemented by persistent-disk and Supabase daily quota stores."""

    def check_and_consume(
        self,
        client_ip: str,
        metric: QuotaMetric,
        *,
        per_ip_limit: int,
        global_limit: int,
        amount: int = 1,
    ) -> tuple[bool, str | None, int]:
        """Check and consume daily quota for ``client_ip`` and global budget."""
        ...

_METRIC_LABELS: dict[QuotaMetric, str] = {
    "questions": "question",
    "uploads": "upload",
    "ocr_pages": "OCR page",
}


class QuotaExceededError(Exception):
    """Raised when a per-IP or global daily quota is exceeded."""

    def __init__(self, detail: str, retry_after: int) -> None:
        super().__init__(detail)
        self.detail = detail
        self.retry_after = retry_after


def _empty_bucket() -> dict[str, int]:
    return {"questions": 0, "uploads": 0, "ocr_pages": 0}


def _seconds_until_utc_midnight(now: datetime) -> int:
    tomorrow = (now + timedelta(days=1)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return max(1, int((tomorrow - now).total_seconds()))


def _normalize_ip_token(raw: str) -> str | None:
    candidate = raw.strip()
    if not candidate:
        return None
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


def extract_client_ip(
    request: Request,
    *,
    trust_proxy_headers: bool = True,
    trusted_proxy_hops: int = 1,
) -> str:
    """Resolve the caller's IP address, guarding against spoofed X-Forwarded-For."""
    if trust_proxy_headers:
        forwarded = request.headers.get("X-Forwarded-For", "")
        if forwarded:
            valid_ips = [
                ip
                for token in forwarded.split(",")
                if (ip := _normalize_ip_token(token)) is not None
            ]
            if valid_ips:
                hops = max(1, trusted_proxy_hops)
                idx = max(0, len(valid_ips) - hops)
                return valid_ips[idx]

    client_host = request.client.host if request.client is not None else ""
    if client_host:
        return _normalize_ip_token(client_host) or client_host
    return "unknown"


class PersistentDailyQuotaStore:
    """Atomic JSON-backed store for per-IP and global daily usage counters.

    Uses a single lock plus atomic temp-file + ``os.replace`` writes so daily
    caps survive server restarts and deployments without adding a SQL database.
    """

    def __init__(
        self,
        path: Path,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._path = path
        self._now_fn = now_fn or (lambda: datetime.now(UTC))
        self._lock = Lock()

    def _current_day(self) -> tuple[datetime, str]:
        now = self._now_fn()
        if now.tzinfo is None:
            now = now.replace(tzinfo=UTC)
        else:
            now = now.astimezone(UTC)
        return now, now.strftime("%Y-%m-%d")

    def _read_state(self, today_key: str) -> dict[str, Any]:
        default_state: dict[str, Any] = {
            "date": today_key,
            "global": _empty_bucket(),
            "ips": {},
        }
        if not self._path.is_file():
            return default_state
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return default_state
        if not isinstance(raw, dict) or raw.get("date") != today_key:
            return default_state

        global_raw = raw.get("global")
        global_bucket = _empty_bucket()
        if isinstance(global_raw, dict):
            for key in global_bucket:
                val = global_raw.get(key, 0)
                if isinstance(val, int) and not isinstance(val, bool) and val >= 0:
                    global_bucket[key] = val

        ips_raw = raw.get("ips")
        ips_clean: dict[str, dict[str, int]] = {}
        if isinstance(ips_raw, dict):
            for ip_key, ip_val in ips_raw.items():
                if not isinstance(ip_key, str) or not isinstance(ip_val, dict):
                    continue
                bucket = _empty_bucket()
                for key in bucket:
                    val = ip_val.get(key, 0)
                    if isinstance(val, int) and not isinstance(val, bool) and val >= 0:
                        bucket[key] = val
                ips_clean[ip_key] = bucket

        return {"date": today_key, "global": global_bucket, "ips": ips_clean}

    def _write_state(self, state: dict[str, Any]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(state, indent=2, sort_keys=True)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(self._path.parent),
            prefix=".usage_caps_",
            suffix=".tmp",
        )
        tmp_path = Path(tmp_name)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_path, self._path)
        finally:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)

    def snapshot(self) -> dict[str, Any]:
        """Return today's persisted usage counters (mainly for inspection/tests)."""
        _, today_key = self._current_day()
        with self._lock:
            return self._read_state(today_key)

    def check_and_consume(
        self,
        client_ip: str,
        metric: QuotaMetric,
        *,
        per_ip_limit: int,
        global_limit: int,
        amount: int = 1,
    ) -> tuple[bool, str | None, int]:
        """Check per-IP and global daily limits, persisting increments if allowed."""
        if amount <= 0:
            return True, None, 0
        ip_key = client_ip.strip() or "unknown"
        label = _METRIC_LABELS[metric]
        with self._lock:
            now, today_key = self._current_day()
            state = self._read_state(today_key)
            global_bucket: dict[str, int] = state["global"]
            ips: dict[str, dict[str, int]] = state["ips"]
            ip_bucket = ips.setdefault(ip_key, _empty_bucket())

            if global_limit > 0 and (global_bucket[metric] + amount) > global_limit:
                return (
                    False,
                    f"Global daily {label} limit ({global_limit}) reached. Try again tomorrow.",
                    _seconds_until_utc_midnight(now),
                )
            if per_ip_limit > 0 and (ip_bucket[metric] + amount) > per_ip_limit:
                return (
                    False,
                    f"Daily {label} limit ({per_ip_limit}) reached for your IP address. Try again tomorrow.",
                    _seconds_until_utc_midnight(now),
                )

            global_bucket[metric] += amount
            ip_bucket[metric] += amount
            self._write_state(state)
            return True, None, 0


def build_quota_store(settings: object) -> DailyQuotaStore:
    """Select Supabase Postgres quota RPC when configured, else atomic local JSON."""
    supa_url = str(getattr(settings, "supabase_url", "") or "").strip()
    supa_raw = getattr(settings, "supabase_service_role_key", None)
    supa_key = (
        supa_raw.get_secret_value()
        if isinstance(supa_raw, SecretStr)
        else str(supa_raw or "")
    ).strip()
    if supa_url and supa_key:
        from rag_project.supabase_store import SupabaseQuotaStore

        return SupabaseQuotaStore(
            supabase_url=supa_url,
            service_role_key=supa_key,
        )
    caps_path = str(getattr(settings, "usage_caps_path", "data/usage_caps.json"))
    return PersistentDailyQuotaStore(Path(caps_path))
