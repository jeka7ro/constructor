from fastapi import BackgroundTasks
"""
public_work_orders.py — Endpoint-uri publice (fără autentificare) pentru confirmarea comenzilor de lucru.
Clientul accesează pagina cu tokenul unic, vede detaliile și confirmă.
"""

import os
import uuid
from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, File
from pydantic import BaseModel
from sqlalchemy.orm import Session
from typing import Optional, List, Dict, Any

from app.database import get_db
from app.models import WorkOrder, Organization, User, WorkOrderPhoto, TeamMember, Team, WorkOrderDocument, WorkOrderMessage
from app.storage import get_file_url, upload_file, get_content_type
from app.api.auth import get_current_user
import requests as _req
import logging

logger = logging.getLogger(__name__)

router = APIRouter()

# ──────────────────────────────────────────────────────────────────────────────
# GET /user/work-orders — Comenzi active pentru un șantier (acces angajat)
# ──────────────────────────────────────────────────────────────────────────────

@router.get("/user/work-orders")
def get_user_work_orders(
    site_id: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Returnează comenzile de lucru active (toate sau filtrate pe șantier) — acces angajat."""
    q = db.query(WorkOrder).filter(
        WorkOrder.organization_id == current_user.organization_id,
        WorkOrder.status.in_(["confirmed", "in_progress", "sent"])
    )
    if site_id:
        q = q.filter(WorkOrder.site_id == site_id)
        
    wos = q.order_by(WorkOrder.created_at.desc()).all()
    
    res = []
    existing_ext_ids = set()
    for wo in wos:
        site_name = wo.site.name if wo.site else None
        if wo.external_id:
            existing_ext_ids.add(str(wo.external_id))
            
        res.append({
            "id": wo.id,
            "ext_id": wo.external_id,
            "title": wo.title,
            "status": wo.status,
            "site_id": wo.site_id,
            "site_name": site_name,
            "deadline_date": str(wo.deadline_date) if wo.deadline_date else None,
            "requirements": wo.requirements or [],
            "materials": wo.materials or [],
            "materials_consumed": wo.materials_consumed or [],
            "volumes": wo.volumes or [],
            "actual_surface_m2": wo.actual_surface_m2,
            "actual_sand_quantity": wo.actual_sand_quantity,
            "notes": wo.notes,
            "is_robaws": False
        })

    # Fetch from Robaws for the user's team
    try:
        team_member = db.query(TeamMember).filter(
            TeamMember.user_id == current_user.id,
            TeamMember.is_active == True,
            TeamMember.left_date == None
        ).first()

        if team_member:
            team = db.query(Team).filter(Team.id == team_member.team_id).first()
            if team and team.robaws_email and team.robaws_password:
                # Căutăm doar viitoare / recente
                url = "https://app.robaws.com/api/v2/work-orders?limit=40&include=lineItems"
                r = _req.get(url, auth=(team.robaws_email, team.robaws_password), timeout=5)
                if r.status_code == 200:
                    robaws_items = r.json().get("items", [])
                    
                    for item in robaws_items:
                        ext_id = str(item.get("id"))
                        if ext_id in existing_ext_ids:
                            continue
                            
                        # Extrage adresa/site name
                        addr_obj = item.get("address") or {}
                        addr_parts = []
                        if addr_obj.get("postalCode"): addr_parts.append(addr_obj["postalCode"])
                        if addr_obj.get("city"): addr_parts.append(addr_obj["city"])
                        if addr_obj.get("addressLine1"): addr_parts.append(addr_obj["addressLine1"])
                        site_name = " ".join(addr_parts) if addr_parts else "Lucrare Nouă (Robaws)"

                        # Extrage materiale
                        materials = []
                        for li in item.get("lineItems", []):
                            desc = li.get("description") or ""
                            qty = li.get("quantity") or 0
                            unit = li.get("unitType") or ""
                            materials.append({"name": desc, "quantity": qty, "unit": unit})

                        date_str = item.get("date")

                        # Filtrare doar în viitor / azi (opțional, dar păstrăm toate cele de sus din Robaws care s-au întors, 
                        # deoarece by default vin cu status open/planned)
                        # Wappy folosește `sent` pt comenzile neîncepute.
                        res.append({
                            "id": f"robaws_{ext_id}",
                            "ext_id": ext_id,
                            "title": item.get("title") or f"Robaws #{item.get('number', ext_id)}",
                            "status": "sent", 
                            "site_id": None,
                            "site_name": site_name,
                            "deadline_date": date_str,
                            "requirements": [],
                            "materials": materials,
                            "materials_consumed": [],
                            "volumes": [],
                            "actual_surface_m2": 0,
                            "actual_sand_quantity": 0,
                            "notes": item.get("description") or item.get("notes") or "",
                            "is_robaws": True
                        })
    except Exception as e:
        print(f"Eroare fetch Robaws mobil: {e}")

    # Sortăm combinat: data (desc)
    res.sort(key=lambda x: x.get("deadline_date") or "", reverse=True)
    return res



def _public_serialize(wo: WorkOrder, org: Organization) -> dict:
    """Serializează un WorkOrder pentru pagina publică a clientului."""
    from app.api.admin_work_orders import _extract_reminder_timestamps
    _rem_sent_at, _rem_confirmed_at = _extract_reminder_timestamps(wo)
    site_name = None
    site_address = wo.site_address
    if wo.site:
        site_name = wo.site.name
        site_address = site_address or wo.site.address

    return {
        # Informații despre companie (pentru branding pe pagina publică)
        "org_name": org.name if org else "Smart Timesheet",
        "org_logo": org.logo_url if org else None,
        "org_primary_color": org.primary_color if org else "#3b82f6",
        "org_timezone": org.timezone if org and org.timezone and org.timezone != "auto" else "Europe/Brussels",
        # Comanda
        "id": wo.id,
        "title": wo.title,
        "created_at": wo.created_at.isoformat() if wo.created_at else None,
        "updated_at": wo.updated_at.isoformat() if wo.updated_at else None,
        "notes": wo.notes,
        "start_date": str(wo.start_date) if wo.start_date else None,
        "start_time": wo.start_time,
        "deadline_date": str(wo.deadline_date) if wo.deadline_date else None,
        "approximate_date": str(wo.approximate_date) if wo.approximate_date else None,
        "site_name": site_name,
        "site_address": site_address,
        "site_lat": wo.site.latitude if wo.site else None,
        "site_lon": wo.site.longitude if wo.site else None,
        "client_name": wo.client_name,
        "client_email": wo.client_email,
        "client_phone": wo.client_phone,
        "client_cui": wo.client.cui if wo.client else None,
        "client_reg_com": wo.client.reg_com if wo.client else None,
        "client_address": wo.client.address if wo.client else None,
        "client_type": wo.client.client_type if wo.client else "fizica",
        "client_language": (wo.client_language if wo.client_language and wo.client_language != "fr" else None) or (wo.client.preferred_language if wo.client else None) or wo.client_language or "fr",
        "work_type": wo.work_type,
        "requirements": wo.requirements or [],
        # Hide any material or volume containing 'nisip'/'sand'/'zand' for the public client quote
        "materials": [m for m in (wo.materials or []) if not any(x in str(m.get("name", "")).lower() for x in ["nisip", "sand", "zand", "sable"])],
        "volumes": [v for v in (wo.volumes or []) if not any(x in str(v.get("label", "")).lower() for x in ["nisip", "sand", "zand", "sable"])],
        "actual_surface_m2": wo.actual_surface_m2,
        "status": wo.status,
        "assigned_team_id": wo.assigned_team_id,
        "confirmed_at": wo.confirmed_at.isoformat() + "Z" if wo.confirmed_at else None,
        "confirmed_by_name": wo.confirmed_by_name,
        "client_signature": wo.client_signature,
        "date_confirmed_at": wo.date_confirmed_at.isoformat() + "Z" if wo.date_confirmed_at else None,
        "reschedule_requested": getattr(wo, "reschedule_requested", False),
        "final_confirmed_at": wo.final_confirmed_at.isoformat() + "Z" if wo.final_confirmed_at else None,
        "final_confirmed_by_name": wo.final_confirmed_by_name,
        "final_client_signature": wo.final_client_signature,
        "estimated_price": wo.estimated_price,
        "prices": wo.prices,
        "date_history": wo.date_history or [],
        "reminder_sent_at": _rem_sent_at,
        "reminder_confirmed_at": _rem_confirmed_at,
        "quote_number": wo.quote_number,
        "final_invoice_path": get_file_url(wo.final_invoice_path) if wo.final_invoice_path else None,
        "completion_photos": [
            {
                "id": p.id,
                "photo_url": get_file_url(p.photo_path),
                "description": p.description,
                "uploaded_at": p.uploaded_at.isoformat()
            }
            for p in wo.photos if p.photo_type == "completion"
        ] if wo.status == "completed" and getattr(wo, "photos", None) else [],
        "client_documents": [
            {
                "id": d.id,
                "filename": d.filename,
                "file_url": get_file_url(d.file_path),
                "uploaded_at": d.uploaded_at.isoformat()
            }
            for d in wo.documents if d.source == "client"
        ] if getattr(wo, "documents", None) else []
    }


# ──────────────────────────────────────────────────────────────────────────────
# GET — Citire detalii comandă (fără autentificare)
# ──────────────────────────────────────────────────────────────────────────────
@router.get("/public/work-orders/{token}")
def get_public_work_order(token: str, lang: Optional[str] = None, db: Session = Depends(get_db)):
    """
    Returnează datele publice ale comenzii de lucru pe baza tokenului unic.
    Utilizat de pagina de confirmare a clientului.
    """
    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo or wo.status == 'deleted':
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită sau link-ul este invalid.")
        
    # Permitem vizualizarea și pentru draft (Deviz)
    
    org = db.query(Organization).filter(Organization.id == wo.organization_id).first()
    
    # Obținem setările de pricing pentru a asigura calculul corect al primului deviz în lipsa unui override manual
    # REGULĂ SECURITATE: Pe comenzile venite din /devisonline (disable_preferential_pricing=True), NU se aplică niciodată tarife preferențiale automat
    from app.models import PricingSetting
    allow_pref = not bool((wo.prices or {}).get("disable_preferential_pricing"))
    pricing_setting = None
    if allow_pref and wo.client_id:
        pricing_setting = db.query(PricingSetting).filter(
            PricingSetting.organization_id == wo.organization_id,
            PricingSetting.client_id == wo.client_id
        ).first()
    
    if not pricing_setting:
        pricing_setting = db.query(PricingSetting).filter(
            PricingSetting.organization_id == wo.organization_id,
            PricingSetting.client_id.is_(None)
        ).first()

    ps_dict = {}
    if pricing_setting:
        ps_dict = {
            "base_price_sqm": pricing_setting.base_price_sqm,
            "base_price_sqm_large": pricing_setting.base_price_sqm_large,
            "base_large_threshold_sqm": pricing_setting.base_large_threshold_sqm,
            "extra_thickness_price_per_cm": pricing_setting.extra_thickness_price_per_cm,
            "extra_thickness_price_per_cm_large": pricing_setting.extra_thickness_price_per_cm_large,
            "extra_thickness_large_threshold_sqm": pricing_setting.extra_thickness_large_threshold_sqm,
            "standard_thickness_cm": pricing_setting.standard_thickness_cm,
            "plastic_foil_price_sqm": pricing_setting.plastic_foil_price_sqm,
            "metal_mesh_price_sqm": pricing_setting.metal_mesh_price_sqm,
            "fiber_price_sqm": pricing_setting.fiber_price_sqm,
            "surface_thresholds": pricing_setting.surface_thresholds or [],
            "eps_volume_thresholds": getattr(pricing_setting, 'eps_volume_thresholds', []),
            "truck_cost": getattr(pricing_setting, 'truck_cost', None),
            "truck_distance_threshold_km": getattr(pricing_setting, 'truck_distance_threshold_km', None),
            "truck_extra_price_flat": getattr(pricing_setting, 'truck_extra_price_flat', None),
            "truck_surface_threshold_free_sqm": getattr(pricing_setting, 'truck_surface_threshold_free_sqm', None),
            "pur_base_price_3cm": getattr(pricing_setting, 'pur_base_price_3cm', 0),
            "pur_step_price_up_to_10cm": getattr(pricing_setting, 'pur_step_price_up_to_10cm', 0),
            "pur_extra_price_above_10cm": getattr(pricing_setting, 'pur_extra_price_above_10cm', 0),
            "pur_opt_aspiration": getattr(pricing_setting, 'pur_opt_aspiration', 1.45),
            "pur_opt_niveller": getattr(pricing_setting, 'pur_opt_niveller', 2.00),
            "pur_opt_poncage": getattr(pricing_setting, 'pur_opt_poncage', 1.00),
            "pur_opt_protection": getattr(pricing_setting, 'pur_opt_protection', 1.50),
            "pur_price_matrix": __import__('app.services.pur_pricing', fromlist=['normalize_pur_matrix', 'read_setting_pur_matrix']).normalize_pur_matrix(__import__('app.services.pur_pricing', fromlist=['read_setting_pur_matrix']).read_setting_pur_matrix(db, pricing_setting.id)),
            "pur_discount_pct": getattr(pricing_setting, 'pur_discount_pct', 0),
            "eps_discount_pct": getattr(pricing_setting, 'eps_discount_pct', 0)
        }

    res = _public_serialize(wo, org)
    res["pricingSettings"] = ps_dict
    return res

# ──────────────────────────────────────────────────────────────────────────────
# GET — Vizualizare Proformă (fără autentificare)
# ──────────────────────────────────────────────────────────────────────────────
@router.get("/public/proforma/{token}")
def get_public_proforma(token: str, db: Session = Depends(get_db)):
    """
    Returnează datele necesare pentru previzualizarea proformei pe baza tokenului.
    """
    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo or wo.status == 'deleted':
        raise HTTPException(status_code=404, detail="Proforma nu a fost găsită sau link-ul este invalid.")
    
    org = db.query(Organization).filter(Organization.id == wo.organization_id).first()
    
    # Obținem setările de pricing pentru a asigura calculul corect al primului deviz în lipsa unui override manual
    # REGULĂ SECURITATE: Pe comenzile venite din /devisonline (disable_preferential_pricing=True), NU se aplică niciodată tarife preferențiale automat
    from app.models import PricingSetting
    allow_pref = not bool((wo.prices or {}).get("disable_preferential_pricing"))
    pricing_setting = None
    if allow_pref and wo.client_id:
        pricing_setting = db.query(PricingSetting).filter(
            PricingSetting.organization_id == wo.organization_id,
            PricingSetting.client_id == wo.client_id
        ).first()
    
    if not pricing_setting:
        pricing_setting = db.query(PricingSetting).filter(
            PricingSetting.organization_id == wo.organization_id,
            PricingSetting.client_id.is_(None)
        ).first()

    ps_dict = {}
    if pricing_setting:
        ps_dict = {
            "base_price_sqm": pricing_setting.base_price_sqm,
            "base_price_sqm_large": pricing_setting.base_price_sqm_large,
            "base_large_threshold_sqm": pricing_setting.base_large_threshold_sqm,
            "extra_thickness_price_per_cm": pricing_setting.extra_thickness_price_per_cm,
            "extra_thickness_price_per_cm_large": pricing_setting.extra_thickness_price_per_cm_large,
            "extra_thickness_large_threshold_sqm": pricing_setting.extra_thickness_large_threshold_sqm,
            "standard_thickness_cm": pricing_setting.standard_thickness_cm,
            "plastic_foil_price_sqm": pricing_setting.plastic_foil_price_sqm,
            "metal_mesh_price_sqm": pricing_setting.metal_mesh_price_sqm,
            "fiber_price_sqm": pricing_setting.fiber_price_sqm,
            "surface_thresholds": pricing_setting.surface_thresholds or [],
            "eps_volume_thresholds": getattr(pricing_setting, 'eps_volume_thresholds', []),
            "truck_cost": getattr(pricing_setting, 'truck_cost', None),
            "truck_distance_threshold_km": getattr(pricing_setting, 'truck_distance_threshold_km', None),
            "truck_extra_price_flat": getattr(pricing_setting, 'truck_extra_price_flat', None),
            "truck_surface_threshold_free_sqm": getattr(pricing_setting, 'truck_surface_threshold_free_sqm', None),
            "pur_base_price_3cm": getattr(pricing_setting, 'pur_base_price_3cm', 0),
            "pur_step_price_up_to_10cm": getattr(pricing_setting, 'pur_step_price_up_to_10cm', 0),
            "pur_extra_price_above_10cm": getattr(pricing_setting, 'pur_extra_price_above_10cm', 0),
            "pur_opt_aspiration": getattr(pricing_setting, 'pur_opt_aspiration', 1.45),
            "pur_opt_niveller": getattr(pricing_setting, 'pur_opt_niveller', 2.00),
            "pur_opt_poncage": getattr(pricing_setting, 'pur_opt_poncage', 1.00),
            "pur_opt_protection": getattr(pricing_setting, 'pur_opt_protection', 1.50),
            "pur_price_matrix": __import__('app.services.pur_pricing', fromlist=['normalize_pur_matrix', 'read_setting_pur_matrix']).normalize_pur_matrix(__import__('app.services.pur_pricing', fromlist=['read_setting_pur_matrix']).read_setting_pur_matrix(db, pricing_setting.id)),
            "pur_discount_pct": getattr(pricing_setting, 'pur_discount_pct', 0),
            "eps_discount_pct": getattr(pricing_setting, 'eps_discount_pct', 0)
        }

    serialized = _public_serialize(wo, org)
    serialized["workOrderData"] = dict(serialized)
    serialized["config"] = getattr(wo, 'proforma_data', None)
    serialized["pricingSettings"] = ps_dict
    return serialized


# ──────────────────────────────────────────────────────────────────────────────
# PATCH — Actualizare adresă (fără autentificare, pe bază de token)
# ──────────────────────────────────────────────────────────────────────────────
class UpdateAddressPayload(BaseModel):
    site_address: str
    site_latitude: Optional[float] = None
    site_longitude: Optional[float] = None

@router.patch("/public/work-orders/{token}/address")
def update_public_work_order_address(token: str, payload: UpdateAddressPayload, db: Session = Depends(get_db)):
    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo or wo.status == 'deleted':
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită sau link-ul este invalid.")
    if wo.status in ("cancelled", "completed", "done", "in_progress") or wo.is_invoiced:
        raise HTTPException(status_code=400, detail="L'adresse ne peut plus être modifiée pour un chantier en cours, terminé, annulé ou facturé.")
    
    wo.site_address = payload.site_address
    wo.site_latitude = payload.site_latitude
    wo.site_longitude = payload.site_longitude
    
    try:
        db.commit()
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
        
    return {"status": "success", "message": "Adresa a fost actualizată."}

# ──────────────────────────────────────────────────────────────────────────────
# POST — Confirmare comandă de către client
# ──────────────────────────────────────────────────────────────────────────────
class ConfirmPayload(BaseModel):
    confirmed_by_name: Optional[str] = None
    client_signature: Optional[str] = None   # Base64 PNG din canvas
    mode: Optional[str] = 'quote'            # 'quote', 'final', sau 'date'
    client_language: Optional[str] = None

class ReschedulePayload(BaseModel):
    requested_date: Optional[str] = None
    reason: Optional[str] = None

@router.post("/public/work-orders/{token}/reschedule")
def request_reschedule(token: str, payload: ReschedulePayload, request: Request, db: Session = Depends(get_db)):
    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo or wo.status == "deleted":
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
    if wo.status in ("cancelled", "completed", "done", "in_progress") or wo.is_invoiced:
        raise HTTPException(status_code=400, detail="Impossible de reporter un chantier en cours, terminé, annulé ou facturé.")

    disp_date = None
    if payload.requested_date:
        from datetime import datetime, date as _date
        try:
            dt_req = datetime.strptime(payload.requested_date, '%Y-%m-%d').date()
            if dt_req < _date.today():
                raise HTTPException(status_code=400, detail="La date demandée ne peut pas être dans le passé.")
            wo.reschedule_requested_date = dt_req
            disp_date = dt_req.strftime('%d/%m/%Y')
        except ValueError:
            disp_date = payload.requested_date

    try:
        from app.services.translation_service import mark_work_order_reminder_issue
        mark_work_order_reminder_issue(
            wo,
            db,
            issue_type="reschedule",
            requested_date_iso=payload.requested_date,
            requested_date_display=disp_date,
            client_message=(payload.reason or "").strip() or (f"Date demandée : {disp_date}" if disp_date else "Demande de nouvelle date"),
            source="web",
        )
    except Exception:
        wo.reschedule_requested = True
        wo.reschedule_reason = payload.reason
        db.commit()

    db.refresh(wo)
    org = db.query(Organization).filter(Organization.id == wo.organization_id).first()
    return _public_serialize(wo, org)

@router.post("/public/work-orders/{token}/confirm")


def confirm_work_order(
    token: str,
    payload: ConfirmPayload,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db)
):
    """
    Clientul confirmă oferta (Deviz) sau lucrarea finalizată.
    """
    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo or wo.status == "deleted":
        raise HTTPException(status_code=404, detail="Comanda nu a fost găsită.")
    if wo.status == "cancelled":
        raise HTTPException(status_code=400, detail="Cette commande a été annulée.")
        
    client_ip = request.client.host if request.client else None
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        client_ip = forwarded.split(",")[0].strip()

    if payload.mode == "final":
        if wo.final_confirmed_at:
            raise HTTPException(status_code=400, detail="Lucrarea finalizată a fost deja confirmată.")
        
        wo.final_confirmed_at = datetime.utcnow()
        wo.final_confirmed_by_name = payload.confirmed_by_name or wo.client_name
        wo.final_confirmed_ip = client_ip
        if payload.client_signature:
            wo.final_client_signature = payload.client_signature
    elif payload.mode == "date":
        if wo.status in ("completed", "done"):
            raise HTTPException(status_code=400, detail="Ce chantier est déjà terminé.")
        from sqlalchemy.orm.attributes import flag_modified
        now_dt = datetime.utcnow()
        now_iso = now_dt.isoformat() + "Z"
        wo.date_confirmed_at = now_dt
        wo.date_confirmed_ip = client_ip
        wo.reschedule_requested = False
        wo.reschedule_requested_date = None
        wo.reschedule_reason = None

        p_dict = dict(wo.prices or {}) if isinstance(wo.prices, dict) else {}
        p_dict["reminder_confirmed_at"] = now_iso
        for _rk in ("reminder_issue_type", "reminder_issue_at", "reminder_issue_message", "reminder_requested_date"):
            p_dict.pop(_rk, None)
        wo.prices = p_dict
        flag_modified(wo, "prices")
        
        hist = list(wo.date_history) if wo.date_history else []
        hist.append({
            "action": "confirmed_by_client",
            "timestamp": now_iso,
            "client_name": payload.confirmed_by_name or wo.client_name,
            "ip": client_ip
        })
        wo.date_history = hist
        flag_modified(wo, "date_history")
        
        # Trimitem și un mesaj automat în chat pentru a notifica adminul
        sys_msg = WorkOrderMessage(
            work_order_id=wo.id,
            sender="system",
            message=f"✅ La date d'intervention ({wo.start_date.strftime('%d.%m.%Y') if wo.start_date else ''}) a été confirmée par le client.",
            is_read_by_admin=False
        )
        db.add(sys_msg)

        try:
            from app.services.whatsapp_service import send_admin_date_confirmed_whatsapp
            background_tasks.add_task(
                send_admin_date_confirmed_whatsapp,
                wo=wo,
                confirmation_source="link",
                client_reply_text=None
            )
        except Exception as wa_err:
            logger.warning(f"Failed to queue date confirmed WhatsApp notification: {wa_err}")

        chosen_lang = (payload.client_language or '').lower().strip()
        if chosen_lang in ['fr', 'nl', 'en', 'de', 'ro']:
            wo.client_language = chosen_lang
        db.commit()
        db.refresh(wo)
        org = db.query(Organization).filter(Organization.id == wo.organization_id).first()
        return _public_serialize(wo, org)
    else:
        # Mod "quote"
        if wo.status == "cancelled":
            raise HTTPException(status_code=400, detail="Comanda a fost anulată.")
        if wo.status not in ["draft", "sent"]:
            # Dacă e deja confirmed, in_progress, completed, nu mai dăm eroare dacă vrea doar să o vadă confirmată
            pass
        else:
            wo.status = "confirmed"
            wo.confirmed_at = datetime.utcnow()
            wo.confirmed_by_name = payload.confirmed_by_name or wo.client_name
            wo.confirmed_ip = client_ip
            if payload.client_signature:
                wo.client_signature = payload.client_signature

    # Retain or update client language explicitly
    chosen_lang = (payload.client_language or '').lower().strip()
    if chosen_lang in ['fr', 'nl', 'en', 'de', 'ro']:
        wo.client_language = chosen_lang
    elif not getattr(wo, 'client_language', None) or wo.client_language == 'fr':
        if wo.client and getattr(wo.client, 'preferred_language', None):
            wo.client_language = wo.client.preferred_language

    db.commit()
    db.refresh(wo)

    client_lang = getattr(wo, 'client_language', None) or (wo.client.preferred_language if wo.client else None) or 'fr'
    client_lang = str(client_lang).lower().strip()

    # Send Order Confirmation Email
    if wo.client_email:
        try:
            import os
            from app.services.email_service import send_order_confirmation_email
            frontend_url = os.getenv("FRONTEND_URL", "https://davidechape.pontaj.app")
            signing_url = f"{frontend_url}/confirm/{wo.token}?lang={client_lang}"
            date_str = wo.start_date.strftime("%d/%m/%Y") if wo.start_date else None
            if not date_str and getattr(wo, 'approximate_date', None):
                try:
                    parts = str(wo.approximate_date).split("-")
                    if len(parts) == 3:
                        day = parts[2].split("T")[0].strip()
                        date_str = f"{day}/{parts[1]}/{parts[0]}"
                    else:
                        date_str = str(wo.approximate_date)
                except Exception:
                    date_str = str(wo.approximate_date)
            if not date_str:
                date_str = "À déterminer"
            if wo.start_time:
                date_str += f" ({wo.start_time})"
            
            background_tasks.add_task(
                send_order_confirmation_email,
                to_email=wo.client_email,
                client_name=wo.client_name or "Client",
                client_language=client_lang,
                signing_url=signing_url,
                date_str=date_str,
                org_id=wo.organization_id,
                wo_id=wo.id
            )
        except Exception as e:
            print(f"Eroare scheduling order confirmation email: {e}")

    # Send instant confirmation alert to dedicated Devis/Clients WhatsApp group (Devize Davide Chape)
    try:
        import os
        devis_group_id = os.getenv("WHATSAPP_DEVIS_GROUP_ID", "120363413844142419@g.us")
        if devis_group_id:
            from app.services.whatsapp_service import send_admin_quote_confirmed_whatsapp
            site_addr = getattr(wo, 'site_address', '') or ''
            date_str = wo.start_date.strftime("%d/%m/%Y") if wo.start_date else None
            if not date_str and getattr(wo, 'approximate_date', None):
                try:
                    parts = str(wo.approximate_date).split("-")
                    if len(parts) == 3:
                        day = parts[2].split("T")[0].strip()
                        date_str = f"{day}/{parts[1]}/{parts[0]}"
                    else:
                        date_str = str(wo.approximate_date)
                except Exception:
                    date_str = str(wo.approximate_date)
            
            # Extract distance strictly from devis / work order
            dist_km = None
            if getattr(wo, 'prices', None) and isinstance(wo.prices, dict):
                dist_km = wo.prices.get('distance_km')
            if not dist_km and getattr(wo, 'route_distance_km', None):
                dist_km = wo.route_distance_km
            try:
                dist_km = round(float(dist_km), 1) if dist_km and float(dist_km) > 0 else None
            except (ValueError, TypeError):
                dist_km = None

            background_tasks.add_task(
                send_admin_quote_confirmed_whatsapp,
                target_id=devis_group_id,
                client_name=wo.client_name or "Client",
                client_phone=wo.client_phone or "",
                quote_number=wo.quote_number or f"DEV-{wo.id}",
                confirmed_by_name=wo.confirmed_by_name or wo.client_name,
                site_address=site_addr,
                intervention_date=date_str,
                wo_id=wo.id,
                distance_km=dist_km,
                volumes=list(wo.volumes) if getattr(wo, 'volumes', None) else [],
                client_language=client_lang,
                org_id=wo.organization_id,
                token=wo.token
            )
    except Exception as e:
        print(f"Failed to schedule admin quote confirmation WhatsApp alert: {e}")

    org = db.query(Organization).filter(Organization.id == wo.organization_id).first()
    return _public_serialize(wo, org)

@router.post("/public/work-orders/{token}/documents")
async def upload_public_documents(
    token: str,
    files: List[UploadFile] = File(...),
    db: Session = Depends(get_db)
):
    import os
    import uuid
    from app.storage import upload_file, get_content_type

    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Comanda nu a fost gasita sau link-ul este invalid.")

    if len(files) > 10:
        raise HTTPException(status_code=400, detail="Poti incarca maxim 10 fisiere odata.")

    uploaded_docs = []
    
    for file in files:
        allowed = {"image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"}
        if file.content_type not in allowed:
            continue
            
        content = await file.read()
        if len(content) > 20 * 1024 * 1024:
            continue

        ext = os.path.splitext(file.filename or "doc.pdf")[1].lower() or ".pdf"
        safe_filename = f"{uuid.uuid4().hex[:8]}{ext}"
        storage_path = f"work_orders/{wo.id}/{safe_filename}"
        
        try:
            file_url = upload_file(content, storage_path, get_content_type(safe_filename))
            doc = WorkOrderDocument(
                id=str(uuid.uuid4()),
                work_order_id=wo.id,
                filename=file.filename or safe_filename,
                file_path=storage_path,
                file_size=len(content),
                content_type=file.content_type,
                source="client"
            )
            db.add(doc)
            uploaded_docs.append({
                "id": doc.id,
                "filename": doc.filename,
                "url": file_url,
                "size": doc.file_size,
                "uploaded_at": datetime.utcnow().isoformat()
            })
        except Exception as e:
            print(f"Eroare upload fisier {file.filename}: {str(e)}")

    db.commit()
    return {"message": f"{len(uploaded_docs)} documente incarcate cu succes.", "documents": uploaded_docs}

# ──────────────────────────────────────────────────────────────────────────────
# Chat Messages (Admin ↔ Client) Public Access
# ──────────────────────────────────────────────────────────────────────────────

from app.models import WorkOrderMessage

@router.get("/public/work-orders/{token}/messages")
def get_public_work_order_messages(
    token: str,
    db: Session = Depends(get_db)
):
    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo or wo.status == 'deleted':
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    messages = db.query(WorkOrderMessage).filter(WorkOrderMessage.work_order_id == wo.id).order_by(WorkOrderMessage.created_at.asc()).all()
    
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
            "created_at": wo.created_at.isoformat()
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
            "created_at": wo.updated_at.isoformat()
        })
    
    db_messages = []
    for m in messages:
        if m.sender == "system" or getattr(m, 'is_hidden', False):
            continue
        m_trans = dict(m.translations) if isinstance(m.translations, dict) else {}
        if m.sender == "client" and m.message and ("ro" not in m_trans or str(m_trans.get("ro", "")).strip().lower() == m.message.strip().lower()):
            try:
                from app.services.translation_service import translate_text
                ro_val = translate_text(m.message, 'ro')
                if ro_val and ro_val.strip().lower() != m.message.strip().lower():
                    m_trans["ro"] = ro_val
            except Exception:
                pass
        elif m.sender == "admin" and m.message and m_trans.get("_target_lang") != "none":
            try:
                from app.services.translation_service import translate_text
                for pub_lang in ('fr', 'nl', 'en'):
                    if pub_lang not in m_trans or not m_trans.get(pub_lang):
                        tr_val = translate_text(m.message, pub_lang)
                        if tr_val:
                            m_trans[pub_lang] = tr_val
            except Exception:
                pass
        db_messages.append({
            "id": m.id,
            "sender": m.sender,
            "sender_name": getattr(m, "sender_name", None),
            "message": m.message,
            "created_at": m.created_at.isoformat() + "Z",
            "translations": m_trans,
            "reactions": m.reactions,
            "attachments": getattr(m, "attachments", None) or []
        })
    
    return initial_messages + db_messages

class PublicMessageCreate(BaseModel):
    message: str
    role: Optional[str] = None
    target_lang: Optional[str] = None

@router.post("/public/work-orders/{token}/messages")
def post_public_work_order_message(
    token: str,
    payload: PublicMessageCreate,
    db: Session = Depends(get_db)
):
    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    if getattr(wo, 'is_chat_closed', False):
        raise HTTPException(status_code=403, detail="Chat is closed")

    is_seller = str(payload.role or "").lower().strip() == "seller"

    if is_seller:
        translations = {}
        client_lang = (getattr(wo, 'client_language', 'fr') or 'fr').lower().split('-')[0].strip()
        target_l = (getattr(payload, 'target_lang', None) or '').lower().split('-')[0].strip()
        try:
            from app.services.translation_service import translate_text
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
            logger.error(f"Seller chat auto-translation failed: {e}")

        text_to_send = payload.message.strip()
        if target_l == 'none':
            text_to_send = payload.message.strip()
        elif target_l and target_l in translations and translations[target_l]:
            text_to_send = str(translations[target_l]).strip()
        elif client_lang in translations and translations[client_lang]:
            text_to_send = str(translations[client_lang]).strip()

        msg = WorkOrderMessage(
            work_order_id=wo.id,
            sender="admin",
            sender_name="Davide Chape",
            message=payload.message,
            is_read_by_admin=True,
            translations=translations
        )
        db.add(msg)
        db.commit()
        db.refresh(msg)

        # 1. Always notify Client on WhatsApp
        client_phone = getattr(wo, 'client_phone', None) or (wo.client.phone if getattr(wo, 'client', None) else None)
        if client_phone and text_to_send:
            try:
                from app.services.whatsapp_service import send_chat_text_whatsapp
                send_chat_text_whatsapp(client_phone, text_to_send)
            except Exception as e:
                logger.error(f"Failed to send seller chat WhatsApp to client {client_phone}: {e}")

        # 2. Always notify Client on Email permanently
        client_email = getattr(wo, 'client_email', None) or (wo.client.email if getattr(wo, 'client', None) else None)
        if client_email:
            try:
                from app.services.email_service import send_chat_notification_email
                frontend_url = os.getenv("FRONTEND_URL", "https://davidechape.pontaj.app")
                chat_url = f"{frontend_url}/confirm/{wo.token}?lang={client_lang}"
                send_chat_notification_email(
                    to_email=client_email,
                    client_name=wo.client_name or (wo.client.name if getattr(wo, 'client', None) else 'Client'),
                    client_language=client_lang,
                    chat_url=chat_url,
                    org_id=wo.organization_id,
                    wo_id=wo.id,
                    message_preview=text_to_send
                )
            except Exception as e:
                logger.error(f"Failed to send seller chat email to client {client_email}: {e}")

        return {
            "id": msg.id,
            "sender": msg.sender,
            "sender_name": msg.sender_name,
            "message": msg.message,
            "created_at": msg.created_at.isoformat() + "Z",
            "translations": msg.translations,
            "reactions": msg.reactions
        }
        
    translations = {}
    try:
        from app.services.translation_service import translate_text
        ro_trans = translate_text(payload.message, 'ro')
        if ro_trans:
            translations['ro'] = ro_trans
    except Exception as e:
        print(f"Translation failed: {e}")

    msg = WorkOrderMessage(
        work_order_id=wo.id,
        sender="client",
        message=payload.message,
        translations=translations
    )
    db.add(msg)
    db.commit()
    db.refresh(msg)

    # Auto-detect if client confirmed, rescheduled, or cancelled the scheduled date via chat message
    handled_reminder_action = False
    try:
        from app.services.translation_service import (
            parse_client_reminder_reply,
            mark_work_order_reminder_confirmed,
            mark_work_order_reminder_issue,
        )
        has_date_or_reminder = bool(wo.start_date or wo.confirmed_at or (isinstance(wo.prices, dict) and wo.prices.get("reminder_sent_at")))
        if has_date_or_reminder:
            parsed = parse_client_reminder_reply(payload.message, ref_date=wo.start_date)
            if parsed["intent"] == "confirm":
                handled_reminder_action = mark_work_order_reminder_confirmed(wo, db, source="message", detail=payload.message)
            elif parsed["intent"] in ("reschedule", "cancel"):
                handled_reminder_action = mark_work_order_reminder_issue(
                    wo,
                    db,
                    issue_type=parsed["intent"],
                    requested_date_iso=parsed.get("requested_date"),
                    requested_date_display=parsed.get("requested_date_display"),
                    client_message=payload.message,
                    source="chat"
                )
    except Exception as e:
        logger.warning(f"Auto-confirmation/issue check on client chat message failed: {e}")
    
    # Auto-moderation: if client sends aggressive / profane message, auto-reply calmly in web chat + WhatsApp
    is_abusive_msg = False
    try:
        from app.services.moderation_service import detect_abusive_message, get_calm_moderation_reply
        is_abusive_msg, detected_abuse_lang = detect_abusive_message(payload.message)
        if is_abusive_msg:
            client_lang = getattr(wo, 'client_language', None) or 'fr'
            calm_reply = get_calm_moderation_reply(detected_abuse_lang, fallback_lang=client_lang)
            auto_reply_msg = WorkOrderMessage(
                work_order_id=wo.id,
                sender="admin",
                sender_name="Davide Chape",
                message=calm_reply,
                is_read_by_admin=True,
                translations={"_auto_moderation": True}
            )
            db.add(auto_reply_msg)
            db.commit()
            client_phone = getattr(wo, 'client_phone', None) or (wo.client.phone if getattr(wo, 'client', None) else "")
            if client_phone:
                try:
                    from app.services.whatsapp_service import send_chat_text_whatsapp
                    send_chat_text_whatsapp(client_phone, calm_reply)
                except Exception as wa_err:
                    logger.warning(f"Failed sending calm moderation reply on WhatsApp: {wa_err}")
    except Exception as mod_err:
        logger.warning(f"Auto-moderation check failed on web chat: {mod_err}")

    # Forward chat text messages to dedicated "Chat - Davide Chape" WhatsApp group ONLY if not already handled as date confirmation/reschedule/cancel
    if not handled_reminder_action:
        try:
            chat_group_id = os.getenv("WHATSAPP_CHAT_GROUP_ID", "120363433622725886@g.us")
            if chat_group_id:
                from app.services.whatsapp_service import send_admin_client_message_whatsapp
                client_phone = getattr(wo, 'client_phone', None) or (wo.client.phone if getattr(wo, 'client', None) else "")
                client_lang = getattr(wo, 'client_language', None) or 'fr'
                send_admin_client_message_whatsapp(
                    target_id=chat_group_id,
                    client_name=wo.client_name or (wo.client.name if getattr(wo, 'client', None) else "Client"),
                    client_phone=client_phone,
                    message_text=payload.message,
                    quote_number=getattr(wo, 'quote_number', None),
                    wo_id=wo.id,
                    token=wo.token,
                    client_language=client_lang,
                    sender_label="🛡️ Mesaj agresiv — răspuns calm trimis automat" if is_abusive_msg else None,
                    translated_ro=(msg.translations or {}).get('ro') if isinstance(msg.translations, dict) else None
                )
        except Exception as e:
            logger.error(f"Failed to forward web client message to Chat WhatsApp group: {e}")

    return {
        "id": msg.id,
        "sender": msg.sender,
        "message": msg.message,
        "created_at": msg.created_at.isoformat() + "Z",
        "translations": msg.translations,
        "reactions": msg.reactions
    }

class ReactionToggle(BaseModel):
    emoji: str
    role: Optional[str] = None

@router.post("/public/work-orders/{token}/messages/{msg_id}/react")
def toggle_public_work_order_message_reaction(
    token: str,
    msg_id: str,
    payload: ReactionToggle,
    db: Session = Depends(get_db)
):
    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    msg = db.query(WorkOrderMessage).filter(WorkOrderMessage.id == msg_id, WorkOrderMessage.work_order_id == wo.id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
        
    reactions = msg.reactions or {}
    emoji = payload.emoji
    actor = "admin" if str(payload.role or "").lower().strip() == "seller" else "client"
    
    # Check if they are toggling off their current reaction
    was_toggling_off = False
    if emoji in reactions and actor in reactions[emoji]:
        was_toggling_off = True
        
    # Remove actor from ALL emojis (max 1 reaction per user)
    for e in list(reactions.keys()):
        if actor in reactions[e]:
            reactions[e].remove(actor)
            if not reactions[e]:
                del reactions[e]
                
    # If they weren't toggling off, add the new reaction
    if not was_toggling_off:
        if emoji not in reactions:
            reactions[emoji] = []
        reactions[emoji].append(actor)
    msg.reactions = reactions
    from sqlalchemy.orm.attributes import flag_modified
    flag_modified(msg, "reactions")
    
    db.commit()
    db.refresh(msg)
    
    return {
        "id": msg.id,
        "reactions": msg.reactions
    }

@router.delete("/public/work-orders/{token}/messages/{msg_id}")
def delete_public_work_order_message(
    token: str,
    msg_id: str,
    role: Optional[str] = None,
    db: Session = Depends(get_db)
):
    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")
        
    msg = db.query(WorkOrderMessage).filter(WorkOrderMessage.id == msg_id, WorkOrderMessage.work_order_id == wo.id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
        
    if msg.sender != 'client':
        raise HTTPException(status_code=403, detail="Cannot delete admin messages")
        
    db.delete(msg)
    db.commit()
    return {"message": "Mesajul a fost șters cu succes."}


@router.get("/work-orders/{wo_id}/calendar.ics")
def download_calendar_ics(wo_id: str, db: Session = Depends(get_db)):
    """Generate a downloadable .ics calendar file for a work order (public, no auth)."""
    from fastapi.responses import Response
    from datetime import timedelta
    
    wo = db.query(WorkOrder).filter(WorkOrder.id == wo_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")
    
    if not wo.start_date:
        raise HTTPException(status_code=400, detail="No scheduled date")
    
    # Build datetime
    dt_start = wo.start_date
    if wo.start_time:
        try:
            parts = str(wo.start_time).split(':')
            dt_start = dt_start.replace(hour=int(parts[0]), minute=int(parts[1]) if len(parts) > 1 else 0)
        except:
            dt_start = dt_start.replace(hour=7, minute=0)
    else:
        dt_start = dt_start.replace(hour=7, minute=0)
    
    # If start_date is a date object (not datetime), convert it
    if not hasattr(dt_start, 'hour'):
        from datetime import datetime as _dt
        if wo.start_time:
            try:
                parts = str(wo.start_time).split(':')
                dt_start = _dt.combine(wo.start_date, _dt.strptime(f"{parts[0]}:{parts[1] if len(parts) > 1 else '00'}", "%H:%M").time())
            except:
                dt_start = _dt.combine(wo.start_date, _dt.strptime("07:00", "%H:%M").time())
        else:
            dt_start = _dt.combine(wo.start_date, _dt.strptime("07:00", "%H:%M").time())
    
    dt_end = dt_start + timedelta(hours=8)
    
    # Get org name
    tenant_name = "Davide Chape"
    try:
        org = db.query(Organization).first()
        if org and org.name:
            tenant_name = org.name
    except:
        pass
    
    summary = f"Intervention {tenant_name} - {wo.client_name or 'Client'}"
    location = wo.site_address or ""
    description = f"Intervention planifiée par {tenant_name}"
    
    uid = f"{wo.id}@davidechape.pontaj.app"
    now = datetime.utcnow().strftime("%Y%m%dT%H%M%SZ")
    dt_start_str = dt_start.strftime("%Y%m%dT%H%M%S")
    dt_end_str = dt_end.strftime("%Y%m%dT%H%M%S")
    
    ics_content = f"""BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//{tenant_name}//Calendar//FR
CALSCALE:GREGORIAN
METHOD:PUBLISH
BEGIN:VEVENT
UID:{uid}
DTSTART:{dt_start_str}
DTEND:{dt_end_str}
DTSTAMP:{now}
SUMMARY:{summary}
DESCRIPTION:{description}
LOCATION:{location}
STATUS:CONFIRMED
END:VEVENT
END:VCALENDAR"""
    
    filename = f"intervention_{wo.start_date.strftime('%Y%m%d') if hasattr(wo.start_date, 'strftime') else 'rdv'}.ics"
    
    return Response(
        content=ics_content,
        media_type="text/calendar",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"'
        }
    )


# ──────────────────────────────────────────────────────────────────────────────
# GET — Poziție live camion pentru linkul public al clientului
# STRICT în ziua lucrării (today) și DOAR până ajunge la șantier (> 1.0 km)
# ──────────────────────────────────────────────────────────────────────────────
@router.get("/public/work-orders/{token}/live-truck")
def get_public_work_order_live_truck(token: str, db: Session = Depends(get_db)):
    """
    Privacy-safe live truck tracking for the client's public confirmation link.
    Returns anonymized truck GPS coordinates + estimated road km & ETA ONLY when:
      1. The work order is scheduled for TODAY (Europe/Brussels).
      2. The work order is not completed/cancelled/deleted.
      3. The truck has NOT yet arrived (distance > 1.0 km) and has NOT already visited/left today.
      4. The truck is actively moving (speed >= 5 km/h) and is NOT currently stopped at another client's site.
    Once the truck arrives (<= 1.0 km), coordinates are immediately hidden and status='arrived' is returned.
    """
    from sqlalchemy import text as sqlt
    from app.services.gps_site_presence import (
        ARRIVAL_RADIUS_KM,
        ARRIVAL_MAX_SPEED_KMH,
        EN_ROUTE_MIN_SPEED_KMH,
        _today_be_str,
        _haversine_km,
        _fetch_today_context,
        _vehicle_matches_wo_team,
        _is_crane,
        evaluate_today_site_presence,
        get_today_presence_snapshot,
        is_presence_stale,
    )
    from app.api.clockin import get_flespi_live_telemetry

    wo = db.query(WorkOrder).filter(WorkOrder.token == token).first()
    if not wo or wo.status in ("deleted", "cancelled", "pending"):
        return {"available": False, "status": "unavailable"}

    org = db.query(Organization).filter(Organization.id == wo.organization_id).first() if wo.organization_id else None
    raw_addr = (wo.site_address or (wo.site.address if wo.site else "") or "").strip()
    site_city = ""
    if raw_addr:
        parts = [p.strip() for p in raw_addr.split(",") if p.strip()]
        for p in parts:
            if any(ch.isdigit() for ch in p) and len(p) <= 35:
                cleaned = "".join(ch for ch in p if not ch.isdigit()).strip(" -")
                if cleaned and not any(k in cleaned.lower() for k in ("rue", "avenue", "straat", "laan", "weg", "chauss", "boulevard", "place")):
                    site_city = cleaned
                    break
        if not site_city:
            site_city = parts[-2] if len(parts) >= 2 else parts[-1]

    wo_start = str(wo.start_date or "").split(" ")[0].split("T")[0]
    wo_deadline = str(wo.deadline_date or "").split(" ")[0].split("T")[0]
    scheduled_date = wo_start or wo_deadline or None

    base_meta = {
        "org_name": org.name if org else "Davide Chape",
        "org_logo": org.logo_url if org else None,
        "org_primary_color": (org.primary_color if org and org.primary_color else "#007EA7"),
        "org_phone": os.getenv("COMPANY_CONTACT_PHONE", "+32493370777"),
        "client_language": (getattr(wo, "client_language", None) or "fr").lower().split("-")[0].strip(),
        "scheduled_date": scheduled_date,
        "site_city": site_city or None,
    }

    if wo.status == "completed":
        return {**base_meta, "available": False, "status": "completed"}

    today_str = _today_be_str()
    is_active_today = (
        wo_start == today_str
        or wo_deadline == today_str
        or (bool(wo_start and wo_deadline) and wo_start <= today_str <= wo_deadline)
    )
    if not is_active_today:
        return {
            **base_meta,
            "available": False,
            "status": "not_today",
            "is_future": bool(scheduled_date and scheduled_date > today_str),
        }

    if wo.site_latitude is None or wo.site_longitude is None:
        return {**base_meta, "available": False, "status": "unavailable"}

    today_meta = {
        **base_meta,
        "site_lat": float(wo.site_latitude),
        "site_lng": float(wo.site_longitude),
    }

    if not wo.assigned_team_id and not wo.assigned_vehicle_id:
        return {**today_meta, "available": False, "status": "preparing"}

    flespi_token = os.getenv("FLESPI_TOKEN", "").strip()
    live_tel = get_flespi_live_telemetry(flespi_token) if flespi_token else {}

    try:
        if is_presence_stale(45.0):
            pres_map = evaluate_today_site_presence(db, live_telemetry=live_tel, allow_notifications=False).get("presence", {})
        else:
            pres_map = get_today_presence_snapshot().get("presence", {})
    except Exception:
        pres_map = {}

    wo_pres = pres_map.get(str(wo.id))
    if wo_pres:
        st = wo_pres.get("state")
        if st == "at_site":
            return {**today_meta, "available": False, "status": "arrived", "arrived_at": wo_pres.get("arrived_at")}
        if st == "departed":
            return {**base_meta, "available": False, "status": "completed"}

    try:
        today_wos, vehicles = _fetch_today_context(db, today_str)
    except Exception:
        return {**today_meta, "available": False, "status": "preparing"}

    # Find matching non-crane truck assigned to this work order's team/vehicle
    matched_vehicles = [
        v for v in vehicles
        if _vehicle_matches_wo_team(str(v.id), str(v.team_id) if v.team_id else None, wo)
    ]
    if not matched_vehicles:
        return {**today_meta, "available": False, "status": "preparing"}

    matched_vehicles.sort(key=lambda v: (1 if _is_crane(v) else 0))
    chosen_v = matched_vehicles[0]

    imei_key = str(chosen_v.imei) if chosen_v.imei else ""
    lt = live_tel.get(imei_key, {}) if imei_key else {}
    v_lat = lt.get("lat") if lt.get("lat") is not None else chosen_v.last_lat
    v_lng = lt.get("lng") if lt.get("lng") is not None else chosen_v.last_lng
    v_spd = float(lt.get("speed") if lt.get("speed") is not None else (chosen_v.last_speed or 0.0))

    if v_lat is None or v_lng is None:
        return {**today_meta, "available": False, "status": "preparing"}

    d_km = _haversine_km(v_lat, v_lng, wo.site_latitude, wo.site_longitude)
    if d_km <= ARRIVAL_RADIUS_KM:
        return {**today_meta, "available": False, "status": "arrived"}

    # Privacy guard: never expose truck position if it is currently stopped at another client's site
    for other_wo in today_wos:
        if str(other_wo.id) == str(wo.id):
            continue
        other_d = _haversine_km(v_lat, v_lng, other_wo.site_latitude, other_wo.site_longitude)
        if other_d <= ARRIVAL_RADIUS_KM and v_spd < ARRIVAL_MAX_SPEED_KMH:
            return {**today_meta, "available": False, "status": "preparing"}

    # Only show live truck position while actively driving toward the site (speed >= 5 km/h)
    if v_spd < EN_ROUTE_MIN_SPEED_KMH:
        return {**today_meta, "available": False, "status": "preparing"}

    # Also ensure this client's job is the nearest remaining unvisited job for this truck
    for other_wo in today_wos:
        if str(other_wo.id) == str(wo.id):
            continue
        if other_wo.status == "completed":
            continue
        if pres_map.get(str(other_wo.id), {}).get("state") in ("at_site", "departed"):
            continue
        if not _vehicle_matches_wo_team(str(chosen_v.id), str(chosen_v.team_id) if chosen_v.team_id else None, other_wo):
            continue
        other_d = _haversine_km(v_lat, v_lng, other_wo.site_latitude, other_wo.site_longitude)
        if other_d + 1.0 < d_km:
            # Truck is closer to an earlier unvisited job first -> don't show yet
            return {**today_meta, "available": False, "status": "preparing"}

    est_road_km = round(d_km * 1.2, 1)
    eta_minutes = max(2, int(round((est_road_km / 65.0) * 60.0)))

    # Privacy guard: never reveal truck departure origin (depot, sand station, or previous client).
    # Only expose live truck coordinates once the truck is within <= 45 minutes of arrival.
    LIVE_TRACK_MAX_ETA_MINUTES = 45
    if eta_minutes > LIVE_TRACK_MAX_ETA_MINUTES:
        return {
            **today_meta,
            "available": False,
            "status": "approaching_soon",
            "reveal_eta_minutes": LIVE_TRACK_MAX_ETA_MINUTES,
        }

    return {
        **today_meta,
        "available": True,
        "status": "en_route",
        "truck_lat": round(float(v_lat), 5),
        "truck_lng": round(float(v_lng), 5),
        "estimated_road_km": est_road_km,
        "eta_minutes": eta_minutes,
    }


@router.get("/short/{kind}/{code}")
def resolve_short_link(
    kind: str,
    code: str,
    lang: Optional[str] = None,
    db: Session = Depends(get_db),
):
    """
    Resolve compact short links directly on the tenant domain (0 external services):
      - g: /g/<code8>  -> /admin/tracking?vehicle=<uuid>
      - w: /w/<code8>  -> /admin/work-orders/<uuid>
      - m: /m/<code8>  -> /admin/chats?wo_id=<uuid>
      - t: /t/<code10> -> /track/<token>?lang=<lang>
      - c: /c/<code10> -> /confirm/<token>?lang=<lang>
    Returns ONLY the relative target route (no PII or pricing).
    """
    import re
    from sqlalchemy import text as sqlt

    k = (kind or "").strip().lower()
    c = (code or "").strip()
    if k not in ("g", "w", "t", "m", "c") or not re.fullmatch(r"[A-Za-z0-9_-]{6,64}", c):
        raise HTTPException(status_code=404, detail="Short link not found")

    if k == "g":
        row = db.execute(
            sqlt("SELECT id FROM saas_app.vehicles WHERE CAST(id AS TEXT) LIKE :pref LIMIT 1"),
            {"pref": f"{c}%"},
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Vehicle not found")
        return {"target": f"/admin/tracking?vehicle={row.id}"}

    if k == "w":
        row = db.execute(
            sqlt("SELECT id FROM saas_app.work_orders WHERE CAST(id AS TEXT) LIKE :pref LIMIT 1"),
            {"pref": f"{c}%"},
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Work order not found")
        return {"target": f"/admin/work-orders/{row.id}"}

    if k == "m":
        row = db.execute(
            sqlt("SELECT id FROM saas_app.work_orders WHERE CAST(id AS TEXT) LIKE :pref LIMIT 1"),
            {"pref": f"{c}%"},
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Work order not found")
        return {"target": f"/admin/chats?wo_id={row.id}"}

    if len(c) < 8:
        raise HTTPException(status_code=404, detail="Short link not found")
    row = db.execute(
        sqlt(
            "SELECT id, token, client_language FROM saas_app.work_orders "
            "WHERE token LIKE :pref OR (token IS NULL AND CAST(id AS TEXT) LIKE :pref) "
            "LIMIT 1"
        ),
        {"pref": f"{c}%"},
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Short link not found")
    full_tok = row.token or str(row.id)
    chosen_lang = (lang or row.client_language or "fr").strip().lower()[:2]
    if chosen_lang not in ("fr", "nl", "en", "de", "ro"):
        chosen_lang = "fr"
    if k == "c":
        return {"target": f"/confirm/{full_tok}?lang={chosen_lang}"}
    if chosen_lang == "ro":
        chosen_lang = "fr"
    return {"target": f"/track/{full_tok}?lang={chosen_lang}"}

