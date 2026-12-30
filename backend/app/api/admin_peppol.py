"""
Admin & Webhook API for Belgian Peppol BIS Billing 3.0 e-Invoicing
==================================================================
Endpoints (mounted under /api):
  - GET  /api/admin/peppol/settings          : Read tenant Peppol config (secrets masked)
  - PUT  /api/admin/peppol/settings          : Save tenant Peppol config (JSONB on organizations)
  - GET  /api/admin/peppol/lookup?vat=...    : Free live Peppol Directory check (24h cached)
  - GET  /api/admin/peppol/validate/{wo_id}  : Pre-flight EN 16931 validation + live client lookup
  - POST /api/admin/peppol/send/{wo_id}      : Validate + generate UBL 2.1 + dispatch via active provider
  - POST /api/webhooks/peppol/{org_id}       : Universal status webhook (delivered / rejected)
"""

from datetime import datetime
from typing import Optional, Union

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, field_validator
from sqlalchemy.orm import Session

from app.api.admin_auth import get_current_admin
from app.database import get_db
from app.models import Admin, Client, WorkOrder
from app.services.peppol_service import (
    SUPPORTED_PROVIDERS,
    dispatch_peppol_invoice,
    lookup_peppol_participant,
    read_org_peppol_config,
    save_org_peppol_config,
    validate_peppol_invoice,
)

router = APIRouter(tags=["peppol"])


class PeppolSettingsUpdate(BaseModel):
    provider: Optional[str] = None
    environment: Optional[str] = None
    supplier_name: Optional[str] = None
    supplier_vat: Optional[str] = None
    supplier_street: Optional[str] = None
    supplier_postal_code: Optional[str] = None
    supplier_city: Optional[str] = None
    supplier_country: Optional[str] = None
    supplier_iban: Optional[str] = None
    supplier_bic: Optional[str] = None
    supplier_email: Optional[str] = None
    payment_terms_days: Optional[Union[int, str]] = None
    api_key: Optional[str] = None
    api_secret: Optional[str] = None
    company_id: Optional[str] = None
    billtobox_email: Optional[str] = None
    billtobox_subject: Optional[str] = None

    @field_validator("payment_terms_days", mode="before")
    @classmethod
    def coerce_terms(cls, v):
        if v is None or str(v).strip() == "":
            return None
        try:
            n = int(float(str(v).replace(",", ".").strip()))
            return max(0, min(365, n))
        except ValueError:
            return 30


@router.get("/admin/peppol/settings")
def get_peppol_settings(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    cfg = read_org_peppol_config(db, org_id, mask_secrets=True)
    return {
        **cfg,
        "supported_providers": list(SUPPORTED_PROVIDERS),
        "webhook_path": f"/api/webhooks/peppol/{org_id}",
    }


@router.put("/admin/peppol/settings")
def update_peppol_settings(
    payload: PeppolSettingsUpdate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    if not org_id:
        raise HTTPException(status_code=404, detail="Organization not found")
    updates = payload.model_dump(exclude_none=True)
    saved = save_org_peppol_config(db, org_id, updates)
    return {
        **saved,
        "supported_providers": list(SUPPORTED_PROVIDERS),
        "webhook_path": f"/api/webhooks/peppol/{org_id}",
    }


@router.get("/admin/peppol/lookup")
def peppol_directory_lookup(
    vat: str = Query(..., min_length=4, max_length=32),
    country: str = Query("BE", min_length=2, max_length=2),
    refresh: bool = Query(False),
    current_admin: Admin = Depends(get_current_admin),
):
    """Free live check against the official Peppol Directory (24h cached)."""
    return lookup_peppol_participant(vat, country_hint=country, force_refresh=refresh)


@router.get("/admin/peppol/validate/{wo_id}")
def validate_work_order_for_peppol(
    wo_id: str,
    check_directory: bool = Query(True),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """
    Pre-flight EN 16931 / Peppol BIS 3.0 check for a specific work order / invoice,
    including live Peppol Directory registration check for the client's VAT number.
    """
    wo = (
        db.query(WorkOrder)
        .filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id)
        .first()
    )
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")

    client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
    cfg = read_org_peppol_config(db, str(current_admin.organization_id), mask_secrets=False)
    validation = validate_peppol_invoice(wo, client, cfg)

    directory_info = None
    client_vat = (validation.get("summary") or {}).get("client_vat") or ""
    if check_directory and client_vat:
        directory_info = lookup_peppol_participant(client_vat, country_hint="BE")

    return {
        **validation,
        "directory": directory_info,
        "billtobox_status": getattr(wo, "billtobox_status", "none") or "none",
        "billtobox_sent_at": wo.billtobox_sent_at.isoformat() if getattr(wo, "billtobox_sent_at", None) else None,
        "billtobox_error": getattr(wo, "billtobox_error", None),
        "is_invoiced": bool(getattr(wo, "is_invoiced", False)),
    }


@router.post("/admin/peppol/send/{wo_id}")
def send_work_order_to_peppol(
    wo_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """
    Validate, generate strict Peppol BIS 3.0 UBL 2.1 XML, and send via the
    tenant's configured Peppol Access Point provider.
    """
    wo = (
        db.query(WorkOrder)
        .filter(WorkOrder.id == wo_id, WorkOrder.organization_id == current_admin.organization_id)
        .first()
    )
    if not wo:
        raise HTTPException(status_code=404, detail="Work Order not found")

    if wo.status in ("cancelled", "deleted"):
        raise HTTPException(status_code=400, detail="Impossible d'envoyer une commande annulée ou supprimée via Peppol.")
    if not wo.is_invoiced or not wo.invoice_number:
        raise HTTPException(
            status_code=400,
            detail="Veuillez d'abord émettre la facture (numéro de facture requis) avant l'envoi Peppol / Billtobox."
        )
    if wo.billtobox_status == "sent":
        raise HTTPException(status_code=400, detail="Cette facture a déjà été transmise via Peppol / Billtobox.")

    client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
    success, message, ext_id, provider = dispatch_peppol_invoice(db, wo, client)

    if success:
        wo.billtobox_status = "sent"
        wo.billtobox_sent_at = datetime.utcnow()
        wo.billtobox_error = None
        db.commit()
        return {
            "message": message,
            "status": "sent",
            "provider": provider,
            "external_id": ext_id,
            "sent_at": wo.billtobox_sent_at.isoformat(),
        }

    wo.billtobox_status = "error"
    wo.billtobox_error = message
    db.commit()
    raise HTTPException(status_code=422 if "Validation Peppol" in message else 500, detail=message)


@router.post("/webhooks/peppol/{org_id}")
async def peppol_status_webhook(
    org_id: str,
    request: Request,
    x_peppol_secret: Optional[str] = Header(None),
    token: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """
    Universal Peppol status webhook receiver (works with Scrada, Storecove, Peppobox, Billit).
    Authenticates via ?token=<webhook_secret> or X-Peppol-Secret header and updates invoice status.
    """
    cfg = read_org_peppol_config(db, org_id, mask_secrets=False)
    expected_secret = (cfg.get("webhook_secret") or "").strip()
    provided_secret = (x_peppol_secret or token or "").strip()
    if not expected_secret or provided_secret != expected_secret:
        raise HTTPException(status_code=401, detail="Invalid Peppol webhook secret")

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON payload")

    inv_num = str(
        body.get("invoice_number")
        or body.get("documentNumber")
        or body.get("invoiceNumber")
        or (body.get("document") or {}).get("id")
        or ""
    ).strip()
    raw_status = str(body.get("status") or body.get("event") or body.get("state") or "").strip().lower()
    err_detail = str(body.get("error") or body.get("reason") or body.get("message") or "").strip()

    if not inv_num:
        return {"received": True, "updated": False}

    wo = (
        db.query(WorkOrder)
        .filter(WorkOrder.organization_id == org_id, WorkOrder.invoice_number == inv_num)
        .first()
    )
    if not wo:
        return {"received": True, "updated": False}

    if any(k in raw_status for k in ("deliver", "accept", "sent", "success", "processed")):
        wo.billtobox_status = "sent"
        wo.billtobox_error = None
        if not wo.billtobox_sent_at:
            wo.billtobox_sent_at = datetime.utcnow()
    elif any(k in raw_status for k in ("fail", "reject", "error")):
        wo.billtobox_status = "error"
        wo.billtobox_error = err_detail or f"Statut Peppol: {raw_status}"
    db.commit()
    return {"received": True, "updated": True, "invoice_number": inv_num, "status": wo.billtobox_status}
