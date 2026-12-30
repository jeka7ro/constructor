"""
Lightweight, thread-safe in-memory sliding-window rate limiter.
Zero external dependencies (no Redis required), automatic memory pruning.
Used for brute-force protection on login endpoints and abuse protection on public proxies.
"""
import threading
import time
from collections import defaultdict, deque
from fastapi import HTTPException, Request, status

_lock = threading.Lock()
_buckets: dict[str, deque] = defaultdict(deque)
_last_prune_ts: float = 0.0
_MAX_BUCKETS = 10000


def get_client_ip(request: Request) -> str:
    """Extract real client IP respecting Cloudflare / Netlify / Railway proxy headers."""
    ip = (
        request.headers.get("cf-connecting-ip")
        or request.headers.get("x-forwarded-for")
        or request.headers.get("x-nf-client-connection-ip")
        or request.headers.get("true-client-ip")
        or request.headers.get("x-real-ip")
    )
    if not ip and getattr(request, "client", None):
        ip = request.client.host
    if ip and "," in ip:
        ip = ip.split(",")[0].strip()
    return (ip or "unknown").strip()[:64]


def _prune_if_needed(now: float) -> None:
    global _last_prune_ts
    if now - _last_prune_ts < 300.0 and len(_buckets) < _MAX_BUCKETS:
        return
    _last_prune_ts = now
    cutoff = now - 3600.0
    stale_keys = [k for k, dq in _buckets.items() if not dq or dq[-1] < cutoff]
    for k in stale_keys:
        _buckets.pop(k, None)


def check_rate_limit(
    bucket: str,
    key: str,
    limit: int,
    window_seconds: int,
    detail: str = "Too many requests. Please try again later.",
    record: bool = True,
) -> None:
    """
    Check if (bucket, key) has reached `limit` hits within `window_seconds`.
    Raises HTTP 429 if exceeded. If `record=True`, records the current hit immediately.
    For login brute-force protection, call with `record=False` before checking credentials,
    then call `record_rate_limit_hit(...)` on failure and `reset_rate_limit(...)` on success.
    """
    now = time.monotonic()
    full_key = f"{bucket}:{key}"
    cutoff = now - window_seconds

    with _lock:
        _prune_if_needed(now)
        dq = _buckets[full_key]
        while dq and dq[0] < cutoff:
            dq.popleft()
        if len(dq) >= limit:
            retry_after = max(1, int(window_seconds - (now - dq[0])))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=detail,
                headers={"Retry-After": str(retry_after)},
            )
        if record:
            dq.append(now)


def record_rate_limit_hit(bucket: str, key: str, window_seconds: int = 900) -> None:
    """Record a failed attempt (e.g., wrong password or PIN)."""
    now = time.monotonic()
    full_key = f"{bucket}:{key}"
    cutoff = now - window_seconds
    with _lock:
        _prune_if_needed(now)
        dq = _buckets[full_key]
        while dq and dq[0] < cutoff:
            dq.popleft()
        dq.append(now)


def reset_rate_limit(bucket: str, key: str) -> None:
    """Clear rate-limit history after a successful authentication."""
    full_key = f"{bucket}:{key}"
    with _lock:
        _buckets.pop(full_key, None)
