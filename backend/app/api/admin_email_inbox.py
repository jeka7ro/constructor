"""
Admin API for Email Inbox & Quote Requests Tracker (IMAP Read-Only + SMTP Reply)
================================================================================
Mounted under /api:
  - GET   /api/admin/email-inbox/settings
  - PUT   /api/admin/email-inbox/settings
  - POST  /api/admin/email-inbox/test-connection
  - POST  /api/admin/email-inbox/sync
  - GET   /api/admin/email-inbox/messages
  - GET   /api/admin/email-inbox/messages/{email_id}
  - PATCH /api/admin/email-inbox/messages/{email_id}
  - POST  /api/admin/email-inbox/messages/{email_id}/reply
  - POST  /api/admin/email-inbox/messages/{email_id}/convert-quote
"""

import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional, Union

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, field_validator
from sqlalchemy import text as sqlt
from sqlalchemy.orm import Session

from app.api.admin_auth import get_current_admin
from app.database import get_db
from app.models import Admin, Client, WorkOrder
from app.services.email_inbox_service import (
    PROVIDER_PRESETS,
    ensure_inbox_schema,
    extract_phone_from_text,
    read_org_inbox_config,
    save_org_inbox_config,
    send_reply_via_org_smtp,
    sync_org_inbox,
    test_imap_smtp_connection,
)

router = APIRouter(prefix="/admin/email-inbox", tags=["Admin Email Inbox"])


def _require_admin(admin: Admin):
    if getattr(admin, "role", None) not in ("SUPER_ADMIN", "ADMIN", "OFFICE"):
        raise HTTPException(status_code=403, detail="Not enough permissions")


class InboxSettingsUpdate(BaseModel):
    enabled: Optional[bool] = None
    provider: Optional[str] = None
    email_address: Optional[str] = None
    imap_host: Optional[str] = None
    imap_port: Optional[Union[int, str]] = None
    smtp_host: Optional[str] = None
    smtp_port: Optional[Union[int, str]] = None
    app_password: Optional[str] = None
    sync_days: Optional[Union[int, str]] = None
    auto_classify_quotes: Optional[bool] = None
    extra_keywords: Optional[str] = None

    @field_validator("imap_port", "smtp_port", "sync_days", mode="before")
    @classmethod
    def coerce_int(cls, v):
        if v is None or str(v).strip() == "":
            return None
        try:
            return int(float(str(v).replace(",", ".").strip()))
        except ValueError:
            return None


class InboxPatchPayload(BaseModel):
    status: Optional[str] = None
    is_quote_request: Optional[bool] = None


class InboxReplyPayload(BaseModel):
    body: str
    subject: Optional[str] = None


@router.get("/settings")
def get_inbox_settings(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    _require_admin(current_admin)
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    cfg = read_org_inbox_config(db, org_id, mask_secrets=True)
    return {
        **cfg,
        "provider_presets": PROVIDER_PRESETS,
    }


@router.put("/settings")
def update_inbox_settings(
    payload: InboxSettingsUpdate,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    _require_admin(current_admin)
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    if not org_id:
        raise HTTPException(status_code=404, detail="Organization not found")
    saved = save_org_inbox_config(db, org_id, payload.model_dump(exclude_none=True))
    return {
        **saved,
        "provider_presets": PROVIDER_PRESETS,
    }


@router.post("/test-connection")
def test_inbox_connection(
    payload: Optional[InboxSettingsUpdate] = None,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    _require_admin(current_admin)
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    # If payload supplied, save/merge first only if password provided, else test against stored config
    cfg = read_org_inbox_config(db, org_id, mask_secrets=False)
    if payload:
        data = payload.model_dump(exclude_none=True)
        for k in ("provider", "email_address", "imap_host", "imap_port", "smtp_host", "smtp_port"):
            if k in data and data[k] not in (None, ""):
                cfg[k] = data[k]
        raw_pw = data.get("app_password")
        if raw_pw and not set(str(raw_pw).strip()) <= {"•", "*"}:
            from app.services.email_inbox_service import encrypt_secret
            pw_clean = str(raw_pw).strip()
            if (cfg.get("provider") or "gmail") == "gmail":
                pw_clean = pw_clean.replace(" ", "")
            cfg["app_password_enc"] = encrypt_secret(pw_clean)
    return test_imap_smtp_connection(cfg)


@router.post("/sync")
def trigger_inbox_sync(
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    _require_admin(current_admin)
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    return sync_org_inbox(db, org_id, max_fetch=60)


@router.get("/messages")
def list_inbox_messages(
    tab: str = Query("quotes"),  # quotes | unread | unanswered | replied | converted | archived | all
    search: Optional[str] = Query(None),
    limit: int = Query(200, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    _require_admin(current_admin)
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    ensure_inbox_schema(db)

    cfg = read_org_inbox_config(db, org_id, mask_secrets=True)
    cutoff_24h = datetime.now(timezone.utc) - timedelta(hours=24)

    kpi_row = db.execute(
        sqlt(
            """
            SELECT
                COUNT(*) FILTER (WHERE is_quote_request = true AND status != 'archived') AS total_quotes,
                COUNT(*) FILTER (WHERE is_quote_request = true AND status = 'unread') AS unread_count,
                COUNT(*) FILTER (WHERE is_quote_request = true AND status = 'read') AS read_unanswered_count,
                COUNT(*) FILTER (WHERE is_quote_request = true AND status = 'replied') AS replied_count,
                COUNT(*) FILTER (WHERE is_quote_request = true AND status = 'converted') AS converted_count,
                COUNT(*) FILTER (WHERE is_quote_request = true AND status IN ('unread', 'read') AND received_at < :cutoff) AS overdue_24h_count,
                COUNT(*) FILTER (WHERE status = 'archived') AS archived_count,
                COUNT(*) AS total_all
            FROM saas_app.inbox_emails
            WHERE organization_id = :oid
            """
        ),
        {"oid": org_id, "cutoff": cutoff_24h},
    ).fetchone()

    where_clauses = ["organization_id = :oid"]
    params = {"oid": org_id, "lim": limit, "off": offset}

    t = (tab or "quotes").strip().lower()
    if t == "quotes":
        where_clauses.append("is_quote_request = true AND status != 'archived'")
    elif t == "unread":
        where_clauses.append("is_quote_request = true AND status = 'unread'")
    elif t == "unanswered":
        where_clauses.append("is_quote_request = true AND status = 'read'")
    elif t == "replied":
        where_clauses.append("is_quote_request = true AND status = 'replied'")
    elif t == "converted":
        where_clauses.append("is_quote_request = true AND status = 'converted'")
    elif t == "archived":
        where_clauses.append("status = 'archived'")
    # else 'all': no extra filter

    if search and search.strip():
        where_clauses.append(
            "(from_name ILIKE :q OR from_email ILIKE :q OR subject ILIKE :q OR snippet ILIKE :q)"
        )
        params["q"] = f"%{search.strip()}%"

    where_sql = " AND ".join(where_clauses)
    rows = db.execute(
        sqlt(
            f"""
            SELECT id, imap_uid, from_name, from_email, to_email, subject, snippet,
                   received_at, attachments, is_quote_request, classification_reason,
                   status, read_at, read_by_name, replied_at, replied_by_name,
                   reply_source, reply_preview, work_order_id
            FROM saas_app.inbox_emails
            WHERE {where_sql}
            ORDER BY received_at DESC
            LIMIT :lim OFFSET :off
            """
        ),
        params,
    ).fetchall()

    items = [
        {
            "id": r.id,
            "imap_uid": r.imap_uid,
            "from_name": r.from_name,
            "from_email": r.from_email,
            "to_email": r.to_email,
            "subject": r.subject,
            "snippet": r.snippet,
            "received_at": r.received_at.isoformat() if r.received_at else None,
            "attachments": r.attachments or [],
            "is_quote_request": bool(r.is_quote_request),
            "classification_reason": r.classification_reason,
            "status": r.status,
            "read_at": r.read_at.isoformat() if r.read_at else None,
            "read_by_name": r.read_by_name,
            "replied_at": r.replied_at.isoformat() if r.replied_at else None,
            "replied_by_name": r.replied_by_name,
            "reply_source": r.reply_source,
            "reply_preview": r.reply_preview,
            "work_order_id": r.work_order_id,
        }
        for r in rows
    ]

    return {
        "configured": bool(cfg.get("enabled") and cfg.get("email_address") and cfg.get("has_password")),
        "email_address": cfg.get("email_address") or "",
        "last_sync_at": cfg.get("last_sync_at"),
        "last_sync_error": cfg.get("last_sync_error"),
        "counts": {
            "total_quotes": int(kpi_row.total_quotes or 0) if kpi_row else 0,
            "unread": int(kpi_row.unread_count or 0) if kpi_row else 0,
            "read_unanswered": int(kpi_row.read_unanswered_count or 0) if kpi_row else 0,
            "replied": int(kpi_row.replied_count or 0) if kpi_row else 0,
            "converted": int(kpi_row.converted_count or 0) if kpi_row else 0,
            "overdue_24h": int(kpi_row.overdue_24h_count or 0) if kpi_row else 0,
            "archived": int(kpi_row.archived_count or 0) if kpi_row else 0,
            "total_all": int(kpi_row.total_all or 0) if kpi_row else 0,
        },
        "items": items,
    }


@router.get("/messages/{email_id}")
def get_inbox_message_detail(
    email_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    _require_admin(current_admin)
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    ensure_inbox_schema(db)

    row = db.execute(
        sqlt("SELECT * FROM saas_app.inbox_emails WHERE id = :eid AND organization_id = :oid"),
        {"eid": email_id, "oid": org_id},
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="E-mail introuvable")

    status_val = row.status
    read_at_val = row.read_at
    read_by_val = row.read_by_name

    # Auto-mark unread -> read on open
    if status_val == "unread":
        now_utc = datetime.now(timezone.utc)
        admin_name = getattr(current_admin, "full_name", None) or getattr(current_admin, "email", None) or "Admin"
        db.execute(
            sqlt(
                "UPDATE saas_app.inbox_emails "
                "SET status = 'read', read_at = :now, read_by_name = :aname, updated_at = NOW() "
                "WHERE id = :eid AND organization_id = :oid"
            ),
            {"now": now_utc, "aname": admin_name, "eid": email_id, "oid": org_id},
        )
        db.commit()
        status_val = "read"
        read_at_val = now_utc
        read_by_val = admin_name

    return {
        "id": row.id,
        "from_name": row.from_name,
        "from_email": row.from_email,
        "to_email": row.to_email,
        "subject": row.subject,
        "snippet": row.snippet,
        "body_text": row.body_text or "",
        "body_html": row.body_html or "",
        "received_at": row.received_at.isoformat() if row.received_at else None,
        "attachments": row.attachments or [],
        "is_quote_request": bool(row.is_quote_request),
        "classification_reason": row.classification_reason,
        "status": status_val,
        "read_at": read_at_val.isoformat() if read_at_val else None,
        "read_by_name": read_by_val,
        "replied_at": row.replied_at.isoformat() if row.replied_at else None,
        "replied_by_name": row.replied_by_name,
        "reply_source": row.reply_source,
        "reply_preview": row.reply_preview,
        "work_order_id": row.work_order_id,
    }


@router.patch("/messages/{email_id}")
def patch_inbox_message(
    email_id: str,
    payload: InboxPatchPayload,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    _require_admin(current_admin)
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    ensure_inbox_schema(db)

    row = db.execute(
        sqlt("SELECT id, status FROM saas_app.inbox_emails WHERE id = :eid AND organization_id = :oid"),
        {"eid": email_id, "oid": org_id},
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="E-mail introuvable")

    sets = ["updated_at = NOW()"]
    params = {"eid": email_id, "oid": org_id}
    admin_name = getattr(current_admin, "full_name", None) or "Admin"

    if payload.status is not None:
        st = payload.status.strip().lower()
        if st not in ("unread", "read", "replied", "converted", "archived"):
            raise HTTPException(status_code=400, detail="Statut invalide")
        sets.append("status = :st")
        params["st"] = st
        if st == "unread":
            sets.append("read_at = NULL")
            sets.append("read_by_name = NULL")
        elif st == "read":
            sets.append("read_at = COALESCE(read_at, NOW())")
            sets.append("read_by_name = COALESCE(read_by_name, :aname)")
            params["aname"] = admin_name
        elif st == "replied":
            sets.append("replied_at = COALESCE(replied_at, NOW())")
            sets.append("replied_by_name = COALESCE(replied_by_name, :aname)")
            sets.append("reply_source = COALESCE(reply_source, 'manual')")
            params["aname"] = admin_name

    if payload.is_quote_request is not None:
        sets.append("is_quote_request = :iq")
        params["iq"] = bool(payload.is_quote_request)

    db.execute(
        sqlt(f"UPDATE saas_app.inbox_emails SET {', '.join(sets)} WHERE id = :eid AND organization_id = :oid"),
        params,
    )
    db.commit()
    return {"ok": True}


@router.post("/messages/{email_id}/reply")
def reply_inbox_message(
    email_id: str,
    payload: InboxReplyPayload,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    _require_admin(current_admin)
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    ensure_inbox_schema(db)

    if not payload.body or not payload.body.strip():
        raise HTTPException(status_code=400, detail="Le message de réponse est vide.")

    row = db.execute(
        sqlt("SELECT * FROM saas_app.inbox_emails WHERE id = :eid AND organization_id = :oid"),
        {"eid": email_id, "oid": org_id},
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="E-mail introuvable")

    admin_name = getattr(current_admin, "full_name", None) or getattr(current_admin, "email", None) or "Admin"
    try:
        return send_reply_via_org_smtp(db, org_id, row, payload.body, admin_name, custom_subject=payload.subject)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Erreur d'envoi SMTP : {exc}")


@router.post("/messages/{email_id}/convert-quote")
def convert_inbox_email_to_quote(
    email_id: str,
    db: Session = Depends(get_db),
    current_admin: Admin = Depends(get_current_admin),
):
    """Create a sequential DEVxxxx draft quote pre-filled from the inbound email."""
    _require_admin(current_admin)
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    ensure_inbox_schema(db)

    row = db.execute(
        sqlt("SELECT * FROM saas_app.inbox_emails WHERE id = :eid AND organization_id = :oid"),
        {"eid": email_id, "oid": org_id},
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="E-mail introuvable")

    if row.work_order_id:
        return {"ok": True, "already_converted": True, "work_order_id": row.work_order_id}

    from app.services.sequence_service import get_next_quote_number

    sender_email = (row.from_email or "").strip().lower()
    client_name = (row.from_name or sender_email or "Client E-mail").strip()
    phone = extract_phone_from_text(row.body_text or "")

    # Match existing non-preferential client by email or create new client
    client = None
    if sender_email:
        client = (
            db.query(Client)
            .filter(Client.organization_id == org_id, Client.email.ilike(sender_email))
            .first()
        )
    if not client:
        client = Client(
            id=str(uuid.uuid4()),
            organization_id=org_id,
            name=client_name,
            email=sender_email or None,
            phone=phone or None,
        )
        db.add(client)
        db.flush()

    quote_num = get_next_quote_number(db, org_id, "DEV")
    wo = WorkOrder(
        id=str(uuid.uuid4()),
        organization_id=org_id,
        client_id=client.id,
        client_name=client.name,
        client_email=client.email or sender_email or None,
        client_phone=client.phone or phone or None,
        title=f"Demande de devis - {client.name}",
        description=f"[E-mail: {row.subject or ''}]\n\n{(row.body_text or '')[:3500]}",
        status="pending",
        is_quote=True,
        quote_number=quote_num,
        token=secrets.token_urlsafe(32),
        source_system="email_inbox",
        client_language="fr",
    )
    db.add(wo)
    db.flush()

    admin_name = getattr(current_admin, "full_name", None) or "Admin"
    db.execute(
        sqlt(
            "UPDATE saas_app.inbox_emails "
            "SET status = 'converted', work_order_id = :wid, is_quote_request = true, "
            "read_at = COALESCE(read_at, NOW()), read_by_name = COALESCE(read_by_name, :aname), "
            "updated_at = NOW() "
            "WHERE id = :eid AND organization_id = :oid"
        ),
        {"wid": str(wo.id), "aname": admin_name, "eid": email_id, "oid": org_id},
    )
    db.commit()
    return {
        "ok": True,
        "work_order_id": str(wo.id),
        "quote_number": quote_num,
    }
