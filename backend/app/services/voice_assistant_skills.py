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
from datetime import date, timedelta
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
            lines.append(f"{idx}. *{j['client_name']}* — {j['address']} ({j['start_time']})")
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
        lines.append(f"{idx}. *{j['client_name']}* — {j['address']} ({j['start_time']})")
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


def handle_check_client(db: Session, org_id: str, client_query: str, admin_name: str) -> str:
    """Fuzzy client lookup: contact details, preferential pricing, and last 5 quotes/orders."""
    from app.services.voice_quote_service import match_existing_client

    if not (client_query or "").strip():
        return f"{admin_name}, spune-mi numele clientului pe care să-l caut (ex: _„ce știm de Isoflex?”_)."

    client, meta = match_existing_client(db, org_id, {"client_name": client_query})
    if not client:
        return f"{admin_name}, nu am găsit niciun client care să semene cu *„{client_query}”* în baza de date."

    pref = db.query(PricingSetting).filter(
        PricingSetting.organization_id == org_id,
        PricingSetting.client_id == client.id,
    ).first()

    recent_wos = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.client_id == client.id,
        WorkOrder.status.notin_(["deleted", "cancelled"]),
    ).order_by(WorkOrder.created_at.desc()).limit(5).all()

    fuzzy_note = f" _(potrivit din „{client_query}”)_" if meta.get("match_type") == "fuzzy" else ""
    lines = [
        f"Da, {admin_name}! Uite fișa clientului *{client.name}*{fuzzy_note}:",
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

    base_q = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.start_date == target_d,
        WorkOrder.status.notin_(["cancelled", "deleted"]),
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

        # Assign realistic staggered start times starting at 07:30 (based on travel + m² execution)
        cur_minutes = 7 * 60 + 30  # 07:30
        group_items = []
        for pos, (w, leg_km) in enumerate(ordered, 1):
            hh = min(18, cur_minutes // 60)
            mm = (cur_minutes % 60) // 15 * 15
            suggested_time = f"{hh:02d}:{mm:02d}"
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
            # Advance clock: ~35 min setup/cleanup + ~1.1 min/m² + travel
            exec_min = max(60, int(35 + m2 * 1.1))
            travel_min = int((leg_km or 25) * 1.1) if pos < len(ordered) else 0
            cur_minutes += exec_min + travel_min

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
            lines.append(f"{it['pos']}. *{it['suggested_time']}* — *{it['client_name']}* ({it['address']}{km_s}{m2_s})")
        lines.append("")

    lines.append("👉 Spune *„Aranjează-le așa”* sau *„OK”* dacă vrei să actualizez orele exact în această ordine în Planning.")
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
