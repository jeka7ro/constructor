"""
Multi-Tenant Email Inbox & Quote Requests Tracker (IMAP Read-Only PEEK + SMTP Reply)
====================================================================================
- Zero plaintext passwords: App Password encrypted with Fernet (key derived from JWT_SECRET_KEY).
- Strictly READ-ONLY IMAP (`SELECT readonly=True` + `BODY.PEEK[]`): NEVER deletes, moves, or
  alters read/unread state in Gmail / Outlook / webmail.
- Automatically detects external replies sent from phone / Outlook / Gmail by scanning the
  Sent folder (read-only) and matching `In-Reply-To` / `References` / recipient+subject.
- Smart FR/NL/EN/RO screeds/chape/isolation quote-request classifier with 1-click manual override.
- 1-click conversion of any email into a sequential `DEVxxxx` draft quote (WorkOrder).
- Zero polling loops when disabled: scheduler skips any org without enabled IMAP config.
"""

from __future__ import annotations

import base64
import email
import hashlib
import imaplib
import json
import logging
import os
import re
import smtplib
import threading
import uuid
from datetime import datetime, timedelta, timezone
from email.header import decode_header, make_header
from email.message import EmailMessage
from email.utils import parseaddr, parsedate_to_datetime
from typing import Any, Dict, List, Optional, Tuple

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import text as sqlt

logger = logging.getLogger("email_inbox")

_SCHEMA_ENSURED = False
_SCHEMA_LOCK = threading.Lock()
_SYNC_LOCKS: Dict[str, threading.Lock] = {}
_SYNC_LOCKS_GUARD = threading.Lock()

PROVIDER_PRESETS: Dict[str, Dict[str, Any]] = {
    "gmail": {
        "label": "Google Workspace / Gmail",
        "imap_host": "imap.gmail.com",
        "imap_port": 993,
        "smtp_host": "smtp.gmail.com",
        "smtp_port": 465,
    },
    "outlook": {
        "label": "Microsoft 365 / Outlook",
        "imap_host": "outlook.office365.com",
        "imap_port": 993,
        "smtp_host": "smtp.office365.com",
        "smtp_port": 587,
    },
    "custom": {
        "label": "Autre serveur IMAP / SMTP",
        "imap_host": "",
        "imap_port": 993,
        "smtp_host": "",
        "smtp_port": 465,
    },
}

DEFAULT_INBOX_CONFIG: Dict[str, Any] = {
    "enabled": False,
    "provider": "gmail",
    "email_address": "",
    "imap_host": "imap.gmail.com",
    "imap_port": 993,
    "smtp_host": "smtp.gmail.com",
    "smtp_port": 465,
    "app_password_enc": "",
    "sync_days": 30,
    "auto_classify_quotes": True,
    "extra_keywords": "",
    "last_uid": 0,
    "last_sent_uid": 0,
    "last_sync_at": None,
    "last_sync_error": None,
    "detected_sent_folder": None,
}

# Keywords for FR / NL / EN / RO screeds, chape, insulation & quote requests
QUOTE_STRONG_KEYWORDS = (
    "devis",
    "offerte",
    "prijsofferte",
    "prijsaanvraag",
    "prijs aanvraag",
    "demande de prix",
    "demande de devis",
    "chape",
    "chappe",
    "isolatie",
    "isolation",
    "polyurethane",
    "polyuréthane",
    "mousse pur",
    "gespoten pur",
    "schuimbeton",
    "béton cellulaire",
    "beton cellulaire",
    "deviz",
    "șapă",
    "sapa",
    "quote request",
    "quotation",
    "estimate",
    "tarif chape",
    "vloerisolatie",
    "uitvullaag",
    "dekvloer",
)

QUOTE_SECONDARY_KEYWORDS = (
    "m2",
    "m²",
    "chantier",
    "werf",
    "travaux",
    "werken",
    "prix",
    "prijs",
    "épaisseur",
    "epaisseur",
    "dikte",
    "cm",
    "surface",
    "oppervlakte",
    "nouvelle construction",
    "rénovation",
    "renovation",
    "nieuwbouw",
    "renovatie",
    "chauffage au sol",
    "vloerverwarming",
    "plan",
)

NOISE_SENDER_PATTERNS = (
    "noreply@",
    "no-reply@",
    "donotreply@",
    "do-not-reply@",
    "mailer-daemon@",
    "postmaster@",
    "notifications@",
    "newsletter@",
    "marketing@",
    "billing@",
    "invoice@",
    "facturation@",
    "davidechape.pontaj.app",
    "google.com",
    "accounts.google.com",
    "linkedin.com",
    "facebookmail.com",
    "stripe.com",
    "brevo.com",
    "sendinblue.com",
)


def _get_fernet() -> Fernet:
    secret = os.getenv("JWT_SECRET_KEY") or os.getenv("SECRET_KEY") or "pontaj-email-inbox-fallback-key"
    digest = hashlib.sha256(f"{secret}:email_inbox_v1".encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_secret(plaintext: str) -> str:
    val = (plaintext or "").strip()
    if not val:
        return ""
    return _get_fernet().encrypt(val.encode("utf-8")).decode("ascii")


def decrypt_secret(ciphertext: str) -> str:
    val = (ciphertext or "").strip()
    if not val:
        return ""
    try:
        return _get_fernet().decrypt(val.encode("ascii")).decode("utf-8")
    except (InvalidToken, Exception):
        return ""


def _get_org_sync_lock(org_id: str) -> threading.Lock:
    with _SYNC_LOCKS_GUARD:
        lock = _SYNC_LOCKS.get(org_id)
        if lock is None:
            lock = threading.Lock()
            _SYNC_LOCKS[org_id] = lock
        return lock


def ensure_inbox_schema(db) -> None:
    """Idempotently ensure email_inbox_config JSONB column and inbox_emails table exist."""
    global _SCHEMA_ENSURED
    if _SCHEMA_ENSURED:
        return
    with _SCHEMA_LOCK:
        if _SCHEMA_ENSURED:
            return
        try:
            db.execute(
                sqlt(
                    "ALTER TABLE saas_app.organizations "
                    "ADD COLUMN IF NOT EXISTS email_inbox_config JSONB DEFAULT '{}'::jsonb"
                )
            )
            db.execute(
                sqlt(
                    """
                    CREATE TABLE IF NOT EXISTS saas_app.inbox_emails (
                        id VARCHAR(36) PRIMARY KEY,
                        organization_id VARCHAR(36) NOT NULL,
                        imap_uid BIGINT NOT NULL,
                        message_id TEXT,
                        in_reply_to TEXT,
                        thread_key TEXT,
                        from_name TEXT,
                        from_email TEXT,
                        to_email TEXT,
                        subject TEXT,
                        snippet TEXT,
                        body_text TEXT,
                        body_html TEXT,
                        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                        attachments JSONB DEFAULT '[]'::jsonb,
                        is_quote_request BOOLEAN NOT NULL DEFAULT TRUE,
                        classification_reason TEXT,
                        status VARCHAR(32) NOT NULL DEFAULT 'unread',
                        read_at TIMESTAMPTZ,
                        read_by_name TEXT,
                        replied_at TIMESTAMPTZ,
                        replied_by_name TEXT,
                        reply_source VARCHAR(32),
                        reply_preview TEXT,
                        work_order_id VARCHAR(36),
                        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                        UNIQUE (organization_id, imap_uid)
                    )
                    """
                )
            )
            db.execute(
                sqlt(
                    "CREATE INDEX IF NOT EXISTS idx_inbox_emails_org_status "
                    "ON saas_app.inbox_emails (organization_id, is_quote_request, status, received_at DESC)"
                )
            )
            db.execute(
                sqlt(
                    "CREATE INDEX IF NOT EXISTS idx_inbox_emails_org_msgid "
                    "ON saas_app.inbox_emails (organization_id, message_id)"
                )
            )
            db.commit()
            _SCHEMA_ENSURED = True
        except Exception as exc:
            try:
                db.rollback()
            except Exception:
                pass
            logger.warning(f"ensure_inbox_schema warning: {exc}")


def read_org_inbox_config(db, org_id: str, mask_secrets: bool = False) -> Dict[str, Any]:
    ensure_inbox_schema(db)
    cfg = dict(DEFAULT_INBOX_CONFIG)
    if org_id:
        try:
            row = db.execute(
                sqlt("SELECT email_inbox_config FROM saas_app.organizations WHERE id = :oid"),
                {"oid": str(org_id)},
            ).fetchone()
            if row and isinstance(row.email_inbox_config, dict):
                for k, v in row.email_inbox_config.items():
                    if k in cfg and v is not None:
                        cfg[k] = v
        except Exception:
            try:
                db.rollback()
            except Exception:
                pass

    if mask_secrets:
        masked = dict(cfg)
        has_pw = bool(masked.pop("app_password_enc", ""))
        masked["has_password"] = has_pw
        masked["app_password"] = "••••••••••••••••" if has_pw else ""
        return masked
    return cfg


def save_org_inbox_config(db, org_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
    ensure_inbox_schema(db)
    current = read_org_inbox_config(db, org_id, mask_secrets=False)

    # Apply provider preset hosts/ports automatically if provider changed and host not explicitly set
    provider = updates.get("provider") or current.get("provider") or "gmail"
    if provider not in PROVIDER_PRESETS:
        provider = "custom"
    current["provider"] = provider

    if "enabled" in updates and updates["enabled"] is not None:
        current["enabled"] = bool(updates["enabled"])
    if "email_address" in updates and updates["email_address"] is not None:
        new_email = str(updates["email_address"]).strip()
        # Reset UID cursor if mailbox address changed
        if new_email.lower() != str(current.get("email_address") or "").lower():
            current["last_uid"] = 0
            current["last_sent_uid"] = 0
            current["detected_sent_folder"] = None
        current["email_address"] = new_email

    preset = PROVIDER_PRESETS.get(provider, {})
    for field in ("imap_host", "smtp_host"):
        if field in updates and updates[field] is not None:
            val = str(updates[field]).strip()
            current[field] = val or preset.get(field, "")
        elif not current.get(field) and preset.get(field):
            current[field] = preset[field]

    for field in ("imap_port", "smtp_port", "sync_days"):
        if field in updates and updates[field] is not None and str(updates[field]).strip() != "":
            try:
                current[field] = int(float(str(updates[field]).replace(",", ".").strip()))
            except ValueError:
                pass

    current["sync_days"] = max(1, min(180, int(current.get("sync_days") or 30)))

    if "auto_classify_quotes" in updates and updates["auto_classify_quotes"] is not None:
        current["auto_classify_quotes"] = bool(updates["auto_classify_quotes"])
    if "extra_keywords" in updates and updates["extra_keywords"] is not None:
        current["extra_keywords"] = str(updates["extra_keywords"]).strip()

    # Password handling: keep existing encrypted password if blank or masked dots
    raw_pw = updates.get("app_password")
    if raw_pw is not None:
        cleaned_pw = str(raw_pw).strip()
        if cleaned_pw and not set(cleaned_pw) <= {"•", "*"}:
            # Strip spaces from Google 16-char App Passwords (e.g. "abcd efgh ijkl mnop")
            if provider == "gmail":
                cleaned_pw = cleaned_pw.replace(" ", "")
            current["app_password_enc"] = encrypt_secret(cleaned_pw)
            current["last_sync_error"] = None

    # Allow internal metadata updates
    for meta_k in ("last_uid", "last_sent_uid", "last_sync_at", "last_sync_error", "detected_sent_folder"):
        if meta_k in updates:
            current[meta_k] = updates[meta_k]

    db.execute(
        sqlt("UPDATE saas_app.organizations SET email_inbox_config = CAST(:cfg AS jsonb) WHERE id = :oid"),
        {"cfg": json.dumps(current), "oid": str(org_id)},
    )
    db.commit()
    return read_org_inbox_config(db, org_id, mask_secrets=True)


def _decode_mime_header(raw_val: Optional[str]) -> str:
    if not raw_val:
        return ""
    try:
        return str(make_header(decode_header(raw_val))).strip()
    except Exception:
        return str(raw_val).strip()


def _normalize_subject(subj: str) -> str:
    s = (subj or "").strip().lower()
    s = re.sub(r"^(re|fw|fwd|tr|antw|aw|rv)\s*:\s*", "", s, flags=re.I)
    s = re.sub(r"^(re|fw|fwd|tr|antw|aw|rv)\s*:\s*", "", s, flags=re.I)
    return re.sub(r"\s+", " ", s).strip()


def _strip_html(html_str: str) -> str:
    if not html_str:
        return ""
    txt = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html_str, flags=re.I | re.S)
    txt = re.sub(r"<br\s*/?>", "\n", txt, flags=re.I)
    txt = re.sub(r"</p>|</div>|</li>", "\n", txt, flags=re.I)
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = re.sub(r"[ \t]+", " ", txt)
    txt = re.sub(r"\n{3,}", "\n\n", txt)
    return txt.strip()


def _extract_email_parts(msg: email.message.Message) -> Tuple[str, str, List[Dict[str, Any]]]:
    body_text = ""
    body_html = ""
    attachments: List[Dict[str, Any]] = []

    if msg.is_multipart():
        for part in msg.walk():
            ctype = (part.get_content_type() or "").lower()
            disp = str(part.get("Content-Disposition") or "").lower()
            filename = _decode_mime_header(part.get_filename())
            if filename or "attachment" in disp:
                payload = part.get_payload(decode=True) or b""
                attachments.append(
                    {
                        "filename": filename or "attachment",
                        "content_type": ctype,
                        "size": len(payload),
                    }
                )
                continue
            if ctype == "text/plain" and not body_text:
                raw = part.get_payload(decode=True) or b""
                charset = part.get_content_charset() or "utf-8"
                body_text = raw.decode(charset, errors="replace")
            elif ctype == "text/html" and not body_html:
                raw = part.get_payload(decode=True) or b""
                charset = part.get_content_charset() or "utf-8"
                body_html = raw.decode(charset, errors="replace")
    else:
        ctype = (msg.get_content_type() or "text/plain").lower()
        raw = msg.get_payload(decode=True) or b""
        charset = msg.get_content_charset() or "utf-8"
        decoded = raw.decode(charset, errors="replace")
        if ctype == "text/html":
            body_html = decoded
        else:
            body_text = decoded

    if not body_text and body_html:
        body_text = _strip_html(body_html)

    return body_text.strip()[:40000], body_html.strip()[:120000], attachments


def classify_quote_email(
    subject: str,
    body_text: str,
    from_email: str,
    own_email: str = "",
    attachments: Optional[List[Dict[str, Any]]] = None,
    extra_keywords: str = "",
) -> Tuple[bool, str]:
    """
    Classify whether an inbound email is likely a client quote request (FR/NL/EN/RO).
    Returns (is_quote_request, reason).
    """
    sender = (from_email or "").strip().lower()
    own = (own_email or "").strip().lower()

    if own and sender == own:
        return False, "own_email"

    for pat in NOISE_SENDER_PATTERNS:
        if pat in sender:
            return False, f"automated:{pat}"

    haystack = f"{subject or ''}\n{(body_text or '')[:3500]}".lower()

    # Check custom user keywords first
    if extra_keywords:
        for kw in [k.strip().lower() for k in extra_keywords.split(",") if k.strip()]:
            if kw in haystack:
                return True, f"custom:{kw}"

    # Strong screeds / quote keywords
    strong_hits = [kw for kw in QUOTE_STRONG_KEYWORDS if kw in haystack]
    if strong_hits:
        return True, f"keyword:{strong_hits[0]}"

    # Combination of 2+ secondary keywords (e.g. m² + chantier, prix + surface)
    sec_hits = [kw for kw in QUOTE_SECONDARY_KEYWORDS if kw in haystack]
    if len(sec_hits) >= 2:
        return True, f"combo:{sec_hits[0]}+{sec_hits[1]}"

    # Plan/PDF attachment with at least 1 secondary keyword
    has_doc_att = any(
        (a.get("filename") or "").lower().endswith((".pdf", ".dwg", ".jpg", ".jpeg", ".png"))
        for a in (attachments or [])
    )
    if has_doc_att and sec_hits:
        return True, f"attachment+{sec_hits[0]}"

    return False, "general"


def _detect_sent_folder(imap_conn: imaplib.IMAP4_SSL) -> Optional[str]:
    """Auto-detect the Sent folder name across Gmail, Outlook, and standard IMAP servers."""
    try:
        status, folders = imap_conn.list()
        if status != "OK" or not folders:
            return None
        decoded: List[Tuple[str, str]] = []
        for raw_line in folders:
            line = raw_line.decode("utf-8", errors="replace") if isinstance(raw_line, bytes) else str(raw_line)
            # Extract attributes and mailbox name
            m = re.match(r'\((?P<attrs>[^)]*)\)\s+"[^"]*"\s+(?P<name>.+)$', line)
            if not m:
                continue
            attrs = m.group("attrs").lower()
            name = m.group("name").strip().strip('"')
            decoded.append((attrs, name))
            if "\\sent" in attrs:
                return name
        for candidate in ("[Gmail]/Sent Mail", "[Google Mail]/Sent Mail", "Sent", "Sent Items", "INBOX.Sent", "Envoyés", "Verzonden"):
            for _, name in decoded:
                if name.lower() == candidate.lower():
                    return name
    except Exception:
        pass
    return None


def test_imap_smtp_connection(cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Live test of IMAP (read-only) + SMTP login. Returns diagnostic dict."""
    email_addr = str(cfg.get("email_address") or "").strip()
    imap_host = str(cfg.get("imap_host") or "").strip()
    imap_port = int(cfg.get("imap_port") or 993)
    smtp_host = str(cfg.get("smtp_host") or "").strip()
    smtp_port = int(cfg.get("smtp_port") or 465)
    password = decrypt_secret(cfg.get("app_password_enc") or "")

    if not email_addr or not imap_host or not password:
        return {
            "ok": False,
            "imap_ok": False,
            "smtp_ok": False,
            "message": "Veuillez renseigner l'adresse e-mail, le serveur IMAP et le mot de passe d'application.",
        }

    imap_ok = False
    smtp_ok = False
    sent_folder = None
    inbox_count = 0
    errors: List[str] = []

    try:
        with imaplib.IMAP4_SSL(imap_host, imap_port, timeout=15) as conn:
            conn.login(email_addr, password)
            typ, data = conn.select("INBOX", readonly=True)
            if typ == "OK" and data and data[0]:
                inbox_count = int(data[0].decode("ascii", errors="ignore") or 0)
            sent_folder = _detect_sent_folder(conn)
            imap_ok = True
    except Exception as exc:
        errors.append(f"IMAP: {exc}")

    if smtp_host:
        try:
            if smtp_port == 465:
                with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=15) as s:
                    s.login(email_addr, password)
                    smtp_ok = True
            else:
                with smtplib.SMTP(smtp_host, smtp_port, timeout=15) as s:
                    s.ehlo()
                    s.starttls()
                    s.login(email_addr, password)
                    smtp_ok = True
        except Exception as exc:
            errors.append(f"SMTP: {exc}")
    else:
        smtp_ok = True

    ok = imap_ok and smtp_ok
    if ok:
        sent_note = f" · Dossier Envoyés : {sent_folder}" if sent_folder else ""
        msg = f"Connexion réussie ({inbox_count} messages dans INBOX{sent_note})"
    else:
        msg = " | ".join(errors) or "Échec de connexion."

    return {
        "ok": ok,
        "imap_ok": imap_ok,
        "smtp_ok": smtp_ok,
        "inbox_count": inbox_count,
        "sent_folder": sent_folder,
        "message": msg,
    }


def _select_mailbox_readonly(conn: imaplib.IMAP4_SSL, mailbox: str) -> bool:
    quoted = f'"{mailbox}"' if " " in mailbox and not mailbox.startswith('"') else mailbox
    typ, _ = conn.select(quoted, readonly=True)
    return typ == "OK"


def sync_org_inbox(db, org_id: str, max_fetch: int = 60) -> Dict[str, Any]:
    """
    Incrementally sync inbound emails (READ-ONLY PEEK) and detect external replies from Sent folder.
    Safe to call from API or APScheduler; guarded by per-org mutex.
    """
    ensure_inbox_schema(db)
    lock = _get_org_sync_lock(str(org_id))
    if not lock.acquire(blocking=False):
        return {"skipped": True, "reason": "sync_in_progress", "synced_new": 0, "replies_detected": 0}

    try:
        cfg = read_org_inbox_config(db, org_id, mask_secrets=False)
        if not cfg.get("enabled"):
            return {"skipped": True, "reason": "disabled", "synced_new": 0, "replies_detected": 0}

        email_addr = str(cfg.get("email_address") or "").strip()
        imap_host = str(cfg.get("imap_host") or "").strip()
        imap_port = int(cfg.get("imap_port") or 993)
        password = decrypt_secret(cfg.get("app_password_enc") or "")
        if not email_addr or not imap_host or not password:
            return {"skipped": True, "reason": "incomplete_config", "synced_new": 0, "replies_detected": 0}

        last_uid = int(cfg.get("last_uid") or 0)
        last_sent_uid = int(cfg.get("last_sent_uid") or 0)
        sync_days = max(1, min(180, int(cfg.get("sync_days") or 30)))
        auto_classify = bool(cfg.get("auto_classify_quotes", True))
        extra_keywords = str(cfg.get("extra_keywords") or "")

        synced_new = 0
        replies_detected = 0
        new_last_uid = last_uid
        new_last_sent_uid = last_sent_uid
        sent_folder = cfg.get("detected_sent_folder")

        try:
            with imaplib.IMAP4_SSL(imap_host, imap_port, timeout=20) as conn:
                conn.login(email_addr, password)

                # ── 1. INBOX READ-ONLY SYNC (BODY.PEEK[] never changes Gmail/Outlook read flags!) ──
                if _select_mailbox_readonly(conn, "INBOX"):
                    if last_uid > 0:
                        typ, data = conn.uid("SEARCH", None, f"UID {last_uid + 1}:*")
                    else:
                        since_str = (datetime.now(timezone.utc) - timedelta(days=sync_days)).strftime("%d-%b-%Y")
                        typ, data = conn.uid("SEARCH", None, "SINCE", since_str)

                    uids: List[int] = []
                    if typ == "OK" and data and data[0]:
                        for token in data[0].split():
                            try:
                                u = int(token)
                                if u > last_uid:
                                    uids.append(u)
                            except ValueError:
                                pass

                    # Keep most recent `max_fetch` messages on initial sync
                    uids = sorted(uids)[-max_fetch:]
                    for uid in uids:
                        ftyp, fdata = conn.uid("FETCH", str(uid), "(BODY.PEEK[])")
                        if ftyp != "OK" or not fdata:
                            continue
                        raw_bytes = None
                        for item in fdata:
                            if isinstance(item, tuple) and len(item) >= 2 and isinstance(item[1], (bytes, bytearray)):
                                raw_bytes = item[1]
                                break
                        if not raw_bytes:
                            continue

                        msg = email.message_from_bytes(raw_bytes)
                        from_raw = _decode_mime_header(msg.get("From"))
                        from_name, from_email_addr = parseaddr(from_raw)
                        from_name = (from_name or from_email_addr or "").strip()
                        from_email_addr = (from_email_addr or "").strip().lower()
                        to_raw = _decode_mime_header(msg.get("To"))
                        _, to_email_addr = parseaddr(to_raw)
                        subject = _decode_mime_header(msg.get("Subject")) or "(Sans objet)"
                        msg_id = (msg.get("Message-ID") or "").strip()
                        in_reply_to = (msg.get("In-Reply-To") or "").strip()
                        thread_key = _normalize_subject(subject)

                        try:
                            dt = parsedate_to_datetime(msg.get("Date")) if msg.get("Date") else datetime.now(timezone.utc)
                            if dt.tzinfo is None:
                                dt = dt.replace(tzinfo=timezone.utc)
                        except Exception:
                            dt = datetime.now(timezone.utc)

                        body_text, body_html, attachments = _extract_email_parts(msg)
                        snippet = re.sub(r"\s+", " ", body_text).strip()[:240]

                        if auto_classify:
                            is_quote, reason = classify_quote_email(
                                subject, body_text, from_email_addr, email_addr, attachments, extra_keywords
                            )
                        else:
                            is_quote, reason = True, "all_enabled"

                        res = db.execute(
                            sqlt(
                                """
                                INSERT INTO saas_app.inbox_emails (
                                    id, organization_id, imap_uid, message_id, in_reply_to, thread_key,
                                    from_name, from_email, to_email, subject, snippet, body_text, body_html,
                                    received_at, attachments, is_quote_request, classification_reason, status
                                ) VALUES (
                                    :id, :org_id, :uid, :msg_id, :in_reply_to, :thread_key,
                                    :from_name, :from_email, :to_email, :subject, :snippet, :body_text, :body_html,
                                    :received_at, CAST(:attachments AS jsonb), :is_quote, :reason, 'unread'
                                )
                                ON CONFLICT (organization_id, imap_uid) DO NOTHING
                                """
                            ),
                            {
                                "id": str(uuid.uuid4()),
                                "org_id": str(org_id),
                                "uid": uid,
                                "msg_id": msg_id,
                                "in_reply_to": in_reply_to,
                                "thread_key": thread_key,
                                "from_name": from_name[:200],
                                "from_email": from_email_addr[:200],
                                "to_email": (to_email_addr or email_addr)[:200],
                                "subject": subject[:400],
                                "snippet": snippet,
                                "body_text": body_text,
                                "body_html": body_html,
                                "received_at": dt,
                                "attachments": json.dumps(attachments),
                                "is_quote": is_quote,
                                "reason": reason,
                            },
                        )
                        if res.rowcount and res.rowcount > 0:
                            synced_new += 1
                        if uid > new_last_uid:
                            new_last_uid = uid

                    db.commit()

                # ── 2. SENT FOLDER READ-ONLY CHECK (Detect replies sent via Gmail / iPhone / Outlook!) ──
                if not sent_folder:
                    sent_folder = _detect_sent_folder(conn)

                if sent_folder and _select_mailbox_readonly(conn, sent_folder):
                    if last_sent_uid > 0:
                        styp, sdata = conn.uid("SEARCH", None, f"UID {last_sent_uid + 1}:*")
                    else:
                        since_str = (datetime.now(timezone.utc) - timedelta(days=sync_days)).strftime("%d-%b-%Y")
                        styp, sdata = conn.uid("SEARCH", None, "SINCE", since_str)

                    suids: List[int] = []
                    if styp == "OK" and sdata and sdata[0]:
                        for token in sdata[0].split():
                            try:
                                u = int(token)
                                if u > last_sent_uid:
                                    suids.append(u)
                            except ValueError:
                                pass

                    suids = sorted(suids)[-80:]
                    for suid in suids:
                        ftyp, fdata = conn.uid(
                            "FETCH",
                            str(suid),
                            "(BODY.PEEK[HEADER.FIELDS (TO SUBJECT DATE IN-REPLY-TO REFERENCES)])",
                        )
                        if ftyp != "OK" or not fdata:
                            continue
                        raw_hdr = None
                        for item in fdata:
                            if isinstance(item, tuple) and len(item) >= 2 and isinstance(item[1], (bytes, bytearray)):
                                raw_hdr = item[1]
                                break
                        if not raw_hdr:
                            continue
                        hmsg = email.message_from_bytes(raw_hdr)
                        in_rep = (hmsg.get("In-Reply-To") or "").strip()
                        refs = (hmsg.get("References") or "").strip()
                        _, to_addr = parseaddr(_decode_mime_header(hmsg.get("To")))
                        to_addr = (to_addr or "").strip().lower()
                        subj_norm = _normalize_subject(_decode_mime_header(hmsg.get("Subject")))
                        try:
                            sdt = parsedate_to_datetime(hmsg.get("Date")) if hmsg.get("Date") else datetime.now(timezone.utc)
                            if sdt.tzinfo is None:
                                sdt = sdt.replace(tzinfo=timezone.utc)
                        except Exception:
                            sdt = datetime.now(timezone.utc)

                        matched_ids: List[str] = []
                        ref_tokens = [tok.strip() for tok in f"{in_rep} {refs}".split() if tok.strip().startswith("<")]
                        if ref_tokens:
                            rows = db.execute(
                                sqlt(
                                    "SELECT id FROM saas_app.inbox_emails "
                                    "WHERE organization_id = :oid AND status IN ('unread', 'read') "
                                    "AND message_id = ANY(:mids)"
                                ),
                                {"oid": str(org_id), "mids": ref_tokens},
                            ).fetchall()
                            matched_ids = [r.id for r in rows]

                        if not matched_ids and to_addr and subj_norm:
                            rows = db.execute(
                                sqlt(
                                    "SELECT id FROM saas_app.inbox_emails "
                                    "WHERE organization_id = :oid AND status IN ('unread', 'read') "
                                    "AND LOWER(from_email) = :to_addr AND thread_key = :tkey "
                                    "AND received_at <= :sdt"
                                ),
                                {"oid": str(org_id), "to_addr": to_addr, "tkey": subj_norm, "sdt": sdt},
                            ).fetchall()
                            matched_ids = [r.id for r in rows]

                        if matched_ids:
                            db.execute(
                                sqlt(
                                    "UPDATE saas_app.inbox_emails "
                                    "SET status = 'replied', replied_at = :sdt, "
                                    "replied_by_name = COALESCE(replied_by_name, 'Gmail / Externe'), "
                                    "reply_source = COALESCE(reply_source, 'external_sent'), "
                                    "updated_at = NOW() "
                                    "WHERE id = ANY(:ids)"
                                ),
                                {"sdt": sdt, "ids": matched_ids},
                            )
                            replies_detected += len(matched_ids)

                        if suid > new_last_sent_uid:
                            new_last_sent_uid = suid

                    db.commit()

            save_org_inbox_config(
                db,
                org_id,
                {
                    "last_uid": new_last_uid,
                    "last_sent_uid": new_last_sent_uid,
                    "last_sync_at": datetime.now(timezone.utc).isoformat(),
                    "last_sync_error": None,
                    "detected_sent_folder": sent_folder,
                },
            )
            return {
                "ok": True,
                "synced_new": synced_new,
                "replies_detected": replies_detected,
                "last_uid": new_last_uid,
            }
        except Exception as exc:
            try:
                db.rollback()
            except Exception:
                pass
            logger.error(f"sync_org_inbox error for org {org_id}: {exc}")
            save_org_inbox_config(
                db,
                org_id,
                {
                    "last_sync_at": datetime.now(timezone.utc).isoformat(),
                    "last_sync_error": str(exc)[:300],
                },
            )
            return {"ok": False, "error": str(exc), "synced_new": synced_new, "replies_detected": replies_detected}
    finally:
        lock.release()


def send_reply_via_org_smtp(
    db,
    org_id: str,
    inbox_email_row: Any,
    reply_body: str,
    admin_name: str,
    custom_subject: Optional[str] = None,
) -> Dict[str, Any]:
    """Send a threaded reply directly via the organization's configured SMTP server."""
    cfg = read_org_inbox_config(db, org_id, mask_secrets=False)
    email_addr = str(cfg.get("email_address") or "").strip()
    smtp_host = str(cfg.get("smtp_host") or "").strip()
    smtp_port = int(cfg.get("smtp_port") or 465)
    password = decrypt_secret(cfg.get("app_password_enc") or "")

    if not email_addr or not smtp_host or not password:
        raise ValueError("Configuration SMTP incomplète. Veuillez configurer votre boîte e-mail dans Paramètres.")

    to_email = str(inbox_email_row.from_email or "").strip()
    if not to_email or "@" not in to_email:
        raise ValueError("Adresse e-mail du destinataire invalide.")

    orig_subject = str(inbox_email_row.subject or "Votre demande de devis").strip()
    subject = (custom_subject or "").strip() or (
        orig_subject if orig_subject.lower().startswith("re:") else f"Re: {orig_subject}"
    )

    msg = EmailMessage()
    msg["From"] = email_addr
    msg["To"] = to_email
    msg["Subject"] = subject
    if inbox_email_row.message_id:
        msg["In-Reply-To"] = inbox_email_row.message_id
        msg["References"] = inbox_email_row.message_id
    msg.set_content(reply_body.strip())

    if smtp_port == 465:
        with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=15) as s:
            s.login(email_addr, password)
            s.send_message(msg)
    else:
        with smtplib.SMTP(smtp_host, smtp_port, timeout=15) as s:
            s.ehlo()
            s.starttls()
            s.login(email_addr, password)
            s.send_message(msg)

    now_utc = datetime.now(timezone.utc)
    preview = re.sub(r"\s+", " ", reply_body).strip()[:280]
    db.execute(
        sqlt(
            "UPDATE saas_app.inbox_emails "
            "SET status = CASE WHEN status = 'converted' THEN 'converted' ELSE 'replied' END, "
            "replied_at = :now, replied_by_name = :aname, reply_source = 'app', "
            "reply_preview = :prev, "
            "read_at = COALESCE(read_at, :now), read_by_name = COALESCE(read_by_name, :aname), "
            "updated_at = NOW() "
            "WHERE id = :eid AND organization_id = :oid"
        ),
        {
            "now": now_utc,
            "aname": admin_name or "Admin",
            "prev": preview,
            "eid": str(inbox_email_row.id),
            "oid": str(org_id),
        },
    )
    db.commit()
    return {"ok": True, "replied_at": now_utc.isoformat(), "to": to_email, "subject": subject}


def extract_phone_from_text(text_body: str) -> str:
    if not text_body:
        return ""
    m = re.search(r"(\+?\d[\d\s./-]{7,16}\d)", text_body)
    if not m:
        return ""
    cleaned = re.sub(r"[^\d+]", "", m.group(1))
    return cleaned if 8 <= len(cleaned) <= 16 else ""


def sync_all_enabled_inboxes() -> None:
    """APScheduler job: syncs only organizations with email_inbox_config.enabled == true."""
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        ensure_inbox_schema(db)
        rows = db.execute(
            sqlt(
                "SELECT id FROM saas_app.organizations "
                "WHERE COALESCE((email_inbox_config->>'enabled')::boolean, false) = true"
            )
        ).fetchall()
        for r in rows:
            try:
                sync_org_inbox(db, str(r.id), max_fetch=40)
            except Exception as exc:
                logger.warning(f"Background inbox sync failed for org {r.id}: {exc}")
    except Exception as exc:
        logger.warning(f"sync_all_enabled_inboxes error: {exc}")
    finally:
        db.close()
