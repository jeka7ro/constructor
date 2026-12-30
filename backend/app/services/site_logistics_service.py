"""
Site Logistics & Field Intelligence Service (Davide Chape)
========================================================
Connects WhatsApp Team Groups + Flespi GPS + Bremat Vision OCR + Truck Sand Capacity:
  1. Estimate #1 (from Quote / Planning): est1_surface_m2, est1_thickness_cm, est1_sand_tons
  2. Estimate #2 (Morning on-site measurement from team WhatsApp group or admin input):
     recalculates real sand needed (order + cumulative daily load for that truck) and
     triggers GRUE SUPPLEMENT alert when required sand exceeds truck sand_capacity_tons.
  3. End-of-job report (Exact final surface/thickness + Bremat screen photo):
     attaches photo, runs existing vision_ocr.extract_machine_screen_data(), populates
     actual_surface_m2 / actual_thickness_cm, and cross-checks reported m³ vs Bremat m³.
"""

from datetime import datetime
import logging
import math
import os
import re
import uuid
from typing import Optional

import httpx
from sqlalchemy import text as sqlt
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.models import Team, TeamMember, Vehicle, WorkOrder, WorkOrderPhoto
from app.timezone import get_local_now, get_local_today

logger = logging.getLogger("site_logistics")

DEFAULT_TRUCK_SAND_CAPACITY_TONS = 18.0
SAND_KG_PER_M2_CM = 16.0  # 1,600 kg/m³ (standard Davide Chape formula across platform)


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def _is_chape_volume(vol: dict) -> bool:
    if not isinstance(vol, dict):
        return False
    lbl = str(vol.get("label") or vol.get("type") or "").lower()
    if "isolation" in lbl or "pur" in lbl or "eps" in lbl:
        return False
    return True


def compute_quote_chape_estimate(wo: WorkOrder) -> dict:
    """Computes Estimate #1 (from Quote volumes) strictly for Chape (excludes PUR/EPS)."""
    total_surface = 0.0
    weighted_thick_sum = 0.0
    total_sand_kg = 0.0

    for v in (wo.volumes or []):
        if not _is_chape_volume(v):
            continue
        try:
            surf = float(v.get("quantity") or 0)
            thick = float(v.get("thickness") or 0)
        except (ValueError, TypeError):
            continue
        if surf > 0:
            eff_thick = thick if thick > 0 else 6.0
            total_surface += surf
            weighted_thick_sum += surf * eff_thick
            total_sand_kg += surf * eff_thick * SAND_KG_PER_M2_CM

    avg_thick = round(weighted_thick_sum / total_surface, 2) if total_surface > 0 else 0.0
    return {
        "surface_m2": round(total_surface, 2),
        "thickness_cm": avg_thick,
        "sand_kg": round(total_sand_kg, 1),
        "sand_tons": round(total_sand_kg / 1000.0, 2),
        "volume_m3": round((total_surface * avg_thick) / 100.0, 2) if total_surface > 0 else 0.0,
    }


def parse_field_measurement(text: Optional[str], fallback_thickness_cm: Optional[float] = None) -> Optional[dict]:
    """
    Parses natural field messages from team leaders (RO / FR / NL / EN):
      - "145 m2 7.5 cm", "145mp x 8cm", "145 x 7,5", "145 m² / 8 cm"
      - Multi-zone: "80x7 + 65x8" -> surface=145, avg_thick=7.45
      - Surface only: "160 m2" (uses fallback_thickness_cm if available)
    Ignores dates (30.12.2026), times (07:30), phone numbers, and plain chat text.
    """
    if not text or not isinstance(text, str):
        return None
    cleaned = text.strip()
    if len(cleaned) < 2:
        return None

    # Strip dates (DD.MM.YYYY / DD/MM/YYYY / YYYY-MM-DD), times (HH:MM), and phone numbers
    work = re.sub(r"\b\d{4}-\d{1,2}-\d{1,2}\b", " ", cleaned)
    work = re.sub(r"\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b", " ", work)
    work = re.sub(r"\b\d{1,2}:\d{2}\b", " ", work)
    work = re.sub(r"\+?\d{8,15}", " ", work)
    work = work.replace(",", ".")

    zones = []
    # Pattern 1: Explicit pairs like "145 m2 x 7.5 cm", "145x8", "145 mp / 7.5 cm", "145 m² 8cm"
    pair_re = re.compile(
        r"(?P<s>\d+(?:\.\d+)?)\s*(?:m2|m²|mp|sqm)?\s*(?:x|×|\*|/|cu|de|la|\s)\s*(?P<t>\d+(?:\.\d+)?)\s*(?:cm)\b",
        re.IGNORECASE,
    )
    for m in pair_re.finditer(work):
        s_val = float(m.group("s"))
        t_val = float(m.group("t"))
        if 5.0 <= s_val <= 5000.0 and 1.0 <= t_val <= 35.0:
            zones.append((s_val, t_val))

    # Pattern 2: Compact "145x7.5", "80 x 7", or "140 / 6" without unit suffix
    if not zones:
        compact_re = re.compile(
            r"\b(?P<s>\d+(?:\.\d+)?)\s*(?:m2|m²|mp)?\s*(?P<sep>[x×\*/])\s*(?P<t>\d+(?:\.\d+)?)\b",
            re.IGNORECASE,
        )
        for m in compact_re.finditer(work):
            s_val = float(m.group("s"))
            t_val = float(m.group("t"))
            sep = m.group("sep")
            # Avoid false positives on short day/month dates like "12/05" when separator is "/"
            min_s = 32.0 if sep == "/" else 5.0
            if min_s <= s_val <= 5000.0 and 1.0 <= t_val <= 35.0:
                zones.append((s_val, t_val))

    # Pattern 3: Explicit keywords ("suprafata 150 ... grosime 8.5" / "surface 150 epaisseur 8")
    if not zones:
        s_kw = re.search(r"(?:suprafa[tț]a|surface|opp\w*)\s*[:=]?\s*(\d+(?:\.\d+)?)", work, re.IGNORECASE)
        t_kw = re.search(r"(?:grosim\w*|[eé]paisseur|dikte|thick\w*|cm)\s*[:=]?\s*(\d+(?:\.\d+)?)", work, re.IGNORECASE)
        if not t_kw:
            t_kw = re.search(r"\b(\d+(?:\.\d+)?)\s*cm\b", work, re.IGNORECASE)
        if s_kw:
            s_val = float(s_kw.group(1))
            t_val = float(t_kw.group(1)) if t_kw else (float(fallback_thickness_cm) if fallback_thickness_cm else 0.0)
            if 5.0 <= s_val <= 5000.0:
                zones.append((s_val, t_val if 1.0 <= t_val <= 35.0 else (float(fallback_thickness_cm or 6.0))))

    # Pattern 4: Surface with unit ("160 m2" / "160m²" / "160 mp") + optional standalone "8 cm"
    if not zones:
        s_unit = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:m2|m²|mp|sqm)\b", work, re.IGNORECASE)
        if s_unit:
            s_val = float(s_unit.group(1))
            t_unit = re.search(r"\b(\d+(?:\.\d+)?)\s*cm\b", work, re.IGNORECASE)
            t_val = float(t_unit.group(1)) if t_unit else float(fallback_thickness_cm or 0.0)
            if 5.0 <= s_val <= 5000.0:
                zones.append((s_val, t_val if 1.0 <= t_val <= 35.0 else float(fallback_thickness_cm or 6.0)))

    if not zones:
        return None

    total_surface = sum(z[0] for z in zones)
    weighted_thick = sum(z[0] * z[1] for z in zones) / total_surface if total_surface > 0 else 0.0
    total_sand_kg = sum(z[0] * z[1] * SAND_KG_PER_M2_CM for z in zones)

    # Extract optional partial/full Metalic (mesh_m2) & Plastic (foil_m2) from team field messages
    # Examples: "+ 70 plasa + 36 folie", "metalic 80m2", "60m2 treillis", "+ plasa + folie"
    def _extract_option_m2(text_clean: str, kw_pattern: str, cap_surface: float) -> Optional[float]:
        # Number BEFORE keyword: "70 m2 plasa", "70 plasa", "60m2 treillis"
        m_before = re.search(
            rf"(?:^|[+,\s/;])(\d+(?:\.\d+)?)\s*(?:m2|m²|mp)?\s*(?:de\s+)?(?:{kw_pattern})\b",
            text_clean,
            re.IGNORECASE,
        )
        if m_before:
            val = float(m_before.group(1))
            if 1.0 <= val <= max(cap_surface * 1.15, 5000.0):
                return round(min(val, cap_surface), 2) if cap_surface > 0 else round(val, 2)
        # Keyword BEFORE number: "plasa 70", "metalic: 80 m2", "treillis = 120"
        m_after = re.search(
            rf"\b(?:{kw_pattern})\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:m2|m²|mp)?\b",
            text_clean,
            re.IGNORECASE,
        )
        if m_after:
            val = float(m_after.group(1))
            if 1.0 <= val <= max(cap_surface * 1.15, 5000.0):
                return round(min(val, cap_surface), 2) if cap_surface > 0 else round(val, 2)
        # Bare keyword (not negated with "fara"/"sans"/"geen"/"no"): applies to full surface
        m_bare = re.search(
            rf"(?<!fara\s)(?<!fără\s)(?<!sans\s)(?<!geen\s)(?<!no\s)\b(?:{kw_pattern})\b",
            text_clean,
            re.IGNORECASE,
        )
        if m_bare and not re.search(rf"\b(?:fara|fără|sans|geen|no|nu)\s+(?:{kw_pattern})\b", text_clean, re.IGNORECASE):
            return round(cap_surface, 2)
        return None

    mesh_kw = r"plas[aă]|metalic[aă]?|m[eé]tallique|treillis|armature|paillasse|mesh|netten"
    foil_kw = r"foli[eă]|plastic|plastique|film\s*plastique|film|polyane|pe\s*folie"
    mesh_m2 = _extract_option_m2(work, mesh_kw, total_surface)
    foil_m2 = _extract_option_m2(work, foil_kw, total_surface)

    res = {
        "surface_m2": round(total_surface, 2),
        "thickness_cm": round(weighted_thick, 2),
        "sand_kg": round(total_sand_kg, 1),
        "sand_tons": round(total_sand_kg / 1000.0, 2),
        "volume_m3": round((total_surface * weighted_thick) / 100.0, 2),
        "zones_count": len(zones),
    }
    if mesh_m2 is not None:
        res["mesh_m2"] = mesh_m2
    if foil_m2 is not None:
        res["foil_m2"] = foil_m2
    return res


def resolve_team_vehicle(db: Session, team: Optional[Team], wo: Optional[WorkOrder] = None) -> Optional[Vehicle]:
    """Resolves the primary truck for a team (default_vehicle_id -> wo.assigned_vehicle_id -> user assignments)."""
    if team and getattr(team, "default_vehicle_id", None):
        v = db.query(Vehicle).filter(Vehicle.id == team.default_vehicle_id).first()
        if v:
            return v

    if wo and getattr(wo, "assigned_vehicle_id", None):
        v = db.query(Vehicle).filter(Vehicle.id == wo.assigned_vehicle_id).first()
        if v:
            return v

    if team:
        try:
            row = db.execute(sqlt("""
                SELECT v.id
                FROM saas_app.teams t
                LEFT JOIN saas_app.team_members tm ON tm.team_id = t.id AND tm.is_active = true
                LEFT JOIN saas_app.vehicle_user_assignments vua
                       ON (vua.user_id = tm.user_id OR vua.user_id = t.team_leader_id) AND vua.is_active = true
                LEFT JOIN saas_app.vehicles v ON v.id = vua.vehicle_id
                WHERE t.id = :tid AND v.id IS NOT NULL
                LIMIT 1
            """), {"tid": team.id}).fetchone()
            if row and row.id:
                return db.query(Vehicle).filter(Vehicle.id == str(row.id)).first()
        except Exception as e:
            logger.debug(f"resolve_team_vehicle fallback query error: {e}")
    return None


def find_recommended_grue(db: Session, org_id: str, site_lat: Optional[float], site_lng: Optional[float]) -> Optional[dict]:
    """Finds available Grue teams (e.g. Grue Alexei, Grue Ionel) ordered by live GPS proximity to the site."""
    grue_teams = db.query(Team).filter(
        Team.organization_id == org_id,
        Team.is_active == True,
    ).all()
    grue_teams = [t for t in grue_teams if "grue" in (t.name or "").lower()]
    if not grue_teams:
        return None

    candidates = []
    for gt in grue_teams:
        gv = resolve_team_vehicle(db, gt)
        dist_km = None
        if gv and gv.last_lat and gv.last_lng and site_lat and site_lng:
            dist_km = round(_haversine_km(float(gv.last_lat), float(gv.last_lng), float(site_lat), float(site_lng)), 1)
        candidates.append({
            "team_id": gt.id,
            "team_name": gt.name,
            "plate_number": (gv.plate_number if gv and gv.plate_number != "NN" else None),
            "distance_km": dist_km,
        })

    candidates.sort(key=lambda c: (c["distance_km"] is None, c["distance_km"] if c["distance_km"] is not None else 99999.0))
    return candidates[0]


def evaluate_grue_need(
    db: Session,
    wo: WorkOrder,
    team: Optional[Team] = None,
    measured_surface_m2: Optional[float] = None,
    measured_thickness_cm: Optional[float] = None,
) -> dict:
    """
    Compares Estimate #1 (Quote) vs Estimate #2 (Morning on-site measurement) AND
    checks total daily sand load for the team's truck against Vehicle.sand_capacity_tons.
    Returns structured logistics + Grue alert snapshot.
    """
    if team is None and wo.assigned_team_id:
        team = db.query(Team).filter(Team.id == wo.assigned_team_id).first()

    est1 = compute_quote_chape_estimate(wo)

    # Determine effective Estimate #2 (passed explicitly or stored in prices.site_logistics.morning_measurement)
    existing_sl = ((wo.prices or {}).get("site_logistics") or {}) if isinstance(wo.prices, dict) else {}
    existing_morn = existing_sl.get("morning_measurement") or {}

    eff_surf = measured_surface_m2 if measured_surface_m2 is not None else existing_morn.get("surface_m2")
    eff_thick = measured_thickness_cm if measured_thickness_cm is not None else existing_morn.get("thickness_cm")

    if eff_surf and float(eff_surf) > 0:
        t_eff = float(eff_thick) if eff_thick and float(eff_thick) > 0 else (est1["thickness_cm"] or 6.0)
        order_sand_tons = round((float(eff_surf) * t_eff * SAND_KG_PER_M2_CM) / 1000.0, 2)
        source_stage = "morning_measured"
    else:
        order_sand_tons = est1["sand_tons"]
        source_stage = "quote_estimate"

    # Resolve truck capacity
    vehicle = resolve_team_vehicle(db, team, wo)
    truck_capacity_tons = (
        float(vehicle.sand_capacity_tons)
        if vehicle and getattr(vehicle, "sand_capacity_tons", None) and float(vehicle.sand_capacity_tons) > 0
        else DEFAULT_TRUCK_SAND_CAPACITY_TONS
    )

    # Sum total daily sand across ALL active work orders for the same team & date
    daily_total_sand_tons = order_sand_tons
    daily_orders_count = 1
    if team and wo.start_date:
        same_day_orders = db.query(WorkOrder).filter(
            WorkOrder.organization_id == wo.organization_id,
            WorkOrder.assigned_team_id == team.id,
            WorkOrder.start_date == wo.start_date,
            WorkOrder.status.notin_(["deleted", "cancelled"]),
        ).all()
        if same_day_orders:
            daily_orders_count = len(same_day_orders)
            total_t = 0.0
            for o in same_day_orders:
                if o.id == wo.id:
                    total_t += order_sand_tons
                else:
                    o_sl = ((o.prices or {}).get("site_logistics") or {}) if isinstance(o.prices, dict) else {}
                    o_m = o_sl.get("morning_measurement") or {}
                    if o_m.get("sand_tons"):
                        total_t += float(o_m["sand_tons"])
                    else:
                        total_t += compute_quote_chape_estimate(o)["sand_tons"]
            daily_total_sand_tons = round(total_t, 2)

    deficit_tons = round(max(0.0, daily_total_sand_tons - truck_capacity_tons), 2)
    needs_grue = deficit_tons > 0.1  # ignore tiny rounding noise (<100 kg)

    recommended_grue = None
    if needs_grue:
        s_lat = wo.site_latitude or (wo.site.latitude if wo.site else None)
        s_lng = wo.site_longitude or (wo.site.longitude if wo.site else None)
        recommended_grue = find_recommended_grue(db, wo.organization_id, s_lat, s_lng)

    delta_m2 = round(float(eff_surf) - est1["surface_m2"], 2) if (eff_surf and est1["surface_m2"] > 0) else 0.0
    delta_pct = round((delta_m2 / est1["surface_m2"]) * 100.0, 1) if (eff_surf and est1["surface_m2"] > 0) else 0.0
    delta_sand_tons = round(order_sand_tons - est1["sand_tons"], 2) if (eff_surf and est1["sand_tons"] > 0) else 0.0

    return {
        "needs_grue": needs_grue,
        "source_stage": source_stage,
        "est1_surface_m2": est1["surface_m2"],
        "est1_thickness_cm": est1["thickness_cm"],
        "est1_sand_tons": est1["sand_tons"],
        "order_sand_tons": order_sand_tons,
        "daily_total_sand_tons": daily_total_sand_tons,
        "daily_orders_count": daily_orders_count,
        "truck_id": vehicle.id if vehicle else None,
        "truck_name": vehicle.name if vehicle else (team.name if team else None),
        "truck_plate": (vehicle.plate_number if vehicle and vehicle.plate_number != "NN" else None),
        "truck_capacity_tons": truck_capacity_tons,
        "deficit_tons": deficit_tons,
        "delta_m2": delta_m2,
        "delta_pct": delta_pct,
        "delta_sand_tons": delta_sand_tons,
        "recommended_grue": recommended_grue,
        "updated_at": datetime.utcnow().isoformat() + "Z",
    }


def evaluate_bremat_crosscheck(wo: WorkOrder, reported_surface_m2: Optional[float], reported_thickness_cm: Optional[float]) -> Optional[dict]:
    """Cross-checks reported surface*thickness m³ against OCR-extracted Bremat m³."""
    prices = wo.prices if isinstance(wo.prices, dict) else {}
    bremat = prices.get("bremat_data") or {}
    bremat_m3 = bremat.get("sand_m3")
    if bremat_m3 is None and bremat.get("sand_kg"):
        try:
            bremat_m3 = round(float(bremat["sand_kg"]) / 1500.0, 2)
        except Exception:
            bremat_m3 = None
    if not bremat_m3 or float(bremat_m3) <= 0:
        return None
    if not reported_surface_m2 or float(reported_surface_m2) <= 0:
        return None

    est1 = compute_quote_chape_estimate(wo)
    eff_thick = float(reported_thickness_cm) if reported_thickness_cm and float(reported_thickness_cm) > 0 else (est1["thickness_cm"] or 6.0)
    reported_m3 = round((float(reported_surface_m2) * eff_thick) / 100.0, 2)
    if reported_m3 <= 0:
        return None

    diff_m3 = round(float(bremat_m3) - reported_m3, 2)
    diff_pct = round((diff_m3 / reported_m3) * 100.0, 1)
    has_discrepancy = abs(diff_pct) >= 15.0 and abs(diff_m3) >= 0.8

    return {
        "reported_m3": reported_m3,
        "bremat_m3": round(float(bremat_m3), 2),
        "diff_m3": diff_m3,
        "diff_pct": diff_pct,
        "has_discrepancy": has_discrepancy,
        "checked_at": datetime.utcnow().isoformat() + "Z",
    }


CEMENT_DOSAGE_MIN_KG_M3 = 165.0
CEMENT_DOSAGE_MAX_KG_M3 = 215.0
CEMENT_DOSAGE_TARGET_KG_M3 = 190.0


def evaluate_cement_dosage(
    wo: WorkOrder,
    reported_surface_m2: Optional[float] = None,
    reported_thickness_cm: Optional[float] = None,
    cement_cost_per_ton: float = 170.0,
) -> Optional[dict]:
    """
    Evaluates real cement dosage (kg cement / m³) against Davide Chape's calibrated range
    (165–215 kg/m³, Nov 2026 empirical median = 189.3 kg/m³).
    Flags under-dosage (< 165 kg/m³ — cracking risk) and over-dosage (> 215 kg/m³ — wasted EUR).
    """
    prices = wo.prices if isinstance(wo.prices, dict) else {}
    bremat = prices.get("bremat_data") or {}
    cement_kg = float(wo.ai_cement_kg or bremat.get("cement_kg") or 0)
    if cement_kg <= 0:
        return None

    sand_kg = float(wo.actual_sand_quantity or wo.ai_sand_kg or bremat.get("sand_kg") or 0)
    vol_m3 = 0.0
    if reported_surface_m2 and reported_thickness_cm and float(reported_surface_m2) > 0 and float(reported_thickness_cm) > 0:
        vol_m3 = (float(reported_surface_m2) * float(reported_thickness_cm)) / 100.0
    elif wo.actual_surface_m2 and wo.actual_thickness_cm and float(wo.actual_surface_m2) > 0 and float(wo.actual_thickness_cm) > 0:
        vol_m3 = (float(wo.actual_surface_m2) * float(wo.actual_thickness_cm)) / 100.0
    elif sand_kg > 0:
        vol_m3 = sand_kg / 1600.0

    if vol_m3 < 0.8:
        return None

    kg_per_m3 = round(cement_kg / vol_m3, 1)
    status = "ok"
    excess_eur = 0.0
    if kg_per_m3 < CEMENT_DOSAGE_MIN_KG_M3:
        status = "low"
    elif kg_per_m3 > CEMENT_DOSAGE_MAX_KG_M3:
        status = "high"
        excess_kg = max(0.0, cement_kg - (vol_m3 * CEMENT_DOSAGE_TARGET_KG_M3))
        excess_eur = round((excess_kg / 1000.0) * cement_cost_per_ton, 2)

    return {
        "kg_per_m3": kg_per_m3,
        "volume_m3": round(vol_m3, 2),
        "cement_kg": round(cement_kg, 1),
        "status": status,
        "is_anomaly": status != "ok",
        "excess_eur": excess_eur,
        "checked_at": datetime.utcnow().isoformat() + "Z",
    }


def resolve_active_work_order_for_team(db: Session, team: Team) -> Optional[WorkOrder]:
    """
    Finds the active WorkOrder for `team` today.
    If the team has 2+ jobs today, picks the one closest to the truck's live Flespi GPS
    (or currently arrived without departure), falling back to start_time order.
    """
    today = get_local_today()
    todays = db.query(WorkOrder).filter(
        WorkOrder.organization_id == team.organization_id,
        WorkOrder.assigned_team_id == team.id,
        WorkOrder.start_date == today,
        WorkOrder.status.notin_(["deleted", "cancelled"]),
    ).order_by(WorkOrder.start_time.asc().nullslast(), WorkOrder.created_at.asc()).all()

    if not todays:
        return None
    if len(todays) == 1:
        return todays[0]

    # Prefer the order where truck arrived on-site and has not departed yet
    for o in todays:
        p = o.prices if isinstance(o.prices, dict) else {}
        if p.get("gps_arrived_at") and not p.get("gps_departed_at"):
            return o

    # Next, use live Flespi GPS proximity of the team's truck
    veh = resolve_team_vehicle(db, team)
    if veh and veh.last_lat and veh.last_lng:
        best_wo = None
        best_dist = 99999.0
        for o in todays:
            if o.status == "completed":
                continue
            s_lat = o.site_latitude or (o.site.latitude if o.site else None)
            s_lng = o.site_longitude or (o.site.longitude if o.site else None)
            if s_lat and s_lng:
                d = _haversine_km(float(veh.last_lat), float(veh.last_lng), float(s_lat), float(s_lng))
                if d < best_dist:
                    best_dist = d
                    best_wo = o
        if best_wo:
            return best_wo

    # Fallback: first non-completed order of the day
    for o in todays:
        if o.status != "completed":
            return o
    return todays[-1]


def _send_logistics_telegram(msg_html: str) -> None:
    try:
        from app.services.telegram_notifier import _send
        _send(msg_html)
    except Exception as e:
        logger.warning(f"Site logistics Telegram alert skipped: {e}")


def record_field_measurement(
    db: Session,
    wo: WorkOrder,
    stage: str,  # 'morning' | 'final'
    surface_m2: float,
    thickness_cm: Optional[float] = None,
    raw_text: Optional[str] = None,
    sender_name: Optional[str] = None,
    photo_id: Optional[str] = None,
    mesh_m2: Optional[float] = None,
    foil_m2: Optional[float] = None,
    notify_telegram: bool = True,
) -> dict:
    """
    Records a morning (Estimate #2) or final measurement onto `wo.prices["site_logistics"]`,
    re-evaluates Grue need & Bremat cross-check, updates actuals on final, and persists cleanly.
    """
    team = db.query(Team).filter(Team.id == wo.assigned_team_id).first() if wo.assigned_team_id else None
    est1 = compute_quote_chape_estimate(wo)
    eff_thick = float(thickness_cm) if thickness_cm and float(thickness_cm) > 0 else (est1["thickness_cm"] or 6.0)
    sand_kg = round(float(surface_m2) * eff_thick * SAND_KG_PER_M2_CM, 1)
    sand_tons = round(sand_kg / 1000.0, 2)

    p = dict(wo.prices) if isinstance(wo.prices, dict) else {}
    sl = dict(p.get("site_logistics") or {})

    entry = {
        "surface_m2": round(float(surface_m2), 2),
        "thickness_cm": round(eff_thick, 2),
        "sand_kg": sand_kg,
        "sand_tons": sand_tons,
        "volume_m3": round((float(surface_m2) * eff_thick) / 100.0, 2),
        "raw_text": (raw_text or "")[:300],
        "sender_name": sender_name or "Admin",
        "received_at": datetime.utcnow().isoformat() + "Z",
    }
    if photo_id:
        entry["photo_id"] = photo_id
    if mesh_m2 is not None and float(mesh_m2) > 0:
        entry["mesh_m2"] = round(float(mesh_m2), 2)
    if foil_m2 is not None and float(foil_m2) > 0:
        entry["foil_m2"] = round(float(foil_m2), 2)

    # Persist extracted Metalic (mesh) / Plastic (foil) directly into prices.invoice so Base de Calcul & invoicing pick it up
    if (mesh_m2 is not None and float(mesh_m2) > 0) or (foil_m2 is not None and float(foil_m2) > 0):
        inv_dict = dict(p.get("invoice") or {})
        if mesh_m2 is not None and float(mesh_m2) > 0:
            inv_dict["has_mesh"] = True
            inv_dict["mesh_m2"] = round(float(mesh_m2), 2)
        if foil_m2 is not None and float(foil_m2) > 0:
            inv_dict["has_foil"] = True
            inv_dict["foil_m2"] = round(float(foil_m2), 2)
        p["invoice"] = inv_dict

    if stage == "final":
        sl["final_report"] = entry
        wo.actual_surface_m2 = round(float(surface_m2), 2)
        wo.actual_thickness_cm = round(eff_thick, 2)
        crosscheck = evaluate_bremat_crosscheck(wo, surface_m2, eff_thick)
        if crosscheck:
            sl["bremat_crosscheck"] = crosscheck
        dosage = evaluate_cement_dosage(wo, surface_m2, eff_thick)
        if dosage:
            sl["cement_dosage"] = dosage
    else:
        sl["morning_measurement"] = entry

    grue_eval = evaluate_grue_need(
        db,
        wo,
        team=team,
        measured_surface_m2=sl.get("morning_measurement", {}).get("surface_m2", surface_m2),
        measured_thickness_cm=sl.get("morning_measurement", {}).get("thickness_cm", eff_thick),
    )
    sl["grue_alert"] = grue_eval

    p["site_logistics"] = sl
    wo.prices = p
    flag_modified(wo, "prices")
    db.commit()
    db.refresh(wo)

    # Send smart Telegram alert to Admin when Grue is needed, major surface delta, or Bremat mismatch
    if notify_telegram:
        team_lbl = team.name if team else "Echipă"
        client_lbl = wo.client_name or wo.title or "Client"
        if stage == "morning" and grue_eval.get("needs_grue"):
            rec = grue_eval.get("recommended_grue")
            grue_hint = (
                f"\n🏗️ <b>Grue recomandat:</b> {rec['team_name']}"
                + (f" ({rec['plate_number']})" if rec.get("plate_number") else "")
                + (f" — la {rec['distance_km']} km" if rec.get("distance_km") is not None else "")
                if rec else ""
            )
            _send_logistics_telegram(
                f"🚨 <b>SUPLIMENTARE GRUE NECESARĂ</b>\n"
                f"👷 <b>Echipă:</b> {team_lbl} ({grue_eval.get('truck_plate') or grue_eval.get('truck_name') or 'Camion'})\n"
                f"👤 <b>Client:</b> {client_lbl}\n"
                f"📐 <b>Măsurat dimineața:</b> {entry['surface_m2']} m² × {entry['thickness_cm']} cm "
                f"(deviz: {est1['surface_m2']} m² × {est1['thickness_cm']} cm)\n"
                f"⏳ <b>Nisip necesar azi:</b> {grue_eval['daily_total_sand_tons']} T vs capacitate camion {grue_eval['truck_capacity_tons']} T\n"
                f"⚠️ <b>Deficit:</b> +{grue_eval['deficit_tons']} T nisip"
                f"{grue_hint}"
            )
        elif stage == "morning" and abs(grue_eval.get("delta_pct", 0)) >= 10.0 and est1["surface_m2"] > 0:
            sign = "+" if grue_eval["delta_m2"] > 0 else ""
            _send_logistics_telegram(
                f"📐 <b>Măsurătoare dimineață ≠ Deviz ({sign}{grue_eval['delta_pct']}%)</b>\n"
                f"👷 <b>Echipă:</b> {team_lbl} · 👤 {client_lbl}\n"
                f"📏 <b>Măsurat:</b> {entry['surface_m2']} m² × {entry['thickness_cm']} cm ({entry['sand_tons']} T nisip)\n"
                f"📄 <b>Deviz:</b> {est1['surface_m2']} m² × {est1['thickness_cm']} cm ({est1['sand_tons']} T)\n"
                f"✅ Camionul acoperă necesarul ({grue_eval['daily_total_sand_tons']} / {grue_eval['truck_capacity_tons']} T)."
            )
        elif stage == "final" and sl.get("bremat_crosscheck", {}).get("has_discrepancy"):
            cc = sl["bremat_crosscheck"]
            sign = "+" if cc["diff_m3"] > 0 else ""
            _send_logistics_telegram(
                f"⚠️ <b>DISCREPANȚĂ BREMAT vs RAPORTAT ({sign}{cc['diff_pct']}%)</b>\n"
                f"👷 <b>Echipă:</b> {team_lbl} · 👤 {client_lbl}\n"
                f"📐 <b>Raportat:</b> {entry['surface_m2']} m² × {entry['thickness_cm']} cm = {cc['reported_m3']} m³\n"
                f"🖥️ <b>Bremat OCR:</b> {cc['bremat_m3']} m³ ({sign}{cc['diff_m3']} m³)"
            )

    return sl


async def handle_team_whatsapp_group_message(
    db: Session,
    group_id: str,
    sender_name: str,
    body: str,
    media_url: str,
    message_type: str,
) -> dict:
    """
    Processes incoming messages from a registered Team WhatsApp group (`Team.whatsapp_group_id`).
    Never replies back to the group (zero loop risk).
    """
    clean_gid = (group_id or "").strip()
    if not clean_gid:
        return {"status": "ignored", "reason": "empty_group_id"}

    team = db.query(Team).filter(
        Team.whatsapp_group_id == clean_gid,
        Team.is_active == True,
    ).first()
    if not team:
        return {"status": "ignored", "reason": "unregistered_group"}

    wo = resolve_active_work_order_for_team(db, team)
    if not wo:
        logger.info(f"[TeamGroup] {team.name}: message received, no scheduled work order today.")
        return {"status": "ignored", "reason": "no_work_order_today", "team": team.name}

    est1 = compute_quote_chape_estimate(wo)
    fallback_thick = est1["thickness_cm"] or 6.0
    parsed = parse_field_measurement(body, fallback_thickness_cm=fallback_thick)

    photo_id = None
    bremat_ocr_saved = False

    # Case 1: Photo received (e.g. Bremat machine screen)
    if media_url and message_type in ("image", "document"):
        try:
            async with httpx.AsyncClient(timeout=20.0) as client_http:
                resp = await client_http.get(media_url)
                resp.raise_for_status()
                img_bytes = resp.content

            ext = ".jpg"
            fname = f"bremat_wa_{wo.id[:8]}_{uuid.uuid4().hex[:8]}{ext}"
            from app.storage import upload_file
            photo_url = upload_file(img_bytes, f"work_orders/{wo.id}/{fname}", "image/jpeg")

            # Also save temp local copy for vision_ocr if needed
            os.makedirs("uploads/work_orders", exist_ok=True)
            local_tmp = os.path.join("uploads/work_orders", fname)
            with open(local_tmp, "wb") as f:
                f.write(img_bytes)

            new_photo = WorkOrderPhoto(
                id=str(uuid.uuid4()),
                work_order_id=wo.id,
                organization_id=wo.organization_id,
                photo_path=photo_url or f"/uploads/work_orders/{fname}",
                category="bremat",
                caption=(body or "Bremat (WhatsApp Echipă)")[:255],
            )
            db.add(new_photo)
            db.commit()
            db.refresh(new_photo)
            photo_id = new_photo.id

            # Run existing Bremat OCR engine
            try:
                from app.services.vision_ocr import extract_machine_screen_data, save_bremat_ocr_to_work_order
                ocr_data = extract_machine_screen_data(image_path=local_tmp)
                if ocr_data and (ocr_data.get("sand_kg") or ocr_data.get("sand_m3") or ocr_data.get("cement_kg")):
                    save_bremat_ocr_to_work_order(db, wo, ocr_data, photo_id=new_photo.id)
                    bremat_ocr_saved = True
                    db.refresh(wo)
            except Exception as ocr_err:
                logger.warning(f"[TeamGroup] Bremat OCR skipped/failed for WO {wo.id}: {ocr_err}")
            finally:
                try:
                    if os.path.exists(local_tmp):
                        os.remove(local_tmp)
                except Exception:
                    pass
        except Exception as dl_err:
            logger.error(f"[TeamGroup] Failed downloading WhatsApp photo for WO {wo.id}: {dl_err}")

    # Decide stage: 'morning' vs 'final'
    existing_sl = ((wo.prices or {}).get("site_logistics") or {}) if isinstance(wo.prices, dict) else {}
    has_morning = bool(existing_sl.get("morning_measurement"))
    has_bremat = bool((wo.prices or {}).get("bremat_data")) or bremat_ocr_saved
    is_final_kw = bool(re.search(r"\b(final|gata|terminat|fini|done|bremat|total|turnat)\b", body or "", re.IGNORECASE))
    local_hour = get_local_now().hour

    if parsed:
        stage = "final" if (photo_id or has_bremat or is_final_kw or (has_morning and local_hour >= 11)) else "morning"
        sl = record_field_measurement(
            db=db,
            wo=wo,
            stage=stage,
            surface_m2=parsed["surface_m2"],
            thickness_cm=parsed["thickness_cm"],
            raw_text=body,
            sender_name=sender_name,
            photo_id=photo_id,
            mesh_m2=parsed.get("mesh_m2"),
            foil_m2=parsed.get("foil_m2"),
            notify_telegram=True,
        )
        return {
            "status": "processed",
            "team": team.name,
            "work_order_id": wo.id,
            "stage": stage,
            "parsed": parsed,
            "bremat_ocr_saved": bremat_ocr_saved,
            "needs_grue": sl.get("grue_alert", {}).get("needs_grue", False),
        }

    # Photo without text caption: if Bremat OCR succeeded and we already had a final/morning measurement, run cross-check & dosage check!
    if bremat_ocr_saved:
        ref = existing_sl.get("final_report") or existing_sl.get("morning_measurement") or {}
        ref_surf = wo.actual_surface_m2 or ref.get("surface_m2") or est1["surface_m2"]
        ref_thick = wo.actual_thickness_cm or ref.get("thickness_cm") or est1["thickness_cm"]
        cc = evaluate_bremat_crosscheck(wo, ref_surf, ref_thick)
        dosage = evaluate_cement_dosage(wo, ref_surf, ref_thick)
        if cc or dosage:
            p = dict(wo.prices) if isinstance(wo.prices, dict) else {}
            sl = dict(p.get("site_logistics") or {})
            if cc:
                sl["bremat_crosscheck"] = cc
            if dosage:
                sl["cement_dosage"] = dosage
            p["site_logistics"] = sl
            wo.prices = p
            flag_modified(wo, "prices")
            db.commit()
            if cc and cc.get("has_discrepancy"):
                sign = "+" if cc["diff_m3"] > 0 else ""
                _send_logistics_telegram(
                    f"⚠️ <b>DISCREPANȚĂ BREMAT vs RAPORTAT ({sign}{cc['diff_pct']}%)</b>\n"
                    f"👷 <b>Echipă:</b> {team.name} · 👤 {wo.client_name or wo.title}\n"
                    f"📐 <b>Suprafață:</b> {ref_surf} m² × {ref_thick} cm = {cc['reported_m3']} m³\n"
                    f"🖥️ <b>Bremat OCR:</b> {cc['bremat_m3']} m³ ({sign}{cc['diff_m3']} m³)"
                )
            if dosage and dosage.get("is_anomaly"):
                lbl_d = "SUBDOZAJ CIMENT (risc fisuri!)" if dosage["status"] == "low" else f"SURDOZAJ CIMENT (+{dosage['excess_eur']} €)"
                _send_logistics_telegram(
                    f"🧪 <b>{lbl_d}</b>\n"
                    f"👷 <b>Echipă:</b> {team.name} · 👤 {wo.client_name or wo.title}\n"
                    f"⚖️ <b>Dozaj real:</b> {dosage['kg_per_m3']} kg/m³ (interval normal: 165–215 kg/m³)"
                )
        return {
            "status": "processed_bremat_photo",
            "team": team.name,
            "work_order_id": wo.id,
            "photo_id": photo_id,
            "bremat_ocr_saved": True,
        }

    return {"status": "ignored", "reason": "no_measurement_or_bremat", "team": team.name, "work_order_id": wo.id}
