"""
Daily Tomorrow Planning Summary (WhatsApp Group — Belgium Time)
===============================================================
Sends 1 compact WhatsApp summary per day at the organization's configured
Belgium time (default 16:00, editable in Settings) listing tomorrow's sites,
surfaces (m²), and sand tonnage grouped by team (with each team's color dot).

Rules:
  - Production-only guard (_is_prod_whatsapp_allowed): local dev never sends.
  - Friday smart lookahead: if Saturday has 0 jobs, automatically summarizes
    Monday instead (if Monday has jobs); if 0 jobs found, sends nothing.
  - Atomic PostgreSQL claim on organizations.daily_tomorrow_summary_last_sent
    guarantees ZERO duplicate messages across restarts or multiple workers.
  - Zero external API calls (reads strictly from PostgreSQL work_orders & teams).
"""

import logging
import os
import re
import time
from datetime import date, datetime, timedelta
from typing import Optional

import httpx
from sqlalchemy import text as sqlt

from app.services.gps_site_presence import _belgium_now, _is_prod_whatsapp_allowed

logger = logging.getLogger("daily_planning_summary")

_RO_WEEKDAYS = {
    0: "Luni",
    1: "Marți",
    2: "Miercuri",
    3: "Joi",
    4: "Vineri",
    5: "Sâmbătă",
    6: "Duminică",
}

_COLUMNS_ENSURED = False
_EMPTY_CHECK_CACHE: dict[tuple[str, str], float] = {}  # (org_id, today_str) -> last_checked_ts
_EMPTY_RECHECK_SEC = 300.0  # recheck every 5 min if tomorrow had 0 jobs so late additions still trigger


def _fmt_num(val) -> str:
    try:
        f = float(val)
    except (ValueError, TypeError):
        return "0"
    return f"{int(round(f))}" if abs(f - round(f)) < 0.05 else f"{f:.1f}"


def _hex_to_circle_emoji(hex_str: str) -> str:
    s = (hex_str or "").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(ch * 2 for ch in s)
    if len(s) != 6:
        return "⚪"
    try:
        r, g, b = int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)
    except ValueError:
        return "⚪"
    palette = (
        ("🔴", (235, 45, 45)),
        ("🟠", (245, 130, 32)),
        ("🟡", (235, 210, 20)),
        ("🟢", (35, 200, 75)),
        ("🔵", (45, 125, 230)),
        ("🟣", (150, 50, 235)),
        ("🟤", (130, 88, 30)),
        ("⚫", (20, 20, 20)),
        ("⚪", (240, 240, 240)),
    )
    best_emoji, _ = min(
        palette,
        key=lambda item: (r - item[1][0]) ** 2 + (g - item[1][1]) ** 2 + (b - item[1][2]) ** 2,
    )
    return best_emoji


def _extract_short_city(address: str) -> str:
    if not address:
        return ""
    cleaned_addr = re.sub(
        r"(?:,\s*|\s+)(?:belgique|belgia|belgi[eë]|belgium)\.?\s*$",
        "",
        address.strip(),
        flags=re.IGNORECASE,
    ).strip(" ,·-")
    parts = [p.strip() for p in cleaned_addr.split(",") if p.strip()]
    if not parts:
        return ""
    street_re = re.compile(
        r"^(rue|av\.?|avenue|chauss[eé]e|clos|boulevard|bd\.?|place|dr[eè]ve|chemin|route|all[eé]e|impasse|square|sentier|steenweg|straat|laan|weg|plein|dreef)\b",
        re.IGNORECASE,
    )
    # 1. Prefer part with 4-digit Belgian postal code that isn't a street
    for p in parts:
        if re.search(r"\b\d{4}\b", p) and not street_re.match(p):
            city = re.sub(r"\b\d{4,6}\b", "", p).strip(" ,·-")
            if len(city) >= 2:
                return city
    # 2. Fallback to last non-street part
    for p in reversed(parts):
        if not street_re.match(p):
            city = re.sub(r"\b\d{4,6}\b", "", p).strip(" ,·-")
            if len(city) >= 2:
                return city
    return re.sub(r"\b\d{4,6}\b", "", parts[-1]).strip(" ,·-") or parts[0]


def _extract_wo_summary_metrics(volumes, route_sand_kg) -> tuple[float, Optional[float], float]:
    """Return (surface_m2, avg_thickness_cm, sand_tons) matching Planning card calculation."""
    surf = 0.0
    thick_w = 0.0
    calc_sand_kg = 0.0
    if isinstance(volumes, list):
        for v in volumes:
            if not isinstance(v, dict):
                continue
            try:
                q = float(v.get("quantity") or 0)
            except (ValueError, TypeError):
                q = 0.0
            try:
                th = float(v.get("thickness") or 0)
            except (ValueError, TypeError):
                th = 0.0
            if q > 0:
                surf += q
                if th > 0:
                    thick_w += q * th
                    calc_sand_kg += q * th * 16.0
    avg_th = round(thick_w / surf, 1) if (surf > 0 and thick_w > 0) else None
    try:
        r_sand = float(route_sand_kg or 0)
    except (ValueError, TypeError):
        r_sand = 0.0
    sand_kg = r_sand if r_sand > 0 else calc_sand_kg
    sand_t = round(sand_kg / 1000.0, 1) if sand_kg > 0 else 0.0
    return round(surf, 1), avg_th, sand_t


def build_planning_summary_message(db, org_id: str, target_date: date, is_monday_after_friday: bool = False) -> tuple[str, int]:
    """
    Build the compact Romanian WhatsApp summary for `target_date`.
    Returns (message_body, job_count). If job_count == 0, message_body is "".
    """
    target_str = target_date.strftime("%Y-%m-%d")
    rows = db.execute(
        sqlt("""
            SELECT wo.id, wo.client_name, wo.title, wo.site_address, wo.start_time,
                   wo.volumes, wo.route_sand_kg,
                   t.id AS team_id, t.name AS team_name, t.color AS team_color
            FROM saas_app.work_orders wo
            LEFT JOIN saas_app.teams t ON t.id = wo.assigned_team_id
            WHERE wo.organization_id = :oid
              AND (CAST(wo.start_date AS TEXT) LIKE :dt_pref OR (wo.start_date IS NULL AND CAST(wo.deadline_date AS TEXT) LIKE :dt_pref))
              AND wo.status NOT IN ('cancelled', 'pending', 'deleted')
            ORDER BY COALESCE(t.name, 'zzzz'), COALESCE(wo.start_time, '07:00'), wo.id
        """),
        {"oid": str(org_id), "dt_pref": f"{target_str}%"},
    ).fetchall()

    if not rows:
        return "", 0

    teams_order: list[str] = []
    teams_meta: dict[str, tuple[str, str]] = {}  # key -> (display_name, hex_color)
    teams_jobs: dict[str, list[dict]] = {}
    unassigned_jobs: list[dict] = []

    total_m2 = 0.0
    total_tons = 0.0

    for r in rows:
        surf, avg_th, sand_t = _extract_wo_summary_metrics(r.volumes, r.route_sand_kg)
        total_m2 += surf
        total_tons += sand_t
        cname = r.client_name if (r.client_name and r.client_name != "None") else (r.title or "Client")
        city = _extract_short_city(r.site_address or "")
        job = {
            "client": cname.strip(),
            "city": city,
            "start_time": (str(r.start_time or "").strip()[:5]) if getattr(r, "start_time", None) else "",
            "m2": surf,
            "th": avg_th,
            "tons": sand_t,
        }
        if r.team_id and r.team_name:
            tkey = str(r.team_id)
            if tkey not in teams_jobs:
                teams_order.append(tkey)
                teams_meta[tkey] = (str(r.team_name).strip(), str(r.team_color or "").strip())
                teams_jobs[tkey] = []
            teams_jobs[tkey].append(job)
        else:
            unassigned_jobs.append(job)

    weekday_ro = _RO_WEEKDAYS.get(target_date.weekday(), "")
    date_ddmm = target_date.strftime("%d.%m")
    header_tag = f"PLANIFICARE {weekday_ro.upper()} — {date_ddmm}" if is_monday_after_friday else f"PLANIFICARE MÂINE — {weekday_ro}, {date_ddmm}"
    jobs_lbl = "șantier" if len(rows) == 1 else "șantiere"

    lines = [
        f"📋 *{header_tag}*",
        f"📊 Total: *{len(rows)} {jobs_lbl}* · *{_fmt_num(total_m2)} m²* · ⏳ *{_fmt_num(total_tons)} t nisip*",
    ]

    def _fmt_job_line(idx: int, j: dict) -> str:
        time_part = f"⏰ {j['start_time']} · " if j.get("start_time") else ""
        loc_part = f" · {j['city']}" if j["city"] else ""
        spec_parts = []
        if j["m2"] > 0:
            th_part = f" ({_fmt_num(j['th'])} cm)" if j["th"] else ""
            spec_parts.append(f"{_fmt_num(j['m2'])} m²{th_part}")
        if j["tons"] > 0:
            spec_parts.append(f"*{_fmt_num(j['tons'])} t*")
        spec_str = f" — {' · '.join(spec_parts)}" if spec_parts else ""
        return f"  {idx}. {time_part}*{j['client']}*{loc_part}{spec_str}"

    for tkey in teams_order:
        tname, tcolor = teams_meta[tkey]
        tjobs = teams_jobs[tkey]
        tm2 = sum(j["m2"] for j in tjobs)
        ttons = sum(j["tons"] for j in tjobs)
        dot = _hex_to_circle_emoji(tcolor)
        lines.append("")
        lines.append(f"{dot} 👷 *{tname}* ({len(tjobs)} {'șantier' if len(tjobs) == 1 else 'șantiere'} · {_fmt_num(tm2)} m² · *{_fmt_num(ttons)} t*)")
        for idx, j in enumerate(tjobs, start=1):
            lines.append(_fmt_job_line(idx, j))

    if unassigned_jobs:
        um2 = sum(j["m2"] for j in unassigned_jobs)
        utons = sum(j["tons"] for j in unassigned_jobs)
        lines.append("")
        lines.append(f"🔴 *FĂRĂ ECHIPĂ ALOCATĂ* ({len(unassigned_jobs)} · {_fmt_num(um2)} m² · *{_fmt_num(utons)} t*) — de atribuit în Planificare")
        for idx, j in enumerate(unassigned_jobs, start=1):
            lines.append(_fmt_job_line(idx, j))

    return "\n".join(lines), len(rows)


def _ensure_summary_columns(db):
    global _COLUMNS_ENSURED
    if _COLUMNS_ENSURED:
        return
    try:
        db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS daily_tomorrow_summary_enabled BOOLEAN DEFAULT TRUE"))
        db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS daily_tomorrow_summary_time VARCHAR(5) DEFAULT '16:00'"))
        db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS daily_tomorrow_summary_last_sent VARCHAR(20)"))
        db.commit()
        _COLUMNS_ENSURED = True
    except Exception as exc:
        try:
            db.rollback()
        except Exception:
            pass
        logger.warning(f"Daily summary column ensure skipped: {exc}")


def _send_ultramsg_group_text(target_group: str, body: str) -> bool:
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    if not instance_id or not api_token or not target_group or not body:
        return False
    try:
        resp = httpx.post(
            f"https://api.ultramsg.com/{instance_id}/messages/chat",
            data={"token": api_token, "to": target_group.strip(), "body": body},
            timeout=10.0,
        )
        resp.raise_for_status()
        return True
    except Exception as exc:
        logger.error(f"Failed sending daily tomorrow summary to {target_group}: {exc}")
        return False


def check_and_send_daily_tomorrow_summaries():
    """
    Scheduled every 1 minute via APScheduler (0 external API calls until send time).
    Runs strictly on Railway production (_is_prod_whatsapp_allowed).
    """
    if not _is_prod_whatsapp_allowed():
        return

    from app.database import SessionLocal

    be_now = _belgium_now()
    today_date = be_now.date()
    today_str = today_date.strftime("%Y-%m-%d")
    now_hhmm = be_now.strftime("%H:%M")
    default_group_id = os.getenv("WHATSAPP_ADMIN_GROUP_ID", "120363427568793073@g.us")

    db = SessionLocal()
    try:
        _ensure_summary_columns(db)
        orgs = db.execute(
            sqlt("""
                SELECT id,
                       COALESCE(gps_notify_group_all, FALSE) AS notify_all,
                       COALESCE(gps_notify_group_id, '') AS group_id,
                       COALESCE(daily_tomorrow_summary_enabled, TRUE) AS sum_enabled,
                       COALESCE(daily_tomorrow_summary_time, '16:00') AS sum_time,
                       COALESCE(daily_tomorrow_summary_last_sent, '') AS last_sent
                FROM saas_app.organizations
                WHERE COALESCE(daily_tomorrow_summary_enabled, TRUE) = TRUE
                  AND (COALESCE(gps_notify_group_all, FALSE) = TRUE OR NULLIF(TRIM(COALESCE(gps_notify_group_id, '')), '') IS NOT NULL)
                  AND COALESCE(daily_tomorrow_summary_last_sent, '') <> :today
            """),
            {"today": today_str},
        ).fetchall()

        now_ts = time.time()
        for org in orgs:
            oid = str(org.id)
            send_time = (org.sum_time or "16:00").strip()
            if now_hhmm < send_time:
                continue

            cache_key = (oid, today_str)
            last_empty_ts = _EMPTY_CHECK_CACHE.get(cache_key, 0.0)
            if last_empty_ts and (now_ts - last_empty_ts) < _EMPTY_RECHECK_SEC:
                continue

            # Pick tomorrow; on Friday, if Saturday has 0 jobs, check Monday automatically
            tomorrow_date = today_date + timedelta(days=1)
            body, count = build_planning_summary_message(db, oid, tomorrow_date, is_monday_after_friday=False)
            if count == 0 and today_date.weekday() == 4:
                monday_date = today_date + timedelta(days=3)
                body, count = build_planning_summary_message(db, oid, monday_date, is_monday_after_friday=True)

            if count == 0 or not body:
                _EMPTY_CHECK_CACHE[cache_key] = now_ts
                continue

            target_group = (org.group_id or "").strip() or default_group_id
            if not target_group:
                continue

            # Atomic PostgreSQL claim guarantees 0 duplicates across restarts / multi-workers
            claimed = db.execute(
                sqlt("""
                    UPDATE saas_app.organizations
                    SET daily_tomorrow_summary_last_sent = :today
                    WHERE id = :oid
                      AND COALESCE(daily_tomorrow_summary_last_sent, '') <> :today
                    RETURNING id
                """),
                {"today": today_str, "oid": oid},
            ).fetchone()
            db.commit()
            if not claimed:
                continue

            ok = _send_ultramsg_group_text(target_group, body)
            logger.info(f"Daily tomorrow summary for org={oid} ({count} jobs) sent={ok} to {target_group}")
    except Exception as exc:
        try:
            db.rollback()
        except Exception:
            pass
        logger.warning(f"check_and_send_daily_tomorrow_summaries error: {exc}")
    finally:
        db.close()
