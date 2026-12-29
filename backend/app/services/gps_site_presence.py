"""
GPS Site Presence Tracker (Today Only — Belgium Timezone)
=========================================================
Tracks automatic arrival ('at_site'), departure ('departed'), and driving
('en_route') of teams/trucks on TODAY'S work orders strictly by Date (today) +
GPS coordinates (ignoring planning start_time).

Rules:
  - Applies ONLY to work orders scheduled for TODAY (Europe/Brussels).
  - Arrival ('at_site'): ANY company truck (concrete truck preferred over crane)
    stops within <= 1.0 km of a today's work order coordinates with speed < 15 km/h.
    (Handles real-world cases where a team uses another company truck for the day!)
  - Departure ('departed'): once recorded as 'at_site' today, when the primary
    truck on that site moves > 1.5 km away (and no other company truck is still
    stopped there), state transitions to 'departed' (✅ Done).
  - Return: if a company truck stops <= 1.0 km & speed < 15 km/h again later the
    same day, state returns to 'at_site' (and back to 'departed' when it leaves).
  - En route ('en_route'): for unvisited today jobs, when the assigned team's
    truck is actively driving (speed >= 5 km/h) > 1.0 km away toward its nearest
    unvisited today job, returns 'en_route' + estimated_road_km (no WhatsApp alert).
  - Optional per-client WhatsApp group alert: OFF by default; fires ONLY when
    the work order's client has `notify_group_on_gps = TRUE` in `saas_app.clients`.
"""

import logging
import math
import os
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import text as sqlt

logger = logging.getLogger("gps_site_presence")

ARRIVAL_RADIUS_KM = 1.0
ARRIVAL_MAX_SPEED_KMH = 15.0
DEPARTURE_RADIUS_KM = 1.5
EN_ROUTE_MIN_SPEED_KMH = 5.0

_lock = threading.Lock()
_state_date: str = ""
# work_order_id -> {"state": "at_site"|"departed", "arrived_at": "HH:MM", "departed_at": "HH:MM"|None,
#                   "vehicle_id": str, "vehicle_name": str, "distance_km": float, "updated_ts": float}
_today_presence: dict[str, dict] = {}
# work_order_id -> {"state": "en_route", "vehicle_id": str, "vehicle_name": str,
#                   "distance_km": float, "estimated_road_km": float, "speed": float}
_today_en_route: dict[str, dict] = {}
# Dedup per-day WhatsApp alerts: (work_order_id, slot_key)
_notified_today: set[tuple[str, str]] = set()
# Dedicated crane (Grue) presence per (work_order_id, vehicle_id) — completely separate from chape trucks
_today_crane_presence: dict[tuple[str, str], dict] = {}
# Real GPS driven km per vehicle for the current leg today (0 extra Flespi calls)
_today_vehicle_last_pos: dict[str, tuple[float, float]] = {}
_today_vehicle_leg_km: dict[str, float] = {}
# Dedup DB persistence of GPS arrival/departure into work_orders.prices: wo_id -> (date, arr, dep, dur, veh)
_persisted_gps_sig: dict[str, tuple] = {}
_hydrated_date: str = ""
_last_eval_ts: float = 0.0
CRANE_ARRIVAL_RADIUS_KM = 0.8
CRANE_REFILL_GAP_SECONDS = 900.0  # 15 min away before counting a return as refill trip #2+

# Historical team/vehicle productivity & real truck speed cache (from last 10 days of Flespi GPS visits)
DEFAULT_SQM_PER_HOUR = 30.0
DEFAULT_TRUCK_SPEED_KMH = 52.0
_PRODUCTIVITY_TTL_SEC = 6 * 3600.0
_productivity_lock = threading.Lock()
_productivity_ts: float = 0.0
_productivity_refreshing: bool = False
_productivity_cache: dict = {
    "global_sqm_per_hour": DEFAULT_SQM_PER_HOUR,
    "avg_truck_speed_kmh": DEFAULT_TRUCK_SPEED_KMH,
    "speed_samples": 0,
    "by_team_id": {},
    "by_vehicle_name": {},
    "speed_by_team_id": {},
    "work_factor_by_team_id": {},
    "team_profiles": [],
    "sample_jobs": 0,
}


def _belgium_now() -> datetime:
    try:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo("Europe/Brussels"))
    except Exception:
        return datetime.utcnow() + timedelta(hours=1)


def _today_be_str() -> str:
    return _belgium_now().strftime("%Y-%m-%d")


def _hm_from_ts(ts: Optional[float] = None) -> str:
    try:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo("Europe/Brussels")
        if ts is not None:
            return datetime.fromtimestamp(float(ts), tz=timezone.utc).astimezone(tz).strftime("%H:%M")
        return datetime.now(tz).strftime("%H:%M")
    except Exception:
        if ts is not None:
            return (datetime.utcfromtimestamp(float(ts)) + timedelta(hours=1)).strftime("%H:%M")
        return (datetime.utcnow() + timedelta(hours=1)).strftime("%H:%M")


def _haversine_km(lat1, lng1, lat2, lng2) -> float:
    if lat1 is None or lng1 is None or lat2 is None or lng2 is None:
        return 999999.0
    try:
        la1, lo1, la2, lo2 = map(math.radians, [float(lat1), float(lng1), float(lat2), float(lng2)])
        dlat = la2 - la1
        dlon = lo2 - lo1
        a = math.sin(dlat / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(dlon / 2) ** 2
        return 6371.0 * 2.0 * math.asin(min(1.0, math.sqrt(a)))
    except Exception:
        return 999999.0


def _reset_if_new_day(today_str: str):
    global _state_date, _today_presence, _today_en_route, _today_crane_presence, _today_vehicle_last_pos, _today_vehicle_leg_km, _notified_today, _persisted_gps_sig, _hydrated_date
    if _state_date != today_str:
        _state_date = today_str
        _today_presence = {}
        _today_en_route = {}
        _today_crane_presence = {}
        _today_vehicle_last_pos = {}
        _today_vehicle_leg_km = {}
        _notified_today = set()
        _persisted_gps_sig = {}
        _hydrated_date = ""


def _accumulate_vehicle_km(v_id: str, lat: float, lng: float):
    """Accumulate real GPS driven km for a vehicle on its current leg (filters GPS jitter & teleports)."""
    if not v_id or lat is None or lng is None:
        return
    try:
        la, lo = float(lat), float(lng)
    except (ValueError, TypeError):
        return
    prev = _today_vehicle_last_pos.get(v_id)
    if prev is None:
        _today_vehicle_last_pos[v_id] = (la, lo)
        _today_vehicle_leg_km.setdefault(v_id, 0.0)
        return
    step = _haversine_km(prev[0], prev[1], la, lo)
    if 0.03 <= step <= 25.0:
        _today_vehicle_leg_km[v_id] = _today_vehicle_leg_km.get(v_id, 0.0) + step
        _today_vehicle_last_pos[v_id] = (la, lo)
    elif step > 25.0:
        # Ignore GPS jump without inflating distance, resync anchor
        _today_vehicle_last_pos[v_id] = (la, lo)


def _is_prod_whatsapp_allowed() -> bool:
    """
    Prevent local dev servers connected to the production DB from sending duplicate WhatsApp alerts!
    Only fires automatically on Railway production (or when explicitly forced via FORCE_GPS_WHATSAPP=1).
    """
    if os.getenv("WATCHDOG_DISABLE_EXTERNAL", "").strip().lower() in ("1", "true", "yes"):
        return False
    if os.getenv("FORCE_GPS_WHATSAPP", "").strip().lower() in ("1", "true", "yes"):
        return True
    return os.getenv("RAILWAY_ENVIRONMENT", "").strip().lower() == "production"


def _claim_gps_whatsapp_slot(db, wo_id: str, slot_key: str, today_str: str) -> bool:
    """
    Atomic PostgreSQL deduplication lock inside work_orders.prices JSON:
    returns True ONLY for the first caller/process that claims (wo_id, slot_key, today_str).
    Guarantees zero duplicate WhatsApp messages even across Railway restarts or multiple instances.
    """
    if not wo_id or not slot_key or not today_str:
        return False
    try:
        import json as _json
        row = db.execute(
            sqlt(
                "UPDATE saas_app.work_orders "
                "SET prices = (COALESCE(prices::jsonb, '{}'::jsonb) || CAST(:patch AS jsonb))::json "
                "WHERE id = :wid "
                "  AND COALESCE(prices::jsonb->>:skey, '') <> :today "
                "RETURNING id"
            ),
            {
                "patch": _json.dumps({slot_key: today_str}),
                "wid": str(wo_id),
                "skey": str(slot_key),
                "today": str(today_str),
            },
        ).fetchone()
        db.commit()
        return row is not None
    except Exception as exc:
        logger.warning(f"Failed claiming GPS WhatsApp lock ({wo_id}, {slot_key}): {exc}")
        try:
            db.rollback()
        except Exception:
            pass
        return False


def _persist_wo_gps_times(
    db,
    wo_id: str,
    arrived_at: Optional[str],
    departed_at: Optional[str],
    duration_minutes: Optional[int],
    vehicle_name: Optional[str],
    date_str: str,
):
    """
    Persist real GPS arrival/departure/duration permanently inside work_orders.prices JSONB
    using an atomic jsonb merge (||) so existing prices/proforma/reminder fields are never overwritten.
    Deduplicated in-memory so each work order writes at most once on arrival and once on departure.
    """
    if not wo_id or not arrived_at:
        return
    sig = (date_str, arrived_at or "", departed_at or "", int(duration_minutes or 0), vehicle_name or "")
    with _lock:
        if _persisted_gps_sig.get(wo_id) == sig:
            return
    try:
        import json as _json
        patch = {
            "gps_arrived_at": arrived_at,
            "gps_date": date_str,
        }
        if departed_at:
            patch["gps_departed_at"] = departed_at
        if duration_minutes and duration_minutes > 0:
            patch["gps_duration_minutes"] = int(duration_minutes)
        if vehicle_name:
            patch["gps_vehicle_name"] = vehicle_name
        db.execute(
            sqlt(
                "UPDATE saas_app.work_orders "
                "SET prices = (COALESCE(prices::jsonb, '{}'::jsonb) || CAST(:patch AS jsonb))::json "
                "WHERE id = :wid"
            ),
            {"patch": _json.dumps(patch), "wid": str(wo_id)},
        )
        db.commit()
        with _lock:
            _persisted_gps_sig[wo_id] = sig
    except Exception as exc:
        logger.warning(f"Failed persisting GPS times for work_order {wo_id}: {exc}")
        try:
            db.rollback()
        except Exception:
            pass


def _is_crane(vehicle) -> bool:
    vtype = str(getattr(vehicle, "type", "") or "").lower()
    vname = str(getattr(vehicle, "driver_name", "") or getattr(vehicle, "name", "") or "").lower()
    return "grue" in vtype or "grue" in vname or "crane" in vtype


def _load_client_notify_settings(db, client_ids: set[str]) -> dict[str, tuple[bool, Optional[str]]]:
    """
    Safely read optional `notify_group_on_gps` & `whatsapp_group_id` from `saas_app.clients`.
    If the columns don't exist yet (no admin toggled any client yet), returns empty dict with 0 errors.
    """
    if not client_ids:
        return {}
    out: dict[str, tuple[bool, Optional[str]]] = {}
    try:
        rows = db.execute(
            sqlt(
                "SELECT id, COALESCE(notify_group_on_gps, FALSE) AS notify_flag, whatsapp_group_id "
                "FROM saas_app.clients WHERE id = ANY(:ids)"
            ),
            {"ids": list(client_ids)},
        ).fetchall()
        for r in rows:
            out[str(r.id)] = (bool(r.notify_flag), r.whatsapp_group_id)
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    return out


def _load_org_gps_notify_settings(db, org_ids: set[str]) -> dict[str, tuple[bool, Optional[str]]]:
    """
    Safely read optional global `gps_notify_group_all` & `gps_notify_group_id` from `saas_app.organizations`.
    If the columns don't exist yet (admin never saved the setting), returns empty dict with 0 errors.
    """
    if not org_ids:
        return {}
    out: dict[str, tuple[bool, Optional[str]]] = {}
    try:
        rows = db.execute(
            sqlt(
                "SELECT id, COALESCE(gps_notify_group_all, FALSE) AS notify_all, gps_notify_group_id "
                "FROM saas_app.organizations WHERE id = ANY(:ids)"
            ),
            {"ids": list(org_ids)},
        ).fetchall()
        for r in rows:
            out[str(r.id)] = (bool(r.notify_all), r.gps_notify_group_id)
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    return out


def _dispatch_group_whatsapp_async(
    target_id: str,
    event_type: str,
    vehicle_name: str,
    client_name: str,
    site_address: str,
    arrived_at: str,
    departed_at: str,
    duration_minutes: Optional[int] = None,
    client_phone: str = "",
    work_order_id: str = "",
    vehicle_id: str = "",
    estimated_finish_at: str = "",
    estimated_work_minutes: Optional[int] = None,
    public_token: str = "",
    client_language: str = "fr",
    job_index: Optional[int] = None,
    job_total: Optional[int] = None,
    is_crane: bool = False,
    crane_visit_num: int = 1,
    next_client_name: str = "",
    next_client_city: str = "",
    next_public_token: str = "",
    next_client_language: str = "fr",
    est_surface_m2: Optional[float] = None,
    est_thickness_cm: Optional[float] = None,
    actual_surface_m2: Optional[float] = None,
    sand_tons: Optional[float] = None,
    real_km: Optional[float] = None,
    est_km: Optional[float] = None,
    return_km: Optional[float] = None,
    team_color: str = "",
    next_est_km: Optional[float] = None,
    next_drive_minutes: Optional[int] = None,
    next_eta_hhmm: str = "",
    missing_real_data: bool = False,
    missing_site_photos: bool = False,
):
    if not _is_prod_whatsapp_allowed():
        logger.info(f"[GPS WA] Skipped non-production auto-alert ({event_type}, crane={is_crane}) for {client_name}")
        return

    def _run():
        try:
            from app.services.whatsapp_service import send_gps_site_presence_whatsapp
            send_gps_site_presence_whatsapp(
                target_id=target_id,
                event_type=event_type,
                team_or_vehicle_name=vehicle_name,
                client_name=client_name,
                site_address=site_address,
                arrived_at=arrived_at,
                departed_at=departed_at,
                duration_minutes=duration_minutes,
                client_phone=client_phone,
                work_order_id=work_order_id,
                vehicle_id=vehicle_id,
                estimated_finish_at=estimated_finish_at,
                estimated_work_minutes=estimated_work_minutes,
                public_token=public_token,
                client_language=client_language,
                job_index=job_index,
                job_total=job_total,
                is_crane=is_crane,
                crane_visit_num=crane_visit_num,
                next_client_name=next_client_name,
                next_client_city=next_client_city,
                next_public_token=next_public_token,
                next_client_language=next_client_language,
                est_surface_m2=est_surface_m2,
                est_thickness_cm=est_thickness_cm,
                actual_surface_m2=actual_surface_m2,
                sand_tons=sand_tons,
                real_km=real_km,
                est_km=est_km,
                return_km=return_km,
                team_color=team_color,
                next_est_km=next_est_km,
                next_drive_minutes=next_drive_minutes,
                next_eta_hhmm=next_eta_hhmm,
                missing_real_data=missing_real_data,
                missing_site_photos=missing_site_photos,
            )
        except Exception as exc:
            logger.warning(f"Async GPS WhatsApp dispatch error: {exc}")

    threading.Thread(target=_run, daemon=True).start()


def _estimate_crane_finish_clock(wo, arrived_ts: float, visit_num: int = 1) -> tuple[str, Optional[int]]:
    """
    Empirically calibrated crane (Grue) on-site stay estimator from 45 real Flespi visits:
      - Visit #1 (initial offload/supply): scales with chape volume (m³ = m² * thickness),
        35 min setup + 3.2 min/m³ up to 15 m³ + 1.8 min/m³ above 15 m³, clamped [40, 150] min (~40m–2h30m).
      - Visit #2+ (return sand/cement refill on large jobs): ~45 min (real Flespi refills: 33–58 min).
    """
    try:
        if visit_num and int(visit_num) >= 2:
            est_min = 45
        else:
            sqm = _extract_wo_sqm(getattr(wo, "volumes", None), getattr(wo, "actual_surface_m2", None))
            vol_m3 = _extract_wo_volume_m3(getattr(wo, "volumes", None), getattr(wo, "actual_surface_m2", None))
            if vol_m3 <= 0 and sqm > 0:
                vol_m3 = sqm * 0.08
            if vol_m3 <= 0:
                est_min = 60
            else:
                raw_min = 35.0 + min(vol_m3, 15.0) * 3.2 + max(0.0, vol_m3 - 15.0) * 1.8
                est_min = max(40, min(150, int(round(raw_min / 5.0) * 5)))
        fin_ts = float(arrived_ts) + est_min * 60.0
        return _hm_from_ts(fin_ts), est_min
    except Exception:
        return "", None


def _compute_progressive_baseline_minutes(sqm: float, vol_m3: float) -> float:
    """
    Exact Python mirror of frontend workDurationEstimator.computeProgressiveBaselineMinutes:
      - 40 min fixed setup & washout
      - 0..80 m²:   1.00x (small sites, tight rooms/corners)
      - 80..200 m²: 0.78x (steady medium flow)
      - >200 m²:    0.52x (large open slabs/halls continuous pumping)
    """
    if sqm <= 0:
        return 0.0
    avg_th_m = (vol_m3 / sqm) if vol_m3 > 0 else 0.07
    per_sqm_rate = 1.15 + avg_th_m * 13.0
    tier1 = min(sqm, 80.0)
    tier2 = max(0.0, min(sqm - 80.0, 120.0))
    tier3 = max(0.0, sqm - 200.0)
    return 40.0 + (tier1 * 1.0 + tier2 * 0.78 + tier3 * 0.52) * per_sqm_rate


def _estimate_wo_finish_clock(wo, arrived_ts: float, team_id: Optional[str] = None) -> tuple[str, Optional[int]]:
    """Compute smart calibrated on-site finish clock (HH:MM Belgium time) + estimated work minutes for arrival alerts."""
    try:
        sqm = _extract_wo_sqm(getattr(wo, "volumes", None), getattr(wo, "actual_surface_m2", None))
        if sqm <= 0:
            return "", None
        vol_m3 = _extract_wo_volume_m3(getattr(wo, "volumes", None), getattr(wo, "actual_surface_m2", None))
        tid = str(team_id or getattr(wo, "assigned_team_id", "") or "")
        with _productivity_lock:
            wf_map = _productivity_cache.get("work_factor_by_team_id") or {}
            wf = float(wf_map.get(tid, 1.0)) if tid else 1.0
        if not (0.72 <= wf <= 1.35):
            wf = 1.0
        raw_min = _compute_progressive_baseline_minutes(sqm, vol_m3) * wf
        est_min = max(40, int(round(raw_min / 5.0) * 5))
        finish_hm = _hm_from_ts(arrived_ts + est_min * 60.0)
        return finish_hm, est_min
    except Exception:
        return "", None


def _fetch_today_context(db, today_str: str):
    """Load today's active work orders (with GPS coords, volumes & client phone) and active company vehicles."""
    wos = db.execute(
        sqlt("""
            SELECT wo.id, wo.organization_id, wo.client_id, wo.client_name, wo.title, wo.site_address,
                   COALESCE(NULLIF(TRIM(wo.client_phone), ''), c.phone, '') AS client_phone,
                   wo.token, wo.client_language, wo.start_time,
                   wo.volumes, wo.actual_surface_m2, wo.actual_thickness_cm,
                   wo.route_distance_km, wo.route_segments, (wo.prices->>'distance_km') AS prices_distance_km, wo.route_sand_kg,
                   wo.site_latitude, wo.site_longitude, wo.status,
                   wo.assigned_team_id, wo.assigned_vehicle_id, t_wo.color AS team_color
            FROM saas_app.work_orders wo
            LEFT JOIN saas_app.clients c ON c.id = wo.client_id
            LEFT JOIN saas_app.teams t_wo ON t_wo.id = wo.assigned_team_id
            WHERE (CAST(wo.start_date AS TEXT) LIKE :td_prefix OR CAST(wo.deadline_date AS TEXT) LIKE :td_prefix)
              AND wo.status NOT IN ('cancelled', 'pending', 'deleted')
              AND wo.site_latitude IS NOT NULL
              AND wo.site_longitude IS NOT NULL
        """),
        {"td_prefix": f"{today_str}%"},
    ).fetchall()

    vehicles = db.execute(
        sqlt("""
            SELECT v.id, v.imei, v.name, v.type, v.plate_number, v.last_lat, v.last_lng, v.last_speed, v.last_seen_at,
                   COALESCE(t_direct.id, t_leader.id, recent_team.team_id) AS team_id,
                   COALESCE(t_direct.name, t_leader.name, recent_team.team_name, u_direct.full_name, v.name) AS driver_name,
                   COALESCE(t_direct.color, t_leader.color, recent_team.team_color, t_by_name.color) AS team_color
            FROM saas_app.vehicles v
            LEFT JOIN saas_app.vehicle_user_assignments vua ON vua.vehicle_id = v.id AND vua.is_active = true
            LEFT JOIN saas_app.users u_direct ON u_direct.id = vua.user_id
            LEFT JOIN saas_app.team_members tm ON tm.user_id = vua.user_id AND tm.is_active = true
            LEFT JOIN saas_app.teams t_direct ON t_direct.id = tm.team_id
            LEFT JOIN saas_app.teams t_leader ON t_leader.team_leader_id = vua.user_id
            LEFT JOIN (
                SELECT DISTINCT ON (wo.assigned_vehicle_id)
                       wo.assigned_vehicle_id, t.id AS team_id, t.name AS team_name, t.color AS team_color
                FROM saas_app.work_orders wo
                JOIN saas_app.teams t ON t.id = wo.assigned_team_id
                WHERE wo.created_at >= CURRENT_DATE - INTERVAL '7 days'
                  AND wo.assigned_vehicle_id IS NOT NULL
                ORDER BY wo.assigned_vehicle_id, wo.created_at DESC
            ) recent_team ON recent_team.assigned_vehicle_id = v.id
            LEFT JOIN saas_app.teams t_by_name ON LOWER(TRIM(t_by_name.name)) = LOWER(TRIM(v.name))
            WHERE v.last_lat IS NOT NULL AND v.last_lng IS NOT NULL
        """)
    ).fetchall()

    return wos, vehicles


def _vehicle_matches_wo_team(v_id: str, v_team_id: Optional[str], wo) -> bool:
    if wo.assigned_vehicle_id and str(wo.assigned_vehicle_id) == str(v_id):
        return True
    if v_team_id and wo.assigned_team_id and str(wo.assigned_team_id) == str(v_team_id):
        return True
    return False


def _clean_driver_name(raw_name: Optional[str], fallback: str = "") -> str:
    name = (raw_name or fallback or "").strip()
    if name.lower().startswith("echipa"):
        name = name[6:].strip()
    return name or fallback


def _hydrate_today_from_flespi(db, today_str: str, wos, vehicles):
    """
    One-time daily hydration after server start/restart: replays today's Flespi
    messages chronologically across ALL company trucks (preferring non-crane trucks,
    fallback any vehicle) so every visited site today is accurately reconstructed
    as 'at_site' or 'departed' (✅ Done) even when a team drove a different truck.
    """
    global _hydrated_date
    with _lock:
        if _hydrated_date == today_str:
            return
        _hydrated_date = today_str

    flespi_token = os.getenv("FLESPI_TOKEN", "").strip()
    if not flespi_token or not wos or not vehicles:
        return

    imei_to_vehicle = {str(v.imei): v for v in vehicles if v.imei}
    if not imei_to_vehicle:
        return

    try:
        import json
        import httpx

        be_now = _belgium_now()
        be_midnight = be_now.replace(hour=0, minute=0, second=0, microsecond=0)
        ts_from = int(be_midnight.astimezone(timezone.utc).timestamp()) if be_midnight.tzinfo else int(time.time()) - 43200
        ts_to = int(time.time())

        resp = httpx.get(
            "https://flespi.io/gw/devices/all/messages",
            headers={"Authorization": f"FlespiToken {flespi_token}", "Accept": "application/json"},
            params={
                "data": json.dumps({
                    "from": ts_from,
                    "to": ts_to,
                    "fields": "ident,timestamp,position.latitude,position.longitude,position.speed",
                })
            },
            timeout=8.0,
        )
        if resp.status_code != 200:
            return

        msgs = resp.json().get("result") or []
        msgs.sort(key=lambda m: float(m.get("timestamp") or 0))

        # Track per-wo active vehicles at site during replay: wo_id -> set of vehicle_ids currently at site
        active_at_site: dict[str, set[str]] = {}

        with _lock:
            _reset_if_new_day(today_str)
            for m in msgs:
                ident = str(m.get("ident") or "")
                v = imei_to_vehicle.get(ident)
                if not v:
                    continue
                lat = m.get("position.latitude")
                lng = m.get("position.longitude")
                if lat is None or lng is None:
                    continue
                spd = float(m.get("position.speed") or 0.0)
                ts_val = m.get("timestamp")
                v_id = str(v.id)
                v_team = str(v.team_id) if v.team_id else None
                v_name = _clean_driver_name(v.driver_name, v.name or "")
                v_is_crane = _is_crane(v)
                _accumulate_vehicle_km(v_id, lat, lng)

                for wo in wos:
                    wo_id = str(wo.id)
                    d_km = _haversine_km(lat, lng, wo.site_latitude, wo.site_longitude)
                    same_team = _vehicle_matches_wo_team(v_id, v_team, wo)

                    # Track cranes independently so a crane NEVER hijacks a chape team's arrival/duration
                    if v_is_crane and not same_team:
                        ckey = (wo_id, v_id)
                        c_curr = _today_crane_presence.get(ckey)
                        ts_f = float(ts_val) if ts_val is not None else time.time()
                        if d_km <= CRANE_ARRIVAL_RADIUS_KM and spd < ARRIVAL_MAX_SPEED_KMH:
                            if c_curr is None:
                                _today_crane_presence[ckey] = {
                                    "state": "at_site",
                                    "arrived_at": _hm_from_ts(ts_f),
                                    "arrived_ts": ts_f,
                                    "departed_at": None,
                                    "departed_ts": None,
                                    "vehicle_id": v_id,
                                    "vehicle_name": v_name,
                                    "visit_num": 1,
                                    "updated_ts": time.time(),
                                }
                                _notified_today.add((wo_id, f"crane_in_{v_id}_1"))
                            elif c_curr["state"] == "departed":
                                dep_ts_prev = float(c_curr.get("departed_ts") or 0)
                                if dep_ts_prev > 0 and (ts_f - dep_ts_prev) >= CRANE_REFILL_GAP_SECONDS:
                                    vnum = int(c_curr.get("visit_num") or 1) + 1
                                    c_curr["visit_num"] = vnum
                                    c_curr["arrived_at"] = _hm_from_ts(ts_f)
                                    c_curr["arrived_ts"] = ts_f
                                    _notified_today.add((wo_id, f"crane_in_{v_id}_{vnum}"))
                                c_curr["state"] = "at_site"
                                c_curr["departed_at"] = None
                                c_curr["departed_ts"] = None
                        elif d_km > DEPARTURE_RADIUS_KM and c_curr is not None and c_curr["state"] == "at_site":
                            c_curr["state"] = "departed"
                            c_curr["departed_at"] = _hm_from_ts(ts_f)
                            c_curr["departed_ts"] = ts_f
                            vnum = int(c_curr.get("visit_num") or 1)
                            _notified_today.add((wo_id, f"crane_out_{v_id}_{vnum}"))
                            _today_vehicle_leg_km[v_id] = 0.0
                        continue

                    curr = _today_presence.get(wo_id)
                    at_set = active_at_site.setdefault(wo_id, set())

                    if d_km <= ARRIVAL_RADIUS_KM and spd < ARRIVAL_MAX_SPEED_KMH:
                        at_set.add(v_id)
                        if curr is None:
                            _today_presence[wo_id] = {
                                "state": "at_site",
                                "arrived_at": _hm_from_ts(ts_val),
                                "arrived_ts": float(ts_val) if ts_val is not None else time.time(),
                                "departed_at": None,
                                "departed_ts": None,
                                "vehicle_id": v_id,
                                "vehicle_name": v_name,
                                "same_team": same_team,
                                "is_crane": v_is_crane,
                                "distance_km": round(d_km, 2),
                                "updated_ts": time.time(),
                            }
                            _notified_today.add((wo_id, "at_site"))
                        else:
                            if not curr.get("same_team") and same_team:
                                curr["vehicle_id"] = v_id
                                curr["vehicle_name"] = v_name
                                curr["same_team"] = same_team
                                curr["is_crane"] = v_is_crane
                            if curr["state"] == "departed":
                                curr["state"] = "at_site"
                                curr["departed_at"] = None
                                curr["departed_ts"] = None
                            curr["distance_km"] = round(d_km, 2)
                            curr["updated_ts"] = time.time()
                    elif d_km > DEPARTURE_RADIUS_KM and v_id in at_set:
                        at_set.discard(v_id)
                        if curr is not None and curr["state"] == "at_site" and len(at_set) == 0:
                            curr["state"] = "departed"
                            curr["departed_at"] = _hm_from_ts(ts_val)
                            curr["departed_ts"] = float(ts_val) if ts_val is not None else time.time()
                            curr["distance_km"] = round(d_km, 2)
                            curr["updated_ts"] = time.time()
                            _notified_today.add((wo_id, "departed"))
                            _today_vehicle_leg_km[v_id] = 0.0
    except Exception as exc:
        logger.warning(f"Flespi hydration for today presence skipped: {exc}")


def evaluate_today_site_presence(db, live_telemetry: Optional[dict] = None, allow_notifications: bool = True) -> dict:
    """
    Evaluate all today's work orders against current live GPS positions of all
    company vehicles:
      - 'at_site': any company truck stopped <= 1.0 km (< 15 km/h)
      - 'departed': previously 'at_site' today and all trucks are now > 1.5 km away
      - 'en_route': unvisited non-completed job whose assigned team truck is
                    currently moving (>= 5 km/h) and > 1.0 km away
    """
    global _last_eval_ts
    today_str = _today_be_str()

    with _lock:
        _reset_if_new_day(today_str)

    try:
        wos, vehicles = _fetch_today_context(db, today_str)
    except Exception as exc:
        logger.warning(f"evaluate_today_site_presence query error: {exc}")
        try:
            db.rollback()
        except Exception:
            pass
        return get_today_presence_snapshot()

    _hydrate_today_from_flespi(db, today_str, wos, vehicles)

    now_hm = _hm_from_ts()
    now_ts = time.time()
    pending_alerts = []

    # Build normalized live snapshots for every vehicle once
    live_vehicles = []
    for v in vehicles:
        imei_key = str(v.imei) if v.imei else ""
        lt = (live_telemetry or {}).get(imei_key, {}) if imei_key else {}
        v_lat = lt.get("lat") if lt.get("lat") is not None else v.last_lat
        v_lng = lt.get("lng") if lt.get("lng") is not None else v.last_lng
        v_spd = float(lt.get("speed") if lt.get("speed") is not None else (v.last_speed or 0.0))
        if v_lat is None or v_lng is None:
            continue
        live_vehicles.append({
            "id": str(v.id),
            "team_id": str(v.team_id) if v.team_id else None,
            "name": _clean_driver_name(v.driver_name, v.name or ""),
            "is_crane": _is_crane(v),
            "lat": float(v_lat),
            "lng": float(v_lng),
            "speed": v_spd,
        })

    # Sort non-crane trucks first so concrete truck takes priority over crane when both are on site
    live_vehicles.sort(key=lambda x: (1 if x["is_crane"] else 0))

    with _lock:
        _reset_if_new_day(today_str)

        # Accumulate live driven km per vehicle (zero extra Flespi calls)
        for lv in live_vehicles:
            _accumulate_vehicle_km(lv["id"], lv["lat"], lv["lng"])

        for wo in wos:
            wo_id = str(wo.id)
            curr = _today_presence.get(wo_id)

            # 1. CHAPE TRUCK PRESENCE (excludes cranes unless WO is explicitly assigned to that crane)
            stopped_here = []
            still_near = False
            for lv in live_vehicles:
                same_team = _vehicle_matches_wo_team(lv["id"], lv["team_id"], wo)
                if lv["is_crane"] and not same_team:
                    continue
                d_km = _haversine_km(lv["lat"], lv["lng"], wo.site_latitude, wo.site_longitude)
                if d_km <= DEPARTURE_RADIUS_KM:
                    if curr and (curr.get("vehicle_id") == lv["id"] or d_km <= ARRIVAL_RADIUS_KM):
                        still_near = True
                if d_km <= ARRIVAL_RADIUS_KM and lv["speed"] < ARRIVAL_MAX_SPEED_KMH:
                    stopped_here.append((d_km, lv))

            if stopped_here:
                stopped_here.sort(key=lambda item: (
                    0 if _vehicle_matches_wo_team(item[1]["id"], item[1]["team_id"], wo) else 1,
                    1 if item[1]["is_crane"] else 0,
                    item[0],
                ))
                best_d, best_v = stopped_here[0]
                best_same_team = _vehicle_matches_wo_team(best_v["id"], best_v["team_id"], wo)
                if curr is None:
                    arrived_real_km = round(_today_vehicle_leg_km.get(best_v["id"], 0.0), 1)
                    _today_presence[wo_id] = {
                        "state": "at_site",
                        "arrived_at": now_hm,
                        "arrived_ts": now_ts,
                        "departed_at": None,
                        "departed_ts": None,
                        "vehicle_id": best_v["id"],
                        "vehicle_name": best_v["name"],
                        "same_team": best_same_team,
                        "is_crane": best_v["is_crane"],
                        "distance_km": round(best_d, 2),
                        "real_km": arrived_real_km,
                        "updated_ts": now_ts,
                    }
                    if allow_notifications and (wo_id, "at_site") not in _notified_today:
                        _notified_today.add((wo_id, "at_site"))
                        if best_v["is_crane"]:
                            est_fin_hm, est_w_min = _estimate_crane_finish_clock(wo, now_ts, 1)
                        else:
                            est_fin_hm, est_w_min = _estimate_wo_finish_clock(wo, now_ts, best_v.get("team_id"))
                        pending_alerts.append((wo, "at_site", best_v["name"], best_v["id"], now_hm, "", None, est_fin_hm, est_w_min, best_v["is_crane"], 1, "gps_wa_at_site", arrived_real_km))
                else:
                    if curr["state"] == "departed":
                        curr["state"] = "at_site"
                        curr["departed_at"] = None
                        curr["departed_ts"] = None
                    if not curr.get("same_team") and best_same_team and not best_v["is_crane"]:
                        curr["vehicle_id"] = best_v["id"]
                        curr["vehicle_name"] = best_v["name"]
                        curr["same_team"] = best_same_team
                        curr["is_crane"] = best_v["is_crane"]
                    curr["distance_km"] = round(best_d, 2)
                    curr["updated_ts"] = now_ts
            elif curr is not None and curr["state"] == "at_site" and not still_near:
                primary_dist = DEPARTURE_RADIUS_KM + 0.1
                for lv in live_vehicles:
                    if lv["id"] == curr.get("vehicle_id"):
                        primary_dist = _haversine_km(lv["lat"], lv["lng"], wo.site_latitude, wo.site_longitude)
                        break
                curr["state"] = "departed"
                curr["departed_at"] = now_hm
                curr["departed_ts"] = now_ts
                curr["distance_km"] = round(primary_dist, 2)
                curr["updated_ts"] = now_ts
                if curr.get("vehicle_id"):
                    _today_vehicle_leg_km[curr["vehicle_id"]] = 0.0
                if allow_notifications and (wo_id, "departed") not in _notified_today:
                    _notified_today.add((wo_id, "departed"))
                    arr_ts_val = curr.get("arrived_ts")
                    dur_min = max(1, int(round((now_ts - float(arr_ts_val)) / 60.0))) if arr_ts_val else None
                    pending_alerts.append((wo, "departed", curr.get("vehicle_name") or "", curr.get("vehicle_id") or "", curr.get("arrived_at") or "", now_hm, dur_min, "", None, bool(curr.get("is_crane")), 1, "gps_wa_departed", None))

            # 2. INDEPENDENT CRANE (GRUE) PRESENCE — dedicated arrival/departure with Flespi-calibrated crane duration
            for lv in live_vehicles:
                if not lv["is_crane"]:
                    continue
                if _vehicle_matches_wo_team(lv["id"], lv["team_id"], wo):
                    continue  # already handled in track 1 if WO is explicitly a crane job
                ckey = (wo_id, lv["id"])
                c_curr = _today_crane_presence.get(ckey)
                d_km = _haversine_km(lv["lat"], lv["lng"], wo.site_latitude, wo.site_longitude)
                if d_km <= CRANE_ARRIVAL_RADIUS_KM and lv["speed"] < ARRIVAL_MAX_SPEED_KMH:
                    if c_curr is None:
                        crane_real_km = round(_today_vehicle_leg_km.get(lv["id"], 0.0), 1)
                        _today_crane_presence[ckey] = {
                            "state": "at_site",
                            "arrived_at": now_hm,
                            "arrived_ts": now_ts,
                            "departed_at": None,
                            "departed_ts": None,
                            "vehicle_id": lv["id"],
                            "vehicle_name": lv["name"],
                            "visit_num": 1,
                            "real_km": crane_real_km,
                            "updated_ts": now_ts,
                        }
                        slot = f"gps_wa_crane_in_{lv['id'][:8]}_1"
                        if allow_notifications and (wo_id, slot) not in _notified_today:
                            _notified_today.add((wo_id, slot))
                            est_fin_hm, est_w_min = _estimate_crane_finish_clock(wo, now_ts, 1)
                            pending_alerts.append((wo, "at_site", lv["name"], lv["id"], now_hm, "", None, est_fin_hm, est_w_min, True, 1, slot, crane_real_km))
                    elif c_curr["state"] == "departed":
                        dep_ts_prev = float(c_curr.get("departed_ts") or 0)
                        if dep_ts_prev > 0 and (now_ts - dep_ts_prev) >= CRANE_REFILL_GAP_SECONDS:
                            crane_real_km = round(_today_vehicle_leg_km.get(lv["id"], 0.0), 1)
                            vnum = int(c_curr.get("visit_num") or 1) + 1
                            c_curr["visit_num"] = vnum
                            c_curr["arrived_at"] = now_hm
                            c_curr["arrived_ts"] = now_ts
                            c_curr["state"] = "at_site"
                            c_curr["departed_at"] = None
                            c_curr["departed_ts"] = None
                            c_curr["real_km"] = crane_real_km
                            c_curr["updated_ts"] = now_ts
                            slot = f"gps_wa_crane_in_{lv['id'][:8]}_{vnum}"
                            if allow_notifications and (wo_id, slot) not in _notified_today:
                                _notified_today.add((wo_id, slot))
                                est_fin_hm, est_w_min = _estimate_crane_finish_clock(wo, now_ts, vnum)
                                pending_alerts.append((wo, "at_site", lv["name"], lv["id"], now_hm, "", None, est_fin_hm, est_w_min, True, vnum, slot, crane_real_km))
                        else:
                            c_curr["state"] = "at_site"
                            c_curr["departed_at"] = None
                            c_curr["departed_ts"] = None
                            c_curr["updated_ts"] = now_ts
                    else:
                        c_curr["updated_ts"] = now_ts
                elif d_km > DEPARTURE_RADIUS_KM and c_curr is not None and c_curr["state"] == "at_site":
                    c_curr["state"] = "departed"
                    c_curr["departed_at"] = now_hm
                    c_curr["departed_ts"] = now_ts
                    c_curr["updated_ts"] = now_ts
                    _today_vehicle_leg_km[lv["id"]] = 0.0
                    vnum = int(c_curr.get("visit_num") or 1)
                    arr_ts_val = c_curr.get("arrived_ts")
                    dur_min = max(1, int(round((now_ts - float(arr_ts_val)) / 60.0))) if arr_ts_val else None
                    slot = f"gps_wa_crane_out_{lv['id'][:8]}_{vnum}"
                    # Only notify crane departure if the crane actually stayed >= 5 min (filters highway drive-bys)
                    if allow_notifications and (dur_min is None or dur_min >= 5) and (wo_id, slot) not in _notified_today:
                        _notified_today.add((wo_id, slot))
                        pending_alerts.append((wo, "departed", lv["name"], lv["id"], c_curr.get("arrived_at") or "", now_hm, dur_min, "", None, True, vnum, slot, None))

        # Compute live 'en_route' for moving trucks heading to an unvisited, non-completed today job
        next_en_route: dict[str, dict] = {}
        for lv in live_vehicles:
            if lv["speed"] < EN_ROUTE_MIN_SPEED_KMH:
                continue
            # Find unvisited non-completed today jobs assigned to this truck's team
            candidates = []
            for wo in wos:
                wo_id = str(wo.id)
                if wo.status == "completed":
                    continue
                if wo_id in _today_presence:
                    continue
                if not _vehicle_matches_wo_team(lv["id"], lv["team_id"], wo):
                    continue
                d_km = _haversine_km(lv["lat"], lv["lng"], wo.site_latitude, wo.site_longitude)
                if d_km > ARRIVAL_RADIUS_KM and d_km < 500:
                    candidates.append((d_km, wo_id))
            if candidates:
                candidates.sort(key=lambda x: x[0])
                best_d, target_wo_id = candidates[0]
                next_en_route[target_wo_id] = {
                    "state": "en_route",
                    "vehicle_id": lv["id"],
                    "vehicle_name": lv["name"],
                    "distance_km": round(best_d, 1),
                    "estimated_road_km": round(best_d * 1.2, 1),
                    "speed": round(lv["speed"]),
                    "updated_ts": now_ts,
                }
        _today_en_route = next_en_route
        _last_eval_ts = now_ts

    # Persist newly detected arrival/departure times permanently into work_orders.prices (deduped)
    persist_items = []
    with _lock:
        for wid_p, st_p in _today_presence.items():
            arr_hm_p = st_p.get("arrived_at")
            dep_hm_p = st_p.get("departed_at") if st_p.get("state") == "departed" else None
            arr_ts_p = st_p.get("arrived_ts")
            dep_ts_p = st_p.get("departed_ts")
            dur_p = max(1, int(round((float(dep_ts_p) - float(arr_ts_p)) / 60.0))) if (dep_hm_p and arr_ts_p and dep_ts_p and dep_ts_p > arr_ts_p) else None
            sig_p = (today_str, arr_hm_p or "", dep_hm_p or "", int(dur_p or 0), st_p.get("vehicle_name") or "")
            if arr_hm_p and _persisted_gps_sig.get(wid_p) != sig_p:
                persist_items.append((wid_p, arr_hm_p, dep_hm_p, dur_p, st_p.get("vehicle_name") or ""))
    for wid_p, arr_hm_p, dep_hm_p, dur_p, vname_p in persist_items:
        _persist_wo_gps_times(db, wid_p, arr_hm_p, dep_hm_p, dur_p, vname_p, today_str)

    # Optional WhatsApp group alerts — global org toggle OR per-client notify_group_on_gps (never alters wo.status)
    if pending_alerts:
        # Compute daily sequence per team (e.g. Lucrarea 1 din 2) AND next unvisited job for same team
        team_job_seq: dict[str, tuple[int, int]] = {}
        next_wo_by_id: dict[str, object] = {}
        by_team_wos: dict[str, list] = {}
        for w_item in wos:
            tid_key = str(w_item.assigned_team_id) if getattr(w_item, "assigned_team_id", None) else f"unassigned:{w_item.id}"
            by_team_wos.setdefault(tid_key, []).append(w_item)
        with _lock:
            visited_ids_now = set(_today_presence.keys())
        for tid_key, t_list in by_team_wos.items():
            t_list.sort(key=lambda x: (str(getattr(x, "start_time", None) or "07:00"), str(x.id)))
            tot = len(t_list)
            for idx_i, w_item in enumerate(t_list, start=1):
                wid_s = str(w_item.id)
                team_job_seq[wid_s] = (idx_i, tot)
                # Find the next unvisited open job for this team today
                for cand in t_list[idx_i:]:
                    if str(cand.id) not in visited_ids_now and getattr(cand, "status", "") != "completed":
                        next_wo_by_id[wid_s] = cand
                        break
                if wid_s not in next_wo_by_id:
                    # Also check if an earlier-scheduled job wasn't visited yet (reordered route)
                    for cand in t_list:
                        if str(cand.id) != wid_s and str(cand.id) not in visited_ids_now and getattr(cand, "status", "") != "completed":
                            next_wo_by_id[wid_s] = cand
                            break

        def _short_city(addr: str) -> str:
            import re as _re
            parts = [p.strip() for p in (addr or "").split(",") if p.strip()]
            for p in reversed(parts):
                if p.lower() in ("belgique", "belgia", "belgium", "belgië"):
                    continue
                cleaned = _re.sub(r"\b\d{4}\b", "", p).strip(" -·")
                if len(cleaned) >= 2:
                    return cleaned
            return ""

        def _extract_alert_metrics(wo_obj):
            est_surf = 0.0
            thick_weighted = 0.0
            sand_kg_calc = 0.0
            vols = getattr(wo_obj, "volumes", None)
            if isinstance(vols, list):
                for v_it in vols:
                    if not isinstance(v_it, dict):
                        continue
                    try:
                        q = float(v_it.get("quantity") or 0)
                    except (ValueError, TypeError):
                        q = 0.0
                    try:
                        th = float(v_it.get("thickness") or 0)
                    except (ValueError, TypeError):
                        th = 0.0
                    if q > 0:
                        est_surf += q
                        if th > 0:
                            thick_weighted += q * th
                            sand_kg_calc += q * th * 16.0
            est_thick = round(thick_weighted / est_surf, 1) if (est_surf > 0 and thick_weighted > 0) else None
            try:
                act_surf_val = float(getattr(wo_obj, "actual_surface_m2", None) or 0)
            except (ValueError, TypeError):
                act_surf_val = 0.0
            act_surf = act_surf_val if act_surf_val > 0 else None
            try:
                r_sand = float(getattr(wo_obj, "route_sand_kg", None) or 0)
            except (ValueError, TypeError):
                r_sand = 0.0
            sand_kg_final = r_sand if r_sand > 0 else sand_kg_calc
            sand_t = round(sand_kg_final / 1000.0, 1) if sand_kg_final > 0 else None
            inbound_km = 0.0
            ret_km = 0.0
            segs = getattr(wo_obj, "route_segments", None)
            if isinstance(segs, list):
                for s_it in segs:
                    if not isinstance(s_it, dict):
                        continue
                    try:
                        skm = float(s_it.get("km") or 0)
                    except (ValueError, TypeError):
                        skm = 0.0
                    if skm <= 0:
                        continue
                    to_lbl = str(s_it.get("to") or "").strip().lower()
                    if to_lbl in ("baza", "base", "depot", "dépôt"):
                        ret_km = skm
                    elif inbound_km <= 0:
                        inbound_km = skm
            try:
                p_dist = float(getattr(wo_obj, "prices_distance_km", None) or 0)
            except (ValueError, TypeError):
                p_dist = 0.0
            try:
                r_dist = float(getattr(wo_obj, "route_distance_km", None) or 0)
            except (ValueError, TypeError):
                r_dist = 0.0
            est_dist = round(inbound_km, 1) if inbound_km > 0 else (round(p_dist, 1) if p_dist > 0 else (round(r_dist, 1) if r_dist > 0 else None))
            return_dist = round(ret_km, 1) if ret_km > 0 else None
            return (round(est_surf, 1) if est_surf > 0 else None), est_thick, act_surf, sand_t, est_dist, return_dist

        vehicle_color_by_id = {str(v.id): (getattr(v, "team_color", None) or "") for v in vehicles}
        client_ids = {str(wo.client_id) for wo, *_ in pending_alerts if wo.client_id}
        org_ids = {str(wo.organization_id) for wo, *_ in pending_alerts if getattr(wo, "organization_id", None)}
        client_prefs = _load_client_notify_settings(db, client_ids)
        org_prefs = _load_org_gps_notify_settings(db, org_ids)
        default_group_id = os.getenv("WHATSAPP_ADMIN_GROUP_ID", "120363427568793073@g.us")
        for wo, event_type, v_name, v_id, arr_hm, dep_hm, dur_min, est_fin_hm, est_w_min, is_crane_evt, crane_vnum, db_slot_key, real_km_val in pending_alerts:
            if not _is_prod_whatsapp_allowed():
                continue
            cid = str(wo.client_id) if wo.client_id else ""
            oid = str(wo.organization_id) if getattr(wo, "organization_id", None) else ""
            client_enabled, client_group = client_prefs.get(cid, (False, None))
            org_enabled, org_group = org_prefs.get(oid, (False, None))
            if not (org_enabled or client_enabled):
                continue
            target_group = (client_group or "").strip() or (org_group or "").strip() or default_group_id
            if not target_group:
                continue
            # Atomic PostgreSQL lock guarantees ZERO duplicate WhatsApp sends across restarts/instances
            if not _claim_gps_whatsapp_slot(db, str(wo.id), db_slot_key, today_str):
                continue
            c_name = wo.client_name if (wo.client_name and wo.client_name != "None") else (wo.title or "Client")
            c_phone = (getattr(wo, "client_phone", None) or "").strip()
            j_idx, j_tot = team_job_seq.get(str(wo.id), (1, 1))
            est_surf, est_thick, act_surf, sand_t, est_dist, ret_dist = _extract_alert_metrics(wo)
            resolved_team_color = vehicle_color_by_id.get(str(v_id or ""), "") or ("" if is_crane_evt else (getattr(wo, "team_color", None) or ""))
            next_wo = next_wo_by_id.get(str(wo.id)) if (event_type == "departed" and not is_crane_evt) else None
            next_c_name = ""
            next_c_city = ""
            next_c_token = ""
            next_c_lang = "fr"
            next_km = None
            next_drv_min = None
            next_eta = ""
            if next_wo is not None:
                next_c_name = next_wo.client_name if (next_wo.client_name and next_wo.client_name != "None") else (next_wo.title or "Client")
                next_c_city = _short_city(next_wo.site_address or "")
                next_c_token = str(getattr(next_wo, "token", None) or getattr(next_wo, "id", "") or "")
                next_c_lang = str(getattr(next_wo, "client_language", None) or "fr")
                # Estimate distance & drive time to next site (100% local, 0 external API calls)
                _, _, _, _, next_inb_km, _ = _extract_alert_metrics(next_wo)
                direct_hav = _haversine_km(wo.site_latitude, wo.site_longitude, next_wo.site_latitude, next_wo.site_longitude)
                if next_inb_km and 0.5 <= next_inb_km <= 400.0:
                    next_km = round(next_inb_km, 1)
                elif direct_hav < 400.0 and direct_hav >= 0.3:
                    next_km = round(direct_hav * 1.25, 1)
                if next_km is not None and next_km >= 0.5:
                    if next_km <= 15.0:
                        raw_drv = (next_km / 42.0) * 60.0 + 4.0
                    elif next_km <= 35.0:
                        raw_drv = (next_km / 54.0) * 60.0 + 5.0
                    else:
                        raw_drv = (12.0 / 45.0 + (next_km - 12.0) / 72.0) * 60.0 + 5.0
                    tid_s = str(getattr(wo, "assigned_team_id", None) or "")
                    with _productivity_lock:
                        fleet_spd = float(_productivity_cache.get("avg_truck_speed_kmh") or DEFAULT_TRUCK_SPEED_KMH)
                        t_spd = float((_productivity_cache.get("speed_by_team_id") or {}).get(tid_s) or 0) if tid_s else 0.0
                    if 25.0 <= t_spd <= 95.0 and fleet_spd > 0:
                        ratio = max(0.88, min(1.12, t_spd / fleet_spd))
                        raw_drv = raw_drv / ratio
                    next_drv_min = max(5, int(round(raw_drv)))
                    next_eta = _hm_from_ts(now_ts + next_drv_min * 60.0)
            # Check if team leader left the site without entering real data or site/truck photos
            missing_real_data = False
            missing_site_photos = False
            if event_type == "departed" and not is_crane_evt:
                try:
                    has_real_m2 = float(getattr(wo, "actual_surface_m2", 0) or 0) > 0
                    has_real_cm = float(getattr(wo, "actual_thickness_cm", 0) or 0) > 0
                    has_real_sand = (
                        float(getattr(wo, "actual_sand_quantity", 0) or 0) > 0
                        or float(getattr(wo, "ai_sand_kg", 0) or 0) > 0
                    )
                    missing_real_data = not (has_real_m2 and has_real_cm and has_real_sand)
                    photo_row = db.execute(
                        sqlt("""
                            SELECT
                                COUNT(*) FILTER (WHERE photo_type = 'completion') AS comp_cnt,
                                COUNT(*) FILTER (WHERE photo_type = 'machine_computer') AS mach_cnt
                            FROM saas_app.work_order_photos
                            WHERE work_order_id = :wid
                        """),
                        {"wid": str(wo.id)},
                    ).fetchone()
                    comp_cnt = int(photo_row[0] or 0) if photo_row else 0
                    mach_cnt = int(photo_row[1] or 0) if photo_row else 0
                    missing_site_photos = (comp_cnt < 1) or (mach_cnt < 1)
                except Exception as _chk_exc:
                    logger.warning(f"Missing real data/photo check error for {wo.id}: {_chk_exc}")

            _dispatch_group_whatsapp_async(
                target_id=target_group,
                event_type=event_type,
                vehicle_name=v_name,
                client_name=c_name,
                site_address=wo.site_address or "",
                arrived_at=arr_hm,
                departed_at=dep_hm,
                duration_minutes=dur_min,
                client_phone=c_phone,
                work_order_id=str(wo.id),
                vehicle_id=str(v_id or ""),
                estimated_finish_at=est_fin_hm,
                estimated_work_minutes=est_w_min,
                public_token=str(getattr(wo, "token", None) or ""),
                client_language=str(getattr(wo, "client_language", None) or "fr"),
                job_index=j_idx,
                job_total=j_tot,
                is_crane=is_crane_evt,
                crane_visit_num=crane_vnum,
                next_client_name=next_c_name,
                next_client_city=next_c_city,
                next_public_token=next_c_token,
                next_client_language=next_c_lang,
                est_surface_m2=est_surf,
                est_thickness_cm=est_thick,
                actual_surface_m2=act_surf,
                sand_tons=sand_t,
                real_km=real_km_val,
                est_km=est_dist,
                return_km=ret_dist,
                team_color=resolved_team_color,
                next_est_km=next_km,
                next_drive_minutes=next_drv_min,
                next_eta_hhmm=next_eta,
                missing_real_data=missing_real_data,
                missing_site_photos=missing_site_photos,
            )

    return get_today_presence_snapshot()


def _extract_wo_sqm(volumes, actual_surface_m2) -> float:
    total = 0.0
    if isinstance(volumes, list):
        for v in volumes:
            if not isinstance(v, dict):
                continue
            try:
                q = float(v.get("actual_quantity") or v.get("quantity") or 0)
                if q > 0:
                    total += q
            except Exception:
                pass
    if total <= 0 and actual_surface_m2:
        try:
            total = float(actual_surface_m2)
        except Exception:
            pass
    return total


def _extract_wo_volume_m3(volumes, actual_surface_m2) -> float:
    total_m3 = 0.0
    if isinstance(volumes, list):
        for v in volumes:
            if not isinstance(v, dict):
                continue
            try:
                q = float(v.get("actual_quantity") or v.get("quantity") or 0)
                if q <= 0:
                    continue
                th = float(v.get("thickness") or 0)
                if th <= 0:
                    th = 7.0
                total_m3 += q * (th / 100.0)
            except Exception:
                pass
    if total_m3 <= 0 and actual_surface_m2:
        try:
            q = float(actual_surface_m2)
            if q > 0:
                total_m3 = q * 0.07
        except Exception:
            pass
    return total_m3


def _refresh_productivity_rates_worker():
    """
    Background 6h refresher (read-only) computing real weighted m²/h per team & per vehicle
    from the last 10 days of Flespi GPS visits. Never blocks HTTP requests.
    """
    global _productivity_ts, _productivity_refreshing, _productivity_cache
    db = None
    try:
        import json
        import httpx
        from app.database import SessionLocal

        flespi_token = os.getenv("FLESPI_TOKEN", "").strip()
        if not flespi_token:
            return

        be_now = _belgium_now()
        tz_be = be_now.tzinfo or timezone.utc
        end_d = be_now.date()
        start_d = end_d - timedelta(days=10)

        db = SessionLocal()
        wos = db.execute(
            sqlt("""
                SELECT id, start_date, deadline_date, site_latitude, site_longitude,
                       volumes, actual_surface_m2, assigned_team_id, assigned_vehicle_id
                FROM saas_app.work_orders
                WHERE status NOT IN ('cancelled', 'pending', 'deleted')
                  AND site_latitude IS NOT NULL
                  AND site_longitude IS NOT NULL
                  AND (
                      (start_date >= :d_from AND start_date <= :d_to)
                      OR (start_date IS NULL AND deadline_date >= :d_from AND deadline_date <= :d_to)
                  )
            """),
            {"d_from": start_d, "d_to": end_d},
        ).fetchall()

        vehicles = db.execute(
            sqlt("""
                SELECT v.id, v.imei, v.name, v.type,
                       COALESCE(t_direct.id, t_leader.id, recent_team.team_id) AS team_id,
                       COALESCE(t_direct.name, t_leader.name, recent_team.team_name, u_direct.full_name, v.name) AS driver_name
                FROM saas_app.vehicles v
                LEFT JOIN saas_app.vehicle_user_assignments vua ON vua.vehicle_id = v.id AND vua.is_active = true
                LEFT JOIN saas_app.users u_direct ON u_direct.id = vua.user_id
                LEFT JOIN saas_app.team_members tm ON tm.user_id = vua.user_id AND tm.is_active = true
                LEFT JOIN saas_app.teams t_direct ON t_direct.id = tm.team_id
                LEFT JOIN saas_app.teams t_leader ON t_leader.team_leader_id = vua.user_id
                LEFT JOIN (
                    SELECT DISTINCT ON (wo.assigned_vehicle_id)
                           wo.assigned_vehicle_id, t.id AS team_id, t.name AS team_name
                    FROM saas_app.work_orders wo
                    JOIN saas_app.teams t ON t.id = wo.assigned_team_id
                    WHERE wo.created_at >= CURRENT_DATE - INTERVAL '14 days'
                      AND wo.assigned_vehicle_id IS NOT NULL
                    ORDER BY wo.assigned_vehicle_id, wo.created_at DESC
                ) recent_team ON recent_team.assigned_vehicle_id = v.id
                WHERE v.imei IS NOT NULL
            """)
        ).fetchall()

        if not wos or not vehicles:
            return

        imei_to_veh = {str(v.imei): v for v in vehicles if v.imei}
        ts_from = int(datetime(start_d.year, start_d.month, start_d.day, 0, 0, 0, tzinfo=tz_be).astimezone(timezone.utc).timestamp())
        ts_to = int(time.time())

        resp = httpx.get(
            "https://flespi.io/gw/devices/all/messages",
            headers={"Authorization": f"FlespiToken {flespi_token}", "Accept": "application/json"},
            params={
                "data": json.dumps({
                    "from": ts_from,
                    "to": ts_to,
                    "fields": "ident,timestamp,position.latitude,position.longitude,position.speed",
                })
            },
            timeout=12.0,
        )
        if resp.status_code != 200:
            return

        msgs = resp.json().get("result") or []
        by_ident_day: dict[tuple[str, str], list[tuple[float, float, float, float]]] = {}
        speed_sum = 0.0
        speed_cnt = 0
        team_speed_totals: dict[str, list[float]] = {}  # team_id -> [speed_sum, count]
        team_names: dict[str, str] = {}
        for v in vehicles:
            if v.team_id:
                tid_s = str(v.team_id)
                if tid_s not in team_names:
                    team_names[tid_s] = _clean_driver_name(v.driver_name, v.name or "")
        for m in msgs:
            ident = str(m.get("ident") or "")
            if ident not in imei_to_veh:
                continue
            la = m.get("position.latitude")
            lo = m.get("position.longitude")
            ts_val = m.get("timestamp")
            if la is None or lo is None or ts_val is None:
                continue
            spd_val = float(m.get("position.speed") or 0.0)
            if 5.0 <= spd_val <= 115.0:
                speed_sum += spd_val
                speed_cnt += 1
                v_ref = imei_to_veh[ident]
                if v_ref.team_id and not _is_crane(v_ref):
                    ts_entry = team_speed_totals.setdefault(str(v_ref.team_id), [0.0, 0.0])
                    ts_entry[0] += spd_val
                    ts_entry[1] += 1
            ts_f = float(ts_val)
            day_str = datetime.fromtimestamp(ts_f, tz=timezone.utc).astimezone(tz_be).strftime("%Y-%m-%d")
            by_ident_day.setdefault((ident, day_str), []).append((ts_f, float(la), float(lo), spd_val))

        for pts in by_ident_day.values():
            pts.sort(key=lambda x: x[0])

        team_totals: dict[str, list[float]] = {}  # team_id -> [total_m2, total_hours, count]
        team_pace_totals: dict[str, list[float]] = {}  # team_id -> [actual_min_sum, baseline_min_sum, count]
        veh_totals: dict[str, list[float]] = {}   # vehicle_name_lower -> [total_m2, total_hours, count]
        global_m2 = 0.0
        global_hours = 0.0
        sample_jobs = 0

        for wo in wos:
            sqm = _extract_wo_sqm(wo.volumes, wo.actual_surface_m2)
            if sqm < 15.0:
                continue
            vol_m3 = _extract_wo_volume_m3(wo.volumes, wo.actual_surface_m2)
            baseline_min = max(45.0, _compute_progressive_baseline_minutes(sqm, vol_m3))
            wo_d = wo.start_date or wo.deadline_date
            d_str = str(wo_d)[:10] if wo_d else ""
            if not d_str:
                continue

            best = None
            for ident, v in imei_to_veh.items():
                if _is_crane(v):
                    continue
                pts = by_ident_day.get((ident, d_str))
                if not pts:
                    continue
                first_ts = None
                last_at_ts = None
                departed_ts = None
                in_site = False
                for ts_f, la, lo, spd in pts:
                    d_km = _haversine_km(la, lo, wo.site_latitude, wo.site_longitude)
                    if d_km <= ARRIVAL_RADIUS_KM and spd < ARRIVAL_MAX_SPEED_KMH:
                        if first_ts is None:
                            first_ts = ts_f
                        last_at_ts = ts_f
                        in_site = True
                        departed_ts = None
                    elif in_site and d_km > DEPARTURE_RADIUS_KM:
                        in_site = False
                        departed_ts = ts_f
                if first_ts is not None and departed_ts is not None:
                    dur_min = (departed_ts - first_ts) / 60.0
                    if 20.0 <= dur_min <= 720.0:
                        same_team = _vehicle_matches_wo_team(str(v.id), str(v.team_id) if v.team_id else None, wo)
                        cand = (0 if same_team else 1, -dur_min, v, dur_min)
                        if best is None or cand < best:
                            best = cand

            if best is not None:
                _, _, v_obj, dur_min = best
                hours = dur_min / 60.0
                global_m2 += sqm
                global_hours += hours
                sample_jobs += 1
                v_name_key = _clean_driver_name(v_obj.driver_name, v_obj.name or "").lower()
                if v_name_key:
                    vt = veh_totals.setdefault(v_name_key, [0.0, 0.0, 0.0])
                    vt[0] += sqm
                    vt[1] += hours
                    vt[2] += 1
                t_key = str(v_obj.team_id) if v_obj.team_id else (str(wo.assigned_team_id) if wo.assigned_team_id else "")
                if t_key:
                    tt = team_totals.setdefault(t_key, [0.0, 0.0, 0.0])
                    tt[0] += sqm
                    tt[1] += hours
                    tt[2] += 1
                    tp = team_pace_totals.setdefault(t_key, [0.0, 0.0, 0.0])
                    tp[0] += dur_min
                    tp[1] += baseline_min
                    tp[2] += 1
                    if t_key not in team_names:
                        team_names[t_key] = _clean_driver_name(v_obj.driver_name, v_obj.name or "")

        avg_speed_kmh = round(max(35.0, min(80.0, speed_sum / speed_cnt)), 1) if speed_cnt >= 20 else DEFAULT_TRUCK_SPEED_KMH

        if (sample_jobs > 0 and global_hours > 0) or speed_cnt >= 20:
            global_rate = round(max(15.0, min(85.0, global_m2 / global_hours)), 1) if (sample_jobs > 0 and global_hours > 0) else DEFAULT_SQM_PER_HOUR
            by_team = {
                tid: round(max(12.0, min(95.0, vals[0] / vals[1])), 1)
                for tid, vals in team_totals.items()
                if vals[1] > 0 and vals[2] >= 1
            }
            by_veh = {
                vname: round(max(12.0, min(95.0, vals[0] / vals[1])), 1)
                for vname, vals in veh_totals.items()
                if vals[1] > 0 and vals[2] >= 1
            }
            speed_by_team = {
                tid: round(max(35.0, min(80.0, vals[0] / vals[1])), 1)
                for tid, vals in team_speed_totals.items()
                if vals[1] >= 20
            }
            work_factor_by_team = {
                tid: round(max(0.72, min(1.35, vals[0] / vals[1])), 2)
                for tid, vals in team_pace_totals.items()
                if vals[1] > 0 and vals[2] >= 2
            }
            all_profile_tids = sorted(set(by_team.keys()) | set(speed_by_team.keys()) | set(work_factor_by_team.keys()))
            team_profiles = []
            for tid in all_profile_tids:
                team_profiles.append({
                    "team_id": tid,
                    "team_name": team_names.get(tid, ""),
                    "avg_speed_kmh": speed_by_team.get(tid, avg_speed_kmh),
                    "sqm_per_hour": by_team.get(tid),
                    "work_factor": work_factor_by_team.get(tid, 1.0),
                    "sample_jobs": int(team_totals.get(tid, [0, 0, 0])[2]),
                })
            team_profiles.sort(key=lambda x: (x["team_name"] or "").lower())
            with _productivity_lock:
                _productivity_cache = {
                    "global_sqm_per_hour": global_rate,
                    "avg_truck_speed_kmh": avg_speed_kmh,
                    "speed_samples": speed_cnt,
                    "by_team_id": by_team,
                    "by_vehicle_name": by_veh,
                    "speed_by_team_id": speed_by_team,
                    "work_factor_by_team_id": work_factor_by_team,
                    "team_profiles": team_profiles,
                    "sample_jobs": sample_jobs,
                }
                _productivity_ts = time.time()
    except Exception as exc:
        logger.warning(f"Productivity background refresh skipped: {exc}")
    finally:
        if db is not None:
            try:
                db.close()
            except Exception:
                pass
        with _productivity_lock:
            _productivity_refreshing = False
            if _productivity_ts == 0.0:
                # Backoff 10 min on transient error before retrying
                _productivity_ts = time.time() - _PRODUCTIVITY_TTL_SEC + 600.0


def _maybe_trigger_productivity_refresh():
    global _productivity_refreshing
    now_ts = time.time()
    with _productivity_lock:
        if _productivity_refreshing or (now_ts - _productivity_ts) < _PRODUCTIVITY_TTL_SEC:
            return
        _productivity_refreshing = True
    threading.Thread(target=_refresh_productivity_rates_worker, daemon=True).start()


def get_productivity_snapshot() -> dict:
    _maybe_trigger_productivity_refresh()
    with _productivity_lock:
        return {
            "global_sqm_per_hour": _productivity_cache["global_sqm_per_hour"],
            "avg_truck_speed_kmh": _productivity_cache.get("avg_truck_speed_kmh", DEFAULT_TRUCK_SPEED_KMH),
            "speed_samples": _productivity_cache.get("speed_samples", 0),
            "by_team_id": dict(_productivity_cache["by_team_id"]),
            "by_vehicle_name": dict(_productivity_cache["by_vehicle_name"]),
            "speed_by_team_id": dict(_productivity_cache.get("speed_by_team_id") or {}),
            "work_factor_by_team_id": dict(_productivity_cache.get("work_factor_by_team_id") or {}),
            "team_profiles": list(_productivity_cache.get("team_profiles") or []),
            "sample_jobs": _productivity_cache["sample_jobs"],
        }


def get_today_presence_snapshot() -> dict:
    today_str = _today_be_str()
    now_ts = time.time()
    prod = get_productivity_snapshot()
    with _lock:
        if _state_date != today_str:
            return {"date": today_str, "presence": {}, "productivity": prod}
        merged = {k: dict(v) for k, v in _today_en_route.items()}
        for k, v in _today_presence.items():
            item = dict(v)
            arr_ts = item.get("arrived_ts")
            dep_ts = item.get("departed_ts")
            if arr_ts:
                end_ts = dep_ts if (item.get("state") == "departed" and dep_ts) else now_ts
                item["elapsed_minutes"] = max(1, int(round((end_ts - float(arr_ts)) / 60.0)))
            merged[k] = item
        return {
            "date": _state_date,
            "presence": merged,
            "productivity": prod,
        }


def has_active_en_route() -> bool:
    today_str = _today_be_str()
    with _lock:
        return _state_date == today_str and len(_today_en_route) > 0


def is_presence_stale(max_age_sec: float = 90.0) -> bool:
    today_str = _today_be_str()
    with _lock:
        if _state_date != today_str:
            return True
        return (time.time() - _last_eval_ts) > max_age_sec
