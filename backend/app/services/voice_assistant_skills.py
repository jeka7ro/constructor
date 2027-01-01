"""
Voice Assistant Skills — Davide Chape Dispatch & Operations Intelligence
========================================================================
Read-only operational skills + personal Romanian conversational helpers for the
WhatsApp Voice/Text Assistant (Carabet Iulian & authorized admins).

Every number comes from the Single Source of Truth (PostgreSQL + pricing_engine.py
+ site_logistics_service.py + logistic_sand_stations). Zero hallucinated prices.
"""
import itertools
import math
import re
from datetime import date, datetime, timedelta
from typing import Optional, Dict, Any, List, Tuple

from sqlalchemy.orm import Session

from app.models import (
    Client,
    WorkOrder,
    PricingSetting,
    Team,
    LogisticBase,
    LogisticSandStation,
)
from app.timezone import get_local_today, get_local_now

WEEKDAYS_RO = ["Luni", "Marți", "Miercuri", "Joi", "Vineri", "Sâmbătă", "Duminică"]
MONTHS_RO = [
    "", "Ianuarie", "Februarie", "Martie", "Aprilie", "Mai", "Iunie",
    "Iulie", "August", "Septembrie", "Octombrie", "Noiembrie", "Decembrie",
]


def get_time_greeting_ro() -> str:
    """Polite Romanian time-of-day greeting (Belgium local time): Bună dimineața / Bună ziua / Bună seara."""
    hr = get_local_now().hour
    if 5 <= hr < 12:
        return "Bună dimineața"
    if 12 <= hr < 18:
        return "Bună ziua"
    return "Bună seara"


def resolve_admin_first_name(sender_name: Optional[str]) -> str:
    """Returns a friendly first name for replies (maps DavideChape / Carabet / Iulian -> 'Iulian')."""
    raw = (sender_name or "").strip()
    if not raw:
        return "Iulian"
    low = raw.lower()
    if any(k in low for k in ("iulian", "carabet", "davide", "chape")):
        return "Iulian"
    # Ignore pure phone / group fallback strings
    if re.match(r"^[\d+@.\s-]+$", raw) or low in ("echipă", "echipa", "admin", "client"):
        return "Iulian"
    first = re.split(r"[\s._-]+", raw)[0]
    if len(first) >= 2 and first[0].isalpha():
        return first[0].upper() + first[1:]
    return "Iulian"


def get_org_assistant_context(db: Session, org_id: str) -> dict:
    """Loads live active teams (with truck sand capacities) and standard pricing rules for AI context."""
    from app.services.site_logistics_service import resolve_team_vehicle, DEFAULT_TRUCK_SAND_CAPACITY_TONS

    teams = db.query(Team).filter(
        Team.organization_id == org_id,
        Team.is_active == True,
    ).order_by(Team.name.asc()).all()

    team_names = []
    team_caps = []
    for t in teams:
        if not t.name:
            continue
        team_names.append(t.name)
        if not re.search(r"grue", t.name, re.IGNORECASE):
            veh = resolve_team_vehicle(db, t)
            cap = (
                float(veh.sand_capacity_tons)
                if (veh and getattr(veh, "sand_capacity_tons", None) and float(veh.sand_capacity_tons) > 0)
                else DEFAULT_TRUCK_SAND_CAPACITY_TONS
            )
            team_caps.append(f"{t.name} ({cap:g}T)")
        else:
            team_caps.append(f"{t.name} (Grue)")

    pricing = db.query(PricingSetting).filter(
        PricingSetting.organization_id == org_id,
        PricingSetting.client_id == None,
    ).first()

    pricing_summary = ""
    if pricing:
        pricing_summary = (
            f"Etalon tarife standard: Chape bază {pricing.base_price_sqm:g} €/m² (>{getattr(pricing, 'base_large_threshold_sqm', 250):g} m²: {getattr(pricing, 'base_price_sqm_large', 12.0):g} €/m²), "
            f"grosime standard {pricing.standard_thickness_cm:g} cm (+{pricing.extra_thickness_price_per_cm:g} €/cm/m²), "
            f"fibre {pricing.fiber_price_sqm:g} €/m², plasă {pricing.metal_mesh_price_sqm:g} €/m², folie {pricing.plastic_foil_price_sqm:g} €/m², "
            f"transport {getattr(pricing, 'truck_fixed_price', 250):g} € peste {getattr(pricing, 'truck_max_km_free', 125):g} km, "
            f"TVA casă nouă {pricing.vat_physical_new:g}% / renovare {pricing.vat_physical_repair:g}% / firmă B2B {pricing.vat_legal_entity:g}%."
        )

    return {
        "team_names": team_names,
        "team_caps_summary": ", ".join(team_caps),
        "pricing_summary": pricing_summary,
    }


def _get_non_grue_active_teams(db: Session, org_id: str) -> List[Tuple[Team, float]]:
    from app.services.site_logistics_service import resolve_team_vehicle, DEFAULT_TRUCK_SAND_CAPACITY_TONS

    teams = db.query(Team).filter(
        Team.organization_id == org_id,
        Team.is_active == True,
    ).order_by(Team.name.asc()).all()
    out = []
    for t in teams:
        if not t.name or re.search(r"grue", t.name, re.IGNORECASE):
            continue
        veh = resolve_team_vehicle(db, t)
        cap = (
            float(veh.sand_capacity_tons)
            if (veh and getattr(veh, "sand_capacity_tons", None) and float(veh.sand_capacity_tons) > 0)
            else DEFAULT_TRUCK_SAND_CAPACITY_TONS
        )
        out.append((t, cap))
    return out


def format_date_schedule_smart_ro(
    db: Session,
    org_id: str,
    date_plan: dict,
    admin_name: str,
    filter_team: Optional[Team] = None,
) -> str:
    """Formats a warm, itemized Romanian schedule for a date, optionally filtered by team, plus free teams."""
    jobs = list(date_plan.get("jobs") or [])
    if filter_team:
        jobs = [j for j in jobs if (j.get("team_name") or "").lower() == filter_team.name.lower()]
        header = f"Da, {admin_name}! Uite programul pentru *{filter_team.name}* pe *{date_plan['date_display']} ({date_plan['weekday_ro']})*:"
        if not jobs:
            return f"{header}\n✅ *{filter_team.name}* este complet liberă în această zi (0 lucrări)."
        tot_m2 = round(sum(float(j.get("m2") or 0) for j in jobs), 1)
        tot_t = round(sum(float(j.get("sand_tons") or 0) for j in jobs), 1)
        lines = [header, f"📊 *{len(jobs)} lucrări* · *{tot_m2:g} m²* · *{tot_t:g} T nisip*", ""]
        for idx, j in enumerate(jobs, 1):
            sand_part = f" ({j['sand_tons']:g} T)" if j["sand_tons"] > 0 else ""
            q_tag = f" (*{j['quote_number']}*)" if j.get("quote_number") else ""
            lines.append(f"{idx}. *{j['client_name']}*{q_tag} — {j['address']} ({j['start_time']})")
            lines.append(f"   📐 {j['desc']}{sand_part}")
        return "\n".join(lines)

    all_chape_teams = _get_non_grue_active_teams(db, org_id)
    booked_lower = {str(j.get("team_name") or "").lower() for j in jobs if j.get("team_name") and j.get("team_name") != "Neatribuită"}
    free_names = [
        re.sub(r"^echip[aă]\s*", "", t.name, flags=re.IGNORECASE).strip()
        for t, _ in all_chape_teams
        if t.name.lower() not in booked_lower
    ]

    header = f"Da, {admin_name}! Uite ce avem pe *{date_plan['date_display']} ({date_plan['weekday_ro']})*:"
    if date_plan["jobs_count"] == 0:
        free_line = f"\n👷 Echipe libere: *{', '.join(free_names)}*" if free_names else ""
        return f"{header}\n✅ Zi complet liberă (0 lucrări planificate).{free_line}"

    lines = [
        header,
        f"📊 Total: *{date_plan['jobs_count']} lucrări* · *{date_plan['total_m2']:g} m²* · *{date_plan['total_sand_tons']:g} T nisip*",
        "",
    ]
    for idx, j in enumerate(jobs, 1):
        sand_part = f" ({j['sand_tons']:g} T)" if j["sand_tons"] > 0 else ""
        q_tag = f" (*{j['quote_number']}*)" if j.get("quote_number") else ""
        lines.append(f"{idx}. *{j['client_name']}*{q_tag} — {j['address']} ({j['start_time']})")
        lines.append(f"   📐 {j['desc']}{sand_part} · 👷 {j['team_name']}")

    overloads = date_plan.get("grue_overloads") or []
    if overloads:
        lines.append("")
        for ov in overloads:
            lines.append(
                f"⚠️ *Grue necesar:* {ov['team_name']} ({ov['load_tons']:g} T / {ov['capacity_tons']:g} T · +{ov['deficit_tons']:g} T)"
            )
    if free_names:
        lines.append(f"\n🟢 *Echipe libere:* {', '.join(free_names)}")
    else:
        lines.append("\n🔴 *Toate echipele de șapă au deja lucrări în această zi.*")
    return "\n".join(lines)


def handle_check_week(db: Session, org_id: str, ref_date_str: Optional[str], admin_name: str) -> str:
    """Weekly Mon–Sat overview with job counts, m², sand tons, Grue alerts, and free teams."""
    from app.services.voice_quote_service import get_date_planning_summary

    ref_d = get_local_today()
    if ref_date_str and re.match(r"^\d{4}-\d{2}-\d{2}$", str(ref_date_str)):
        try:
            ref_d = date.fromisoformat(str(ref_date_str))
        except ValueError:
            pass
    monday = ref_d - timedelta(days=ref_d.weekday())
    saturday = monday + timedelta(days=5)
    all_chape_teams = _get_non_grue_active_teams(db, org_id)

    lines = [
        f"Sigur, {admin_name}! Uite situația pe săptămâna *{monday.strftime('%d.%m')} – {saturday.strftime('%d.%m.%Y')}*:",
        "",
    ]
    week_jobs = 0
    week_m2 = 0.0
    week_sand = 0.0

    for offset in range(6):
        cur = monday + timedelta(days=offset)
        dp = get_date_planning_summary(db, org_id, cur.isoformat())
        if not dp:
            continue
        week_jobs += dp["jobs_count"]
        week_m2 += dp["total_m2"]
        week_sand += dp["total_sand_tons"]
        wd = WEEKDAYS_RO[cur.weekday()]
        if dp["jobs_count"] == 0:
            lines.append(f"• *{wd} {cur.strftime('%d.%m')}:* ✅ Liberă (0 lucrări)")
        else:
            booked_lower = {str(j.get("team_name") or "").lower() for j in dp.get("jobs") or []}
            free_n = [
                re.sub(r"^echip[aă]\s*", "", t.name, flags=re.IGNORECASE).strip()
                for t, _ in all_chape_teams
                if t.name.lower() not in booked_lower
            ]
            grue_s = " · ⚠️ *Grue*" if dp.get("grue_overloads") else ""
            free_s = f" · 🟢 Liber: {', '.join(free_n)}" if free_n else " · 🔴 Plin"
            lines.append(
                f"• *{wd} {cur.strftime('%d.%m')}:* *{dp['jobs_count']}* lucr. · {dp['total_m2']:g} m² · {dp['total_sand_tons']:g} T{grue_s}{free_s}"
            )

    lines.append("")
    lines.append(f"📊 *Total săptămână:* {week_jobs} lucrări · *{round(week_m2, 1):g} m²* · *{round(week_sand, 1):g} T nisip*")
    return "\n".join(lines)


def handle_check_free_teams(
    db: Session,
    org_id: str,
    target_date_str: Optional[str],
    needed_m2: Optional[float],
    needed_thick_cm: Optional[float],
    admin_name: str,
) -> str:
    """Finds free teams on a requested date OR scans the next 7 working days for open slots."""
    from app.services.voice_quote_service import get_date_planning_summary

    all_chape_teams = _get_non_grue_active_teams(db, org_id)
    needed_sand_t = 0.0
    if needed_m2 and float(needed_m2) > 0:
        th = float(needed_thick_cm or 6.0)
        needed_sand_t = round((float(needed_m2) * th * 16.0) / 1000.0, 1)

    if target_date_str and re.match(r"^\d{4}-\d{2}-\d{2}$", str(target_date_str)):
        dp = get_date_planning_summary(db, org_id, target_date_str)
        if dp:
            team_loads = dp.get("team_sand_tons") or {}
            lines = [f"Da, {admin_name}! Disponibilitate pe *{dp['date_display']} ({dp['weekday_ro']})*:"]
            if needed_sand_t > 0:
                lines.append(f"_(Necesar estimat: {float(needed_m2):g} m² × {float(needed_thick_cm or 6):g} cm ≈ *{needed_sand_t:g} T nisip*)_")
            lines.append("")
            for t, cap in all_chape_teams:
                used = float(team_loads.get(t.id, 0.0))
                rem = round(max(0.0, cap - used), 1)
                if used <= 0.05:
                    fit = " · ⚠️ depășește 1 camion (Grue)" if (needed_sand_t > cap + 0.1) else ""
                    lines.append(f"🟢 *{t.name}:* Complet liberă (capacitate {cap:g} T){fit}")
                else:
                    fit = f" · rămân {rem:g} T" if rem > 0 else " · 🔴 camion plin"
                    lines.append(f"🟡 *{t.name}:* Are deja {used:g} T / {cap:g} T{fit}")
            return "\n".join(lines)

    # Scan next 7 working days (Mon–Fri) from today
    start_d = get_local_today()
    lines = [f"Uite, {admin_name}, locurile libere în următoarele zile lucrătoare:"]
    if needed_sand_t > 0:
        lines.append(f"_(Pentru {float(needed_m2):g} m² ≈ *{needed_sand_t:g} T nisip*)_")
    lines.append("")
    shown = 0
    cur = start_d
    while shown < 7:
        if cur.weekday() < 5:
            dp = get_date_planning_summary(db, org_id, cur.isoformat())
            if dp:
                booked_lower = {str(j.get("team_name") or "").lower() for j in dp.get("jobs") or []}
                free_n = [
                    re.sub(r"^echip[aă]\s*", "", t.name, flags=re.IGNORECASE).strip()
                    for t, _ in all_chape_teams
                    if t.name.lower() not in booked_lower
                ]
                wd = WEEKDAYS_RO[cur.weekday()]
                if dp["jobs_count"] == 0:
                    lines.append(f"🟢 *{wd} {cur.strftime('%d.%m')}:* Complet liberă ({', '.join(free_n)})")
                elif free_n:
                    lines.append(f"🟡 *{wd} {cur.strftime('%d.%m')}:* Libere: *{', '.join(free_n)}* (deja {dp['jobs_count']} lucr.)")
                else:
                    lines.append(f"🔴 *{wd} {cur.strftime('%d.%m')}:* Toate echipele ocupate ({dp['jobs_count']} lucr. · {dp['total_m2']:g} m²)")
            shown += 1
        cur += timedelta(days=1)
    return "\n".join(lines)


def _wmo_weather_ro(code: int) -> Tuple[str, str]:
    c = int(code or 0)
    if c == 0:
        return "☀️", "Senin"
    if c in (1, 2):
        return "⛅", "Parțial noros"
    if c == 3:
        return "☁️", "Înnorat"
    if c in (45, 48):
        return "🌫️", "Ceață"
    if c in (51, 53, 55, 56, 57):
        return "🌦️", "Burniță"
    if c in (61, 63, 65, 80, 81, 82):
        return "🌧️", "Ploaie"
    if c in (66, 67):
        return "🌨️", "Ploaie înghețată"
    if c in (71, 73, 75, 77, 85, 86):
        return "❄️", "Ninsoare"
    if c in (95, 96, 99):
        return "⛈️", "Furtună"
    return "⛅", "Variabil"


def handle_check_weather(
    db: Session,
    org_id: str,
    location_query: Optional[str],
    start_date_str: Optional[str],
    days_count: int = 2,
    admin_name: str = "Iulian",
    lat: Optional[float] = None,
    lng: Optional[float] = None,
) -> str:
    """Fetches detailed real-time & multi-day Belgian weather from Open-Meteo (hourly 07/10/13/16 + daily min/max/rain/wind + Chape/PUR frost alerts)."""
    import httpx
    from app.services.voice_quote_service import geocode_and_distance

    loc_label = (location_query or "").strip()
    if (lat is None or lng is None) and loc_label:
        fmt_addr, g_lat, g_lng, _ = geocode_and_distance(db, org_id, loc_label)
        if g_lat is not None and g_lng is not None:
            lat, lng = float(g_lat), float(g_lng)
            loc_label = re.sub(r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", fmt_addr or loc_label, flags=re.IGNORECASE).strip()
        else:
            # Free fallback geocoder from Open-Meteo — ALWAYS prioritize Belgium (BE), then Benelux/FR!
            try:
                gr = httpx.get(
                    "https://geocoding-api.open-meteo.com/v1/search",
                    params={"name": loc_label, "count": 10, "language": "fr", "format": "json"},
                    timeout=6.0,
                )
                if gr.status_code == 200:
                    res = (gr.json().get("results") or [])
                    if res:
                        be_match = next((r for r in res if str(r.get("country_code") or "").upper() == "BE"), None)
                        eu_match = be_match or next((r for r in res if str(r.get("country_code") or "").upper() in ("LU", "NL", "FR", "DE")), None)
                        chosen = eu_match or res[0]
                        lat = float(chosen["latitude"])
                        lng = float(chosen["longitude"])
                        cc = str(chosen.get("country_code") or "").upper()
                        loc_label = f"{chosen.get('name') or loc_label} ({cc})" if cc else (chosen.get("name") or loc_label)
            except Exception:
                pass

    if lat is None or lng is None:
        # Default to Davide Chape HQ (Gooik, Belgium)
        lat, lng = 50.793, 4.115
        loc_label = loc_label or "Gooik (Baza Davide Chape)"

    today_be = get_local_today()
    target_start = today_be
    if start_date_str and re.match(r"^\d{4}-\d{2}-\d{2}$", str(start_date_str)):
        try:
            target_start = date.fromisoformat(str(start_date_str))
        except ValueError:
            target_start = today_be

    n_days = max(1, min(7, int(days_count or 2)))

    try:
        resp = httpx.get(
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": lat,
                "longitude": lng,
                "daily": "weathercode,temperature_2m_min,temperature_2m_max,precipitation_sum,precipitation_probability_max,windspeed_10m_max",
                "hourly": "temperature_2m,precipitation_probability,precipitation,windspeed_10m",
                "timezone": "Europe/Brussels",
                "forecast_days": 14,
            },
            timeout=8.0,
        )
        if resp.status_code != 200:
            return f"⚠️ Nu am putut prelua prognoza meteo pentru *{loc_label}* chiar acum (HTTP {resp.status_code})."
        data = resp.json()
    except Exception as e:
        return f"⚠️ Eroare la preluarea prognozei meteo pentru *{loc_label}*: {str(e)[:80]}"

    daily = data.get("daily") or {}
    hourly = data.get("hourly") or {}
    d_times = daily.get("time") or []
    h_times = hourly.get("time") or []

    # Map hourly slots by date -> {hour: (temp, rain_prob, rain_mm, wind)}
    hourly_by_date: Dict[str, Dict[int, Tuple[float, int, float, float]]] = {}
    h_temps = hourly.get("temperature_2m") or []
    h_probs = hourly.get("precipitation_probability") or []
    h_mms = hourly.get("precipitation") or []
    h_winds = hourly.get("windspeed_10m") or []
    for idx, ts in enumerate(h_times):
        if "T" not in str(ts):
            continue
        d_part, t_part = str(ts).split("T", 1)
        try:
            hr = int(t_part.split(":")[0])
        except ValueError:
            continue
        hourly_by_date.setdefault(d_part, {})[hr] = (
            float(h_temps[idx]) if idx < len(h_temps) and h_temps[idx] is not None else 0.0,
            int(h_probs[idx]) if idx < len(h_probs) and h_probs[idx] is not None else 0,
            float(h_mms[idx]) if idx < len(h_mms) and h_mms[idx] is not None else 0.0,
            float(h_winds[idx]) if idx < len(h_winds) and h_winds[idx] is not None else 0.0,
        )

    lines = [f"🌦️ *Prognoză meteo detaliată — {loc_label}:*", ""]
    matched_any = False

    # Open-Meteo uses real current calendar dates; if system/requested year differs slightly, match by delta from today_be if exact date missing
    for offset in range(n_days):
        want_d = target_start + timedelta(days=offset)
        want_iso = want_d.isoformat()
        idx_d = None
        if want_iso in d_times:
            idx_d = d_times.index(want_iso)
        else:
            # Fallback: map relative offset from today_be onto Open-Meteo's returned forecast window
            rel = (want_d - today_be).days
            if 0 <= rel < len(d_times):
                idx_d = rel
        if idx_d is None:
            continue

        matched_any = True
        api_iso = d_times[idx_d]
        wcode = (daily.get("weathercode") or [0])[idx_d]
        icon, desc = _wmo_weather_ro(wcode)
        tmin = (daily.get("temperature_2m_min") or [0])[idx_d]
        tmax = (daily.get("temperature_2m_max") or [0])[idx_d]
        rain_mm = (daily.get("precipitation_sum") or [0])[idx_d] or 0.0
        rain_prob = (daily.get("precipitation_probability_max") or [0])[idx_d] or 0
        wind_max = (daily.get("windspeed_10m_max") or [0])[idx_d] or 0.0

        wd_ro = WEEKDAYS_RO[want_d.weekday()]
        lines.append(f"{icon} *{wd_ro} {want_d.strftime('%d.%m.%Y')}* — {desc}")
        lines.append(f"• 🌡️ Min *{tmin:.1f}°C* / Max *{tmax:.1f}°C* · 🌧️ {rain_mm:.1f} mm ({rain_prob}%) · 💨 {wind_max:.0f} km/h")

        # Workday hourly breakdown (07:00, 10:00, 13:00, 16:00)
        h_map = hourly_by_date.get(api_iso) or {}
        slot_parts = []
        morning_min = tmin
        for hr in (7, 10, 13, 16):
            if hr in h_map:
                tp, pr, mm, _ = h_map[hr]
                if hr in (7, 10):
                    morning_min = min(morning_min, tp)
                slot_parts.append(f"{hr:02d}h: {tp:.0f}°C ({pr}%)")
        if slot_parts:
            lines.append("• ⏰ " + " · ".join(slot_parts))

        # Davide Chape operational alert (Chape & PUR)
        alerts = []
        if tmin <= 0 or morning_min < 2.0:
            alerts.append("❄️ *Atenție îngheț (sub 2°C)* — risc pentru șapă/PUR dacă nu e spațiu închis/încălzit!")
        if rain_mm >= 4.0 or rain_prob >= 70:
            alerts.append("🌧️ *Ploaie probabilă* — verifică accesul camionului și protecția materialelor.")
        if wind_max >= 50:
            alerts.append("💨 *Vânt puternic* — atenție la folie/protecții.")
        if not alerts:
            alerts.append("✅ *Condiții bune pentru turnare șapă & izolație.*")
        lines.append("• " + " ".join(alerts))
        lines.append("")

    if not matched_any:
        return f"⚠️ Prognoza meteo detaliată este disponibilă pe următoarele 14 zile (data cerută este prea departe)."
    return "\n".join(lines).strip()


def handle_check_client(db: Session, org_id: str, client_query: str, admin_name: str) -> str:
    """Fuzzy client lookup across Client + WorkOrder tables, plus recent-clients overview when asked generally."""
    from sqlalchemy import or_
    from app.services.voice_quote_service import match_existing_client

    q_raw = (client_query or "").strip()
    q_low = q_raw.lower()
    is_generic_list = (
        not q_raw
        or q_low in ("toti", "toți", "noi", "clienti", "clienți", "clienti noi", "clienți noi", "ultimii", "lista", "listă", "all")
    )
    if is_generic_list:
        total_c = db.query(Client).filter(Client.organization_id == org_id).count()
        recent_c = db.query(Client).filter(
            Client.organization_id == org_id,
        ).order_by(Client.created_at.desc()).limit(10).all()
        if not recent_c:
            return f"Nu sunt clienți înregistrați încă în baza de date."
        lines = [f"👥 *Avem {total_c} clienți în bază.* Ultimii {len(recent_c)} adăugați:", ""]
        for c in recent_c:
            wo_cnt = db.query(WorkOrder).filter(
                WorkOrder.organization_id == org_id,
                or_(WorkOrder.client_id == c.id, WorkOrder.client_name.ilike(f"%{c.name}%")),
                WorkOrder.status.notin_(["deleted", "cancelled"]),
            ).count()
            ct_tag = "B2B" if c.client_type in ("juridica", "pj") else "PF"
            ph = f" · {c.phone}" if c.phone else ""
            lines.append(f"• *{c.name}* ({ct_tag}{ph}) — {wo_cnt} devize/lucrări")
        return "\n".join(lines)

    client, meta = match_existing_client(db, org_id, {"client_name": q_raw})
    if not client:
        # Fallback: search directly in WorkOrder.client_name / WorkOrder.title (for clients that exist on quotes/planning without a Client profile yet!)
        wo_matches = db.query(WorkOrder).filter(
            WorkOrder.organization_id == org_id,
            or_(WorkOrder.client_name.ilike(f"%{q_raw}%"), WorkOrder.title.ilike(f"%{q_raw}%")),
            WorkOrder.status.notin_(["deleted", "cancelled"]),
        ).order_by(WorkOrder.created_at.desc()).limit(5).all()
        if wo_matches:
            first_w = wo_matches[0]
            disp_name = first_w.client_name if first_w.client_name and first_w.client_name != "None" else (first_w.title or q_raw)
            lines = [f"Am găsit *{len(wo_matches)} devize/lucrări* pentru *{disp_name}*:", ""]
            if first_w.client_phone:
                lines.append(f"📞 {first_w.client_phone}")
            if first_w.client_email:
                lines.append(f"📧 {first_w.client_email}")
            lines.append("")
            for w in wo_matches:
                d_s = w.start_date.strftime("%d.%m.%Y") if w.start_date else (w.approximate_date or "fără dată")
                qno = w.quote_number or "—"
                addr_s = re.sub(r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(w.site_address or ""), flags=re.IGNORECASE).strip() or "—"
                lines.append(f"• *{qno}* ({d_s}) — {addr_s} [{w.status}]")
            return "\n".join(lines)
        return f"Nu am găsit niciun client sau deviz care să semene cu *„{q_raw}”* în baza de date."

    pref = db.query(PricingSetting).filter(
        PricingSetting.organization_id == org_id,
        PricingSetting.client_id == client.id,
    ).first()

    recent_wos = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        or_(WorkOrder.client_id == client.id, WorkOrder.client_name.ilike(f"%{client.name}%")),
        WorkOrder.status.notin_(["deleted", "cancelled"]),
    ).order_by(WorkOrder.created_at.desc()).limit(5).all()

    fuzzy_note = f" _(potrivit din „{q_raw}”)_" if meta.get("match_type") == "fuzzy" else ""
    lines = [
        f"Fișa clientului *{client.name}*{fuzzy_note}:",
        "",
    ]
    c_type = "Firmă (B2B)" if client.client_type in ("juridica", "pj") else "Persoană fizică"
    lines.append(f"🏷️ {c_type} · Limbă: *{(client.preferred_language or 'fr').upper()}*" + (f" · TVA: {client.cui}" if client.cui else ""))
    if client.phone:
        lines.append(f"📞 {client.phone}")
    if client.email:
        lines.append(f"📧 {client.email}")
    if client.address:
        lines.append(f"📍 {client.address}")

    if pref:
        lines.append(
            f"⭐ *Tarife preferențiale active:* Chape {pref.base_price_sqm:g} €/m² "
            f"(>{getattr(pref, 'base_large_threshold_sqm', 250):g} m²: {getattr(pref, 'base_price_sqm_large', 12):g} €), "
            f"+{pref.extra_thickness_price_per_cm:g} €/cm, Fibre {pref.fiber_price_sqm:g} €/m², "
            f"Plasă {pref.metal_mesh_price_sqm:g} €/m², Folie {pref.plastic_foil_price_sqm:g} €/m²"
        )
    else:
        lines.append("💶 Tarife: Standard Davide Chape")

    if recent_wos:
        lines.append("")
        lines.append(f"📋 *Ultimele {len(recent_wos)} devize / lucrări:*")
        for w in recent_wos:
            d_s = w.start_date.strftime("%d.%m.%Y") if w.start_date else (w.approximate_date or "fără dată")
            qno = w.quote_number or "—"
            addr_s = re.sub(r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(w.site_address or ""), flags=re.IGNORECASE).strip() or "—"
            p_s = f" · {float(w.estimated_price):,.0f} €" if (w.estimated_price and str(w.estimated_price).replace(".", "", 1).isdigit()) else ""
            lines.append(f"• *{qno}* ({d_s}) — {addr_s}{p_s} [{w.status}]")
    else:
        lines.append("\n📋 Nu are încă devize sau lucrări înregistrate.")
    return "\n".join(lines)


def handle_check_pending_quotes(db: Session, org_id: str, admin_name: str) -> str:
    """Lists active unscheduled quotes in DEVIS EN ATTENTE."""
    wos = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.is_quote == True,
        WorkOrder.status.in_(["draft", "pending", "confirmed"]),
        WorkOrder.start_date == None,
    ).order_by(WorkOrder.created_at.desc()).limit(15).all()

    if not wos:
        return f"Super, {admin_name}! ✅ Nu avem niciun deviz neprogramat în *Devize în așteptare*."

    lines = [
        f"Da, {admin_name}! Avem *{len(wos)} devize în așteptare* (neprogramate încă în Planning):",
        "",
    ]
    for idx, w in enumerate(wos[:10], 1):
        qno = w.quote_number or "—"
        cname = w.client_name or w.title or "Client"
        vols = w.volumes if isinstance(w.volumes, list) else []
        m2 = sum(float(v.get("quantity") or 0) for v in vols if isinstance(v, dict))
        d_s = w.approximate_date or "fără dată"
        p_s = f" · {float(w.estimated_price):,.0f} € HT" if (w.estimated_price and str(w.estimated_price).replace(".", "", 1).isdigit()) else ""
        lines.append(f"{idx}. *{qno}* — *{cname}* · {m2:g} m²{p_s} (dorit: {d_s})")
    if len(wos) > 10:
        lines.append(f"\n_...și încă {len(wos) - 10} devize în aplicație._")
    return "\n".join(lines)


def handle_quick_price_estimate(db: Session, org_id: str, extracted: dict, admin_name: str) -> str:
    """Instant official price + sand/cement/volume calculator WITHOUT saving any draft or WorkOrder."""
    from app.services.voice_quote_service import (
        match_existing_client,
        geocode_and_distance,
        compute_draft_pricing_and_volumes,
    )

    surfaces = [s for s in (extracted.get("surfaces") or []) if float(s.get("surface") or 0) > 0]
    isolations = [i for i in (extracted.get("isolations") or []) if float(i.get("surface") or 0) > 0]
    if not surfaces and not isolations:
        return f"{admin_name}, spune-mi suprafața și grosimea (ex: _„cât costă 150 m² șapă de 8 cm la 140 km?”_) și îți calculez pe loc!"

    matched_client = None
    if extracted.get("client_name"):
        matched_client, _ = match_existing_client(db, org_id, extracted)
        if matched_client and not extracted.get("client_type") and matched_client.client_type:
            extracted["client_type"] = matched_client.client_type

    dist_km = float(extracted.get("distance_km") or 0.0)
    addr_label = None
    if dist_km <= 0 and extracted.get("site_address"):
        fmt_addr, _, _, dist_km = geocode_and_distance(db, org_id, extracted.get("site_address"))
        addr_label = fmt_addr

    summary_num, _, _ = compute_draft_pricing_and_volumes(db, org_id, extracted, matched_client, dist_km)

    total_chape_m2 = sum(float(s.get("surface") or 0) for s in surfaces)
    total_chape_m3 = sum((float(s.get("surface") or 0) * float(s.get("thickness") or 6)) / 100.0 for s in surfaces)
    sand_t = round(total_chape_m3 * 1.6, 1)
    cement_t = round(total_chape_m3 * 0.20, 2)  # standard ~200 kg/m³

    c_note = f" (tarif preferențial *{matched_client.name}*)" if summary_num.get("has_preferential_pricing") and matched_client else ""
    lines = [f"Sigur, {admin_name}! Calcul rapid oficial{c_note}:", ""]

    for s in surfaces:
        opts = ["Fibre"]
        if s.get("has_mesh"):
            opts.append("Plasă")
        if s.get("has_foil"):
            opts.append("Folie")
        lines.append(f"📐 *Chape:* {float(s['surface']):g} m² × {float(s.get('thickness') or 6):g} cm · {', '.join(opts)}")
    for iso in isolations:
        itype = str(iso.get("type") or "pur").upper()
        lines.append(f"🧱 *Isolation {itype}:* {float(iso['surface']):g} m² × {float(iso.get('thickness') or 3):g} cm")

    if dist_km > 0:
        loc_s = f" ({addr_label})" if addr_label else ""
        tr_s = f" → transport *{summary_num['truck_cost']:g} €*" if summary_num.get("truck_cost", 0) > 0 else " → transport inclus"
        lines.append(f"🚚 *Distanță:* {dist_km:.0f} km{loc_s}{tr_s}")

    if total_chape_m2 > 0:
        grue_hint = " · ⚠️ *Necesită Grue* (>18 T/camion)" if sand_t > 18.1 else " · ✅ încape într-un camion"
        lines.append(f"🪨 *Materiale estimate:* ~*{sand_t:g} T nisip* · ~*{cement_t:g} T ciment* ({total_chape_m3:.1f} m³){grue_hint}")

    if summary_num["total_net"] > 0:
        lines.append(
            f"💶 *Preț oficial:* *{summary_num['total_net']:,.2f} € HT* · *{summary_num['total_gross']:,.2f} € TTC* (TVA {summary_num['vat_rate']:g}%)"
        )
    lines.append("\n_Dacă vrei să facem deviz oficial din asta, spune-mi numele clientului și adresa!_")
    return "\n".join(lines)


def handle_check_month_stats(db: Session, org_id: str, target_month_str: Optional[str], admin_name: str) -> str:
    """Read-only monthly production & quote summary."""
    today = get_local_today()
    y, m = today.year, today.month
    if target_month_str and re.match(r"^\d{4}-\d{2}", str(target_month_str)):
        try:
            y = int(str(target_month_str)[:4])
            m = int(str(target_month_str)[5:7])
        except ValueError:
            pass
    start_d = date(y, m, 1)
    end_d = date(y + 1, 1, 1) if m == 12 else date(y, m + 1, 1)

    wos = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.start_date >= start_d,
        WorkOrder.start_date < end_d,
        WorkOrder.status.notin_(["deleted", "cancelled"]),
    ).all()

    tot_m2 = 0.0
    tot_sand_kg = 0.0
    tot_net = 0.0
    for w in wos:
        vols = w.volumes if isinstance(w.volumes, list) else []
        wo_m2 = sum(float(v.get("quantity") or 0) for v in vols if isinstance(v, dict))
        if wo_m2 <= 0 and w.actual_surface_m2:
            wo_m2 = float(w.actual_surface_m2)
        tot_m2 += wo_m2
        if w.route_sand_kg:
            tot_sand_kg += float(w.route_sand_kg)
        elif wo_m2 > 0:
            tot_sand_kg += wo_m2 * float(w.actual_thickness_cm or 6) * 16.0
        try:
            if w.estimated_price:
                tot_net += float(str(w.estimated_price).replace(",", "."))
        except ValueError:
            pass

    m_lbl = f"{MONTHS_RO[m]} {y}"
    if not wos:
        return f"Da, {admin_name}! Pe *{m_lbl}* nu sunt lucrări programate în baza de date."
    return (
        f"Da, {admin_name}! Situația pe *{m_lbl}*:\n\n"
        f"📋 *Lucrări programate:* {len(wos)}\n"
        f"📐 *Suprafață totală:* {round(tot_m2, 1):,.1f} m²\n"
        f"🪨 *Nisip total estimat:* {round(tot_sand_kg / 1000.0, 1):,.1f} T\n"
        f"💶 *Valoare estimată HT:* {tot_net:,.0f} €"
    )


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(math.sqrt(a)), 1)


def handle_check_sand_stations(
    db: Session,
    org_id: str,
    location_query: Optional[str],
    lat: Optional[float],
    lng: Optional[float],
    admin_name: str,
) -> str:
    """Finds the top 3 nearest Belgian sand stations from saas_app.logistic_sand_stations."""
    from app.services.voice_quote_service import geocode_and_distance

    ref_label = location_query or "locația ta"
    if (lat is None or lng is None) and location_query:
        fmt_addr, lat, lng, _ = geocode_and_distance(db, org_id, location_query)
        if fmt_addr:
            ref_label = fmt_addr

    if lat is None or lng is None:
        return (
            f"{admin_name}, spune-mi orașul/adresa sau trimite locația din WhatsApp (*📎 → Locație*) "
            f"și îți dau imediat cele mai apropiate 3 stații de nisip cu prețuri!"
        )

    stations = db.query(LogisticSandStation).filter(
        LogisticSandStation.organization_id == org_id,
        LogisticSandStation.latitude.isnot(None),
        LogisticSandStation.longitude.isnot(None),
    ).all()
    if not stations:
        return f"{admin_name}, nu am găsit stații de nisip cu coordonate în baza de date."

    ranked = []
    for st in stations:
        d_km = _haversine_km(float(lat), float(lng), float(st.latitude), float(st.longitude))
        ranked.append((d_km, st))
    ranked.sort(key=lambda x: x[0])

    lines = [f"Da, {admin_name}! Cele mai apropiate stații de nisip față de *{ref_label}*:", ""]
    for idx, (d_km, st) in enumerate(ranked[:3], 1):
        price_s = f" · 💶 *{st.price_per_ton:g} €/T*" if st.price_per_ton else ""
        addr_s = f"\n   📍 {st.address}" if st.address else ""
        lines.append(f"{idx}. *{st.name}* — ~{d_km:g} km{price_s}{addr_s}")
        lines.append(f"   🗺️ https://maps.google.com/?q={st.latitude},{st.longitude}")
    return "\n".join(lines)


def find_work_order_by_ref(
    db: Session,
    org_id: str,
    quote_number: Optional[str] = None,
    client_query: Optional[str] = None,
) -> Optional[WorkOrder]:
    """
    Finds the most relevant active WorkOrder by DEV number (handles '006', '6', 'DEV006',
    'DEV-0006', 'DEV2027-0006') or fuzzy client name.
    """
    if quote_number:
        qclean = re.sub(r"[^A-Z0-9-]", "", str(quote_number).upper())
        if qclean:
            wo = db.query(WorkOrder).filter(
                WorkOrder.organization_id == org_id,
                WorkOrder.quote_number.ilike(f"%{qclean}%"),
                WorkOrder.status != "deleted",
            ).order_by(WorkOrder.created_at.desc()).first()
            if wo:
                return wo
        # Trailing-sequence match: "DEV006" / "006" / "6" -> "%-0006" (matches DEV2027-0006!)
        m_num = re.search(r"(\d{1,5})$", qclean or str(quote_number))
        if m_num:
            num_int = int(m_num.group(1))
            if num_int > 0:
                padded = f"{num_int:04d}"
                wo = db.query(WorkOrder).filter(
                    WorkOrder.organization_id == org_id,
                    WorkOrder.quote_number.ilike(f"%-{padded}"),
                    WorkOrder.status != "deleted",
                ).order_by(WorkOrder.created_at.desc()).first()
                if wo:
                    return wo
                wo = db.query(WorkOrder).filter(
                    WorkOrder.organization_id == org_id,
                    WorkOrder.quote_number.ilike(f"%{padded}"),
                    WorkOrder.status != "deleted",
                ).order_by(WorkOrder.created_at.desc()).first()
                if wo:
                    return wo

    if client_query:
        from app.services.voice_quote_service import match_existing_client

        client, _ = match_existing_client(db, org_id, {"client_name": client_query})
        if client:
            wo = db.query(WorkOrder).filter(
                WorkOrder.organization_id == org_id,
                WorkOrder.client_id == client.id,
                WorkOrder.status.notin_(["deleted", "cancelled"]),
            ).order_by(WorkOrder.created_at.desc()).first()
            if wo:
                return wo
        # Fallback by client_name substring
        wo = db.query(WorkOrder).filter(
            WorkOrder.organization_id == org_id,
            WorkOrder.client_name.ilike(f"%{client_query.strip()}%"),
            WorkOrder.status.notin_(["deleted", "cancelled"]),
        ).order_by(WorkOrder.created_at.desc()).first()
        if wo:
            return wo
    return None


def format_work_order_status_ro(db: Session, wo: WorkOrder, admin_name: str) -> str:
    team_name = "Neatribuită"
    if wo.assigned_team_id:
        tm = db.query(Team).filter(Team.id == wo.assigned_team_id).first()
        if tm:
            team_name = tm.name
    vols = wo.volumes if isinstance(wo.volumes, list) else []
    m2 = sum(float(v.get("quantity") or 0) for v in vols if isinstance(v, dict))
    d_s = wo.start_date.strftime("%d.%m.%Y") if wo.start_date else f"dorit {wo.approximate_date or '—'}"
    p_s = f"{float(wo.estimated_price):,.2f} € HT" if (wo.estimated_price and str(wo.estimated_price).replace(".", "", 1).isdigit()) else "—"
    conf_s = "✅ Confirmat de client" if wo.confirmed_at else "⏳ Neconfirmat încă"
    return (
        f"Da, {admin_name}! Uite detaliile pentru *{wo.quote_number or wo.title}*:\n\n"
        f"👤 *{wo.client_name or 'Client'}*" + (f" · 📞 {wo.client_phone}" if wo.client_phone else "") + "\n"
        f"📍 {wo.site_address or '—'}\n"
        f"📐 {m2:g} m² · 💶 {p_s}\n"
        f"📅 {d_s} · 👷 {team_name}\n"
        f"📌 Status: *{wo.status}* · {conf_s}\n"
        f"🔗 https://davidechape.pontaj.app/admin/work-orders/{wo.id}"
    )


def strip_repeated_greeting(text: str) -> str:
    """Strips repeated 'Bună dimineața/ziua/seara, Name!' prefixes during an ongoing chat."""
    if not text:
        return text
    cleaned = re.sub(
        r"^(?:bun[aă]\s+(?:diminea[tț]a|ziua|seara)|salut)(?:,\s*[A-Za-zĂÂÎȘȚăâîșț]+)?[!.,:\s—-]+",
        "",
        text.strip(),
        flags=re.IGNORECASE,
    ).strip()
    if cleaned:
        return cleaned[0].upper() + cleaned[1:]
    return text


def compute_optimal_day_route(
    db: Session,
    org_id: str,
    target_date_str: str,
    filter_team: Optional[Team] = None,
    assign_all_to_team: Optional[Team] = None,
    start_hour: int = 7,
) -> Optional[dict]:
    """
    Computes an optimal geographic execution order per team for `target_date_str`
    starting from the organization's primary LogisticBase (nearest-neighbor route).
    - If `assign_all_to_team` is given, groups ALL active jobs on that day under that team
      and includes `assigned_team_id` in `updates`.
    - If `filter_team` is given and has 0 jobs already assigned, falls back to all unassigned jobs on that day.
    """
    if not target_date_str or not re.match(r"^\d{4}-\d{2}-\d{2}$", str(target_date_str)):
        return None
    try:
        target_d = date.fromisoformat(str(target_date_str))
    except ValueError:
        return None

    from sqlalchemy import or_
    base_q = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.start_date == target_d,
        WorkOrder.status.notin_(["cancelled", "deleted", "completed"]),
        or_(WorkOrder.is_invoiced.is_(None), WorkOrder.is_invoiced == False),
    )
    if assign_all_to_team:
        orders = base_q.all()
    elif filter_team:
        orders = base_q.filter(WorkOrder.assigned_team_id == filter_team.id).all()
        if not orders:
            # Fallback: include unassigned / all jobs on that day so we don't wrongly say "0 jobs"
            orders = base_q.filter(WorkOrder.assigned_team_id == None).all() or base_q.all()
            assign_all_to_team = filter_team
    else:
        orders = base_q.all()

    if not orders:
        return {
            "date": target_d.isoformat(),
            "date_display": target_d.strftime("%d.%m.%Y"),
            "weekday_ro": WEEKDAYS_RO[target_d.weekday()],
            "groups": [],
            "updates": [],
        }

    # Primary base coordinates (fallback Gooik HQ: 50.793, 4.115)
    base = db.query(LogisticBase).filter(
        LogisticBase.organization_id == org_id,
        LogisticBase.latitude.isnot(None),
        LogisticBase.longitude.isnot(None),
    ).first()
    base_lat = float(base.latitude) if base and base.latitude is not None else 50.793
    base_lng = float(base.longitude) if base and base.longitude is not None else 4.115
    base_name = base.name if base and base.name else "Baza Davide Chape"

    team_ids = list({w.assigned_team_id for w in orders if w.assigned_team_id})
    teams_map = {}
    if team_ids:
        for t in db.query(Team).filter(Team.id.in_(team_ids)).all():
            teams_map[t.id] = t.name

    # Group orders by team (or all under `assign_all_to_team`)
    by_team: Dict[str, List[WorkOrder]] = {}
    if assign_all_to_team:
        by_team[assign_all_to_team.name] = list(orders)
    else:
        for w in orders:
            t_lbl = teams_map.get(w.assigned_team_id) or "Neatribuite"
            by_team.setdefault(t_lbl, []).append(w)

    groups_out = []
    updates_out = []
    # Planning grid maps each full hour (07:00, 08:00, 09:00, ...) to 1 consecutive vertical cell (una sub alta, fără goluri!)
    next_slot_hour = max(6, min(18, int(start_hour or 7)))

    for team_lbl, team_wos in sorted(by_team.items()):
        # Exact shortest-route TSP (base -> stop1 -> ... -> stopN -> base) for <= 7 stops; nearest-neighbor fallback above
        with_coords = [w for w in team_wos if w.site_latitude is not None and w.site_longitude is not None]
        no_coords = [w for w in team_wos if w.site_latitude is None or w.site_longitude is None]
        ordered = []

        if 1 <= len(with_coords) <= 7:
            best_perm = None
            best_total = 1e12
            for perm in itertools.permutations(with_coords):
                tot = 0.0
                c_la, c_lo = base_lat, base_lng
                for w in perm:
                    tot += _haversine_km(c_la, c_lo, float(w.site_latitude), float(w.site_longitude))
                    c_la, c_lo = float(w.site_latitude), float(w.site_longitude)
                # Prefer finishing closer to base too (closed loop minimizes total truck km)
                tot += _haversine_km(c_la, c_lo, base_lat, base_lng)
                if tot < best_total:
                    best_total = tot
                    best_perm = perm
            c_la, c_lo = base_lat, base_lng
            for w in best_perm:
                d = _haversine_km(c_la, c_lo, float(w.site_latitude), float(w.site_longitude))
                ordered.append((w, round(d * 1.25, 1)))
                c_la, c_lo = float(w.site_latitude), float(w.site_longitude)
        else:
            remaining = list(with_coords)
            c_la, c_lo = base_lat, base_lng
            while remaining:
                best_idx = min(
                    range(len(remaining)),
                    key=lambda idx: _haversine_km(c_la, c_lo, float(remaining[idx].site_latitude), float(remaining[idx].site_longitude)),
                )
                chosen = remaining.pop(best_idx)
                d = _haversine_km(c_la, c_lo, float(chosen.site_latitude), float(chosen.site_longitude))
                ordered.append((chosen, round(d * 1.25, 1)))
                c_la, c_lo = float(chosen.site_latitude), float(chosen.site_longitude)

        for w in no_coords:
            ordered.append((w, None))

        # Stack consecutive full-hour Planning slots (07:00, 08:00, 09:00...) so cards sit directly one under another with ZERO empty gaps!
        group_items = []
        for pos, (w, leg_km) in enumerate(ordered, 1):
            hh = min(20, next_slot_hour)
            suggested_time = f"{hh:02d}:00"
            next_slot_hour += 1
            vols = w.volumes if isinstance(w.volumes, list) else []
            m2 = sum(float(v.get("quantity") or 0) for v in vols if isinstance(v, dict))
            if m2 <= 0 and w.actual_surface_m2:
                m2 = float(w.actual_surface_m2)
            addr_short = re.sub(r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(w.site_address or ""), flags=re.IGNORECASE).strip() or "—"
            group_items.append({
                "pos": pos,
                "id": w.id,
                "quote_number": w.quote_number,
                "client_name": (w.client_name if w.client_name and w.client_name != "None" else (w.title or "Client")),
                "address": addr_short,
                "m2": round(m2, 1),
                "leg_km": leg_km,
                "old_time": w.start_time or "08:00",
                "suggested_time": suggested_time,
            })
            upd_entry = {"work_order_id": w.id, "start_time": suggested_time}
            if assign_all_to_team:
                upd_entry["assigned_team_id"] = assign_all_to_team.id
                upd_entry["assigned_team_name"] = assign_all_to_team.name
            updates_out.append(upd_entry)

        groups_out.append({"team_name": team_lbl, "items": group_items})

    return {
        "date": target_d.isoformat(),
        "date_display": target_d.strftime("%d.%m.%Y"),
        "weekday_ro": WEEKDAYS_RO[target_d.weekday()],
        "base_name": base_name,
        "assigned_team_name": assign_all_to_team.name if assign_all_to_team else None,
        "groups": groups_out,
        "updates": updates_out,
    }


def build_route_plan_from_screenshot_order(
    db: Session,
    org_id: str,
    target_date_str: str,
    ordered_jobs: List[dict],
    assign_team: Optional[Team] = None,
    start_hour: int = 7,
) -> Optional[dict]:
    """
    Matches an ordered list of jobs extracted from a screenshot (e.g. Wappy day list) against
    active WorkOrders on `target_date_str` (plus pending unscheduled quotes), preserving the
    EXACT visual order from the screenshot and stacking consecutive hourly slots (07:00, 08:00, 09:00...).
    """
    if not target_date_str or not re.match(r"^\d{4}-\d{2}-\d{2}$", str(target_date_str)):
        return None
    try:
        target_d = date.fromisoformat(str(target_date_str))
    except ValueError:
        return None

    import unicodedata
    from sqlalchemy import or_

    _STOP = {
        "rue", "straat", "avenue", "laan", "steenweg", "chaussee", "chaussée",
        "belgium", "belgique", "belgie", "chape", "flex", "plus", "srl", "bv",
        "nv", "sprl", "bvba", "de", "la", "du", "des", "van", "het", "een", "les",
        "der", "den", "sur", "team",
    }

    def _norm_tok(val: str) -> set:
        s = unicodedata.normalize("NFKD", str(val or "").lower())
        s = "".join(c for c in s if not unicodedata.combining(c))
        toks = re.findall(r"[a-z0-9]{2,}", s)
        return {t for t in toks if len(t) >= 3 and t not in _STOP}

    def _wo_m2(w: WorkOrder) -> float:
        vols = w.volumes if isinstance(w.volumes, list) else []
        m2 = sum(float(v.get("quantity") or 0) for v in vols if isinstance(v, dict))
        if m2 <= 0 and w.actual_surface_m2:
            m2 = float(w.actual_surface_m2)
        return round(m2, 1)

    scheduled_wos = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.start_date == target_d,
        WorkOrder.status.notin_(["cancelled", "deleted", "completed"]),
        or_(WorkOrder.is_invoiced.is_(None), WorkOrder.is_invoiced == False),
    ).all()

    pending_wos = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.start_date.is_(None),
        WorkOrder.status.in_(["draft", "pending", "confirmed"]),
        or_(WorkOrder.is_invoiced.is_(None), WorkOrder.is_invoiced == False),
    ).order_by(
        (WorkOrder.approximate_date == target_d.isoformat()).desc(),
        WorkOrder.created_at.desc(),
    ).limit(60).all()

    candidates = list(scheduled_wos) + list(pending_wos)
    used_ids = set()
    matched_wos: List[WorkOrder] = []
    unmatched_items: List[dict] = []

    for idx, raw_item in enumerate(ordered_jobs or [], 1):
        if not isinstance(raw_item, dict):
            continue
        blob_all = " ".join([
            str(raw_item.get("ref_code") or ""),
            str(raw_item.get("quote_number") or ""),
            str(raw_item.get("client_name") or ""),
            str(raw_item.get("address") or ""),
            str(raw_item.get("postal_code") or ""),
            str(raw_item.get("city") or ""),
            str(raw_item.get("notes") or ""),
        ])
        m_ref = re.search(r"\b(P2\d{5})\b", blob_all, flags=re.IGNORECASE)
        ref_code = m_ref.group(1).upper() if m_ref else ""
        m_qno = re.search(r"\b(DEV\d{4}-\d{3,5})\b", blob_all, flags=re.IGNORECASE)
        qno_item = m_qno.group(1).upper() if m_qno else ""
        m_pc = re.search(r"\b([1-9]\d{3})\b", f"{raw_item.get('postal_code') or ''} {raw_item.get('address') or ''}")
        postal_code = m_pc.group(1) if m_pc else ""

        addr_toks = _norm_tok(f"{raw_item.get('address') or ''} {raw_item.get('city') or ''}")
        client_toks = _norm_tok(raw_item.get("client_name") or "")
        try:
            surf_val = float(raw_item.get("surface_m2") or 0)
        except (TypeError, ValueError):
            surf_val = 0.0

        best_wo = None
        best_score = 0
        for wo in candidates:
            if wo.id in used_ids:
                continue
            score = 0
            wo_text_meta = " ".join([
                str(wo.access_notes or ""),
                str(getattr(wo, "notes", "") or ""),
                str(wo.title or ""),
                str(wo.site_address or ""),
            ])
            wo_addr_s = str(wo.site_address or "")
            wo_addr_toks = _norm_tok(wo_addr_s)
            wo_cl_toks = _norm_tok(f"{wo.client_name or ''} {wo.access_notes or ''} {getattr(wo, 'notes', '') or ''} {wo.title or ''}")

            if ref_code and ref_code.lower() in wo_text_meta.lower():
                score += 100
            if qno_item and str(wo.quote_number or "").upper() == qno_item:
                score += 100
            if postal_code and re.search(rf"\b{postal_code}\b", wo_addr_s):
                score += 35
            addr_overlap = len(addr_toks & wo_addr_toks)
            if addr_overlap:
                score += min(60, addr_overlap * 15)
            cl_overlap = len(client_toks & wo_cl_toks)
            if cl_overlap:
                score += min(30, cl_overlap * 15)
            if surf_val > 0:
                wm2 = _wo_m2(wo)
                if wm2 > 0 and abs(wm2 - surf_val) <= max(3.0, 0.08 * surf_val):
                    score += 15
            if wo.start_date == target_d or str(wo.approximate_date or "") == target_d.isoformat():
                score += 10

            if score > best_score:
                best_score = score
                best_wo = wo

        if best_wo and best_score >= 25:
            used_ids.add(best_wo.id)
            matched_wos.append(best_wo)
        else:
            lbl = (
                str(raw_item.get("address") or "").strip()
                or str(raw_item.get("city") or "").strip()
                or str(raw_item.get("client_name") or "").strip()
                or ref_code
                or f"Lucrarea #{idx}"
            )
            unmatched_items.append({
                "pos": idx,
                "label": lbl,
                "ref_code": ref_code or None,
                "surface_m2": surf_val if surf_val > 0 else None,
            })

    if not matched_wos:
        return {
            "date": target_d.isoformat(),
            "date_display": target_d.strftime("%d.%m.%Y"),
            "weekday_ro": WEEKDAYS_RO[target_d.weekday()],
            "assigned_team_name": assign_team.name if assign_team else None,
            "groups": [],
            "updates": [],
            "unmatched_items": unmatched_items,
            "source": "screenshot",
        }

    team_ids = list({w.assigned_team_id for w in (matched_wos + scheduled_wos) if w.assigned_team_id})
    teams_map = {}
    if team_ids:
        for t in db.query(Team).filter(Team.id.in_(team_ids)).all():
            teams_map[t.id] = t.name

    # Preserve exact screenshot order per team (or all under `assign_team`)
    by_team: Dict[str, List[Tuple[WorkOrder, bool]]] = {}
    touched_team_ids = set()
    if assign_team:
        by_team[assign_team.name] = [(w, False) for w in matched_wos]
    else:
        for w in matched_wos:
            t_lbl = teams_map.get(w.assigned_team_id) or "Neatribuite"
            if w.assigned_team_id:
                touched_team_ids.add(w.assigned_team_id)
            by_team.setdefault(t_lbl, []).append((w, False))

    # Append remaining already-scheduled jobs on target_d for the same team(s) so none are dropped
    for w_ex in scheduled_wos:
        if w_ex.id in used_ids:
            continue
        if assign_team:
            by_team[assign_team.name].append((w_ex, True))
        elif w_ex.assigned_team_id in touched_team_ids:
            t_lbl = teams_map.get(w_ex.assigned_team_id) or "Neatribuite"
            by_team.setdefault(t_lbl, []).append((w_ex, True))

    groups_out = []
    updates_out = []
    for team_lbl, wo_pairs in sorted(by_team.items()):
        next_slot_hour = max(6, min(18, int(start_hour or 7)))
        group_items = []
        for pos, (w, is_extra) in enumerate(wo_pairs, 1):
            hh = min(20, next_slot_hour)
            suggested_time = f"{hh:02d}:00"
            next_slot_hour += 1
            addr_short = re.sub(
                r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(w.site_address or ""), flags=re.IGNORECASE
            ).strip() or "—"
            group_items.append({
                "pos": pos,
                "id": w.id,
                "quote_number": w.quote_number,
                "client_name": (w.client_name if w.client_name and w.client_name != "None" else (w.title or "Client")),
                "address": addr_short,
                "m2": _wo_m2(w),
                "leg_km": None,
                "old_time": w.start_time or "—",
                "suggested_time": suggested_time,
                "extra_existing": is_extra,
                "from_pending": w.start_date is None,
            })
            upd_entry: dict = {"work_order_id": w.id, "start_time": suggested_time}
            if assign_team:
                upd_entry["assigned_team_id"] = assign_team.id
                upd_entry["assigned_team_name"] = assign_team.name
            if w.start_date is None:
                upd_entry["start_date"] = target_d.isoformat()
            updates_out.append(upd_entry)
        groups_out.append({"team_name": team_lbl, "items": group_items})

    return {
        "date": target_d.isoformat(),
        "date_display": target_d.strftime("%d.%m.%Y"),
        "weekday_ro": WEEKDAYS_RO[target_d.weekday()],
        "assigned_team_name": assign_team.name if assign_team else None,
        "groups": groups_out,
        "updates": updates_out,
        "unmatched_items": unmatched_items,
        "source": "screenshot",
    }


def find_duplicate_work_order(
    db: Session,
    org_id: str,
    item_data: dict,
) -> Optional[dict]:
    """
    Strictly detects if a work-sheet / quote upload (single or batch) matches an ALREADY EXISTING
    non-deleted, non-cancelled WorkOrder in Planning or Devize în așteptare.
    - Rule 1 (100% deterministic): identical Wappy reference code (P2xxxxx)
    - Rule 2 (strict anti-false-positive): same date (or recent 14d if undated) + same surface m² (±5% / ±2 m²)
      + same address (<=150m GPS OR same Belgian postal code + street/house-number overlap OR >=0.72 address similarity).
    """
    if not isinstance(item_data, dict):
        return None

    import unicodedata
    from difflib import SequenceMatcher

    def _norm_addr(val: str) -> str:
        s = unicodedata.normalize("NFKD", str(val or "").lower())
        s = "".join(c for c in s if not unicodedata.combining(c))
        s = re.sub(r",\s*(belgie|belgique|belgium)\s*$", "", s, flags=re.IGNORECASE)
        s = re.sub(r"[^a-z0-9]+", " ", s).strip()
        return s

    _ADDR_STOP = {
        "rue", "straat", "avenue", "laan", "steenweg", "chaussee", "boulevard",
        "place", "plein", "weg", "route", "belgium", "belgique", "belgie",
        "de", "la", "du", "des", "van", "het", "een", "les", "der", "den", "sur",
    }

    def _addr_tokens(val: str) -> set:
        return {t for t in _norm_addr(val).split() if len(t) >= 3 and not t.isdigit() and t not in _ADDR_STOP}

    def _house_numbers(val: str) -> set:
        norm = _norm_addr(val)
        nums = set()
        for tok in norm.split():
            if re.match(r"^\d{1,4}[a-z]?$", tok):
                # Ignore 4-digit Belgian postal codes (1000..9999) when matching house numbers
                if re.match(r"^[1-9]\d{3}$", tok):
                    continue
                nums.add(tok)
        return nums

    def _wo_m2(w: WorkOrder) -> float:
        vols = w.volumes if isinstance(w.volumes, list) else []
        m2 = sum(float(v.get("quantity") or 0) for v in vols if isinstance(v, dict))
        if m2 <= 0 and w.actual_surface_m2:
            m2 = float(w.actual_surface_m2)
        return round(m2, 1)

    ref_blob = " ".join([
        str(item_data.get("ref_code") or ""),
        str(item_data.get("notes") or ""),
        str(item_data.get("site_address") or ""),
        str(item_data.get("resolved_address") or ""),
    ])
    m_ref = re.search(r"\b(P2\d{5})\b", ref_blob, flags=re.IGNORECASE)
    ref_code = m_ref.group(1).upper() if m_ref else ""

    addr_str = str(item_data.get("resolved_address") or item_data.get("site_address") or "").strip()
    item_lat = item_data.get("site_latitude")
    item_lng = item_data.get("site_longitude")
    try:
        item_lat_f = float(item_lat) if item_lat is not None else None
        item_lng_f = float(item_lng) if item_lng is not None else None
    except (TypeError, ValueError):
        item_lat_f, item_lng_f = None, None

    raw_date = str(item_data.get("approximate_date") or item_data.get("start_date") or "").strip()
    target_date_str = raw_date if re.match(r"^\d{4}-\d{2}-\d{2}$", raw_date) else ""

    item_m2 = (
        sum(float(s.get("surface") or 0) for s in (item_data.get("surfaces") or []) if isinstance(s, dict))
        + sum(float(i.get("surface") or 0) for i in (item_data.get("isolations") or []) if isinstance(i, dict))
    )

    if not ref_code and (not addr_str or item_m2 <= 0):
        return None

    item_norm_addr = _norm_addr(addr_str)
    item_pc_m = re.search(r"\b([1-9]\d{3})\b", addr_str)
    item_pc = item_pc_m.group(1) if item_pc_m else ""
    item_addr_toks = _addr_tokens(addr_str)
    item_house_nums = _house_numbers(addr_str)
    today_d = get_local_today()
    recent_cutoff = datetime.utcnow() - timedelta(days=14)

    candidates = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.status.notin_(["cancelled", "deleted"]),
    ).order_by(WorkOrder.created_at.desc()).limit(250).all()

    matched_wo = None
    reason = ""

    for wo in candidates:
        wo_meta_blob = " ".join([
            str(wo.access_notes or ""),
            str(getattr(wo, "notes", "") or ""),
            str(wo.title or ""),
            str(wo.site_address or ""),
        ])
        # Rule 1: Exact Wappy reference code (P2xxxxx)
        if ref_code and ref_code.lower() in wo_meta_blob.lower():
            matched_wo = wo
            reason = f"referință Wappy identică ({ref_code})"
            break

        # Rule 2: Same date + same surface m² + same address
        if not addr_str or item_m2 <= 0:
            continue

        wo_m2 = _wo_m2(wo)
        if wo_m2 <= 0 or abs(wo_m2 - item_m2) > max(2.0, 0.05 * item_m2):
            continue

        if target_date_str:
            wo_sd = wo.start_date.isoformat() if wo.start_date else ""
            wo_ad = str(wo.approximate_date or "").strip()
            same_date = (wo_sd == target_date_str) or (wo_ad == target_date_str)
        else:
            wo_created = getattr(wo, "created_at", None)
            if wo_created is not None:
                wc_naive = wo_created.replace(tzinfo=None) if getattr(wo_created, "tzinfo", None) else wo_created
                same_date = (wc_naive >= recent_cutoff) or bool(wo.start_date and wo.start_date >= today_d)
            else:
                same_date = bool(wo.start_date and wo.start_date >= today_d)
        if not same_date:
            continue

        wo_addr_s = str(wo.site_address or "").strip()
        if not wo_addr_s:
            continue
        wo_norm_addr = _norm_addr(wo_addr_s)
        wo_pc_m = re.search(r"\b([1-9]\d{3})\b", wo_addr_s)
        wo_pc = wo_pc_m.group(1) if wo_pc_m else ""
        wo_addr_toks = _addr_tokens(wo_addr_s)
        wo_house_nums = _house_numbers(wo_addr_s)

        same_address = False
        # Guard against matching two different houses on the same street (e.g. 63B vs 67)
        house_conflict = bool(item_house_nums and wo_house_nums and not (item_house_nums & wo_house_nums))
        if item_lat_f is not None and item_lng_f is not None and wo.site_latitude is not None and wo.site_longitude is not None:
            try:
                dist_km = _haversine_km(item_lat_f, item_lng_f, float(wo.site_latitude), float(wo.site_longitude))
                if dist_km <= 0.15 and not house_conflict:
                    same_address = True
            except (TypeError, ValueError):
                pass
        if not same_address and not house_conflict:
            tok_overlap = len(item_addr_toks & wo_addr_toks)
            if item_pc and wo_pc and item_pc == wo_pc and tok_overlap >= 1:
                if (item_house_nums & wo_house_nums) or tok_overlap >= 2:
                    same_address = True
            if not same_address and tok_overlap >= 2:
                sim = SequenceMatcher(None, item_norm_addr, wo_norm_addr).ratio()
                if sim >= 0.72:
                    same_address = True

        if same_address:
            matched_wo = wo
            reason = "aceeași adresă, dată și suprafață"
            break

    if not matched_wo:
        return None

    team_name = None
    if matched_wo.assigned_team_id:
        tm_obj = db.query(Team).filter(Team.id == matched_wo.assigned_team_id).first()
        if tm_obj and tm_obj.name:
            team_name = tm_obj.name

    st_low = str(matched_wo.status or "").lower()
    if st_low == "completed":
        where_lbl = "finalizată (Completed)"
    elif st_low == "planning" or matched_wo.start_date is not None:
        where_lbl = "în Planning"
    else:
        where_lbl = "în Devize în așteptare"

    addr_short = re.sub(
        r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(matched_wo.site_address or ""), flags=re.IGNORECASE
    ).strip() or "—"

    return {
        "wo": matched_wo,
        "work_order_id": matched_wo.id,
        "quote_number": matched_wo.quote_number or str(matched_wo.id)[:8],
        "client_name": matched_wo.client_name or "Client",
        "status": matched_wo.status,
        "where_lbl": where_lbl,
        "date_display": matched_wo.start_date.strftime("%d.%m.%Y") if matched_wo.start_date else (matched_wo.approximate_date or "fără dată"),
        "start_time": matched_wo.start_time,
        "team_name": team_name,
        "address": addr_short,
        "m2": _wo_m2(matched_wo),
        "reason": reason,
    }


def format_duplicate_wo_line(dup: dict) -> str:
    """Formats a concise 1-line summary of an already-existing WorkOrder for duplicate alerts."""
    tm_part = f" · 👷 {dup['team_name']}" if dup.get("team_name") else ""
    hr_part = f" ({dup['start_time']})" if dup.get("start_time") else ""
    dt_tm_str = f" pe *{dup['date_display']}*{hr_part}{tm_part}" if dup.get("date_display") else tm_part
    return (
        f"*{dup['quote_number']}* ({dup['client_name']}) — deja *{dup['where_lbl']}*{dt_tm_str} · "
        f"{dup['m2']:g} m² · {dup['address']}"
    )


def format_optimal_route_ro(route_plan: dict, admin_name: str) -> str:
    if not route_plan or not route_plan.get("groups"):
        return f"Nu am găsit lucrări programate pe *{route_plan['date_display'] if route_plan else 'această dată'}* ca să optimizez traseul."

    lines = [
        f"🗺️ *Ordinea optimă a lucrărilor pe {route_plan['date_display']} ({route_plan['weekday_ro']})* _(pornire de la {route_plan['base_name']})_:",
        "",
    ]
    for grp in route_plan["groups"]:
        lines.append(f"👷 *{grp['team_name']}:*")
        for it in grp["items"]:
            km_s = f" · ~{it['leg_km']:g} km" if it.get("leg_km") is not None else ""
            m2_s = f" · {it['m2']:g} m²" if it["m2"] > 0 else ""
            q_tag = f" ({it['quote_number']})" if it.get("quote_number") else ""
            lines.append(f"{it['pos']}. *{it['suggested_time']}* — *{it['client_name']}*{q_tag} ({it['address']}{km_s}{m2_s})")
        lines.append("")

    lines.append("👉 Spune *„Aranjează-le așa”* sau *„OK”* dacă vrei să actualizez orele exact în această ordine în Planning.")
    return "\n".join(lines)


def handle_daily_briefing(
    db: Session,
    org_id: str,
    target_date_str: Optional[str],
    admin_name: str,
) -> str:
    """
    One-tap comprehensive operational briefing for Davide Chape Belgium:
      - Scheduled sites, total m² & sand tonnage, free teams, Grue overload alerts
      - Live Belgian frost/rain alert (< 3°C) via Open-Meteo for the day's sites (or Gooik HQ)
      - Pending & unread quotes count
      - Unread client chat messages waiting for an admin reply
      - Vehicles with documents expiring within 30 days
    """
    import httpx
    from app.models import WorkOrderMessage, Vehicle
    from app.services.voice_quote_service import get_date_planning_summary

    today = get_local_today()
    target_d = today
    if target_date_str and re.match(r"^\d{4}-\d{2}-\d{2}$", str(target_date_str)):
        try:
            target_d = date.fromisoformat(str(target_date_str))
        except ValueError:
            pass

    dp = get_date_planning_summary(db, org_id, target_d.isoformat()) or {
        "date": target_d.isoformat(),
        "date_display": target_d.strftime("%d.%m.%Y"),
        "weekday_ro": WEEKDAYS_RO[target_d.weekday()],
        "jobs_count": 0,
        "total_m2": 0.0,
        "total_sand_tons": 0.0,
        "jobs": [],
        "grue_overloads": [],
    }
    jobs = dp.get("jobs") or []
    all_chape_teams = _get_non_grue_active_teams(db, org_id)
    booked_lower = {
        str(j.get("team_name") or "").lower()
        for j in jobs
        if j.get("team_name") and j.get("team_name") != "Neatribuită"
    }
    free_names = [
        re.sub(r"^echip[aă]\s*", "", t.name, flags=re.IGNORECASE).strip()
        for t, _ in all_chape_teams
        if t.name.lower() not in booked_lower
    ]

    lines = [
        f"📋 *Briefing operațional — {dp['date_display']} ({dp['weekday_ro']})*",
        "",
    ]

    # 1. Planning & Logistics
    if dp["jobs_count"] == 0:
        free_s = f" · 🟢 Libere: {', '.join(free_names)}" if free_names else ""
        lines.append(f"📅 *Planning:* Zi liberă (0 lucrări planificate){free_s}")
    else:
        lines.append(
            f"📅 *Planning:* *{dp['jobs_count']} lucrări* · *{dp['total_m2']:g} m²* · *{dp['total_sand_tons']:g} T nisip*"
        )
        for idx, j in enumerate(jobs[:6], 1):
            q_tag = f" ({j['quote_number']})" if j.get("quote_number") else ""
            lines.append(f"   {idx}. *{j['client_name']}*{q_tag} — {j['address']} ({j['start_time']}) · {j['team_name']}")
        if len(jobs) > 6:
            lines.append(f"   _...și încă {len(jobs) - 6} lucrări_")
        if free_names:
            lines.append(f"   🟢 *Echipe libere:* {', '.join(free_names)}")
        else:
            lines.append("   🔴 *Toate echipele sunt ocupate*")

    overloads = dp.get("grue_overloads") or []
    if overloads:
        for ov in overloads:
            lines.append(
                f"⚠️ *Alerte Grue:* {ov['team_name']} ({ov['load_tons']:g} T / {ov['capacity_tons']:g} T · +{ov['deficit_tons']:g} T)"
            )

    # 2. Live Weather & Frost Risk (< 3°C)
    wx_lat, wx_lng, wx_lbl = 50.793, 4.115, "Gooik / Belgia"
    try:
        if jobs:
            first_wo = db.query(WorkOrder).filter(
                WorkOrder.organization_id == org_id,
                WorkOrder.start_date == target_d,
                WorkOrder.site_latitude.isnot(None),
                WorkOrder.site_longitude.isnot(None),
            ).first()
            if first_wo:
                wx_lat = float(first_wo.site_latitude)
                wx_lng = float(first_wo.site_longitude)
                addr_s = re.sub(r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(first_wo.site_address or ""), flags=re.IGNORECASE).strip()
                if addr_s:
                    wx_lbl = addr_s[:42]
        delta_days = (target_d - today).days
        if 0 <= delta_days <= 12:
            r_wx = httpx.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": wx_lat,
                    "longitude": wx_lng,
                    "daily": "weathercode,temperature_2m_min,temperature_2m_max,precipitation_sum",
                    "timezone": "Europe/Brussels",
                    "start_date": target_d.isoformat(),
                    "end_date": target_d.isoformat(),
                },
                timeout=4.5,
            )
            if r_wx.status_code == 200:
                d_wx = (r_wx.json().get("daily") or {})
                tmin = (d_wx.get("temperature_2m_min") or [None])[0]
                tmax = (d_wx.get("temperature_2m_max") or [None])[0]
                rain = (d_wx.get("precipitation_sum") or [0])[0] or 0
                wcode = (d_wx.get("weathercode") or [0])[0]
                icon_w, desc_w = _wmo_weather_ro(int(wcode or 0))
                if tmin is not None and tmax is not None:
                    frost_tag = " · ❄️ *RISC ÎNGHEȚ (<3°C)!*" if float(tmin) < 3.0 else ""
                    rain_tag = f" · 🌧️ {float(rain):.1f} mm" if float(rain) >= 1.0 else ""
                    lines.append(
                        f"{icon_w} *Meteo ({wx_lbl}):* {float(tmin):.0f}°C … {float(tmax):.0f}°C ({desc_w}){rain_tag}{frost_tag}"
                    )
    except Exception:
        pass

    # 3. Pending & Unread Quotes
    try:
        pending_wos = db.query(WorkOrder).filter(
            WorkOrder.organization_id == org_id,
            WorkOrder.is_quote == True,
            WorkOrder.status.in_(["draft", "pending", "confirmed"]),
        ).all()
        total_pending = len(pending_wos)
        unread_pending = sum(1 for w in pending_wos if not getattr(w, "is_read", True))
        unread_part = f" (*{unread_pending} necitite*)" if unread_pending > 0 else ""
        lines.append(f"📄 *Devize în așteptare:* *{total_pending}*{unread_part}")
    except Exception:
        pass

    # 4. Unread Client Chat Messages
    try:
        unread_msgs = (
            db.query(WorkOrderMessage, WorkOrder)
            .join(WorkOrder, WorkOrderMessage.work_order_id == WorkOrder.id)
            .filter(
                WorkOrder.organization_id == org_id,
                WorkOrderMessage.sender == "client",
                WorkOrderMessage.is_read == False,
                WorkOrderMessage.message != "[reaction]",
            )
            .order_by(WorkOrderMessage.created_at.desc())
            .limit(20)
            .all()
        )
        if unread_msgs:
            client_names = []
            for _m, w in unread_msgs:
                cn = (w.client_name or "Client").strip()
                if cn and cn not in client_names:
                    client_names.append(cn)
            names_s = f" ({', '.join(client_names[:3])}{'…' if len(client_names) > 3 else ''})" if client_names else ""
            lines.append(f"💬 *Mesaje clienți necitite:* *{len(unread_msgs)}*{names_s}")
        else:
            lines.append("💬 *Mesaje clienți necitite:* 0")
    except Exception:
        pass

    # 5. Fleet Expiring Documents (next 30 days)
    try:
        horizon = today + timedelta(days=30)
        vehs = db.query(Vehicle).filter(Vehicle.organization_id == org_id).all()
        exp_items = []
        doc_fields = [
            ("itp_expiry", "ITP"),
            ("insurance_expiry", "Asigurare"),
            ("rca_expiry", "RCA"),
            ("tachograph_expiry", "Tahograf"),
        ]
        for v in vehs:
            plate = getattr(v, "license_plate", None) or getattr(v, "name", None) or "Vehicul"
            for attr, lbl in doc_fields:
                dt_val = getattr(v, attr, None)
                if dt_val:
                    d_only = dt_val.date() if hasattr(dt_val, "date") else dt_val
                    if isinstance(d_only, date) and d_only <= horizon:
                        exp_items.append(f"{plate} ({lbl} {d_only.strftime('%d.%m')})")
        if exp_items:
            lines.append(f"🚛 *Documente auto expiră/expirate:* {', '.join(exp_items[:3])}")
    except Exception:
        pass

    return "\n".join(lines)


def format_help_message_ro(admin_name: str) -> str:
    greet = get_time_greeting_ro()
    return (
        f"{greet}, {admin_name}! 👋 Sunt asistentul tău *Davide Chape* din mașină — vorbește natural (vocal sau text) și mă ocup imediat:\n\n"
        f"📝 *Devize & Comenzi rapide:*\n"
        f"• _„Vreau un deviz pentru Jean Dupont, șapă 140 cu 7, fibră, Bruxelles”_\n"
        f"• _„Client nou Andrei Chiperi”_ (scris) + vocal cu restul detaliilor\n"
        f"• _„Isoflex șapă 120 cu 8 marți 15 feb, Gent, pune direct în planning la Badea”_\n"
        f"• _„Pune-l în devize în așteptare”_ / _„Adresa unde mă aflu acuma”_ (+ 📎 Locație)\n\n"
        f"📅 *Planning & Echipe:*\n"
        f"• _„Ce avem pe 18 februarie?”_ / _„Ce lucrări are Badea joi?”_\n"
        f"• _„Cum stăm săptămâna viitoare?”_ / _„Cine e liber mâine?”_\n"
        f"• _„Câte devize avem în așteptare?”_ / _„Mută-l pe DEV2027-0005 pe 20 feb la Petrea”_\n\n"
        f"💶 *Calcule, Clienți & Logistică:*\n"
        f"• _„Cât costă 150 m² șapă de 8 cm cu plasă la 140 km?”_\n"
        f"• _„Cât nisip și ciment intră la 200 m² cu 7 cm?”_\n"
        f"• _„Ce tarif are Isoflex?”_ / _„Dă-mi PDF-ul lui Jean Dupont”_\n"
        f"• _„Unde e cea mai apropiată stație de nisip lângă Gent?”_\n"
        f"• _„Câți m² am făcut luna asta?”_"
    )
