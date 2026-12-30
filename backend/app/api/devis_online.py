from fastapi import APIRouter, Depends, HTTPException, Request, BackgroundTasks
from sqlalchemy.orm import Session
from pydantic import BaseModel, EmailStr
from typing import Optional, List
from datetime import datetime, date
import secrets
import os

from app.database import get_db
from app.models import Organization, Client, WorkOrder, PricingSetting

router = APIRouter(prefix="/api/public/devis_online", tags=["devis_online"])

class SurfaceItem(BaseModel):
    id: Optional[str] = None
    label: Optional[str] = "Chape"
    surface: float
    thickness: float
    has_foil: bool = False
    has_mesh: bool = False
    has_duramint: bool = True
    foil_surface: Optional[float] = None
    mesh_surface: Optional[float] = None
    fiber_surface: Optional[float] = None

class IsolationItem(BaseModel):
    id: Optional[str] = None
    label: Optional[str] = "Isolation"
    type: str = "pur"
    surface: float
    thickness: float
    isolation_pur_aspiration: bool = False
    isolation_pur_niveller: bool = False
    isolation_pur_poncage: bool = False
    isolation_pur_protection: bool = False
    pur_aspiration_surface: Optional[float] = None
    pur_niveller_surface: Optional[float] = None
    pur_poncage_surface: Optional[float] = None
    pur_protection_surface: Optional[float] = None

class CalculatorSubmitRequest(BaseModel):
    domain: Optional[str] = None
    slug: Optional[str] = None
    # Client Info
    client_type: str = "fizica" # "fizica" or "juridica"
    client_first_name: Optional[str] = None
    client_last_name: Optional[str] = None
    client_company_name: Optional[str] = None
    client_company_vat: Optional[str] = None
    client_email: Optional[EmailStr] = None
    client_phone: Optional[str] = None
    client_address: Optional[str] = None
    client_language: str = "fr"
    language: Optional[str] = None
    lang: Optional[str] = None
    # Work Info
    work_type: str = "new" # "new" or "repair"
    site_address: str
    
    # ── Multiple Surfaces ──
    surfaces: List[SurfaceItem] = []
    isolations: List[IsolationItem] = []
    
    # Legacy fields (kept for backward compatibility during transition)
    surface: Optional[float] = 0.0
    thickness: Optional[float] = 0.0
    has_foil: bool = False
    has_mesh: bool = False
    has_duramint: bool = True
    
    # Scheduling
    approximate_date: Optional[str] = None
    # Security
    honeypot: Optional[str] = None
    
    # Iframe tracking
    is_iframe: Optional[bool] = False
    
    # Custom source override (e.g. 'we-r' for Jordi)
    source: Optional[str] = None
    
    # ── Legacy Isolation (PUR / EPS) ──
    needs_isolation: bool = False
    isolation_type: Optional[str] = None  # 'pur' or 'eps'
    isolation_surface: Optional[float] = None
    isolation_thickness: Optional[float] = None
    # PUR options
    isolation_pur_aspiration: bool = False
    isolation_pur_niveller: bool = False
    isolation_pur_poncage: bool = False
    isolation_pur_protection: bool = False

@router.get("/config")
def get_calculator_config(domain: Optional[str] = None, slug: Optional[str] = None, db: Session = Depends(get_db)):
    """Fetch public pricing and UI config for the calculator."""
    org = get_org_by_domain_or_slug(domain, slug, db)
    
    pricing = db.query(PricingSetting).filter(PricingSetting.organization_id == org.id, PricingSetting.client_id == None).first()
    
    pricing_data = {}
    if pricing:
        from app.services.pur_pricing import normalize_pur_matrix, read_setting_pur_matrix
        _saved_pur_matrix = read_setting_pur_matrix(db, pricing.id)
        pricing_data = {
            # ── Chape pricing ──
            "base_price_sqm": pricing.base_price_sqm,
            "base_price_sqm_large": pricing.base_price_sqm_large,
            "base_large_threshold_sqm": pricing.base_large_threshold_sqm,
            "extra_thickness_price_per_cm": pricing.extra_thickness_price_per_cm,
            "extra_thickness_price_per_cm_large": pricing.extra_thickness_price_per_cm_large,
            "extra_thickness_large_threshold_sqm": pricing.extra_thickness_large_threshold_sqm,
            "standard_thickness_cm": pricing.standard_thickness_cm,
            "plastic_foil_price_sqm": pricing.plastic_foil_price_sqm,
            "metal_mesh_price_sqm": pricing.metal_mesh_price_sqm,
            "fiber_price_sqm": pricing.fiber_price_sqm,
            "fiber_price_sqm_large": pricing.fiber_price_sqm_large,
            "fiber_large_threshold_sqm": pricing.fiber_large_threshold_sqm,
            "surface_thresholds": pricing.surface_thresholds or [],
            "vat_legal_entity": pricing.vat_legal_entity,
            "vat_physical_new": pricing.vat_physical_new,
            "vat_physical_repair": pricing.vat_physical_repair,
            # ── PUR pricing ──
            "pur_base_price_3cm": pricing.pur_base_price_3cm,
            "pur_step_price_up_to_10cm": pricing.pur_step_price_up_to_10cm,
            "pur_extra_price_above_10cm": pricing.pur_extra_price_above_10cm,
            "pur_minimum_execution_price": pricing.pur_minimum_execution_price,
            "pur_surface_discount_step": pricing.pur_surface_discount_step,
            "pur_opt_aspiration": pricing.pur_opt_aspiration if _saved_pur_matrix is not None else 1.45,
            "pur_opt_niveller": pricing.pur_opt_niveller if _saved_pur_matrix is not None else 2.00,
            "pur_opt_poncage": pricing.pur_opt_poncage if _saved_pur_matrix is not None else 1.00,
            "pur_opt_protection": pricing.pur_opt_protection,
            "pur_price_matrix": normalize_pur_matrix(_saved_pur_matrix),
            "is_pur_aspiration_mandatory": pricing.is_pur_aspiration_mandatory,
            "is_pur_niveller_mandatory": pricing.is_pur_niveller_mandatory,
            "is_pur_poncage_mandatory": pricing.is_pur_poncage_mandatory,
            "is_pur_protection_mandatory": pricing.is_pur_protection_mandatory,
            # ── EPS pricing ──
            "eps_volume_thresholds": pricing.eps_volume_thresholds or [],
        }

    return {
        "tenant": {
            "id": org.id,
            "name": org.name,
            "logo_url": org.logo_url,
            "primary_color": org.primary_color,
            "secondary_color": org.secondary_color,
        },
        "pricing": pricing_data
    }

@router.get("/available-dates")
def get_available_dates(domain: Optional[str] = None, slug: Optional[str] = None, db: Session = Depends(get_db)):
    """
    Returns dates that have capacity. 
    A simple logic: check active WorkOrders in planning and mark dates with low workload as available.
    """
    org = get_org_by_domain_or_slug(domain, slug, db)
    today = date.today()
    work_orders = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org.id,
        WorkOrder.start_date >= today,
        WorkOrder.status.in_(["planning", "in_progress", "completed"]) # Statuses that take up calendar space
    ).all()
    
    date_counts = {}
    for wo in work_orders:
        if wo.start_date:
            d_str = wo.start_date.isoformat()
            date_counts[d_str] = date_counts.get(d_str, 0) + 1
            
    return {
        "date_counts": date_counts,
        "max_capacity_per_day": 3 
    }

import threading

_devis_online_dist_cache = {}
_devis_online_dist_lock = threading.Lock()

def get_driving_distance_km(origin: str, destination: str) -> float:
    if not origin or not destination:
        return 0.0
    orig_clean = origin.strip().lower()
    dest_clean = destination.strip().lower()
    if orig_clean == dest_clean:
        return 0.0
    cache_key = f"{orig_clean}|{dest_clean}"
    with _devis_online_dist_lock:
        if cache_key in _devis_online_dist_cache:
            return _devis_online_dist_cache[cache_key]

    import requests
    import os
    from app.config import settings
    api_key = getattr(settings, "GOOGLE_MAPS_API_KEY", None) or os.getenv("GOOGLE_MAPS_API_KEY")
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
                    with _devis_online_dist_lock:
                        _devis_online_dist_cache[cache_key] = km
                        _devis_online_dist_cache[f"{dest_clean}|{orig_clean}"] = km
                    return km
                elif el_status in ("ZERO_RESULTS", "NOT_FOUND"):
                    with _devis_online_dist_lock:
                        _devis_online_dist_cache[cache_key] = 0.0
                        _devis_online_dist_cache[f"{dest_clean}|{orig_clean}"] = 0.0
                    return 0.0
    except Exception as e:
        print(f"Error calculating distance: {e}")
    return 0.0

def _build_volumes(payload: CalculatorSubmitRequest, pricing=None) -> list:
    """Build volumes array: Chape OR Isolation PUR/EPS (never dummy 0 m² rows)."""
    volumes = []
    mand_asp = bool(getattr(pricing, 'is_pur_aspiration_mandatory', False)) if pricing else False
    mand_niv = bool(getattr(pricing, 'is_pur_niveller_mandatory', False)) if pricing else False
    mand_pon = bool(getattr(pricing, 'is_pur_poncage_mandatory', False)) if pricing else False
    mand_pro = bool(getattr(pricing, 'is_pur_protection_mandatory', False)) if pricing else False
    
    def _clamp_opt(val, max_surf):
        if val is None or val == "":
            return None
        try:
            n = float(val)
            if n <= 0:
                return None
            return min(float(max_surf), n) if float(max_surf or 0) > 0 else n
        except (TypeError, ValueError):
            return None

    # 1. Use multiple surfaces if provided (only when surface > 0)
    valid_surfaces = [s for s in (payload.surfaces or []) if float(s.surface or 0) > 0]
    if valid_surfaces:
        has_multiple_chape = len(valid_surfaces) > 1
        for idx, surf in enumerate(valid_surfaces):
            label = surf.label
            if not label or label in ["1", "2", "3", "4", "5", "Chape", "Șapă", "sapa"] or label.lower().startswith("chape") or label.lower().startswith("șapă") or label.lower().startswith("sapa"):
                label = f"Chape {idx + 1}" if has_multiple_chape else "Chape"
            volumes.append({
                "label": label,
                "quantity": surf.surface,
                "unit": "m²",
                "thickness": surf.thickness,
                "has_foil": surf.has_foil,
                "has_mesh": surf.has_mesh,
                "has_duramint": surf.has_duramint,
                "foil_surface": _clamp_opt(surf.foil_surface, surf.surface) if surf.has_foil else None,
                "mesh_surface": _clamp_opt(surf.mesh_surface, surf.surface) if surf.has_mesh else None,
                "fiber_surface": _clamp_opt(surf.fiber_surface, surf.surface) if surf.has_duramint else None,
            })
    elif payload.surface and float(payload.surface or 0) > 0:
        # Fallback to single surface ONLY when > 0
        volumes.append({
            "label": "Chape",
            "quantity": payload.surface,
            "unit": "m²",
            "thickness": payload.thickness,
            "has_foil": payload.has_foil,
            "has_mesh": payload.has_mesh,
            "has_duramint": payload.has_duramint
        })
    
    # 2. Use multiple isolations if provided (only when surface > 0)
    valid_isolations = [i for i in (payload.isolations or []) if float(i.surface or 0) > 0]
    if valid_isolations:
        pur_count = sum(1 for i in valid_isolations if i.type == "pur")
        eps_count = sum(1 for i in valid_isolations if i.type == "eps")
        total_iso = len(valid_isolations)
        
        pur_idx = 0
        eps_idx = 0
        for idx, iso in enumerate(valid_isolations):
            iso_vol = {
                "quantity": iso.surface,
                "thickness": iso.thickness or 3,
            }
            if iso.type == "pur":
                pur_idx += 1
                lbl = f"Isolation PUR {pur_idx}" if pur_count > 1 else ("Isolation PUR 1" if total_iso > 1 else "Isolation PUR")
                iso_vol["label"] = lbl
                iso_vol["unit"] = "m²"
                asp_on = bool(iso.isolation_pur_aspiration) or mand_asp
                niv_on = bool(iso.isolation_pur_niveller) or mand_niv
                pon_on = bool(iso.isolation_pur_poncage) or mand_pon
                pro_on = bool(iso.isolation_pur_protection) or mand_pro
                iso_vol["pur_aspiration"] = asp_on
                iso_vol["pur_niveller"] = niv_on
                iso_vol["pur_poncage"] = pon_on
                iso_vol["pur_protection"] = pro_on
                iso_vol["pur_aspiration_surface"] = _clamp_opt(iso.pur_aspiration_surface, iso.surface) if asp_on else None
                iso_vol["pur_niveller_surface"] = _clamp_opt(iso.pur_niveller_surface, iso.surface) if niv_on else None
                iso_vol["pur_poncage_surface"] = _clamp_opt(iso.pur_poncage_surface, iso.surface) if pon_on else None
                iso_vol["pur_protection_surface"] = _clamp_opt(iso.pur_protection_surface, iso.surface) if pro_on else None
            elif iso.type == "eps":
                eps_idx += 1
                lbl = f"Isolation EPS {eps_idx}" if eps_count > 1 else ("Isolation EPS 1" if total_iso > 1 else "Isolation EPS")
                iso_vol["label"] = lbl
                iso_vol["unit"] = "m³"
                iso_vol["volume_m3"] = round(iso.surface * (iso.thickness or 1) / 100, 2)
            else:
                lbl = f"Isolation {idx + 1}" if total_iso > 1 else "Isolation"
                iso_vol["label"] = lbl
                iso_vol["unit"] = "m²"
            volumes.append(iso_vol)
    elif payload.needs_isolation and payload.isolation_type and payload.isolation_surface and float(payload.isolation_surface or 0) > 0:
        # Fallback to single isolation
        iso_vol = {
            "quantity": payload.isolation_surface,
            "thickness": payload.isolation_thickness or 3,
        }
        if payload.isolation_type == "pur":
            iso_vol["label"] = "Isolation PUR"
            iso_vol["unit"] = "m²"
            iso_vol["pur_aspiration"] = bool(payload.isolation_pur_aspiration) or mand_asp
            iso_vol["pur_niveller"] = bool(payload.isolation_pur_niveller) or mand_niv
            iso_vol["pur_poncage"] = bool(payload.isolation_pur_poncage) or mand_pon
            iso_vol["pur_protection"] = bool(payload.isolation_pur_protection) or mand_pro
        elif payload.isolation_type == "eps":
            iso_vol["label"] = "Isolation EPS"
            iso_vol["unit"] = "m³"
            iso_vol["volume_m3"] = round(payload.isolation_surface * (payload.isolation_thickness or 1) / 100, 2)
        volumes.append(iso_vol)
    
    return volumes

@router.post("/submit")
def submit_calculator(request: Request, payload: CalculatorSubmitRequest, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Handles the public quote submission."""
    # 1. Honeypot check
    if payload.honeypot:
        raise HTTPException(status_code=400, detail="Invalid request")

    org = get_org_by_domain_or_slug(payload.domain, payload.slug, db)
    
    # 1.5 Handle language fallback and normalize
    effective_lang = payload.client_language
    if effective_lang == "fr": # if it's the default, check the aliases
        if getattr(payload, "language", None):
            effective_lang = payload.language
        elif getattr(payload, "lang", None):
            effective_lang = payload.lang
            
    effective_lang = str(effective_lang).lower().split('-')[0].strip()
    if effective_lang in ['eng', 'english', 'en']: effective_lang = 'en'
    elif effective_lang in ['ro', 'romana', 'romanian', 'ro']: effective_lang = 'ro'
    elif effective_lang in ['nl', 'dutch', 'nl']: effective_lang = 'nl'
    else: effective_lang = 'fr'
    payload.client_language = effective_lang
    
    # 2. Find or create Client
    client_name = ""
    if payload.client_type == "juridica" and payload.client_company_name:
        client_name = payload.client_company_name
    else:
        client_name = f"{payload.client_first_name or ''} {payload.client_last_name or ''}".strip()
        
    # Resolve requested language early
    raw_lang = payload.client_language or payload.language or payload.lang or "fr"
    resolved_lang = str(raw_lang).lower().split('-')[0].strip()
    if resolved_lang not in ["fr", "nl", "en"]:
        resolved_lang = "fr"

    client = None
    if client_name:
        matched_client = db.query(Client).filter(
            Client.organization_id == org.id,
            Client.name == client_name
        ).first()
        if matched_client:
            # SECURITY RULE: On public /devisonline, NEVER bind to or overwrite a preferential client
            # (a client that has a custom PricingSetting row), so competitors cannot test preferential tariffs online.
            has_preferential_tariff = db.query(PricingSetting.id).filter(
                PricingSetting.organization_id == org.id,
                PricingSetting.client_id == matched_client.id
            ).first() is not None
            if not has_preferential_tariff:
                client = matched_client

    if not client:
        client = Client(
            organization_id=org.id,
            name=client_name or "Client Anonim",
            email=payload.client_email,
            phone=payload.client_phone,
            client_type=payload.client_type,
            cui=payload.client_company_vat if payload.client_type == "juridica" else None,
            address=payload.client_address,
            preferred_language=resolved_lang
        )
        db.add(client)
        db.flush()
    else:
        # Non-preferential client matched by name: ONLY backfill empty fields — never overwrite existing contact/VAT data from an unauthenticated form
        if not client.client_type and payload.client_type:
            client.client_type = payload.client_type
        if not client.email and payload.client_email:
            client.email = payload.client_email
        if not client.phone and payload.client_phone:
            client.phone = payload.client_phone
        if not client.preferred_language:
            client.preferred_language = resolved_lang
        if payload.client_type == "juridica" and not client.cui and payload.client_company_vat:
            client.cui = payload.client_company_vat
        if not client.address and payload.client_address:
            client.address = payload.client_address
        db.add(client)
        db.flush()

    # 3. Calculate estimated price — STRICT RULE: /devisonline ALWAYS uses the global standard tariff (client_id == None).
    # Preferential prices are NEVER exposed on /devisonline; they apply ONLY when manually assigned by an Admin.
    pricing = db.query(PricingSetting).filter(
        PricingSetting.organization_id == org.id,
        PricingSetting.client_id == None
    ).first()

    total_chape_surface = sum(float(s.surface or 0) for s in (payload.surfaces or []))
    if total_chape_surface <= 0 and payload.surface:
        total_chape_surface = float(payload.surface or 0)
    has_any_isolation = bool(payload.isolations) or bool(payload.needs_isolation and payload.isolation_surface)

    estimated_price = 0
    distance_km = 0.0
    truck_cost = 0.0
    if pricing and (total_chape_surface > 0 or has_any_isolation):
        # Truck transportation distance cost
        if payload.site_address:
            from app.models import LogisticBase
            bases = db.query(LogisticBase).filter(LogisticBase.organization_id == org.id).all()
            if bases:
                min_dist = 999999.0
                for base_record in bases:
                    if base_record.address:
                        dist = get_driving_distance_km(base_record.address, payload.site_address)
                        if 0 < dist < min_dist:
                            min_dist = dist
                if min_dist < 999999.0:
                    distance_km = min_dist

        payload_dict = payload.dict()
        payload_dict['distance_km'] = distance_km

        from app.services.pricing_engine import calculate_quote_price
        calc_result = calculate_quote_price(payload_dict, pricing)
        
        base = calc_result["base"]
        extra_cost = calc_result["extra"]
        foil_cost = calc_result["foil"]
        mesh_cost = calc_result["mesh"]
        fiber_cost = calc_result["fiber"]
        hidden_extra = calc_result["threshold"]
        truck_cost = calc_result["truck_cost"]
        isolation_cost = calc_result["isolation_cost"]
        estimated_price = calc_result["total_net"]

    use_vat = True
    vat_rate = 21.0
    if pricing:
        if payload.client_type == "juridica":
            vat_rate = pricing.vat_legal_entity
        else:
            vat_rate = pricing.vat_physical_repair if payload.work_type == "repair" else pricing.vat_physical_new
            
    base_thresh = getattr(pricing, 'base_large_threshold_sqm', 200) if pricing else 200
    extra_thresh = getattr(pricing, 'extra_thickness_large_threshold_sqm', 200) if pricing else 200
    fiber_thresh = getattr(pricing, 'fiber_large_threshold_sqm', 200) if pricing else 200
    from app.services.pur_pricing import normalize_pur_matrix, read_setting_pur_matrix
    _saved_pur_matrix_submit = read_setting_pur_matrix(db, pricing.id) if pricing else None

    prices_dict = {
        "base": getattr(pricing, 'base_price_sqm_large', 12.0) if (pricing and total_chape_surface > base_thresh) else (pricing.base_price_sqm if pricing else 12.5),
        "base_price_sqm": pricing.base_price_sqm if pricing else 12.5,
        "base_large": getattr(pricing, 'base_price_sqm_large', 12.0) if pricing else 12.0,
        "base_threshold": base_thresh,
        "extra": getattr(pricing, 'extra_thickness_price_per_cm_large', 1.2) if (pricing and total_chape_surface > extra_thresh) else (pricing.extra_thickness_price_per_cm if pricing else 1.25),
        "extra_thickness_price_per_cm": pricing.extra_thickness_price_per_cm if pricing else 1.25,
        "extra_large": getattr(pricing, 'extra_thickness_price_per_cm_large', 1.2) if pricing else 1.2,
        "extra_threshold": extra_thresh,
        "standard_thickness": pricing.standard_thickness_cm if pricing else 5.0,
        "foil": pricing.plastic_foil_price_sqm if pricing else 1.2,
        "mesh": pricing.metal_mesh_price_sqm if pricing else 2.5,
        "fiber": (pricing.fiber_price_sqm if pricing else 2.5) if total_chape_surface <= fiber_thresh else (pricing.fiber_price_sqm_large if pricing else 2.0),
        "fiber_price_sqm": pricing.fiber_price_sqm if pricing else 2.5,
        "fiber_large": pricing.fiber_price_sqm_large if pricing else 2.0,
        "fiber_threshold": fiber_thresh,
        "truck_cost": truck_cost,
        "distance_km": distance_km,
        "useVat": use_vat,
        "vat_type": vat_rate,
        "vat_legal_entity": pricing.vat_legal_entity if pricing else 0,
        "vat_physical_new": pricing.vat_physical_new if pricing else 21,
        "vat_physical_repair": pricing.vat_physical_repair if pricing else 6,
        "surface_thresholds": pricing.surface_thresholds if pricing else [],
        "min_invoice_threshold_sqm": getattr(pricing, 'min_invoice_threshold_sqm', 0) if pricing else 0,
        "min_invoice_fixed_price_under": getattr(pricing, 'min_invoice_fixed_price_under', 0) if pricing else 0,
        "min_invoice_min_price_over": getattr(pricing, 'min_invoice_min_price_over', 0) if pricing else 0,
        # PUR prices
        "pur_base_price_3cm": getattr(pricing, 'pur_base_price_3cm', 14.70),
        "pur_step_price_up_to_10cm": getattr(pricing, 'pur_step_price_up_to_10cm', 1.65),
        "pur_extra_price_above_10cm": getattr(pricing, 'pur_extra_price_above_10cm', 1.80),
        "pur_surface_discount_step": getattr(pricing, 'pur_surface_discount_step', -0.50),
        "pur_minimum_execution_price": getattr(pricing, 'pur_minimum_execution_price', 1495.0),
        "pur_opt_aspiration": getattr(pricing, 'pur_opt_aspiration', 1.45) if _saved_pur_matrix_submit is not None else 1.45,
        "pur_opt_niveller": getattr(pricing, 'pur_opt_niveller', 2.00) if _saved_pur_matrix_submit is not None else 2.00,
        "pur_opt_poncage": getattr(pricing, 'pur_opt_poncage', 1.00) if _saved_pur_matrix_submit is not None else 1.00,
        "pur_opt_protection": getattr(pricing, 'pur_opt_protection', 1.50),
        "pur_price_matrix": normalize_pur_matrix(_saved_pur_matrix_submit),
        # EPS tiers
        "eps_volume_thresholds": getattr(pricing, 'eps_volume_thresholds', []) if pricing else [],
        # Security: /devisonline quotes never apply preferential client tariffs unless manually overridden by Admin
        "disable_preferential_pricing": True,
    }

    # Resolve requested language
    resolved_lang = payload.client_language or payload.language or payload.lang or (client.preferred_language if client else None) or "fr"
    if resolved_lang not in ["fr", "nl", "en"]:
        resolved_lang = "fr"

    is_isolation_only = (total_chape_surface <= 0 and has_any_isolation)
    quote_title_prefix = "Demande de devis Isolation" if is_isolation_only else "Demande de devis"

    # 4. Create WorkOrder
    wo = WorkOrder(
        organization_id=org.id,
        token=secrets.token_urlsafe(32),
        title=f"{quote_title_prefix} - {client_name}",
        is_quote=True,
        status="draft",
        work_type=payload.work_type,
        approximate_date=payload.approximate_date,
        site_address=payload.site_address,
        client_id=client.id,
        client_name=client.name,
        client_email=client.email,
        client_phone=client.phone,
        client_language=resolved_lang,
        volumes=_build_volumes(payload, pricing=pricing),
        estimated_price=str(estimated_price) if estimated_price > 0 else None,
        prices=prices_dict,
        proforma_issued_at=datetime.utcnow(),
    )
    
    if payload.source:
        wo.source_system = payload.source
    elif getattr(payload, 'is_iframe', False):
        wo.source_system = "we-r"
    else:
        wo.source_system = "devis_online"
        
    from app.services.sequence_service import get_next_quote_number
    wo.quote_number = get_next_quote_number(db, wo.organization_id, "DEV")
    wo.proforma_path = f"/proforma/{wo.id}" # We set the internal path for consistency
    
    db.add(wo)
    db.commit()
    db.refresh(wo)
    
    proforma_url = f"https://davidechape.pontaj.app/confirm/{wo.token}?lang={resolved_lang}"

    from app.services.email_service import send_quote_email, send_admin_new_quote_alert
    from app.services.whatsapp_service import send_quote_whatsapp, send_admin_new_quote_whatsapp
    
    # Generate PDF and send email / WhatsApp
    async def generate_and_send_pdf():
        from app.services.pdf_generator import generate_quote_pdf
        pdf_path = await generate_quote_pdf(wo, client)
        if client.email:
            send_quote_email(client.email, client.name, wo.client_language, proforma_url, pdf_path)
        if client.phone:
            send_quote_whatsapp(client.phone, client.name, wo.client_language, proforma_url, pdf_path, wo.quote_number)

    if client.email or client.phone:
        background_tasks.add_task(generate_and_send_pdf)

    # Pre-extract values for notifications to avoid any ORM detachment in background tasks
    saved_client_name = client.name
    saved_client_phone = client.phone
    saved_quote_number = wo.quote_number
    saved_site_address = getattr(wo, 'site_address', None) or getattr(payload, 'site_address', '') or ''
    raw_dist = prices_dict.get('distance_km') if isinstance(prices_dict, dict) else None
    try:
        saved_distance_km = round(float(raw_dist), 1) if raw_dist and float(raw_dist) > 0 else None
    except (ValueError, TypeError):
        saved_distance_km = None
    saved_volumes = list(wo.volumes) if getattr(wo, 'volumes', None) else []
    est_val = getattr(wo, 'estimated_price', None)
    try:
        saved_total_ttc = f"{float(est_val):.2f} €" if est_val else None
    except (ValueError, TypeError):
        saved_total_ttc = f"{est_val} €" if est_val else None
    org_id = wo.organization_id
    saved_wo_id = str(wo.id)
    saved_client_language = getattr(wo, 'client_language', None) or resolved_lang
    saved_approximate_date = getattr(wo, 'approximate_date', None) or getattr(payload, 'approximate_date', '') or ''

    # Notificari pentru Admin
    def send_alerts_to_admins():
        # 1. Send instant notification to company WhatsApp group (Davide Chape APP) FIRST
        # Send to dedicated Devis/Clients WhatsApp group ("Devize Davide Chape")
        devis_group_id = os.getenv("WHATSAPP_DEVIS_GROUP_ID", "120363413844142419@g.us")
        if devis_group_id:
            try:
                send_admin_new_quote_whatsapp(
                    target_id=devis_group_id,
                    client_name=saved_client_name,
                    client_phone=saved_client_phone,
                    proforma_url=proforma_url,
                    quote_number=saved_quote_number,
                    site_address=saved_site_address,
                    total_amount=saved_total_ttc,
                    distance_km=saved_distance_km,
                    volumes=saved_volumes,
                    client_language=saved_client_language,
                    approximate_date=saved_approximate_date,
                    org_id=org_id,
                    wo_id=saved_wo_id
                )
            except Exception as e:
                print(f"Failed to send admin group WhatsApp alert: {e}")

        # 2. Individual admin notifications
        try:
            from app.models import Admin
            from app.database import SessionLocal
            with SessionLocal() as bg_db:
                admins = bg_db.query(Admin).filter(Admin.organization_id == org_id, Admin.receive_quote_alerts == True).all()
                for admin in admins:
                    if admin.email and admin.email != "info@davidechape.be":
                        try:
                            send_admin_new_quote_alert(admin.email, saved_client_name, saved_client_phone, proforma_url, org_id=org_id, wo_id=saved_wo_id)
                        except Exception as e:
                            print(f"Failed to send admin email alert: {e}")
                    if admin.phone:
                        try:
                            send_admin_new_quote_whatsapp(
                                admin.phone, 
                                saved_client_name, 
                                saved_client_phone, 
                                proforma_url, 
                                quote_number=saved_quote_number,
                                site_address=saved_site_address,
                                total_amount=saved_total_ttc,
                                distance_km=saved_distance_km,
                                volumes=saved_volumes,
                                client_language=saved_client_language,
                                approximate_date=saved_approximate_date,
                                org_id=org_id,
                                wo_id=saved_wo_id
                            )
                        except Exception as e:
                            print(f"Failed to send admin phone whatsapp alert: {e}")
        except Exception as e:
            print(f"Failed querying admins for notifications: {e}")

        # Trimite mereu la info@davidechape.be ca email de baza/secundar
        try:
            send_admin_new_quote_alert("info@davidechape.be", saved_client_name, saved_client_phone, proforma_url, org_id=org_id, wo_id=saved_wo_id)
        except Exception as e:
            print(f"Failed to send alert to info@davidechape.be: {e}")

    background_tasks.add_task(send_alerts_to_admins)


    return {
        "message": "Deviz solicitat cu succes",
        "token": wo.token,
        "work_order_id": wo.id,
        "signature_url": proforma_url
    }

@router.get("/vies/{country}/{vat_number}")
def public_vies_lookup(country: str, vat_number: str):
    """Public lookup for Belgian BCE/KBO (kbopub.economie.fgov.be) + VIES fallback to auto-fill company data in /devisonline"""
    import requests
    try:
        vat_clean = ''.join(filter(str.isalnum, vat_number))
        digits_only = ''.join(filter(str.isdigit, vat_number))
        country_up = (country or "BE").upper()

        # 1. Primary lookup for Belgian companies: official BCE / KBO public search (kbopub.economie.fgov.be)
        if country_up == "BE" or (len(digits_only) in (9, 10) and digits_only.startswith(("0", "1"))):
            try:
                from app.services.kbo_scraper import fetch_kbo_data
                kbo_res = fetch_kbo_data(digits_only)
                if kbo_res and kbo_res.get("valid") and kbo_res.get("name"):
                    return {
                        "valid": True,
                        "name": kbo_res.get("name"),
                        "address": kbo_res.get("address") or ""
                    }
            except Exception as kbo_err:
                print(f"Public KBO/BCE lookup warning: {kbo_err}")

        # 2. Fallback to VIES / vatcomply for non-BE or if KBO was unreachable
        res = requests.get(f"https://api.vatcomply.com/vat?vat_number={country_up}{vat_clean}", timeout=5)
        if res.status_code == 200:
            data = res.json()
            if data.get("valid"):
                return {
                    "valid": True,
                    "name": data.get("name"),
                    "address": data.get("address")
                }
        return {"valid": False}
    except Exception as e:
        print(f"Public VIES/BCE error: {e}")
        return {"valid": False}

def get_org_by_domain_or_slug(domain: str, slug: str, db: Session) -> Organization:
    if not domain and not slug:
        raise HTTPException(status_code=400, detail="Must provide domain or slug")

    org = None
    if domain:
        org = db.query(Organization).filter(Organization.custom_domain == domain).first()
        if not org and '.' in domain:
            extracted_slug = domain.split('.')[0]
            org = db.query(Organization).filter(Organization.slug == extracted_slug).first()
            
    if not org and slug:
        org = db.query(Organization).filter(Organization.slug == slug).first()

    if not org or not org.is_active:
        raise HTTPException(status_code=404, detail="Tenant not found or inactive")
        
    return org
