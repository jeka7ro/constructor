"""
Admin Reports: Preview & Excel export for timesheets
Works with actual schema: Timesheet → TimesheetSegment → ConstructionSite
"""
from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from datetime import datetime, date
from app.timezone import get_local_now, get_local_today
from typing import Optional
import io

from app.database import get_db
from app.models import (
    Timesheet, User, ConstructionSite, TimesheetSegment,
    TimesheetLine, Activity, Role, GeofencePause, Admin
)
from app.api.admin_auth import get_current_admin

router = APIRouter()


def _build_report_data(db: Session, date_from=None, date_to=None, employee_id=None, site_id=None):
    """Build report data — optimized: bulk queries, no N+1"""
    from sqlalchemy import and_

    # ── 1. Fetch matching timesheets ──────────────────────────────────────
    query = db.query(Timesheet).filter(Timesheet.owner_type == "USER")
    if date_from:
        query = query.filter(Timesheet.date >= datetime.strptime(date_from, "%Y-%m-%d").date())
    if date_to:
        query = query.filter(Timesheet.date <= datetime.strptime(date_to, "%Y-%m-%d").date())
    if employee_id:
        query = query.filter(Timesheet.owner_user_id == employee_id)

    timesheets = query.order_by(Timesheet.date.desc()).all()
    if not timesheets:
        return []

    ts_ids = [ts.id for ts in timesheets]
    user_ids = list({ts.owner_user_id for ts in timesheets})

    # ── 2. Bulk-load all related data ────────────────────────────────────
    # Users + roles
    users_list = db.query(User).filter(User.id.in_(user_ids)).all()
    user_map = {u.id: u for u in users_list}

    role_ids = list({u.role_id for u in users_list if u.role_id})
    roles_list = db.query(Role).filter(Role.id.in_(role_ids)).all()
    role_map = {r.id: r for r in roles_list}

    # Segments (all at once)
    segments_list = db.query(TimesheetSegment).filter(
        TimesheetSegment.timesheet_id.in_(ts_ids)
    ).order_by(TimesheetSegment.check_in_time.asc()).all()
    seg_by_ts = {}
    for seg in segments_list:
        seg_by_ts.setdefault(seg.timesheet_id, []).append(seg)

    # Sites
    site_ids = list({seg.site_id for seg in segments_list if seg.site_id})
    sites_list = db.query(ConstructionSite).filter(ConstructionSite.id.in_(site_ids)).all()
    site_map = {s.id: s for s in sites_list}

    # Geofence pauses
    seg_ids = [seg.id for seg in segments_list]
    pauses_list = db.query(GeofencePause).filter(GeofencePause.segment_id.in_(seg_ids)).all() if seg_ids else []
    pauses_by_seg = {}
    for gp in pauses_list:
        pauses_by_seg.setdefault(gp.segment_id, []).append(gp)

    # Timesheet lines + activities
    lines_list = db.query(TimesheetLine).filter(TimesheetLine.timesheet_id.in_(ts_ids)).all()
    act_ids = list({tl.activity_id for tl in lines_list if tl.activity_id})
    acts_list = db.query(Activity).filter(Activity.id.in_(act_ids)).all() if act_ids else []
    act_map = {a.id: a for a in acts_list}
    lines_by_ts = {}
    for tl in lines_list:
        lines_by_ts.setdefault(tl.timesheet_id, []).append(tl)

    # ── 3. Build results in memory ────────────────────────────────────────
    now = get_local_now()
    results = []

    for ts in timesheets:
        user = user_map.get(ts.owner_user_id)
        if not user:
            continue

        segments = seg_by_ts.get(ts.id, [])
        if not segments:
            continue

        first_seg = segments[0]
        last_seg = segments[-1]

        # Site filter
        if site_id and first_seg.site_id != site_id:
            continue

        seg_site = site_map.get(first_seg.site_id)
        role = role_map.get(user.role_id)

        # Calculate hours
        total_worked = 0.0
        total_break = 0.0
        for seg in segments:
            end_time = seg.check_out_time or now
            seg_hours = (end_time - seg.check_in_time).total_seconds() / 3600
            seg_break = 0.0
            if seg.break_start_time:
                break_end = seg.break_end_time or now
                seg_break = (break_end - seg.break_start_time).total_seconds() / 3600

            geo_pauses = pauses_by_seg.get(seg.id, [])
            geo_secs = sum(((gp.pause_end or now) - gp.pause_start).total_seconds() for gp in geo_pauses)
            total_worked += max(0, seg_hours - seg_break - geo_secs / 3600)
            total_break += seg_break

        # Activities
        tlines = lines_by_ts.get(ts.id, [])
        activities = []
        for tl in tlines:
            act = act_map.get(tl.activity_id)
            if act:
                activities.append(f"{act.name}: {tl.quantity_numeric or 0} {tl.unit_type or ''}")

        results.append({
            "id": str(ts.id),
            "date": ts.date.isoformat() if ts.date else None,
            "employee_id": str(user.id),
            "employee_name": user.full_name,
            "employee_code": user.employee_code,
            "role": role.name if role else "—",
            "site_name": seg_site.name if seg_site else "Necunoscut",
            "check_in": first_seg.check_in_time.strftime("%H:%M") if first_seg.check_in_time else None,
            "check_out": last_seg.check_out_time.strftime("%H:%M") if last_seg.check_out_time else "—",
            "break_minutes": round(total_break * 60, 0),
            "hours_worked": round(total_worked, 2),
            "activities": "; ".join(activities) if activities else "—"
        })

    return results


@router.get("/timesheets/preview")
async def preview_timesheets(
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    employee_id: Optional[str] = Query(None),
    site_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    admin: Admin = Depends(get_current_admin)
):
    """Preview timesheet data"""
    results = _build_report_data(db, date_from, date_to, employee_id, site_id)
    total_hours = sum(r["hours_worked"] for r in results)

    return {
        "timesheets": results,
        "total": len(results),
        "total_hours": round(total_hours, 2)
    }


@router.get("/timesheets/excel")
async def export_timesheets_excel(
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    employee_id: Optional[str] = Query(None),
    site_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    admin: Admin = Depends(get_current_admin)
):
    """Export timesheets to Excel"""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.utils import get_column_letter

    results = _build_report_data(db, date_from, date_to, employee_id, site_id)

    wb = Workbook()
    ws = wb.active
    ws.title = "Pontaje"

    # Styles
    header_font = Font(bold=True, color="FFFFFF", size=11)
    header_fill = PatternFill(start_color="0f172a", end_color="1e3a5f", fill_type="solid")
    header_align = Alignment(horizontal="center", vertical="center")
    border = Border(
        left=Side(style='thin'), right=Side(style='thin'),
        top=Side(style='thin'), bottom=Side(style='thin')
    )

    headers = ["Data", "Angajat", "Cod", "Rol", "Șantier", "Intrare", "Ieșire", "Pauză (min)", "Ore Lucrate", "Activități"]

    for col, h in enumerate(headers, 1):
        cell = ws.cell(row=1, column=col, value=h)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = header_align
        cell.border = border

    total_hours = 0
    for row_idx, r in enumerate(results, 2):
        total_hours += r["hours_worked"]
        row_data = [
            r["date"], r["employee_name"], r["employee_code"], r["role"],
            r["site_name"], r["check_in"], r["check_out"],
            int(r["break_minutes"]), r["hours_worked"], r["activities"]
        ]
        for col, val in enumerate(row_data, 1):
            cell = ws.cell(row=row_idx, column=col, value=val)
            cell.border = border

    # Total row
    if results:
        tr = len(results) + 2
        ws.cell(row=tr, column=1, value="TOTAL").font = Font(bold=True)
        ws.cell(row=tr, column=9, value=round(total_hours, 2)).font = Font(bold=True)
        for col in range(1, 11):
            ws.cell(row=tr, column=col).border = border
            ws.cell(row=tr, column=col).fill = PatternFill(start_color="E7E6E6", fill_type="solid")

    # Column widths
    widths = {1: 12, 2: 22, 3: 12, 4: 15, 5: 25, 6: 8, 7: 8, 8: 10, 9: 10, 10: 40}
    for col, w in widths.items():
        ws.column_dimensions[get_column_letter(col)].width = w

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    filename = f"pontaje_{date_from or 'all'}_{date_to or 'all'}.xlsx"
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )


# ─────────────────────────────────────────────────────────────────────────────
# GPS SITE DURATION, AVERAGE HOURS ON SITE & REAL GPS KM vs ESTIMATED QUOTE KM
# ─────────────────────────────────────────────────────────────────────────────
_GPS_REPORT_CACHE: dict[tuple[str, str, str], tuple[float, dict]] = {}
_GPS_REPORT_CACHE_TTL = 300.0  # 5 minutes in-memory cache


def _fmt_duration(minutes: Optional[int]) -> str:
    if minutes is None or minutes < 0:
        return "—"
    h, m = divmod(int(minutes), 60)
    if h > 0 and m > 0:
        return f"{h}h {m:02d}m"
    if h > 0:
        return f"{h}h"
    return f"{m}m"


@router.get("/gps-site-metrics")
def get_gps_site_metrics_report(
    date_from: Optional[str] = Query(None, description="YYYY-MM-DD"),
    date_to: Optional[str] = Query(None, description="YYYY-MM-DD"),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """
    Computes real on-site duration (arrival -> departure from Flespi GPS),
    average hours per site, m²/hour productivity, and real GPS km vs estimated
    quote km per truck across the selected date window (up to Flespi's 14-day retention).
    100% read-only, 5-minute in-memory cached.
    """
    import json
    import os
    import time
    from collections import defaultdict
    from datetime import timedelta, timezone
    import httpx
    from sqlalchemy import text as sqlt
    from app.services.gps_site_presence import (
        ARRIVAL_RADIUS_KM,
        ARRIVAL_MAX_SPEED_KMH,
        DEPARTURE_RADIUS_KM,
        _belgium_now,
        _haversine_km,
        _clean_driver_name,
        _is_crane,
        _vehicle_matches_wo_team,
    )

    try:
        from zoneinfo import ZoneInfo
        be_tz = ZoneInfo("Europe/Brussels")
    except Exception:
        be_tz = timezone(timedelta(hours=1))

    be_now = _belgium_now()
    today_date = be_now.date()

    try:
        req_to = datetime.strptime(date_to, "%Y-%m-%d").date() if date_to else today_date
    except Exception:
        req_to = today_date
    if req_to > today_date:
        req_to = today_date

    try:
        req_from = datetime.strptime(date_from, "%Y-%m-%d").date() if date_from else (req_to - timedelta(days=6))
    except Exception:
        req_from = req_to - timedelta(days=6)
    if req_from > req_to:
        req_from = req_to

    # Flespi Pilot retains 14 days of messages (messages_ttl = 1209600s)
    min_flespi_date = today_date - timedelta(days=13)
    clamped = False
    eff_from = req_from
    if eff_from < min_flespi_date:
        eff_from = min_flespi_date
        clamped = True
    if eff_from > req_to:
        eff_from = req_to

    eff_from_str = eff_from.isoformat()
    eff_to_str = req_to.isoformat()
    org_id = str(current_admin.organization_id or "")
    cache_key = (org_id, eff_from_str, eff_to_str)
    now_ts = time.time()
    cached = _GPS_REPORT_CACHE.get(cache_key)
    if cached and cached[0] > now_ts:
        return cached[1]

    # 1. Load work orders in [eff_from, eff_to]
    wo_rows = db.execute(
        sqlt("""
            SELECT id, quote_number, client_name, title, site_address,
                   site_latitude, site_longitude, status,
                   start_date, deadline_date, assigned_team_id, assigned_vehicle_id,
                   volumes, prices, actual_surface_m2,
                   route_distance_km, route_segments
            FROM saas_app.work_orders
            WHERE organization_id = :oid
              AND status NOT IN ('cancelled', 'pending', 'deleted')
              AND (
                  (CAST(start_date AS TEXT) >= :d_from AND CAST(start_date AS TEXT) <= :d_to_end)
                  OR (start_date IS NULL AND CAST(deadline_date AS TEXT) >= :d_from AND CAST(deadline_date AS TEXT) <= :d_to_end)
              )
            ORDER BY COALESCE(start_date, deadline_date) DESC
        """),
        {"oid": org_id, "d_from": eff_from_str, "d_to_end": eff_to_str + "T23:59:59"},
    ).fetchall()

    # 2. Load company vehicles
    veh_rows = db.execute(
        sqlt("""
            SELECT v.id, v.imei, v.name, v.type, v.plate_number,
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
                WHERE wo.created_at >= CURRENT_DATE - INTERVAL '30 days'
                  AND wo.assigned_vehicle_id IS NOT NULL
                ORDER BY wo.assigned_vehicle_id, wo.created_at DESC
            ) recent_team ON recent_team.assigned_vehicle_id = v.id
            WHERE v.imei IS NOT NULL
        """)
    ).fetchall()

    imei_to_v = {str(v.imei): v for v in veh_rows if v.imei}

    # 3. Fetch Flespi GPS history for [eff_from 00:00 BE, eff_to 23:59:59 BE]
    dt_from = datetime(eff_from.year, eff_from.month, eff_from.day, 0, 0, 0, tzinfo=be_tz)
    dt_to = datetime(req_to.year, req_to.month, req_to.day, 23, 59, 59, tzinfo=be_tz)
    ts_from = int(dt_from.astimezone(timezone.utc).timestamp())
    ts_to = min(int(time.time()), int(dt_to.astimezone(timezone.utc).timestamp()))

    flespi_msgs = []
    flespi_token = os.getenv("FLESPI_TOKEN", "").strip()
    if flespi_token and imei_to_v and ts_from < ts_to:
        try:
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
            if resp.status_code == 200:
                flespi_msgs = resp.json().get("result") or []
        except Exception:
            flespi_msgs = []

    # Group Flespi messages by (date_be_str, imei) and compute real GPS km per vehicle
    msgs_by_day_imei = defaultdict(list)
    real_km_by_vid = defaultdict(float)
    last_pos_by_imei = {}

    flespi_msgs.sort(key=lambda m: float(m.get("timestamp") or 0))
    for m in flespi_msgs:
        ident = str(m.get("ident") or "")
        v = imei_to_v.get(ident)
        if not v:
            continue
        lat = m.get("position.latitude")
        lng = m.get("position.longitude")
        ts_val = m.get("timestamp")
        if lat is None or lng is None or not ts_val:
            continue
        la, lo = float(lat), float(lng)
        spd = float(m.get("position.speed") or 0.0)
        ts_f = float(ts_val)

        # Real GPS distance accumulation (ignore < 15m jitter and > 20km GPS jump artifacts)
        prev = last_pos_by_imei.get(ident)
        if prev is not None:
            d_step = _haversine_km(prev[0], prev[1], la, lo)
            if 0.015 <= d_step <= 20.0:
                real_km_by_vid[str(v.id)] += d_step
        last_pos_by_imei[ident] = (la, lo)

        day_s = datetime.fromtimestamp(ts_f, tz=timezone.utc).astimezone(be_tz).strftime("%Y-%m-%d")
        msgs_by_day_imei[(day_s, ident)].append((ts_f, la, lo, spd))

    # Helper to extract estimated round-trip km and total m² from work order
    def _wo_metrics(wo):
        sqm = 0.0
        try:
            vols = wo.volumes if isinstance(wo.volumes, list) else []
            for item in vols:
                if isinstance(item, dict):
                    sqm += float(item.get("actual_quantity") or item.get("quantity") or 0)
        except Exception:
            pass
        if sqm <= 0:
            sqm = float(getattr(wo, "actual_surface_m2", None) or 0)

        est_km = float(getattr(wo, "route_distance_km", None) or 0)
        if est_km <= 0 and isinstance(wo.prices, dict) and wo.prices.get("distance_km"):
            try:
                est_km = float(wo.prices["distance_km"]) * 2.0
            except Exception:
                pass
        if est_km <= 0 and isinstance(getattr(wo, "route_segments", None), list) and wo.route_segments:
            try:
                est_km = sum(float(seg.get("km") or 0) for seg in wo.route_segments if isinstance(seg, dict)) * 2.0
            except Exception:
                pass
        return round(sqm, 1), round(est_km, 1)

    # 4. Evaluate real on-site arrival/departure & duration for every work order in window
    today_be_str = today_date.isoformat()
    orders_report = []
    veh_stats = {}
    for v in veh_rows:
        vid = str(v.id)
        veh_stats[vid] = {
            "vehicle_id": vid,
            "vehicle_name": _clean_driver_name(v.driver_name, v.name or ""),
            "plate_number": v.plate_number if (v.plate_number and v.plate_number != "NN") else "",
            "is_crane": _is_crane(v),
            "real_gps_km": round(real_km_by_vid.get(vid, 0.0), 1),
            "estimated_orders_km": 0.0,
            "jobs_count": 0,
            "total_site_minutes": 0,
        }

    for wo in wo_rows:
        d_str = str(wo.start_date or wo.deadline_date or "").split(" ")[0].split("T")[0]
        if not d_str or d_str < eff_from_str or d_str > eff_to_str:
            continue

        sqm, est_km = _wo_metrics(wo)
        c_name = wo.client_name if (wo.client_name and wo.client_name != "None") else (wo.title or "—")

        best_visit = None
        if wo.site_latitude is not None and wo.site_longitude is not None:
            # Evaluate each company vehicle that drove on day d_str
            candidates = []
            for v in veh_rows:
                ident = str(v.imei or "")
                pts = msgs_by_day_imei.get((d_str, ident), [])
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

                if first_ts is not None:
                    end_ts = departed_ts or last_at_ts or first_ts
                    # If still on site right now today, measure up to current time
                    still_live = (d_str == today_be_str and in_site and departed_ts is None)
                    if still_live:
                        end_ts = max(end_ts, time.time())
                    dur_min = max(1, int(round((end_ts - first_ts) / 60.0)))
                    same_team = _vehicle_matches_wo_team(str(v.id), str(v.team_id) if v.team_id else None, wo)
                    candidates.append({
                        "vehicle_id": str(v.id),
                        "vehicle_name": _clean_driver_name(v.driver_name, v.name or ""),
                        "is_crane": _is_crane(v),
                        "same_team": same_team,
                        "first_ts": first_ts,
                        "end_ts": end_ts,
                        "still_live": still_live,
                        "duration_minutes": dur_min,
                    })

            if candidates:
                # Prefer concrete truck (non-crane), then matching team, then longest stay
                candidates.sort(key=lambda c: (1 if c["is_crane"] else 0, 0 if c["same_team"] else 1, -c["duration_minutes"]))
                best_visit = candidates[0]

        if best_visit:
            arr_hm = datetime.fromtimestamp(best_visit["first_ts"], tz=timezone.utc).astimezone(be_tz).strftime("%H:%M")
            dep_hm = "LIVE" if best_visit["still_live"] else datetime.fromtimestamp(best_visit["end_ts"], tz=timezone.utc).astimezone(be_tz).strftime("%H:%M")
            dur_min = best_visit["duration_minutes"]
            sqm_per_h = round(sqm / (dur_min / 60.0), 1) if (sqm > 0 and dur_min >= 10) else None
            vs = veh_stats.get(best_visit["vehicle_id"])
            if vs is not None:
                vs["jobs_count"] += 1
                vs["total_site_minutes"] += dur_min
                vs["estimated_orders_km"] = round(vs["estimated_orders_km"] + est_km, 1)
            orders_report.append({
                "id": str(wo.id),
                "date": d_str,
                "quote_number": wo.quote_number or str(wo.id)[:8].upper(),
                "client_name": c_name,
                "site_address": wo.site_address or "",
                "vehicle_name": best_visit["vehicle_name"],
                "same_team": best_visit["same_team"],
                "arrived_at": arr_hm,
                "departed_at": dep_hm,
                "still_live": best_visit["still_live"],
                "duration_minutes": dur_min,
                "duration_label": _fmt_duration(dur_min),
                "surface_m2": sqm,
                "sqm_per_hour": sqm_per_h,
                "estimated_km": est_km,
                "status": wo.status,
                "gps_verified": True,
            })
        else:
            orders_report.append({
                "id": str(wo.id),
                "date": d_str,
                "quote_number": wo.quote_number or str(wo.id)[:8].upper(),
                "client_name": c_name,
                "site_address": wo.site_address or "",
                "vehicle_name": "—",
                "same_team": True,
                "arrived_at": "—",
                "departed_at": "—",
                "still_live": False,
                "duration_minutes": None,
                "duration_label": "—",
                "surface_m2": sqm,
                "sqm_per_hour": None,
                "estimated_km": est_km,
                "status": wo.status,
                "gps_verified": False,
            })

    # 5. Finalize vehicle comparison rows & global KPIs
    vehicles_report = []
    for vs in veh_stats.values():
        avg_min = int(round(vs["total_site_minutes"] / vs["jobs_count"])) if vs["jobs_count"] > 0 else None
        diff_km = round(vs["real_gps_km"] - vs["estimated_orders_km"], 1)
        vehicles_report.append({
            **vs,
            "diff_km": diff_km,
            "avg_site_minutes": avg_min,
            "avg_site_label": _fmt_duration(avg_min),
            "total_site_label": _fmt_duration(vs["total_site_minutes"]) if vs["total_site_minutes"] > 0 else "—",
        })
    vehicles_report.sort(key=lambda x: (-x["real_gps_km"], x["vehicle_name"]))

    verified_rows = [r for r in orders_report if r["gps_verified"] and r["duration_minutes"] is not None]
    avg_site_min = int(round(sum(r["duration_minutes"] for r in verified_rows) / len(verified_rows))) if verified_rows else None
    prod_rows = [r for r in verified_rows if r["sqm_per_hour"] is not None]
    avg_sqm_h = round(sum(r["sqm_per_hour"] for r in prod_rows) / len(prod_rows), 1) if prod_rows else None

    total_real_km = round(sum(v["real_gps_km"] for v in vehicles_report if not v["is_crane"]), 1)
    total_real_km_all = round(sum(v["real_gps_km"] for v in vehicles_report), 1)
    total_est_km = round(sum(r["estimated_km"] for r in orders_report), 1)

    payload = {
        "effective_from": eff_from_str,
        "effective_to": eff_to_str,
        "clamped_to_flespi_retention": clamped,
        "summary": {
            "verified_jobs_count": len(verified_rows),
            "total_orders_count": len(orders_report),
            "avg_site_minutes": avg_site_min,
            "avg_site_label": _fmt_duration(avg_site_min),
            "avg_sqm_per_hour": avg_sqm_h,
            "total_real_km_trucks": total_real_km,
            "total_real_km_all": total_real_km_all,
            "total_estimated_km": total_est_km,
            "diff_km_trucks": round(total_real_km - total_est_km, 1),
        },
        "orders": orders_report,
        "vehicles": vehicles_report,
    }

    if len(_GPS_REPORT_CACHE) > 40:
        _GPS_REPORT_CACHE.clear()
    _GPS_REPORT_CACHE[cache_key] = (now_ts + _GPS_REPORT_CACHE_TTL, payload)
    return payload
