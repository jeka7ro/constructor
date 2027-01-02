import re
import requests
from fastapi import APIRouter, Depends, HTTPException, status, Query
from sqlalchemy.orm import Session
from typing import List, Optional
from pydantic import BaseModel, Field, EmailStr, model_validator, field_validator
from datetime import datetime

from app.database import get_db
from app.models import Client, Admin
from app.api.admin_auth import get_current_admin

router = APIRouter()

# --- Schemas ---
class ClientBase(BaseModel):
    client_type: str = Field("juridica", max_length=20)
    country: str = Field("RO", max_length=2)
    name: str = Field(..., min_length=2, max_length=255)
    cui: Optional[str] = Field(None, max_length=50)
    reg_com: Optional[str] = Field(None, max_length=50)
    address: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    contact_person: Optional[str] = Field(None, max_length=255)
    phone: Optional[str] = Field(None, max_length=50)
    email: Optional[EmailStr] = None
    preferred_language: str = Field("fr", max_length=10)
    bank_name: Optional[str] = Field(None, max_length=100)
    iban: Optional[str] = Field(None, max_length=50)
    swift: Optional[str] = Field(None, max_length=20)
    is_active: bool = True
    is_favorite: Optional[bool] = False
    internal_notes: Optional[str] = None

    @field_validator('email', mode='before')
    @classmethod
    def clean_email(cls, v):
        if isinstance(v, str) and v.strip() == "":
            return None
        return v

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
            # Fallback if name is missing but first_name/last_name or company_name was passed
            if not values.get('name'):
                first = values.get('first_name') or ''
                last = values.get('last_name') or ''
                full = f"{first} {last}".strip()
                company = values.get('company_name') or ''
                values['name'] = full or company or None
            # Fallback if cui is missing but company_vat was passed
            if not values.get('cui') and values.get('company_vat'):
                values['cui'] = values.get('company_vat')
        return values

class ClientCreate(ClientBase):
    pass

class ClientUpdate(BaseModel):
    client_type: Optional[str] = Field(None, max_length=20)
    country: Optional[str] = Field(None, max_length=2)
    name: Optional[str] = Field(None, min_length=2, max_length=255)
    cui: Optional[str] = Field(None, max_length=50)
    reg_com: Optional[str] = Field(None, max_length=50)
    address: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    contact_person: Optional[str] = Field(None, max_length=255)
    phone: Optional[str] = Field(None, max_length=50)
    email: Optional[EmailStr] = None
    preferred_language: Optional[str] = Field(None, max_length=10)
    bank_name: Optional[str] = Field(None, max_length=100)
    iban: Optional[str] = Field(None, max_length=50)
    swift: Optional[str] = Field(None, max_length=20)
    is_active: Optional[bool] = None
    is_favorite: Optional[bool] = None
    internal_notes: Optional[str] = None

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
        return values

class ClientResponse(ClientBase):
    id: str
    organization_id: str
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True

# --- Endpoints ---
@router.get("", response_model=List[ClientResponse])
def get_clients(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """List all clients for the organization"""
    if current_admin.organization_id:
        clients = db.query(Client).filter(Client.organization_id == current_admin.organization_id).all()
    else:
        clients = db.query(Client).all()
    return clients

def _normalize_client_key(name: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (name or "").strip()).lower()


def _normalize_cui_key(cui: Optional[str]) -> str:
    return re.sub(r"[^A-Za-z0-9]", "", (cui or "")).upper()


def _find_duplicate_client(
    db: Session,
    org_id: str,
    name: Optional[str],
    cui: Optional[str] = None,
    exclude_id: Optional[str] = None,
) -> Optional[Client]:
    """Detects an existing client in the same organization with the same normalized name or VAT/CUI."""
    n_key = _normalize_client_key(name)
    c_key = _normalize_cui_key(cui)
    candidates = db.query(Client).filter(Client.organization_id == org_id).all()
    for c in candidates:
        if exclude_id and str(c.id) == str(exclude_id):
            continue
        if n_key and _normalize_client_key(c.name) == n_key:
            return c
        if len(c_key) >= 6 and _normalize_cui_key(c.cui) == c_key:
            return c
    return None


@router.post("", response_model=ClientResponse, status_code=status.HTTP_201_CREATED)
def create_client(
    client_in: ClientCreate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Create a new client (blocks exact normalized name or VAT duplicates)"""
    if not current_admin.organization_id:
        raise HTTPException(status_code=400, detail="Admin has no organization assigned")

    payload = client_in.dict()
    if payload.get("name"):
        payload["name"] = re.sub(r"\s+", " ", payload["name"].strip())

    dup = _find_duplicate_client(db, current_admin.organization_id, payload.get("name"), payload.get("cui"))
    if dup:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Un client cu acest nume sau TVA există deja: {dup.name}",
        )

    client = Client(
        **payload,
        organization_id=current_admin.organization_id
    )

    db.add(client)
    db.commit()
    db.refresh(client)

    return client


class ClientMergeRequest(BaseModel):
    primary_id: str = Field(..., min_length=1)
    duplicate_ids: List[str] = Field(..., min_length=1)


@router.get("/duplicates")
def get_client_duplicates(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Detect exact and similar duplicate client groups safely (read-only)."""
    from app.services.client_dedupe import find_duplicate_groups
    return find_duplicate_groups(db, current_admin.organization_id)


@router.get("/check-similar")
def check_similar_clients(
    name: Optional[str] = Query(None),
    phone: Optional[str] = Query(None),
    email: Optional[str] = Query(None),
    cui: Optional[str] = Query(None),
    exclude_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Fast live check for similar existing clients before creating a new one."""
    from app.services.client_dedupe import find_similar_clients
    return {
        "matches": find_similar_clients(
            db,
            current_admin.organization_id,
            name=name,
            phone=phone,
            email=email,
            cui=cui,
            exclude_id=exclude_id,
        )
    }


@router.post("/merge")
def merge_clients(
    payload: ClientMergeRequest,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Atomically merge duplicate clients into a primary client with full FK preservation."""
    from app.services.client_dedupe import merge_clients_atomic
    return merge_clients_atomic(
        db,
        current_admin.organization_id,
        primary_id=payload.primary_id,
        duplicate_ids=payload.duplicate_ids,
    )


@router.get("/batch-stats")
def get_clients_batch_stats(
    ids: str = Query(..., min_length=1),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Return safe stats + suggested primary for manually selected clients before merging."""
    from app.services.client_dedupe import _get_client_stats, _serialize_candidate, _suggest_primary_id
    id_list = [x.strip() for x in ids.split(",") if x.strip()]
    if not id_list:
        return {"clients": [], "suggested_primary_id": None}
    q = db.query(Client).filter(Client.id.in_(id_list))
    if current_admin.organization_id:
        q = q.filter(Client.organization_id == current_admin.organization_id)
    found = q.all()
    if not found:
        return {"clients": [], "suggested_primary_id": None}
    stats = _get_client_stats(db, [c.id for c in found])
    suggested_id = _suggest_primary_id(found, stats)
    found_sorted = sorted(
        found,
        key=lambda c: (0 if c.id == suggested_id else 1, -stats[c.id]["work_orders_count"], (c.name or "").lower()),
    )
    return {
        "suggested_primary_id": suggested_id,
        "clients": [_serialize_candidate(c, stats) for c in found_sorted],
    }


@router.put("/{client_id}", response_model=ClientResponse)
def update_client(
    client_id: str,
    client_in: ClientUpdate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Update an existing client"""
    client = db.query(Client).filter(
        Client.id == client_id,
        Client.organization_id == current_admin.organization_id
    ).first()
    
    if not client:
        raise HTTPException(status_code=404, detail="Client not found")
        
    update_data = client_in.dict(exclude_unset=True)
    if "name" in update_data and update_data["name"]:
        update_data["name"] = re.sub(r"\s+", " ", update_data["name"].strip())

    check_name = update_data.get("name") if "name" in update_data else client.name
    check_cui = update_data.get("cui") if "cui" in update_data else client.cui
    if "name" in update_data or "cui" in update_data:
        dup = _find_duplicate_client(
            db, current_admin.organization_id, check_name, check_cui, exclude_id=client_id
        )
        if dup:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Un alt client cu acest nume sau TVA există deja: {dup.name}",
            )

    name_changed = False
    old_name = None
    
    if "name" in update_data and update_data["name"] != client.name:
        name_changed = True
        
    for field, value in update_data.items():
        setattr(client, field, value)
        
    client.updated_at = datetime.utcnow()
    
    if name_changed:
        from app.models import WorkOrder
        db.query(WorkOrder).filter(
            WorkOrder.client_id == client_id,
            WorkOrder.is_invoiced != True
        ).update({
            "client_name": client.name
        })
        
    db.commit()
    db.refresh(client)
    
    return client

@router.delete("/{client_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_client(
    client_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Delete a client"""
    client = db.query(Client).filter(
        Client.id == client_id,
        Client.organization_id == current_admin.organization_id
    ).first()
    
    if not client:
        raise HTTPException(status_code=404, detail="Client not found")
        
    # Check if client is used by any construction sites
    from app.models import ConstructionSite, WorkOrder
    sites_using_client = db.query(ConstructionSite).filter(ConstructionSite.client_id == client_id).first()
    wos_using_client = db.query(WorkOrder).filter(WorkOrder.client_id == client_id).first()
    
    if sites_using_client or wos_using_client:
        raise HTTPException(
            status_code=400, 
            detail="Impossible de supprimer le client: il est utilisé dans des devis, chantiers ou commandes existantes."
        )
        
    db.delete(client)
    db.commit()
    
    return None

@router.get("/vies/{country_code}/{vat_number}")
def check_vies(country_code: str, vat_number: str, current_admin: Admin = Depends(get_current_admin)):
    url = f"https://ec.europa.eu/taxation_customs/vies/rest-api/ms/{country_code}/vat/{vat_number}"
    try:
        resp = requests.get(url, timeout=10.0)
        if resp.status_code == 200:
            data = resp.json()
            if data.get("isValid"):
                return {
                    "valid": True,
                    "name": data.get("name", ""),
                    "address": data.get("address", "")
                }
            else:
                raise HTTPException(status_code=404, detail="VAT Number is not valid or not found")
        else:
            raise HTTPException(status_code=resp.status_code, detail="VIES API Service Unavailable")
    except requests.exceptions.RequestException as e:
        raise HTTPException(status_code=500, detail=f"Error connecting to VIES: {str(e)}")

@router.get("/kbo/{vat_number}")
def check_kbo(vat_number: str, current_admin: Admin = Depends(get_current_admin)):
    from app.services.kbo_scraper import fetch_kbo_data
    result = fetch_kbo_data(vat_number)
    
    if result and result.get("valid"):
        return result
    else:
        error_msg = result.get("error", "Company not found in KBO") if result else "Company not found in KBO"
        raise HTTPException(status_code=404, detail=error_msg)

@router.get("/search")
def search_clients(q: str = Query(..., min_length=2), db: Session = Depends(get_db), current_admin: Admin = Depends(get_current_admin)):
    search_term = f"%{q}%"
    clients = db.query(Client).filter(
        (Client.organization_id == current_admin.organization_id) &
        (
            Client.name.ilike(search_term) | 
            Client.cui.ilike(search_term)
        )
    ).limit(10).all()
    
    return [
        {
            "id": c.id,
            "name": c.name,
            "cui": c.cui,
            "address": c.address,
            "country": c.country,
            "client_type": c.client_type,
            "phone": c.phone,
            "email": c.email,
            "contact_person": c.contact_person
        }
        for c in clients
    ]

class ClientRatingUpdate(BaseModel):
    rating: int = Field(ge=0, le=5)
    internal_notes: Optional[str] = None


class ClientGpsNotifyUpdate(BaseModel):
    notify_group_on_gps: bool = False
    whatsapp_group_id: Optional[str] = Field(None, max_length=120)


def _read_client_gps_notify(db: Session, client_id: str) -> tuple[bool, str]:
    """Read optional GPS WhatsApp group notification flags without crashing if columns aren't migrated yet."""
    from sqlalchemy import text as sqlt
    try:
        row = db.execute(
            sqlt("SELECT COALESCE(notify_group_on_gps, FALSE) AS nf, COALESCE(whatsapp_group_id, '') AS gid FROM saas_app.clients WHERE id = :cid"),
            {"cid": client_id},
        ).fetchone()
        if row:
            return bool(row.nf), str(row.gid or "")
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    return False, ""


@router.put("/{client_id}/gps-notifications")
def update_client_gps_notifications(
    client_id: str,
    payload: ClientGpsNotifyUpdate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    """Toggle optional WhatsApp group arrival/departure notifications for this client (OFF by default)."""
    from sqlalchemy import text as sqlt

    client = db.query(Client).filter(
        Client.id == client_id,
        Client.organization_id == current_admin.organization_id
    ).first()
    if not client:
        raise HTTPException(status_code=404, detail="Client not found")

    clean_group_id = (payload.whatsapp_group_id or "").strip() or None
    try:
        db.execute(sqlt("ALTER TABLE saas_app.clients ADD COLUMN IF NOT EXISTS notify_group_on_gps BOOLEAN DEFAULT FALSE"))
        db.execute(sqlt("ALTER TABLE saas_app.clients ADD COLUMN IF NOT EXISTS whatsapp_group_id VARCHAR(120)"))
        db.execute(
            sqlt(
                "UPDATE saas_app.clients "
                "SET notify_group_on_gps = :nf, whatsapp_group_id = :gid, updated_at = :upd "
                "WHERE id = :cid AND organization_id = :oid"
            ),
            {
                "nf": bool(payload.notify_group_on_gps),
                "gid": clean_group_id,
                "upd": datetime.utcnow(),
                "cid": client_id,
                "oid": current_admin.organization_id,
            },
        )
        db.commit()
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Failed saving GPS notification preference: {e}")

    return {
        "message": "GPS notification settings updated",
        "notify_group_on_gps": bool(payload.notify_group_on_gps),
        "whatsapp_group_id": clean_group_id or "",
    }

@router.put("/{client_id}/rating")
def update_client_rating(
    client_id: str,
    payload: ClientRatingUpdate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    client = db.query(Client).filter(
        Client.id == client_id,
        Client.organization_id == current_admin.organization_id
    ).first()
    
    if not client:
        raise HTTPException(status_code=404, detail="Client not found")
        
    client.rating = payload.rating
    client.internal_notes = payload.internal_notes
    client.updated_at = datetime.utcnow()
    
    db.commit()
    db.refresh(client)
    
    return {"message": "Rating updated successfully", "rating": client.rating, "internal_notes": client.internal_notes}

@router.get("/{client_id}/details")
def get_client_details(
    client_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin)
):
    client = db.query(Client).filter(
        Client.id == client_id,
        Client.organization_id == current_admin.organization_id
    ).first()
    
    if not client:
        raise HTTPException(status_code=404, detail="Client not found")
        
    from app.models import WorkOrder, WorkOrderPhoto
    
    work_orders = db.query(WorkOrder).filter(
        WorkOrder.client_id == client_id,
        WorkOrder.organization_id == current_admin.organization_id,
        WorkOrder.source_system.in_(["manual", "devis_online", "calculator", "admin", "whatsapp_voice"]),
        WorkOrder.status != "deleted",
    ).order_by(WorkOrder.created_at.desc()).all()
    
    wo_ids = [wo.id for wo in work_orders]
    
    photos = []
    if wo_ids:
        db_photos = db.query(WorkOrderPhoto).filter(
            WorkOrderPhoto.work_order_id.in_(wo_ids)
        ).order_by(WorkOrderPhoto.uploaded_at.desc()).all()
        
        for p in db_photos:
            photos.append({
                "id": p.id,
                "photo_path": p.photo_path,
                "description": p.description,
                "uploaded_at": p.uploaded_at,
                "work_order_id": p.work_order_id,
                "type": p.photo_type
            })
            
    # Calculate stats (Orice nu e facturat e considerat 'Deviz/Comandă' de către utilizator)
    total_invoices = len([wo for wo in work_orders if wo.is_invoiced])
    total_quotes = len([wo for wo in work_orders if not wo.is_invoiced])
    
    # Calculate total value (sum of final_net / gross if available, or estimated_price)
    total_value = 0.0
    for wo in work_orders:
        added = False
        if wo.prices and isinstance(wo.prices, dict) and "total_net" in wo.prices:
            try:
                total_value += float(wo.prices["total_net"])
                added = True
            except:
                pass
        
        if not added and wo.estimated_price:
            try:
                total_value += float(wo.estimated_price)
            except:
                pass
                
    notify_group_on_gps, whatsapp_group_id = _read_client_gps_notify(db, client.id)

    return {
        "client": {
            "id": client.id,
            "name": client.name,
            "client_type": client.client_type or "fizica",
            "country": client.country or "BE",
            "preferred_language": client.preferred_language or "fr",
            "cui": client.cui,
            "reg_com": client.reg_com,
            "address": client.address,
            "email": client.email,
            "phone": client.phone,
            "contact_person": client.contact_person,
            "rating": client.rating or 0,
            "internal_notes": client.internal_notes or "",
            "notify_group_on_gps": notify_group_on_gps,
            "whatsapp_group_id": whatsapp_group_id,
        },
        "stats": {
            "total_quotes": total_quotes,
            "total_invoices": total_invoices,
            "total_value": total_value
        },
        "work_orders": [
            {
                "id": wo.id,
                "quote_number": wo.quote_number,
                "invoice_number": wo.invoice_number,
                "title": wo.title,
                "status": wo.status,
                "is_quote": wo.is_quote,
                "is_invoiced": wo.is_invoiced,
                "created_at": wo.created_at,
                "estimated_price": wo.estimated_price,
                "pdf_path": wo.pdf_path,
                "final_invoice_path": wo.final_invoice_path,
                "proforma_path": wo.proforma_path
            } for wo in work_orders
        ],
        "photos": photos
    }
