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
# Dedup per-day WhatsApp alerts: (work_order_id, "at_site"|"departed")
_notified_today: set[tuple[str, str]] = set()
_hydrated_date: str = ""
_last_eval_ts: float = 0.0

# Historical team/vehicle productivity cache (m²/hour from last 10 days of Flespi GPS visits)
DEFAULT_SQM_PER_HOUR = 30.0
_PRODUCTIVITY_TTL_SEC = 6 * 3600.0
_productivity_lock = threading.Lock()
_productivity_ts: float = 0.0
_productivity_refreshing: bool = False
_productivity_cache: dict = {
    "global_sqm_per_hour": DEFAULT_SQM_PER_HOUR,
    "by_team_id": {},
    "by_vehicle_name": {},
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
    global _state_date, _today_presence, _today_en_route, _notified_today, _hydrated_date
    if _state_date != today_str:
        _state_date = today_str
        _today_presence = {}
        _today_en_route = {}
        _notified_today = set()
        _hydrated_date = ""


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


def _dispatch_group_whatsapp_async(
    target_id: str,
    event_type: str,
    vehicle_name: str,
    client_name: str,
    site_address: str,
    arrived_at: str,
    departed_at: str,
):
    if os.getenv("WATCHDOG_DISABLE_EXTERNAL", "").lower() in ("1", "true", "yes"):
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
            )
        except Exception as exc:
            logger.warning(f"Async GPS WhatsApp dispatch error: {exc}")

    threading.Thread(target=_run, daemon=True).start()


def _fetch_today_context(db, today_str: str):
    """Load today's active work orders (with GPS coords) and active company vehicles."""
    wos = db.execute(
        sqlt("""
            SELECT id, client_id, client_name, title, site_address,
                   site_latitude, site_longitude, status,
                   assigned_team_id, assigned_vehicle_id
            FROM saas_app.work_orders
            WHERE (CAST(start_date AS TEXT) LIKE :td_prefix OR CAST(deadline_date AS TEXT) LIKE :td_prefix)
              AND status NOT IN ('cancelled', 'pending', 'deleted')
              AND site_latitude IS NOT NULL
              AND site_longitude IS NOT NULL
        """),
        {"td_prefix": f"{today_str}%"},
    ).fetchall()

    vehicles = db.execute(
        sqlt("""
            SELECT v.id, v.imei, v.name, v.type, v.plate_number, v.last_lat, v.last_lng, v.last_speed, v.last_seen_at,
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
                WHERE wo.created_at >= CURRENT_DATE - INTERVAL '7 days'
                  AND wo.assigned_vehicle_id IS NOT NULL
                ORDER BY wo.assigned_vehicle_id, wo.created_at DESC
            ) recent_team ON recent_team.assigned_vehicle_id = v.id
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

                for wo in wos:
                    wo_id = str(wo.id)
                    d_km = _haversine_km(lat, lng, wo.site_latitude, wo.site_longitude)
                    curr = _today_presence.get(wo_id)
                    at_set = active_at_site.setdefault(wo_id, set())

                    if d_km <= ARRIVAL_RADIUS_KM and spd < ARRIVAL_MAX_SPEED_KMH:
                        at_set.add(v_id)
                        same_team = _vehicle_matches_wo_team(v_id, v_team, wo)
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
                            # Prefer a non-crane concrete truck (or matching team truck) as primary vehicle label
                            if (curr.get("is_crane") and not v_is_crane) or (not curr.get("same_team") and same_team and not v_is_crane):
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

        for wo in wos:
            wo_id = str(wo.id)
            curr = _today_presence.get(wo_id)

            # Find all company vehicles currently stopped at this work order (<= 1.0 km & < 15 km/h)
            stopped_here = []
            still_near = False
            for lv in live_vehicles:
                d_km = _haversine_km(lv["lat"], lv["lng"], wo.site_latitude, wo.site_longitude)
                if d_km <= DEPARTURE_RADIUS_KM:
                    # If the primary truck or any previously arrived truck is still within 1.5 km hysteresis
                    if curr and (curr.get("vehicle_id") == lv["id"] or d_km <= ARRIVAL_RADIUS_KM):
                        still_near = True
                if d_km <= ARRIVAL_RADIUS_KM and lv["speed"] < ARRIVAL_MAX_SPEED_KMH:
                    stopped_here.append((d_km, lv))

            if stopped_here:
                # Prefer matching team's truck, then non-crane truck, then closest
                stopped_here.sort(key=lambda item: (
                    0 if _vehicle_matches_wo_team(item[1]["id"], item[1]["team_id"], wo) else 1,
                    1 if item[1]["is_crane"] else 0,
                    item[0],
                ))
                best_d, best_v = stopped_here[0]
                best_same_team = _vehicle_matches_wo_team(best_v["id"], best_v["team_id"], wo)
                if curr is None:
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
                        "updated_ts": now_ts,
                    }
                    if allow_notifications and (wo_id, "at_site") not in _notified_today:
                        _notified_today.add((wo_id, "at_site"))
                        pending_alerts.append((wo, "at_site", best_v["name"], now_hm, ""))
                else:
                    if curr["state"] == "departed":
                        curr["state"] = "at_site"
                        curr["departed_at"] = None
                        curr["departed_ts"] = None
                    if (curr.get("is_crane") and not best_v["is_crane"]) or (not curr.get("same_team") and best_same_team and not best_v["is_crane"]):
                        curr["vehicle_id"] = best_v["id"]
                        curr["vehicle_name"] = best_v["name"]
                        curr["same_team"] = best_same_team
                        curr["is_crane"] = best_v["is_crane"]
                    curr["distance_km"] = round(best_d, 2)
                    curr["updated_ts"] = now_ts
            elif curr is not None and curr["state"] == "at_site" and not still_near:
                # Primary truck (and all company trucks) have left > 1.5 km away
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
                if allow_notifications and (wo_id, "departed") not in _notified_today:
                    _notified_today.add((wo_id, "departed"))
                    pending_alerts.append((wo, "departed", curr.get("vehicle_name") or "", curr.get("arrived_at") or "", now_hm))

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

    # Optional WhatsApp group alerts — ONLY for clients with notify_group_on_gps = TRUE
    if pending_alerts:
        client_ids = {str(wo.client_id) for wo, *_ in pending_alerts if wo.client_id}
        client_prefs = _load_client_notify_settings(db, client_ids)
        default_group_id = os.getenv("WHATSAPP_ADMIN_GROUP_ID", "120363427568793073@g.us")
        for wo, event_type, v_name, arr_hm, dep_hm in pending_alerts:
            cid = str(wo.client_id) if wo.client_id else ""
            enabled, custom_group = client_prefs.get(cid, (False, None))
            if not enabled:
                continue
            target_group = (custom_group or "").strip() or default_group_id
            if not target_group:
                continue
            c_name = wo.client_name if (wo.client_name and wo.client_name != "None") else (wo.title or "Client")
            _dispatch_group_whatsapp_async(
                target_id=target_group,
                event_type=event_type,
                vehicle_name=v_name,
                client_name=c_name,
                site_address=wo.site_address or "",
                arrived_at=arr_hm,
                departed_at=dep_hm,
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
        for m in msgs:
            ident = str(m.get("ident") or "")
            if ident not in imei_to_veh:
                continue
            la = m.get("position.latitude")
            lo = m.get("position.longitude")
            ts_val = m.get("timestamp")
            if la is None or lo is None or ts_val is None:
                continue
            ts_f = float(ts_val)
            day_str = datetime.fromtimestamp(ts_f, tz=timezone.utc).astimezone(tz_be).strftime("%Y-%m-%d")
            by_ident_day.setdefault((ident, day_str), []).append((ts_f, float(la), float(lo), float(m.get("position.speed") or 0.0)))

        for pts in by_ident_day.values():
            pts.sort(key=lambda x: x[0])

        team_totals: dict[str, list[float]] = {}  # team_id -> [total_m2, total_hours, count]
        veh_totals: dict[str, list[float]] = {}   # vehicle_name_lower -> [total_m2, total_hours, count]
        global_m2 = 0.0
        global_hours = 0.0
        sample_jobs = 0

        for wo in wos:
            sqm = _extract_wo_sqm(wo.volumes, wo.actual_surface_m2)
            if sqm < 15.0:
                continue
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

        if sample_jobs > 0 and global_hours > 0:
            global_rate = round(max(15.0, min(85.0, global_m2 / global_hours)), 1)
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
            with _productivity_lock:
                _productivity_cache = {
                    "global_sqm_per_hour": global_rate,
                    "by_team_id": by_team,
                    "by_vehicle_name": by_veh,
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
            "by_team_id": dict(_productivity_cache["by_team_id"]),
            "by_vehicle_name": dict(_productivity_cache["by_vehicle_name"]),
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


def is_presence_stale(max_age_sec: float = 90.0) -> bool:
    today_str = _today_be_str()
    with _lock:
        if _state_date != today_str:
            return True
        return (time.time() - _last_eval_ts) > max_age_sec
