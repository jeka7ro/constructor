"""
admin_work_orders.py — API pentru Comenzi de Lucru (Work Orders) B2B
Acces protejat — doar adminii autentificați ai organizației pot opera.
"""

import secrets
import os
import uuid
from datetime import datetime
from typing import Optional, List, Dict, Any, Union
from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, File, Form, Body, Query, BackgroundTasks
from fastapi.responses import FileResponse
from pydantic import BaseModel, model_validator
from sqlalchemy.orm import Session, joinedload
from sqlalchemy import or_, and_, desc, func
import re

from app.database import get_db
from app.models import WorkOrder, WorkOrderAcknowledgement, WorkOrderCheckin, WorkOrderPhoto, WorkOrderMessage, Organization, ConstructionSite, Client, Admin, TimesheetSegment, Timesheet, User, Team, Vehicle, WarehouseItem, WarehouseTransaction, PricingSetting
from app.api.admin_auth import get_current_admin
from app.services.billtobox import send_invoice_to_billtobox
from app.services.pdf_generator import generate_invoice_pdf
from app.storage import get_file_url
from datetime import date as date_today_import
from sqlalchemy import func
from app.services.audit_service import log_audit
import logging
import threading

logger = logging.getLogger(__name__)

# Cache global thread-safe pentru geocodare și distanțe
_distance_matrix_cache = {}
_distance_matrix_lock = threading.Lock()

_global_geo_cache = {}
_global_geo_lock = threading.Lock()

def _geocode_address_cached(address: str):
    if not address or len(address.strip()) < 2:
        return None
    clean_addr = address.strip()
    key = clean_addr.lower()
    with _global_geo_lock:
        if key in _global_geo_cache:
            return _global_geo_cache[key]
    api_key = os.getenv("GOOGLE_MAPS_API_KEY")
    if api_key:
        try:
            import requests
            res = requests.get(
                "https://maps.googleapis.com/maps/api/geocode/json",
                params={"address": clean_addr, "key": api_key, "region": "be"},
                timeout=5
            )
            data = res.json()
            if data.get("status") == "OK" and data.get("results"):
                loc = data["results"][0]["geometry"]["location"]
                result = (float(loc["lat"]), float(loc["lng"]))
                with _global_geo_lock:
                    _global_geo_cache[key] = result
                return result
        except Exception:
            pass
    try:
        import requests
        resp = requests.get(
            "https://nominatim.openstreetmap.org/search",
            params={
                "q": clean_addr,
                "format": "json",
                "limit": 1,
                "countrycodes": "be,nl,fr,lu,de,ro"
            },
            headers={"User-Agent": "DavideChapeWorkOrders/1.0"},
            timeout=5
        )
        if resp.status_code == 200:
            items = resp.json()
            if isinstance(items, list) and len(items) > 0:
                result = (float(items[0]["lat"]), float(items[0]["lon"]))
                with _global_geo_lock:
                    _global_geo_cache[key] = result
                return result
    except Exception:
        pass
    # Negative cache: dacă atât Google cât și Nominatim nu au găsit adresa, salvăm None ca să nu o re-apelăm în buclă
    with _global_geo_lock:
        _global_geo_cache[key] = None
    return None


def sync_work_order_reservations(db: Session, org_id: str, old_materials: list, new_materials: list):
    """Calculeaza diferenta de materiale si ajusteaza reserved_quantity in Magazie."""
    from collections import defaultdict
    deltas = defaultdict(float)
    
    for m in old_materials:
        name = (m.get("name") or "").strip().lower()
        if name:
            try: deltas[name] -= float(m.get("quantity") or 0)
            except: pass
            
    for m in new_materials:
        name = (m.get("name") or "").strip().lower()
        if name:
            try: deltas[name] += float(m.get("quantity") or 0)
            except: pass
            
    for name, delta in deltas.items():
        if delta == 0: continue
        item = db.query(WarehouseItem).filter(WarehouseItem.organization_id == org_id, func.lower(WarehouseItem.name) == name).first()
        if item:
            item.reserved_quantity += delta
            if item.reserved_quantity < 0: item.reserved_quantity = 0.0

def consume_work_order_materials(db: Session, org_id: str, materials: list, wo_title: str, admin_id: str):
    """Scade definitiv materialele din stocul total, elibereaza rezervarea si creeaza tranzactie OUT."""
    for m in materials:
        name = (m.get("name") or "").strip().lower()
        try: qty = float(m.get("quantity") or 0)
        except: qty = 0
        if not name or qty <= 0: continue
            
        item = db.query(WarehouseItem).filter(WarehouseItem.organization_id == org_id, func.lower(WarehouseItem.name) == name).first()
        if item:
            item.total_quantity -= qty
            if item.total_quantity < 0: item.total_quantity = 0.0
            item.reserved_quantity -= qty
            if item.reserved_quantity < 0: item.reserved_quantity = 0.0
                
            tx = WarehouseTransaction(
                item_id=item.id, transaction_type="OUT", quantity=qty,
                date=datetime.utcnow().date(), operated_by_id=str(admin_id),
                notes=f"Consum lucrare finalizată: {wo_title}"
            )
            db.add(tx)

router = APIRouter()

# ──────────────────────────────────────────────────────────────────────────────
# Schemas
# ──────────────────────────────────────────────────────────────────────────────

class WorkOrderCreate(BaseModel):
    title: Optional[str] = None
    notes: Optional[str] = None
    start_date: Optional[str] = None
    start_time: Optional[str] = None
    duration_days: Optional[int] = None
    deadline_date: Optional[str] = None
    # Locație
    site_id: Optional[str] = None
    site_address: Optional[str] = None
    site_latitude: Optional[float] = None
    site_longitude: Optional[float] = None
    # Client
    client_id: Optional[str] = None
    client_name: Optional[str] = None
    client_email: Optional[str] = None
    client_phone: Optional[str] = None
    client_language: Optional[str] = "fr"
    client_type: Optional[str] = "fizica"
    client_country: Optional[str] = "RO"
    client_contact_person: Optional[str] = None
    client_address: Optional[str] = None
    client_company_reg_number: Optional[str] = None
    client_company_vat: Optional[str] = None
    client_company_bank: Optional[str] = None
    client_company_iban: Optional[str] = None
    client_company_swift: Optional[str] = None
    is_quote: Optional[bool] = True
    work_type: Optional[str] = "new"
    use_vat: Optional[bool] = True
    
    # Conținut
    requirements: Optional[list] = []
    materials: Optional[list] = []
    volumes: Optional[list] = []
    # Alocare echipa si vehicul
    assigned_team_id: Optional[str] = None
    assigned_vehicle_id: Optional[str] = None
    min_photos_required: Optional[int] = 2
    # Note acces — cod intrare, etaj, apartament (vizibil echipei, nu clientului)
    access_notes: Optional[str] = None
    # Preț Estimativ
    estimated_price: Optional[Union[str, float, int]] = None
    is_auto_calculated: Optional[bool] = None
    route_distance_km: Optional[float] = None
    route_segments: Optional[list] = None
    # Devis / Quote
    is_quote: Optional[bool] = True
    approximate_date: Optional[str] = None
    status: Optional[str] = None
    prices: Optional[dict] = {}

    @model_validator(mode='before')
    @classmethod
    def clean_empty_strings(cls, values):
        if isinstance(values, dict):
            for k, v in list(values.items()):
                if isinstance(v, str):
                    stripped = v.strip()
                    if stripped == "":
                        values[k] = None
                    else:
                        values[k] = stripped
            if isinstance(values.get('estimated_price'), (float, int)):
                values['estimated_price'] = str(values['estimated_price'])
        return values

class WorkOrderUpdate(WorkOrderCreate):
    title: Optional[str] = None
    status: Optional[str] = None
    proforma_data: Optional[dict] = None
    send_notification: bool = False

def _serialize_audit_mode(wo) -> dict:
    # ── Recalcul server-side cu pricing_engine (sursa de adevăr) ──
    recalculated_net = None
    recalc_vat_rate = None
    recalculated_items = []
    try:
        from app.services.pricing_engine import calculate_quote_price
        if wo.volumes and len(wo.volumes) > 0:
            # Construiește payload din volumes
            surfaces_data = []
            isolations_data = []
            for vol in (wo.volumes or []):
                label = (vol.get('label') or '').lower()
                qty = float(vol.get('quantity') or 0)
                if qty <= 0:
                    continue
                if 'pur' in label or 'mousse' in label:
                    isolations_data.append({
                        'type': 'pur',
                        'surface': qty,
                        'thickness': float(vol.get('thickness') or 3),
                        'pur_aspiration': vol.get('pur_aspiration', False),
                        'pur_niveller': vol.get('pur_niveller', False),
                        'pur_poncage': vol.get('pur_poncage', False),
                        'pur_protection': vol.get('pur_protection', False),
                        'pur_aspiration_surface': vol.get('pur_aspiration_surface'),
                        'pur_niveller_surface': vol.get('pur_niveller_surface'),
                        'pur_poncage_surface': vol.get('pur_poncage_surface'),
                        'pur_protection_surface': vol.get('pur_protection_surface'),
                    })
                elif 'eps' in label or 'thermobeton' in label:
                    isolations_data.append({
                        'type': 'eps',
                        'surface': qty,
                        'thickness': float(vol.get('thickness') or 5),
                        'volume_m3': float(vol.get('volume_m3') or (qty * float(vol.get('thickness') or 5) / 100.0)),
                        'eps_surface': float(vol.get('eps_surface') or qty),
                    })
                else:
                    surfaces_data.append({
                        'surface': qty,
                        'thickness': float(vol.get('thickness') or 0),
                        'has_foil': vol.get('has_foil', False),
                        'has_mesh': vol.get('has_mesh', False),
                        'has_fiber': vol.get('has_fiber', False),
                        'has_duramint': vol.get('has_duramint', False),
                        'foil_surface': vol.get('foil_surface'),
                        'mesh_surface': vol.get('mesh_surface'),
                        'fiber_surface': vol.get('fiber_surface'),
                        'label': vol.get('label', '')
                    })
            
            pricing_data = dict(wo.prices) if wo.prices else {}
            
            # Fetch master pricing to use as fallback/etalon
            try:
                from sqlalchemy.orm import object_session
                db_session = object_session(wo)
                if db_session:
                    from app.models import PricingSetting
                    master_pricing = db_session.query(PricingSetting).filter(
                        PricingSetting.organization_id == wo.organization_id,
                        PricingSetting.client_id == (wo.client_id if wo.client_id else None)
                    ).first()
                    if not master_pricing and wo.client_id:
                        master_pricing = db_session.query(PricingSetting).filter(
                            PricingSetting.organization_id == wo.organization_id,
                            PricingSetting.client_id == None
                        ).first()
                    
                    if master_pricing:
                        master_dict = {c.name: getattr(master_pricing, c.name) for c in master_pricing.__table__.columns}
                        for k, v in master_dict.items():
                            # Sursa etalon: apply only if missing or empty in pricing_data
                            if k not in pricing_data or pricing_data[k] is None or pricing_data[k] == '':
                                pricing_data[k] = v
            except Exception as pe:
                print(f"Error fetching master pricing for audit: {pe}")
            
            # Mapare wo.prices (shorthand) -> pricing_engine (full names)
            field_map = {
                'base': 'base_price_sqm',
                'base_large': 'base_price_sqm_large',
                'base_threshold': 'base_large_threshold_sqm',
                'extra': 'extra_thickness_price_per_cm',
                'extra_large': 'extra_thickness_price_per_cm_large',
                'extra_threshold': 'extra_thickness_large_threshold_sqm',
                'standard_thickness': 'standard_thickness_cm',
                'foil': 'plastic_foil_price_sqm',
                'mesh': 'metal_mesh_price_sqm',
                'fiber': 'fiber_price_sqm',
                'fiber_large': 'fiber_price_sqm_large',
                'fiber_threshold': 'fiber_large_threshold_sqm',
            }
            for short, full in field_map.items():
                if short in pricing_data and full not in pricing_data:
                    pricing_data[full] = pricing_data[short]
            
            # Determinare client_type + work_type pt TVA
            client_type = 'fizica'
            if wo.client and hasattr(wo.client, 'client_type') and wo.client.client_type:
                client_type = wo.client.client_type
            
            payload = {
                'surfaces': surfaces_data,
                'isolations': isolations_data,
                'distance_km': float(pricing_data.get('distance_km', 0)),
                'work_type': wo.work_type or 'new',
                'client_type': client_type,
            }
            
            result = calculate_quote_price(payload, pricing_data)
            recalculated_net = round(result['total_net'], 2)
            recalc_vat_rate = result.get('vat_rate', 0)
            recalculated_items = result.get('items', [])
    except Exception as e:
        print(f"Audit recalc error for {wo.id}: {e}")
    
    return {
        "id": wo.id,
        "title": wo.title,
        "status": wo.status,
        "duration_days": getattr(wo, "duration_days", 1),
        "is_quote": bool(wo.is_quote),
        "approximate_date": wo.approximate_date,
        "created_at": str(wo.created_at) if wo.created_at else None,
        "start_date": str(wo.start_date) if wo.start_date else None,
        "client_name": wo.client_name or (wo.client.name if wo.client else None),
        "client_type": getattr(wo.client, "client_type", "juridica") if wo.client else "juridica",
        "prices": wo.prices or {},
        "volumes": wo.volumes or [],
        "actual_surface_m2": wo.actual_surface_m2,
        "actual_thickness_cm": wo.actual_thickness_cm,
        "route_distance_km": wo.route_distance_km,
        "work_type": wo.work_type,
        "estimated_price": wo.estimated_price,
        "recalculated_net": recalculated_net,
        "recalc_vat_rate": recalc_vat_rate,
        "recalculated_items": recalculated_items,
        "proforma_data": wo.proforma_data,
        "quote_number": wo.quote_number,
        "invoice_number": wo.invoice_number,
        "site_logistics": (wo.prices or {}).get("site_logistics") if isinstance(wo.prices, dict) else None,
        "source_system": wo.source_system
    }

def _get_history_since_last_date_change(wo: WorkOrder):
    hist = wo.date_history if isinstance(wo.date_history, list) else []
    last_change_idx = -1
    last_change_ts = None
    for idx, h in enumerate(hist):
        if isinstance(h, dict) and h.get("action") == "changed_by_admin":
            last_change_idx = idx
            last_change_ts = h.get("timestamp")
    current_hist = hist[last_change_idx + 1:] if last_change_idx >= 0 else hist
    return current_hist, last_change_ts


def _is_ts_after(ts_str: str, ref_ts_str: str) -> bool:
    if not ts_str:
        return False
    if not ref_ts_str:
        return True
    try:
        from datetime import datetime
        t1 = datetime.fromisoformat(str(ts_str).replace("Z", "").split("+")[0])
        t2 = datetime.fromisoformat(str(ref_ts_str).replace("Z", "").split("+")[0])
        return t1 >= t2
    except Exception:
        return str(ts_str) >= str(ref_ts_str)


def _extract_reminder_timestamps(wo: WorkOrder):
    p = wo.prices if isinstance(wo.prices, dict) else {}
    current_hist, last_change_ts = _get_history_since_last_date_change(wo)

    p_sent = p.get("reminder_sent_at")
    if p_sent and last_change_ts and not _is_ts_after(p_sent, last_change_ts):
        p_sent = None

    p_conf = p.get("reminder_confirmed_at")
    if p_conf and last_change_ts and not _is_ts_after(p_conf, last_change_ts):
        p_conf = None

    sent_at = p_sent or next(
        (h.get("timestamp") for h in reversed(current_hist) if isinstance(h, dict) and h.get("action") == "reminder_sent"),
        None
    )
    confirmed_at = p_conf or next(
        (h.get("timestamp") for h in reversed(current_hist) if isinstance(h, dict) and h.get("action") in ("confirmed_by_client", "confirmed_by_client_message", "confirmed_manually")),
        None
    )
    return sent_at, confirmed_at


def _reconcile_pending_reminders(wos: list, db: Session):
    """
    Checks work orders that have a sent reminder (reminder_sent_at) but are not yet marked confirmed.
    If the client replied with an affirmative confirmation message (e.g. 'Ok', 'Oui', 'Ja') via WhatsApp/Chat
    after reminder_sent_at (even if the production webhook attached the message to another WorkOrder sharing the same client phone),
    automatically marks the reminder as confirmed.
    """
    if not wos or db is None:
        return
    try:
        from sqlalchemy.orm.attributes import flag_modified
        from datetime import datetime, timedelta
        from app.services.translation_service import parse_client_reminder_reply

        pending = []
        for wo in wos:
            if wo.status in ("completed", "done", "cancelled", "deleted"):
                continue
            sent_at, confirmed_at = _extract_reminder_timestamps(wo)
            p_curr = wo.prices if isinstance(wo.prices, dict) else {}
            if sent_at and not confirmed_at and not p_curr.get("reminder_issue_type"):
                pending.append((wo, sent_at))

        if not pending:
            return

        mutated = False
        for wo, sent_at_str in pending:
            try:
                clean_ts = str(sent_at_str).replace("Z", "").split("+")[0]
                sent_dt = datetime.fromisoformat(clean_ts) - timedelta(seconds=5)
            except Exception:
                continue

            # Strictly scope reconciliation to messages belonging to THIS work order (prevent multi-site client contamination)
            client_msgs = db.query(WorkOrderMessage).filter(
                WorkOrderMessage.work_order_id == wo.id,
                WorkOrderMessage.sender == "client",
                WorkOrderMessage.created_at >= sent_dt
            ).order_by(WorkOrderMessage.created_at.desc()).all()

            for cm in client_msgs:
                parsed = parse_client_reminder_reply(cm.message, ref_date=wo.start_date)
                if parsed["intent"] == "confirm":
                    conf_iso = cm.created_at.isoformat() + "Z" if cm.created_at else (datetime.utcnow().isoformat() + "Z")
                    p_dict = dict(wo.prices or {}) if isinstance(wo.prices, dict) else {}
                    p_dict["reminder_confirmed_at"] = conf_iso
                    wo.prices = p_dict
                    flag_modified(wo, "prices")
                    mutated = True
                    break
                elif parsed["intent"] in ("reschedule", "cancel"):
                    issue_iso = cm.created_at.isoformat() + "Z" if cm.created_at else (datetime.utcnow().isoformat() + "Z")
                    p_dict = dict(wo.prices or {}) if isinstance(wo.prices, dict) else {}
                    p_dict["reminder_issue_type"] = parsed["intent"]
                    p_dict["reminder_issue_at"] = issue_iso
                    p_dict["reminder_issue_message"] = (cm.message or "").strip()[:200]
                    if parsed.get("requested_date_display"):
                        p_dict["reminder_requested_date"] = parsed["requested_date_display"]
                    wo.prices = p_dict
                    wo.reschedule_requested = True
                    flag_modified(wo, "prices")
                    mutated = True
                    break
        if mutated:
            db.commit()
    except Exception as e:
        print(f"Reminder reconciliation warning: {e}")


def _serialize_slim(wo: WorkOrder, partner_colors: dict = None) -> dict:
    partner_colors = partner_colors or {}
    """Versiune ultra-rapidă pentru planning — fără calcul preț, documente sau poze."""
    site_name = wo.site.name if wo.site else None
    client_display = wo.client_name or (wo.client.name if wo.client else None)
    reminder_sent_at, reminder_confirmed_at = _extract_reminder_timestamps(wo)
    return {
        "id": wo.id,
        "token": wo.token,
        "title": wo.title,
        "start_date": str(wo.start_date) if wo.start_date else None,
        "start_time": wo.start_time,
        "deadline_date": str(wo.deadline_date) if wo.deadline_date else None,
        "is_quote": bool(wo.is_quote),
        "approximate_date": wo.approximate_date,
        "work_type": getattr(wo, "work_type", None),
        "status": wo.status,
        "reschedule_requested": bool(getattr(wo, "reschedule_requested", False)),
        "reschedule_requested_date": str(wo.reschedule_requested_date) if getattr(wo, "reschedule_requested_date", None) else None,
        "duration_days": getattr(wo, "duration_days", 1),
        "source_system": wo.source_system,
        "site_id": wo.site_id,
        "site_name": site_name,
        "site_address": wo.site_address or (wo.site.address if wo.site else None),
        "site_latitude": float(wo.site_latitude) if wo.site_latitude is not None else (float(wo.site.latitude) if wo.site and wo.site.latitude else None),
        "site_longitude": float(wo.site_longitude) if wo.site_longitude is not None else (float(wo.site.longitude) if wo.site and wo.site.longitude else None),
        "client_id": wo.client_id,
        "client_name": client_display,
        "client_email": wo.client_email or (wo.client.email if wo.client else None),
        "client_phone": wo.client_phone or (wo.client.phone if wo.client else None),
        "client_type": wo.client.client_type if wo.client else (getattr(wo, "client_type", None) or "fizica"),
        "client_language": wo.client_language or (getattr(wo.client, 'preferred_language', None) if wo.client else None) or "fr",
        "client_color": partner_colors.get(wo.id) if partner_colors else None,
        "volumes": wo.volumes or [],
        "assigned_team_id": wo.assigned_team_id,
        "assigned_team_name": wo.assigned_team.name if wo.assigned_team else None,
        "assigned_team_color": wo.assigned_team.color if wo.assigned_team else None,
        "assigned_vehicle_id": wo.assigned_vehicle_id,
        "assigned_vehicle_name": wo.assigned_vehicle.name if wo.assigned_vehicle else None,
        "surface_area": getattr(wo, "surface_area", 0),
        "surface_m2": getattr(wo, "surface_m2", 0),
        "thickness": getattr(wo, "thickness", 0),
        "thickness_cm": getattr(wo, "thickness_cm", 0),
        "is_invoiced": bool(wo.is_invoiced),
        "quote_number": wo.quote_number,
        "invoice_number": wo.invoice_number,
        "site_logistics": (wo.prices or {}).get("site_logistics") if isinstance(wo.prices, dict) else None,
        "estimated_price": wo.estimated_price,
        "computed_total": None,  # nu se calculeaza in slim mode
        "documents": [],
        "photos": [],
        "proforma_data": wo.proforma_data,
        "prices": wo.prices or {},
        "date_history": wo.date_history or [],
        "reminder_sent_at": reminder_sent_at,
        "reminder_confirmed_at": reminder_confirmed_at,
        "distance_km": (wo.prices or {}).get("distance_km") if isinstance(wo.prices, dict) else None,
        "route_distance_km": wo.route_distance_km,
        "created_at": str(wo.created_at) if wo.created_at else None,
        "route_segments": wo.route_segments,
        "route_sand_kg": wo.route_sand_kg,
        "access_notes": wo.access_notes,
        "min_photos_required": wo.min_photos_required,
        "checkin_at": wo.checkin_at.isoformat() if wo.checkin_at else None,
        "checkout_at": wo.checkout_at.isoformat() if wo.checkout_at else None,
        "created_at": wo.created_at.isoformat() if wo.created_at else None,
        "updated_at": wo.updated_at.isoformat() if wo.updated_at else None,
        "read_by_admins": wo.read_by_admins or [],
    }


def _serialize_invoice_mode(wo: WorkOrder, partner_colors: dict = None, photo_meta: dict = None, client_pricing: dict = None) -> dict:
    partner_colors = partner_colors or {}
    pm = (photo_meta or {}).get(wo.id, {})
    """Versiune optimizată pentru pagina de facturare — include proforma_data, Peppol/Billtobox, date reale șef echipă, poze camion și tarife client."""
    site_name = wo.site.name if wo.site else None
    client_display = wo.client_name or (wo.client.name if wo.client else None)
    reminder_sent_at, reminder_confirmed_at = _extract_reminder_timestamps(wo)
    return {
        "id": wo.id,
        "token": wo.token,
        "title": wo.title,
        "work_type": wo.work_type,
        "start_date": str(wo.start_date) if wo.start_date else None,
        "start_time": wo.start_time,
        "deadline_date": str(wo.deadline_date) if wo.deadline_date else None,
        "approximate_date": wo.approximate_date,
        "is_quote": bool(wo.is_quote),
        "status": wo.status,
        "duration_days": getattr(wo, "duration_days", 1),
        "source_system": wo.source_system,
        "site_id": wo.site_id,
        "site_name": site_name,
        "site_address": wo.site_address or (wo.site.address if wo.site else None),
        "client_id": wo.client_id,
        "client_name": client_display,
        "client_email": wo.client_email or (wo.client.email if wo.client else None),
        "client_phone": wo.client_phone or (wo.client.phone if wo.client else None),
        "client_type": wo.client.client_type if wo.client else (getattr(wo, "client_type", None) or "fizica"),
        "client_country": (getattr(wo.client, "country", None) if wo.client else None) or "BE",
        "client_company_reg_number": getattr(wo.client, "reg_com", None) if wo.client else None,
        "client_company_vat": (getattr(wo.client, "cui", None) or getattr(wo.client, "company_vat", None)) if wo.client else None,
        "client_cui": getattr(wo.client, "cui", None) if wo.client else None,
        "client_reg_com": getattr(wo.client, "reg_com", None) if wo.client else None,
        "client_address": getattr(wo.client, "address", None) if wo.client else getattr(wo, "site_address", None),
        "assigned_team_id": wo.assigned_team_id,
        "assigned_team_name": wo.assigned_team.name if wo.assigned_team else None,
        "assigned_team_color": wo.assigned_team.color if wo.assigned_team else None,
        "volumes": wo.volumes or [],
        "has_foil": getattr(wo, "has_foil", False),
        "actual_has_foil": getattr(wo, "actual_has_foil", False),
        "has_mesh": getattr(wo, "has_mesh", False),
        "actual_has_mesh": getattr(wo, "actual_has_mesh", False),
        "has_fiber": getattr(wo, "has_fiber", False),
        "actual_has_fiber": getattr(wo, "actual_has_fiber", False),
        "surface_m2": getattr(wo, "surface_m2", None),
        "actual_surface_m2": wo.actual_surface_m2,
        "thickness_cm": getattr(wo, "thickness_cm", None),
        "actual_thickness_cm": wo.actual_thickness_cm,
        "actual_sand_quantity": getattr(wo, "actual_sand_quantity", None),
        "ai_sand_kg": getattr(wo, "ai_sand_kg", None),
        "ai_cement_kg": getattr(wo, "ai_cement_kg", None),
        "route_distance_km": getattr(wo, "route_distance_km", None),
        "route_sand_kg": getattr(wo, "route_sand_kg", None),
        "materials_consumed": getattr(wo, "materials_consumed", None) or [],
        "machine_photos_count": pm.get("machine_count", 0),
        "completion_photos_count": pm.get("completion_count", 0),
        "machine_photo_urls": pm.get("machine_urls", []),
        "effective_pricing": client_pricing,
        "is_invoiced": bool(wo.is_invoiced),
        "invoiced_at": wo.invoiced_at.isoformat() if getattr(wo, "invoiced_at", None) else None,
        "proforma_path": getattr(wo, "proforma_path", None),
        "proforma_issued_at": wo.proforma_issued_at.isoformat() if getattr(wo, "proforma_issued_at", None) else None,
        "pdf_path": getattr(wo, "pdf_path", None),
        "billtobox_status": getattr(wo, "billtobox_status", "none") or "none",
        "billtobox_sent_at": wo.billtobox_sent_at.isoformat() if getattr(wo, "billtobox_sent_at", None) else None,
        "billtobox_error": getattr(wo, "billtobox_error", None),
        "confirmed_at": reminder_confirmed_at or (wo.date_confirmed_at.isoformat() if getattr(wo, "date_confirmed_at", None) else None),
        "reminder_sent_at": reminder_sent_at,
        "reminder_confirmed_at": reminder_confirmed_at,
        "quote_number": wo.quote_number,
        "invoice_number": wo.invoice_number if wo.is_invoiced else None,
        "estimated_price": wo.estimated_price,
        "computed_total": None,
        "documents": [],
        "photos": [],
        "proforma_data": wo.proforma_data,
        "prices": wo.prices or {},
        "created_at": wo.created_at.isoformat() if wo.created_at else None,
        "updated_at": wo.updated_at.isoformat() if wo.updated_at else None,
        "read_by_admins": wo.read_by_admins or [],
    }


def _serialize(wo: WorkOrder, db: Session = None, force_recalc: bool = False, partner_colors: dict = None, pricing_map: dict = None, defer_commit: bool = False) -> dict:
    """Serializează un WorkOrder pentru răspuns JSON."""
    partner_colors = partner_colors or {}
    # ── CACHE FAST-PATH: lucrările mai vechi decât azi se servesc din snapshot ──
    from datetime import date as _date
    _today = _date.today()
    _is_past = wo.start_date is not None and wo.start_date < _today
    if not force_recalc and _is_past and getattr(wo, 'cached_snapshot', None):
        cached = dict(wo.cached_snapshot)
        cached['source_system'] = wo.source_system or 'manual'
        return cached
    # ─────────────────────────────────────────────────────────────────────────────

    # Incarca pricing live din setari (folosind pricing_map pre-încărcat în list_work_orders pentru 0 N+1 queries)
    wo_prices = dict(wo.prices or {})
    pricing = None
    if pricing_map is not None:
        client_key = wo.client_id if wo.client else None
        pricing = pricing_map.get(client_key) or pricing_map.get(None)
    elif db is not None:
        pricing = db.query(PricingSetting).filter(
            PricingSetting.organization_id == wo.organization_id,
            PricingSetting.client_id == (wo.client_id if wo.client else None)
        ).first()
        if not pricing:
            pricing = db.query(PricingSetting).filter(
                PricingSetting.organization_id == wo.organization_id,
                PricingSetting.client_id == None
            ).first()
            
    if pricing:
            # Daca comanda NU este facturata si nu are pret fix (e adaugata manual, nu online)
            # folosim tarifele 'live' curente. (Comenzile online au deja 'base' salvat la creare).
            if not wo.is_invoiced:
                if 'base' not in wo_prices and pricing.base_price_sqm is not None: wo_prices['base'] = float(pricing.base_price_sqm)
                if 'extra' not in wo_prices and pricing.extra_thickness_price_per_cm is not None: wo_prices['extra'] = float(pricing.extra_thickness_price_per_cm)
                if 'extra_large' not in wo_prices and getattr(pricing, 'extra_thickness_price_per_cm_large', None) is not None: 
                    wo_prices['extra_large'] = float(pricing.extra_thickness_price_per_cm_large)
                if 'extra_threshold' not in wo_prices and getattr(pricing, 'extra_thickness_large_threshold_sqm', None) is not None: 
                    wo_prices['extra_threshold'] = float(pricing.extra_thickness_large_threshold_sqm)
                if 'standard_thickness' not in wo_prices and pricing.standard_thickness_cm is not None: wo_prices['standard_thickness'] = float(pricing.standard_thickness_cm)
                if 'foil' not in wo_prices and pricing.plastic_foil_price_sqm is not None: wo_prices['foil'] = float(pricing.plastic_foil_price_sqm)
                if 'mesh' not in wo_prices and pricing.metal_mesh_price_sqm is not None: wo_prices['mesh'] = float(pricing.metal_mesh_price_sqm)
                if 'fiber' not in wo_prices and pricing.fiber_price_sqm is not None: wo_prices['fiber'] = float(pricing.fiber_price_sqm)
            
            # Adaugam restul setarilor (TVA, praguri) daca lipsesc
            if 'surface_thresholds' not in wo_prices and pricing.surface_thresholds:
                wo_prices['surface_thresholds'] = pricing.surface_thresholds
            if 'vat_legal_entity' not in wo_prices:
                wo_prices['vat_legal_entity'] = pricing.vat_legal_entity
            if 'vat_physical_new' not in wo_prices:
                wo_prices['vat_physical_new'] = pricing.vat_physical_new
            if 'vat_physical_repair' not in wo_prices:
                wo_prices['vat_physical_repair'] = pricing.vat_physical_repair
    site_name = None
    client_display = wo.client_name
    
    if wo.site:
        site_name = wo.site.name
    if wo.client and not client_display:
        client_display = wo.client.name

    # ── Calculul prețului afișat în tabel ── identic cu DevisView.buildItems() ──
    # Prioritate: proforma_data.items → volumes → estimated_price
    computed_total = None
    try:
        p = wo_prices  # conține prețurile + surface_thresholds
        items_calc = []

        # 1) proforma_data.items (prexuri custom din pagina de tarife)
        pdata = wo.proforma_data or {}
        p_items = pdata.get('items', []) if isinstance(pdata, dict) else []
        if p_items:
            d0 = str(p_items[0].get('desc', '')).lower()
            import unicodedata, re as _re
            d0n = _re.sub(r'[\u0300-\u036f]', '', unicodedata.normalize('NFD', d0)).strip()
            is_placeholder = (
                len(p_items) == 1 and (
                    p_items[0].get('id') == 'default' or
                    'conform deviz' in d0n or
                    'manoper' in d0n or
                    d0n in ('chape', 'sapa') or
                    bool(_re.search(r'sapa|chape', d0n))
                )
            )
            if not is_placeholder:
                items_calc = [
                    {'qty': float(i.get('qty', 1)), 'price': float(i.get('price', 0))}
                    for i in p_items
                    if not i.get('isHeader') and not i.get('isSubtotal')
                ]

        # 2) Fallback: calcul unificat prin pricing_engine.calculate_quote_price
        net_after_discount = None
        if items_calc:
            net_total = sum(i['qty'] * i['price'] for i in items_calc)
            net_after_discount = net_total - float(p.get('discount') or 0)
        else:
            from app.services.pricing_engine import calculate_quote_price
            import re as _re2
            import unicodedata as _ud2
            volumes = wo.volumes or []
            surfaces_data = []
            isolations_data = []
            use_real = bool(wo.is_invoiced and (float(wo.actual_surface_m2 or 0) > 0 or float(wo.actual_thickness_cm or 0) > 0))
            inv_flags = p.get('invoice') if isinstance(p.get('invoice'), dict) else {}

            for vol in volumes:
                lbl = str(vol.get('label', '') or '')
                lbl_n = _re2.sub(r'[\u0300-\u036f]', '', _ud2.normalize('NFD', lbl)).lower()
                qty = float(vol.get('quantity') or 0)
                thick = float(vol.get('thickness') or 0)
                if qty <= 0 and not use_real:
                    continue
                if 'pur' in lbl_n or 'mousse' in lbl_n:
                    isolations_data.append({
                        'type': 'pur',
                        'surface': qty,
                        'thickness': thick or 3.0,
                        'pur_aspiration': vol.get('pur_aspiration', False),
                        'pur_niveller': vol.get('pur_niveller', False),
                        'pur_poncage': vol.get('pur_poncage', False),
                        'pur_protection': vol.get('pur_protection', False),
                    })
                elif 'eps' in lbl_n or 'thermobeton' in lbl_n:
                    isolations_data.append({
                        'type': 'eps',
                        'surface': qty,
                        'thickness': thick or 5.0,
                        'volume_m3': float(vol.get('volume_m3') or (qty * (thick or 5.0) / 100.0)),
                    })
                else:
                    surfaces_data.append({
                        'surface': float(vol.get('actual_quantity') or qty) if use_real and float(vol.get('actual_quantity') or 0) > 0 else qty,
                        'thickness': float(vol.get('actual_thickness') or thick) if use_real and float(vol.get('actual_thickness') or 0) > 0 else thick,
                        'has_foil': inv_flags.get('has_foil', vol.get('has_foil', False)) if use_real else vol.get('has_foil', False),
                        'has_mesh': inv_flags.get('has_mesh', vol.get('has_mesh', False)) if use_real else vol.get('has_mesh', False),
                        'has_fiber': inv_flags.get('has_fiber', vol.get('has_fiber', False)) if use_real else vol.get('has_fiber', False),
                        'has_duramint': inv_flags.get('has_duramint', vol.get('has_duramint', False)) if use_real else vol.get('has_duramint', False),
                        'label': lbl,
                        'has_per_chape_real': bool(use_real and float(vol.get('actual_quantity') or 0) > 0)
                    })

            has_any_per_chape_real = any(s.get('has_per_chape_real') for s in surfaces_data)
            if use_real and not has_any_per_chape_real and float(wo.actual_surface_m2 or 0) > 0:
                combined_foil = inv_flags.get('has_foil') if 'has_foil' in inv_flags else any(s.get('has_foil') for s in surfaces_data)
                combined_mesh = inv_flags.get('has_mesh') if 'has_mesh' in inv_flags else any(s.get('has_mesh') for s in surfaces_data)
                combined_fiber = inv_flags.get('has_fiber') if 'has_fiber' in inv_flags else any(s.get('has_fiber') for s in surfaces_data)
                combined_duramint = inv_flags.get('has_duramint') if 'has_duramint' in inv_flags else any(s.get('has_duramint') for s in surfaces_data)
                default_thick = surfaces_data[0]['thickness'] if surfaces_data else 5.0
                surfaces_data = [{
                    'surface': float(wo.actual_surface_m2),
                    'thickness': float(wo.actual_thickness_cm) if float(wo.actual_thickness_cm or 0) > 0 else default_thick,
                    'has_foil': bool(combined_foil),
                    'has_mesh': bool(combined_mesh),
                    'has_fiber': bool(combined_fiber),
                    'has_duramint': bool(combined_duramint),
                    'label': 'Chape'
                }]

            if surfaces_data or isolations_data:
                merged_pricing = {}
                if db is not None and 'pricing' in locals() and pricing:
                    for col in pricing.__table__.columns:
                        if col.name not in ('id', 'organization_id', 'client_id', 'created_at', 'updated_at'):
                            merged_pricing[col.name] = getattr(pricing, col.name)
                field_map = {
                    'base': 'base_price_sqm',
                    'base_large': 'base_price_sqm_large',
                    'base_threshold': 'base_large_threshold_sqm',
                    'extra': 'extra_thickness_price_per_cm',
                    'extra_large': 'extra_thickness_price_per_cm_large',
                    'extra_threshold': 'extra_thickness_large_threshold_sqm',
                    'standard_thickness': 'standard_thickness_cm',
                    'foil': 'plastic_foil_price_sqm',
                    'mesh': 'metal_mesh_price_sqm',
                    'fiber': 'fiber_price_sqm',
                    'fiber_large': 'fiber_price_sqm_large',
                    'fiber_threshold': 'fiber_large_threshold_sqm',
                }
                for k, v in p.items():
                    if v is not None and v != '':
                        merged_pricing[k] = v
                for short, full in field_map.items():
                    if short in p and p[short] not in (None, '') and full not in p:
                        merged_pricing[full] = p[short]

                _client_type_calc = (
                    (wo.client.client_type if wo.client else None) or
                    getattr(wo, 'client_type', None) or 'fizica'
                )
                calc_res = calculate_quote_price({
                    'surfaces': surfaces_data,
                    'isolations': isolations_data,
                    'distance_km': float(p.get('distance_km') or 0),
                    'client_type': 'juridica' if _client_type_calc in ('pj', 'juridica') else 'fizica',
                    'work_type': getattr(wo, 'work_type', None) or 'new'
                }, merged_pricing)
                if calc_res and calc_res.get('total_net', 0) > 0:
                    net_after_discount = float(calc_res['total_net'])

        if net_after_discount is not None:

            # TVA — prioritate identică cu ProformaView.jsx:
            # 1. proforma_data.vatRate  (cel mai specific — setat pe deviz)
            # 2. wo.prices.vat_type     (override per deviz)
            # 3. tarife: vat_legal_entity / vat_physical_repair / vat_physical_new (pagina tarife)
            vat_rate = 0.0
            use_vat = (pdata.get('useVat', True) if isinstance(pdata, dict) else True)
            if use_vat is not False:
                if isinstance(pdata, dict) and pdata.get('vatRate') is not None:
                    vat_rate = float(pdata['vatRate'])
                elif p.get('vat_type') is not None:
                    vat_rate = float(p['vat_type'])
                else:
                    _client_type = (
                        (wo.client.client_type if wo.client else None) or
                        getattr(wo, 'client_type', None) or 'fizica'
                    )
                    _work_type = getattr(wo, 'work_type', None) or 'new'
                    if _client_type in ('pj', 'juridica'):
                        vat_rate = float(p.get('vat_legal_entity') or 0)
                    elif _work_type == 'repair':
                        vat_rate = float(p.get('vat_physical_repair') or 6)
                    else:
                        vat_rate = float(p.get('vat_physical_new') or 21)

            computed_total = round(net_after_discount * (1 + vat_rate / 100), 2)

    except Exception as _e:
        computed_total = None  # silently fallback — nu oprim aplicatia

    _rem_sent_at, _rem_confirmed_at = _extract_reminder_timestamps(wo)
    _, _last_change_ts = _get_history_since_last_date_change(wo)
    _effective_date_confirmed_at = (
        _rem_confirmed_at
        if _last_change_ts
        else (wo.date_confirmed_at.isoformat() if getattr(wo, 'date_confirmed_at', None) else _rem_confirmed_at)
    )

    result = {
        "id": wo.id,
        "token": wo.token,
        "title": wo.title,
        "notes": wo.notes,
        "start_date": str(wo.start_date) if wo.start_date else None,
        "start_time": wo.start_time,
        "deadline_date": str(wo.deadline_date) if wo.deadline_date else None,
        "is_quote": bool(wo.is_quote),
        "approximate_date": wo.approximate_date,
        "work_type": wo.work_type,
        "site_id": wo.site_id,
        "site_name": site_name,
        "site_address": wo.site_address or (wo.site.address if wo.site else None),
        # GPS coordonate santier (prioritate pe coordonatele explicite ale comenzii)
        "site_latitude": float(wo.site_latitude) if wo.site_latitude is not None else (float(wo.site.latitude) if wo.site and wo.site.latitude else None),
        "site_longitude": float(wo.site_longitude) if wo.site_longitude is not None else (float(wo.site.longitude) if wo.site and wo.site.longitude else None),
        "geo_radius": float(wo.site.geo_radius) if wo.site and wo.site.geo_radius else None,
        "client_id": wo.client_id,
        "client_name": client_display,
        "client_email": wo.client_email or (wo.client.email if wo.client else None),
        "client_phone": wo.client_phone or (wo.client.phone if wo.client else None),
        "client_type": wo.client.client_type if wo.client else "juridica",
        "client_language": wo.client_language or (getattr(wo.client, 'preferred_language', None) if wo.client else None) or "fr",
        "client_color": partner_colors.get(wo.id) if partner_colors else None,
        "client_cui": wo.client.cui if wo.client else None,
        "client_reg_com": wo.client.reg_com if wo.client else None,
        "client_address": wo.client.address if wo.client else None,
        "requirements": wo.requirements or [],
        "materials": wo.materials or [],
        "materials_consumed": wo.materials_consumed or [],
        "volumes": wo.volumes or [],
        "actual_surface_m2": wo.actual_surface_m2,
        "actual_thickness_cm": wo.actual_thickness_cm,
        "actual_sand_quantity": wo.actual_sand_quantity,
        "ai_sand_kg": getattr(wo, "ai_sand_kg", None),
        "ai_cement_kg": getattr(wo, "ai_cement_kg", None),
        "bremat_data": wo_prices.get("bremat_data") if isinstance(wo_prices, dict) else None,
        "site_logistics": wo_prices.get("site_logistics") if isinstance(wo_prices, dict) else None,
        "status": wo.status,
        "duration_days": getattr(wo, "duration_days", 1),
        "prices": wo_prices,
        "confirmed_at": wo.confirmed_at.isoformat() if wo.confirmed_at else None,
        "confirmed_by_name": wo.confirmed_by_name,
        "date_confirmed_at": _effective_date_confirmed_at,
        "date_confirmed_ip": getattr(wo, 'date_confirmed_ip', None) if _effective_date_confirmed_at else None,
        "reminder_sent_at": _rem_sent_at,
        "reminder_confirmed_at": _rem_confirmed_at,
        "reschedule_requested": getattr(wo, 'reschedule_requested', False),
        "reschedule_requested_date": str(wo.reschedule_requested_date) if getattr(wo, 'reschedule_requested_date', None) else None,
        "reschedule_reason": getattr(wo, 'reschedule_reason', None),
        "date_history": wo.date_history,
        "client_signature": wo.client_signature,
        "pdf_path": wo.pdf_path,
        "final_invoice_path": wo.final_invoice_path,
        "estimated_price": wo.estimated_price,
        # Facturare
        "is_invoiced": bool(wo.is_invoiced),
        "invoiced_at": wo.invoiced_at.isoformat() if wo.invoiced_at else None,
        "invoice_number": wo.invoice_number,
        "quote_number": wo.quote_number,
        "invoice_notes": wo.invoice_notes,
        "proforma_path": wo.proforma_path,
        "proforma_issued_at": wo.proforma_issued_at.isoformat() if wo.proforma_issued_at else None,
        "external_id": wo.external_id,
        "source_system": wo.source_system or "manual",
        "created_at": wo.created_at.isoformat() if wo.created_at else None,
        "updated_at": wo.updated_at.isoformat() if wo.updated_at else None,
        "read_by_admins": wo.read_by_admins or [],
        # Billtobox
        "billtobox_status": wo.billtobox_status,
        "billtobox_error": wo.billtobox_error,
        "billtobox_sent_at": wo.billtobox_sent_at.isoformat() if wo.billtobox_sent_at else None,
        # Echipa si vehicul
        "assigned_team_id": wo.assigned_team_id,
        "assigned_team_name": wo.assigned_team.name if wo.assigned_team else None,
        "assigned_team_color": wo.assigned_team.color if wo.assigned_team else None,
        "assigned_vehicle_id": wo.assigned_vehicle_id,
        "assigned_vehicle_name": wo.assigned_vehicle.name if wo.assigned_vehicle else None,
        "assigned_vehicle_plate": wo.assigned_vehicle.plate_number if wo.assigned_vehicle else None,
        # Logistica si rutare
        "route_distance_km": wo.route_distance_km,
        "route_sand_kg": wo.route_sand_kg,
        "route_segments": wo.route_segments,
        # Workflow acceptare
        "team_leader_accepted_at": wo.team_leader_accepted_at.isoformat() if wo.team_leader_accepted_at else None,
        "team_leader_confirmed_at": wo.team_leader_confirmed_at.isoformat() if wo.team_leader_confirmed_at else None,
        "team_leader_confirmation_note": wo.team_leader_confirmation_note,
        # Poze obligatorii
        "min_photos_required": wo.min_photos_required,
        # GPS sosire/plecare
        "checkin_at": wo.checkin_at.isoformat() if wo.checkin_at else None,
        "checkout_at": wo.checkout_at.isoformat() if wo.checkout_at else None,
        # Note acces
        "access_notes": wo.access_notes,
        "documents": [
            {
                "id": str(d.id),
                "filename": d.filename,
                "file_path": d.file_path,
                "file_url": get_file_url(d.file_path),
                "content_type": d.content_type,
                "file_size": d.file_size
            } for d in wo.documents
        ] if getattr(wo, "documents", None) else [],
        "photos": [
            {
                "id": str(p.id),
                "photo_path": p.photo_path,
                "url": get_file_url(p.photo_path),
                "description": p.description,
                "photo_type": p.photo_type
            } for p in wo.photos
        ] if getattr(wo, "photos", None) else [],
        # Proforma items — utilizate pt. calculul prețului în tabel (identic cu DevisView)
        "proforma_data": wo.proforma_data,
        # Vat fields needed for frontend calculation
        "vat_enabled": getattr(wo, 'vat_enabled', None),
        "vat_type": getattr(wo, 'vat_type', None),
        # Prețul calculat pe backend — identic cu PDF-ul (sursa unică de adevăr)
        "computed_total": computed_total,
    }

    # ── CACHE SAVE: dacă lucrarea e din trecut și nu are snapshot, îl salvăm acum ──
    # CRITIC: Când defer_commit=True (în list_work_orders), NU facem db.commit() în buclă!
    # Un db.commit() în buclă expiră toate obiectele din sesiunea SQLAlchemy (expire_on_commit=True),
    # provocând 900+ interogări lazy-load secvențiale pe restul comenzilor din listă!
    if _is_past and db is not None and not getattr(wo, 'cached_snapshot', None):
        try:
            wo.cached_snapshot = result
            db.add(wo)
            if not defer_commit:
                db.commit()
        except Exception:
            if not defer_commit:
                db.rollback()  # silently ignore — nu oprim aplicația
    # ─────────────────────────────────────────────────────────────────────────────

    return result


# ──────────────────────────────────────────────────────────────────────────────
# LIST
# ──────────────────────────────────────────────────────────────────────────────
@router.get("/work-orders")
def list_work_orders(
    status: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    ids: Optional[str] = Query(None),
    is_quote: Optional[bool] = Query(None),
    ignore_quote_filter: bool = Query(False),
    limit: Optional[int] = None,
    slim: bool = Query(False),  # Mod rapid pentru planning — fără calcul preț
    invoice_mode: bool = Query(False), # Mod rapid pentru facturare — exclude poze/doc, păstrează proforma
    audit_mode: bool = Query(False), # Mod ultra-rapid pentru PricingAnalytics
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Lista tuturor comenzilor de lucru ale organizației."""
    
    # --- AUTO-ARCHIVE LOGISTICS (Smart/Lazy Mode) ---
    # Temporarily disabled to prevent performance issues / timeouts
    # if start_date and end_date:
    #     try:
    #         from app.api.admin_logistics import _calculate_daily_routes
    #         from app.models import LogisticsDailyPlan
    #         from datetime import timedelta, datetime
    #         
    #         start_d = datetime.strptime(start_date, "%Y-%m-%d").date()
    #         end_d = datetime.strptime(end_date, "%Y-%m-%d").date()
    #         today = date_today_import.today()
    #         
    #         # Prevent abuse, max 31 days check
    #         if (end_d - start_d).days <= 31:
    #             curr = start_d
    #             while curr <= end_d and curr < today:
    #                 existing = db.query(LogisticsDailyPlan).filter(
    #                     LogisticsDailyPlan.organization_id == current_admin.organization_id,
    #                     LogisticsDailyPlan.date == curr
    #                 ).first()
    #                 if not existing:
    #                     data = _calculate_daily_routes(curr, db, current_admin) # TODO
    #                     plan = LogisticsDailyPlan(
    #                         organization_id=current_admin.organization_id,
    #                         date=curr,
    #                         snapshot_data=data,
    #                         saved_by_id=current_admin.id
    #                     )
    #                     db.add(plan)
    #                     db.commit()
    #                 curr += timedelta(days=1)
    #     except Exception as e:
    #         db.rollback()
    #         print(f"Error auto-archiving logistics in list_work_orders: {e}")
    # ------------------------------------------------
    
    from sqlalchemy.orm import selectinload

    q = db.query(WorkOrder).filter(WorkOrder.organization_id == current_admin.organization_id)
    if ids:
        id_list = [i.strip() for i in ids.split(",") if i.strip()]
        if id_list:
            q = q.filter(WorkOrder.id.in_(id_list))
    elif ignore_quote_filter:
        pass # Fetch everything without filtering on is_quote
    elif is_quote is not None:
        q = q.filter(WorkOrder.is_quote == is_quote)
    else:
        # Default: comenzile normale (is_quote=False) + devisele trimise in planning (is_quote=True + status != draft)
        from sqlalchemy import or_
        if status == 'deleted':
            q = q.filter(or_(
                WorkOrder.is_quote == False,
                WorkOrder.is_quote == True  # Allow all deleted items in the WorkOrders archive if status='deleted'
            ))
        else:
            q = q.filter(or_(
                WorkOrder.is_quote == False,
                (WorkOrder.is_quote == True) & (WorkOrder.status.in_(['planning', 'scheduled', 'confirmed', 'in_progress', 'completed']))
            ))

    if slim or invoice_mode or audit_mode:
        # Mod rapid: nu incarca documente/poze (expensive selectinload)
        q = q.options(
            joinedload(WorkOrder.site),
            joinedload(WorkOrder.client),
            joinedload(WorkOrder.assigned_team),
            joinedload(WorkOrder.assigned_vehicle),
        )
    else:
        q = q.options(
            joinedload(WorkOrder.site),
            joinedload(WorkOrder.client),
            joinedload(WorkOrder.assigned_team),
            joinedload(WorkOrder.assigned_vehicle),
            selectinload(WorkOrder.documents),
            selectinload(WorkOrder.photos)
        )
    if status:
        if "," in status:
            statuses = [s.strip() for s in status.split(",")]
            q = q.filter(WorkOrder.status.in_(statuses))
        else:
            q = q.filter(WorkOrder.status == status)
    else:
        q = q.filter(WorkOrder.status != 'isoflex')
        if not audit_mode:
            q = q.filter(WorkOrder.status != 'deleted')
    from sqlalchemy import or_
    from datetime import datetime
    if start_date:
        try:
            sd = datetime.strptime(start_date, "%Y-%m-%d").date()
            q = q.filter(or_(WorkOrder.start_date >= sd, WorkOrder.deadline_date >= sd))
        except ValueError:
            q = q.filter(or_(WorkOrder.start_date >= start_date, WorkOrder.deadline_date >= start_date))
    if end_date:
        try:
            ed = datetime.strptime(end_date, "%Y-%m-%d").date()
            q = q.filter(or_(WorkOrder.start_date <= ed, WorkOrder.deadline_date <= ed))
        except ValueError:
            q = q.filter(or_(WorkOrder.start_date <= end_date, WorkOrder.deadline_date <= end_date))

    q = q.order_by(WorkOrder.start_date.desc().nulls_last(), WorkOrder.created_at.desc())
    if limit:
        q = q.limit(limit)
    wos = q.all()
    print(f"DEBUG: Found {len(wos)} work orders for params {start_date} to {end_date}, status: {status}, is_quote: {is_quote}")
    
    # Fetch partner colors for these work orders
    from app.models import Admin
    
    # 1. Partner color by client_id (for backwards compatibility)
    client_ids = list({wo.client_id for wo in wos if wo.client_id})
    partner_colors_by_client = {}
    if client_ids:
        partners_by_client = db.query(Admin.client_id, Admin.color).filter(
            Admin.client_id.in_(client_ids),
            Admin.role == 'PARTNER',
            Admin.color != None
        ).all()
        partner_colors_by_client = {p.client_id: p.color for p in partners_by_client}
        
    # 2. Partner color by created_by (prioritize explicit creator)
    creator_ids = list({wo.created_by for wo in wos if wo.source_system == 'partner' and wo.created_by})
    partner_colors_by_creator = {}
    if creator_ids:
        partners_by_creator = db.query(Admin.id, Admin.color).filter(
            Admin.id.in_(creator_ids),
            Admin.role == 'PARTNER',
            Admin.color != None
        ).all()
        partner_colors_by_creator = {p.id: p.color for p in partners_by_creator}

    # Map color to wo.id
    partner_colors = {}
    for wo in wos:
        if wo.source_system == 'partner' and wo.created_by and wo.created_by in partner_colors_by_creator:
            partner_colors[wo.id] = partner_colors_by_creator[wo.created_by]
        elif wo.client_id and wo.client_id in partner_colors_by_client:
            partner_colors[wo.id] = partner_colors_by_client[wo.client_id]

    if slim:
        _reconcile_pending_reminders(wos, db)
        return [_serialize_slim(wo, partner_colors) for wo in wos]
    if invoice_mode:
        # 1 batched query for machine_computer & completion photos (zero N+1)
        wo_ids = [wo.id for wo in wos]
        photo_meta = {}
        if wo_ids:
            from app.models import WorkOrderPhoto
            photo_rows = db.query(
                WorkOrderPhoto.work_order_id,
                WorkOrderPhoto.photo_type,
                WorkOrderPhoto.photo_path,
            ).filter(
                WorkOrderPhoto.work_order_id.in_(wo_ids),
                WorkOrderPhoto.photo_type.in_(["machine_computer", "completion"])
            ).all()
            for p_wo_id, p_type, p_path in photo_rows:
                entry = photo_meta.setdefault(p_wo_id, {"machine_count": 0, "completion_count": 0, "machine_urls": []})
                if p_type == "machine_computer":
                    entry["machine_count"] += 1
                    if p_path:
                        entry["machine_urls"].append(p_path)
                elif p_type == "completion":
                    entry["completion_count"] += 1

        # 1 batched query for preferential client PricingSetting rows (zero N+1)
        all_pricings = db.query(PricingSetting).filter(
            PricingSetting.organization_id == current_admin.organization_id,
            PricingSetting.client_id != None
        ).all()
        client_pricing_dicts = {}
        for ps in all_pricings:
            d = {}
            for col in ps.__table__.columns:
                val = getattr(ps, col.name)
                if hasattr(val, "isoformat"):
                    val = val.isoformat()
                d[col.name] = val
            client_pricing_dicts[ps.client_id] = d

        return [
            _serialize_invoice_mode(
                wo,
                partner_colors,
                photo_meta=photo_meta,
                client_pricing=(
                    None
                    if (isinstance(wo.prices, dict) and wo.prices.get("disable_preferential_pricing"))
                    else (client_pricing_dicts.get(wo.client_id) if wo.client_id else None)
                ),
            )
            for wo in wos
        ]
    if audit_mode:
        wos = [wo for wo in wos if wo.source_system != 'we-r']
        return [_serialize_audit_mode(wo) for wo in wos]

    _reconcile_pending_reminders(wos, db)

    # Pre-fetch all PricingSetting rows once for the organization (1 query instead of 200+ in loop)
    all_pricings = db.query(PricingSetting).filter(
        PricingSetting.organization_id == current_admin.organization_id
    ).all()
    pricing_map = {p.client_id: p for p in all_pricings}

    serialized_list = [
        _serialize(wo, db, partner_colors=partner_colors, pricing_map=pricing_map, defer_commit=True)
        for wo in wos
    ]
    try:
        if db.dirty:
            db.commit()
    except Exception:
        db.rollback()
    return serialized_list


# ──────────────────────────────────────────────────────────────────────────────
# CREATE
# ──────────────────────────────────────────────────────────────────────────────
@router.post("/work-orders/sync-robaws")
def sync_work_orders_robaws(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Sincronizează manual comenzile din API-ul Robaws."""
    from app.services.robaws_scraper import run_all_scrapers
    try:
        run_all_scrapers()
        return {"ok": True, "message": "Sincronizarea cu Robaws s-a finalizat cu succes!"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Eroare sincronizare: {str(e)}")

def _calculate_sand_kg_from_volumes(volumes: list) -> float:
    sand_kg = 0.0
    if isinstance(volumes, list):
        for v in volumes:
            if isinstance(v, dict):
                try:
                    surf = float(v.get("quantity") or 0)
                    thick = float(v.get("thickness") or 0)
                    sand_kg += (surf * thick * 16)
                except (ValueError, TypeError):
                    pass
    return sand_kg

@router.post("/work-orders")
def create_work_order(
    payload: WorkOrderCreate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Creează o comandă de lucru nouă în status draft."""
    # Dacă s-a selectat un client existent, preia datele lui
    client_name = payload.client_name
    client_email = payload.client_email
    client_phone = payload.client_phone

    client_id = payload.client_id
    cl = None
    if client_id:
        cl = db.query(Client).filter(
            Client.id == client_id,
            Client.organization_id == current_admin.organization_id
        ).first()
        if cl:
            client_name = client_name or cl.name
            client_email = client_email or cl.email
            client_phone = client_phone or cl.phone
    elif client_name:
        # Create client automatically (case-insensitive trimmed dedup)
        clean_cn = re.sub(r"\s+", " ", client_name.strip())
        cl = db.query(Client).filter(
            func.lower(func.trim(Client.name)) == clean_cn.lower(),
            Client.organization_id == current_admin.organization_id
        ).first()
        if not cl:
            cl = Client(
                organization_id=current_admin.organization_id,
                name=clean_cn,
                email=client_email,
                phone=client_phone,
                client_type=getattr(payload, 'client_type', 'fizica'),
                country=getattr(payload, 'client_country', 'RO'),
                contact_person=getattr(payload, 'client_contact_person', None),
                address=getattr(payload, 'client_address', None),
                preferred_language=getattr(payload, 'client_language', None) or 'fr',
                reg_com=getattr(payload, 'client_company_reg_number', None),
                cui=getattr(payload, 'client_company_vat', None),
                bank_name=getattr(payload, 'client_company_bank', None),
                iban=getattr(payload, 'client_company_iban', None),
                swift=getattr(payload, 'client_company_swift', None),
            )
            db.add(cl)
            db.commit()
            db.refresh(cl)
        client_id = cl.id

    site_address = payload.site_address
    site_latitude = getattr(payload, 'site_latitude', None)
    site_longitude = getattr(payload, 'site_longitude', None)
    
    if cl and not site_address:
        site_address = cl.address
        site_latitude = cl.latitude
        site_longitude = cl.longitude

    order_title = payload.title
    if not order_title:
        count = db.query(WorkOrder).filter(WorkOrder.organization_id == current_admin.organization_id).count()
        date_str = payload.start_date or payload.approximate_date or datetime.now().strftime("%Y-%m-%d")
        try:
            date_obj = datetime.strptime(date_str, "%Y-%m-%d")
            date_display = date_obj.strftime("%d.%m.%Y")
        except:
            date_display = date_str
        order_title = f"{count + 1} / {date_display}"

    effective_is_quote = True if getattr(payload, 'is_quote', None) is None else bool(getattr(payload, 'is_quote', True))
    req_status = getattr(payload, 'status', None)
    if req_status == 'draft' and payload.start_date:
        initial_status = 'planning'
    else:
        initial_status = req_status or ('planning' if payload.start_date else ('pending' if effective_is_quote else 'draft'))

    wo = WorkOrder(
        organization_id=current_admin.organization_id,
        token=secrets.token_urlsafe(32),
        title=order_title,
        notes=payload.notes,
        start_date=payload.start_date,
        start_time=payload.start_time,
        deadline_date=payload.deadline_date,
        site_id=payload.site_id,
        site_address=site_address,
        site_latitude=site_latitude,
        site_longitude=site_longitude,
        client_id=client_id,
        client_name=client_name,
        client_email=client_email,
        client_phone=client_phone,
        client_language=(
            getattr(payload, 'client_language', None)
            if getattr(payload, 'client_language', None) in ('fr', 'nl', 'en')
            else (
                getattr(cl, 'preferred_language', None)
                if cl and getattr(cl, 'preferred_language', None) in ('fr', 'nl', 'en')
                else 'fr'
            )
        ),
        requirements=payload.requirements or [],
        materials=payload.materials or [],
        volumes=[
            v for v in (payload.volumes or [])
            if isinstance(v, dict) and (
                (lambda raw: float(str(raw).replace(',', '.')) if raw not in (None, '') else 0.0)(
                    v.get('quantity') if v.get('quantity') not in (None, '') else v.get('eps_surface')
                ) > 0
            )
        ],
        prices=getattr(payload, 'prices', {}),
        assigned_team_id=payload.assigned_team_id,
        assigned_vehicle_id=payload.assigned_vehicle_id,
        min_photos_required=payload.min_photos_required or 2,
        access_notes=payload.access_notes,
        estimated_price=getattr(payload, 'estimated_price', None),
        status=initial_status,
        is_quote=effective_is_quote,
        approximate_date=getattr(payload, 'approximate_date', None),
        work_type=getattr(payload, 'work_type', 'new'),
        created_by=current_admin.id,
    )
    
    # Store use_vat inside prices JSON
    prices_dict = getattr(payload, 'prices', {}) or {}
    prices_dict["useVat"] = getattr(payload, 'use_vat', True)
    wo.prices = prices_dict
    
    # Calculeaza nisipul in caz ca avem volume la creare
    wo.route_sand_kg = _calculate_sand_kg_from_volumes(wo.volumes)
    
    db.add(wo)
    db.flush()  # obtine ID-ul

    # Auto-generate quote_number (DEV1001...) — invoice_number (INV...) se generează EXCLUSIV la facturare (is_invoiced = True)
    from app.services.sequence_service import get_next_quote_number
    wo.quote_number = get_next_quote_number(db, current_admin.organization_id, "DEV")

    if payload.materials:
        sync_work_order_reservations(db, current_admin.organization_id, [], payload.materials)
        
    # Recalculate Round Trip Route — wrapped in try/except so a geocode failure never blocks save
    try:
     if True:
        import math
        import requests
        from app.models import LogisticBase
        
        team = None
        if wo.assigned_team_id:
            team = db.query(Team).filter(Team.id == wo.assigned_team_id).first()
        base = None
        if team and team.base_id:
            base = db.query(LogisticBase).filter(LogisticBase.id == team.base_id).first()
        if not base:
            base = db.query(LogisticBase).filter(LogisticBase.organization_id == current_admin.organization_id).first()

        base_lat = 50.88243
        base_lng = 4.39343
        base_name = "H&H Resources Brussels"

        if base and base.latitude and base.longitude:
            base_name = base.name
            base_lat = base.latitude
            base_lng = base.longitude

        # Geocode if coordinates are missing but we have an address
        if (not wo.site_latitude or not wo.site_longitude) and wo.site_address:
            geo = _geocode_address_cached(wo.site_address)
            if geo:
                wo.site_latitude, wo.site_longitude = geo

        if base_lat and base_lng and not wo.route_segments:
            import math
            def _local_haversine(lat1, lon1, lat2, lon2):
                R = 6371
                dLat = math.radians(lat2 - lat1)
                dLon = math.radians(lon2 - lon1)
                a = math.sin(dLat/2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dLon/2)**2
                return R * 2 * math.atan2(math.sqrt(a), math.sqrt(1-a))
            
            site_lat = float(wo.site_latitude) if wo.site_latitude is not None else None
            site_lng = float(wo.site_longitude) if wo.site_longitude is not None else None
            one_way_km = 0.0
            
            if site_lat and site_lng:
                straight_km = _local_haversine(base_lat, base_lng, site_lat, site_lng)
                one_way_km = round(straight_km * 1.3, 2)
                wo.route_distance_km = round(one_way_km * 2, 2)

            # Fallback so frontend MapView knows where the base is and can draw the route
            wo.route_segments = [
                {
                    "from": base_name,
                    "to": wo.site_address or wo.title,
                    "km": one_way_km,
                    "from_lat": base_lat,
                    "from_lng": base_lng
                }
            ]

    except Exception as _route_err:
        print(f"Route calc warning (non-fatal): {_route_err}")

    # ── Auto-calculate truck_cost based on distance ──
    try:
        from app.models import PricingSetting
        pricing = None
        if wo.client_id:
            pricing = db.query(PricingSetting).filter(
                PricingSetting.organization_id == current_admin.organization_id,
                PricingSetting.client_id == wo.client_id
            ).first()
        if not pricing:
            pricing = db.query(PricingSetting).filter(
                PricingSetting.organization_id == current_admin.organization_id,
                PricingSetting.client_id == None
            ).first()

        # Snapshot active PUR 2026 matrix & option prices on NEW work orders so future tariff edits never alter them
        if pricing:
            try:
                from app.services.pur_pricing import read_setting_pur_matrix, normalize_pur_matrix, DEFAULT_PUR_OPTIONS_2026
                prices_snap = dict(wo.prices or {})
                if not prices_snap.get("pur_price_matrix"):
                    saved_m = read_setting_pur_matrix(db, pricing.id)
                    prices_snap["pur_price_matrix"] = normalize_pur_matrix(saved_m)
                    for opt_key, opt_def in DEFAULT_PUR_OPTIONS_2026.items():
                        if prices_snap.get(opt_key) is None:
                            val = getattr(pricing, opt_key, None)
                            prices_snap[opt_key] = val if (saved_m is not None and val is not None) else opt_def
                    wo.prices = prices_snap
            except Exception as _pur_snap_err:
                print(f"PUR snapshot warning (non-fatal): {_pur_snap_err}")

        if pricing and wo.route_distance_km:
            total_surface = sum(
                float(v.get('quantity') or 0) for v in (wo.volumes or [])
                if any(k in str(v.get('label') or '').lower() for k in ['chape', 'sapa', 'şapă', 'șapă'])
            )
            surface_threshold = getattr(pricing, 'truck_surface_threshold_free_sqm', 500.0)
            distance_threshold = getattr(pricing, 'truck_distance_threshold_km', 50.0)
            truck_flat = getattr(pricing, 'truck_extra_price_flat', 0.0)
            
            # one-way distance is route_distance_km / 2
            one_way_km = wo.route_distance_km / 2.0
            
            if total_surface > 0 and total_surface <= surface_threshold and one_way_km > distance_threshold and truck_flat > 0:
                truck_cost = truck_flat
                # Store in prices JSON
                prices_json = wo.prices or {}
                prices_json['truck_cost'] = truck_cost
                prices_json['distance_km'] = one_way_km
                wo.prices = prices_json
                
                # Add truck_cost to estimated_price if we have one
                if wo.estimated_price:
                    try:
                        est_float = float(wo.estimated_price)
                        if est_float > 0:
                            wo.estimated_price = str(est_float + truck_cost)
                            print(f"Added truck_cost {truck_cost}€ to estimated_price. New total: {wo.estimated_price}")
                    except (ValueError, TypeError):
                        pass
                else:
                    print(f"Truck cost {truck_cost}€ stored in prices but no estimated_price to add to")
            else:
                print(f"No truck cost: surface={total_surface} (threshold={surface_threshold}), distance={one_way_km}km (threshold={distance_threshold}km)")
    except Exception as truck_err:
        print(f"Truck cost calc warning (non-fatal): {truck_err}")

    db.commit()
    db.refresh(wo)
    
    try:
        if wo.start_date and getattr(wo, 'assigned_team_id', None):
            from app.api.admin_logistics import _calculate_daily_routes
            _calculate_daily_routes(wo.start_date, db, current_admin)
            db.refresh(wo)
    except Exception as e:
        print(f"Logistics recalculation warning: {e}")

    log_audit(
        db=db,
        organization_id=current_admin.organization_id,
        admin_id=current_admin.id,
        action="CREATE_WORK_ORDER",
        resource_type="WorkOrder",
        resource_id=wo.id,
        details={"message": f"Created work order/quote {wo.quote_number or wo.invoice_number}", "is_quote": wo.is_quote}
    )

    # CRITICAL: Force calculation of estimated_price and transport so it's not saved as None/0!
    try:
        sync_work_order_prices(wo.id, db, current_admin)
        db.refresh(wo)
    except Exception as e:
        print(f"Failed to auto-sync prices on creation: {e}")

    return _serialize(wo, db)


# ──────────────────────────────────────────────────────────────────────────────
# GET ONE
# ──────────────────────────────────────────────────────────────────────────────
@router.get("/work-orders/{wo_id}")
def get_work_order(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).options(
        joinedload(WorkOrder.site),
        joinedload(WorkOrder.client),
        joinedload(WorkOrder.assigned_team),
        joinedload(WorkOrder.assigned_vehicle),
    ).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
        
    partner_colors = {}
    if wo.client_id:
        from app.models import Admin
        partner = db.query(Admin).filter(
            Admin.client_id == wo.client_id,
            Admin.role == 'PARTNER',
            Admin.color != None
        ).first()
        if partner:
            partner_colors[wo.client_id] = partner.color

    _reconcile_pending_reminders([wo], db)
            
    return _serialize(wo, db, partner_colors=partner_colors)


# ──────────────────────────────────────────────────────────────────────────────
# BATCH RECALCULATE ROUTES
# ──────────────────────────────────────────────────────────────────────────────
class BatchRecalculateRequest(BaseModel):
    ids: List[str]

@router.post("/work-orders/batch-recalculate-routes")
def batch_recalculate_routes(
    payload: BatchRecalculateRequest,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Recalculate route distances for multiple work orders using haversine (free, no Directions API cost)."""
    import math, os, requests
    from app.models import LogisticBase
    from sqlalchemy.orm.attributes import flag_modified

    def _haversine(lat1, lon1, lat2, lon2):
        R = 6371
        dLat = math.radians(lat2 - lat1)
        dLon = math.radians(lon2 - lon1)
        a = math.sin(dLat/2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dLon/2)**2
        return R * 2 * math.atan2(math.sqrt(a), math.sqrt(1-a))

    def _geocode(address):
        return _geocode_address_cached(address)

    # Find the organization's base
    base = db.query(LogisticBase).filter(
        LogisticBase.organization_id == current_admin.organization_id
    ).first()
    base_lat = base.latitude if base else 50.88243
    base_lng = base.longitude if base else 4.39343
    base_name = base.name if base else "H&H Resources Brussels"

    success_count = 0
    failed_count = 0
    ROAD_FACTOR = 1.3  # haversine → real road distance approximation

    for wo_id in payload.ids:
        wo = db.query(WorkOrder).filter(
            WorkOrder.id == wo_id,
            WorkOrder.organization_id == current_admin.organization_id
        ).first()
        if not wo:
            failed_count += 1
            continue

        try:
            site_lat = wo.site_latitude
            site_lng = wo.site_longitude

            # Geocode if missing
            if not site_lat or not site_lng:
                if wo.site_address:
                    coords = _geocode(wo.site_address)
                    if coords:
                        site_lat, site_lng = coords
                        wo.site_latitude = site_lat
                        wo.site_longitude = site_lng
                    else:
                        failed_count += 1
                        continue
                else:
                    failed_count += 1
                    continue

            # Calculate haversine distance × road factor × 2 (round trip)
            straight_km = _haversine(base_lat, base_lng, site_lat, site_lng)
            one_way_km = round(straight_km * ROAD_FACTOR, 2)
            round_trip_km = round(one_way_km * 2, 2)

            wo.route_distance_km = round_trip_km
            wo.route_segments = [
                {
                    "from": base_name,
                    "to": wo.site_address or wo.title,
                    "km": one_way_km,
                    "from_lat": base_lat,
                    "from_lng": base_lng
                },
                {
                    "from": wo.site_address or wo.title,
                    "to": "Baza",
                    "km": one_way_km,
                    "from_lat": site_lat,
                    "from_lng": site_lng
                }
            ]
            flag_modified(wo, "route_segments")
            wo.updated_at = datetime.utcnow()
            success_count += 1
        except Exception as e:
            print(f"Batch recalc error for {wo_id}: {e}")
            failed_count += 1

    db.commit()
    return {"success": success_count, "failed": failed_count}


# ──────────────────────────────────────────────────────────────────────────────
# UPDATE
# ──────────────────────────────────────────────────────────────────────────────
@router.put("/work-orders/{wo_id}")
def update_work_order(
    wo_id: str,
    payload: WorkOrderUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
    # Admins can edit orders regardless of status
    old_materials = list(wo.materials) if wo.materials else []

    fields = [
        "title", "notes", "start_date", "start_time", "deadline_date", "approximate_date",
        "site_id", "site_address", "site_latitude", "site_longitude", "client_id", "client_name",
        "client_email", "client_phone", "client_language", "requirements", "materials", "volumes", "prices",
        "assigned_team_id", "assigned_vehicle_id", "min_photos_required", "access_notes",
        "estimated_price", "status", "is_quote", "work_type", "proforma_data",
        "route_distance_km", "route_segments", "duration_days"
    ]
    
    update_data = payload.dict(exclude_unset=True)
    print("DEBUG update_data:", update_data)
    def _safe_float(val, default=0.0):
        try:
            if val is None or val == "":
                return default
            return float(val)
        except (ValueError, TypeError):
            return default

    old_start_date = str(wo.start_date).split("T")[0] if wo.start_date else ""
    old_start_time = str(wo.start_time) if wo.start_time else ""
    old_status = str(wo.status) if wo.status else ""
    old_estimated_price = str(wo.estimated_price) if wo.estimated_price else ""
    old_prices_dict = dict(wo.prices) if isinstance(wo.prices, dict) else {}
    old_prices_str = str(wo.prices) if wo.prices else ""
    old_volumes_str = str(wo.volumes) if wo.volumes else ""
    old_proforma_str = str(wo.proforma_data) if wo.proforma_data else ""
    old_work_type = str(wo.work_type) if wo.work_type else ""
    old_discount = _safe_float((wo.prices or {}).get("discount_pct", 0))
    old_site_address = (wo.site_address or (wo.site.address if wo.site else "") or "").strip()
    old_site_lat = wo.site_latitude
    old_site_lng = wo.site_longitude

    for f in fields:
        if f in update_data:
            val = update_data[f]
            if f in ["start_date", "deadline_date"] and isinstance(val, str) and "T" in val:
                val = val.split("T")[0]
            setattr(wo, f, val)
            
    if "client_type" in update_data and wo.client:
        wo.client.client_type = update_data["client_type"]
    
    # flag_modified pe coloanele JSON — fără asta SQLAlchemy NU detectează schimbarea și NU o salvează!
    from sqlalchemy.orm.attributes import flag_modified
    json_fields = ["route_segments", "prices", "materials", "volumes", "requirements", "proforma_data"]
    for jf in json_fields:
        if jf in update_data:
            flag_modified(wo, jf)
            
    # Daca se modifica volumele, recalculam necesarul de nisip pe backend o singura data
    if "volumes" in update_data:
        wo.route_sand_kg = _calculate_sand_kg_from_volumes(update_data["volumes"])
            
    if "start_date" in update_data and str(update_data["start_date"]) != str(old_start_date):
        wo.reschedule_requested = False
        wo.reschedule_requested_date = None
        wo.reschedule_reason = None
        # Când lucrarea este mutată pe o altă zi, confirmarea anterioară a datei de către client se resetează
        # și clientul trebuie să reconfirme noua dată pentru ca bifa să reapară.
        wo.date_confirmed_at = None
        wo.date_confirmed_ip = None

        p_reset = dict(wo.prices or {})
        for k in ("reminder_sent_at", "reminder_confirmed_at", "reminder_channels", "reminder_issue_type", "reminder_issue_at", "reminder_issue_message", "reminder_requested_date"):
            p_reset.pop(k, None)
        wo.prices = p_reset
        from sqlalchemy.orm.attributes import flag_modified
        flag_modified(wo, "prices")
        
        hist = list(wo.date_history) if wo.date_history else []
        hist.append({
            "action": "changed_by_admin",
            "old_date": str(old_start_date) if old_start_date else None,
            "new_date": str(update_data["start_date"]),
            "timestamp": datetime.utcnow().isoformat() + "Z",
            "admin_name": current_admin.full_name
        })
        wo.date_history = hist
        flag_modified(wo, "date_history")
        
    new_prices = wo.prices or {}
    new_discount = _safe_float(new_prices.get("discount_pct", 0))
    discount_changed = new_discount != old_discount
            

    if "use_vat" in update_data:
        pd = dict(wo.prices or {})
        pd["useVat"] = update_data["use_vat"]
        wo.prices = pd

    new_materials = wo.materials or []
    if wo.status not in ("completed", "cancelled") and old_materials != new_materials:
        sync_work_order_reservations(db, current_admin.organization_id, old_materials, new_materials)

    # Dacă s-a schimbat client_id manual din Admin, permitem tariful preferențial (dacă acel client are unul)
    if "client_id" in update_data and update_data["client_id"]:
        if isinstance(wo.prices, dict) and wo.prices.get("disable_preferential_pricing"):
            pd_clean = dict(wo.prices)
            pd_clean.pop("disable_preferential_pricing", None)
            wo.prices = pd_clean
            from sqlalchemy.orm.attributes import flag_modified
            flag_modified(wo, "prices")

    # Dacă s-a schimbat client_id, actualizează datele
    if wo.client_id:
        cl = db.query(Client).filter(
            Client.id == wo.client_id,
            Client.organization_id == current_admin.organization_id
        ).first()
        if cl:
            if "client_name" not in update_data:
                wo.client_name = cl.name
            if "client_email" not in update_data:
                wo.client_email = cl.email
            if "client_phone" not in update_data:
                wo.client_phone = cl.phone
            if "client_language" not in update_data:
                wo.client_language = wo.client_language or cl.preferred_language or 'fr'
    elif wo.client_name:
        # Create client automatically if missing (case-insensitive trimmed dedup)
        clean_wcn = re.sub(r"\s+", " ", wo.client_name.strip())
        cl = db.query(Client).filter(
            func.lower(func.trim(Client.name)) == clean_wcn.lower(),
            Client.organization_id == current_admin.organization_id
        ).first()
        if not cl:
            cl = Client(
                organization_id=current_admin.organization_id,
                name=clean_wcn,
                email=wo.client_email,
                phone=wo.client_phone,
                client_type=getattr(payload, 'client_type', 'fizica'),
                country=getattr(payload, 'client_country', 'RO'),
                contact_person=getattr(payload, 'client_contact_person', None),
                address=getattr(payload, 'client_address', None),
                preferred_language=getattr(payload, 'client_language', None) or 'fr',
                reg_com=getattr(payload, 'client_company_reg_number', None),
                cui=getattr(payload, 'client_company_vat', None),
                bank_name=getattr(payload, 'client_company_bank', None),
                iban=getattr(payload, 'client_company_iban', None),
                swift=getattr(payload, 'client_company_swift', None),
            )
            db.add(cl)
            db.commit()
            db.refresh(cl)
        wo.client_id = cl.id

    # Recalculate Round Trip Route — wrapped so geocode failure never blocks save
    try:
     if True:
        import math
        import requests
        from app.models import LogisticBase
        
        team = None
        if wo.assigned_team_id:
            team = db.query(Team).filter(Team.id == wo.assigned_team_id).first()
            
        base = None
        if team and team.base_id:
            base = db.query(LogisticBase).filter(LogisticBase.id == team.base_id).first()
        if not base:
            base = db.query(LogisticBase).filter(LogisticBase.organization_id == current_admin.organization_id).first()

        base_lat = None
        base_lng = None
        base_name = "Baza Principala"

        if base and base.latitude and base.longitude:
            base_name = base.name
            base_lat = base.latitude
            base_lng = base.longitude

        # Detectare schimbare adresă sau coordonate → forțăm re-geocodare, recalcul rută și transport
        new_site_address = (wo.site_address or "").strip()
        address_changed = ("site_address" in update_data) and (new_site_address.lower() != old_site_address.lower())
        raw_upd_lat = update_data.get("site_latitude") if "site_latitude" in update_data else None
        raw_upd_lng = update_data.get("site_longitude") if "site_longitude" in update_data else None
        coords_changed = (
            (raw_upd_lat not in (None, "") and str(raw_upd_lat) != str(old_site_lat))
            or (raw_upd_lng not in (None, "") and str(raw_upd_lng) != str(old_site_lng))
        )

        if address_changed:
            # Dacă lucrarea era legată de un vechi Site cu altă adresă, îl detașăm ca să nu mai suprascrie coordonatele
            if "site_id" not in update_data and wo.site and (wo.site.address or "").strip().lower() != new_site_address.lower():
                wo.site_id = None
            if not coords_changed:
                wo.site_latitude = None
                wo.site_longitude = None
            # Invalidăm ruta veche pentru a forța recalculul pe noua adresă
            if "route_segments" not in update_data:
                wo.route_segments = None
                wo.route_distance_km = None

        # Geocode if coordinates are missing (or were cleared because address changed)
        if (not wo.site_latitude or not wo.site_longitude) and wo.site_address:
            geo = _geocode_address_cached(wo.site_address)
            if geo:
                wo.site_latitude, wo.site_longitude = geo

        if base_lat and base_lng and (address_changed or coords_changed or not wo.route_segments):
            import math
            def _local_haversine(lat1, lon1, lat2, lon2):
                R = 6371
                dLat = math.radians(lat2 - lat1)
                dLon = math.radians(lon2 - lon1)
                a = math.sin(dLat/2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dLon/2)**2
                return R * 2 * math.atan2(math.sqrt(a), math.sqrt(1-a))
            
            site_lat = float(wo.site_latitude) if wo.site_latitude is not None else None
            site_lng = float(wo.site_longitude) if wo.site_longitude is not None else None
            one_way_km = 0.0
            
            if site_lat and site_lng:
                straight_km = _local_haversine(base_lat, base_lng, site_lat, site_lng)
                one_way_km = round(straight_km * 1.3, 2)
                wo.route_distance_km = round(one_way_km * 2, 2)

            # Fallback so frontend MapView knows where the base is and can draw the route
            wo.route_segments = [
                {
                    "from": base_name,
                    "to": wo.site_address or wo.title,
                    "km": one_way_km,
                    "from_lat": base_lat,
                    "from_lng": base_lng
                }
            ]
            flag_modified(wo, "route_segments")

            # Actualizează distanța și costul de transport în wo.prices (Sursa Unică de Adevăr: PricingSetting)
            if (address_changed or coords_changed) and one_way_km > 0:
                p_dict = dict(wo.prices or {})
                p_dict["distance_km"] = one_way_km
                ps = db.query(PricingSetting).filter(
                    PricingSetting.organization_id == current_admin.organization_id,
                    PricingSetting.client_id == (wo.client_id if wo.client_id else None)
                ).first()
                if not ps and wo.client_id:
                    ps = db.query(PricingSetting).filter(
                        PricingSetting.organization_id == current_admin.organization_id,
                        PricingSetting.client_id == None
                    ).first()
                if ps:
                    total_chape_surf = sum(
                        _safe_float(v.get("quantity", 0))
                        for v in (wo.volumes or [])
                        if "pur" not in str(v.get("label", "")).lower() and "eps" not in str(v.get("label", "")).lower()
                    )
                    truck_flat = _safe_float(getattr(ps, "truck_extra_price_flat", 0))
                    dist_thresh = _safe_float(getattr(ps, "truck_distance_threshold_km", 50), 50.0)
                    surf_free = _safe_float(getattr(ps, "truck_surface_threshold_free_sqm", 500), 500.0)
                    new_truck_cost = truck_flat if (truck_flat > 0 and one_way_km > dist_thresh and total_chape_surf > 0 and total_chape_surf <= surf_free) else 0.0
                    p_dict["truck_cost"] = new_truck_cost
                wo.prices = p_dict
                flag_modified(wo, "prices")

                # Curăță linia de transport veche din proforma_data înghețat (dacă există), ca PDF-ul & Calculul să reflecte noua distanță
                if isinstance(wo.proforma_data, dict) and isinstance(wo.proforma_data.get("items"), list):
                    pf = dict(wo.proforma_data)
                    pf["items"] = [
                        it for it in pf["items"]
                        if not ("transport" in str(it.get("desc", "")).lower() or "déplacement" in str(it.get("desc", "")).lower() or "deplacement" in str(it.get("desc", "")).lower())
                    ]
                    wo.proforma_data = pf
                    flag_modified(wo, "proforma_data")

    except Exception as _route_err:
        print(f"Route calc warning (non-fatal): {_route_err}")

    wo.updated_at = datetime.utcnow()
    
    if str(old_start_date) != (str(wo.start_date).split("T")[0] if wo.start_date else ""):
        wo.date_confirmed_at = None
        wo.date_confirmed_ip = None
        
    db.commit()
    db.refresh(wo)

    # Trigger PDF generation and email if critical financial/volume fields changed
    new_start_date = str(wo.start_date).split("T")[0] if wo.start_date else ""
    new_estimated_price = str(wo.estimated_price) if wo.estimated_price else ""
    new_prices_str = str(wo.prices) if wo.prices else ""
    new_volumes_str = str(wo.volumes) if wo.volumes else ""
    
    if (old_estimated_price != new_estimated_price or
        old_prices_str != new_prices_str or
        old_volumes_str != new_volumes_str):
        
        async def generate_and_send_updated_pdf():
            from app.services.pdf_generator import generate_quote_pdf
            from app.services.email_service import send_quote_email
            if wo.client_email:
                proforma_url = f"https://davidechape.pontaj.app/confirm/{wo.token}"
                client = wo.client
                pdf_path = await generate_quote_pdf(wo, client)
                send_quote_email(
                    to_email=wo.client_email,
                    client_name=wo.client_name,
                    client_language=wo.client_language,
                    signing_url=proforma_url,
                    pdf_path=pdf_path
                )
        
        if getattr(wo, 'is_quote', False) and wo.client_email and bool(getattr(payload, 'send_notification', False)):
            background_tasks.add_task(generate_and_send_updated_pdf)

    # REGULĂ CLIENT: Orele din planning sunt strict interne pentru ordonarea echipelor.
    # 1. Dacă lucrarea se mută în ACEEAȘI ZI doar la altă oră (old_start_date == new_start_date și nu vine din draft),
    #    NU se trimite nicio notificare clientului.
    # 2. Dacă lucrarea se mută de pe o zi pe alta (old_start_date != new_start_date) sau se bifează explicit la planificare pe o zi nouă,
    #    clientul este notificat pe WhatsApp și pe Email (doar cu DATA zilei, fără ora internă).
    only_time_changed_same_day = bool(
        old_start_date
        and new_start_date == old_start_date
        and old_status == str(wo.status)
    )
    day_changed_in_planning = bool(
        old_start_date
        and new_start_date
        and old_start_date != new_start_date
        and wo.status in ("planning", "confirmed", "in_progress")
    )
    if day_changed_in_planning:
        try:
            from sqlalchemy.orm.attributes import flag_modified
            p_copy = dict(wo.prices or {})
            for k in ("reminder_sent_at", "reminder_confirmed_at", "reminder_channels", "reminder_issue_type", "reminder_issue_at", "reminder_issue_message", "reminder_requested_date"):
                p_copy.pop(k, None)
            wo.prices = p_copy
            wo.date_confirmed_at = None
            wo.date_confirmed_ip = None
            wo.reschedule_requested = False
            wo.reschedule_reason = None
            flag_modified(wo, "prices")
            db.commit()
        except Exception:
            pass
    # Notificarea pe WhatsApp și Email se trimite DOAR dacă utilizatorul a bifat/confirmat explicit trimiterea (send_notification=True)
    should_notify_client = (not only_time_changed_same_day) and bool(getattr(payload, 'send_notification', False))

    if should_notify_client:
        if getattr(wo, 'token', None):
            from sqlalchemy.orm.attributes import flag_modified
            now_rem_iso = datetime.utcnow().isoformat() + "Z"
            wo.client_notified = True
            p_notify = dict(wo.prices or {})
            p_notify["reminder_sent_at"] = now_rem_iso
            p_notify.pop("reminder_confirmed_at", None)
            wo.prices = p_notify
            flag_modified(wo, "prices")

            hist_notify = list(wo.date_history) if isinstance(wo.date_history, list) else []
            hist_notify.append({
                "action": "reminder_sent",
                "timestamp": now_rem_iso,
                "by": current_admin.full_name or "Admin"
            })
            wo.date_history = hist_notify
            flag_modified(wo, "date_history")
            db.commit()

            from app.services.email_service import send_planning_update_email
            from app.services.whatsapp_service import send_planning_update_whatsapp
            
            raw_cl_lang = (getattr(wo, 'client_language', 'fr') or 'fr').lower().split('-')[0].strip()
            client_lang = raw_cl_lang if raw_cl_lang in ('fr', 'nl', 'en') else 'fr'
            confirm_url = f"https://davidechape.pontaj.app/confirm/{wo.token}?lang={client_lang}"
            if hasattr(wo.start_date, 'strftime'):
                formatted_date = wo.start_date.strftime("%d/%m/%Y")
            elif wo.start_date:
                parts = str(wo.start_date).split("T")[0].split("-")
                formatted_date = f"{parts[2]}/{parts[1]}/{parts[0]}" if len(parts) == 3 else str(wo.start_date)
            else:
                formatted_date = "À déterminer"

            email_ok = False
            whatsapp_ok = False
            if wo.client_email:
                try:
                    send_planning_update_email(wo.client_email, wo.client_name, getattr(wo, 'client_language', 'fr'), confirm_url, formatted_date, org_id=wo.organization_id, wo_id=wo.id)
                    email_ok = True
                except Exception as e:
                    print(f"Failed to send planning update email: {e}")
            if wo.client_phone:
                try:
                    wa_res = send_planning_update_whatsapp(wo.client_phone, wo.client_name, getattr(wo, 'client_language', 'fr'), confirm_url, formatted_date)
                    whatsapp_ok = bool(wa_res) if wa_res is not None else True
                except Exception as e:
                    print(f"Failed to send planning update whatsapp: {e}")

            try:
                p_ch = dict(wo.prices or {})
                p_ch["reminder_channels"] = {"whatsapp": whatsapp_ok, "email": email_ok}
                wo.prices = p_ch
                flag_modified(wo, "prices")
                db.commit()
            except Exception:
                pass
            
            # Adauga un mesaj in chat (fără ora internă din planning)
            try:
                from app.models import WorkOrderMessage
                chat_fr = f"✅ L'équipe Davide Chape vous a programmé pour le {formatted_date}."
                chat_nl = f"✅ Het Davide Chape team heeft u ingepland op {formatted_date}."
                chat_en = f"✅ The Davide Chape team has scheduled you for {formatted_date}."
                chat_ro = f"✅ Echipa Davide Chape v-a programat pentru {formatted_date}."
                
                auto_msg = WorkOrderMessage(
                    work_order_id=wo.id,
                    sender="system",
                    message=chat_fr,
                    translations={
                        "fr": chat_fr,
                        "nl": chat_nl,
                        "en": chat_en,
                        "ro": chat_ro
                    }
                )
                db.add(auto_msg)
                db.commit()
            except Exception as e:
                print(f"Failed to add system message to chat: {e}")
        else:
            print(f"Skipped planning notification for WO {wo.id} because it lacks a token")
    else:
        # Same-day time reorder or notification not requested: do NOT notify client.
        pass
    
    # ── Invalidare cache logistic — NUMAI dacă s-a schimbat echipa sau adresa ──
    # Nu recalculăm la fiecare update (costuri API Google!)
    # Ștergem cache-ul → se va recalcula lazy la primul acces la pagina Logistică
    logistics_invalidating_fields = {"assigned_team_id", "site_address", "site_latitude", "site_longitude", "start_date"}
    if logistics_invalidating_fields.intersection(set(update_data.keys())):
        try:
            from app.models import LogisticsDailyPlan
            if wo.start_date:
                existing_plan = db.query(LogisticsDailyPlan).filter(
                    LogisticsDailyPlan.organization_id == current_admin.organization_id,
                    LogisticsDailyPlan.date == wo.start_date
                ).first()
                if existing_plan:
                    db.delete(existing_plan)
                    db.commit()
                    print(f"Cache logistic invalidat pentru {wo.start_date} (echipă/adresă schimbată pe WO {wo_id})")
        except Exception as e:
            print(f"Logistics cache invalidation warning: {e}")

    # Păstrează metadata de retrimitere deviz și marchează modificarea neretrimisă când s-au schimbat date comerciale
    _quote_meta_keys = (
        "quote_unsent_changes", "quote_modified_at", "quote_modified_by",
        "quote_last_sent_at", "quote_last_sent_by", "quote_last_sent_channels",
        "quote_last_sent_was_update", "site_logistics", "bremat_data"
    )
    def _strip_non_quote_price_keys(d):
        if not isinstance(d, dict):
            return {}
        return {
            k: v for k, v in d.items()
            if not str(k).startswith(("reminder_", "quote_", "_modified_", "actual_"))
            and k not in ("invoice", "site_logistics", "bremat_data")
        }

    if isinstance(wo.prices, dict):
        p_merged = dict(wo.prices)
        for mk in _quote_meta_keys:
            if mk not in p_merged and mk in old_prices_dict:
                p_merged[mk] = old_prices_dict[mk]
        wo.prices = p_merged

    new_site_address_check = (wo.site_address or "").strip()
    quote_content_changed = (
        ("volumes" in update_data and str(wo.volumes) != old_volumes_str)
        or ("proforma_data" in update_data and str(wo.proforma_data) != old_proforma_str)
        or ("estimated_price" in update_data and str(wo.estimated_price) != old_estimated_price)
        or ("site_address" in update_data and new_site_address_check and new_site_address_check != old_site_address)
        or ("work_type" in update_data and str(wo.work_type or "") != old_work_type)
        or ("use_vat" in update_data)
        or ("prices" in update_data and _strip_non_quote_price_keys(wo.prices) != _strip_non_quote_price_keys(old_prices_dict))
    )
    was_already_sent_to_client = bool(
        old_prices_dict.get("quote_last_sent_at")
        or old_status in ("sent", "confirmed", "scheduled", "in_progress")
        or old_prices_dict.get("disable_preferential_pricing")
        or getattr(wo, "client_signature", None)
        or getattr(wo, "confirmed_at", None)
        or str(getattr(wo, "source", "") or "").lower() in ("devis_online", "public_calculator", "we-r", "website", "online")
    )
    if quote_content_changed and was_already_sent_to_client and not getattr(wo, "is_invoiced", False) and wo.status not in ("completed", "cancelled"):
        p_q = dict(wo.prices) if isinstance(wo.prices, dict) else {}
        p_q["quote_unsent_changes"] = True
        p_q["quote_modified_at"] = datetime.utcnow().isoformat() + "Z"
        p_q["quote_modified_by"] = current_admin.full_name
        wo.prices = p_q
        flag_modified(wo, "prices")

    # Commit any remaining changes (e.g., auto_msg from discount update)
    db.commit()

    # Dacă au apărut modificări la prețuri, volume sau date financiare, regenerăm PDF-ul automat
    needs_pdf = any(k in update_data for k in ["volumes", "prices", "proforma_data", "estimated_price"])
    
    if any(k in update_data for k in ["volumes", "prices", "site_latitude", "site_longitude", "site_address"]):
        try:
            sync_work_order_prices(wo.id, db, current_admin)
            db.refresh(wo)
        except Exception as e:
            print(f"Failed to auto-sync prices on update: {e}")

    if needs_pdf and (wo.is_quote or wo.is_invoiced or getattr(wo, 'pdf_path', None)):
        background_tasks.add_task(regenerate_pdf_task, wo.id)

    return _serialize(wo, db)

async def regenerate_pdf_task(wo_id: str):
    from app.database import SessionLocal
    from app.models import WorkOrder
    from app.services.pdf_generator import generate_quote_pdf, generate_invoice_pdf
    
    db = SessionLocal()
    try:
        wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id).first()
        if not wo:
            return
            
        client = wo.client
        if getattr(wo, 'is_invoiced', False):
            new_pdf = await generate_invoice_pdf(wo, client)
        else:
            new_pdf = await generate_quote_pdf(wo, client)
            
        if new_pdf:
            wo.pdf_path = new_pdf
            db.commit()
    except Exception as e:
        print(f"Eroare generare PDF auto-update: {e}")
    finally:
        db.close()


# ──────────────────────────────────────────────────────────────────────────────
# SYNC PRICES
# ──────────────────────────────────────────────────────────────────────────────
def get_driving_distance_km(origin: str, destination: str) -> float:
    if not origin or not destination:
        return 0.0
    orig_clean = origin.strip().lower()
    dest_clean = destination.strip().lower()
    if orig_clean == dest_clean:
        return 0.0
    cache_key = f"{orig_clean}|{dest_clean}"
    with _distance_matrix_lock:
        if cache_key in _distance_matrix_cache:
            return _distance_matrix_cache[cache_key]

    import requests
    import os
    api_key = os.getenv("GOOGLE_MAPS_API_KEY")
    if not api_key:
        return 0.0
    
    url = "https://maps.googleapis.com/maps/api/distancematrix/json"
    params = {
        "origins": origin,
        "destinations": destination,
        "key": api_key,
        "units": "metric"
    }
    try:
        res = requests.get(url, params=params, timeout=5)
        if res.status_code == 200:
            data = res.json()
            if data.get("rows") and data["rows"][0].get("elements"):
                element = data["rows"][0]["elements"][0]
                el_status = element.get("status")
                if el_status == "OK":
                    km = round(element["distance"]["value"] / 1000.0, 2)
                    with _distance_matrix_lock:
                        _distance_matrix_cache[cache_key] = km
                        _distance_matrix_cache[f"{dest_clean}|{orig_clean}"] = km
                    return km
                elif el_status in ("ZERO_RESULTS", "NOT_FOUND"):
                    # Negative cache: nu mai re-interogăm Google Distance Matrix pentru o adresă inexistentă
                    with _distance_matrix_lock:
                        _distance_matrix_cache[cache_key] = 0.0
                        _distance_matrix_cache[f"{dest_clean}|{orig_clean}"] = 0.0
                    return 0.0
    except Exception as e:
        print(f"Error calculating distance: {e}")
    return 0.0

@router.post("/work-orders/{wo_id}/sync-prices")
def sync_work_order_prices(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
        
    pricing = db.query(PricingSetting).filter(
        PricingSetting.organization_id == current_admin.organization_id,
        PricingSetting.client_id == (wo.client_id if wo.client_id else None)
    ).first()
    
    if not pricing and wo.client_id:
        pricing = db.query(PricingSetting).filter(
            PricingSetting.organization_id == current_admin.organization_id,
            PricingSetting.client_id == None
        ).first()
        
    if not pricing:
        raise HTTPException(status_code=404, detail="Setările de preț globale nu au fost găsite.")
        
    try:
        from app.services.pricing_engine import calculate_quote_price
        
        surfaces_data = []
        isolations_data = []
        
        for vol in (wo.volumes or []):
            label = str(vol.get('label') or '').lower()
            qty = float(vol.get('quantity') or 0)
            if qty <= 0:
                continue
                
            if 'pur' in label or 'mousse' in label:
                isolations_data.append({
                    'type': 'pur',
                    'surface': qty,
                    'thickness': float(vol.get('thickness') or 3),
                    'pur_aspiration': vol.get('pur_aspiration', False),
                    'pur_niveller': vol.get('pur_niveller', False),
                    'pur_poncage': vol.get('pur_poncage', False),
                    'pur_protection': vol.get('pur_protection', False),
                    'pur_aspiration_surface': vol.get('pur_aspiration_surface'),
                    'pur_niveller_surface': vol.get('pur_niveller_surface'),
                    'pur_poncage_surface': vol.get('pur_poncage_surface'),
                    'pur_protection_surface': vol.get('pur_protection_surface'),
                })
            elif 'eps' in label or 'thermobeton' in label:
                isolations_data.append({
                    'type': 'eps',
                    'surface': qty,
                    'thickness': float(vol.get('thickness') or 5),
                    'volume_m3': float(vol.get('volume_m3') or (qty * float(vol.get('thickness') or 5) / 100.0)),
                    'eps_surface': float(vol.get('eps_surface') or qty),
                })
            else:
                surfaces_data.append({
                    'surface': qty,
                    'thickness': float(vol.get('thickness') or 0),
                    'has_foil': vol.get('has_foil', False),
                    'has_mesh': vol.get('has_mesh', False),
                    'has_fiber': vol.get('has_fiber', False),
                    'has_duramint': vol.get('has_duramint', False),
                    'foil_surface': vol.get('foil_surface'),
                    'mesh_surface': vol.get('mesh_surface'),
                    'fiber_surface': vol.get('fiber_surface'),
                    'label': vol.get('label', '')
                })
        
        pricing_data = dict(wo.prices) if wo.prices else {}
        
        # Calculate distance if not present — prioritate: 1) route_distance_km deja salvat, 2) Haversine * 1.3 din coordonate GPS (0 cost Google), 3) fallback cache-uit DistanceMatrix
        distance_km = float(pricing_data.get('distance_km', 0))
        if distance_km <= 0 and float(wo.route_distance_km or 0) > 0:
            distance_km = round(float(wo.route_distance_km) / 2.0, 2)
            pricing_data['distance_km'] = distance_km

        if distance_km <= 0 and (wo.site_address or (wo.site_latitude and wo.site_longitude)):
            import math
            from app.models import LogisticBase
            bases = db.query(LogisticBase).filter(LogisticBase.organization_id == current_admin.organization_id).all()
            site_lat = wo.site_latitude
            site_lng = wo.site_longitude
            if (not site_lat or not site_lng) and wo.site_address:
                geo = _geocode_address_cached(wo.site_address)
                if geo:
                    site_lat, site_lng = geo
                    wo.site_latitude, wo.site_longitude = site_lat, site_lng

            if site_lat and site_lng and bases:
                def _haversine_sync(lat1, lon1, lat2, lon2):
                    R = 6371.0
                    dLat = math.radians(lat2 - lat1)
                    dLon = math.radians(lon2 - lon1)
                    a = math.sin(dLat / 2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dLon / 2)**2
                    return R * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))

                min_dist = 999999.0
                for base_record in bases:
                    if base_record.latitude and base_record.longitude:
                        d_km = round(_haversine_sync(base_record.latitude, base_record.longitude, float(site_lat), float(site_lng)) * 1.3, 2)
                        if 0 < d_km < min_dist:
                            min_dist = d_km
                if min_dist < 999999.0:
                    distance_km = min_dist
                    pricing_data['distance_km'] = distance_km
            elif bases and wo.site_address:
                min_dist = 999999.0
                for base_record in bases:
                    if base_record.address:
                        dist = get_driving_distance_km(base_record.address, wo.site_address)
                        if 0 < dist < min_dist:
                            min_dist = dist
                if min_dist < 999999.0:
                    distance_km = min_dist
                    pricing_data['distance_km'] = distance_km
        
        # Map wo.prices (shorthand) -> pricing_engine (full names)
        field_map = {
            'base': 'base_price_sqm',
            'base_large': 'base_price_sqm_large',
            'base_threshold': 'base_large_threshold_sqm',
            'extra': 'extra_thickness_price_per_cm',
            'extra_large': 'extra_thickness_price_per_cm_large',
            'extra_threshold': 'extra_thickness_large_threshold_sqm',
            'standard_thickness': 'standard_thickness_cm',
            'foil': 'plastic_foil_price_sqm',
            'mesh': 'metal_mesh_price_sqm',
            'fiber': 'fiber_price_sqm',
            'fiber_large': 'fiber_price_sqm_large',
            'fiber_threshold': 'fiber_large_threshold_sqm',
        }
        for short, full in field_map.items():
            if short in pricing_data and full not in pricing_data:
                pricing_data[full] = pricing_data[short]
                
        # Merge current pricing settings into pricing_data
        pricing_dict = {}
        for column in pricing.__table__.columns:
            if column.name not in ('id', 'organization_id', 'client_id', 'created_at', 'updated_at'):
                val = getattr(pricing, column.name)
                # Fallback to convert datetime if any other exists
                from datetime import datetime, date
                if isinstance(val, (datetime, date)):
                    val = val.isoformat()
                pricing_dict[column.name] = val
            
        for k, v in pricing_dict.items():
            if k not in pricing_data or pricing_data[k] is None:
                pricing_data[k] = v
                
        # Also copy back to short names so wo.prices saves them
        reverse_map = {v: k for k, v in field_map.items()}
        for full, short in reverse_map.items():
            if full in pricing_data:
                pricing_data[short] = pricing_data[full]
                
        # Curățăm flag-urile de override manual pentru că am sincronizat cu etalonul
        pricing_data.pop('_modified_at', None)
        pricing_data.pop('_modified_by', None)
                
        wo.prices = pricing_data
        
        client_type = 'fizica'
        if wo.client and hasattr(wo.client, 'client_type') and wo.client.client_type:
            client_type = wo.client.client_type
            
        payload = {
            'surfaces': surfaces_data,
            'isolations': isolations_data,
            'distance_km': distance_km,
            'client_type': client_type,
            'work_type': wo.work_type or 'new'
        }
        
        result = calculate_quote_price(payload, pricing_data)
        
        if result and 'total_net' in result:
            wo.estimated_price = result['total_net']
        
        from datetime import datetime
        wo.updated_at = datetime.utcnow()
        db.commit()
    except Exception as e:
        db.rollback()
        print("Failed to auto-recalculate estimated price after sync:", str(e))
        pass

    return {"message": "Prices synchronized successfully", "prices": wo.prices, "estimated_price": wo.estimated_price}


# ──────────────────────────────────────────────────────────────────────────────
# DELETE
# ──────────────────────────────────────────────────────────────────────────────
@router.delete("/work-orders/{wo_id}")
def delete_work_order(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
    if wo.is_invoiced or getattr(wo, "billtobox_status", None) == "sent":
        raise HTTPException(
            status_code=400,
            detail="Impossible de supprimer une commande déjà facturée ou envoyée via Peppol. Utilisez un avoir / storno."
        )
        
    if wo.status == "draft":
        sync_work_order_reservations(db, current_admin.organization_id, wo.materials or [], [])
        
    wo.status = "deleted"
    db.commit()

    log_audit(
        db=db,
        organization_id=current_admin.organization_id,
        admin_id=current_admin.id,
        action="DELETE_WORK_ORDER",
        resource_type="WorkOrder",
        resource_id=wo.id,
        details={"message": f"Deleted work order/quote {wo.quote_number or wo.invoice_number}"}
    )

    return {"ok": True}


# ──────────────────────────────────────────────────────────────────────────────
# RESTORE (Arhiva)
# ──────────────────────────────────────────────────────────────────────────────
@router.post("/work-orders/{wo_id}/restore")
def restore_work_order(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
        
    if wo.status != "deleted":
        raise HTTPException(status_code=400, detail="Comanda nu este în arhivă.")
        
    wo.status = "draft"
    db.commit()
    return {"ok": True}


# ──────────────────────────────────────────────────────────────────────────────
# PHOTOS — Upload poze instructiuni (admin) si vizualizare
# ──────────────────────────────────────────────────────────────────────────────

PHOTO_UPLOAD_DIR = "uploads/work_order_photos"
os.makedirs(PHOTO_UPLOAD_DIR, exist_ok=True)


@router.post("/work-orders/{wo_id}/photos")
async def upload_instruction_photo(
    wo_id: str,
    file: UploadFile = File(...),
    description: Optional[str] = Form(None),
    photo_type: str = Form("instruction"),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """
    Adminul uploadaza poze cu instructiuni la comanda (cod intrare, detalii acces).
    Aceste poze sunt INTERNE — vazute de echipa, NU merg la clientul final.
    """
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost gasita.")

    allowed = {"image/jpeg", "image/jpg", "image/png", "image/webp"}
    if file.content_type not in allowed:
        raise HTTPException(status_code=400, detail="Doar imagini JPG, PNG sau WebP.")

    content = await file.read()
    if len(content) > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Fisier prea mare. Maxim 20MB.")

    ext = os.path.splitext(file.filename or "photo.jpg")[1].lower() or ".jpg"
    safe_filename = f"{uuid.uuid4().hex[:8]}{ext}"
    storage_path = f"work_orders/{wo_id}/{safe_filename}"

    try:
        from app.storage import upload_file, get_content_type
        file_url = upload_file(content, storage_path, get_content_type(safe_filename))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Eroare upload: {str(e)}")

    photo = WorkOrderPhoto(
        id=str(uuid.uuid4()),
        work_order_id=wo_id,
        uploaded_by_id=None,  # admin (nu user)
        photo_path=storage_path,
        description=description,
        file_size=len(content),
        photo_type=photo_type
    )
    db.add(photo)
    db.commit()

    ocr_data = None
    bremat_data = None
    if photo_type == "machine_computer":
        from app.services.vision_ocr import extract_machine_screen_data, save_bremat_ocr_to_work_order
        ocr_data = extract_machine_screen_data(image_bytes=content)
        bremat_data = save_bremat_ocr_to_work_order(db, wo, ocr_data, photo_id=photo.id)

    return {
        "photo_id": photo.id,
        "photo_url": file_url,
        "photo_type": photo_type,
        "ocr_data": ocr_data,
        "bremat_data": bremat_data,
        "message": "Poza a fost adaugata cu succes."
    }


@router.post("/work-orders/{wo_id}/photos/{photo_id}/re-ocr")
def admin_re_ocr_photo(
    wo_id: str,
    photo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Re-analizează poza ecranului Bremat și salvează datele separate în work_orders.prices['bremat_data']."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id,
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost gasita.")

    photo = db.query(WorkOrderPhoto).filter(
        WorkOrderPhoto.id == photo_id,
        WorkOrderPhoto.work_order_id == wo_id,
    ).first()
    if not photo:
        raise HTTPException(status_code=404, detail="Poza nu a fost gasita.")

    import requests as _requests
    url = get_file_url(photo.photo_path)
    try:
        res = _requests.get(url, timeout=20)
        res.raise_for_status()
        content = res.content
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Eroare la descarcarea pozei: {str(exc)}")

    from app.services.vision_ocr import extract_machine_screen_data, save_bremat_ocr_to_work_order
    ocr_data = extract_machine_screen_data(image_bytes=content)
    bremat_data = save_bremat_ocr_to_work_order(db, wo, ocr_data, photo_id=photo.id)

    return {
        "ocr_data": ocr_data,
        "bremat_data": bremat_data,
        "ai_sand_kg": getattr(wo, "ai_sand_kg", None),
        "ai_cement_kg": getattr(wo, "ai_cement_kg", None),
    }


@router.get("/work-orders/{wo_id}/photos")
def list_work_order_photos(
    wo_id: str,
    photo_type: Optional[str] = None,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Lista pozelor unei comenzi. Adminul vede toate tipurile."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost gasita.")

    q = db.query(WorkOrderPhoto).filter(WorkOrderPhoto.work_order_id == wo_id)
    if photo_type:
        q = q.filter(WorkOrderPhoto.photo_type == photo_type)
    photos = q.order_by(WorkOrderPhoto.uploaded_at.asc()).all()

    return [{
        "id": p.id,
        "url": get_file_url(p.photo_path),
        "description": p.description,
        "photo_type": p.photo_type,
        "uploaded_at": p.uploaded_at.isoformat(),
        "uploaded_by_id": p.uploaded_by_id
    } for p in photos]


@router.delete("/work-orders/{wo_id}/photos/{photo_id}")
def delete_instruction_photo(
    wo_id: str,
    photo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Sterge o poza de instructiuni (scoped pe organizatie)."""
    from app.storage import delete_file
    q = db.query(WorkOrder).filter(WorkOrder.id == wo_id)
    if current_admin.organization_id:
        q = q.filter(WorkOrder.organization_id == current_admin.organization_id)
    if not q.first():
        raise HTTPException(status_code=404, detail="Comanda nu a fost gasita.")
    photo = db.query(WorkOrderPhoto).filter(
        WorkOrderPhoto.id == photo_id,
        WorkOrderPhoto.work_order_id == wo_id
    ).first()
    if not photo:
        raise HTTPException(status_code=404, detail="Poza nu a fost gasita.")
    # Sterge fisierul
    try:
        delete_file(photo.photo_path)
    except Exception:
        pass
    db.delete(photo)
    db.commit()
    return {"ok": True}


# ──────────────────────────────────────────────────────────────────────────────
# READ/UNREAD
# ──────────────────────────────────────────────────────────────────────────────
@router.post("/work-orders/{wo_id}/mark-read")
def mark_work_order_read(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Not found")
    
    reads = list(wo.read_by_admins) if wo.read_by_admins else []
    if current_admin.id not in reads:
        reads.append(current_admin.id)
        wo.read_by_admins = reads
        from sqlalchemy.orm.attributes import flag_modified
        flag_modified(wo, "read_by_admins")
        db.commit()
    return {"ok": True}

@router.post("/work-orders/{wo_id}/mark-unread")
def mark_work_order_unread(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Not found")
    
    reads = list(wo.read_by_admins) if wo.read_by_admins else []
    if current_admin.id in reads:
        reads.remove(current_admin.id)
        wo.read_by_admins = reads
        from sqlalchemy.orm.attributes import flag_modified
        flag_modified(wo, "read_by_admins")
        db.commit()
    return {"ok": True}


# ──────────────────────────────────────────────────────────────────────────────
# SEND — schimbă status în "sent"
# ──────────────────────────────────────────────────────────────────────────────
@router.post("/work-orders/{wo_id}/send")
def send_work_order(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Marchează comanda ca trimisă. Returneaza link-ul public."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
    if wo.status not in ["draft", "sent", "completed"]:
        raise HTTPException(status_code=400, detail="Doar comenzile noi sau finalizate pot fi trimise la client.")
    
    if wo.status == "draft":
        wo.status = "sent"
        db.commit()
        db.refresh(wo)

    # Construiește link-ul public
    org = db.query(Organization).filter(Organization.id == wo.organization_id).first()
    if org and org.slug:
        base_url = f"https://{org.slug}.pontaj.app"
    else:
        base_url = "http://localhost:5678"
    
    confirm_url = f"{base_url}/confirm/{wo.token}"
            
    return {**_serialize(wo, db), "confirm_url": confirm_url}


# ──────────────────────────────────────────────────────────────────────────────
# FINAL INVOICE UPLOAD
# ──────────────────────────────────────────────────────────────────────────────
@router.post("/work-orders/{wo_id}/final-invoice")
async def upload_final_invoice(
    wo_id: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Upload factura finala pentru comanda."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost gasita.")

    if file.content_type not in ["application/pdf", "image/jpeg", "image/png"]:
        raise HTTPException(status_code=400, detail="Doar PDF, JPG sau PNG sunt permise.")

    content = await file.read()
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Fisierul este prea mare. Maxim 10MB.")

    ext = os.path.splitext(file.filename or "invoice.pdf")[1].lower() or ".pdf"
    safe_filename = f"final_invoice_{uuid.uuid4().hex[:8]}{ext}"
    storage_path = f"work_orders/{wo_id}/{safe_filename}"

    try:
        from app.storage import upload_file, get_content_type
        file_url = upload_file(content, storage_path, get_content_type(safe_filename))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Eroare upload: {str(e)}")

    # Update WorkOrder — auto-mark as invoiced on PDF upload
    wo.final_invoice_path = storage_path
    if not wo.is_invoiced:
        wo.is_invoiced = True
        wo.invoiced_at = datetime.utcnow()
    db.commit()
    db.refresh(wo)

    return _serialize(wo, db)


# ──────────────────────────────────────────────────────────────────────────────
# INVOICE STATUS — marcare manuală facturat/nefacturat
# ──────────────────────────────────────────────────────────────────────────────
class InvoiceStatusUpdate(BaseModel):
    is_invoiced: bool
    invoice_number: Optional[str] = None
    invoice_notes: Optional[str] = None

@router.patch("/work-orders/{wo_id}/invoice-status")
async def update_invoice_status(
    wo_id: str,
    payload: InvoiceStatusUpdate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Marchează manual o comandă ca facturată sau nefacturată."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
    if payload.is_invoiced and wo.status in ("cancelled", "deleted"):
        raise HTTPException(
            status_code=400,
            detail="Impossible de facturer une commande annulée ou supprimée."
        )

    wo.is_invoiced = payload.is_invoiced
    wo.invoiced_at = datetime.utcnow() if payload.is_invoiced and not wo.invoiced_at else (None if not payload.is_invoiced else wo.invoiced_at)
    if payload.invoice_number is not None:
        wo.invoice_number = payload.invoice_number or None
    elif payload.is_invoiced and not wo.invoice_number:
        from app.services.sequence_service import get_next_invoice_number
        wo.invoice_number = get_next_invoice_number(db, current_admin.organization_id, "INV")
    if payload.invoice_notes is not None:
        wo.invoice_notes = payload.invoice_notes or None

    # Generate PDF automatically if invoiced
    if wo.is_invoiced and not wo.pdf_path:
        from app.models import Client
        client = None
        if wo.client_id:
            client = db.query(Client).filter(Client.id == wo.client_id).first()
        try:
            new_pdf_path = await generate_invoice_pdf(wo, client)
            if new_pdf_path:
                wo.pdf_path = new_pdf_path
        except Exception as e:
            print(f"Eroare generare PDF auto: {e}")

    db.commit()
    db.refresh(wo)
    return _serialize(wo, db)


class ApproveQuoteRequest(BaseModel):
    start_date: Optional[str] = None
    start_time: Optional[str] = None
    discount: Optional[float] = None
    send_notification: bool = False

@router.post("/work-orders/{wo_id}/approve")
async def approve_quote(
    wo_id: str,
    payload: ApproveQuoteRequest,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Aprobă un deviz venit din online, opțional îi setează data/ora și discount-ul, generează PDF și trimite email/whatsapp."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")

    if not wo.is_quote:
        raise HTTPException(status_code=400, detail="Doar devizele (is_quote=True) pot fi aprobate astfel.")

    # Update info
    if payload.start_date:
        wo.start_date = payload.start_date
    if payload.start_time:
        wo.start_time = payload.start_time
    
    if payload.discount is not None:
        prices = wo.prices or {}
        prices["discount"] = payload.discount
        wo.prices = prices

    # Change status based on presence of date
    if payload.start_date:
        wo.status = "planning"
    else:
        wo.status = "pending"

    # Generate Quote PDF (Devis)
    from app.services.pdf_generator import generate_quote_pdf
    from app.models import Client
    client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
    
    try:
        pdf_path = await generate_quote_pdf(wo, client)
        if pdf_path:
            wo.pdf_path = pdf_path
    except Exception as e:
        print(f"Eroare generare PDF deviz: {e}")
        pdf_path = None

    db.commit()
    db.refresh(wo)

    # Trigger Email & WhatsApp notifications
    lang = (wo.client_language or "fr").lower()
    client_name = wo.client_name or "Client"
    client_phone = getattr(wo, "client_phone", "") or ""
    client_email = getattr(wo, "client_email", "") or ""
    
    frontend_url = os.getenv("FRONTEND_URL", "https://davidechape.pontaj.app")
    signing_url = f"{frontend_url}/quote/{wo.token}"
    
    if hasattr(wo.start_date, 'strftime'):
        date_str = wo.start_date.strftime("%d/%m/%Y")
    elif wo.start_date:
        parts = str(wo.start_date).split("T")[0].split("-")
        date_str = f"{parts[2]}/{parts[1]}/{parts[0]}" if len(parts) == 3 else str(wo.start_date)
    else:
        date_str = "À déterminer"

    from app.services.email_service import send_planning_update_email
    from app.services.whatsapp_service import send_planning_update_whatsapp

    # Send notifications ONLY if admin explicitly requested send_notification=True
    try:
        if getattr(payload, "send_notification", False) and wo.source_system == "devis_online":
            if client_email:
                send_planning_update_email(client_email, client_name, lang, signing_url, date_str)
            if client_phone:
                send_planning_update_whatsapp(client_phone, client_name, lang, signing_url, date_str)
            
            # Adauga mesaj in chat
            try:
                from app.models import WorkOrderMessage
                chat_fr = f"✅ L'équipe Davide Chape vous a programmé pour le {date_str}."
                chat_nl = f"✅ Het Davide Chape team heeft u ingepland op {date_str}."
                chat_en = f"✅ The Davide Chape team has scheduled you for {date_str}."
                chat_ro = f"✅ Echipa Davide Chape v-a programat pentru {date_str}."
                
                auto_msg = WorkOrderMessage(
                    work_order_id=wo.id,
                    sender="system",
                    message=chat_fr,
                    translations={
                        "fr": chat_fr,
                        "nl": chat_nl,
                        "en": chat_en,
                        "ro": chat_ro
                    }
                )
                db.add(auto_msg)
                db.commit()
            except Exception as msg_e:
                print(f"Eroare adaugare mesaj chat la aprobare: {msg_e}")
        else:
            print(f"Skipped approval notification for WO {wo.id} because source is {wo.source_system}")
    except Exception as e:
        print(f"Eroare trimitere notificari aprobare: {e}")

    return _serialize(wo, db)

@router.post("/work-orders/{wo_id}/status")
def change_status(
    wo_id: str,
    request: dict,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Schimbă manual statusul comenzii (in_progress, completed, cancelled)."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
    
    allowed = ["draft", "sent", "in_progress", "completed", "cancelled"]
    new_status = request.get("status")
    if new_status not in allowed:
        raise HTTPException(status_code=400, detail=f"Status invalid. Permise: {allowed}")
    
    old_status = wo.status
    wo.status = new_status
    
    if old_status not in ("completed", "cancelled") and new_status == "completed":
        consume_work_order_materials(db, current_admin.organization_id, wo.materials or [], wo.title, current_admin.id)
    elif old_status not in ("completed", "cancelled") and new_status == "cancelled":
        sync_work_order_reservations(db, current_admin.organization_id, wo.materials or [], [])
    elif old_status == "cancelled" and new_status not in ("completed", "cancelled"):
        sync_work_order_reservations(db, current_admin.organization_id, [], wo.materials or [])

    db.commit()
    db.refresh(wo)
    return _serialize(wo, db)


# ──────────────────────────────────────────────────────────────────────────────
# GET PUBLIC LINK
# ──────────────────────────────────────────────────────────────────────────────
@router.get("/work-orders/{wo_id}/link")
def get_public_link(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Returnează link-ul public al comenzii."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")

    org = db.query(Organization).filter(Organization.id == wo.organization_id).first()
    if org and org.slug:
        base_url = f"https://{org.slug}.pontaj.app"
    else:
        base_url = "http://localhost:5678"

    return {"confirm_url": f"{base_url}/confirm/{wo.token}", "token": wo.token}


# ──────────────────────────────────────────────────────────────────────────────
# GET SESSIONS (Pontaj) — ore lucrate pe această comandă
# ──────────────────────────────────────────────────────────────────────────────
@router.get("/work-orders/{wo_id}/sessions")
def get_work_order_sessions(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Returnează sesiunile de pontaj legate de o comandă de lucru, cu totalul de ore."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")

    segments = db.query(TimesheetSegment).filter(
        TimesheetSegment.work_order_id == wo_id
    ).order_by(TimesheetSegment.check_in_time.desc()).all()

    total_hours = 0.0
    result = []
    for seg in segments:
        if seg.check_out_time:
            h = (seg.check_out_time - seg.check_in_time).total_seconds() / 3600
            # scade pauzele
            if seg.break_start_time and seg.break_end_time:
                h -= (seg.break_end_time - seg.break_start_time).total_seconds() / 3600
            h = max(0.0, h)
        else:
            h = 0.0  # sesiune activă, fără checkout

        ts = db.query(Timesheet).filter(Timesheet.id == seg.timesheet_id).first()
        user = db.query(User).filter(User.id == ts.owner_user_id).first() if ts else None

        total_hours += h
        result.append({
            "segment_id": seg.id,
            "user_name": user.full_name if user else "Necunoscut",
            "date": str(ts.date) if ts else None,
            "check_in": seg.check_in_time.isoformat() if seg.check_in_time else None,
            "check_out": seg.check_out_time.isoformat() if seg.check_out_time else None,
            "hours": round(h, 2),
            "active": seg.check_out_time is None,
        })

    return {
        "work_order_id": wo_id,
        "total_hours": round(total_hours, 2),
        "sessions_count": len(result),
        "sessions": result,
    }


# ──────────────────────────────────────────────────────────────────────────────
# PATCH MATERIALS CONSUMED
# ──────────────────────────────────────────────────────────────────────────────
class MaterialsConsumedPayload(BaseModel):
    materials_consumed: list  # [{name, quantity, unit, note}]

@router.patch("/work-orders/{wo_id}/materials-consumed")
def update_materials_consumed(
    wo_id: str,
    payload: MaterialsConsumedPayload,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Salvează lista de materiale consumate pe o comandă de lucru.
    Scade automat cantitățile din magazie și creează tranzacții OUT."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")

    # Curăță și validează intrările
    cleaned = [
        {
            "name": str(m.get("name", "")).strip(),
            "quantity": str(m.get("quantity", "")).strip(),
            "unit": str(m.get("unit", "")).strip(),
            "note": str(m.get("note", "")).strip(),
        }
        for m in payload.materials_consumed
        if str(m.get("name", "")).strip()
    ]

    # ── Scade din magazie + creează tranzacții OUT ──────────────────────────
    deducted_items = []
    for mat in cleaned:
        name = mat["name"]
        try:
            qty = float(mat["quantity"]) if mat["quantity"] else 0.0
        except (ValueError, TypeError):
            qty = 0.0
        
        if qty <= 0:
            continue

        # Cauta articolul in magazie dupa nume (case-insensitive)
        item = db.query(WarehouseItem).filter(
            WarehouseItem.organization_id == current_admin.organization_id,
            WarehouseItem.name.ilike(name)
        ).first()

        if item:
            # Scade stocul (nu sub 0)
            item.total_quantity = max(0.0, (item.total_quantity or 0.0) - qty)
            item.updated_at = datetime.utcnow()

            # Creează tranzacție OUT
            tx = WarehouseTransaction(
                id=str(uuid.uuid4()),
                item_id=item.id,
                transaction_type="OUT",
                quantity=qty,
                date=date_today_import.today(),
                operated_by_id=current_admin.id,
                site_id=wo.site_id if wo.site_id else None,
                notes=f"Consumat pe comanda: {wo.title} (#{wo_id[:8]})",
            )
            db.add(tx)
            deducted_items.append({"name": name, "qty": qty, "item_id": item.id})

    wo.materials_consumed = cleaned
    wo.updated_at = datetime.utcnow()
    db.commit()
    db.refresh(wo)
    return {
        "materials_consumed": wo.materials_consumed or [],
        "deducted_from_stock": deducted_items
    }


# ─── ISTORIC ISOFLEX — fetch direct din Robaws API, fără import în DB ──────────

@router.get("/robaws-history")
def get_robaws_history(
    team_id: Optional[str] = None,
    page: int = 0,
    limit: int = 200,
    current_admin: Admin = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """
    Returnează lucrările din cache-ul local (rapid!).
    Nu face sync automat — sync-ul e manual via POST /sync-robaws.
    """
    from app.models import RobawsWorkOrderCache

    org_id = current_admin.organization_id
    if not org_id:
        raise HTTPException(status_code=403, detail="No organization")

    # Citește din cache
    q = db.query(RobawsWorkOrderCache).filter(
        RobawsWorkOrderCache.organization_id == org_id
    )
    if team_id:
        q = q.filter(RobawsWorkOrderCache.team_id == team_id)

    q = q.order_by(RobawsWorkOrderCache.date.desc())
    total = q.count()
    items = q.offset(page * limit).limit(limit).all()

    # Teams meta din cache
    teams_raw = db.query(
        RobawsWorkOrderCache.team_id,
        RobawsWorkOrderCache.team_name,
        func.count(RobawsWorkOrderCache.id)
    ).filter(
        RobawsWorkOrderCache.organization_id == org_id
    ).group_by(
        RobawsWorkOrderCache.team_id,
        RobawsWorkOrderCache.team_name
    ).all()

    teams_meta = [
        {"team_id": str(t[0]) if t[0] else "unknown", "team_name": t[1] or "—", "total": t[2]}
        for t in teams_raw
    ]

    # Check in_db status + get local IDs
    ext_ids = [i.ext_id for i in items]
    ext_id_to_local = {}
    if ext_ids:
        existing = db.query(WorkOrder.external_id, WorkOrder.id).filter(
            WorkOrder.external_id.in_(ext_ids),
            WorkOrder.organization_id == org_id
        ).all()
        ext_id_to_local = {e[0]: e[1] for e in existing}

    result_items = []
    for item in items:
        local_id = ext_id_to_local.get(item.ext_id)
        result_items.append({
            "ext_id": item.ext_id,
            "robaws_nr": item.robaws_nr,
            "title": item.title,
            "date": item.date,
            "client_name": item.client_name,
            "address": item.address,
            "status": item.status,
            "total_volume": item.total_volume or 0,
            "materials_summary": item.materials_summary,
            "team_id": str(item.team_id) if item.team_id else None,
            "team_name": item.team_name,
            "in_db": local_id is not None,
            "local_id": local_id,
            "raw": {
                "latitude": item.latitude,
                "longitude": item.longitude,
                "notes": item.notes,
            }
        })

    return {
        "items": result_items,
        "teams": teams_meta,
        "total": total,
        "page": page,
        "limit": limit,
    }


def _sync_robaws_cache(org_id: str, db: Session):
    """Sincronizează lucrările din Robaws în cache-ul local."""
    import requests as _req
    import re
    from app.models import RobawsWorkOrderCache
    from datetime import datetime

    # Șterge cache-ul vechi
    db.query(RobawsWorkOrderCache).filter(
        RobawsWorkOrderCache.organization_id == org_id
    ).delete()
    db.commit()

    teams_list = db.query(Team).filter(
        Team.organization_id == org_id,
        Team.is_active == True,
        Team.robaws_email != None,
        Team.robaws_email != ""
    ).all()

    if not teams_list:
        return

    # Collect TOATE lucrările din TOATE echipele, dedup by ext_id
    unique_items = {}  # ext_id -> {data + team info}

    for team in teams_list:
        api_key = team.robaws_email
        api_secret = team.robaws_password
        if not api_key or not api_secret:
            continue

        try:
            all_items = []
            offset = 0
            batch_size = 100
            total_api = None
            while True:
                url = f"https://app.robaws.com/api/v2/work-orders?limit={batch_size}&offset={offset}&include=lineItems"
                r = _req.get(url, auth=(api_key, api_secret),
                            headers={"Accept": "application/json"}, timeout=15)
                if r.status_code != 200:
                    break
                data = r.json()
                items = data.get("items", [])
                if total_api is None:
                    total_api = data.get("totalItems", 0)
                all_items.extend(items)
                if not items or len(all_items) >= total_api:
                    break
                offset += len(items)

            for item in all_items:
                ext_id = str(item.get("id", ""))
                if not ext_id or ext_id in unique_items:
                    continue  # Skip dacă deja procesat

                addr_obj = item.get("address") or {}
                addr_parts = []
                if addr_obj.get("addressLine1"): addr_parts.append(addr_obj["addressLine1"])
                if addr_obj.get("postalCode"):   addr_parts.append(addr_obj["postalCode"])
                if addr_obj.get("city"):         addr_parts.append(addr_obj["city"])

                client_obj = item.get("client") or {}
                client_name = client_obj.get("name", "") if isinstance(client_obj, dict) else ""

                line_items = item.get("lineItems", [])
                volumes_found = []
                materials_found = []
                for li in line_items:
                    qty = float(li.get("quantity") or 0)
                    unit = (li.get("unitType") or "").lower()
                    desc = (li.get("description") or "")
                    if unit in ["m2", "m²", "m3", "m³"] and qty > 0:
                        volumes_found.append(qty)
                    if desc:
                        materials_found.append(f"{desc} ({qty} {unit})" if qty else desc)

                total_volume = max(volumes_found) if volumes_found else 0.0
                if total_volume == 0.0:
                    title_str = item.get("title") or ""
                    vol_match = re.search(r'([\d.,]+)\s*m[²³2]', title_str)
                    if vol_match:
                        try:
                            total_volume = float(vol_match.group(1).replace(',', '.'))
                        except:
                            pass

                unique_items[ext_id] = {
                    "team_id": str(team.id),
                    "team_name": team.name,
                    "ext_id": ext_id,
                    "robaws_nr": str(item.get("number") or item.get("id")),
                    "title": item.get("title", ""),
                    "date": datetime.fromisoformat(item.get("date")) if item.get("date") else None,
                    "client_name": client_name,
                    "address": ", ".join(addr_parts),
                    "status": item.get("status", ""),
                    "total_volume": round(total_volume, 2),
                    "materials_summary": "; ".join(materials_found[:5]),
                    "latitude": addr_obj.get("latitude"),
                    "longitude": addr_obj.get("longitude"),
                    "notes": item.get("description") or item.get("notes") or "",
                }

        except Exception as e:
            print(f"Sync error for team {team.name}: {e}")

    # Bulk insert toate lucrările unice
    for data in unique_items.values():
        db.add(RobawsWorkOrderCache(
            organization_id=org_id,
            **data
        ))
    db.commit()
    print(f"Synced {len(unique_items)} unique work orders from Robaws")


@router.post("/sync-robaws")
def sync_robaws(
    current_admin: Admin = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Sincronizează lucrările din Robaws API în cache-ul local."""
    org_id = current_admin.organization_id
    if not org_id:
        raise HTTPException(status_code=403, detail="No organization")

    _sync_robaws_cache(org_id, db)

    from app.models import RobawsWorkOrderCache
    total = db.query(RobawsWorkOrderCache).filter(
        RobawsWorkOrderCache.organization_id == org_id
    ).count()

    return {"message": "Sincronizare completă", "total_cached": total}

@router.post("/work-orders/{wo_id}/generate-proforma")
def generate_proforma(
    wo_id: str,
    payload: dict = Body(default=None),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    from datetime import datetime
    from app.models import Client
    
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
    
    proforma_route = f"/proforma/{wo.id}"
    
    wo.proforma_path = proforma_route
    wo.proforma_issued_at = datetime.utcnow()
    
    # Genereaza numar secvential DEV daca nu exista
    if not wo.quote_number:
        from app.services.sequence_service import get_next_quote_number
        wo.quote_number = get_next_quote_number(db, current_admin.organization_id, "DEV")
    
    if payload:
        # Extrage si salveaza clientul
        client_mode = payload.get("client_mode")
        if client_mode == "new" and payload.get("clientName"):
            clean_pn = re.sub(r"\s+", " ", str(payload.get("clientName")).strip())
            existing_client = db.query(Client).filter(
                Client.organization_id == current_admin.organization_id,
                func.lower(func.trim(Client.name)) == clean_pn.lower()
            ).first()
            if not existing_client:
                new_cl = Client(
                    organization_id=current_admin.organization_id,
                    name=clean_pn,
                    email=payload.get("client_email"),
                    phone=payload.get("client_phone"),
                    client_type=payload.get("client_type", "fizica"),
                    country=payload.get("client_country", "RO"),
                    cui=payload.get("client_company_vat"),
                    address=payload.get("client_address")
                )
                db.add(new_cl)
                db.flush()
                wo.client_id = new_cl.id
                wo.client_name = new_cl.name
        elif client_mode == "existing" and payload.get("client_id"):
            wo.client_id = payload.get("client_id")
            if payload.get("clientName"):
                wo.client_name = payload.get("clientName")
                
        # Salvează datele proformei (itemi, suprafață, grosime, TVA) în baza de date
        wo.proforma_data = payload
    db.commit()
    
    return {
        "message": "Proformă generată cu succes",
        "proforma_path": wo.proforma_path,
        "proforma_issued_at": wo.proforma_issued_at.isoformat()
    }

@router.post("/work-orders/{wo_id}/convert-to-order")
def convert_quote_to_order(
    wo_id: str,
    payload: dict = Body(...),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Quote not found")
        
    start_date_str = payload.get("start_date")
    if not start_date_str:
        raise HTTPException(status_code=400, detail="start_date is required")
        
    from datetime import datetime
    try:
        wo.start_date = datetime.strptime(start_date_str, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date format. Use YYYY-MM-DD")
        
    wo.is_quote = False
    wo.status = "draft"
    db.commit()
    
    return {"message": "Quote converted to Work Order", "work_order": _serialize(wo, db)}

@router.get("/work-orders/{wo_id}/peppol-xml")
def download_peppol_ubl_xml_endpoint(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """
    Generează și descarcă fișierul XML Peppol BIS 3.0 / e-FFF (UBL 2.1 Belgia) pentru o lucrare/factură.
    """
    from fastapi.responses import Response
    from app.services.billtobox import generate_efff_xml

    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")

    client = None
    if wo.client_id:
        client = db.query(Client).filter(Client.id == wo.client_id).first()

    xml_str = generate_efff_xml(wo, client, db=db)
    doc_num = wo.invoice_number or wo.quote_number or wo.id[:8].upper()
    filename = f"Peppol_UBL_{doc_num}.xml"
    return Response(
        content=xml_str.encode("utf-8"),
        media_type="application/xml",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )

@router.post("/work-orders/{wo_id}/billtobox")
def send_to_billtobox_endpoint(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """
    Trimite o factură către rețeaua Peppol / Billtobox via e-FFF XML format.
    """
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
    if wo.status in ("cancelled", "deleted"):
        raise HTTPException(status_code=400, detail="Impossible d'envoyer une commande annulée ou supprimée via Peppol.")
    if not wo.is_invoiced or not wo.invoice_number:
        raise HTTPException(status_code=400, detail="Veuillez d'abord émettre la facture légale (numéro de facture requis) avant l'envoi Peppol.")
    if getattr(wo, "billtobox_status", None) == "sent":
        raise HTTPException(status_code=400, detail="Cette facture a déjà été transmise via Peppol / Billtobox.")
        
    client = None
    if wo.client_id:
        client = db.query(Client).filter(Client.id == wo.client_id).first()
        
    success, message = send_invoice_to_billtobox(wo, client, db=db)
    
    if success:
        wo.billtobox_status = "sent"
        wo.billtobox_sent_at = datetime.utcnow()
        wo.billtobox_error = None
        db.commit()
        return {
            "message": "Factura a fost transmisă cu succes în Peppol / Billtobox.",
            "status": "sent",
            "sent_at": wo.billtobox_sent_at.isoformat()
        }
    else:
        wo.billtobox_status = "error"
        wo.billtobox_error = message
        db.commit()
        raise HTTPException(status_code=500, detail=f"Eroare la transmiterea în Peppol / Billtobox: {message}")

# ──────────────────────────────────────────────────────────────────────────────
# Chat Messages (Admin ↔ Client)
# ──────────────────────────────────────────────────────────────────────────────

from app.models import WorkOrderMessage

@router.get("/work-orders/{wo_id}/messages")
def get_work_order_messages(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    messages = db.query(WorkOrderMessage).filter(WorkOrderMessage.work_order_id == wo_id).order_by(WorkOrderMessage.created_at.asc()).all()
    
    # Mark client messages as read
    unread_client_msgs = [m for m in messages if m.sender == 'client' and not m.is_read_by_admin]
    if unread_client_msgs:
        for m in unread_client_msgs:
            m.is_read_by_admin = True
        db.commit()
        _chats_list_cache.clear()
        
    # Build initial context messages
    initial_messages = []
    
    req_text = ""
    if wo.requirements:
        reqs = [r.get('description', '') for r in wo.requirements if isinstance(r, dict) and r.get('description')]
        req_text = "\n".join(reqs)
        
    if req_text:
        initial_messages.append({
            "id": "initial-req",
            "sender": "client",
            "message": f"Detalii lucrare:\n{req_text}",
            "created_at": wo.created_at.isoformat() if wo.created_at else ""
        })
    elif wo.notes:
        initial_messages.append({
            "id": "initial-req",
            "sender": "client",
            "message": f"Note inițiale:\n{wo.notes}",
            "created_at": wo.created_at.isoformat()
        })
        
    if wo.reschedule_requested and wo.reschedule_reason:
        initial_messages.append({
            "id": "reschedule-req",
            "sender": "client",
            "message": f"Cerere de reprogramare:\n{wo.reschedule_reason}",
            "created_at": wo.updated_at.isoformat() if wo.updated_at else ""
        })
    
    db_messages = []
    for m in messages:
        if m.message == '[reaction]':
            continue
        m_translations = dict(m.translations or {})

        db_messages.append({
            "id": m.id,
            "sender": m.sender,
            "sender_name": getattr(m, 'sender_name', None),
            "message": m.message,
            "created_at": (m.created_at.isoformat() + "Z") if m.created_at else "",
            "translations": m_translations,
            "reactions": m.reactions,
            "attachments": m.attachments or [],
            "is_hidden": m.is_hidden,
            "is_read_by_admin": m.is_read_by_admin,
            "delivery_channel": m_translations.get("_delivery_channel", "whatsapp" if m_translations.get("_wamid") else ("email" if m.sender == "admin" and not (getattr(wo, 'client_phone', None) or (wo.client.phone if getattr(wo, 'client', None) else None)) else ("whatsapp" if m.sender == "admin" else None))),
            "delivery_status": m_translations.get("_delivery_status", "read" if m.sender != "admin" else "sent"),
            "wamid": m_translations.get("_wamid")
        })
    
    return initial_messages + db_messages

class MessageCreate(BaseModel):
    message: str
    target_lang: Optional[str] = None
    translations: Optional[dict] = None
    attachments: Optional[list] = []
    is_reminder: Optional[bool] = False
    reminder_lang: Optional[str] = None

class TranslateRequest(BaseModel):
    text: str
    target_lang: str

@router.post("/translate")
def translate_text_preview(
    payload: TranslateRequest,
    current_admin: Admin = Depends(get_current_admin)
):
    try:
        from app.services.translation_service import translate_text
        translated = translate_text(payload.text, payload.target_lang)
        return {"translatedText": translated}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/work-orders/{wo_id}/chat-attachment")
async def upload_chat_attachment(
    wo_id: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Uploads an attachment for a chat message and returns its URL."""
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    if getattr(wo, 'is_chat_closed', False):
        raise HTTPException(status_code=403, detail="Chat is closed")
        
    allowed = ["application/pdf", "image/jpeg", "image/jpg", "image/png", "image/webp"]
    if file.content_type not in allowed:
        raise HTTPException(status_code=400, detail="Only PDF and Images are allowed.")
        
    content = await file.read()
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File too large. Max 10MB.")
        
    import uuid
    from datetime import datetime
    
    ext = file.filename.split('.')[-1] if '.' in file.filename else 'bin'
    if file.content_type == "application/pdf":
        ext = "pdf"
    elif "image" in file.content_type:
        ext = file.content_type.split('/')[-1]
        
    filename = f"chat_attachments/{wo_id}/{datetime.utcnow().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}.{ext}"
    
    from app.storage import upload_file
    try:
        url = upload_file(content, filename, file.content_type)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Upload failed: {str(e)}")
        
    file_type = "pdf" if file.content_type == "application/pdf" else "image"
        
    return {
        "url": url,
        "name": file.filename,
        "type": file_type
    }

@router.post("/work-orders/{wo_id}/messages")
def post_work_order_message(
    wo_id: str,
    payload: MessageCreate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    if getattr(wo, 'is_chat_closed', False):
        raise HTTPException(status_code=403, detail="Chat is closed")
        
    translations = payload.translations or {}
    
    # Auto-translate to requested target language, client language, and standard public languages
    try:
        from app.services.translation_service import translate_text
        target_l = (getattr(payload, 'target_lang', None) or '').lower().split('-')[0].strip()
        client_lang = (getattr(wo, 'client_language', 'fr') or 'fr').lower().split('-')[0].strip()

        langs_to_translate = set()
        if target_l and target_l != 'none':
            langs_to_translate.update({'fr', 'nl', 'en', target_l})
            translations["_target_lang"] = target_l
        elif target_l == 'none':
            translations["_target_lang"] = 'none'
        else:
            langs_to_translate.update({'fr', 'nl', 'en'})
            if client_lang and client_lang != 'none':
                langs_to_translate.add(client_lang)
                translations["_target_lang"] = client_lang

        if target_l != 'none' and client_lang and client_lang != 'none':
            langs_to_translate.add(client_lang)

        for t_lang in langs_to_translate:
            if t_lang not in translations:
                translations[t_lang] = translate_text(payload.message, t_lang)
    except Exception as e:
        print(f"Auto-translation failed: {e}")

    # WhatsApp / Email Delivery Channel resolution
    whatsapp_sent = False
    wamid = None
    delivery_channel = "chat"
    delivery_status = "sent"

    client_phone = getattr(wo, 'client_phone', None) or (wo.client.phone if getattr(wo, 'client', None) else None)
    if client_phone:
        try:
            from app.services.whatsapp_service import send_chat_text_whatsapp, send_chat_attachment_whatsapp
            import os
            
            if payload.message and payload.message.strip():
                client_lang = (getattr(wo, 'client_language', 'fr') or 'fr').lower().split('-')[0].strip()
                target_l = (getattr(payload, 'target_lang', None) or '').lower().split('-')[0].strip()
                
                text_to_send = None
                if target_l == 'none':
                    text_to_send = payload.message.strip()
                elif target_l and target_l != 'none':
                    if target_l in translations and translations[target_l] and str(translations[target_l]).strip():
                        text_to_send = str(translations[target_l]).strip()
                    else:
                        text_to_send = payload.message.strip()
                elif client_lang in translations and translations[client_lang] and str(translations[client_lang]).strip():
                    text_to_send = str(translations[client_lang]).strip()
                elif 'fr' in translations and translations['fr'] and str(translations['fr']).strip():
                    text_to_send = str(translations['fr']).strip()
                else:
                    text_to_send = payload.message.strip()
                
                res = send_chat_text_whatsapp(client_phone, text_to_send)
                if isinstance(res, dict) and res.get("success"):
                    whatsapp_sent = True
                    wamid = res.get("wamid")
                    delivery_channel = "whatsapp"
                    delivery_status = "sent"
                else:
                    logger.warning(f"WhatsApp text send failed or not delivered to {client_phone}: {res}")
            
            # Send attachments
            if payload.attachments:
                for att in payload.attachments:
                    att_url = att.get('url', '')
                    if not att_url.startswith('http'):
                        backend_url = os.getenv("API_URL", "https://api.pontaj.app")
                        att_url = f"{backend_url}/{att_url.lstrip('/')}"
                    
                    att_res = send_chat_attachment_whatsapp(client_phone, att_url, att.get('name', 'Fisier'))
                    if att_res:
                        whatsapp_sent = True
                        delivery_channel = "whatsapp"
        except Exception as e:
            logger.error(f"Failed to send chat WhatsApp notification: {e}")

    # Always send Email notification to Client alongside WhatsApp when admin replies in chat
    email_sent = False
    client_email = getattr(wo, 'client_email', None) or (wo.client.email if getattr(wo, 'client', None) else None)
    if client_email:
        try:
            from app.services.email_service import send_chat_notification_email
            import os
            frontend_url = os.getenv("FRONTEND_URL", "https://davidechape.pontaj.app")
            req_rem_lang = (getattr(payload, 'reminder_lang', None) or '').lower().split('-')[0].strip()
            raw_chat_lang = (req_rem_lang if req_rem_lang in ('fr', 'nl', 'en') else (getattr(wo, 'client_language', 'fr') or 'fr').lower().split('-')[0].strip())
            client_lang = raw_chat_lang if raw_chat_lang in ('fr', 'nl', 'en') else 'fr'
            chat_url = f"{frontend_url}/confirm/{wo.token}?lang={client_lang}"
            
            email_preview = payload.message.strip() if payload.message else None
            if target_l and target_l != 'none' and target_l in translations and translations[target_l]:
                email_preview = str(translations[target_l]).strip()
            elif client_lang in translations and translations[client_lang]:
                email_preview = str(translations[client_lang]).strip()

            send_chat_notification_email(
                to_email=client_email,
                client_name=getattr(wo, 'client_name', 'Client') or (wo.client.name if getattr(wo, 'client', None) else 'Client'),
                client_language=client_lang,
                chat_url=chat_url,
                org_id=wo.organization_id,
                wo_id=wo.id,
                message_preview=email_preview
            )
            email_sent = True
            if not whatsapp_sent:
                delivery_channel = "email"
                delivery_status = "email_sent"
            logger.info(f"Chat notification email successfully sent to {client_email}")
        except Exception as e:
            logger.error(f"Failed to send chat email notification: {e}")

    if wamid:
        translations["_wamid"] = wamid
    translations["_delivery_channel"] = delivery_channel
    translations["_delivery_status"] = delivery_status
            
    msg = WorkOrderMessage(
        work_order_id=wo.id,
        sender="admin",
        sender_name=current_admin.full_name or "Admin",
        message=payload.message,
        is_read_by_admin=True,
        translations=translations,
        attachments=payload.attachments or []
    )
    db.add(msg)

    reminder_sent_at_val = None
    reminder_channels_val = None
    if getattr(payload, 'is_reminder', False):
        from sqlalchemy.orm.attributes import flag_modified
        reminder_sent_at_val = datetime.utcnow().isoformat() + "Z"
        reminder_channels_val = {"whatsapp": bool(whatsapp_sent), "email": bool(email_sent)}
        p_dict = dict(wo.prices or {})
        p_dict["reminder_sent_at"] = reminder_sent_at_val
        p_dict["reminder_channels"] = reminder_channels_val
        # Clear any previous confirmation/issue so re-sending a reminder cleanly awaits a fresh reply on THIS work order
        for _rk in ("reminder_confirmed_at", "reminder_issue_type", "reminder_issue_at", "reminder_issue_message", "reminder_requested_date"):
            p_dict.pop(_rk, None)
        wo.date_confirmed_at = None
        wo.reschedule_requested = False
        wo.reschedule_requested_date = None
        wo.reschedule_reason = None
        req_rem_lang = (getattr(payload, 'reminder_lang', None) or '').lower().split('-')[0].strip()
        if req_rem_lang in ('fr', 'nl', 'en'):
            p_dict["reminder_lang"] = req_rem_lang
            wo.client_language = req_rem_lang
        else:
            existing_lang = (getattr(wo, 'client_language', 'fr') or 'fr').lower().split('-')[0].strip()
            p_dict["reminder_lang"] = existing_lang if existing_lang in ('fr', 'nl', 'en') else 'fr'
        wo.prices = p_dict
        flag_modified(wo, "prices")
        hist = list(wo.date_history) if isinstance(wo.date_history, list) else []
        hist.append({
            "action": "reminder_sent",
            "timestamp": reminder_sent_at_val,
            "by": current_admin.full_name or "Admin",
            "channels": reminder_channels_val,
            "lang": p_dict["reminder_lang"],
        })
        wo.date_history = hist
        flag_modified(wo, "date_history")

    db.commit()
    db.refresh(msg)

    # Mirror admin reply to dedicated "Chat - Davide Chape" WhatsApp group so all admins see the client was answered
    try:
        import threading
        from app.services.whatsapp_service import send_admin_reply_log_whatsapp
        _mir_client = getattr(wo, "client_name", None) or (wo.client.name if getattr(wo, "client", None) else "Client")
        _mir_admin = current_admin.full_name or "Admin"
        _mir_qno = getattr(wo, "quote_number", None)
        _mir_wid = wo.id
        _mir_ro = (translations or {}).get("ro") if isinstance(translations, dict) else None
        _mir_orig_msg = (payload.message or "").strip()
        _mir_text = (text_to_send if client_phone and "text_to_send" in locals() and text_to_send else _mir_orig_msg).strip()
        if not _mir_text and payload.attachments:
            _mir_text = f"📎 {len(payload.attachments)} fișier(e) atașate"
        if _mir_text:
            def _run_mirror_with_ro(
                c_name=_mir_client, a_name=_mir_admin, s_txt=_mir_text, orig_txt=_mir_orig_msg,
                qno=_mir_qno, wid=_mir_wid, ro_hint=_mir_ro, wa_ok=bool(whatsapp_sent), em_ok=bool(email_sent),
            ):
                eff_ro = (ro_hint or "").strip() or None
                try:
                    if not eff_ro and orig_txt and orig_txt.lower() != s_txt.lower():
                        from app.services.translation_service import detect_source_lang
                        if detect_source_lang(orig_txt) == "ro":
                            eff_ro = orig_txt
                    if not eff_ro and not s_txt.startswith("📎"):
                        from app.services.translation_service import detect_source_lang, translate_text
                        if detect_source_lang(s_txt, target_lang="ro") != "ro":
                            cand_ro = translate_text(s_txt, "ro")
                            if cand_ro and cand_ro.strip().lower() != s_txt.lower():
                                eff_ro = cand_ro.strip()
                except Exception as _tr_mir_err:
                    logger.debug(f"Mirror RO translation skipped: {_tr_mir_err}")
                send_admin_reply_log_whatsapp(
                    client_name=c_name,
                    admin_name=a_name,
                    sent_text=s_txt,
                    quote_number=qno,
                    wo_id=wid,
                    translated_ro=eff_ro,
                    whatsapp_sent=wa_ok,
                    email_sent=em_ok,
                )
            threading.Thread(target=_run_mirror_with_ro, daemon=True).start()
    except Exception as _mir_err:
        logger.warning(f"Failed starting Chat WhatsApp group mirror thread: {_mir_err}")

    return {
        "id": msg.id,
        "sender": msg.sender,
        "sender_name": msg.sender_name,
        "message": msg.message,
        "created_at": msg.created_at.isoformat() + "Z",
        "translations": msg.translations,
        "reactions": msg.reactions,
        "attachments": msg.attachments,
        "delivery_channel": delivery_channel,
        "delivery_status": delivery_status,
        "wamid": wamid,
        "reminder_sent_at": reminder_sent_at_val,
        "reminder_channels": reminder_channels_val,
    }


class ReminderConfirmToggle(BaseModel):
    confirmed: bool


@router.post("/work-orders/{wo_id}/reminder-confirm")
def toggle_work_order_reminder_confirmation(
    wo_id: str,
    payload: ReminderConfirmToggle,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(
        WorkOrder.id == wo_id,
        WorkOrder.organization_id == current_admin.organization_id
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")

    from sqlalchemy.orm.attributes import flag_modified
    p_dict = dict(wo.prices or {})
    now_iso = datetime.utcnow().isoformat() + "Z"

    if payload.confirmed:
        p_dict["reminder_confirmed_at"] = now_iso
        if not p_dict.get("reminder_sent_at"):
            p_dict["reminder_sent_at"] = now_iso
        for k in ("reminder_issue_type", "reminder_issue_at", "reminder_issue_message", "reminder_requested_date"):
            p_dict.pop(k, None)
        wo.date_confirmed_at = datetime.utcnow()
        wo.reschedule_requested = False
        wo.reschedule_requested_date = None
        wo.reschedule_reason = None
        hist = list(wo.date_history) if isinstance(wo.date_history, list) else []
        hist.append({
            "action": "confirmed_manually",
            "timestamp": now_iso,
            "by": current_admin.full_name or "Admin"
        })
        wo.date_history = hist
        flag_modified(wo, "date_history")
    else:
        p_dict.pop("reminder_confirmed_at", None)
        for k in ("reminder_issue_type", "reminder_issue_at", "reminder_issue_message", "reminder_requested_date"):
            p_dict.pop(k, None)
        wo.date_confirmed_at = None
        wo.date_confirmed_ip = None
        wo.reschedule_requested = False
        wo.reschedule_requested_date = None
        wo.reschedule_reason = None
        if isinstance(wo.date_history, list):
            wo.date_history = [
                h for h in wo.date_history
                if not (isinstance(h, dict) and h.get("action") in ("confirmed_by_client", "confirmed_by_client_message", "confirmed_manually", "reschedule_requested_by_client", "cancel_requested_by_client"))
            ]
            flag_modified(wo, "date_history")

    wo.prices = p_dict
    flag_modified(wo, "prices")
    db.commit()
    db.refresh(wo)

    return {
        "id": wo.id,
        "reminder_sent_at": p_dict.get("reminder_sent_at"),
        "reminder_confirmed_at": p_dict.get("reminder_confirmed_at")
    }

class ReactionToggle(BaseModel):
    emoji: str

@router.post("/work-orders/{wo_id}/messages/{msg_id}/react")
def toggle_work_order_message_reaction(
    wo_id: str,
    msg_id: str,
    payload: ReactionToggle,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    msg = db.query(WorkOrderMessage).filter(WorkOrderMessage.id == msg_id, WorkOrderMessage.work_order_id == wo_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
        
    reactions = msg.reactions or {}
    emoji = payload.emoji
    
    # Check if they are toggling off their current reaction
    was_toggling_off = False
    if emoji in reactions and "admin" in reactions[emoji]:
        was_toggling_off = True
        
    # Remove 'admin' from ALL emojis (max 1 reaction per user)
    for e in list(reactions.keys()):
        if "admin" in reactions[e]:
            reactions[e].remove("admin")
            if not reactions[e]:
                del reactions[e]
                
    # If they weren't toggling off, add the new reaction
    if not was_toggling_off:
        if emoji not in reactions:
            reactions[emoji] = []
        reactions[emoji].append("admin")
    msg.reactions = reactions
    # Tell SQLAlchemy the JSON column changed
    from sqlalchemy.orm.attributes import flag_modified
    flag_modified(msg, "reactions")
    
    db.commit()
    db.refresh(msg)

    # Sync reaction to WhatsApp via Meta Cloud API if message has _wamid and wo has client_phone
    try:
        from app.services.whatsapp_service import send_whatsapp_reaction
        target_wamid = (msg.translations or {}).get("_wamid")
        wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id).first()
        if target_wamid and wo and wo.client_phone:
            reaction_emoji = "" if was_toggling_off else emoji
            send_whatsapp_reaction(wo.client_phone, target_wamid, reaction_emoji)
            logger.info(f"Synced reaction '{reaction_emoji}' to WhatsApp for {target_wamid}")
    except Exception as e:
        logger.error(f"Failed to sync reaction to WhatsApp: {e}")
    
    return {
        "id": msg.id,
        "reactions": msg.reactions
    }

@router.put("/work-orders/{wo_id}/messages/{msg_id}")
def put_work_order_message(
    wo_id: str,
    msg_id: str,
    payload: MessageCreate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    msg = db.query(WorkOrderMessage).filter(WorkOrderMessage.id == msg_id, WorkOrderMessage.work_order_id == wo_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
        
    # Only allow editing admin messages (or any message depending on requirement, but usually admin)
    if msg.sender != "admin":
        raise HTTPException(status_code=403, detail="Cannot edit client messages")

    msg.message = payload.message

    existing_meta = {
        k: v for k, v in (msg.translations or {}).items()
        if isinstance(msg.translations, dict) and str(k).startswith("_")
    }
    translations = {**existing_meta, **(payload.translations or {})}
    try:
        from app.services.translation_service import translate_text
        langs_to_translate = {'fr', 'nl', 'en'}
        target_l = (getattr(payload, 'target_lang', None) or '').lower().split('-')[0].strip()
        if target_l and target_l != 'none':
            langs_to_translate.add(target_l)
        client_lang = (getattr(wo, 'client_language', 'fr') or 'fr').lower().split('-')[0].strip()
        if client_lang and client_lang != 'none':
            langs_to_translate.add(client_lang)

        for target_lang in langs_to_translate:
            if target_lang not in translations:
                translations[target_lang] = translate_text(payload.message, target_lang)
    except Exception as e:
        print(f"Auto-translation failed: {e}")
        
    msg.translations = translations
    
    from sqlalchemy.orm.attributes import flag_modified
    flag_modified(msg, "translations")
    
    db.commit()
    db.refresh(msg)
    
    return {
        "id": msg.id,
        "sender": msg.sender,
        "sender_name": getattr(msg, 'sender_name', None),
        "message": msg.message,
        "created_at": msg.created_at.isoformat() + "Z",
        "translations": msg.translations,
        "reactions": msg.reactions,
        "attachments": msg.attachments,
        "is_hidden": msg.is_hidden
    }

@router.put("/work-orders/{wo_id}/messages/{msg_id}/toggle-visibility")
def toggle_work_order_message_visibility(
    wo_id: str,
    msg_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    msg = db.query(WorkOrderMessage).filter(WorkOrderMessage.id == msg_id, WorkOrderMessage.work_order_id == wo_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
        
    msg.is_hidden = not getattr(msg, 'is_hidden', False)
    db.commit()
    db.refresh(msg)
    
    return {
        "id": msg.id,
        "sender": msg.sender,
        "sender_name": getattr(msg, 'sender_name', None),
        "message": msg.message,
        "created_at": msg.created_at.isoformat() + "Z",
        "translations": msg.translations,
        "reactions": msg.reactions,
        "attachments": msg.attachments,
        "is_hidden": msg.is_hidden
    }

@router.delete("/work-orders/{wo_id}/messages/{msg_id}")
def delete_work_order_message(
    wo_id: str,
    msg_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    msg = db.query(WorkOrderMessage).filter(WorkOrderMessage.id == msg_id, WorkOrderMessage.work_order_id == wo_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
        
    db.delete(msg)
    db.commit()
    return {"message": "Mesajul a fost șters cu succes."}

@router.post("/work-orders/{wo_id}/messages/{msg_id}/unread")
def mark_message_unread(
    wo_id: str,
    msg_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    msg = db.query(WorkOrderMessage).filter(WorkOrderMessage.id == msg_id, WorkOrderMessage.work_order_id == wo_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
        
    msg.is_read_by_admin = False
    db.commit()
    return {"status": "ok"}


@router.get("/chat-notifications/unread")
def get_unread_chat_notifications(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Returns unread client messages for the global header notification bell."""
    # We need to join with WorkOrder to ensure they belong to the admin's organization
    unread_messages = (
        db.query(WorkOrderMessage, WorkOrder)
        .join(WorkOrder, WorkOrderMessage.work_order_id == WorkOrder.id)
        .filter(WorkOrder.organization_id == current_admin.organization_id)
        .filter(WorkOrderMessage.sender == 'client')
        .filter(WorkOrderMessage.is_read_by_admin == False)
        .order_by(WorkOrderMessage.created_at.desc())
        .limit(20)
        .all()
    )
    
    count = db.query(WorkOrderMessage).join(WorkOrder).filter(
        WorkOrder.organization_id == current_admin.organization_id,
        WorkOrderMessage.sender == 'client',
        WorkOrderMessage.is_read_by_admin == False
    ).count()

    results = []
    for msg, wo in unread_messages:
        results.append({
            "id": msg.id,
            "work_order_id": msg.work_order_id,
            "work_order_title": wo.title or f"CMD-{wo.id[:4]}",
            "client_name": wo.client_name,
            "message": msg.message,
            "created_at": msg.created_at.isoformat() + "Z"
        })

    # Lightweight active client reschedule requests for Dynamic Island live alerts (< 1 KB)
    reschedule_wos = (
        db.query(WorkOrder)
        .filter(
            WorkOrder.organization_id == current_admin.organization_id,
            WorkOrder.reschedule_requested == True,
            WorkOrder.status.notin_(["cancelled", "completed", "done", "deleted"]),
        )
        .order_by(WorkOrder.updated_at.desc())
        .limit(10)
        .all()
    )
    reschedule_requests = []
    for rwo in reschedule_wos:
        prices = rwo.prices if isinstance(rwo.prices, dict) else {}
        req_date = prices.get("reminder_requested_date") or (
            rwo.reschedule_requested_date.isoformat() if rwo.reschedule_requested_date else None
        )
        reason = prices.get("reminder_issue_message") or rwo.reschedule_reason or ""
        issue_ts = prices.get("reminder_issue_at") or (
            rwo.updated_at.isoformat() + "Z" if rwo.updated_at else ""
        )
        issue_type = prices.get("reminder_issue_type") or "reschedule"
        reschedule_requests.append({
            "id": str(rwo.id),
            "quote_number": rwo.quote_number,
            "client_name": rwo.client_name or rwo.title or "Client",
            "start_date": rwo.start_date.isoformat() if rwo.start_date else None,
            "requested_date": str(req_date) if req_date else None,
            "issue_type": issue_type,
            "reason": str(reason)[:140],
            "updated_at": str(issue_ts),
        })

    return {
        "unread_count": count,
        "messages": results,
        "reschedule_count": len(reschedule_requests),
        "reschedule_requests": reschedule_requests,
    }

@router.post("/chat-notifications/mark-read")
def mark_all_chat_notifications_read(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    # Update all unread messages for this admin's organization
    unread_msgs = (
        db.query(WorkOrderMessage)
        .join(WorkOrder, WorkOrderMessage.work_order_id == WorkOrder.id)
        .filter(WorkOrder.organization_id == current_admin.organization_id)
        .filter(WorkOrderMessage.sender == 'client')
        .filter(WorkOrderMessage.is_read_by_admin == False)
        .all()
    )
    
    for m in unread_msgs:
        m.is_read_by_admin = True
        
    db.commit()
    return {"ok": True}

from sqlalchemy import func

@router.get("/quotes/unread-count")
def get_unread_quotes_count(
    since: Optional[str] = None,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    query = db.query(WorkOrder).filter(
        WorkOrder.organization_id == current_admin.organization_id,
        WorkOrder.is_quote == True,
        WorkOrder.status == "draft"
    )
    if since:
        try:
            from datetime import datetime
            since_str = since.replace('Z', '+00:00')
            since_dt = datetime.fromisoformat(since_str)
            since_dt = since_dt.replace(tzinfo=None)
            query = query.filter(WorkOrder.created_at > since_dt)
        except Exception as e:
            print(f"Error parsing since: {e}")
            
    count = query.count()
    from datetime import datetime
    return {
        "unread_count": count,
        "server_time": datetime.utcnow().isoformat() + "Z"
    }

_chats_list_cache: dict = {}

@router.get("/chats")
def get_all_chats(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Returns a list of all work orders that have at least one message, grouped for the chat page (Zero N+1 queries)."""
    import time as _time
    org_id = str(current_admin.organization_id)
    now_ts = _time.time()
    cached = _chats_list_cache.get(org_id)
    if cached and (now_ts - cached[0]) < 1.5:
        return cached[1]

    # 1. Single aggregated query: last_msg_time + unread_count per work_order_id
    from sqlalchemy import case
    agg_sub = (
        db.query(
            WorkOrderMessage.work_order_id.label("wo_id"),
            func.max(WorkOrderMessage.created_at).label("last_msg_time"),
            func.sum(
                case(
                    (
                        (WorkOrderMessage.sender == 'client') & (WorkOrderMessage.is_read_by_admin == False),
                        1
                    ),
                    else_=0
                )
            ).label("unread_count")
        )
        .group_by(WorkOrderMessage.work_order_id)
        .subquery()
    )

    chats = (
        db.query(WorkOrder, agg_sub.c.last_msg_time, agg_sub.c.unread_count)
        .join(agg_sub, WorkOrder.id == agg_sub.c.wo_id)
        .filter(WorkOrder.organization_id == current_admin.organization_id)
        .order_by(agg_sub.c.last_msg_time.desc())
        .all()
    )

    wo_ids = [wo.id for wo, _, _ in chats]
    last_msg_map = {}
    if wo_ids:
        # 2. Single bulk query for latest non-reaction message text per work_order_id
        latest_msg_sub = (
            db.query(
                WorkOrderMessage.work_order_id.label("wo_id"),
                func.max(WorkOrderMessage.created_at).label("max_created")
            )
            .filter(
                WorkOrderMessage.work_order_id.in_(wo_ids),
                WorkOrderMessage.message != '[reaction]'
            )
            .group_by(WorkOrderMessage.work_order_id)
            .subquery()
        )
        latest_msgs = (
            db.query(WorkOrderMessage.work_order_id, WorkOrderMessage.message)
            .join(
                latest_msg_sub,
                (WorkOrderMessage.work_order_id == latest_msg_sub.c.wo_id)
                & (WorkOrderMessage.created_at == latest_msg_sub.c.max_created)
            )
            .all()
        )
        for wid, msg_txt in latest_msgs:
            last_msg_map[wid] = msg_txt or ""

    results = []
    for wo, last_msg_time, unread_cnt in chats:
        results.append({
            "id": wo.id,
            "work_order_id": wo.id,
            "title": wo.title or f"CMD-{wo.id[:4]}",
            "client_name": wo.client_name,
            "status": wo.status,
            "duration_days": getattr(wo, "duration_days", 1),
            "is_quote": wo.is_quote,
            "quote_number": getattr(wo, 'quote_number', None),
            "invoice_number": getattr(wo, 'invoice_number', None),
            "is_chat_closed": getattr(wo, 'is_chat_closed', False),
            "source_system": getattr(wo, 'source_system', 'manual'),
            "client_language": getattr(wo, 'client_language', 'ro'),
            "unread_count": int(unread_cnt or 0),
            "last_message": last_msg_map.get(wo.id, ""),
            "last_message_time": last_msg_time.isoformat() + "Z" if last_msg_time else wo.created_at.isoformat() + "Z"
        })

    _chats_list_cache[org_id] = (now_ts, results)
    return results

@router.post("/work-orders/{wo_id}/chat/close")
def close_work_order_chat(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    wo.is_chat_closed = True
    db.commit()
    return {"message": "Chat closed successfully"}

@router.post("/work-orders/{wo_id}/chat/open")
def open_work_order_chat(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    wo.is_chat_closed = False
    db.commit()
    return {"message": "Chat opened successfully"}



from pydantic import BaseModel

class SendEmailPayload(BaseModel):
    proforma_url: str
    is_updated: Optional[bool] = None

class SendWhatsappPdfPayload(BaseModel):
    pdf_base64: Optional[str] = None
    filename: Optional[str] = None
    signing_url: Optional[str] = None
    is_updated: Optional[bool] = None

class ResendQuotePayload(BaseModel):
    send_email: bool = True
    send_whatsapp: bool = True
    is_updated: Optional[bool] = None
    proforma_url: Optional[str] = None

@router.post("/work-orders/{id}/cache-raw-pdf")
async def cache_work_order_raw_pdf_route(
    id: str,
    payload: SendWhatsappPdfPayload,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    import base64
    q = db.query(WorkOrder).filter(WorkOrder.id == id)
    if current_admin.organization_id:
        q = q.filter(WorkOrder.organization_id == current_admin.organization_id)
    wo = q.first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")

    quote_no = wo.quote_number or wo.invoice_number or "Devis"
    clean_filename = re.sub(r"[^a-zA-Z0-9_.-]", "_", payload.filename or f"{quote_no}.pdf")
    if not clean_filename.lower().endswith(".pdf"):
        clean_filename += ".pdf"

    os.makedirs("uploads/pdfs", exist_ok=True)
    local_path = os.path.join("uploads/pdfs", clean_filename)

    if payload.pdf_base64:
        raw_b64 = payload.pdf_base64.split(",")[-1] if "," in payload.pdf_base64 else payload.pdf_base64
        pdf_bytes = base64.b64decode(raw_b64)
        with open(local_path, "wb") as f:
            f.write(pdf_bytes)
    elif not os.path.exists(local_path):
        from app.services.pdf_generator import generate_quote_pdf
        client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
        gen_path = await generate_quote_pdf(wo, client)
        if gen_path and os.path.exists(str(gen_path)):
            local_path = str(gen_path)
            clean_filename = os.path.basename(local_path)

    token_q = f"?token={wo.token}" if getattr(wo, "token", None) else ""
    return {
        "status": "ok",
        "filename": clean_filename,
        "raw_pdf_url": f"/api/admin/work-orders/{id}/raw-pdf/{clean_filename}{token_q}"
    }

@router.get("/work-orders/{id}/raw-pdf/{filename}")
async def get_work_order_raw_pdf_route(
    id: str,
    filename: str,
    token: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    wo = db.query(WorkOrder).filter(WorkOrder.id == id).first()
    if not wo or not token or token != wo.token:
        raise HTTPException(status_code=403, detail="Invalid or missing PDF access token")
    clean_filename = re.sub(r"[^a-zA-Z0-9_.-]", "_", filename)
    if not clean_filename.lower().endswith(".pdf"):
        clean_filename += ".pdf"
    local_path = os.path.join("uploads/pdfs", clean_filename)
    if not os.path.exists(local_path):
        from app.services.pdf_generator import generate_quote_pdf
        client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
        gen_path = await generate_quote_pdf(wo, client)
        if gen_path and os.path.exists(str(gen_path)):
            local_path = str(gen_path)
        else:
            raise HTTPException(status_code=404, detail="PDF file could not be generated")

    return FileResponse(
        local_path,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{clean_filename}"',
            "Cache-Control": "no-cache"
        }
    )

@router.post("/work-orders/{id}/send-whatsapp-pdf")
async def send_work_order_whatsapp_pdf_route(
    id: str,
    payload: SendWhatsappPdfPayload,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    import base64
    from app.storage import upload_file
    from app.services.whatsapp_service import send_quote_whatsapp
    from app.services.pdf_generator import generate_quote_pdf

    q = db.query(WorkOrder).filter(WorkOrder.id == id)
    if current_admin.organization_id:
        q = q.filter(WorkOrder.organization_id == current_admin.organization_id)
    wo = q.first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")

    client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
    phone = wo.client_phone or (client.phone if client else None)
    if not phone:
        raise HTTPException(status_code=400, detail="Le client n'a pas de numéro de téléphone configuré.")

    client_name = (client.name if client and client.name else wo.client_name) or "Client"
    effective_lang = wo.client_language or (client.preferred_language if client else None) or "fr"
    quote_no = wo.quote_number or wo.invoice_number or "Devis"
    clean_filename = payload.filename or f"{quote_no}.pdf"
    if not clean_filename.lower().endswith(".pdf"):
        clean_filename += ".pdf"

    pdf_public_url = None
    if payload.pdf_base64:
        try:
            raw_b64 = payload.pdf_base64.split(",")[-1] if "," in payload.pdf_base64 else payload.pdf_base64
            pdf_bytes = base64.b64decode(raw_b64)
            os.makedirs("uploads/pdfs", exist_ok=True)
            local_path = os.path.join("uploads/pdfs", clean_filename)
            with open(local_path, "wb") as f:
                f.write(pdf_bytes)
            pdf_public_url = upload_file(pdf_bytes, f"pdfs/{clean_filename}", "application/pdf")
        except Exception as e:
            logger.error(f"Error decoding/uploading pdf_base64 for WhatsApp: {e}")

    if not pdf_public_url:
        pdf_path = getattr(wo, "pdf_path", None)
        if not pdf_path or not os.path.exists(str(pdf_path)):
            pdf_path = await generate_quote_pdf(wo, client)
        pdf_public_url = pdf_path

    signing_url = payload.signing_url or f"https://davidechape.pontaj.app/public/proforma/{wo.token}?lang={effective_lang}"
    prices_meta = dict(wo.prices) if isinstance(wo.prices, dict) else {}
    effective_is_updated = payload.is_updated if payload.is_updated is not None else bool(prices_meta.get("quote_unsent_changes"))
    ok = send_quote_whatsapp(
        phone_number=phone,
        client_name=client_name,
        client_language=effective_lang,
        signing_url=signing_url,
        pdf_path_or_url=pdf_public_url,
        quote_number=quote_no,
        is_updated=effective_is_updated,
        send_followup=False
    )
    if not ok:
        raise HTTPException(status_code=500, detail="Erreur lors de l'envoi du PDF sur WhatsApp.")

    from sqlalchemy.orm.attributes import flag_modified
    prices_meta["quote_unsent_changes"] = False
    prices_meta["quote_last_sent_at"] = datetime.utcnow().isoformat() + "Z"
    prices_meta["quote_last_sent_by"] = current_admin.full_name
    prices_meta["quote_last_sent_channels"] = {"email": False, "whatsapp": True}
    prices_meta["quote_last_sent_was_update"] = bool(effective_is_updated)
    wo.prices = prices_meta
    flag_modified(wo, "prices")
    db.commit()

    return {"status": "ok", "pdf_url": pdf_public_url, "work_order": _serialize(wo, db)}

@router.post("/work-orders/{id}/resend-quote")
async def resend_work_order_quote_route(
    id: str,
    payload: ResendQuotePayload,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """
    Retrimite devizul actualizat clientului pe Email și/sau WhatsApp (cu PDF-ul regenerat proaspăt
    și același link public). Marchează în wo.prices că modificarea a fost trimisă.
    """
    from sqlalchemy.orm.attributes import flag_modified
    from app.services.pdf_generator import generate_quote_pdf
    from app.services.email_service import send_quote_email
    from app.services.whatsapp_service import send_quote_whatsapp

    q = db.query(WorkOrder).filter(WorkOrder.id == id)
    if current_admin.organization_id:
        q = q.filter(WorkOrder.organization_id == current_admin.organization_id)
    wo = q.first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")

    if not payload.send_email and not payload.send_whatsapp:
        raise HTTPException(status_code=400, detail="Sélectionnez au moins un canal (Email ou WhatsApp).")

    client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
    email_addr = (wo.client_email or (client.email if client else None) or "").strip()
    phone_num = (wo.client_phone or (client.phone if client else None) or "").strip()
    client_name = (wo.client_name or (client.name if client else None) or "Client").strip()
    effective_lang = wo.client_language or (client.preferred_language if client else None) or "fr"
    quote_no = wo.quote_number or wo.invoice_number or "Devis"

    prices_meta = dict(wo.prices) if isinstance(wo.prices, dict) else {}
    effective_is_updated = (
        bool(payload.is_updated)
        if payload.is_updated is not None
        else bool(prices_meta.get("quote_unsent_changes"))
    )

    proforma_url = payload.proforma_url or f"https://davidechape.pontaj.app/public/proforma/{wo.token}?lang={effective_lang}"

    # Regenerăm OBLIGATORIU PDF-ul proaspăt din DB ca să conțină ultimele modificări
    fresh_pdf_path = None
    try:
        fresh_pdf_path = await generate_quote_pdf(wo, client)
        if fresh_pdf_path:
            wo.pdf_path = fresh_pdf_path
    except Exception as e:
        logger.error(f"Failed regenerating fresh quote PDF before resend for {wo.id}: {e}")
        fresh_pdf_path = getattr(wo, "pdf_path", None)

    email_ok = False
    whatsapp_ok = False
    errors = []

    if payload.send_email:
        if not email_addr:
            errors.append("Adresse e-mail client manquante.")
        else:
            email_ok = bool(send_quote_email(
                to_email=email_addr,
                client_name=client_name,
                client_language=effective_lang,
                signing_url=proforma_url,
                pdf_path=fresh_pdf_path,
                org_id=wo.organization_id,
                wo_id=wo.id,
                is_updated=effective_is_updated,
            ))
            if not email_ok:
                errors.append("Erreur lors de l'envoi de l'email.")

    if payload.send_whatsapp:
        if not phone_num:
            errors.append("Numéro WhatsApp client manquant.")
        else:
            whatsapp_ok = bool(send_quote_whatsapp(
                phone_number=phone_num,
                client_name=client_name,
                client_language=effective_lang,
                signing_url=proforma_url,
                pdf_path_or_url=fresh_pdf_path,
                quote_number=quote_no,
                is_updated=effective_is_updated,
                send_followup=False,
            ))
            if not whatsapp_ok:
                errors.append("Erreur lors de l'envoi du PDF sur WhatsApp.")

    if not email_ok and not whatsapp_ok:
        raise HTTPException(status_code=500, detail=" ".join(errors) or "Aucun canal n'a pu être envoyé.")

    prices_meta["quote_unsent_changes"] = False
    prices_meta["quote_last_sent_at"] = datetime.utcnow().isoformat() + "Z"
    prices_meta["quote_last_sent_by"] = current_admin.full_name
    prices_meta["quote_last_sent_channels"] = {"email": email_ok, "whatsapp": whatsapp_ok}
    prices_meta["quote_last_sent_was_update"] = bool(effective_is_updated)
    wo.prices = prices_meta
    flag_modified(wo, "prices")

    if wo.status in ("draft", "pending"):
        wo.status = "sent"
    db.commit()
    db.refresh(wo)

    return {
        "status": "ok",
        "email_sent": email_ok,
        "whatsapp_sent": whatsapp_ok,
        "is_updated": effective_is_updated,
        "errors": errors,
        "work_order": _serialize(wo, db),
    }

class FieldMeasurementPayload(BaseModel):
    stage: str = "morning"  # 'morning' | 'final'
    surface_m2: float
    thickness_cm: Optional[float] = None
    notes: Optional[str] = None

@router.post("/work-orders/{id}/field-measurement")
def record_work_order_field_measurement(
    id: str,
    payload: FieldMeasurementPayload,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Salvează măsurătoarea de dimineață (Estimarea #2) sau finală și verifică automat necesarul de Grue."""
    q = db.query(WorkOrder).filter(WorkOrder.id == id)
    if current_admin.organization_id:
        q = q.filter(WorkOrder.organization_id == current_admin.organization_id)
    wo = q.first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")
    if payload.surface_m2 <= 0:
        raise HTTPException(status_code=400, detail="Surface must be greater than 0")

    from app.services.site_logistics_service import record_field_measurement
    stage_clean = "final" if str(payload.stage).lower() == "final" else "morning"
    sl = record_field_measurement(
        db=db,
        wo=wo,
        stage=stage_clean,
        surface_m2=payload.surface_m2,
        thickness_cm=payload.thickness_cm,
        raw_text=payload.notes or f"{payload.surface_m2:g} m² × {payload.thickness_cm or ''} cm",
        sender_name=current_admin.full_name,
        notify_telegram=True,
    )
    return {"status": "ok", "site_logistics": sl, "work_order": _serialize(wo, db)}

@router.post("/work-orders/{id}/send-email")
def send_work_order_email_route(id: str, payload: SendEmailPayload, db: Session = Depends(get_db), current_admin: Admin = Depends(get_current_admin)):
    q = db.query(WorkOrder).filter(WorkOrder.id == id)
    if current_admin.organization_id:
        q = q.filter(WorkOrder.organization_id == current_admin.organization_id)
    wo = q.first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")
        
    client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
    to_email = (wo.client_email or (client.email if client else None) or "").strip()
    client_name = (wo.client_name or (client.name if client else None) or "Client").strip()
    if not to_email:
        raise HTTPException(status_code=400, detail="Adresse e-mail client manquante.")

    from app.services.email_service import send_quote_email
    from sqlalchemy.orm.attributes import flag_modified
    effective_lang = wo.client_language or (client.preferred_language if client else None) or 'fr'
    prices_meta = dict(wo.prices) if isinstance(wo.prices, dict) else {}
    effective_is_updated = payload.is_updated if payload.is_updated is not None else bool(prices_meta.get("quote_unsent_changes"))
    success = send_quote_email(
        to_email=to_email,
        client_name=client_name,
        client_language=effective_lang,
        signing_url=payload.proforma_url,
        pdf_path=None,
        org_id=wo.organization_id,
        wo_id=wo.id,
        is_updated=effective_is_updated
    )
    
    if not success:
        raise HTTPException(status_code=500, detail="Eroare la trimiterea emailului.")
        
    prices_meta["quote_unsent_changes"] = False
    prices_meta["quote_last_sent_at"] = datetime.utcnow().isoformat() + "Z"
    prices_meta["quote_last_sent_by"] = current_admin.full_name
    prices_meta["quote_last_sent_channels"] = {"email": True, "whatsapp": False}
    prices_meta["quote_last_sent_was_update"] = bool(effective_is_updated)
    wo.prices = prices_meta
    flag_modified(wo, "prices")
    if wo.status in ("draft", "pending"):
        wo.status = "sent"
    db.commit()

    return {"status": "ok", "work_order": _serialize(wo, db)}

@router.get("/work-orders/{id}/email-preview")
def preview_work_order_email(
    id: str,
    is_updated: Optional[bool] = None,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    q = db.query(WorkOrder).filter(WorkOrder.id == id)
    if current_admin.organization_id:
        q = q.filter(WorkOrder.organization_id == current_admin.organization_id)
    wo = q.first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")
        
    client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
    client_language = str(wo.client_language).lower().split('-')[0].strip() if wo.client_language else 'fr'
    client_name = (wo.client_name or (client.name if client else None) or "Client").strip()
    client_lang = getattr(wo, 'client_language', 'fr') or 'fr'
    proforma_url = f"https://davidechape.pontaj.app/public/proforma/{wo.token}?lang={client_lang}"
    prices_meta = wo.prices if isinstance(wo.prices, dict) else {}
    effective_is_updated = bool(is_updated) if is_updated is not None else bool(prices_meta.get("quote_unsent_changes"))
    
    if effective_is_updated:
        if client_language == "nl":
            greeting = f"Beste {client_name}"
            intro = "Naar aanleiding van de aangebrachte wijzigingen werd uw offerte bijgewerkt."
            body_main = "U kunt de bijgewerkte versie van uw offerte bekijken, downloaden en online aanvaarden via dezelfde link hieronder."
            contact_msg = "Ons team blijft uiteraard tot uw beschikking voor eventuele vragen."
            btn_text = "Mijn bijgewerkte offerte bekijken"
            fallback = "Als de knop niet werkt, kopieer en plak deze link in uw browser:"
            footer = "Het team van Davide Chape<br>Dit is een automatisch bericht, gelieve hier niet rechtstreeks op te antwoorden."
        elif client_language == "en":
            greeting = f"Dear {client_name}"
            intro = "Following the adjustments made to your request, your quote has been updated."
            body_main = "You can view, download, and accept the updated version of your quote online using the same link below."
            contact_msg = "Our team remains at your disposal should you have any questions."
            btn_text = "View my updated quote"
            fallback = "If the button doesn't work, copy and paste this link into your browser:"
            footer = "The Davide Chape Team<br>This is an automated message, please do not reply directly."
        elif client_language == "ro":
            greeting = f"Salut {client_name}"
            intro = "În urma modificărilor aduse cererii tale, devizul tău a fost actualizat."
            body_main = "Poți vizualiza noua versiune, o poți descărca și accepta online folosind același link de mai jos."
            contact_msg = "Echipa noastră îți stă la dispoziție pentru orice întrebare."
            btn_text = "Vezi devizul actualizat"
            fallback = "Dacă butonul nu funcționează, copiază și lipește acest link în browser:"
            footer = "Echipa Davide Chape<br>Acesta este un mesaj automat, te rugăm să nu răspunzi direct."
        else:
            greeting = f"Bonjour {client_name}"
            intro = "Suite aux modifications apportées à votre demande, votre devis a été mis à jour."
            body_main = "Vous pouvez consulter la version actualisée, la télécharger et l'accepter en ligne via le même lien ci-dessous."
            contact_msg = "Notre équipe reste à votre disposition pour toute question ou précision."
            btn_text = "Consulter mon devis mis à jour"
            fallback = "Si le bouton ne fonctionne pas, copiez-collez ce lien dans votre navigateur:"
            footer = "L'équipe Davide Chape<br>Ceci est un message automatique, merci de ne pas y répondre directement."
    elif client_language == "nl":
        greeting = f"Beste {client_name}"
        intro = "Hartelijk dank voor uw aanvraag via onze website."
        body_main = "Uw offerte is succesvol aangemaakt. U kunt deze bekijken, downloaden en online aanvaarden via onderstaande knop."
        contact_msg = "Ons team zal u zo snel mogelijk contacteren om de uitvoeringsdatum te bespreken."
        btn_text = "Mijn offerte bekijken"
        fallback = "Als de knop niet werkt, kopieer en plak deze link in uw browser:"
        footer = "Het team van Davide Chape<br>Dit is een automatisch bericht, gelieve hier niet rechtstreeks op te antwoorden."
    elif client_language == "en":
        greeting = f"Dear {client_name}"
        intro = "Thank you for your request through our website."
        body_main = "Your quote has been successfully generated. You can view, download, and accept it online using the button below."
        contact_msg = "Our team will contact you as soon as possible to discuss the execution date."
        btn_text = "View my quote"
        fallback = "If the button doesn't work, copy and paste this link into your browser:"
        footer = "The Davide Chape Team<br>This is an automated message, please do not reply directly."
    elif client_language == "ro":
        greeting = f"Salut {client_name}"
        intro = "Îți mulțumim pentru cererea trimisă prin site-ul nostru."
        body_main = "Devizul tău a fost generat cu succes. Îl poți vizualiza, descărca și accepta online folosind butonul de mai jos."
        contact_msg = "Echipa noastră te va contacta în cel mai scurt timp pentru a stabili data execuției."
        btn_text = "Vezi devizul meu"
        fallback = "Dacă butonul nu funcționează, copiază și lipește acest link în browser:"
        footer = "Echipa Davide Chape<br>Acesta este un mesaj automat, te rugăm să nu răspunzi direct."
    else:
        greeting = f"Bonjour {client_name}"
        intro = "Nous vous remercions pour votre demande via notre site web."
        body_main = "Votre devis a été généré avec succès. Vous pouvez le consulter, le télécharger et l'accepter en ligne via le bouton ci-dessous."
        contact_msg = "Notre équipe vous contactera dans les plus brefs délais pour convenir de la date d'exécution."
        btn_text = "Consulter mon devis"
        fallback = "Si le bouton ne fonctionne pas, copiez-collez ce lien dans votre navigateur:"
        footer = "L'équipe Davide Chape<br>Ceci est un message automatique, merci de ne pas y répondre directement."

    html_content = f"""
    <html>
      <body style="font-family: Arial, sans-serif; color: #333; line-height: 1.6;">
        <div style="max-w-xl mx-auto p-4">
            <h2 style="color: #2563eb;">{greeting},</h2>
            <p>{intro}</p>
            <p>{body_main}</p>
            <p>{contact_msg}</p>
            <div style="text-align: center; margin: 30px 0;">
                <a href="{proforma_url}" style="background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">
                    {btn_text}
                </a>
            </div>
            <p style="font-size: 12px; color: #666;">
                {fallback}<br>
                <a href="{proforma_url}">{proforma_url}</a>
            </p>
            <hr style="border: none; border-top: 1px solid #eee; margin: 30px 0;">
            <p style="font-size: 12px; color: #999;">{footer}</p>
        </div>
      </body>
    </html>
    """

    return {"html": html_content}
