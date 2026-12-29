"""
Real-Time Production Watchdog — Loop, Egress Spike & HTTP 500 Detector
======================================================================
Zero database overhead (100% in-memory sliding 60-second window).
Monitors every /api/* request and immediately alerts the developer/admin
(via Brevo email + optional WhatsApp) when:
  1. An endpoint is hit in a loop (> 35 requests/min from the same client IP on the same path)
  2. An endpoint pushes > 15 MB egress in 60 seconds from the same client IP
  3. Any unhandled exception or HTTP 500 occurs in production

Alerts are deduplicated with a 15-minute cooldown per alert key and dispatched
on a background daemon thread so they NEVER slow down or crash user requests.
"""

import os
import html as _html
import time
import threading
import logging
from collections import deque, defaultdict
from datetime import datetime, timezone
import httpx

logger = logging.getLogger("watchdog")

WINDOW_SECONDS = 60.0
LOOP_RPM_THRESHOLD = int(os.getenv("WATCHDOG_LOOP_RPM", "35"))
EGRESS_MB_PER_MIN_THRESHOLD = float(os.getenv("WATCHDOG_EGRESS_MB_MIN", "15.0"))
ALERT_COOLDOWN_SECONDS = int(os.getenv("WATCHDOG_COOLDOWN_SEC", "900"))  # 15 min

BREVO_API_URL = "https://api.brevo.com/v3/smtp/email"

_lock = threading.Lock()
# key: (client_ip, normalized_path) -> deque of (timestamp, bytes_sent)
_traffic_windows: dict[tuple[str, str], deque] = defaultdict(deque)
# key: alert_key -> last_sent_ts
_alert_cooldowns: dict[str, float] = {}
# Ring buffer of last 50 alerts for /api/admin/watchdog/status
_recent_alerts: deque = deque(maxlen=50)
_last_prune_ts: float = 0.0


def _normalize_path(path: str) -> str:
    """Group UUIDs / numeric IDs so per-endpoint loops aggregate cleanly."""
    parts = path.split("/")
    out = []
    for p in parts:
        if len(p) >= 32 and "-" in p:
            out.append(":id")
        elif p.isdigit() and len(p) >= 3:
            out.append(":id")
        else:
            out.append(p)
    return "/".join(out)


def _get_client_ip(request) -> str:
    ip = (
        request.headers.get("cf-connecting-ip")
        or request.headers.get("x-forwarded-for")
        or request.headers.get("x-real-ip")
        or (request.client.host if getattr(request, "client", None) else "unknown")
    )
    if ip and "," in ip:
        ip = ip.split(",")[0].strip()
    return ip or "unknown"


def send_telegram_alert(subject: str, body_text: str) -> tuple[bool, str]:
    """Send an instant HTML-formatted alert to Telegram. Returns (ok, detail)."""
    bot_token = (os.getenv("WATCHDOG_TELEGRAM_BOT_TOKEN") or os.getenv("TELEGRAM_BOT_TOKEN") or "").strip()
    chat_id = (os.getenv("WATCHDOG_TELEGRAM_CHAT_ID") or os.getenv("TELEGRAM_CHAT_ID") or "").strip()
    if not bot_token or not chat_id:
        return False, "Lipsește TELEGRAM_BOT_TOKEN sau TELEGRAM_CHAT_ID în variabilele Railway"

    msg = (
        f"🚨 <b>WATCHDOG DAVIDE CHAPE</b>\n"
        f"<b>{_html.escape(subject)}</b>\n\n"
        f"<pre>{_html.escape(body_text[:3200])}</pre>"
    )
    try:
        r = httpx.post(
            f"https://api.telegram.org/bot{bot_token}/sendMessage",
            json={"chat_id": chat_id, "text": msg, "parse_mode": "HTML", "disable_web_page_preview": True},
            timeout=8.0,
        )
        if r.status_code == 200 and r.json().get("ok"):
            return True, "Trimis pe Telegram"
        return False, f"Telegram HTTP {r.status_code}: {r.text[:200]}"
    except Exception as e:
        return False, f"Telegram error: {e}"


def _dispatch_alert_async(alert_key: str, subject: str, body_text: str, details: dict):
    now = time.time()
    with _lock:
        last_ts = _alert_cooldowns.get(alert_key, 0.0)
        if now - last_ts < ALERT_COOLDOWN_SECONDS:
            return
        _alert_cooldowns[alert_key] = now
        _recent_alerts.appendleft({
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "alert_key": alert_key,
            "subject": subject,
            "details": details,
        })

    logger.error(f"[WATCHDOG-ALERT] {subject} | {details}")

    # Skip external network alerts during local pytest / TestClient / localhost runs
    if os.getenv("WATCHDOG_DISABLE_EXTERNAL", "").lower() in ("1", "true", "yes"):
        return
    if not (os.getenv("RAILWAY_ENVIRONMENT") or os.getenv("RAILWAY_PROJECT_ID") or os.getenv("WATCHDOG_FORCE_SEND")):
        return

    def _send():
        # 1. Telegram (instant push notification on phone)
        tg_ok, tg_info = send_telegram_alert(subject, body_text)
        if not tg_ok:
            logger.warning(f"[WATCHDOG] Telegram alert skipped/failed: {tg_info}")

        # 2. Email via Brevo (always notify jeka7ro@gmail.com in parallel)
        to_email = os.getenv("WATCHDOG_ALERT_EMAIL", "jeka7ro@gmail.com").strip()
        brevo_key = os.getenv("BREVO_API_KEY", "").strip()
        from_email = os.getenv("EMAIL_FROM", "info@davidechape.pontaj.app")
        if to_email and brevo_key:
            try:
                html = (
                    f"<div style='font-family:-apple-system,sans-serif;max-width:640px;padding:20px;border:1px solid #fecaca;border-radius:12px;background:#fff5f5;'>"
                    f"<h2 style='margin:0 0 12px;color:#b91c1c;'>⚠️ {_html.escape(subject)}</h2>"
                    f"<pre style='white-space:pre-wrap;background:#ffffff;padding:14px;border-radius:8px;border:1px solid #e2e8f0;font-size:13px;color:#0f172a;'>{_html.escape(body_text)}</pre>"
                    f"<p style='margin:12px 0 0;font-size:12px;color:#64748b;'>Davide Chape Production Watchdog • Cooldown 15 min per alertă</p>"
                    f"</div>"
                )
                httpx.post(
                    BREVO_API_URL,
                    headers={"api-key": brevo_key, "Content-Type": "application/json"},
                    json={
                        "sender": {"name": "Watchdog Pontaj", "email": from_email},
                        "to": [{"email": to_email}],
                        "subject": f"[ALERTA] {subject}",
                        "htmlContent": html,
                    },
                    timeout=8.0,
                )
            except Exception as e:
                logger.warning(f"[WATCHDOG] Email alert failed: {e}")

    threading.Thread(target=_send, daemon=True).start()


def record_request(request, status_code: int, response_bytes: int, duration_ms: float):
    """Record an /api/* request in memory and trigger instant alert on loop/egress/500."""
    path = request.url.path or ""
    if not path.startswith("/api/"):
        return
    # Skip healthcheck and watchdog status itself
    if path in ("/api/health", "/api/admin/watchdog/status"):
        return

    norm_path = _normalize_path(path)
    ip = _get_client_ip(request)
    now = time.time()
    cutoff = now - WINDOW_SECONDS

    global _last_prune_ts
    with _lock:
        key = (ip, norm_path)
        dq = _traffic_windows[key]
        dq.append((now, response_bytes))
        while dq and dq[0][0] < cutoff:
            dq.popleft()
        rpm = len(dq)
        bytes_in_min = sum(b for _, b in dq)

        # Periodic memory cleanup every 5 minutes
        if now - _last_prune_ts > 300.0:
            _last_prune_ts = now
            stale_keys = [k for k, q in _traffic_windows.items() if not q or q[-1][0] < cutoff]
            for sk in stale_keys:
                del _traffic_windows[sk]

    mb_in_min = bytes_in_min / (1024.0 * 1024.0)

    # 1. Detect HTTP 500+
    if status_code >= 500:
        _dispatch_alert_async(
            alert_key=f"500:{norm_path}",
            subject=f"Eroare HTTP {status_code} pe {norm_path}",
            body_text=(
                f"Metodă: {request.method}\n"
                f"Rută: {path}\n"
                f"Query: {request.url.query or '-'}\n"
                f"Status: {status_code}\n"
                f"Durată: {duration_ms:.0f} ms\n"
                f"IP client: {ip}\n"
                f"User-Agent: {request.headers.get('user-agent', '')[:120]}"
            ),
            details={"method": request.method, "path": path, "status": status_code, "ip": ip},
        )

    # 2. Detect request loop (> LOOP_RPM_THRESHOLD req/min on same endpoint from same IP)
    # Ignore benign edge/bot probes on /api/public/tenant-config with negligible traffic (< 0.5 MB/min)
    ua = request.headers.get("user-agent", "")
    is_benign_tenant_probe = (
        norm_path == "/api/public/tenant-config"
        and mb_in_min < 0.5
        and ("deno/" in ua.lower() or "netlify" in ua.lower() or status_code == 404)
    )
    if rpm >= LOOP_RPM_THRESHOLD and not is_benign_tenant_probe:
        _dispatch_alert_async(
            alert_key=f"loop:{ip}:{norm_path}",
            subject=f"BUCLĂ DETECTATĂ: {rpm} req/min pe {norm_path}",
            body_text=(
                f"S-a detectat o buclă posibil infinită!\n"
                f"Rută: {request.method} {path}\n"
                f"Query: {request.url.query or '-'}\n"
                f"Cereri în ultimul minut: {rpm} (prag: {LOOP_RPM_THRESHOLD})\n"
                f"Trafic în ultimul minut: {mb_in_min:.2f} MB\n"
                f"IP client: {ip}\n"
                f"User-Agent: {request.headers.get('user-agent', '')[:120]}"
            ),
            details={"path": norm_path, "rpm": rpm, "mb_min": round(mb_in_min, 2), "ip": ip},
        )

    # 3. Detect egress spike (> EGRESS_MB_PER_MIN_THRESHOLD MB/min on same endpoint from same IP)
    elif mb_in_min >= EGRESS_MB_PER_MIN_THRESHOLD:
        _dispatch_alert_async(
            alert_key=f"egress:{ip}:{norm_path}",
            subject=f"SPIKE EGRESS: {mb_in_min:.1f} MB/min pe {norm_path}",
            body_text=(
                f"Trafic anormal detectat pe un endpoint!\n"
                f"Rută: {request.method} {path}\n"
                f"Query: {request.url.query or '-'}\n"
                f"Trafic în ultimul minut: {mb_in_min:.2f} MB (prag: {EGRESS_MB_PER_MIN_THRESHOLD} MB/min)\n"
                f"Cereri în ultimul minut: {rpm}\n"
                f"IP client: {ip}"
            ),
            details={"path": norm_path, "rpm": rpm, "mb_min": round(mb_in_min, 2), "ip": ip},
        )


def record_exception(request, exc: Exception):
    """Trigger immediate alert when an unhandled Python exception escapes a route."""
    path = request.url.path or ""
    norm_path = _normalize_path(path)
    ip = _get_client_ip(request)
    _dispatch_alert_async(
        alert_key=f"exc:{norm_path}:{type(exc).__name__}",
        subject=f"CRASH 500 ({type(exc).__name__}) pe {norm_path}",
        body_text=(
            f"Excepție neprinsă în backend!\n"
            f"Metodă: {request.method}\n"
            f"Rută: {path}\n"
            f"Query: {request.url.query or '-'}\n"
            f"Eroare: {type(exc).__name__}: {str(exc)[:400]}\n"
            f"IP client: {ip}"
        ),
        details={"path": path, "error": f"{type(exc).__name__}: {str(exc)[:200]}", "ip": ip},
    )


def get_watchdog_snapshot() -> dict:
    """Return live top endpoints in the last 60s + recent alerts (read-only)."""
    now = time.time()
    cutoff = now - WINDOW_SECONDS
    by_endpoint = {}
    with _lock:
        for (ip, norm_path), dq in list(_traffic_windows.items()):
            while dq and dq[0][0] < cutoff:
                dq.popleft()
            if not dq:
                continue
            entry = by_endpoint.setdefault(norm_path, {"path": norm_path, "rpm": 0, "bytes_min": 0})
            entry["rpm"] += len(dq)
            entry["bytes_min"] += sum(b for _, b in dq)
        alerts = list(_recent_alerts)

    top_endpoints = sorted(by_endpoint.values(), key=lambda x: (-x["bytes_min"], -x["rpm"]))[:20]
    for e in top_endpoints:
        e["mb_min"] = round(e["bytes_min"] / (1024.0 * 1024.0), 3)

    return {
        "status": "active",
        "thresholds": {
            "loop_rpm": LOOP_RPM_THRESHOLD,
            "egress_mb_per_min": EGRESS_MB_PER_MIN_THRESHOLD,
            "cooldown_seconds": ALERT_COOLDOWN_SECONDS,
        },
        "telegram_configured": bool(
            (os.getenv("WATCHDOG_TELEGRAM_BOT_TOKEN") or os.getenv("TELEGRAM_BOT_TOKEN") or "").strip()
            and (os.getenv("WATCHDOG_TELEGRAM_CHAT_ID") or os.getenv("TELEGRAM_CHAT_ID") or "").strip()
        ),
        "alert_email_fallback": os.getenv("WATCHDOG_ALERT_EMAIL", "jeka7ro@gmail.com"),
        "top_endpoints_last_60s": top_endpoints,
        "recent_alerts": alerts,
    }
