"""
WhatsApp Voice & Text Quick-Quote Service (Davide Chape)
========================================================
Allows an authorized admin (e.g. Carabet Iulian while driving) to send a Romanian/FR/NL
voice note or text message on a dedicated WhatsApp group and go through a safe 3-step flow:

  Step 1: Voice / Text -> Transcribe & extract via Gemini Audio/Text (OpenAI fallback),
          match existing Client (for preferential pricing like Isoflex), geocode address,
          calculate exact price via pricing_engine.py, check planning workload on the
          requested date, save as pending proposal (ZERO rows created in work_orders yet!),
          and reply in Romanian with the full verification summary.
          (Follow-up voice/text corrections merge cleanly into the active pending proposal.)

  Step 2: Admin replies OK / ACCEPT / DA ->
          Creates the real WorkOrder (DEV2027-XXXX, status='draft', source='whatsapp_voice'),
          generates the official 1:1 PDF, and sends the PDF directly to the WhatsApp group
          for visual inspection + admin link.

  Step 3: Admin replies TRIMITE / TRIMITE WHATSAPP / TRIMITE EMAIL ->
          Sends the official PDF + public confirm link to the client on the chosen channel(s),
          marks WorkOrder as 'sent', and confirms delivery on the group.

Zero-loop safety:
  - webhooks.py already ignores from_me / fromMe messages.
  - Optional sender phone whitelist (voice_quote_allowed_phones).
  - Non-quote casual messages without an active draft are silently ignored.
"""
import asyncio
import base64
import difflib
import json
import logging
import os
import re
import secrets
import uuid
from datetime import datetime, date, timedelta
import contextvars
from typing import Optional, Dict, Any, List, Tuple

_ACTIVE_CHANNEL_TRANSPORT: contextvars.ContextVar[Optional[dict]] = contextvars.ContextVar(
    "active_voice_channel_transport", default=None
)


def _short_admin_wo_url(wo_id) -> str:
    s = str(wo_id or "").strip()
    if not s:
        return ""
    sc = s.split("-")[0] if "-" in s else s[:8]
    if len(sc) >= 6:
        return f"https://davidechape.pontaj.app/w/{sc}"
    return f"https://davidechape.pontaj.app/admin/work-orders/{s}"

# Cost-smart Gemini routing: Flash-first (~10-15x cheaper & faster) for voice/text, Pro-first ONLY for complex images/PDFs
PREFERRED_GEMINI_MODELS_FAST: Tuple[str, ...] = (
    "gemini-2.5-flash",
    "gemini-3-flash-preview",
    "gemini-3.8-flash",
    "gemini-2.5-pro",
    "gemini-3.1-pro-preview",
    "gemini-3.1-pro",
)
PREFERRED_GEMINI_MODELS_VISION: Tuple[str, ...] = (
    "gemini-3.1-pro-preview",
    "gemini-3.1-pro",
    "gemini-2.5-pro",
    "gemini-2.5-flash",
    "gemini-3-flash-preview",
)
PREFERRED_GEMINI_MODELS: Tuple[str, ...] = PREFERRED_GEMINI_MODELS_FAST
_GEMINI_MODEL_CACHE: Dict[str, Any] = {"ts": 0.0, "avail": [], "models": [], "last_used": None}


def get_preferred_gemini_models(gemini_key: str, prefer_pro: bool = False) -> List[str]:
    """
    Returns ordered Gemini models enabled on `gemini_key` (cached 15 min).
    Uses Flash-first (`gemini-2.5-flash`) for normal voice/text (85-90% cost reduction),
    and Pro-first ONLY when `prefer_pro=True` (complex floor plans / PDFs / screenshots).
    """
    import time as _t
    now = _t.time()
    avail_list = _GEMINI_MODEL_CACHE.get("avail") or []
    if not avail_list or (now - _GEMINI_MODEL_CACHE["ts"]) >= 900:
        avail_set = set()
        if gemini_key:
            try:
                r = httpx.get(
                    f"https://generativelanguage.googleapis.com/v1beta/models?key={gemini_key}&pageSize=100",
                    timeout=8.0,
                )
                if r.status_code == 200:
                    for m in (r.json().get("models") or []):
                        name = str(m.get("name") or "").replace("models/", "").strip()
                        methods = m.get("supportedGenerationMethods") or []
                        if "generateContent" in methods and name:
                            avail_set.add(name)
            except Exception as e:
                logger.debug(f"[VoiceQuote] Gemini model probe skipped: {e}")
        avail_list = sorted(avail_set)
        _GEMINI_MODEL_CACHE["ts"] = now
        _GEMINI_MODEL_CACHE["avail"] = avail_list

    preferred = PREFERRED_GEMINI_MODELS_VISION if prefer_pro else PREFERRED_GEMINI_MODELS_FAST
    if avail_list:
        avail_set = set(avail_list)
        discovered = [pm for pm in preferred if pm in avail_set]
        if discovered:
            _GEMINI_MODEL_CACHE["models"] = discovered
            return list(discovered)
    return list(preferred)


def get_active_ai_model_info() -> dict:
    """Returns verified active AI model metadata for the Admin Assistant UI."""
    gemini_key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    chain = get_preferred_gemini_models(gemini_key, prefer_pro=False) if gemini_key else []
    active = _GEMINI_MODEL_CACHE.get("last_used") or (chain[0] if chain else "gemini-2.5-flash")
    pretty = (
        active.replace("-preview", "")
        .replace("gemini-", "Gemini ")
        .replace("-", " ")
        .title()
        .replace("Pro", "Pro")
        .replace("Flash", "Flash")
    )
    return {
        "active_model": active,
        "active_model_label": pretty,
        "available_models": chain[:5],
        "provider": "Google Gemini" if gemini_key else ("OpenAI" if os.getenv("OPENAI_API_KEY") else "Unconfigured"),
    }

import httpx
from sqlalchemy import func, text as sqlt
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.models import Client, WorkOrder, PricingSetting, LogisticBase, Team
from app.timezone import get_local_today

logger = logging.getLogger(__name__)


# ─── Additive DB bootstrap for voice_quote_drafts (Lock-Free Once-Per-Process) ───
_VOICE_QUOTE_SCHEMA_ENSURED = False


def ensure_voice_quote_schema(db: Session) -> None:
    """
    Idempotently ensures voice_quote_drafts table & org columns exist.
    CRITICAL: Checks `information_schema` with a lock-free SELECT first and caches per process so
    we NEVER run `ALTER TABLE saas_app.organizations` (which takes an ACCESS EXCLUSIVE table lock!)
    on live webhook traffic.
    """
    global _VOICE_QUOTE_SCHEMA_ENSURED
    if _VOICE_QUOTE_SCHEMA_ENSURED:
        return
    try:
        needed_cols = {
            "voice_quote_group_id",
            "voice_quote_allowed_phones",
            "voice_quote_enabled",
            "telegram_assistant_enabled",
            "telegram_assistant_bot_token",
            "telegram_assistant_chat_ids",
        }
        existing_cols = {
            r[0]
            for r in db.execute(
                sqlt(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_schema = 'saas_app' AND table_name = 'organizations'"
                )
            ).fetchall()
        }
        has_drafts_tbl = bool(
            db.execute(
                sqlt(
                    "SELECT 1 FROM information_schema.tables "
                    "WHERE table_schema = 'saas_app' AND table_name = 'voice_quote_drafts'"
                )
            ).fetchone()
        )
        if needed_cols.issubset(existing_cols) and has_drafts_tbl:
            _VOICE_QUOTE_SCHEMA_ENSURED = True
            return

        if "voice_quote_group_id" not in existing_cols:
            db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS voice_quote_group_id VARCHAR(120)"))
        if "voice_quote_allowed_phones" not in existing_cols:
            db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS voice_quote_allowed_phones TEXT"))
        if "voice_quote_enabled" not in existing_cols:
            db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS voice_quote_enabled BOOLEAN DEFAULT TRUE"))
        if "telegram_assistant_enabled" not in existing_cols:
            db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS telegram_assistant_enabled BOOLEAN DEFAULT FALSE"))
        if "telegram_assistant_bot_token" not in existing_cols:
            db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS telegram_assistant_bot_token TEXT"))
        if "telegram_assistant_chat_ids" not in existing_cols:
            db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS telegram_assistant_chat_ids TEXT"))
        if not has_drafts_tbl:
            db.execute(sqlt("""
                CREATE TABLE IF NOT EXISTS saas_app.voice_quote_drafts (
                    id VARCHAR(36) PRIMARY KEY,
                    organization_id VARCHAR(36) NOT NULL,
                    group_id VARCHAR(120) NOT NULL,
                    sender_phone VARCHAR(60),
                    sender_name VARCHAR(160),
                    status VARCHAR(30) NOT NULL DEFAULT 'pending_confirm',
                    extracted_data JSONB NOT NULL DEFAULT '{}'::jsonb,
                    work_order_id VARCHAR(36),
                    created_at TIMESTAMP DEFAULT NOW(),
                    updated_at TIMESTAMP DEFAULT NOW()
                )
            """))
            db.execute(sqlt("CREATE INDEX IF NOT EXISTS ix_vqd_group_status ON saas_app.voice_quote_drafts (group_id, status)"))
        db.commit()
        _VOICE_QUOTE_SCHEMA_ENSURED = True
    except Exception as e:
        try:
            db.rollback()
        except Exception:
            pass
        logger.debug(f"[VoiceQuote] ensure_voice_quote_schema note: {e}")


# ─── Channel-Aware Group Reply Helpers (WhatsApp UltraMsg default + Telegram transport hook) ──
def send_whatsapp_group_text(group_id: str, body: str) -> bool:
    tr = _ACTIVE_CHANNEL_TRANSPORT.get()
    if tr and callable(tr.get("send_text")):
        return bool(tr["send_text"](group_id, body))
    inst = (os.getenv("ULTRAMSG_INSTANCE_ID") or "").strip()
    tok = (os.getenv("ULTRAMSG_API_TOKEN") or "").strip()
    if not inst or not tok or not group_id:
        return False
    try:
        r = httpx.post(
            f"https://api.ultramsg.com/{inst}/messages/chat",
            data={"token": tok, "to": group_id, "body": body},
            timeout=12.0,
        )
        return r.status_code == 200
    except Exception as e:
        logger.error(f"[VoiceQuote] Failed sending WhatsApp group text: {e}")
        return False


def send_whatsapp_group_image(
    group_id: str,
    img_bytes: bytes,
    mime_type: str,
    filename: str,
    caption: str,
) -> bool:
    """Sends a generated/branded image through the active channel (Web Assistant, Telegram sendPhoto, or WhatsApp UltraMsg)."""
    tr = _ACTIVE_CHANNEL_TRANSPORT.get()
    if tr and callable(tr.get("send_image")):
        return bool(tr["send_image"](group_id, img_bytes, mime_type, filename, caption))
    inst = (os.getenv("ULTRAMSG_INSTANCE_ID") or "").strip()
    tok = (os.getenv("ULTRAMSG_API_TOKEN") or "").strip()
    if not inst or not tok or not group_id or not img_bytes:
        return False
    try:
        img_value = None
        try:
            from app.storage import upload_file
            img_value = upload_file(img_bytes, f"assistant_images/{uuid.uuid4().hex}_{filename}", mime_type or "image/jpeg")
        except Exception:
            img_value = base64.b64encode(img_bytes).decode("utf-8")
        r = httpx.post(
            f"https://api.ultramsg.com/{inst}/messages/image",
            data={"token": tok, "to": group_id, "image": img_value, "caption": caption[:1000]},
            timeout=30.0,
        )
        return r.status_code == 200
    except Exception as e:
        logger.error(f"[VoiceQuote] Failed sending WhatsApp group image: {e}")
        return False


def generate_branded_image_with_gemini(
    db: Session,
    org_id: str,
    image_prompt: str,
    include_org_logo: bool = True,
) -> Tuple[Optional[bytes], str, Optional[str]]:
    """
    Generates a studio-quality image via Gemini 3 Pro Image (`gemini-3-pro-image` / `gemini-3.1-flash-image-preview`),
    automatically loading and rasterizing the active tenant's real logo (including `.svg` via PyMuPDF) so generated
    greetings, holiday cards, and marketing visuals feature the authentic company brand.
    Returns `(image_bytes, mime_type, model_used)`.
    """
    gemini_key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    if not gemini_key or not (image_prompt or "").strip():
        return None, "image/jpeg", None

    org_name = ""
    org_logo_url = ""
    org_color = ""
    try:
        row = db.execute(
            sqlt("SELECT name, logo_url, primary_color FROM saas_app.organizations WHERE id = :oid"),
            {"oid": org_id},
        ).fetchone()
        if row:
            org_name = str(row.name or "").strip()
            org_logo_url = str(row.logo_url or "").strip()
            org_color = str(row.primary_color or "").strip()
    except Exception:
        pass

    logo_png_bytes: Optional[bytes] = None
    logo_mime = "image/png"
    if include_org_logo and org_logo_url:
        try:
            r_logo = httpx.get(org_logo_url, timeout=10.0, follow_redirects=True)
            if r_logo.status_code == 200 and r_logo.content:
                ct_l = (r_logo.headers.get("content-type") or "").lower()
                is_svg = org_logo_url.lower().endswith(".svg") or "svg" in ct_l or b"<svg" in r_logo.content[:400].lower()
                if is_svg:
                    import fitz
                    doc_svg = fitz.open(stream=r_logo.content, filetype="svg")
                    pix = doc_svg[0].get_pixmap(dpi=240, alpha=True)
                    logo_png_bytes = pix.tobytes("png")
                    logo_mime = "image/png"
                else:
                    logo_png_bytes = r_logo.content
                    logo_mime = "image/png" if "png" in ct_l else "image/jpeg"
        except Exception as le:
            logger.warning(f"[VoiceQuote] Could not fetch/rasterize org logo ({org_logo_url}): {le}")

    brand_hint = f"Company name: {org_name}." if org_name else ""
    color_hint = f"Brand accent color: {org_color}." if org_color else ""
    logo_instruction = (
        "IMPORTANT: Place the exact attached company logo prominently, cleanly, and accurately without misspelling or distorting its letters or mark. "
        if logo_png_bytes
        else ""
    )
    full_prompt = (
        f"Create a high-resolution, studio-grade luxury graphic design visual. {brand_hint} {color_hint} "
        f"{logo_instruction}"
        f"Ensure any text in the image has crisp, flawless typography with zero spelling mistakes. "
        f"Request: {image_prompt.strip()}"
    )

    parts: List[dict] = [{"text": full_prompt}]
    if logo_png_bytes:
        parts.append({
            "inline_data": {
                "mime_type": logo_mime,
                "data": base64.b64encode(logo_png_bytes).decode("utf-8"),
            }
        })

    for img_model in ("gemini-3-pro-image", "gemini-3.1-flash-image-preview", "gemini-3-pro-image-preview"):
        try:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{img_model}:generateContent?key={gemini_key}"
            resp = httpx.post(
                url,
                json={
                    "contents": [{"parts": parts}],
                    "generationConfig": {"responseModalities": ["IMAGE", "TEXT"]},
                },
                timeout=55.0,
            )
            if resp.status_code != 200:
                logger.warning(f"[VoiceQuote] Image gen {img_model} HTTP {resp.status_code}: {resp.text[:160]}")
                continue
            cands = resp.json().get("candidates") or []
            c_parts = ((cands[0].get("content") or {}).get("parts") or []) if cands else []
            for p in c_parts:
                inl = p.get("inlineData") or p.get("inline_data")
                if isinstance(inl, dict) and inl.get("data"):
                    raw_img = base64.b64decode(inl["data"])
                    mt = str(inl.get("mimeType") or inl.get("mime_type") or "image/jpeg")
                    if len(raw_img) > 1000:
                        return raw_img, mt, img_model
        except Exception as ie:
            logger.warning(f"[VoiceQuote] Image gen {img_model} failed: {ie}")
    return None, "image/jpeg", None


def send_whatsapp_group_document(group_id: str, pdf_path: str, filename: str, caption: str) -> bool:
    tr = _ACTIVE_CHANNEL_TRANSPORT.get()
    if tr and callable(tr.get("send_document")):
        return bool(tr["send_document"](group_id, pdf_path, filename, caption))
    inst = (os.getenv("ULTRAMSG_INSTANCE_ID") or "").strip()
    tok = (os.getenv("ULTRAMSG_API_TOKEN") or "").strip()
    if not inst or not tok or not group_id or not pdf_path or not os.path.exists(pdf_path):
        return False
    try:
        # Upload PDF to Supabase Storage public HTTPS URL (proven UltraMsg format used in whatsapp_service.py)
        doc_value = None
        try:
            from app.storage import upload_file
            storage_name = os.path.basename(pdf_path)
            with open(pdf_path, "rb") as f:
                pdf_bytes = f.read()
            doc_value = upload_file(pdf_bytes, f"pdfs/{storage_name}", "application/pdf")
        except Exception as up_err:
            logger.warning(f"[VoiceQuote] Supabase PDF upload fallback ({up_err}), trying base64")
            with open(pdf_path, "rb") as f:
                doc_value = base64.b64encode(f.read()).decode("utf-8")

        r = httpx.post(
            f"https://api.ultramsg.com/{inst}/messages/document",
            data={
                "token": tok,
                "to": group_id,
                "filename": filename,
                "document": doc_value,
                "caption": caption,
            },
            timeout=30.0,
        )
        if r.status_code >= 400:
            logger.error(f"[VoiceQuote] UltraMsg document HTTP {r.status_code}: {r.text[:300]}")
            return False
        try:
            rj = r.json()
            if isinstance(rj, dict) and rj.get("error"):
                logger.error(f"[VoiceQuote] UltraMsg document error: {rj}")
                return False
        except Exception:
            pass
        return True
    except Exception as e:
        logger.error(f"[VoiceQuote] Failed sending WhatsApp group document: {e}")
        return False


def send_whatsapp_group_vcard(
    group_id: str,
    full_name: str,
    phone: str,
    email: Optional[str] = None,
    address: Optional[str] = None,
) -> bool:
    """Sends a 1-tap Contact Card (vCard 3.0) to the WhatsApp group (or native Telegram sendContact) so Iulian can save a new client straight to phone Contacts."""
    tr = _ACTIVE_CHANNEL_TRANSPORT.get()
    if tr and callable(tr.get("send_vcard")):
        return bool(tr["send_vcard"](group_id, full_name, phone, email, address))
    inst = (os.getenv("ULTRAMSG_INSTANCE_ID") or "").strip()
    tok = (os.getenv("ULTRAMSG_API_TOKEN") or "").strip()
    clean_name = (full_name or "").strip()
    raw_phone = (phone or "").strip()
    if not inst or not tok or not group_id or not clean_name or not raw_phone:
        return False
    digits = re.sub(r"\D", "", raw_phone)
    if digits.startswith("00"):
        digits = digits[2:]
    elif digits.startswith("0") and len(digits) in (9, 10):
        digits = "32" + digits[1:]
    if len(digits) < 8:
        return False
    parts_n = clean_name.split(None, 1)
    first_n = parts_n[0] if parts_n else clean_name
    last_n = parts_n[1] if len(parts_n) > 1 else ""
    vcard_lines = [
        "BEGIN:VCARD",
        "VERSION:3.0",
        f"N:{last_n};{first_n};;;",
        f"FN:{clean_name}",
        f"TEL;TYPE=CELL;waid={digits}:+{digits}",
    ]
    if email and "@" in str(email):
        vcard_lines.append(f"EMAIL;TYPE=INTERNET:{str(email).strip()}")
    if address and str(address).strip():
        safe_adr = str(address).replace("\n", " ").replace(";", ",").strip()
        vcard_lines.append(f"ADR;TYPE=WORK:;;{safe_adr};;;;")
    vcard_lines.append("NOTE:Client Davide Chape")
    vcard_lines.append("END:VCARD")
    try:
        r = httpx.post(
            f"https://api.ultramsg.com/{inst}/messages/vcard",
            data={"token": tok, "to": group_id, "vcard": "\n".join(vcard_lines)},
            timeout=12.0,
        )
        return r.status_code == 200
    except Exception as e:
        logger.warning(f"[VoiceQuote] Failed sending WhatsApp group vCard: {e}")
        return False


def parse_incoming_vcard(body: str, raw_data: Optional[dict] = None) -> Optional[dict]:
    """Parses a WhatsApp shared Contact (vCard / multi_vcard) into {client_name, client_phone, client_email, site_address}."""
    candidates: List[str] = []
    if body and "BEGIN:VCARD" in str(body).upper():
        candidates.append(str(body))
    if isinstance(raw_data, dict):
        vc = raw_data.get("vcards") or raw_data.get("vcard")
        if isinstance(vc, list):
            candidates.extend([str(x) for x in vc if x])
        elif isinstance(vc, str) and vc.strip():
            candidates.append(vc)
    if not candidates:
        return None
    raw_vc = candidates[0]
    fn_m = re.search(r"^FN(?:;[^:]*)?:(.+)$", raw_vc, flags=re.IGNORECASE | re.MULTILINE)
    tel_m = re.search(r"^TEL(?:;[^:]*)?:(.+)$", raw_vc, flags=re.IGNORECASE | re.MULTILINE)
    em_m = re.search(r"^EMAIL(?:;[^:]*)?:(.+)$", raw_vc, flags=re.IGNORECASE | re.MULTILINE)
    adr_m = re.search(r"^ADR(?:;[^:]*)?:(.+)$", raw_vc, flags=re.IGNORECASE | re.MULTILINE)

    name = fn_m.group(1).strip() if fn_m else None
    phone = re.sub(r"[^\d+]", "", tel_m.group(1).strip()) if tel_m else None
    if phone and phone.startswith("00"):
        phone = "+" + phone[2:]
    email = em_m.group(1).strip() if em_m else None
    addr = None
    if adr_m:
        addr_parts = [p.strip() for p in adr_m.group(1).split(";") if p.strip()]
        if addr_parts:
            addr = ", ".join(addr_parts)
    if not name and not phone:
        return None
    return {
        "client_name": name,
        "client_phone": phone,
        "client_email": email,
        "site_address": addr,
    }


def _parse_phone_paste_shortcut(body: str, has_pending_draft: bool = False) -> Optional[dict]:
    """
    Fast zero-latency shortcut when admin copy-pastes a phone number straight from iPhone/Android Recent Calls
    (e.g. '+32 475 12 34 56', '0475/12.34.56', '0032 475 12 34 56', or 'Jean Dupont +32 475 12 34 56').
    """
    s = (body or "").strip()
    if not s or len(s) > 90 or "\n" in s:
        return None
    # Match a phone-like token with at least 8 digits
    m_ph = re.search(r"((?:\+|00)?\d[\d\s./()-]{7,18}\d)", s)
    if not m_ph:
        return None
    raw_ph = m_ph.group(1).strip()
    digits = re.sub(r"\D", "", raw_ph)
    if len(digits) < 8 or len(digits) > 15:
        return None
    # Reject dates/quote numbers like 11.01.2027 or DEV2027-0010
    if re.search(r"\bDEV\d", s, flags=re.IGNORECASE) or re.match(r"^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$", raw_ph):
        return None
    rem = (s[:m_ph.start()] + " " + s[m_ph.end():]).strip(" -:,;|")
    # Only trigger shortcut if the rest of the message is empty OR a short client name (<= 4 words, no digits/commands)
    if rem:
        if any(ch.isdigit() for ch in rem) or len(rem.split()) > 4:
            return None
        rem_low = _norm_cmd(rem)
        if any(w in rem_low.split() for w in ("chape", "sapa", "pur", "eps", "muta", "trimite", "planning", "deviz", "vremea", "maine", "badea", "petrea", "vasea", "vitiok")):
            return None
        rem = re.sub(r"^(?:client\s+nou|clent\s+nou|nouveau\s+client)\s+", "", rem, flags=re.IGNORECASE).strip()

    clean_ph = ("+" + digits[2:]) if digits.startswith("00") else (("+" + digits) if raw_ph.startswith("+") else digits)
    return {
        "intent": "edit_draft" if has_pending_draft else "create_quote",
        "is_quote_request": True,
        "is_new_quote": not has_pending_draft,
        "client_phone": clean_ph,
        "client_name": rem or None,
        "force_new_client": bool(re.search(r"\b(client\s+nou|clent\s+nou|nouveau\s+client)\b", _norm_cmd(body))),
        "transcript": s,
    }


# ─── Command Classifier ──────────────────────────────────────────────────────
def _norm_cmd(text: str) -> str:
    s = (text or "").strip().lower()
    for a, b in [("ă", "a"), ("â", "a"), ("î", "i"), ("ș", "s"), ("ş", "s"), ("ț", "t"), ("ţ", "t"), ("é", "e"), ("è", "e")]:
        s = s.replace(a, b)
    s = re.sub(r"[^\w\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def detect_command(body: str) -> Tuple[Optional[str], Optional[str]]:
    """
    Returns (command, optional_arg):
      ('cancel', None)
      ('accept', optional_team_hint)         # honors draft's entry_mode ('order' or 'quote')
      ('accept_order', optional_team_hint)   # forces direct Planning + Devize
      ('accept_quote', None)                 # forces Quote-only draft
      ('send_both' | 'send_whatsapp' | 'send_email', None)
      (None, None)
    Strict short-message matching so normal descriptions never trigger commands accidentally.
    """
    cmd = _norm_cmd(body)
    if not cmd or len(cmd) > 60:
        return None, None
    if cmd in ("anuleaza", "anulare", "renunta", "stop", "nu", "annuler", "cancel", "sterge"):
        return "cancel", None
    if cmd in ("deviz", "doar deviz", "numai deviz", "devis", "in asteptare", "asteptare", "deviz in asteptare", "devize in asteptare", "pune in asteptare", "pune in devize in asteptare", "lasa in asteptare"):
        return "accept_quote", None
    if cmd in ("ok", "accept", "da", "da ok", "creeaza", "creaza", "confirma", "confirm", "e ok", "bun", "perfect", "valider", "oui"):
        return "accept", None

    # Allow "ok badea", "ok 5", "ok echipa 5", "accept vitiok", "planifica", "planifica badea", "direct in planning", "comanda vasea"
    m_plan = re.match(r"^(?:planifica|programeaza|comanda|pune direct in planning|direct in planning|pune in planning|planning)(?:\s+(.+))?$", cmd)
    if m_plan:
        arg = (m_plan.group(1) or "").strip() or None
        if arg and len(arg.split()) <= 3:
            return "accept_order", arg
        if not arg:
            return "accept_order", None

    m_ok_team = re.match(r"^(?:ok|accept|da|confirma)\s+([a-z0-9\s]{1,24})$", cmd)
    if m_ok_team:
        arg = m_ok_team.group(1).strip()
        # Exclude phrases like "ok trimite" which are send commands
        if not re.search(r"\b(trimite|envoyer|send|grosime|email|muta|adresa)\b", arg) and len(arg.split()) <= 3:
            return "accept", arg

    if cmd in ("trimite", "trimite client", "trimite clientului", "trimite ambele", "trimite tot", "trimite deviz", "trimite devizul", "envoyer", "send"):
        return "send_both", None
    if re.search(r"\b(trimite|envoyer|send)\b", cmd):
        has_wa = bool(re.search(r"\b(wa|whatsapp|watsap|wapp|whatsap)\b", cmd))
        has_em = bool(re.search(r"\b(email|mail|e mail)\b", cmd))
        if has_wa and has_em:
            return "send_both", None
        if has_wa:
            return "send_whatsapp", None
        if has_em:
            return "send_email", None
    return None, None


_COMPANY_ACRONYMS = {"SRL", "BV", "BVBA", "NV", "SA", "SPRL", "SCS", "VZW", "ASBL", "GMBH", "PUR", "EPS"}


def _clean_typed_client_name(raw: str) -> str:
    """Normalizes obvious shift-key typos like 'Andrei CHiperi' -> 'Andrei Chiperi' while keeping acronyms like SRL/BV."""
    parts = []
    for tok in re.split(r"\s+", (raw or "").strip()):
        if not tok:
            continue
        up = tok.upper()
        if up in _COMPANY_ACRONYMS:
            parts.append(up)
        elif re.match(r"^[A-Z]{2}[a-zà-ÿ]", tok):
            # e.g. CHiperi -> Chiperi
            parts.append(tok[0].upper() + tok[1:].lower())
        elif tok.islower():
            parts.append(tok[0].upper() + tok[1:])
        else:
            parts.append(tok)
    return " ".join(parts).strip()


def _parse_client_header_shortcut(body: str, has_pending_draft: bool = False) -> Optional[dict]:
    """
    Fast deterministic parser when admin types ONLY a client header as text before/after a voice note,
    e.g. 'client nou Jean Dupont', 'client nou Andrei CHiperi 0475123456', 'client: Vasile Popescu'.
    Skips if the message also contains quote measurements (m², cm, șapă, pur, eps) so AI parses the full quote.
    """
    raw = (body or "").strip()
    if not raw or len(raw) > 140:
        return None
    low = _norm_cmd(raw)
    # Never hijack messages with surfaces/works/dates/planning queries — let AI parse those
    if re.search(r"\b(sapa|chape|pur|eps|izolat|isolat|m2|mp|cm|grosime|suprafat|planific|verific|ce avem|februari|ianuari|martie|aprilie|mai|iunie|iulie|august|septembr|octombr|noiembr|decembr|maine|luni|marti|miercuri|joi|vineri|echipa|badea|vitiok|vasea|petrea|adresa unde)\b", low):
        return None
    if re.search(r"\b\d{2,4}\s*(?:cu|x|×)\s*\d{1,2}\b", low):
        return None

    m = re.match(
        r"^(?:(?:client|clent)\s+nou|nouveau\s+client|new\s+client|(?:client|clent)\s*:?)\s+(.+)$",
        raw,
        flags=re.IGNORECASE,
    )
    if not m:
        return None

    force_new = bool(re.match(r"^(?:(?:client|clent)\s+nou|nouveau\s+client|new\s+client)\b", raw, flags=re.IGNORECASE))
    rest = m.group(1).strip(" ,:-;")

    # Extract optional email & phone typed on the same line
    email_found = None
    m_em = re.search(r"[\w.+-]+@[\w-]+\.[\w.-]+", rest)
    if m_em:
        email_found = m_em.group(0).strip()
        rest = (rest[:m_em.start()] + " " + rest[m_em.end():]).strip(" ,:-;")

    phone_found = None
    m_ph = re.search(r"(\+?\d[\d\s./-]{7,16}\d)", rest)
    if m_ph:
        phone_found = re.sub(r"[\s./-]", "", m_ph.group(1))
        rest = (rest[:m_ph.start()] + " " + rest[m_ph.end():]).strip(" ,:-;")

    clean_name = _clean_typed_client_name(rest)
    if not clean_name or len(clean_name) < 2:
        return None

    return {
        "intent": "edit_draft" if has_pending_draft else "create_quote",
        "is_quote_request": True,
        "is_new_quote": not has_pending_draft,
        "client_name": clean_name,
        "force_new_client": force_new,
        "client_phone": phone_found,
        "client_email": email_found,
        "surfaces": [],
        "isolations": [],
    }


def _try_fast_deterministic_intent(
    body: str,
    active: Optional[dict],
    chat_memory: Optional[dict],
    available_teams: Optional[List[str]] = None,
) -> Optional[dict]:
    """
    Zero-latency (0 ms, zero Gemini API call) deterministic router for quick buttons,
    explicit Team/Date work-order controls, and pending clarification replies.
    Never hijacks ambiguous sentences — falls back cleanly to Gemini.
    """
    raw = (body or "").strip()
    if not raw or len(raw) > 160:
        return None
    low = _norm_cmd(raw)
    today = get_local_today()

    def _mark_fast(res: dict) -> dict:
        tr_ctx = _ACTIVE_CHANNEL_TRANSPORT.get()
        if isinstance(tr_ctx, dict):
            tr_ctx["last_model"] = "instant"
        return res

    def _parse_dmy(d_s: str, m_s: str, y_s: Optional[str] = None) -> Optional[str]:
        try:
            dd = int(d_s)
            mm = int(m_s)
            yy = int(y_s) if y_s else today.year
            if yy < 100:
                yy += 2000
            return date(yy, mm, dd).isoformat()
        except Exception:
            return None

    def _norm_qno(q_raw: str) -> str:
        s = re.sub(r"\s+", "-", str(q_raw or "").strip().upper())
        return s

    # 1. Quick Team Assignment button: "Pune DEV2027-0006 la Echipa Badea"
    m_tm = re.match(
        r"^(?:pune|atribuie|schimba\s+echipa(?:\s+la)?|muta)\s+(dev\d{4}[-\s]\d{3,5}|\d{3,5})\s+(?:la\s+)?(?:echipa\s+)?(.+?)[.!?]*$",
        low,
    )
    if m_tm:
        qref = _norm_qno(m_tm.group(1))
        t_hint = m_tm.group(2).strip()
        # Exclude date-like tails (handled by #2 below)
        if not re.match(r"^(?:pe|la|data)\s+\d", t_hint) and not re.match(r"^\d{1,2}[./\-\s]+\d{1,2}", t_hint):
            return _mark_fast({
                "intent": "modify_existing_order",
                "quote_number": qref,
                "team_name": t_hint,
                "transcript": raw,
            })

    # 2. Quick Date Move button: "Mută DEV2027-0006 pe 05.01.2027"
    m_dt_mv = re.match(
        r"^(?:muta|reprogrameaza|schimba\s+data(?:\s+la)?|programeaza)\s+(dev\d{4}[-\s]\d{3,5}|\d{3,5})\s+(?:pe|la)(?:\s+data(?:\s+de)?)?\s+(\d{1,2})[./\-\s]+(\d{1,2})[./\-\s]+(\d{2,4})[.!?]*$",
        low,
    )
    if m_dt_mv:
        iso_d = _parse_dmy(m_dt_mv.group(2), m_dt_mv.group(3), m_dt_mv.group(4))
        if iso_d:
            return _mark_fast({
                "intent": "modify_existing_order",
                "quote_number": _norm_qno(m_dt_mv.group(1)),
                "approximate_date": iso_d,
                "transcript": raw,
            })

    # 2b. Quick Send-to-Client & Get-PDF buttons on an exact DEV number (0 ms, no Gemini!)
    m_snd = re.match(
        r"^trimite\s+(dev\d{4}[-\s]\d{3,5}|\d{3,5})\s+(?:clientului\s+)?pe\s+(whatsapp\s+(?:si|and|\+)\s+e?mail|e?mail\s+(?:si|and|\+)\s+whatsapp|ambele|whatsapp|e?mail)[.!?]*$",
        low,
    )
    if m_snd:
        qref_s = _norm_qno(m_snd.group(1))
        ch_tok = m_snd.group(2).strip()
        if ("whatsapp" in ch_tok and "mail" in ch_tok) or "ambele" in ch_tok:
            s_intent = "send_both"
        elif "whatsapp" in ch_tok:
            s_intent = "send_whatsapp"
        else:
            s_intent = "send_email"
        return _mark_fast({
            "intent": s_intent,
            "quote_number": qref_s,
            "transcript": raw,
        })

    m_pdf = re.match(
        r"^(?:trimite\s*mi|da\s*mi|arata\s*mi|genereaza)\s+pdf(?:\s*ul)?\s+(?:de\s+la\s+|lui\s+|pentru\s+)?(dev\d{4}[-\s]\d{3,5}|\d{3,5})[.!?]*$",
        low,
    )
    if m_pdf:
        return _mark_fast({
            "intent": "get_quote_pdf",
            "quote_number": _norm_qno(m_pdf.group(1)),
            "transcript": raw,
        })

    # 3. Pending modification clarification: admin answers just "Deviz 0006" / "0006" / "DEV2027-0006"
    pend_mod = (chat_memory or {}).get("pending_modify_intent")
    if isinstance(pend_mod, dict) and pend_mod:
        m_only_dev = re.match(r"^(?:deviz(?:ul)?|devis|nr\.?)?\s*#?(dev\d{4}[-\s]\d{3,5}|\d{1,5})[.!?]*$", low)
        if m_only_dev:
            merged_mod = dict(pend_mod)
            merged_mod["intent"] = "modify_existing_order"
            merged_mod["quote_number"] = _norm_qno(m_only_dev.group(1))
            merged_mod["transcript"] = raw
            return _mark_fast(merged_mod)

    # Never hijack active quote-confirmation flows with generic prompt matches
    if active and active.get("status") in ("pending_send", "pending_outreach", "pending_modify"):
        return None

    # 4. Daily Briefing quick prompts
    m_br_d = re.match(r"^briefing(?:\s+complet)?(?:\s+pentru)?\s+(\d{1,2})[./\-\s]+(\d{1,2})[./\-\s]+(\d{2,4})[.!?]*$", low)
    if m_br_d:
        iso_d = _parse_dmy(m_br_d.group(1), m_br_d.group(2), m_br_d.group(3))
        if iso_d:
            return _mark_fast({"intent": "daily_briefing", "check_date": iso_d, "transcript": raw})
    if re.match(r"^(?:briefing(?:\s+complet)?(?:\s+pentru)?\s+(?:azi|astazi)|briefing(?:\s+complet)?|rezumat(?:ul)?\s+zilei)[.!?]*$", low):
        return _mark_fast({"intent": "daily_briefing", "check_date": today.isoformat(), "transcript": raw})
    if re.match(r"^briefing(?:\s+complet)?(?:\s+pentru)?\s+maine[.!?]*$", low):
        return _mark_fast({"intent": "daily_briefing", "check_date": (today + timedelta(days=1)).isoformat(), "transcript": raw})

    # 5. Planning day quick prompts
    if re.match(r"^(?:ce\s+avem\s+(?:azi|astazi)(?:\s+in\s+planning)?|planning\s+(?:azi|astazi)|ce\s+lucrari\s+avem\s+(?:azi|astazi))[.!?]*$", low):
        return _mark_fast({"intent": "check_date", "check_date": today.isoformat(), "transcript": raw})
    if re.match(r"^(?:ce\s+avem\s+maine(?:\s+in\s+planning)?|planning\s+maine|ce\s+lucrari\s+avem\s+maine)[.!?]*$", low):
        return _mark_fast({"intent": "check_date", "check_date": (today + timedelta(days=1)).isoformat(), "transcript": raw})
    m_pl_d = re.match(r"^(?:ce\s+(?:avem|lucrari\s+avem)\s+pe(?:\s+data(?:\s+de)?)?|planning(?:\s+pe)?)\s+(\d{1,2})[./\-\s]+(\d{1,2})[./\-\s]+(\d{2,4})[.!?]*$", low)
    if m_pl_d:
        iso_d = _parse_dmy(m_pl_d.group(1), m_pl_d.group(2), m_pl_d.group(3))
        if iso_d:
            return _mark_fast({"intent": "check_date", "check_date": iso_d, "transcript": raw})

    # 6. Weekly planning quick prompts
    if re.match(r"^(?:ce\s+avem\s+saptamana\s+viitoare|saptamana\s+viitoare|planning\s+saptamana\s+viitoare)[.!?]*$", low):
        return _mark_fast({"intent": "check_week", "check_date": (today + timedelta(days=7)).isoformat(), "transcript": raw})
    if re.match(r"^(?:ce\s+avem\s+saptamana\s+(?:asta|aceasta)|cum\s+stam\s+saptamana\s+asta|saptamana\s+asta)[.!?]*$", low):
        return _mark_fast({"intent": "check_week", "check_date": today.isoformat(), "transcript": raw})

    # 7. Pending quotes
    if re.match(r"^(?:cate\s+devize\s+avem\s+in\s+asteptare|ce\s+devize\s+(?:avem\s+)?in\s+asteptare|devize\s+in\s+asteptare)[.!?]*$", low):
        return _mark_fast({"intent": "check_pending_quotes", "transcript": raw})

    # 8. Weather quick prompts
    if re.match(r"^(?:care\s+este\s+vremea\s+azi\s+si\s+maine(?:\s+in\s+belgia)?|meteo\s+belgia|vremea\s+azi\s+si\s+maine)[.!?]*$", low):
        return _mark_fast({"intent": "check_weather", "check_date": today.isoformat(), "weather_days": 2, "transcript": raw})
    m_wx_d = re.match(r"^(?:care\s+este\s+vremea(?:\s+pe\s+santiere)?\s+pe|meteo)\s+(\d{1,2})[./\-\s]+(\d{1,2})[./\-\s]+(\d{2,4})[.!?]*$", low)
    if m_wx_d:
        iso_d = _parse_dmy(m_wx_d.group(1), m_wx_d.group(2), m_wx_d.group(3))
        if iso_d:
            return _mark_fast({"intent": "check_weather", "check_date": iso_d, "weather_days": 1, "transcript": raw})

    # 9. Clients overview & Free teams & Optimize route
    if re.match(r"^(?:ce\s+clienti\s+noi\s+avem|clienti\s+noi|cati\s+clienti\s+avem)[.!?]*$", low):
        return _mark_fast({"intent": "check_client", "client_name": "clienti noi", "transcript": raw})
    if re.match(r"^cine\s+e(?:ste)?\s+liber\s+maine[.!?]*$", low):
        return _mark_fast({"intent": "check_free_teams", "check_date": (today + timedelta(days=1)).isoformat(), "transcript": raw})
    if re.match(r"^cine\s+e(?:ste)?\s+liber\s+(?:azi|astazi)[.!?]*$", low):
        return _mark_fast({"intent": "check_free_teams", "check_date": today.isoformat(), "transcript": raw})
    m_opt_d = re.match(r"^care\s+ar\s+fi\s+ordinea\s+optima\s+a\s+lucrarilor\s+pe\s+(\d{1,2})[./\-\s]+(\d{1,2})[./\-\s]+(\d{2,4})[.!?]*$", low)
    if m_opt_d:
        iso_d = _parse_dmy(m_opt_d.group(1), m_opt_d.group(2), m_opt_d.group(3))
        if iso_d:
            return _mark_fast({"intent": "optimize_day_route", "check_date": iso_d, "transcript": raw})

    return None


_RO_NUMBER_WORDS = {
    "unu": "1", "una": "1", "doi": "2", "doua": "2", "trei": "3", "patru": "4",
    "cinci": "5", "sase": "6", "sapte": "7", "opt": "8", "noua": "9", "zece": "10",
}


def _phonetic_key(s: str) -> str:
    s = _norm_cmd(s)
    s = s.replace("k", "c").replace("y", "i").replace("ia", "ea").replace("ea", "a")
    return re.sub(r"\s+", "", s)


def get_active_team_names(db: Session, org_id: str) -> List[str]:
    teams = db.query(Team).filter(Team.organization_id == org_id, Team.is_active == True).order_by(Team.name.asc()).all()
    return [t.name for t in teams if t.name]


def match_team_by_name(db: Session, org_id: str, team_hint: Optional[str]) -> Optional[Team]:
    """
    Matches a spoken/typed team name (e.g. 'Badea', 'Vitioc'->'Echipa Vitiok',
    'Vasia'->'Echipa Vasea', 'echipa 5'/'5'/'cinci'->'Echipa 5', 'Ionel'->'Grue Ionel')
    to an active Team.
    """
    raw_hint = _norm_cmd(team_hint or "")
    if not raw_hint:
        return None
    # Strip Romanian prepositions / prefixes that often stick to voice extraction ("la Badea", "cu Vitiok", "echipa 5")
    hint = re.sub(r"^(?:la|cu|pe|pentru|echipa|camionul|camion|grue)\s+", "", raw_hint).strip()
    hint = re.sub(r"^(?:echipa|camionul|camion|grue)\s+", "", hint).strip()
    if hint in _RO_NUMBER_WORDS:
        hint = _RO_NUMBER_WORDS[hint]
    if not hint or (len(hint) < 2 and not hint.isdigit()):
        return None

    teams = db.query(Team).filter(Team.organization_id == org_id, Team.is_active == True).all()
    if not teams:
        return None

    # Pass 1: exact match on full name or stripped core name (handles "5" -> "Echipa 5" cleanly)
    for tm in teams:
        tn = _norm_cmd(tm.name or "")
        tn_short = re.sub(r"^(?:echipa|grue)\s+", "", tn).strip()
        if raw_hint == tn or hint == tn or hint == tn_short:
            return tm

    if len(hint) < 3:
        return None

    # Pass 2: substring match on core name (only for >= 3 chars so "5" won't match random strings)
    for tm in teams:
        tn = _norm_cmd(tm.name or "")
        tn_short = re.sub(r"^(?:echipa|grue)\s+", "", tn).strip()
        if len(tn_short) >= 3 and (hint in tn_short or tn_short in hint):
            return tm

    # Pass 3: phonetic & fuzzy match (handles Vitioc->Vitiok, Vasia->Vasea, Petre->Petrea, Badia->Badea)
    p_hint = _phonetic_key(hint)
    best_tm = None
    best_score = 0.0
    for tm in teams:
        tn = _norm_cmd(tm.name or "")
        tn_short = re.sub(r"^(?:echipa|grue)\s+", "", tn).strip()
        if len(tn_short) < 3:
            continue
        score = max(
            difflib.SequenceMatcher(None, hint, tn_short).ratio(),
            difflib.SequenceMatcher(None, p_hint, _phonetic_key(tn_short)).ratio(),
        )
        if score > best_score:
            best_score = score
            best_tm = tm
    if best_tm and best_score >= 0.72:
        return best_tm
    return None


def is_sender_allowed(sender_phone: str, allowed_raw: str) -> bool:
    """Checks sender phone against comma/newline separated whitelist (suffix match on last 8 digits)."""
    clean_allowed = (allowed_raw or "").strip()
    if not clean_allowed:
        return True
    s_digits = re.sub(r"\D", "", str(sender_phone or ""))
    if len(s_digits) < 6:
        return False
    tokens = [re.sub(r"\D", "", t) for t in re.split(r"[,;\n]+", clean_allowed) if t.strip()]
    tokens = [t for t in tokens if len(t) >= 6]
    if not tokens:
        return True
    for tok in tokens:
        tail = tok[-8:] if len(tok) >= 8 else tok
        if s_digits.endswith(tail):
            return True
    return False


# ─── Date Planning Load Checker ──────────────────────────────────────────────
def get_date_planning_summary(db: Session, org_id: str, target_date_str: Optional[str]) -> Optional[dict]:
    """
    Checks how many active jobs are ALREADY scheduled on `target_date_str` (YYYY-MM-DD),
    along with total m², estimated sand tons, and teams booked.
    """
    if not target_date_str or not re.match(r"^\d{4}-\d{2}-\d{2}$", str(target_date_str)):
        return None
    try:
        target_d = date.fromisoformat(str(target_date_str))
    except ValueError:
        return None

    orders = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.start_date == target_d,
        WorkOrder.status.notin_(["cancelled", "deleted"]),
    ).order_by(WorkOrder.start_time.asc().nullslast(), WorkOrder.created_at.asc()).all()

    team_ids = list({w.assigned_team_id for w in orders if w.assigned_team_id})
    teams_map = {}
    team_cap_map = {}
    if team_ids:
        from app.services.site_logistics_service import resolve_team_vehicle, DEFAULT_TRUCK_SAND_CAPACITY_TONS
        t_objs = db.query(Team).filter(Team.id.in_(team_ids)).all()
        for t in t_objs:
            teams_map[t.id] = t.name
            veh = resolve_team_vehicle(db, t)
            cap = float(veh.sand_capacity_tons) if (veh and getattr(veh, "sand_capacity_tons", None) and float(veh.sand_capacity_tons) > 0) else DEFAULT_TRUCK_SAND_CAPACITY_TONS
            team_cap_map[t.id] = cap

    total_m2 = 0.0
    total_sand_kg = 0.0
    booked_teams = []
    team_sand_tons: Dict[str, float] = {}
    jobs_detail = []

    for w in orders:
        tname = teams_map.get(w.assigned_team_id)
        short_t = re.sub(r"^echip[aă]\s*", "", tname, flags=re.IGNORECASE).strip() if tname else None
        if short_t and short_t not in booked_teams:
            booked_teams.append(short_t)

        vols = w.volumes if isinstance(w.volumes, list) else []
        wo_m2 = 0.0
        wo_sand = 0.0
        parts_desc = []
        for v in vols:
            if not isinstance(v, dict):
                continue
            q = float(v.get("quantity") or 0)
            th = float(v.get("thickness") or 6)
            lbl = str(v.get("label") or "").strip()
            lbl_l = lbl.lower()
            if q > 0:
                wo_m2 += q
                if "pur" in lbl_l:
                    parts_desc.append(f"PUR {q:g} m² × {th:g} cm")
                elif "eps" in lbl_l:
                    parts_desc.append(f"EPS {q:g} m² × {th:g} cm")
                else:
                    wo_sand += q * th * 16.0
                    parts_desc.append(f"Chape {q:g} m² × {th:g} cm")
        if wo_m2 <= 0 and w.actual_surface_m2:
            wo_m2 = float(w.actual_surface_m2)
            th_f = float(w.actual_thickness_cm or 6)
            wo_sand = wo_m2 * th_f * 16.0
            parts_desc.append(f"Chape {wo_m2:g} m² × {th_f:g} cm")

        eff_sand_kg = float(w.route_sand_kg or 0) if w.route_sand_kg else wo_sand
        eff_sand_t = round(eff_sand_kg / 1000.0, 1)
        total_m2 += wo_m2
        total_sand_kg += eff_sand_kg

        if w.assigned_team_id and eff_sand_t > 0 and not re.search(r"grue", str(tname or ""), re.IGNORECASE):
            team_sand_tons[w.assigned_team_id] = round(team_sand_tons.get(w.assigned_team_id, 0.0) + eff_sand_t, 1)

        addr_short = re.sub(r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(w.site_address or ""), flags=re.IGNORECASE).strip()
        jobs_detail.append({
            "id": w.id,
            "quote_number": w.quote_number,
            "client_name": (w.client_name if w.client_name and w.client_name != "None" else (w.title or "Client")),
            "address": addr_short or "—",
            "start_time": w.start_time or "07:00",
            "team_name": tname or "Neatribuită",
            "desc": " + ".join(parts_desc) if parts_desc else "—",
            "m2": round(wo_m2, 1),
            "sand_tons": eff_sand_t,
            "status": w.status,
        })

    grue_overloads = []
    for tid, load_t in team_sand_tons.items():
        cap_t = team_cap_map.get(tid, 18.0)
        if load_t > cap_t + 0.1:
            grue_overloads.append({
                "team_name": teams_map.get(tid, "Echipă"),
                "load_tons": load_t,
                "capacity_tons": cap_t,
                "deficit_tons": round(load_t - cap_t, 1),
            })

    return {
        "date": target_d.isoformat(),
        "date_display": target_d.strftime("%d.%m.%Y"),
        "weekday_ro": ["Luni", "Marți", "Miercuri", "Joi", "Vineri", "Sâmbătă", "Duminică"][target_d.weekday()],
        "jobs_count": len(orders),
        "total_m2": round(total_m2, 1),
        "total_sand_tons": round(total_sand_kg / 1000.0, 1),
        "teams": booked_teams,
        "team_sand_tons": team_sand_tons,
        "team_cap_map": team_cap_map,
        "jobs": jobs_detail,
        "grue_overloads": grue_overloads,
    }


def format_date_schedule_ro(date_plan: dict) -> str:
    """Formats a crisp itemized Romanian WhatsApp list of all scheduled jobs & quantities for a date."""
    header = f"📅 *PLANNING {date_plan['date_display']} ({date_plan['weekday_ro']})*"
    if date_plan["jobs_count"] == 0:
        return f"{header}\n✅ Zi complet liberă (0 lucrări planificate)."

    lines = [
        header,
        f"📊 Total: *{date_plan['jobs_count']} lucrări* · *{date_plan['total_m2']:g} m²* · *{date_plan['total_sand_tons']:g} T nisip*",
        "",
    ]
    for idx, j in enumerate(date_plan.get("jobs") or [], 1):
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
    return "\n".join(lines)


# ─── Existing Client Lookup (Exact + Phonetic / Approximate Fuzzy Match) ─────
def _client_phonetic_key(text: str) -> str:
    s = _norm_cmd(text)
    for a, b in [
        ("eau", "o"), ("au", "o"), ("ou", "u"), ("ph", "f"), ("qu", "k"), ("q", "k"),
        ("k", "c"), ("y", "i"), ("ch", "s"), ("sh", "s"), ("z", "s"),
    ]:
        s = s.replace(a, b)
    s = re.sub(r"(.)\1+", r"\1", s)
    return s


def _consonant_skeleton(word: str) -> str:
    w = _client_phonetic_key(word)
    if not w:
        return ""
    # Keep first char + consonants so "dpno" vs "dupont" -> "dpn" vs "dpnt"
    return w[0] + re.sub(r"[aeiou]", "", w[1:])


def _client_name_similarity(spoken: str, candidate: str) -> float:
    """Computes robust French/Romanian approximate name similarity (handles 'Jea Dpno' -> 'Jean Dupont')."""
    a_norm = _norm_cmd(spoken)
    b_norm = _norm_cmd(candidate)
    if not a_norm or not b_norm:
        return 0.0
    if a_norm == b_norm:
        return 1.0

    a_tokens = [t for t in a_norm.split() if len(t) >= 2]
    b_tokens = [t for t in b_norm.split() if len(t) >= 2]
    if a_tokens and b_tokens and sorted(a_tokens) == sorted(b_tokens):
        return 0.98

    a_flat = re.sub(r"\s+", "", a_norm)
    b_flat = re.sub(r"\s+", "", b_norm)
    if a_flat == b_flat:
        return 0.99

    # Substring containment for clear company names (e.g. "Isoflex" in "Isoflex SRL")
    if len(a_flat) >= 5 and (a_flat in b_flat or b_flat in a_flat):
        shorter, longer = (a_flat, b_flat) if len(a_flat) <= len(b_flat) else (b_flat, a_flat)
        if len(shorter) / max(len(longer), 1) >= 0.55:
            return 0.93

    full_ratio = difflib.SequenceMatcher(None, a_norm, b_norm).ratio()
    # Protect short single-word first names (e.g. "Iura" vs "Yumer") from aggressive phonetic/consonant matching
    is_short_single = (
        (len(a_tokens) <= 1 and len(a_flat) <= 5)
        or (len(b_tokens) <= 1 and len(b_flat) <= 5)
    )
    if is_short_single:
        return round(full_ratio, 3)

    phon_ratio = difflib.SequenceMatcher(None, _client_phonetic_key(a_norm), _client_phonetic_key(b_norm)).ratio()
    cons_ratio = difflib.SequenceMatcher(
        None,
        "".join(_consonant_skeleton(t) for t in a_tokens) if a_tokens else _consonant_skeleton(a_norm),
        "".join(_consonant_skeleton(t) for t in b_tokens) if b_tokens else _consonant_skeleton(b_norm),
    ).ratio()

    # Token-by-token best alignment (handles multi-word names like "Jea Dpno" vs "Jean Dupont" or swapped order)
    token_score = 0.0
    if a_tokens and b_tokens:
        per_tok = []
        for at in a_tokens:
            best_t = 0.0
            at_p = _client_phonetic_key(at)
            at_c = _consonant_skeleton(at)
            for bt in b_tokens:
                bt_p = _client_phonetic_key(bt)
                bt_c = _consonant_skeleton(bt)
                r1 = difflib.SequenceMatcher(None, at, bt).ratio()
                r2 = difflib.SequenceMatcher(None, at_p, bt_p).ratio()
                r3 = difflib.SequenceMatcher(None, at_c, bt_c).ratio() if (len(at_c) >= 2 and len(bt_c) >= 2) else 0.0
                # Blend string & consonant skeleton so "dpno" vs "dupont" scores well without matching totally different words
                s = max(r1, r2, 0.55 * r2 + 0.45 * r3)
                if s > best_t:
                    best_t = s
            per_tok.append(best_t)
        avg_tok = sum(per_tok) / len(per_tok)
        # Penalize heavily if spoken has 2+ words and one of them doesn't match at all
        min_tok = min(per_tok)
        # Also mildly penalize big token-count mismatch (1 spoken word vs 3 candidate words)
        len_factor = 1.0 if len(a_tokens) == len(b_tokens) else (0.93 if abs(len(a_tokens) - len(b_tokens)) == 1 else 0.85)
        if min_tok >= 0.55:
            token_score = avg_tok * len_factor

    return round(max(full_ratio, phon_ratio, 0.5 * phon_ratio + 0.5 * cons_ratio, token_score), 3)


def match_existing_client(
    db: Session,
    org_id: str,
    data: dict,
    exclude_client_ids: Optional[set] = None,
    strict_only: bool = False,
) -> Tuple[Optional[Client], dict]:
    """
    Finds an existing Client by email, phone suffix, exact name, OR approximate phonetic/fuzzy name
    (e.g. 'Jea Dpno' -> 'Jean Dupont', 'Isoflx' -> 'Isoflex').
    Returns (Client | None, match_meta).
    If data.get('force_new_client') is True, skips fuzzy matching so admin can explicitly create a new client.
    When exclude_client_ids is given, skips those client IDs (used during rename/client-switch).
    When strict_only is True, skips the fuzzy (<0.93) branch.
    """
    meta: dict = {"match_type": "none", "confidence": 0.0, "spoken_name": None, "alternatives": []}
    if data.get("force_new_client"):
        return None, meta

    excl_ids = {str(x) for x in (exclude_client_ids or set()) if x}
    phone = re.sub(r"\D", "", str(data.get("client_phone") or ""))
    email = str(data.get("client_email") or "").strip().lower()
    raw_name = str(data.get("client_company_name") or data.get("client_name") or "").strip()
    meta["spoken_name"] = raw_name or None
    norm_flat_raw = re.sub(r"\s+", "", _norm_cmd(raw_name))
    is_short_single_raw = len(norm_flat_raw) <= 5 and len(_norm_cmd(raw_name).split()) <= 1

    clients = [
        c for c in db.query(Client).filter(Client.organization_id == org_id).all()
        if str(c.id) not in excl_ids
    ]

    # Priority 0: Explicit strong client name match (>= 0.90, e.g. "Isoflex") ALWAYS beats a stale site-contact phone/email!
    if raw_name and len(raw_name) >= 3:
        strong_scored = []
        for c in clients:
            if not c.name or len(c.name.strip()) < 2:
                continue
            sc = _client_name_similarity(raw_name, c.name)
            if sc >= 0.90:
                strong_scored.append((sc, c))
        if strong_scored:
            strong_scored.sort(key=lambda x: x[0], reverse=True)
            best_sc, best_c = strong_scored[0]
            meta.update({
                "match_type": "exact" if best_sc >= 0.97 else "fuzzy",
                "confidence": best_sc,
                "matched_by": "name",
                "alternatives": [c.name for _, c in strong_scored[1:3]],
            })
            return best_c, meta

    if email:
        for c in clients:
            if c.email and c.email.strip().lower() == email:
                meta.update({"match_type": "exact", "confidence": 1.0, "matched_by": "email"})
                return c, meta
    if len(phone) >= 8:
        tail = phone[-8:]
        for c in clients:
            c_dig = re.sub(r"\D", "", str(c.phone or ""))
            if len(c_dig) >= 8 and c_dig.endswith(tail):
                meta.update({"match_type": "exact", "confidence": 1.0, "matched_by": "phone"})
                return c, meta

    if raw_name and len(raw_name) >= 3:
        scored = []
        for c in clients:
            if not c.name or len(c.name.strip()) < 2:
                continue
            sc = _client_name_similarity(raw_name, c.name)
            if sc >= 0.68:
                scored.append((sc, c))
        scored.sort(key=lambda x: x[0], reverse=True)
        if scored:
            best_sc, best_c = scored[0]
            if best_sc >= 0.93:
                meta.update({"match_type": "exact", "confidence": best_sc, "matched_by": "name"})
                return best_c, meta
            if not strict_only:
                min_fuzzy = 0.88 if is_short_single_raw else 0.72
                if best_sc >= min_fuzzy:
                    alts = [c.name for sc, c in scored[1:3] if sc >= 0.68 and c.name != best_c.name]
                    meta.update({
                        "match_type": "fuzzy",
                        "confidence": best_sc,
                        "matched_by": "fuzzy_name",
                        "alternatives": alts,
                    })
                    return best_c, meta

    return None, meta


# ─── Address Geocoding, Reverse Geocoding & Live GPS Resolution ──────────────
def _compute_distance_from_bases(db: Session, org_id: str, destination: str) -> float:
    api_key = (os.getenv("GOOGLE_MAPS_API_KEY") or "").strip()
    if not api_key or not destination:
        return 0.0
    try:
        bases = db.query(LogisticBase).filter(LogisticBase.organization_id == org_id).all()
        min_dist = 999999.0
        for base in bases:
            if not base.address:
                continue
            dr = httpx.get(
                "https://maps.googleapis.com/maps/api/distancematrix/json",
                params={"origins": base.address, "destinations": destination, "key": api_key, "units": "metric"},
                timeout=6.0,
            )
            if dr.status_code == 200:
                el = ((dr.json().get("rows") or [{}])[0].get("elements") or [{}])[0]
                if el.get("status") == "OK":
                    km = round(float(el["distance"]["value"]) / 1000.0, 1)
                    if 0 < km < min_dist:
                        min_dist = km
        if min_dist < 999999.0:
            return min_dist
    except Exception as e:
        logger.debug(f"[VoiceQuote] Distance matrix skipped: {e}")
    return 0.0


def geocode_and_distance(db: Session, org_id: str, raw_address: Optional[str]) -> Tuple[str, Optional[float], Optional[float], float]:
    """Normalizes a spoken Belgian address via Google Maps Geocoding + computes driving distance from nearest base."""
    addr_clean = (raw_address or "").strip()
    if not addr_clean:
        return "", None, None, 0.0

    api_key = (os.getenv("GOOGLE_MAPS_API_KEY") or "").strip()
    formatted_addr = addr_clean
    lat, lng = None, None
    distance_km = 0.0

    if api_key:
        try:
            q_addr = addr_clean if any(c in addr_clean.lower() for c in ("belg", "luxemb", "france", "nederland")) else f"{addr_clean}, Belgique"
            r = httpx.get(
                "https://maps.googleapis.com/maps/api/geocode/json",
                params={"address": q_addr, "key": api_key, "language": "fr", "region": "be"},
                timeout=6.0,
            )
            if r.status_code == 200:
                res_list = r.json().get("results") or []
                if res_list:
                    formatted_addr = res_list[0].get("formatted_address") or addr_clean
                    loc = (res_list[0].get("geometry") or {}).get("location") or {}
                    lat = loc.get("lat")
                    lng = loc.get("lng")
        except Exception as e:
            logger.debug(f"[VoiceQuote] Geocode skipped: {e}")

        distance_km = _compute_distance_from_bases(db, org_id, formatted_addr)

    return formatted_addr, lat, lng, distance_km


def reverse_geocode_and_distance(db: Session, org_id: str, lat: float, lng: float) -> Tuple[str, float, float, float]:
    """Converts GPS coordinates (lat, lng) into a formatted Belgian street address + driving distance from nearest base."""
    api_key = (os.getenv("GOOGLE_MAPS_API_KEY") or "").strip()
    formatted_addr = f"{lat:.6f}, {lng:.6f}"
    if api_key:
        try:
            r = httpx.get(
                "https://maps.googleapis.com/maps/api/geocode/json",
                params={"latlng": f"{lat},{lng}", "key": api_key, "language": "fr"},
                timeout=6.0,
            )
            if r.status_code == 200:
                res_list = r.json().get("results") or []
                if res_list:
                    formatted_addr = res_list[0].get("formatted_address") or formatted_addr
        except Exception as e:
            logger.debug(f"[VoiceQuote] Reverse geocode skipped: {e}")
    distance_km = _compute_distance_from_bases(db, org_id, f"{lat},{lng}")
    return formatted_addr, float(lat), float(lng), distance_km


def extract_location_from_webhook(raw_data: Optional[dict], body: str = "") -> Optional[Tuple[float, float]]:
    """Extracts (lat, lng) from an UltraMsg WhatsApp location message payload."""
    d = raw_data if isinstance(raw_data, dict) else {}
    # 1. Nested location object (dict or string)
    loc = d.get("location")
    if isinstance(loc, dict):
        la = loc.get("latitude") if loc.get("latitude") is not None else loc.get("lat")
        lo = loc.get("longitude") if loc.get("longitude") is not None else loc.get("lng")
        if la is not None and lo is not None:
            try:
                return float(la), float(lo)
            except (TypeError, ValueError):
                pass
    elif isinstance(loc, str) and "," in loc:
        m = re.search(r"(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)", loc)
        if m:
            return float(m.group(1)), float(m.group(2))

    # 2. Top-level lat/lng fields on UltraMsg data
    for la_k, lo_k in (("latitude", "longitude"), ("lat", "lng"), ("lat", "lon")):
        if d.get(la_k) is not None and d.get(lo_k) is not None:
            try:
                return float(d[la_k]), float(d[lo_k])
            except (TypeError, ValueError):
                pass

    # 3. Fallback: coordinates embedded in body (e.g. Google Maps pin or "50.8503,4.3517")
    if body:
        m = re.search(r"(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})", str(body))
        if m:
            la_f, lo_f = float(m.group(1)), float(m.group(2))
            if -90 <= la_f <= 90 and -180 <= lo_f <= 180:
                return la_f, lo_f
    return None


def resolve_current_gps_location(
    db: Session,
    org_id: str,
    group_id: str,
) -> Optional[dict]:
    """
    Resolves the admin's CURRENT GPS position from a WhatsApp Location / Live Location pin
    sent on this group in the last 15 minutes (no car GPS tracker needed).
    """
    try:
        row = db.execute(
            sqlt(
                "SELECT id, extracted_data, updated_at FROM saas_app.voice_quote_drafts "
                "WHERE group_id = :gid AND status = 'recent_location' "
                "  AND updated_at >= NOW() - INTERVAL '15 minutes' "
                "ORDER BY updated_at DESC LIMIT 1"
            ),
            {"gid": group_id},
        ).fetchone()
        if row and isinstance(row.extracted_data, dict):
            ed = row.extracted_data
            if ed.get("site_latitude") is not None and ed.get("site_longitude") is not None:
                return {
                    "lat": float(ed["site_latitude"]),
                    "lng": float(ed["site_longitude"]),
                    "address": ed.get("resolved_address"),
                    "distance_km": float(ed.get("distance_km") or 0.0),
                    "source_label": "Locație WhatsApp",
                }
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    return None


# ─── Gemini Audio / Text Structured Extractor (with OpenAI fallback) ─────────
def _build_extraction_prompt(
    today_iso: str,
    existing_draft: Optional[dict] = None,
    active_status: Optional[str] = None,
    available_teams: Optional[List[str]] = None,
    org_context: Optional[dict] = None,
    admin_name: str = "Iulian",
    time_greeting: str = "Bună ziua",
    chat_memory: Optional[dict] = None,
    suppress_greeting: bool = False,
) -> str:
    ctx = org_context or {}
    teams_line = (
        f"ECHIPE DISPONIBILE ÎN APLICAȚIE: {ctx.get('team_caps_summary') or ', '.join(available_teams or [])}."
        if (ctx.get("team_caps_summary") or available_teams)
        else "ECHIPE DISPONIBILE: Echipa Badea, Echipa Petrea, Echipa Vasea, Echipa Vitiok, Echipa 5."
    )
    pricing_line = ctx.get("pricing_summary") or ""
    memory_block = ""
    if chat_memory:
        mem_lines = []
        if chat_memory.get("last_quote_number") or chat_memory.get("last_client_name"):
            mem_lines.append(
                f"- Ultimul deviz/lucrare discutată chiar acum: {chat_memory.get('last_quote_number') or '—'} "
                f"(Client: {chat_memory.get('last_client_name') or '—'})"
            )
        if chat_memory.get("last_checked_date"):
            mem_lines.append(f"- Ultima dată de Planning verificată chiar acum: {chat_memory['last_checked_date']}")
        if chat_memory.get("last_generated_image_url"):
            mem_lines.append("- Tocmai ai generat o imagine/felicitare în acest chat (disponibilă pentru atașare dacă adminul cere să o trimită unui client!).")
        if chat_memory.get("pending_route_plan"):
            rp = chat_memory["pending_route_plan"]
            mem_lines.append(f"- Tocmai ai propus o ordine optimă de traseu pentru data {rp.get('date')} ({len(rp.get('updates') or [])} lucrări) — dacă adminul zice „aranjează-le așa” / „ok” / „pune-le așa”, setează intent='apply_route_order'!")
        for t in (chat_memory.get("turns") or [])[-6:]:
            role_lbl = "Admin" if t.get("role") == "user" else "Asistent"
            mem_lines.append(f"- [{role_lbl}]: {str(t.get('text') or '')[:220]}")
        if mem_lines:
            memory_block = (
                "\nMEMORIE CONVERSAȚIE RECENTĂ (folosește acest context ca să NU o iei de la capăt! "
                "Dacă adminul zice „mută-l pe data de...”, „trimite-mi PDF-ul”, „care e ordinea optimă?”, „aranjează-le așa” "
                "fără să repete numărul sau data, preia automat din memoria de mai jos!):\n"
                + "\n".join(mem_lines)
                + "\n"
            )
    mode_block = ""
    if existing_draft and active_status == "pending_modify":
        mode_block = f"""
STARE CURENTĂ: EXISTĂ O PROPUNERE DE MODIFICARE/REPROGRAMARE CARE AȘTEAPTĂ CONFIRMARE (status="pending_modify"):
{json.dumps(existing_draft, ensure_ascii=False)}
- Dacă aprobă („da”, „ok”, „mută-l”, „perfect”, „fă așa”) => intent="accept".
- Dacă renunță („nu”, „anulează”, „lasă-l așa”) => intent="cancel".
"""
    elif existing_draft and active_status == "pending_send":
        mode_block = f"""
STARE CURENTĂ: EXISTĂ O CONFIRMARE DE TRIMITERE DEVIZ CĂTRE CLIENT ÎN AȘTEPTARE (status="pending_send"):
{json.dumps(existing_draft, ensure_ascii=False)}
- Dacă aprobă („da”, „da la ăsta”, „ok”, „confirm”, „trimite”, „exact”) => intent="accept".
- Dacă renunță („nu”, „anulează”, „altul”) => intent="cancel".
"""
    elif existing_draft and active_status == "pending_outreach":
        mode_block = f"""
STARE CURENTĂ: EXISTĂ UN MESAJ / FELICITARE CĂTRE CLIENT PREGĂTIT PENTRU CONFIRMARE (status="pending_outreach"):
{json.dumps(existing_draft, ensure_ascii=False)}
- Dacă aprobă („da”, „ok”, „trimite”, „confirm”) => intent="accept".
- Dacă cere doar WhatsApp => intent="send_whatsapp"; doar Email => intent="send_email"; ambele => intent="send_both".
- Dacă renunță („nu”, „anulează”) => intent="cancel".
"""
    elif existing_draft and active_status == "pending_confirm":
        has_work_items = bool(
            any(float(s.get("surface") or 0) > 0 for s in (existing_draft.get("surfaces") or []))
            or any(float(i.get("surface") or 0) > 0 for i in (existing_draft.get("isolations") or []))
        )
        waiting_details_hint = (
            "\n- ATENȚIE: Ciorna curentă are DOAR numele/datele clientului (fără suprafețe încă) — așteaptă continuarea prin VOCAL/TEXT cu suprafețe, adresă, dată, echipă! Dacă mesajul aduce suprafețe/adresă/dată/echipă fără un alt client nou, setează OBLIGATORIU intent='edit_draft' și is_new_quote=false, PĂSTRÂND client_name și force_new_client!"
            if not has_work_items
            else ""
        )
        mode_block = f"""
STARE CURENTĂ: EXISTĂ O CIORNĂ CARE AȘTEAPTĂ CONFIRMARE (status="pending_confirm"):
{json.dumps(existing_draft, ensure_ascii=False)}

Interpretează inteligent intenția reală (inclusiv din mesaje VOCALE naturale!):{waiting_details_hint}
- Dacă zice că e bine / aprobă („da e ok”, „accept”, „creează-l”, „perfect pune-l la Badea”, „pune direct în planning”, „pune-l la echipa 5”) => intent="accept" (sau "accept_order" dacă cere explicit „direct în planning” / programare cu echipă, sau "accept_quote" dacă cere explicit „pune în devize în așteptare” / „în așteptare” / „doar deviz”). Dacă menționează o echipă, pune exact numele din ECHIPE DISPONIBILE în `team_name`.
- Dacă cere anulare („nu, anulează”, „lasă-l”, „renunță”) => intent="cancel".
- Dacă scrie un nume de client (ex: „client nou Andrei Chiperi”, „Vasile Popescu”, „Jean Dupont”) sau face o corecție/completare („grosime 8 cm”, „emailul e x@y.com”, „mută pe 17 feb”, „adaugă plasă”, „schimbă echipa la Petrea”) => intent="edit_draft", is_new_quote=false, PĂSTREAZĂ toate celelalte câmpuri și actualizează DOAR ce a cerut.
- Dacă pune o întrebare operațională (planning pe o dată/săptămână, echipe libere, client, stații de nisip, calcul rapid, devize în așteptare) => folosește intentul respectiv (check_date, check_week, check_free_teams, check_client, check_pending_quotes, quick_price_estimate, check_sand_stations, check_work_order, get_quote_pdf, check_month_stats, help, assistant_chat).
- Dacă dictează un CLIENT NOU + SUPRAFEȚE / DEVIZ COMPLET NOU (alt client decât cel din ciornă) => intent="create_quote" (sau "create_order"), is_new_quote=true.
"""
    elif active_status == "pending_batch_confirm":
        mode_block = f"""
STARE CURENTĂ: EXISTĂ UN LOT DE MAI MULTE DEVIZE CARE AȘTEAPTĂ CONFIRMARE (status="pending_batch_confirm"):
- Dacă aprobă să le pună în *Devize în așteptare* („ok”, „în așteptare”, „da”, „creează”) => intent="accept_quote".
- Dacă cere *direct în Planning* sau menționează o echipă („planning”, „pune la Badea”, „direct în planning”) => intent="accept_order" (cu `team_name` dacă a zis echipa).
- Dacă renunță („nu”, „anulează”) => intent="cancel".
"""
    elif active_status == "created_draft":
        mode_block = """
STARE CURENTĂ: TOCMAI S-A CREAT UN DEVIZ CU PDF ȘI AȘTEAPTĂ EVENTUAL TRIMITEREA CĂTRE CLIENT (status="created_draft"):
- Dacă zice să îl trimită clientului („trimite-l clientului”, „da, trimite pe whatsapp și email”, „trimite-l pe ambele”) => intent="send_both".
- Dacă zice doar pe WhatsApp („trimite doar pe whatsapp”) => intent="send_whatsapp".
- Dacă zice doar pe Email („trimite doar pe mail”) => intent="send_email".
- Dacă pune orice întrebare de planning / client / preț / nisip / deviz => folosește intentul respectiv.
- Dacă dictează un client/deviz/comandă nouă => intent="create_quote" sau "create_order", is_new_quote=true.
"""
    greeting_rule = (
        f"CONVERSAȚIE ÎN DESFĂȘURARE: Ai salutat deja mai devreme! ESTE STRICT INTERZIS să mai scrii „Bună dimineața”, „Bună ziua”, „Bună seara” sau „Salut” — răspunde DIRECT la subiect, concis și natural ca într-un chat inteligent de pe web!"
        if suppress_greeting
        else f"Primul mesaj al conversației: poți folosi o singură dată „{time_greeting}, {admin_name}!” (NICIODATĂ „Salut” sau „DavideChape”)."
    )
    return f"""Ești cel mai inteligent asistent intern de dispecerat și devize al firmei Davide Chape din Belgia (turnare șapă / chape + izolație PUR pulverizată + izolație EPS lichidă).
Data de azi în Belgia este: {today_iso}.
Administratorul cu care vorbești se numește {admin_name} (conduce 90% din timp și îți dă comenzi vocale sau scurte mesaje text în ROMÂNĂ, uneori cu nume/străzi belgiene în FR/NL).
IMPORTANT TON: {greeting_rule}
{teams_line}
{pricing_line}

Înțelege PERFECT SENSUL real al mesajului (sute de formulări naturale posibile!) și returnează STRICT JSON valid (fără markdown):
{{
  "intent": "create_quote" | "create_order" | "edit_draft" | "accept" | "accept_order" | "accept_quote" | "send_both" | "send_whatsapp" | "send_email" | "draft_client_outreach" | "cancel" | "daily_briefing" | "check_date" | "check_week" | "check_free_teams" | "check_client" | "check_pending_quotes" | "quick_price_estimate" | "check_month_stats" | "check_sand_stations" | "check_weather" | "check_work_order" | "get_quote_pdf" | "modify_existing_order" | "optimize_day_route" | "apply_route_order" | "order_from_screenshot" | "batch_create_quotes" | "help" | "assistant_chat" | "ignore",
  "has_order_screenshot": false,
  "ordered_jobs": [],
  "batch_quotes": [],
  "outreach_subject": "dacă intent='draft_client_outreach': subiect scurt și profesionist pentru email în limba cerută/a clientului (ex: 'Joyeuses Fêtes — Davide Chape'); altfel null",
  "outreach_message": "dacă intent='draft_client_outreach': textul complet, politicos și gata de trimis către client (semnat Davide Chape); altfel null",
  "outreach_channels": "both" | "whatsapp" | "email" | null (pentru draft_client_outreach, implicit "both"),
  "reply_intro": "o replică scurtă, naturală, directă în română (FĂRĂ salut repetat dacă conversația e deja în desfășurare!), sau null",
  "reply_text": "dacă intent='assistant_chat', răspunsul tău complet, concis și inteligent în română folosind regulile Davide Chape (FĂRĂ salut repetat dacă conversația e deja în desfășurare!); altfel null",
  "is_quote_request": true/false,
  "is_new_quote": true/false,
  "check_date": "YYYY-MM-DD (pentru check_date / check_week / check_free_teams / check_weather, rezolvată relativ la {today_iso}) sau null",
  "source_date": "YYYY-MM-DD (pentru modify_existing_order: data ACTUALĂ de pe care se mută lucrarea, ex: 'mută lucrarea de pe 1 ianuarie pe 2 ianuarie' -> source_date='2027-01-01', approximate_date='2027-01-02'; altfel null)",
  "weather_days": 1..7 (pentru check_weather: 2 pentru mâine+poimâine, 1 pentru o singură zi, 3 pentru 3 zile; altfel null),
  "target_month": "YYYY-MM (pentru check_month_stats, ex: '2026-11' pentru noiembrie, sau null pentru luna curentă)",
  "quote_number": "număr deviz menționat (ex: DEV2027-0006, sau chiar dacă zice doar '006' / '017' / 'devizul 17' -> '0017') pentru check_work_order / get_quote_pdf / modify_existing_order / send_both / send_whatsapp / send_email; dacă se referă la devizul tocmai discutat din MEMORIE, preia-l de acolo; altfel null",
  "discount_pct": null sau procent reducere (0..100, ex: 20 pentru 'discount 20%' / 'reducere de 20%' / 'remise 15%', sau 0 pentru 'scoate reducerea' / 'fără discount') aplicat pe deviz / Chape,
  "pur_discount_pct": null sau procent reducere (0..100) cerut SPECIFIC doar pentru izolația PUR (altfel null),
  "eps_discount_pct": null sau procent reducere (0..100) cerut SPECIFIC doar pentru izolația EPS (altfel null),
  "vat_rate": null sau 0 / 6 / 21 (ex: 0 pentru 'fără TVA' / 'nu aplica TVA' / 'TVA 0%' / 'sans TVA', 6 pentru 'TVA 6%', 21 pentru 'TVA 21%'; altfel null),
  "return_pdf": false (pune true dacă cere să primească / vadă / genereze PDF-ul actualizat aici în chat, ex: 'generează PDF-ul nou', 'pune-mi-l aici', 'trimite-mi PDF-ul cu reducere'),
  "notify_client": false (pune true DOAR dacă adminul cere EXPLICIT în același mesaj să trimită confirmare / devizul clientului pe WhatsApp și/sau email! Altfel OBLIGATORIU false),
  "notify_channels": "both" | "whatsapp" | "email" | null (doar când notify_client=true),
  "distance_km": null sau număr km dacă adminul a spus explicit o distanță (ex: 'la 140 km' -> 140),
  "entry_mode": "order" (dacă cere să îl pună DIRECT ÎN PLANNING / comandă programată, ex: „pune direct în planning”, „pune în planning”, „comandă nouă”, „programează”, „planifică”, sau menționează o echipă + o dată, sau client B2B recurent gen Isoflex/Lemmer/Royaux cu dată fixă clară + adresă + suprafață) sau "quote" (dacă cere „pune în devize în așteptare”, „în așteptare”, „lasă-l în așteptare”, sau un deviz estimativ fără programare directă în calendar),
  "is_wappy_order": false (pune true dacă poza/mesajul este un printscreen din aplicația Wappy — ex. cod P2xxxxx, Chape Flex Plus, Team Victor Verbergt, interfață Wappy — sau dacă adminul menționează Wappy),
  "wappy_team_hint": "dacă e printscreen Wappy (is_wappy_order=true), numele echipei/persoanei din 'Assigned to' / 'Team ...' (ex: 'Team Victor Verbergt'), altfel null",
  "team_name": "numele EXACT al echipei din ECHIPE DISPONIBILE dacă a fost menționată vocal/text (ex. 'Badea' -> 'Echipa Badea', 'Vitioc' -> 'Echipa Vitiok', 'Vasia' -> 'Echipa Vasea', 'Petre' -> 'Echipa Petrea', 'echipa cinci'/'echipa 5' -> 'Echipa 5', 'Ionel' -> 'Grue Ionel') sau null",
  "start_time": "ora de start HH:MM DOAR dacă adminul a dictat/scris explicit o oră (NU prelua ora End/Finish din fișe Wappy sau poze); altfel null",
  "transcript": "OBLIGATORIU: transcrierea exactă și scurtă în română a ce a dictat adminul în mesajul vocal (ex: 'Aplică discount 20% la devizul 0017' — NICIODATĂ null sau 'Message vocal' când există audio!)",
  "new_client_name": "dacă intent='modify_existing_order' și cere schimbarea clientului de pe lucrarea existentă (ex: 'în loc de SRL KRS CONCEPT pune Isoflex ca client', 'ca client pune-l Isoflex', 'schimbă clientul în Isoflex'): numele NOU al clientului (ex: 'Isoflex'); altfel null",
  "client_name": "Nume Prenume sau Nume Firmă (păstrează ortografia exactă când e scris ca text, corectând doar majuscule evidente gen 'CHiperi'->'Chiperi', sau null)",
  "force_new_client": false (pune true dacă scrie/zice „client nou <Nume>”, „nouveau client ...”, sau „nu, e client nou, îl cheamă ...”),
  "client_type": "fizica" sau "juridica",
  "client_company_vat": "număr TVA ex. BE0123456789 sau null",
  "client_phone": "număr telefon curat sau null",
  "client_email": "email sau null",
  "client_language": "fr" sau "nl" sau "en" sau "ro" (implicit "fr" pentru clienții din Belgia dacă nu specifică altceva),
  "work_type": "new" (casă nouă / construcție nouă) sau "repair" (renovare > 10 ani, TVA 6%),
  "site_address": "adresa șantierului / orașul din Belgia (stradă, număr, cod poștal, oraș) sau null",
  "use_current_location": true (dacă zice „adresa unde mă aflu acum / acuma”, „aici unde sunt”, „locația mea GPS”, „ia locația unde mă aflu”, „adresa mea curentă”) sau false,
  "approximate_date": "YYYY-MM-DD (rezolvată relativ la {today_iso}) sau null",
  "surfaces": [
    {{
      "surface": 140.0,
      "thickness": 7.0,
      "has_foil": false,
      "has_mesh": false,
      "has_duramint": true,
      "foil_surface": null,
      "mesh_surface": null
    }}
  ],
  "isolations": [
    {{
      "type": "pur" sau "eps",
      "surface": 100.0,
      "thickness": 8.0,
      "isolation_pur_aspiration": false,
      "isolation_pur_niveller": false,
      "isolation_pur_poncage": false,
      "isolation_pur_protection": false,
      "pur_aspiration_surface": null,
      "pur_niveller_surface": null,
      "pur_poncage_surface": null,
      "pur_protection_surface": null
    }}
  ],
  "notes": "observații scurte dacă există (ex. etaj, acces) sau null"
}}

Ghid complet de intenții (alege EXACT intenția potrivită):
0. `daily_briefing`: „briefing azi”, „briefing mâine”, „briefing complet”, „rezumatul zilei”, „dă-mi briefing-ul pentru 11 ianuarie”, „cum stăm azi pe scurt (planning + meteo + mesaje + devize)?” => OBLIGATORIU `intent="daily_briefing"` + `check_date` (azi dacă nu specifică, sau data cerută).
1. `check_date`: „ce avem pe 18 februarie?”, „ce e mâine?”, „ce lucrări are Badea joi?” (pune check_date + team_name dacă a întrebat de o echipă).
2. `check_week`: „cum stăm săptămâna asta?”, „ce avem săptămâna viitoare?” (pune check_date = o zi din săptămâna cerută).
3. `check_free_teams`: „cine e liber joi?”, „când avem prima zi liberă pentru 200 m²?”, „care camion e liber mâine?” (pune check_date dacă a zis o zi, și surfaces dacă a zis m²).
4. `check_client`: „ce știm de Isoflex?”, „dă-mi numărul lui Jean Dupont”, „ce tarif are Isoflex?”, „ce devize are Lemmer?”, „ce clienți noi avem?”, „câți clienți avem?” (pune client_name dacă întreabă de unul specific, sau null / "clienti noi" dacă întreabă la general).
5. `check_pending_quotes`: „câte devize avem în așteptare?”, „ce devize neprogramate avem?”.
6. `quick_price_estimate`: „cât costă 150 m² șapă de 8 cm cu plasă la 140 km?”, „cât nisip și ciment intră la 200 m² cu 7 cm?”, „cât face 100 m² PUR de 10 cm?” (fără să ceară crearea unui deviz oficial! Pune surfaces/isolations + distance_km + client_name dacă întreabă pe tarif de client).
7. `check_month_stats`: „câți m² am făcut luna asta?”, „cum stăm pe noiembrie?”, „câte lucrări avem luna asta?”.
8. `check_sand_stations`: „unde e cea mai apropiată stație de nisip lângă Gent?”, „stație de nisip lângă mine / lângă Bruxelles” (pune site_address sau use_current_location=true).
9. `check_weather`: AI ACCES LIVE LA METEO BELGIA! Orice întrebare despre vreme / temperatură / ploaie / îngheț / prognoză (ex: „care este vremea mâine în Ternat și poimâine?”, „plouă joi la Gent?”, „îngheață mâine dimineață?”) => OBLIGATORIU `intent="check_weather"` + `site_address` (orașul cerut, ex. "Ternat") + `check_date` (prima zi cerută, ex. mâine) + `weather_days` (ex. 2 pentru mâine+poimâine). NU RĂSPUNDE NICIODATĂ că nu ai acces la date meteo!
9. `check_work_order`: „în ce stadiu e DEV2027-0005?”, „ce e cu lucrarea lui Scaringi?” (pune quote_number și/sau client_name).
10. `get_quote_pdf`: „trimite-mi PDF-ul lui Jean Dupont”, „dă-mi PDF-ul de la DEV2027-0005” (pune quote_number și/sau client_name).
11. `modify_existing_order`: ORICE modificare pe un deviz/lucrare DEJA EXISTENTĂ:
   - Mutare dată / echipă / oră: „mută-l pe Scaringi pe 20 februarie la Petrea”, „mută pe data de 2.01 devizul ăsta”, „mută șantierul Eugeniu Cazmal pe 7 ianuarie și trimite confirmare clientului pe WhatsApp și email”.
   - Schimbare CLIENT pe o lucrare deja creată: „în loc de SRL KRS CONCEPT pune Isoflex ca client”, „ca client pune-l Isoflex”, „schimbă clientul la DEV2027-0020 în Isoflex”, „modifică devizul pe nume Iura” (când devizul curent are alt nume de client!) => OBLIGATORIU `intent="modify_existing_order"` + `new_client_name="<NumeNou>"` + `quote_number` sau `source_date` (dacă a zis data lucrării, ex. „lucrarea de luni 4 ianuarie” -> `source_date="2027-01-04"`). NU confunda `<NumeNou>` cu filtrul de căutare și NU crea o ciornă nouă goală!
   - Modificare TVA pe un deviz existent: „nu aplica TVA-ul”, „fără TVA”, „scoate TVA”, „pune TVA 0%”, „TVA 6%”, „TVA 21%” => OBLIGATORIU `intent="modify_existing_order"` + `vat_rate` (`0` / `6` / `21`).
   - Aplicare sau scoatere DISCOUNT / REDUCERE / REMISE pe un deviz existent: „aplică discount de 20% la devizul 0017 și generează PDF-ul”, „fă 15% reducere pe devizul lui Iulian Carabet și pune-mi PDF-ul aici”, „scoate reducerea la 0017”, „aplică 10% la PUR pe 0017” => OBLIGATORIU `intent="modify_existing_order"` + `quote_number` (din mesaj sau MEMORIE) + `discount_pct` (și/sau `pur_discount_pct`/`eps_discount_pct`) + `return_pdf: true`! NU crea niciodată un deviz nou (`create_quote`) și NU răspunde textual în `assistant_chat` că „nu ai aplicat încă” sau „vrei să aplic?” — execută direct prin `modify_existing_order`!
   - Pune `notify_client: true` + `notify_channels` DOAR dacă a cerut explicit trimiterea către client!
12. `send_both` / `send_whatsapp` / `send_email`: când cere să trimită ORICE deviz către client („trimite-l clientului pe WhatsApp și email”, „trimite DEV2027-0010 clientului”, „trimite confirmarea pe WhatsApp”) — pune `quote_number` și/sau `client_name` din mesaj sau din MEMORIE!
13. `optimize_day_route`: DOAR când ÎNTREABĂ consultativ fără să ceară salvarea („care ar fi ordinea optimă de executare a lucrărilor?”, „care ar fi primul, al doilea, al treilea după adresă/distanță?”) — pune check_date (din mesaj sau din MEMORIE) + team_name dacă a zis o echipă.
14. `apply_route_order`: când CERE ACȚIUNE de aranjare/atribuire în Planning pe o zi! Exemple: „pe data de 11.01 toate cele 3 lucrări atribuie-le echipei Badea și stabilește ordinea în planning conform celei mai optime rute”, „atribuie toate lucrările de pe 11 ianuarie la Badea și aranjează-le optim”, „aranjează-le pentru mine așa”, „pune-le în ordinea asta în planning”. Pune OBLIGATORIU check_date (YYYY-MM-DD) și team_name (dacă cere să le atribuie unei echipe, ex. 'Echipa Badea')! NU confunda asta cu `check_date`!
15. `draft_client_outreach`: AI ACCES REAL LA TRIMITERE MESAJE / FELICITĂRI TEXT CĂTRE CLIENȚI pe WhatsApp și Email (cu confirmare înainte de trimitere)! Orice cerere de a trimite o felicitare (Crăciun, Anul Nou, Paște) sau un mesaj personalizat unui client (ex: „trimite o felicitare de Anul Nou lui Eugeniu Cazmal pe WhatsApp și email”, „scrie-i lui Jean Dupont că ajungem la 8:30”) => OBLIGATORIU `intent="draft_client_outreach"` + `client_name` + `outreach_subject` + `outreach_message` + `outreach_channels` (`"both"` / `"whatsapp"` / `"email"`). NU confunda asta cu `send_both` (care este STRICT pentru trimiterea PDF-ului unui deviz/ofertă)! Generarea de imagini este DEZACTIVATĂ în aplicație (nu genera poze — răspunde politicos în `assistant_chat` dacă cineva cere generare de imagini).
REGULĂ STRICTĂ TRIMITERE: Nu trimite NICIODATĂ email sau WhatsApp către `BV ISOFLEX` (client preferențial Wappy/subcontractat — zero comunicare din asistent). Pentru TOȚI ceilalți clienți, orice trimitere de email sau WhatsApp necesită MEREU confirmare explicită prealabilă (nu trimite direct la prima comandă).
16. `help`: „ce știi să faci?”, „ajutor”, „cum te folosesc?”.
16. `assistant_chat`: orice altă întrebare legată de activitatea Davide Chape (ex: „Badea poate duce 240 m² de 8 cm singur fără grue?”, „care e TVA-ul la renovare?”, „de la câți km se plătește transport?”) sau dacă se adresează direct asistentului => răspunde natural și precis în `reply_text`!
17. `create_quote` / `create_order` / `edit_draft`: creare/modificare deviz sau comandă (inclusiv când scrie un mesaj scurt DOAR cu numele clientului: „client nou Jean Dupont”, „Andrei Chiperi”, „Vasile Popescu” => intent="create_quote" sau "edit_draft", is_quote_request=true, force_new_client=true dacă a scris „client nou”).
18. `ignore`: doar conversație banală între colegi fără legătură cu afacerea sau fără să se adreseze asistentului.

Reguli tehnice:
- Pentru șapă: grosimea implicită este 6 cm dacă nu se menționează; "has_duramint" (fibre) este mereu true.
- „Plasă” / „metalic” / „treillis” => has_mesh: true (și mesh_surface dacă zice o suprafață parțială).
- „Folie” / „plastic” / „film” => has_foil: true (și foil_surface dacă zice o suprafață parțială).
- „Izolație PUR” / „spumă poliuretanică” => isolations cu type="pur" (opțiuni: aspirare=aspiration, nivelare laser=niveller, șlefuire/ponçage/rabotage=poncage, protecție 1m=protection).
- „EPS” / „izolație lichidă” / „polistiren lichid” => isolations cu type="eps".
- Dacă clientul zice „firmă” / „SRL” / „BV” / „Isoflex” / „Lemmer” / „Royaux” / „cu TVA 0 / autolichidare” => client_type="juridica".
- Dacă cere adresa de unde se află acum („adresa unde mă aflu acuma”, „unde sunt eu acum”, „ia după GPS”, „aici pe șantier unde sunt”) => use_current_location=true și site_address=null.
- Dacă primești o IMAGINE sau un PDF (plan de arhitect, tabel cu camere/suprafețe, deviz concurență, cerere de ofertă de la client, screenshot SMS/email, carte de vizită, schiță cu măsurători):
  1) Citește TOATE camerele / zonele (ex: Salon 38 m², Bucătărie 18 m², Hol 12 m², Dormitoare etc.) și **ADUNĂ EXACT suprafața totală (m²)** pe fiecare strat cerut (`Chape` în `surfaces`, `Isolation PUR` / `Isolation EPS` în `isolations`).
  2) Extrage grosimea în `cm` (dacă pe plan e în `mm`, ex. `80 mm` -> `8` cm!), opțiunile (plasă/treillis, folie/film PE, aspirare/șlefuire/protecție PUR), tipul lucrării (`new` / `repair`), numele clientului / firmei, TVA, telefonul, emailul și adresa belgiană completă.
  3) Pune în `notes` un rezumat scurt cu camerele adunate (ex. `"Plan: Living 38 m² + Bucătărie 18 m² + Hol 12 m² = 68 m²"`) ca adminul să vadă imediat verificarea calculului.
  4) Returnează OBLIGATORIU `intent="edit_draft"` (dacă există deja o ciornă) sau `intent="create_quote"` și `is_quote_request=true` ca să se genereze automat **`VERIFICĂ DEVIZUL` + `Vezi PDF`** pe tarifele oficiale Davide Chape!
  5) Dacă adminul menționează în text/voce un client partener/subcontractant (ex: `Isoflex`, `Lemmer`, `Royaux`) lângă poza unei fișe de lucru care arată o altă firmă/client final, pune în `client_name` clientul partener cerut de admin și trece contactul de șantier / referința clientului final în `notes`.
  6) **WAPPY = `BV ISOFLEX` (OBLIGATORIU):** toate lucrările primite ca printscreen din aplicația **Wappy** sunt subcontractări oferite de **Isoflex**! Setează `is_wappy_order: true`, `client_name: "BV ISOFLEX"`, `client_type: "juridica"`, `force_new_client: false`, `client_phone: null`, `client_email: null`, `entry_mode: "quote"` (pentru *Devize în așteptare*, cu excepția cazului în care adminul cere explicit direct în Planning). Păstrează firma de sus / clientul final, referința Wappy (`P2xxxxx`) și telefonul de contact de pe șantier în `notes`!
- **REGULI PENTRU MULTIPLE IMAGINI / LISTĂ DE ORDINE DIN SCREENSHOT:**
  a) **Listă de ordine din screenshot (1 sau mai multe poze cu lista mai multor lucrări existente, fără fișe complete de creat):** setează `intent="order_from_screenshot"`, `check_date` (`YYYY-MM-DD` dacă apare data pe listă) și `ordered_jobs` = lista în **ORDINEA EXACTĂ de sus în jos**, fiecare item cu `{{"pos": 1, "ref_code": "P266192 sau null", "quote_number": "DEV... sau null", "client_name": "...", "address": "...", "postal_code": "1490 sau null", "city": "...", "surface_m2": 60.0, "wappy_team_hint": "... sau null"}}`.
  b) **Mai multe fișe separate de lucrări (ex: 3 printscreen-uri Wappy individuale), opțional + 1 poză cu lista de ordine:** setează `intent="batch_create_quotes"`, `batch_quotes` = o intrare separată pentru FIECARE lucrare (NU aduna/combina două lucrări diferite într-un singur deviz!), fiecare intrare având `{{"order_pos": 1, "ref_code": "P2xxxxx sau null", "client_name": "...", "is_wappy_order": true/false, "wappy_team_hint": "... sau null", "client_type": "juridica/fizica", "work_type": "new/repair", "site_address": "...", "approximate_date": "YYYY-MM-DD sau null", "surfaces": [...], "isolations": [...], "notes": "..."}}`. Dacă o poză arată ordinea lor pe zi, setează `has_order_screenshot: true` și **SORTEAZĂ `batch_quotes` strict în ordinea din acea listă** (`order_pos: 1, 2, 3...`). Aplică regula Wappy → `BV ISOFLEX` pe fiecare fișă Wappy!
  c) **Mai multe poze care sunt doar pagini/secțiuni ale ACELUIAȘI șantier (aceeași adresă/client):** păstrează `intent="create_quote"` cu suprafețele adunate.
{memory_block}{mode_block}"""


def _sanitize_start_time(val: Optional[str]) -> Optional[str]:
    """Returns HH:MM only if valid and between 06:00 and 20:00; strips invalid/midnight ('00:00') values."""
    if not val:
        return None
    m = re.match(r"^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*$", str(val))
    if not m:
        return None
    hh, mm = int(m.group(1)), int(m.group(2))
    if hh < 6 or hh > 20 or mm < 0 or mm > 59:
        return None
    return f"{hh:02d}:{mm:02d}"


def _next_free_team_slot_time(
    db: Session,
    org_id: str,
    target_date: Optional[date],
    team_id: Optional[str] = None,
    exclude_wo_id: Optional[str] = None,
) -> str:
    """
    Returns the earliest free consecutive full-hour Planning slot starting from 07:00
    (07:00, 08:00, 09:00, ...) for the given date & team so jobs always stack cleanly
    top-to-bottom per team.
    """
    if not target_date:
        return "07:00"
    try:
        q = db.query(WorkOrder.id, WorkOrder.start_time).filter(
            WorkOrder.organization_id == org_id,
            WorkOrder.start_date == target_date,
            WorkOrder.status.notin_(["deleted", "cancelled"]),
        )
        if team_id:
            q = q.filter(WorkOrder.assigned_team_id == team_id)
        else:
            q = q.filter(WorkOrder.assigned_team_id.is_(None))
        occupied_hours = set()
        for wid, st in q.all():
            if exclude_wo_id and str(wid) == str(exclude_wo_id):
                continue
            m_h = re.match(r"^(\d{1,2})", str(st or "").strip())
            if m_h:
                occupied_hours.add(int(m_h.group(1)))
        for h in range(7, 19):
            if h not in occupied_hours:
                return f"{h:02d}:00"
        return "18:00"
    except Exception:
        return "07:00"


def _apply_wappy_isoflex_normalization(extracted: dict, body: str = "") -> dict:
    """
    Deterministically normalizes any Wappy subcontracted work-sheet screenshot/message so it ALWAYS
    targets client 'BV ISOFLEX' (preferential tariffs) and defaults to 'quote' (Devize în așteptare),
    preserving the end-customer name, Wappy ref (P2xxxxx), and site contact phone in `notes`.
    """
    if not isinstance(extracted, dict):
        return extracted

    body_norm = _norm_cmd(body or "")
    # Explicit admin override skips automatic Wappy -> Isoflex mapping
    if re.search(r"\b(client\s+nou|clent\s+nou|nouveau\s+client|new\s+client|in\s+loc\s+de\s+isoflex)\b", body_norm):
        return extracted

    haystack = " ".join([
        str(extracted.get("notes") or ""),
        str(extracted.get("transcript") or ""),
        str(body or ""),
    ])
    is_wappy = bool(extracted.get("is_wappy_order") is True) or bool(
        re.search(r"\b(wappy|chape\s+flex\s+plus|team\s+victor\s+verbergt|P2\d{5})\b", haystack, flags=re.IGNORECASE)
    )
    if not is_wappy:
        return extracted

    cur_notes = str(extracted.get("notes") or "").strip()
    orig_client = str(extracted.get("client_name") or "").strip()
    orig_phone = str(extracted.get("client_phone") or "").strip()

    if orig_client and "isoflex" not in orig_client.lower():
        if orig_client.lower() not in cur_notes.lower():
            cur_notes = f"{cur_notes} | Client final Wappy: {orig_client}".strip(" |")
    if orig_phone:
        if orig_phone not in cur_notes:
            cur_notes = f"{cur_notes} | Tel șantier: {orig_phone}".strip(" |")

    if cur_notes:
        extracted["notes"] = cur_notes

    extracted["is_wappy_order"] = True
    extracted["client_name"] = "BV ISOFLEX"
    extracted["client_type"] = "juridica"
    extracted["force_new_client"] = False
    extracted["client_phone"] = None
    extracted["client_email"] = None
    extracted["client_company_vat"] = None

    # Preserve Wappy's suggested team/person name as a display-only hint (NEVER auto-assign a team!)
    wappy_hint = str(extracted.get("wappy_team_hint") or "").strip()
    if not wappy_hint:
        m_wt = re.search(r"(Team\s+[A-ZÀ-ÿ][A-Za-zÀ-ÿ0-9\s-]{1,35})", haystack)
        if m_wt:
            wappy_hint = re.sub(r"\s+", " ", m_wt.group(1)).strip(" -|:,.")
    if not wappy_hint:
        raw_tn_w = str(extracted.get("team_name") or "").strip()
        if raw_tn_w and not re.search(r"\b(badea|petrea|vasea|vitiok|echip[aă]\s*5|team\s*5)\b", body_norm):
            wappy_hint = raw_tn_w
    extracted["wappy_team_hint"] = wappy_hint or None

    # NEVER let Wappy's "Team Victor Verbergt" match a Davide Chape team (e.g. Vitiok)
    # unless the admin explicitly named a Davide Chape team in their message.
    explicit_team_in_body = bool(
        re.search(r"\b(badea|petrea|vasea|vitiok|echip[aă]\s*5|team\s*5)\b", body_norm)
    )
    if not explicit_team_in_body:
        extracted["team_name"] = None

    # NEVER let Wappy's "End: 18:00" / "End: 10:00" become start_time
    # unless the admin explicitly typed/dictated a time in their message.
    explicit_time_in_body = bool(
        re.search(r"\b\d{1,2}\s*[:h]\s*\d{2}\b|\b(?:ora|la)\s+\d{1,2}\b", body_norm)
    )
    if not explicit_time_in_body:
        extracted["start_time"] = None

    wants_direct_planning = bool(
        re.search(r"\b(direct\s+in\s+planning|pune\s+in\s+planning|programeaza|planifica)\b", body_norm)
    )
    if not wants_direct_planning:
        extracted["entry_mode"] = "quote"
        extracted["intent"] = "edit_draft" if str(extracted.get("intent") or "").strip().lower() == "edit_draft" else "create_quote"

    return extracted


def _is_no_outreach_client(client_name: Optional[str]) -> bool:
    """Hard permanent safety lock: NEVER send emails or WhatsApp messages to BV ISOFLEX."""
    return "isoflex" in str(client_name or "").lower()


def _extract_dev_ref_from_text(text: Optional[str]) -> Optional[str]:
    """Extracts a DEV reference from natural RO speech/text (e.g. 'DEV2027-0010', 'DEV0010', 'devizul 0010', 'devizul 10', or '0010')."""
    if not text:
        return None
    s = str(text)
    m = re.search(r"\b(DEV\d{4}-\d{3,5}|DEV-?\d{1,5})\b", s, flags=re.IGNORECASE)
    if m:
        return m.group(1).upper()
    m2 = re.search(r"\b(?:deviz(?:ul|ului)?|devis|num[aă]r(?:ul)?|nr\.?)\s*(?:nr\.?\s*)?#?(\d{1,5})\b", s, flags=re.IGNORECASE)
    if m2:
        return m2.group(1)
    # Zero-padded 3-4 digit quote number like '0010' or '017' (distinct from dates/surfaces)
    m3 = re.search(r"(?<![\d.,:-])\b(0\d{2,3})\b(?![\d.,:-])", s)
    if m3:
        return m3.group(1)
    return None


def _extract_discount_pct_from_text(text: Optional[str]) -> Optional[float]:
    """Deterministic fallback to extract a discount percentage (0..100) from RO/FR/NL/EN text/speech."""
    if not text:
        return None
    s = str(text)
    if re.search(r"\b(?:scoat[eă]|elimin[aă]|f[aă]r[aă]|anuleaz[aă]|zero|0\s*%?)\s+(?:la\s+|de\s+)?(?:discount(?:ul)?|reducere[a]?|remise|korting|rabatt)\b", s, flags=re.IGNORECASE):
        return 0.0
    if re.search(r"\b(?:discount(?:ul)?|reducere[a]?|remise|korting|rabatt)\s+(?:de\s+|la\s+)?0\s*%?\b", s, flags=re.IGNORECASE):
        return 0.0
    m = re.search(
        r"\b(?:discount(?:ul)?|discunt|reducere[a]?|remise|korting|rabatt)\s*(?:de\s+|la\s+|cu\s+|este\s+|of\s+|van\s+)?(\d{1,2}(?:[.,]\d{1,2})?)\s*%?",
        s,
        flags=re.IGNORECASE,
    )
    if not m:
        m = re.search(
            r"\b(\d{1,2}(?:[.,]\d{1,2})?)\s*%?\s*(?:la\s+sut[aă]\s+)?(?:discount|discunt|reducere|remise|korting|rabatt)\b",
            s,
            flags=re.IGNORECASE,
        )
    if m:
        try:
            v = float(m.group(1).replace(",", "."))
            if 0.0 <= v <= 100.0:
                return v
        except Exception:
            pass
    return None


def _extract_vat_rate_from_text(text: Optional[str]) -> Optional[float]:
    """Deterministic extractor for Belgian VAT rate overrides (0 / 6 / 21) from RO/FR/NL/EN text/speech."""
    if not text:
        return None
    s_norm = _norm_cmd(text)
    if re.search(
        r"\b(fara\s+tva|nu\s+aplic[aă]?\s+(?:tva|tva-?ul)|scoate\s+(?:tva|tva-?ul)|"
        r"elimin[aă]?\s+(?:tva|tva-?ul)|sans\s+tva|zonder\s+btw|no\s+vat|"
        r"tva\s*(?:de\s+|la\s+)?0\s*%?|0\s*%?\s*tva|btw\s*0\s*%?|autolichidare|autoliquidation)\b",
        s_norm,
    ):
        return 0.0
    if re.search(r"\b(?:tva|btw|vat)\s*(?:de\s+|la\s+)?6\s*%?\b|\b6\s*%?\s*(?:tva|btw|vat)\b", s_norm):
        return 6.0
    if re.search(r"\b(?:tva|btw|vat)\s*(?:de\s+|la\s+)?21\s*%?\b|\b21\s*%?\s*(?:tva|btw|vat)\b", s_norm):
        return 21.0
    return None


def _parse_json_loose(raw_text: str) -> Optional[dict]:
    if not raw_text:
        return None
    s = raw_text.strip()
    s = re.sub(r"^```(?:json)?\s*", "", s)
    s = re.sub(r"\s*```$", "", s)
    try:
        return json.loads(s)
    except Exception:
        m = re.search(r"\{[\s\S]*\}", s)
        if m:
            try:
                return json.loads(m.group(0))
            except Exception:
                return None
    return None


def extract_quote_from_message(
    text_body: str = "",
    audio_bytes: Optional[bytes] = None,
    audio_mime: str = "audio/ogg",
    image_bytes: Optional[bytes] = None,
    image_mime: str = "image/jpeg",
    extra_images: Optional[List[Tuple[bytes, str]]] = None,
    existing_draft: Optional[dict] = None,
    active_status: Optional[str] = None,
    available_teams: Optional[List[str]] = None,
    org_context: Optional[dict] = None,
    admin_name: str = "Iulian",
    chat_memory: Optional[dict] = None,
    suppress_greeting: bool = False,
) -> Optional[dict]:
    """Extracts structured intent & quote JSON from audio, 1..10 images (screenshots/business cards), and/or text using Gemini (with OpenAI fallback)."""
    from app.services.voice_assistant_skills import get_time_greeting_ro
    today_iso = get_local_today().isoformat()
    prompt = _build_extraction_prompt(
        today_iso,
        existing_draft=existing_draft,
        active_status=active_status,
        available_teams=available_teams,
        org_context=org_context,
        admin_name=admin_name,
        time_greeting=get_time_greeting_ro(),
        chat_memory=chat_memory,
        suppress_greeting=suppress_greeting,
    )
    gemini_key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    openai_key = (os.getenv("OPENAI_API_KEY") or "").strip()

    all_imgs: List[Tuple[bytes, str]] = []
    if image_bytes:
        all_imgs.append((image_bytes, image_mime or "image/jpeg"))
    for eb, em in (extra_images or []):
        if eb and len(all_imgs) < 10:
            all_imgs.append((eb, em or "image/jpeg"))

    # 1. Google Gemini Audio / Image(s) / Text (single native multimodal call!)
    if gemini_key:
        parts: List[dict] = [{"text": prompt}]
        if text_body and text_body.strip():
            parts.append({"text": f"MESAJ TEXT:\n{text_body.strip()}"})
        if audio_bytes:
            parts.append({
                "inline_data": {
                    "mime_type": audio_mime or "audio/ogg",
                    "data": base64.b64encode(audio_bytes).decode("utf-8"),
                }
            })
        if len(all_imgs) == 1:
            parts.append({
                "inline_data": {
                    "mime_type": all_imgs[0][1] or "image/jpeg",
                    "data": base64.b64encode(all_imgs[0][0]).decode("utf-8"),
                }
            })
        elif len(all_imgs) > 1:
            for idx_im, (ib, im) in enumerate(all_imgs, 1):
                parts.append({"text": f"IMAGINE {idx_im} din {len(all_imgs)}:"})
                parts.append({
                    "inline_data": {
                        "mime_type": im or "image/jpeg",
                        "data": base64.b64encode(ib).decode("utf-8"),
                    }
                })
        model_chain = get_preferred_gemini_models(gemini_key, prefer_pro=bool(all_imgs))
        saw_429 = False
        fatal_error_code: Optional[int] = None
        fatal_error_detail: str = ""

        def _call_gemini_once(m_name: str) -> Tuple[Optional[dict], int, str]:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{m_name}:generateContent?key={gemini_key}"
            gen_cfg: Dict[str, Any] = {
                "temperature": 0.1,
                "responseMimeType": "application/json",
            }
            # Disable hidden thinking tokens ONLY on gemini-2.5-flash for voice/text (faster + cheaper); never on Pro/Vision!
            if m_name == "gemini-2.5-flash" and not all_imgs:
                gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}
            resp = httpx.post(
                url,
                json={
                    "contents": [{"parts": parts}],
                    "generationConfig": gen_cfg,
                },
                timeout=75.0 if len(all_imgs) > 1 else 45.0,
            )
            if resp.status_code == 200:
                cands = resp.json().get("candidates") or []
                if cands:
                    txt_parts = [p.get("text", "") for p in (cands[0].get("content", {}).get("parts") or []) if isinstance(p, dict)]
                    parsed = _parse_json_loose("\n".join(txt_parts))
                    if isinstance(parsed, dict):
                        parsed["_model_used"] = m_name
                        _GEMINI_MODEL_CACHE["last_used"] = m_name
                        tr_ctx = _ACTIVE_CHANNEL_TRANSPORT.get()
                        if isinstance(tr_ctx, dict):
                            tr_ctx["last_model"] = m_name
                            if parsed.get("transcript"):
                                tr_ctx["last_transcript"] = str(parsed["transcript"])
                        logger.warning(f"[VoiceQuote] AI OK via {m_name}")
                        return parsed, 200, ""
            else:
                logger.warning(f"[VoiceQuote] Gemini {m_name} HTTP {resp.status_code}: {resp.text[:180]}")
            return None, resp.status_code, resp.text[:220]

        for model_name in model_chain:
            try:
                parsed, st_code, err_txt = _call_gemini_once(model_name)
                if parsed is not None:
                    return parsed
                # Abort immediately on billing/auth errors (402 credits depleted, 401/403 key error) — never waste 4 extra calls!
                if st_code in (402, 401, 403):
                    fatal_error_code = st_code
                    fatal_error_detail = err_txt
                    break
                if st_code == 429:
                    saw_429 = True
            except Exception as e:
                logger.warning(f"[VoiceQuote] Gemini {model_name} failed: {e}")

        # Single brief backoff retry on lightest model ONLY if Google returned transient 429 burst limit
        if not fatal_error_code and saw_429 and model_chain:
            try:
                time.sleep(1.5)
                retry_m = "gemini-2.5-flash" if "gemini-2.5-flash" in model_chain else model_chain[0]
                parsed, st_code, err_txt = _call_gemini_once(retry_m)
                if parsed is not None:
                    return parsed
                if st_code in (402, 401, 403):
                    fatal_error_code = st_code
                    fatal_error_detail = err_txt
            except Exception as e:
                logger.warning(f"[VoiceQuote] Gemini 429 retry failed: {e}")
            tr_ctx = _ACTIVE_CHANNEL_TRANSPORT.get()
            if isinstance(tr_ctx, dict):
                tr_ctx["rate_limited"] = True
        elif fatal_error_code:
            tr_ctx = _ACTIVE_CHANNEL_TRANSPORT.get()
            if isinstance(tr_ctx, dict):
                tr_ctx["ai_error_code"] = fatal_error_code
                tr_ctx["ai_error_detail"] = fatal_error_detail

    # 2. OpenAI fallback (Whisper transcription + gpt-4o-mini JSON extraction)
    if openai_key:
        combined_text = (text_body or "").strip()
        if audio_bytes:
            try:
                tr = httpx.post(
                    "https://api.openai.com/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {openai_key}"},
                    files={"file": ("voice.ogg", audio_bytes, audio_mime or "audio/ogg")},
                    data={"model": "whisper-1"},
                    timeout=30.0,
                )
                if tr.status_code == 200:
                    t_txt = tr.json().get("text", "").strip()
                    if t_txt:
                        combined_text = f"{combined_text}\n{t_txt}".strip()
            except Exception as e:
                logger.warning(f"[VoiceQuote] Whisper fallback failed: {e}")
        if combined_text:
            try:
                cr = httpx.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={"Authorization": f"Bearer {openai_key}", "Content-Type": "application/json"},
                    json={
                        "model": "gpt-4o-mini",
                        "temperature": 0.0,
                        "response_format": {"type": "json_object"},
                        "messages": [
                            {"role": "system", "content": prompt},
                            {"role": "user", "content": combined_text},
                        ],
                    },
                    timeout=25.0,
                )
                if cr.status_code == 200:
                    raw_c = cr.json()["choices"][0]["message"]["content"]
                    parsed = _parse_json_loose(raw_c)
                    if isinstance(parsed, dict):
                        if not parsed.get("transcript"):
                            parsed["transcript"] = combined_text
                        return parsed
            except Exception as e:
                logger.warning(f"[VoiceQuote] OpenAI extraction fallback failed: {e}")

    if fatal_error_code:
        return {"_ai_error": True, "code": fatal_error_code, "detail": fatal_error_detail}
    if saw_429:
        return {"_ai_error": True, "code": 429, "detail": "rate_limited"}
    return None


# ─── Pricing Computation + Romanian Verification Preview ─────────────────────
def _resolve_effective_pricing(db: Session, org_id: str, matched_client: Optional[Client]) -> Optional[PricingSetting]:
    if matched_client:
        cp = db.query(PricingSetting).filter(
            PricingSetting.organization_id == org_id,
            PricingSetting.client_id == matched_client.id,
        ).first()
        if cp:
            return cp
    return db.query(PricingSetting).filter(
        PricingSetting.organization_id == org_id,
        PricingSetting.client_id == None,
    ).first()


def compute_draft_pricing_and_volumes(
    db: Session,
    org_id: str,
    draft_data: dict,
    matched_client: Optional[Client],
    distance_km: float,
) -> Tuple[dict, list, dict]:
    """Calculates exact pricing & volumes via the Single Source of Truth (pricing_engine.py)."""
    pricing = _resolve_effective_pricing(db, org_id, matched_client)
    surfaces = [s for s in (draft_data.get("surfaces") or []) if float(s.get("surface") or 0) > 0]
    isolations = [i for i in (draft_data.get("isolations") or []) if float(i.get("surface") or 0) > 0]

    payload_dict = {
        "surfaces": surfaces,
        "isolations": isolations,
        "distance_km": distance_km,
        "work_type": draft_data.get("work_type") or "new",
        "client_type": draft_data.get("client_type") or (matched_client.client_type if matched_client and matched_client.client_type else "fizica"),
    }

    calc_res = {"total_net": 0.0, "truck_cost": 0.0}
    if pricing and (surfaces or isolations):
        from app.services.pricing_engine import calculate_quote_price
        calc_res = calculate_quote_price(payload_dict, pricing)

    total_net = round(float(calc_res.get("total_net") or 0.0), 2)
    truck_cost = round(float(calc_res.get("truck_cost") or 0.0), 2)

    c_type = payload_dict["client_type"]
    w_type = payload_dict["work_type"]
    explicit_vat = draft_data.get("vat_rate")
    if explicit_vat is not None and explicit_vat != "":
        try:
            vat_rate = max(0.0, min(30.0, float(explicit_vat)))
        except Exception:
            vat_rate = 0.0 if c_type in ("juridica", "pj") else (6.0 if w_type == "repair" else 21.0)
    elif pricing:
        if c_type in ("juridica", "pj"):
            vat_rate = float(pricing.vat_legal_entity if pricing.vat_legal_entity is not None else 0)
        else:
            vat_rate = float(pricing.vat_physical_repair if w_type == "repair" else pricing.vat_physical_new)
    else:
        vat_rate = 0.0 if c_type in ("juridica", "pj") else (6.0 if w_type == "repair" else 21.0)

    total_gross = round(total_net * (1.0 + vat_rate / 100.0), 2)

    # Build clean volumes list matching DevisOnline / PublicCalculator
    volumes = []
    for idx, s in enumerate(surfaces):
        lbl = f"Chape {idx + 1}" if len(surfaces) > 1 else "Chape"
        surf_val = float(s.get("surface") or 0)
        thick_val = float(s.get("thickness") or 6)
        volumes.append({
            "label": lbl,
            "quantity": surf_val,
            "unit": "m²",
            "thickness": thick_val,
            "has_foil": bool(s.get("has_foil")),
            "has_mesh": bool(s.get("has_mesh")),
            "has_duramint": True,
            "foil_surface": min(surf_val, float(s["foil_surface"])) if (s.get("has_foil") and s.get("foil_surface")) else None,
            "mesh_surface": min(surf_val, float(s["mesh_surface"])) if (s.get("has_mesh") and s.get("mesh_surface")) else None,
        })

    mand_asp = bool(getattr(pricing, "is_pur_aspiration_mandatory", False)) if pricing else False
    mand_niv = bool(getattr(pricing, "is_pur_niveller_mandatory", False)) if pricing else False
    mand_pon = bool(getattr(pricing, "is_pur_poncage_mandatory", False)) if pricing else False
    mand_pro = bool(getattr(pricing, "is_pur_protection_mandatory", False)) if pricing else False

    for idx, iso in enumerate(isolations):
        itype = str(iso.get("type") or "pur").lower()
        surf_val = float(iso.get("surface") or 0)
        thick_val = float(iso.get("thickness") or (3 if itype == "pur" else 5))
        if itype == "eps":
            lbl = f"Isolation EPS {idx + 1}" if len(isolations) > 1 else "Isolation EPS"
            volumes.append({
                "label": lbl,
                "quantity": surf_val,
                "unit": "m³",
                "thickness": thick_val,
                "volume_m3": round(surf_val * thick_val / 100.0, 2),
            })
        else:
            lbl = f"Isolation PUR {idx + 1}" if len(isolations) > 1 else "Isolation PUR"
            asp_on = bool(iso.get("isolation_pur_aspiration")) or mand_asp
            niv_on = bool(iso.get("isolation_pur_niveller")) or mand_niv
            pon_on = bool(iso.get("isolation_pur_poncage")) or mand_pon
            pro_on = bool(iso.get("isolation_pur_protection")) or mand_pro
            volumes.append({
                "label": lbl,
                "quantity": surf_val,
                "unit": "m²",
                "thickness": thick_val,
                "pur_aspiration": asp_on,
                "pur_niveller": niv_on,
                "pur_poncage": pon_on,
                "pur_protection": pro_on,
                "pur_aspiration_surface": min(surf_val, float(iso["pur_aspiration_surface"])) if (asp_on and iso.get("pur_aspiration_surface")) else None,
                "pur_niveller_surface": min(surf_val, float(iso["pur_niveller_surface"])) if (niv_on and iso.get("pur_niveller_surface")) else None,
                "pur_poncage_surface": min(surf_val, float(iso["pur_poncage_surface"])) if (pon_on and iso.get("pur_poncage_surface")) else None,
                "pur_protection_surface": min(surf_val, float(iso["pur_protection_surface"])) if (pro_on and iso.get("pur_protection_surface")) else None,
            })

    total_chape_surface = sum(float(s.get("surface") or 0) for s in surfaces)
    base_thresh = getattr(pricing, "base_large_threshold_sqm", 250) if pricing else 250
    extra_thresh = getattr(pricing, "extra_thickness_large_threshold_sqm", 250) if pricing else 250
    fiber_thresh = getattr(pricing, "fiber_large_threshold_sqm", 250) if pricing else 250
    from app.services.pur_pricing import normalize_pur_matrix, read_setting_pur_matrix
    saved_pur_m = read_setting_pur_matrix(db, pricing.id) if pricing else None

    prices_dict = {
        "base": getattr(pricing, "base_price_sqm_large", 12.0) if (pricing and total_chape_surface > base_thresh) else (pricing.base_price_sqm if pricing else 12.5),
        "base_price_sqm": pricing.base_price_sqm if pricing else 12.5,
        "base_large": getattr(pricing, "base_price_sqm_large", 12.0) if pricing else 12.0,
        "base_threshold": base_thresh,
        "extra": getattr(pricing, "extra_thickness_price_per_cm_large", 1.2) if (pricing and total_chape_surface > extra_thresh) else (pricing.extra_thickness_price_per_cm if pricing else 1.25),
        "extra_thickness_price_per_cm": pricing.extra_thickness_price_per_cm if pricing else 1.25,
        "extra_large": getattr(pricing, "extra_thickness_price_per_cm_large", 1.2) if pricing else 1.2,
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
        "useVat": bool(vat_rate > 0),
        "vat_type": int(vat_rate) if float(vat_rate).is_integer() else float(vat_rate),
        "vat_legal_entity": pricing.vat_legal_entity if pricing else 0,
        "vat_physical_new": pricing.vat_physical_new if pricing else 21,
        "vat_physical_repair": pricing.vat_physical_repair if pricing else 6,
        "surface_thresholds": pricing.surface_thresholds if pricing else [],
        "min_invoice_threshold_sqm": getattr(pricing, "min_invoice_threshold_sqm", 0) if pricing else 0,
        "min_invoice_fixed_price_under": getattr(pricing, "min_invoice_fixed_price_under", 0) if pricing else 0,
        "min_invoice_min_price_over": getattr(pricing, "min_invoice_min_price_over", 0) if pricing else 0,
        "pur_base_price_3cm": getattr(pricing, "pur_base_price_3cm", 14.70) if pricing else 14.70,
        "pur_step_price_up_to_10cm": getattr(pricing, "pur_step_price_up_to_10cm", 1.65) if pricing else 1.65,
        "pur_extra_price_above_10cm": getattr(pricing, "pur_extra_price_above_10cm", 1.80) if pricing else 1.80,
        "pur_surface_discount_step": getattr(pricing, "pur_surface_discount_step", -0.50) if pricing else -0.50,
        "pur_minimum_execution_price": getattr(pricing, "pur_minimum_execution_price", 1495.0) if pricing else 1495.0,
        "pur_opt_aspiration": getattr(pricing, "pur_opt_aspiration", 1.45) if saved_pur_m is not None else 1.45,
        "pur_opt_niveller": getattr(pricing, "pur_opt_niveller", 2.00) if saved_pur_m is not None else 2.00,
        "pur_opt_poncage": getattr(pricing, "pur_opt_poncage", 1.00) if saved_pur_m is not None else 1.00,
        "pur_opt_protection": getattr(pricing, "pur_opt_protection", 1.50) if pricing else 1.50,
        "pur_price_matrix": normalize_pur_matrix(saved_pur_m),
        "eps_volume_thresholds": getattr(pricing, "eps_volume_thresholds", []) if pricing else [],
    }
    # Apply requested discounts on draft if specified
    _d_chape = draft_data.get("discount_pct")
    _d_pur = draft_data.get("pur_discount_pct")
    _d_eps = draft_data.get("eps_discount_pct")
    if _d_chape is not None:
        try:
            d_val = max(0.0, min(100.0, float(_d_chape)))
            prices_dict["discount_pct"] = d_val
            if _d_pur is None and any(str(i.get("type") or "pur").lower() == "pur" for i in isolations):
                prices_dict["pur_discount_pct"] = d_val
            if _d_eps is None and any(str(i.get("type") or "").lower() == "eps" for i in isolations):
                prices_dict["eps_discount_pct"] = d_val
        except Exception:
            pass
    if _d_pur is not None:
        try:
            prices_dict["pur_discount_pct"] = max(0.0, min(100.0, float(_d_pur)))
        except Exception:
            pass
    if _d_eps is not None:
        try:
            prices_dict["eps_discount_pct"] = max(0.0, min(100.0, float(_d_eps)))
        except Exception:
            pass
    if any(float(prices_dict.get(k) or 0) > 0 for k in ("discount_pct", "pur_discount_pct", "eps_discount_pct")):
        # Recompute total_net accurately with discounts via pricing_engine
        try:
            from app.services.pricing_engine import calculate_quote_price
            calc_disc = calculate_quote_price(payload_dict, prices_dict)
            if calc_disc and float(calc_disc.get("total_net") or 0) > 0:
                total_net = round(float(calc_disc["total_net"]), 2)
                total_gross = round(total_net * (1.0 + vat_rate / 100.0), 2)
        except Exception:
            pass

    summary_num = {
        "total_net": total_net,
        "vat_rate": vat_rate,
        "total_gross": total_gross,
        "truck_cost": truck_cost,
        "distance_km": distance_km,
        "has_preferential_pricing": bool(matched_client and pricing and pricing.client_id == matched_client.id),
    }
    return summary_num, volumes, prices_dict


def format_romanian_preview(
    draft_data: dict,
    matched_client: Optional[Client],
    summary_num: dict,
    date_plan: Optional[dict],
    matched_team: Optional[Team] = None,
    available_teams: Optional[List[str]] = None,
    client_match_meta: Optional[dict] = None,
    admin_name: str = "Iulian",
    reply_intro: Optional[str] = None,
    is_update: bool = False,
) -> str:
    is_order_mode = bool(draft_data.get("approximate_date")) and (
        draft_data.get("entry_mode") == "order" or (matched_team is not None and draft_data.get("entry_mode") != "quote")
    )
    meta = client_match_meta or {}
    is_fuzzy_client = bool(matched_client and meta.get("match_type") == "fuzzy")
    spoken_c = meta.get("spoken_name")
    c_name = (matched_client.name if matched_client else None) or draft_data.get("client_name") or "Client necunoscut"
    if matched_client:
        c_badge = "Client existent"
        if is_fuzzy_client and spoken_c and _norm_cmd(spoken_c) != _norm_cmd(matched_client.name):
            c_badge += f" · potrivit din „{spoken_c}”"
        if summary_num.get("has_preferential_pricing"):
            c_badge += " · Tarife preferențiale"
    else:
        c_badge = "Client nou"
    phone = draft_data.get("client_phone") or (matched_client.phone if matched_client else None)
    email = draft_data.get("client_email") or (matched_client.email if matched_client else None)
    lang = (draft_data.get("client_language") or (matched_client.preferred_language if matched_client else None) or "fr").upper()
    addr = draft_data.get("resolved_address") or draft_data.get("site_address") or "—"
    gps_src = draft_data.get("gps_source_label")
    needs_gps = bool(draft_data.get("needs_gps_location") and not (draft_data.get("resolved_address") or draft_data.get("site_address")))
    dist_km = summary_num.get("distance_km") or 0
    w_type_lbl = "Renovare" if draft_data.get("work_type") == "repair" else "Construcție nouă"
    c_type_lbl = "Firmă (B2B)" if draft_data.get("client_type") in ("juridica", "pj") else "Persoană fizică"

    intro_line = (reply_intro or "").strip() or (
        f"Sigur, {admin_name}, am actualizat imediat! Verifică mai jos:"
        if is_update
        else (
            f"Da, {admin_name}, pregătesc imediat comanda! Verifică mai jos:"
            if is_order_mode
            else f"Da, {admin_name}, am notat tot pentru deviz! Verifică mai jos:"
        )
    )
    header_line = (
        "🗓️ *VERIFICĂ COMANDA* _(direct în Planning + Lista Devize după OK)_"
        if is_order_mode
        else "⏳ *VERIFICĂ DEVIZUL* _(în Devize în așteptare + Lista Devize după OK)_"
    )
    lines = [
        intro_line,
        header_line,
        "",
        f"👤 *{c_name}* ({c_badge})",
    ]
    if is_fuzzy_client:
        alt_names = meta.get("alternatives") or []
        alt_s = f" (Alte potriviri: {', '.join(alt_names)})" if alt_names else ""
        lines.append(
            f"🔎 *Confirmare client:* Am înțeles *{matched_client.name}*{alt_s}. Dacă e alt client, spune-mi numele corect (ex: _„nu, e client nou ...”_)."
        )
    lines.append(f"🏷️ {c_type_lbl} · {w_type_lbl} · Limbă client: *{lang}*")
    if matched_team or draft_data.get("team_name") or draft_data.get("start_time"):
        t_parts = []
        if matched_team:
            t_parts.append(f"👷 Echipă: *{matched_team.name}*")
        elif draft_data.get("team_name"):
            avail_s = f" (Disponibile: {', '.join(available_teams)})" if available_teams else ""
            t_parts.append(f"⚠️ Echipă nerecunoscută: _{draft_data['team_name']}_{avail_s}")
        if draft_data.get("start_time"):
            t_parts.append(f"⏰ Ora: *{draft_data['start_time']}*")
        lines.append(" · ".join(t_parts))
    elif draft_data.get("wappy_team_hint"):
        lines.append(f"👷 Sugestie Wappy: *{draft_data['wappy_team_hint']}* _(alege echipa din butoanele de mai jos)_")
    contact_parts = []
    if phone:
        contact_parts.append(f"📞 {phone}")
    if email:
        contact_parts.append(f"📧 {email}")
    if contact_parts:
        lines.append(" · ".join(contact_parts))

    if needs_gps:
        lines.append(
            "📍 *Locație GPS necesară:* Trimite locația din WhatsApp (*📎 → Locație → Locația actuală*) — o transform automat în adresa exactă!"
        )
    else:
        meta_addr_parts = []
        if dist_km > 0:
            meta_addr_parts.append(f"{dist_km:.0f} km")
        if gps_src:
            meta_addr_parts.append(gps_src)
        addr_suffix = f" ({' · '.join(meta_addr_parts)})" if meta_addr_parts else ""
        lines.append(f"📍 {addr}{addr_suffix}")

    for s in (draft_data.get("surfaces") or []):
        if float(s.get("surface") or 0) <= 0:
            continue
        opts = ["Fibre"]
        if s.get("has_mesh"):
            opts.append(f"Plasă ({s['mesh_surface']} m²)" if s.get("mesh_surface") else "Plasă")
        if s.get("has_foil"):
            opts.append(f"Folie ({s['foil_surface']} m²)" if s.get("foil_surface") else "Folie")
        sand_t = (float(s["surface"]) * float(s.get("thickness") or 6) * 16.0) / 1000.0
        lines.append(f"📐 *Chape:* {s['surface']:g} m² × {s.get('thickness', 6):g} cm (~{sand_t:.1f} T nisip) · {', '.join(opts)}")

    for iso in (draft_data.get("isolations") or []):
        if float(iso.get("surface") or 0) <= 0:
            continue
        itype = str(iso.get("type") or "pur").upper()
        iso_opts = []
        if itype == "PUR":
            if iso.get("isolation_pur_aspiration"):
                iso_opts.append("Aspirare")
            if iso.get("isolation_pur_niveller"):
                iso_opts.append("Laser")
            if iso.get("isolation_pur_poncage"):
                iso_opts.append(f"Ponçage ({iso['pur_poncage_surface']} m²)" if iso.get("pur_poncage_surface") else "Ponçage")
            if iso.get("isolation_pur_protection"):
                iso_opts.append("Protecție >1m")
        opt_s = f" · {', '.join(iso_opts)}" if iso_opts else ""
        lines.append(f"🧱 *Isolation {itype}:* {iso['surface']:g} m² × {iso.get('thickness', 3):g} cm{opt_s}")

    if date_plan:
        if date_plan["jobs_count"] == 0:
            lines.append(f"📅 *Data {date_plan['date_display']} ({date_plan['weekday_ro']}):* ✅ Zi liberă (0 lucrări planificate)")
        else:
            teams_s = f" — {', '.join(date_plan['teams'])}" if date_plan.get("teams") else ""
            lines.append(
                f"📅 *Data {date_plan['date_display']} ({date_plan['weekday_ro']}):* ⚠️ Deja *{date_plan['jobs_count']} lucrări* planificate "
                f"({date_plan['total_m2']:g} m² · {date_plan['total_sand_tons']:g} T nisip{teams_s})"
            )
        # Projected Grue check for the chosen team on that date BEFORE Iulian confirms
        if matched_team and not re.search(r"grue", str(matched_team.name or ""), re.IGNORECASE):
            draft_sand_t = sum(
                (float(s.get("surface") or 0) * float(s.get("thickness") or 6) * 16.0) / 1000.0
                for s in (draft_data.get("surfaces") or [])
                if float(s.get("surface") or 0) > 0
            )
            if draft_sand_t > 0:
                existing_t = float((date_plan.get("team_sand_tons") or {}).get(matched_team.id, 0.0))
                cap_t = float((date_plan.get("team_cap_map") or {}).get(matched_team.id, 18.0))
                proj_t = round(existing_t + draft_sand_t, 1)
                if proj_t > cap_t + 0.1:
                    lines.append(
                        f"⚠️ *Atenție Grue ({matched_team.name}):* ajunge la *{proj_t:g} T* / {cap_t:g} T (+{round(proj_t - cap_t, 1):g} T deficit)"
                    )
    elif draft_data.get("approximate_date"):
        lines.append(f"📅 *Data dorită:* {draft_data['approximate_date']}")

    if summary_num["total_net"] > 0:
        tr_note = f" (incl. transport {summary_num['truck_cost']:g} €)" if summary_num.get("truck_cost", 0) > 0 else ""
        lines.append(
            f"💶 *Estimat:* {summary_num['total_net']:,.2f} € HT · *{summary_num['total_gross']:,.2f} € TTC* (TVA {summary_num['vat_rate']:g}%){tr_note}"
        )

    missing = []
    if not phone:
        missing.append("telefon")
    if not email:
        missing.append("email")
    if not (draft_data.get("resolved_address") or draft_data.get("site_address")) and not needs_gps:
        missing.append("adresă")
    if missing:
        lines.append(f"⚠️ _Lipsesc:_ {', '.join(missing)}")

    if is_order_mode:
        lines.extend([
            "",
            "👉 *Răspunde (vocal sau text):*",
            "• *OK* (sau *OK Badea* / *OK 5*) — pune *direct în Planning + Lista Devize* și trimite PDF-ul",
            "• *ÎN AȘTEPTARE* — pune în *Devize în așteptare* (+ Lista Devize)",
            "• Sau trimite *vocal / text* cu ce modificăm (ex: _grosime 8 cm_, _mută pe 17 feb_, _echipa Badea_)",
            "• *ANULEAZĂ* — renunță",
        ])
    else:
        lines.extend([
            "",
            "👉 *Răspunde (vocal sau text):*",
            "• *OK* sau *ÎN AȘTEPTARE* — pune în *Devize în așteptare + Lista Devize* și trimite PDF-ul",
            "• *PLANNING* (sau *PLANNING Badea*) — pune *direct în Planning + Lista Devize*",
            "• Sau trimite *vocal / text* cu ce modificăm (ex: _grosime 8 cm_, _mută pe 17 feb_, _email ..._)",
            "• *ANULEAZĂ* — renunță",
        ])
    return "\n".join(lines)


# ─── Draft Persistence Helpers ───────────────────────────────────────────────
def _get_chat_memory(db: Session, group_id: str) -> dict:
    """Loads short-term conversational memory (last 30 min: last discussed WorkOrder + last 6 turns)."""
    try:
        row = db.execute(
            sqlt(
                "SELECT id, extracted_data FROM saas_app.voice_quote_drafts "
                "WHERE group_id = :gid AND status = 'chat_memory' "
                "  AND updated_at >= NOW() - INTERVAL '30 minutes' "
                "ORDER BY updated_at DESC LIMIT 1"
            ),
            {"gid": group_id},
        ).fetchone()
        if row and isinstance(row.extracted_data, dict):
            return dict(row.extracted_data)
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    return {"turns": []}


def _save_chat_memory(
    db: Session,
    org_id: str,
    group_id: str,
    user_text: str,
    bot_text: str,
    wo: Optional[WorkOrder] = None,
    checked_date: Optional[str] = None,
    pending_route_plan: Optional[dict] = None,
    clear_route_plan: bool = False,
    pending_modify_intent: Optional[dict] = None,
    clear_modify_intent: bool = False,
    last_generated_image_url: Optional[str] = None,
    mark_greeted: bool = False,
) -> None:
    """Persists rolling 6-turn conversation memory + last discussed WorkOrder/date/route + greeting timestamp."""
    try:
        mem = _get_chat_memory(db, group_id)
        turns = list(mem.get("turns") or [])
        if user_text and user_text.strip():
            turns.append({"role": "user", "text": user_text.strip()[:250]})
        if bot_text and bot_text.strip():
            turns.append({"role": "assistant", "text": bot_text.strip()[:250]})
        mem["turns"] = turns[-6:]
        if wo is not None:
            mem["last_wo_id"] = wo.id
            mem["last_quote_number"] = wo.quote_number
            mem["last_client_name"] = wo.client_name
        if checked_date:
            mem["last_checked_date"] = checked_date
        if pending_route_plan is not None:
            mem["pending_route_plan"] = pending_route_plan
        elif clear_route_plan:
            mem.pop("pending_route_plan", None)
        if pending_modify_intent is not None:
            mem["pending_modify_intent"] = pending_modify_intent
        elif clear_modify_intent:
            mem.pop("pending_modify_intent", None)
        if last_generated_image_url:
            mem["last_generated_image_url"] = str(last_generated_image_url)
        if mark_greeted or not mem.get("last_greeted_at"):
            mem["last_greeted_at"] = datetime.utcnow().isoformat()
        existing = db.execute(
            sqlt("SELECT id FROM saas_app.voice_quote_drafts WHERE group_id = :gid AND status = 'chat_memory' LIMIT 1"),
            {"gid": group_id},
        ).fetchone()
        if existing:
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET extracted_data = CAST(:ed AS jsonb), updated_at = NOW() WHERE id = :id"),
                {"ed": json.dumps(mem, ensure_ascii=False), "id": existing.id},
            )
        else:
            db.execute(
                sqlt(
                    "INSERT INTO saas_app.voice_quote_drafts "
                    "(id, organization_id, group_id, status, extracted_data) "
                    "VALUES (:id, :oid, :gid, 'chat_memory', CAST(:ed AS jsonb))"
                ),
                {"id": str(uuid.uuid4()), "oid": org_id, "gid": group_id, "ed": json.dumps(mem, ensure_ascii=False)},
            )
        db.commit()
    except Exception as e:
        try:
            db.rollback()
        except Exception:
            pass
        logger.debug(f"[VoiceQuote] save_chat_memory skipped: {e}")


def _is_greeting_suppressed(chat_memory: dict) -> bool:
    """Returns True if we already greeted within the last 4 hours (or have active turns)."""
    if chat_memory.get("turns"):
        return True
    lg = chat_memory.get("last_greeted_at")
    if lg:
        try:
            dt_g = datetime.fromisoformat(str(lg).replace("Z", ""))
            if (datetime.utcnow() - dt_g).total_seconds() < 4 * 3600:
                return True
        except Exception:
            pass
    return False


def _get_latest_active_draft(db: Session, group_id: str) -> Optional[dict]:
    # Inspect recent workflow rows (excluding chat_memory & recent_location) so an old `created_draft`
    # from earlier in the day is NEVER revived after newer actions (`sent_to_client`, `applied_modify`, `cancelled`).
    rows = db.execute(
        sqlt(
            "SELECT id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, work_order_id, updated_at "
            "FROM saas_app.voice_quote_drafts "
            "WHERE group_id = :gid AND status NOT IN ('chat_memory', 'recent_location') "
            "  AND updated_at >= NOW() - INTERVAL '4 hours' "
            "ORDER BY updated_at DESC, "
            "  CASE WHEN status IN ('pending_confirm', 'pending_modify', 'pending_send', 'pending_outreach', 'pending_batch_confirm') THEN 0 ELSE 1 END ASC, "
            "  created_at DESC "
            "LIMIT 6"
        ),
        {"gid": group_id},
    ).fetchall()
    now_utc = datetime.utcnow()
    seen_newer_completed = False
    for row in rows:
        st = str(row.status or "")
        if st in ("sent_to_client", "applied_modify", "cancelled"):
            seen_newer_completed = True
            continue
        if st not in ("pending_confirm", "pending_modify", "pending_send", "pending_outreach", "pending_batch_confirm", "created_draft"):
            continue
        # Never revive an older `created_draft`, `pending_send`, `pending_outreach`, `pending_modify` or `pending_batch_confirm` once a newer action already happened, or after 30 min
        if st in ("created_draft", "pending_send", "pending_outreach", "pending_modify", "pending_batch_confirm"):
            if seen_newer_completed:
                continue
            if row.updated_at:
                upd_naive = row.updated_at.replace(tzinfo=None) if getattr(row.updated_at, "tzinfo", None) else row.updated_at
                if (now_utc - upd_naive).total_seconds() > 1800:
                    continue
        ed = dict(row.extracted_data or {}) if isinstance(row.extracted_data, dict) else {}
        # Ignore zombie empty pending_confirm drafts (no client_name AND no client_phone AND no surfaces/isolations)
        if st == "pending_confirm":
            has_c = bool((ed.get("client_name") or "").strip() or (ed.get("client_phone") or "").strip())
            has_w = bool(
                any(float(s.get("surface") or 0) > 0 for s in (ed.get("surfaces") or []))
                or any(float(i.get("surface") or 0) > 0 for i in (ed.get("isolations") or []))
            )
            if not has_c and not has_w:
                continue
        return {
            "id": row.id,
            "organization_id": row.organization_id,
            "group_id": row.group_id,
            "sender_phone": row.sender_phone,
            "sender_name": row.sender_name,
            "status": st,
            "extracted_data": ed,
            "work_order_id": row.work_order_id,
        }
    return None


def _find_org_for_voice_group(db: Session, group_id: str) -> Optional[Tuple[str, str]]:
    """Returns (organization_id, allowed_phones_raw) if group_id matches an org's enabled voice_quote_group_id."""
    try:
        row = db.execute(
            sqlt(
                "SELECT id, COALESCE(voice_quote_allowed_phones, '') AS allowed "
                "FROM saas_app.organizations "
                "WHERE TRIM(COALESCE(voice_quote_group_id, '')) = :gid "
                "  AND COALESCE(voice_quote_enabled, TRUE) = TRUE "
                "LIMIT 1"
            ),
            {"gid": group_id.strip()},
        ).fetchone()
        if row:
            return str(row.id), str(row.allowed or "")
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    return None


async def _apply_work_order_modification(
    db: Session,
    org_id: str,
    group_id: str,
    sender_phone: str,
    sender_name: str,
    admin_name: str,
    wo_found: WorkOrder,
    mdata: dict,
    user_utterance: str = "",
    pending_draft_id: Optional[str] = None,
) -> dict:
    """Single source of truth for applying an approved WorkOrder modification (from pending_modify confirmation or explicit 1-tap UI card click)."""
    new_date = mdata.get("new_date") or None
    new_time = mdata.get("new_time") or None
    new_team_id = mdata.get("new_team_id") or None
    new_team_name = mdata.get("new_team_name") or None
    new_client_req = (mdata.get("new_client_name") or "").strip() or None
    new_vat_rate = mdata.get("vat_rate")
    has_disc_change = bool(mdata.get("has_disc_change"))
    ext_disc_pct = mdata.get("ext_disc_pct")
    ext_pur_disc = mdata.get("ext_pur_disc")
    ext_eps_disc = mdata.get("ext_eps_disc")
    only_chape_explicit = bool(mdata.get("only_chape_explicit"))
    new_address = (mdata.get("new_address") or "").strip() or None
    new_lat = mdata.get("new_lat")
    new_lng = mdata.get("new_lng")
    new_dist_km = float(mdata.get("new_dist_km") or 0.0)
    source_draft_id = mdata.get("source_draft_id") or None
    gps_source_label = mdata.get("gps_source_label") or None

    # Hard safety lock: NEVER modify completed, invoiced, or past-date work orders from AI Assistant
    if (
        str(wo_found.status or "").lower() == "completed"
        or bool(getattr(wo_found, "is_invoiced", False))
        or (wo_found.start_date and wo_found.start_date < get_local_today())
    ):
        if pending_draft_id:
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                {"id": pending_draft_id},
            )
            db.commit()
        d_lock = wo_found.start_date.strftime("%d.%m.%Y") if wo_found.start_date else "—"
        q_lock = wo_found.quote_number or wo_found.id[:8]
        blocked_msg = (
            f"🚫 {admin_name}, nu pot modifica din asistent lucrarea *{q_lock}* ({wo_found.client_name}) — "
            f"este deja finalizată, facturată sau dintr-o dată din trecut (*{d_lock}*). "
            f"Pentru corecții istorice, modifică direct din fișa lucrării."
        )
        send_whatsapp_group_text(group_id, blocked_msg)
        _save_chat_memory(db, org_id, group_id, user_utterance or "OK", blocked_msg, clear_modify_intent=True, mark_greeted=True)
        return {"status": "blocked_protected_work_order", "work_order_id": wo_found.id}

    if new_date and re.match(r"^\d{4}-\d{2}-\d{2}$", str(new_date)):
        try:
            if date.fromisoformat(str(new_date)) < get_local_today():
                if pending_draft_id:
                    db.execute(
                        sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                        {"id": pending_draft_id},
                    )
                    db.commit()
                q_past = wo_found.quote_number or wo_found.id[:8]
                d_past = date.fromisoformat(str(new_date)).strftime("%d.%m.%Y")
                past_msg = f"🚫 {admin_name}, nu pot muta lucrarea *{q_past}* pe o dată din trecut (*{d_past}*)."
                send_whatsapp_group_text(group_id, past_msg)
                _save_chat_memory(db, org_id, group_id, user_utterance or "OK", past_msg, clear_modify_intent=True, mark_greeted=True)
                return {"status": "blocked_past_date", "work_order_id": wo_found.id}
        except ValueError:
            pass

    new_tm = None
    if new_team_id:
        new_tm = db.query(Team).filter(Team.id == new_team_id, Team.organization_id == org_id).first()
    elif new_team_name:
        new_tm = match_team_by_name(db, org_id, new_team_name)

    changes = []

    # 0) Switch client on existing WorkOrder + recalculate on the new client's preferential tariffs (e.g. Isoflex)
    if new_client_req:
        old_cl_name = wo_found.client_name or "Client"
        old_cl_phone = (wo_found.client_phone or "").strip()
        old_cl_lang = wo_found.client_language or "fr"
        excl_ids = {str(wo_found.client_id)} if wo_found.client_id else set()
        matched_nc, _ = match_existing_client(
            db, org_id, {"client_name": new_client_req},
            exclude_client_ids=excl_ids, strict_only=True,
        )
        if matched_nc and _norm_cmd(matched_nc.name) == _norm_cmd(old_cl_name) and _norm_cmd(new_client_req) != _norm_cmd(old_cl_name):
            matched_nc = None
        if matched_nc:
            wo_found.client_id = matched_nc.id
            wo_found.client_name = matched_nc.name
            if matched_nc.phone:
                wo_found.client_phone = matched_nc.phone
            if matched_nc.email:
                wo_found.client_email = matched_nc.email
            if matched_nc.preferred_language:
                wo_found.client_language = matched_nc.preferred_language
            if old_cl_phone and old_cl_phone != (matched_nc.phone or "").strip():
                cur_notes = str(wo_found.notes or "").strip()
                if old_cl_phone not in cur_notes:
                    wo_found.notes = f"{cur_notes}\nContact șantier: {old_cl_phone}".strip()
        else:
            clean_new_name = re.sub(r"\s+", " ", new_client_req.strip())
            exact_other = (
                db.query(Client)
                .filter(
                    Client.organization_id == org_id,
                    func.lower(func.trim(Client.name)) == clean_new_name.lower(),
                )
                .first()
            )
            if exact_other and str(exact_other.id) not in excl_ids:
                matched_nc = exact_other
                wo_found.client_id = exact_other.id
                wo_found.client_name = exact_other.name
            else:
                new_cl = Client(
                    organization_id=org_id,
                    name=clean_new_name,
                    client_type=getattr(wo_found, "client_type", None) or "fizica",
                    preferred_language=old_cl_lang,
                )
                db.add(new_cl)
                db.flush()
                matched_nc = new_cl
                wo_found.client_id = new_cl.id
                wo_found.client_name = new_cl.name
                wo_found.client_language = old_cl_lang

        # Re-sync prices snapshot to the new client's tariff (Single Source of Truth)
        try:
            eff_ps = _resolve_effective_pricing(db, org_id, matched_nc)
            p_nc = dict(wo_found.prices or {}) if isinstance(wo_found.prices, dict) else {}
            if eff_ps:
                p_nc["base_price_sqm"] = float(eff_ps.base_price_sqm or 0)
                p_nc["base_price_sqm_large"] = float(getattr(eff_ps, "base_price_sqm_large", 0) or 0)
                p_nc["base_large_threshold_sqm"] = float(getattr(eff_ps, "base_large_threshold_sqm", 250) or 250)
                p_nc["extra_thickness_price_per_cm"] = float(eff_ps.extra_thickness_price_per_cm or 0)
                p_nc["fiber_price_sqm"] = float(eff_ps.fiber_price_sqm or 0)
                p_nc["metal_mesh_price_sqm"] = float(eff_ps.metal_mesh_price_sqm or 0)
                p_nc["plastic_foil_price_sqm"] = float(eff_ps.plastic_foil_price_sqm or 0)
                p_nc["forfait_price"] = float(eff_ps.forfait_price or 0)
                p_nc["forfait_threshold_sqm"] = float(eff_ps.forfait_threshold_sqm or 0)
                p_nc["truck_cost"] = float(eff_ps.truck_cost or 0)
            p_nc["quote_unsent_changes"] = True
            wo_found.prices = p_nc
            flag_modified(wo_found, "prices")
            from app.services.pdf_generator import _compute_pdf_data
            nc_pdf_data = _compute_pdf_data(wo_found, matched_nc, is_invoice=False)
            if nc_pdf_data:
                wo_found.estimated_price = f"{float(nc_pdf_data.get('total_net') or 0):.2f}"
                if isinstance(wo_found.proforma_data, dict):
                    pf_nc = dict(wo_found.proforma_data)
                    pf_nc["net"] = round(float(nc_pdf_data.get("total_net") or 0), 2)
                    pf_nc["vatAmount"] = round(float(nc_pdf_data.get("total_vat") or 0), 2)
                    pf_nc["totalGross"] = round(float(nc_pdf_data.get("total_gross") or 0), 2)
                    wo_found.proforma_data = pf_nc
                    flag_modified(wo_found, "proforma_data")
                changes.append(f"👤 Client schimbat: *{old_cl_name}* → *{wo_found.client_name}*")
                changes.append(
                    f"💶 Recalculat pe tariful clientului: *{nc_pdf_data['total_net']:,.2f} € HT* · "
                    f"*{nc_pdf_data['total_gross']:,.2f} € TTC* (TVA {nc_pdf_data['vat_percent']:g}%)"
                )
            else:
                changes.append(f"👤 Client schimbat: *{old_cl_name}* → *{wo_found.client_name}*")
        except Exception as nc_e:
            logger.error(f"[VoiceQuote] Client tariff recalc failed for {wo_found.id}: {nc_e}")
            changes.append(f"👤 Client schimbat: *{old_cl_name}* → *{wo_found.client_name}*")

    # 1) Apply discount changes (Chape / PUR / EPS) cleanly using the Single Source of Truth (prices + proforma_data + pdf_generator)
    disc_summary_data = None
    if has_disc_change:
        cl_disc = db.query(Client).filter(Client.id == wo_found.client_id).first() if wo_found.client_id else None
        vols_list = wo_found.volumes if isinstance(wo_found.volumes, list) else []
        has_chape_v = any(
            ("chape" in str(v.get("label", "")).lower() or "sapa" in str(v.get("label", "")).lower() or "apă" in str(v.get("label", "")).lower())
            and "isolation" not in str(v.get("label", "")).lower()
            for v in vols_list if isinstance(v, dict)
        )
        has_pur_v = any(
            "isolation" in str(v.get("label", "")).lower() and "pur" in str(v.get("label", "")).lower()
            for v in vols_list if isinstance(v, dict)
        )
        has_eps_v = any(
            "isolation" in str(v.get("label", "")).lower() and "eps" in str(v.get("label", "")).lower()
            for v in vols_list if isinstance(v, dict)
        )

        p_upd = dict(wo_found.prices or {}) if isinstance(wo_found.prices, dict) else {}
        applied_labels = []
        if ext_disc_pct is not None:
            if has_chape_v or (not has_pur_v and not has_eps_v):
                p_upd["discount_pct"] = ext_disc_pct
                applied_labels.append(f"Chape: {ext_disc_pct:g}%")
            if not only_chape_explicit:
                if has_pur_v and ext_pur_disc is None:
                    p_upd["pur_discount_pct"] = ext_disc_pct
                    applied_labels.append(f"PUR: {ext_disc_pct:g}%")
                if has_eps_v and ext_eps_disc is None:
                    p_upd["eps_discount_pct"] = ext_disc_pct
                    applied_labels.append(f"EPS: {ext_disc_pct:g}%")
        if ext_pur_disc is not None:
            p_upd["pur_discount_pct"] = ext_pur_disc
            applied_labels.append(f"PUR: {ext_pur_disc:g}%")
        if ext_eps_disc is not None:
            p_upd["eps_discount_pct"] = ext_eps_disc
            applied_labels.append(f"EPS: {ext_eps_disc:g}%")

        p_upd["quote_unsent_changes"] = True
        wo_found.prices = p_upd
        flag_modified(wo_found, "prices")

        if isinstance(wo_found.proforma_data, dict):
            pf_upd = dict(wo_found.proforma_data)
            pf_upd["discountPct"] = float(p_upd.get("discount_pct") or 0)
            pf_upd.pop("discountAmount", None)
            wo_found.proforma_data = pf_upd
            flag_modified(wo_found, "proforma_data")

        try:
            from app.services.pdf_generator import _compute_pdf_data
            disc_summary_data = _compute_pdf_data(wo_found, cl_disc, is_invoice=False)
            if disc_summary_data:
                wo_found.estimated_price = f"{float(disc_summary_data.get('total_net') or 0):.2f}"
                if isinstance(wo_found.proforma_data, dict):
                    pf_sync = dict(wo_found.proforma_data)
                    pf_sync["discountPct"] = float(disc_summary_data.get("discount_pct") or 0)
                    pf_sync["discountAmount"] = round(float(disc_summary_data.get("discount_amount") or 0), 2)
                    pf_sync["net"] = round(float(disc_summary_data.get("total_net") or 0), 2)
                    pf_sync["vatAmount"] = round(float(disc_summary_data.get("total_vat") or 0), 2)
                    pf_sync["totalGross"] = round(float(disc_summary_data.get("total_gross") or 0), 2)
                    wo_found.proforma_data = pf_sync
                    flag_modified(wo_found, "proforma_data")
        except Exception as recalc_e:
            logger.error(f"[VoiceQuote] Discount recalculation failed for {wo_found.id}: {recalc_e}")

        scope_txt = " · ".join(applied_labels) if applied_labels else f"{(ext_disc_pct or 0):g}%"
        changes.append(f"🏷️ Reducere aplicată: *{scope_txt}*")
        if disc_summary_data:
            changes.append(
                f"💶 Total nou: *{disc_summary_data['total_net']:,.2f} € HT* · "
                f"*{disc_summary_data['total_gross']:,.2f} € TTC* (TVA {disc_summary_data['vat_percent']:g}%)"
            )

    # 1a) Apply VAT rate override (e.g. 0% / "fără TVA", 6%, 21%)
    if new_vat_rate is not None and new_vat_rate != "":
        try:
            v_num = max(0.0, min(30.0, float(new_vat_rate)))
            v_clean = int(v_num) if v_num.is_integer() else v_num
            p_v = dict(wo_found.prices or {}) if isinstance(wo_found.prices, dict) else {}
            p_v["vat_type"] = v_clean
            p_v["useVat"] = bool(v_num > 0)
            p_v["quote_unsent_changes"] = True
            wo_found.prices = p_v
            flag_modified(wo_found, "prices")
            if isinstance(wo_found.proforma_data, dict):
                pf_v = dict(wo_found.proforma_data)
                pf_v["vatRate"] = v_clean
                wo_found.proforma_data = pf_v
                flag_modified(wo_found, "proforma_data")
            cl_vat = db.query(Client).filter(Client.id == wo_found.client_id).first() if wo_found.client_id else None
            from app.services.pdf_generator import _compute_pdf_data
            vat_pdf_data = _compute_pdf_data(wo_found, cl_vat, is_invoice=False)
            v_lbl = f"{v_clean}% (fără TVA)" if v_num == 0 else f"{v_clean}%"
            if vat_pdf_data:
                wo_found.estimated_price = f"{float(vat_pdf_data.get('total_net') or 0):.2f}"
                if isinstance(wo_found.proforma_data, dict):
                    pf_vs = dict(wo_found.proforma_data)
                    pf_vs["vatRate"] = v_clean
                    pf_vs["net"] = round(float(vat_pdf_data.get("total_net") or 0), 2)
                    pf_vs["vatAmount"] = round(float(vat_pdf_data.get("total_vat") or 0), 2)
                    pf_vs["totalGross"] = round(float(vat_pdf_data.get("total_gross") or 0), 2)
                    wo_found.proforma_data = pf_vs
                    flag_modified(wo_found, "proforma_data")
                changes.append(
                    f"🧾 TVA actualizat: *{v_lbl}* · Total: *{vat_pdf_data['total_net']:,.2f} € HT* · "
                    f"*{vat_pdf_data['total_gross']:,.2f} € TTC*"
                )
            else:
                changes.append(f"🧾 TVA actualizat: *{v_lbl}*")
        except Exception as vat_e:
            logger.error(f"[VoiceQuote] VAT update failed for {wo_found.id}: {vat_e}")

    # 1b) Apply Address / GPS update
    if new_address:
        wo_found.site_address = new_address
        if new_lat is not None:
            wo_found.site_latitude = new_lat
        if new_lng is not None:
            wo_found.site_longitude = new_lng
        cl_upd = db.query(Client).filter(Client.id == wo_found.client_id).first() if wo_found.client_id else None
        ed_upd = {}
        if source_draft_id:
            src_row = db.execute(
                sqlt("SELECT extracted_data FROM saas_app.voice_quote_drafts WHERE id = :id"),
                {"id": source_draft_id},
            ).fetchone()
            if src_row and isinstance(src_row.extracted_data, dict):
                ed_upd = dict(src_row.extracted_data)
        ed_upd.update({
            "site_address": new_address,
            "resolved_address": new_address,
            "site_latitude": new_lat,
            "site_longitude": new_lng,
            "distance_km": new_dist_km,
            "needs_gps_location": False,
        })
        if gps_source_label:
            ed_upd["gps_source_label"] = gps_source_label
        summary_upd, _, prices_upd = compute_draft_pricing_and_volumes(db, org_id, ed_upd, cl_upd, new_dist_km)
        if summary_upd["total_net"] > 0:
            wo_found.estimated_price = str(summary_upd["total_net"])
        wo_found.prices = prices_upd
        flag_modified(wo_found, "prices")
        if source_draft_id:
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET extracted_data = CAST(:ed AS jsonb), updated_at = NOW() WHERE id = :id"),
                {"ed": json.dumps(ed_upd, ensure_ascii=False), "id": source_draft_id},
            )
        km_s = f" ({new_dist_km:.0f} km)" if new_dist_km > 0 else ""
        changes.append(f"📍 Adresă actualizată: *{new_address}*{km_s}")
        changes.append(f"💶 Total recalculat: *{summary_upd['total_net']:,.2f} € HT* ({summary_upd['total_gross']:,.2f} € TTC)")

    # 2) Reversible internal Planning move (ZERO email/WhatsApp to client unless notify_client=True)
    old_date_s = wo_found.start_date.strftime("%d.%m.%Y") if wo_found.start_date else "neprogramat"
    date_or_team_changed = bool(new_date or new_tm)
    if new_date and re.match(r"^\d{4}-\d{2}-\d{2}$", str(new_date)):
        wo_found.start_date = date.fromisoformat(str(new_date))
        wo_found.approximate_date = str(new_date)
        if wo_found.status in ("draft", "pending", "confirmed"):
            wo_found.status = "planning"
    if new_tm:
        wo_found.assigned_team_id = new_tm.id
    if new_time:
        wo_found.start_time = str(new_time)
    elif date_or_team_changed or (wo_found.start_date and not wo_found.start_time):
        wo_found.start_time = _next_free_team_slot_time(
            db,
            org_id,
            wo_found.start_date,
            team_id=(str(wo_found.assigned_team_id) if wo_found.assigned_team_id else None),
            exclude_wo_id=str(wo_found.id),
        )

    if pending_draft_id:
        db.execute(
            sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'applied_modify', updated_at = NOW() WHERE id = :id"),
            {"id": pending_draft_id},
        )
    db.commit()
    db.refresh(wo_found)

    if new_date:
        dp_mod = get_date_planning_summary(db, org_id, new_date)
        d_lbl = f"{dp_mod['date_display']} ({dp_mod['weekday_ro']})" if dp_mod else new_date
        changes.append(f"📅 Mutat de pe {old_date_s} → *{d_lbl}* ({wo_found.start_time or '07:00'})")
    elif new_time:
        changes.append(f"⏰ Oră actualizată: *{new_time}*")
    if new_tm:
        changes.append(f"👷 Echipă: *{new_tm.name}*")
    elif new_team_name:
        changes.append(f"👷 Echipă: *{new_team_name}*")

    notify_footer = "\n🔕 _Modificare internă — NU s-a trimis niciun email sau WhatsApp clientului._"
    cl_not = db.query(Client).filter(Client.id == wo_found.client_id).first() if wo_found.client_id else None
    if mdata.get("notify_client"):
        if _is_no_outreach_client(wo_found.client_name or (cl_not.name if cl_not else "")):
            notify_footer = "\n🚫 _Pentru *BV ISOFLEX* nu se trimite niciodată email sau WhatsApp din asistent._"
        else:
            n_ch = str(mdata.get("notify_channels") or "both").lower()
            if n_ch not in ("both", "whatsapp", "email"):
                n_ch = "both"
            ps_cmd = "send_both" if n_ch == "both" else ("send_whatsapp" if n_ch == "whatsapp" else "send_email")
            ch_lbl = "WhatsApp și Email" if ps_cmd == "send_both" else ("WhatsApp" if ps_cmd == "send_whatsapp" else "Email")
            to_ph = (wo_found.client_phone or (cl_not.phone if cl_not else "") or "").strip()
            to_em = (wo_found.client_email or (cl_not.email if cl_not else "") or "").strip()
            c_parts = [p for p in [f"📞 {to_ph}" if to_ph else "", f"📧 {to_em}" if to_em else ""] if p]
            ps_id = str(uuid.uuid4())
            ps_payload = {
                "work_order_id": wo_found.id,
                "quote_number": wo_found.quote_number,
                "client_name": wo_found.client_name,
                "channels": ps_cmd,
            }
            db.execute(
                sqlt(
                    "INSERT INTO saas_app.voice_quote_drafts "
                    "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, work_order_id, created_at, updated_at) "
                    "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_send', CAST(:ed AS jsonb), :woid, clock_timestamp(), clock_timestamp())"
                ),
                {
                    "id": ps_id,
                    "oid": org_id,
                    "gid": group_id,
                    "sp": sender_phone[:60],
                    "sn": sender_name[:160],
                    "ed": json.dumps(ps_payload, ensure_ascii=False),
                    "woid": wo_found.id,
                },
            )
            db.commit()
            notify_footer = (
                "\n🔕 _Modificare internă — NU s-a trimis încă niciun email sau WhatsApp clientului._"
                + f"\n🔎 La *{wo_found.quote_number or ''} — {wo_found.client_name}*"
                + (f" ({' · '.join(c_parts)})" if c_parts else "")
                + f" — Confirmi să-l trimit clientului pe *{ch_lbl}*? Răspunde *DA* sau *ANULEAZĂ*."
            )

    header_where = "direct în Planning" if (new_date or new_tm or new_time) else "direct în deviz"
    done_mod_msg = (
        f"Gata, {admin_name}! ✅ Am actualizat *{wo_found.quote_number or ''} ({wo_found.client_name})* {header_where}:\n"
        + "\n".join(changes)
        + f"\n🔗 {_short_admin_wo_url(wo_found.id)}"
        + notify_footer
    )

    # Attach official PDF ONLY when explicitly requested (return_pdf=True)
    sent_with_pdf = False
    if mdata.get("return_pdf"):
        try:
            from app.services.pdf_generator import generate_quote_pdf
            pdf_new_p = await generate_quote_pdf(wo_found, cl_not)
            if pdf_new_p and os.path.exists(pdf_new_p):
                qno_m = wo_found.quote_number or "Devis"
                sent_with_pdf = bool(send_whatsapp_group_document(group_id, pdf_new_p, f"{qno_m}.pdf", done_mod_msg))
        except Exception as pdf_me:
            logger.error(f"[VoiceQuote] Updated PDF after modify_existing_order failed: {pdf_me}")
    if not sent_with_pdf:
        send_whatsapp_group_text(group_id, done_mod_msg)

    _save_chat_memory(
        db, org_id, group_id, user_utterance or "OK", done_mod_msg,
        wo=wo_found,
        checked_date=new_date if new_date else None,
        clear_modify_intent=True,
        mark_greeted=True,
    )
    return {"status": "applied_modify", "work_order_id": wo_found.id}


# ─── Main Async Entrypoint Called From UltraMsg or Telegram Webhook ──────────
async def handle_voice_quote_group_message(
    db: Session,
    group_id: str,
    sender_phone: str,
    sender_name: str,
    body: str = "",
    media_url: str = "",
    message_type: str = "chat",
    raw_data: Optional[dict] = None,
    override_org_id: Optional[str] = None,
    override_media_bytes: Optional[bytes] = None,
    override_media_mime: Optional[str] = None,
    override_extra_images: Optional[List[Tuple[bytes, str]]] = None,
) -> Optional[dict]:
    """
    Processes a message from the organization's configured Voice Quotes WhatsApp group OR Telegram Assistant chat.
    Returns None if `group_id` is NOT configured as a voice-quote group (so caller falls through to team handler).
    """
    ensure_voice_quote_schema(db)
    if override_org_id:
        org_id = str(override_org_id)
    else:
        org_match = _find_org_for_voice_group(db, group_id)
        if not org_match:
            return None

        org_id, allowed_raw = org_match
        if not is_sender_allowed(sender_phone, allowed_raw):
            return {"status": "ignored", "reason": "sender_not_whitelisted"}

    from app.services.voice_assistant_skills import (
        resolve_admin_first_name,
        get_org_assistant_context,
        format_date_schedule_smart_ro,
        handle_check_week,
        handle_check_free_teams,
        handle_check_client,
        handle_check_pending_quotes,
        handle_quick_price_estimate,
        handle_check_month_stats,
        handle_check_sand_stations,
        handle_check_weather,
        handle_daily_briefing,
        find_work_order_by_ref,
        format_work_order_status_ro,
        format_help_message_ro,
        strip_repeated_greeting,
        compute_optimal_day_route,
        build_route_plan_from_screenshot_order,
        find_duplicate_work_order,
        format_duplicate_wo_line,
        format_optimal_route_ro,
    )

    admin_name = resolve_admin_first_name(sender_name)
    active = _get_latest_active_draft(db, group_id)
    chat_memory = _get_chat_memory(db, group_id)
    suppress_greeting = _is_greeting_suppressed(chat_memory)
    org_ctx = get_org_assistant_context(db, org_id)
    available_teams = org_ctx.get("team_names") or get_active_team_names(db, org_id)

    # Extract WhatsApp swipe-to-reply quoted message text & any DEV number inside it!
    quoted_body = ""
    quoted_dev_num = None
    if isinstance(raw_data, dict):
        qmsg = raw_data.get("quotedMsg") or raw_data.get("quoted_msg")
        if isinstance(qmsg, dict):
            quoted_body = str(qmsg.get("body") or qmsg.get("caption") or "").strip()
        elif isinstance(qmsg, str):
            quoted_body = qmsg.strip()
        if quoted_body:
            m_qdev = re.search(r"\b(DEV\d{4}-\d{3,5}|DEV-?\d{3,5})\b", quoted_body, flags=re.IGNORECASE)
            if m_qdev:
                quoted_dev_num = m_qdev.group(1).upper()
            # Enrich chat_memory view for AI prompt with the exact message the user replied to
            chat_memory = dict(chat_memory)
            q_turns = list(chat_memory.get("turns") or [])
            q_turns.append({"role": "assistant", "text": f"[MESAJ CITAT / REPLY LA]: {quoted_body[:240]}"})
            chat_memory["turns"] = q_turns[-7:]
            if quoted_dev_num:
                chat_memory["last_quote_number"] = quoted_dev_num

    # ── Incoming WhatsApp Location / Live Location Pin (📎 -> Locație) ──
    if message_type in ("location", "live_location") or (isinstance(raw_data, dict) and raw_data.get("location") is not None):
        coords = extract_location_from_webhook(raw_data, body)
        if not coords:
            send_whatsapp_group_text(group_id, f"⚠️ {admin_name}, nu am putut citi coordonatele GPS din locația trimisă. Încearcă din nou.")
            return {"status": "location_parse_failed"}
        lat, lng = coords
        fmt_addr, lat, lng, dist_km = reverse_geocode_and_distance(db, org_id, lat, lng)

        if active and active["status"] == "pending_confirm":
            merged_loc = dict(active["extracted_data"] or {})
            merged_loc["site_address"] = fmt_addr
            merged_loc["resolved_address"] = fmt_addr
            merged_loc["site_latitude"] = lat
            merged_loc["site_longitude"] = lng
            merged_loc["distance_km"] = dist_km
            merged_loc["gps_source_label"] = "Locație WhatsApp"
            merged_loc["needs_gps_location"] = False
            merged_loc["use_current_location"] = False

            matched_client, client_match_meta = match_existing_client(db, org_id, merged_loc)
            summary_num, _, _ = compute_draft_pricing_and_volumes(db, org_id, merged_loc, matched_client, dist_km)
            date_plan = get_date_planning_summary(db, org_id, merged_loc.get("approximate_date"))
            matched_team = match_team_by_name(db, org_id, merged_loc.get("team_name")) if merged_loc.get("team_name") else None
            if matched_team and date_plan and matched_team.id not in (date_plan.get("team_cap_map") or {}):
                from app.services.site_logistics_service import resolve_team_vehicle, DEFAULT_TRUCK_SAND_CAPACITY_TONS
                veh = resolve_team_vehicle(db, matched_team)
                cap = float(veh.sand_capacity_tons) if (veh and getattr(veh, "sand_capacity_tons", None) and float(veh.sand_capacity_tons) > 0) else DEFAULT_TRUCK_SAND_CAPACITY_TONS
                date_plan.setdefault("team_cap_map", {})[matched_team.id] = cap

            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET extracted_data = CAST(:ed AS jsonb), updated_at = NOW() WHERE id = :id"),
                {"ed": json.dumps(merged_loc, ensure_ascii=False), "id": active["id"]},
            )
            db.commit()
            preview_msg = format_romanian_preview(
                merged_loc,
                matched_client,
                summary_num,
                date_plan,
                matched_team=matched_team,
                available_teams=available_teams,
                client_match_meta=client_match_meta,
                admin_name=admin_name,
                reply_intro=f"Perfect, {admin_name}, am preluat adresa exactă din locație și am recalculat! Verifică:",
                is_update=True,
            )
            send_whatsapp_group_text(group_id, preview_msg)
            return {"status": "location_attached_to_draft", "draft_id": active["id"], "address": fmt_addr}

        # If a quote was JUST created (status='created_draft') -> ALWAYS ask confirmation before overwriting address & recalculating!
        if active and active["status"] == "created_draft" and active.get("work_order_id"):
            wo_upd = db.query(WorkOrder).filter(
                WorkOrder.id == active["work_order_id"],
                WorkOrder.organization_id == org_id,
            ).first()
            if wo_upd:
                if (
                    str(wo_upd.status or "").lower() == "completed"
                    or bool(getattr(wo_upd, "is_invoiced", False))
                    or (wo_upd.start_date and wo_upd.start_date < get_local_today())
                ):
                    d_lock = wo_upd.start_date.strftime("%d.%m.%Y") if wo_upd.start_date else "—"
                    q_lock = wo_upd.quote_number or wo_upd.id[:8]
                    blocked_msg = (
                        f"🚫 {admin_name}, nu pot modifica din asistent lucrarea *{q_lock}* ({wo_upd.client_name}) — "
                        f"este deja finalizată, facturată sau dintr-o dată din trecut (*{d_lock}*)."
                    )
                    send_whatsapp_group_text(group_id, blocked_msg)
                    return {"status": "blocked_protected_work_order", "work_order_id": wo_upd.id}
                cl_upd = db.query(Client).filter(Client.id == wo_upd.client_id).first() if wo_upd.client_id else None
                ed_prev = dict(active.get("extracted_data") or {})
                ed_prev.update({
                    "site_address": fmt_addr,
                    "resolved_address": fmt_addr,
                    "site_latitude": lat,
                    "site_longitude": lng,
                    "distance_km": dist_km,
                    "gps_source_label": "Locație WhatsApp",
                    "needs_gps_location": False,
                })
                summary_upd, _, _ = compute_draft_pricing_and_volumes(db, org_id, ed_prev, cl_upd, dist_km)
                pm_id = str(uuid.uuid4())
                pm_data = {
                    "work_order_id": wo_upd.id,
                    "quote_number": wo_upd.quote_number,
                    "client_name": wo_upd.client_name,
                    "new_address": fmt_addr,
                    "new_lat": lat,
                    "new_lng": lng,
                    "new_dist_km": dist_km,
                    "source_draft_id": active["id"],
                    "gps_source_label": "Locație WhatsApp",
                }
                db.execute(
                    sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE group_id = :gid AND status = 'pending_modify'"),
                    {"gid": group_id},
                )
                db.execute(
                    sqlt(
                        "INSERT INTO saas_app.voice_quote_drafts "
                        "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, work_order_id, created_at, updated_at) "
                        "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_modify', CAST(:ed AS jsonb), :woid, clock_timestamp(), clock_timestamp())"
                    ),
                    {
                        "id": pm_id,
                        "oid": org_id,
                        "gid": group_id,
                        "sp": sender_phone[:60],
                        "sn": sender_name[:160],
                        "ed": json.dumps(pm_data, ensure_ascii=False),
                        "woid": wo_upd.id,
                    },
                )
                db.commit()
                qno = wo_upd.quote_number or wo_upd.id[:8]
                km_s = f" ({dist_km:.0f} km)" if dist_km > 0 else ""
                preview_addr_msg = (
                    f"🔎 *VERIFICĂ MODIFICAREA — {qno} ({wo_upd.client_name})*\n"
                    f"📍 Adresă nouă: *{fmt_addr}*{km_s}\n"
                    f"💶 Total recalculat: *{summary_upd['total_net']:,.2f} € HT* ({summary_upd['total_gross']:,.2f} € TTC)\n\n"
                    f"Confirmi modificarea? Răspunde *OK* sau *ANULEAZĂ*."
                )
                send_whatsapp_group_text(group_id, preview_addr_msg)
                _save_chat_memory(db, org_id, group_id, body or "Locație GPS", preview_addr_msg, wo=wo_upd, clear_route_plan=True, mark_greeted=True)
                return {"status": "pending_modify_address_confirmation", "work_order_id": wo_upd.id, "draft_id": pm_id}

        # No active pending draft yet -> store recent location for 15 min so next voice note uses it automatically!
        loc_payload = {
            "resolved_address": fmt_addr,
            "site_latitude": lat,
            "site_longitude": lng,
            "distance_km": dist_km,
        }
        db.execute(
            sqlt("DELETE FROM saas_app.voice_quote_drafts WHERE group_id = :gid AND status = 'recent_location'"),
            {"gid": group_id},
        )
        db.execute(
            sqlt(
                "INSERT INTO saas_app.voice_quote_drafts "
                "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data) "
                "VALUES (:id, :oid, :gid, :sp, :sn, 'recent_location', CAST(:ed AS jsonb))"
            ),
            {
                "id": str(uuid.uuid4()),
                "oid": org_id,
                "gid": group_id,
                "sp": sender_phone[:60],
                "sn": sender_name[:160],
                "ed": json.dumps(loc_payload, ensure_ascii=False),
            },
        )
        db.commit()
        km_txt = f" ({dist_km:.0f} km)" if dist_km > 0 else ""
        send_whatsapp_group_text(
            group_id,
            f"Am salvat locația, {admin_name}! 📍 *{fmt_addr}*{km_txt}\nTrimite acum mesajul vocal/text și folosesc automat această adresă (sau întreabă-mă cea mai apropiată stație de nisip).",
        )
        return {"status": "recent_location_saved", "address": fmt_addr}

    cmd, cmd_arg = detect_command(body) if message_type in ("chat", "text") else (None, None)

    # For voice notes, images (screenshots/business cards), contacts (vCard), or natural sentences, run extraction FIRST!
    extracted = None
    if cmd is None:
        audio_bytes = None
        audio_mime = "audio/ogg"
        image_bytes = None
        image_mime = "image/jpeg"

        # ── Incoming WhatsApp Contact Card (📎 -> Contact / vCard) ──
        if message_type in ("vcard", "multi_vcard") or (body and "BEGIN:VCARD" in str(body).upper()):
            vc_parsed = parse_incoming_vcard(body, raw_data)
            if vc_parsed:
                has_pend = bool(active and active["status"] == "pending_confirm")
                extracted = {
                    "intent": "edit_draft" if has_pend else "create_quote",
                    "is_quote_request": True,
                    "is_new_quote": not has_pend,
                    "client_name": vc_parsed.get("client_name"),
                    "client_phone": vc_parsed.get("client_phone"),
                    "client_email": vc_parsed.get("client_email"),
                    "site_address": vc_parsed.get("site_address"),
                    "transcript": f"Contact WhatsApp: {vc_parsed.get('client_name') or ''} {vc_parsed.get('client_phone') or ''}".strip(),
                }
            else:
                send_whatsapp_group_text(group_id, f"⚠️ Nu am putut citi contactul trimis — încearcă să copiezi numărul direct ca text.")
                return {"status": "vcard_parse_failed"}

        if not extracted and message_type in ("ptt", "audio", "voice"):
            if override_media_bytes:
                audio_bytes = override_media_bytes
                audio_mime = override_media_mime or "audio/ogg"
            elif media_url:
                try:
                    async with httpx.AsyncClient(timeout=25.0) as client_http:
                        r = await client_http.get(media_url)
                        r.raise_for_status()
                        audio_bytes = r.content
                        ct = r.headers.get("content-type", "")
                        if "mpeg" in ct or "mp3" in ct:
                            audio_mime = "audio/mpeg"
                        elif "mp4" in ct or "m4a" in ct:
                            audio_mime = "audio/mp4"
                        elif "wav" in ct:
                            audio_mime = "audio/wav"
                except Exception as dl_err:
                    logger.error(f"[VoiceQuote] Failed downloading audio: {dl_err}")
                    send_whatsapp_group_text(group_id, "⚠️ Nu am putut descărca mesajul vocal. Încearcă din nou sau scrie pe scurt.")
                    return {"status": "error", "reason": "audio_download_failed"}

        if not extracted and message_type in ("image", "document"):
            if override_media_bytes:
                image_bytes = override_media_bytes
                image_mime = override_media_mime or ("application/pdf" if message_type == "document" else "image/jpeg")
            elif media_url:
                try:
                    async with httpx.AsyncClient(timeout=25.0) as client_http:
                        r = await client_http.get(media_url)
                        r.raise_for_status()
                        image_bytes = r.content
                        ct = r.headers.get("content-type", "").lower()
                        if "png" in ct:
                            image_mime = "image/png"
                        elif "webp" in ct:
                            image_mime = "image/webp"
                        else:
                            image_mime = "image/jpeg"
                except Exception as dl_err:
                    logger.error(f"[VoiceQuote] Failed downloading image: {dl_err}")
                    send_whatsapp_group_text(group_id, "⚠️ Nu am putut descărca imaginea. Încearcă din nou.")
                    return {"status": "error", "reason": "image_download_failed"}

        if not extracted and not audio_bytes and not image_bytes and not (body or "").strip():
            return {"status": "ignored", "reason": "empty_message"}

        is_explicit_wappy_upload = bool(
            re.search(
                r"(?:^\s*wappy\s*(?:→|->)|\b(?:screen\s+wappy|capture\s+wappy|wappy[\s-]+screenshot)\b)",
                str(body or ""),
                flags=re.IGNORECASE,
            )
        )
        existing_for_merge = (
            None
            if is_explicit_wappy_upload
            else (
                active["extracted_data"]
                if (active and active["status"] in ("pending_confirm", "pending_modify", "pending_send", "pending_outreach"))
                else None
            )
        )
        # Fast zero-latency paths: (a) pasted phone number from Recent Calls, (b) pure client header text, (c) deterministic quick buttons & team/date moves
        if not extracted and not audio_bytes and not image_bytes and body and body.strip():
            extracted = _parse_phone_paste_shortcut(body, has_pending_draft=bool(active and active["status"] == "pending_confirm"))
        if not extracted and not audio_bytes and not image_bytes and body and body.strip():
            extracted = _parse_client_header_shortcut(body, has_pending_draft=bool(active and active["status"] == "pending_confirm"))
        if not extracted and not audio_bytes and not image_bytes and body and body.strip():
            extracted = _try_fast_deterministic_intent(
                body=body,
                active=active,
                chat_memory=chat_memory,
                available_teams=available_teams,
            )

        if not extracted:
            if (audio_bytes or image_bytes) and not (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or os.getenv("OPENAI_API_KEY")):
                send_whatsapp_group_text(
                    group_id,
                    f"⚠️ {admin_name}, mesajele vocale și pozele necesită cheia *GEMINI_API_KEY* configurată pe server.",
                )
                return {"status": "error", "reason": "missing_ai_api_key"}
            extracted = await asyncio.to_thread(
                extract_quote_from_message,
                text_body=body,
                audio_bytes=audio_bytes,
                audio_mime=audio_mime,
                image_bytes=image_bytes,
                image_mime=image_mime,
                extra_images=override_extra_images,
                existing_draft=existing_for_merge,
                active_status=None if is_explicit_wappy_upload else (active["status"] if active else None),
                available_teams=available_teams,
                org_context=org_ctx,
                admin_name=admin_name,
                chat_memory=chat_memory,
                suppress_greeting=suppress_greeting,
            )
        if not extracted:
            return {"status": "ignored", "reason": "extraction_empty"}

        if extracted.get("_ai_error"):
            err_code = int(extracted.get("code") or 0)
            if err_code == 402:
                err_reply = (
                    f"⚠️ {admin_name}, creditele Google AI Studio sunt epuizate (HTTP 402 — fără credit disponibil). "
                    f"Reîncarcă proiectul în https://aistudio.google.com/spend ca să revină comenzile vocale și pozele. "
                    f"(Butoanele rapide din aplicație funcționează în continuare fără Gemini.)"
                )
            elif err_code in (401, 403):
                err_reply = (
                    f"⚠️ {admin_name}, cheia Google Gemini API a fost respinsă (HTTP {err_code}). "
                    f"Verifică variabila GEMINI_API_KEY în Railway."
                )
            else:
                err_reply = (
                    f"⏳ {admin_name}, Google Gemini este momentan suprasolicitat (limită temporară HTTP {err_code or 429}). "
                    f"Încearcă din nou în 15–30 de secunde."
                )
            send_whatsapp_group_text(group_id, err_reply)
            return {"status": "ai_provider_error", "code": err_code}

        ai_intent = str(extracted.get("intent") or "").strip().lower()
        if ai_intent == "ignore":
            return {"status": "ignored", "reason": "not_a_quote_or_schedule_message"}

        # Sanitize bogus midnight/out-of-hours times (e.g. '00:00' from work-sheet photos)
        if "start_time" in extracted:
            extracted["start_time"] = _sanitize_start_time(extracted.get("start_time"))

        # Automatic rule: Wappy subcontracted work-sheet screenshots ALWAYS bill BV ISOFLEX (preferential tariffs) & go to Devize în așteptare
        if ai_intent == "batch_create_quotes" and isinstance(extracted.get("batch_quotes"), list) and len(extracted["batch_quotes"]) >= 2:
            norm_batch = []
            for b_item in extracted["batch_quotes"]:
                if not isinstance(b_item, dict):
                    continue
                if is_explicit_wappy_upload:
                    b_item["is_wappy_order"] = True
                norm_batch.append(_apply_wappy_isoflex_normalization(b_item, body or ""))
            extracted["batch_quotes"] = norm_batch
        elif ai_intent == "order_from_screenshot" and isinstance(extracted.get("ordered_jobs"), list) and len(extracted["ordered_jobs"]) >= 2:
            pass
        elif ai_intent in ("create_quote", "create_order", "edit_draft") or is_explicit_wappy_upload:
            extracted = _apply_wappy_isoflex_normalization(extracted, body or "")
            if is_explicit_wappy_upload:
                extracted["intent"] = "create_quote"
            ai_intent = str(extracted.get("intent") or ai_intent).strip().lower()

        # If admin replied to a message containing a DEV number, preserve it automatically
        if quoted_dev_num and not extracted.get("quote_number"):
            extracted["quote_number"] = quoted_dev_num

        user_utterance = extracted.get("transcript") or body or ""

        # Deterministic fallback for discount % in natural speech/text (e.g. "aplică discount de 20% la devizul 017")
        def _safe_opt_pct(val):
            if val is None or val == "":
                return None
            try:
                fv = float(str(val).replace("%", "").replace(",", ".").strip())
                return max(0.0, min(100.0, fv))
            except Exception:
                return None

        ext_disc_pct = _safe_opt_pct(extracted.get("discount_pct"))
        ext_pur_disc = _safe_opt_pct(extracted.get("pur_discount_pct"))
        ext_eps_disc = _safe_opt_pct(extracted.get("eps_discount_pct"))
        if ext_disc_pct is None and ext_pur_disc is None and ext_eps_disc is None:
            fb_disc = _extract_discount_pct_from_text(user_utterance)
            if fb_disc is not None:
                u_low_d = user_utterance.lower()
                if re.search(r"\bpur\b", u_low_d) and not re.search(r"\b(?:chape|[sșş]ap[aă]|total|tot|deviz)\b", u_low_d):
                    ext_pur_disc = fb_disc
                    extracted["pur_discount_pct"] = fb_disc
                elif re.search(r"\beps\b", u_low_d) and not re.search(r"\b(?:chape|[sșş]ap[aă]|total|tot|deviz)\b", u_low_d):
                    ext_eps_disc = fb_disc
                    extracted["eps_discount_pct"] = fb_disc
                else:
                    ext_disc_pct = fb_disc
                    extracted["discount_pct"] = fb_disc

        has_any_discount_req = (ext_disc_pct is not None or ext_pur_disc is not None or ext_eps_disc is not None)
        ext_vat_rate = _safe_opt_pct(extracted.get("vat_rate"))
        if ext_vat_rate is not None and ext_vat_rate > 30.0:
            ext_vat_rate = None
        if ext_vat_rate is None:
            fb_vat = _extract_vat_rate_from_text(user_utterance)
            if fb_vat is not None:
                ext_vat_rate = fb_vat
                extracted["vat_rate"] = fb_vat
        if re.search(r"\bpdf\b", user_utterance, flags=re.IGNORECASE):
            extracted["return_pdf"] = True

        # Check whether active pending_confirm draft ACTUALLY has work surfaces (not just a leftover empty client draft!)
        active_draft_has_items = bool(
            active
            and active["status"] == "pending_confirm"
            and isinstance(active.get("extracted_data"), dict)
            and (
                any(float(s.get("surface") or 0) > 0 for s in (active["extracted_data"].get("surfaces") or []))
                or any(float(i.get("surface") or 0) > 0 for i in (active["extracted_data"].get("isolations") or []))
            )
        )
        has_pending_quote_draft = active_draft_has_items
        ext_has_items = bool(
            any(float(s.get("surface") or 0) > 0 for s in (extracted.get("surfaces") or []))
            or any(float(i.get("surface") or 0) > 0 for i in (extracted.get("isolations") or []))
        )
        ext_has_schedule_change = bool(
            extracted.get("approximate_date") or extracted.get("check_date") or extracted.get("team_name") or extracted.get("start_time")
        )
        explicit_ref_now = quoted_dev_num or extracted.get("quote_number") or _extract_dev_ref_from_text(user_utterance)
        has_existing_target = bool(explicit_ref_now or chat_memory.get("last_wo_id") or (active and active.get("work_order_id")))

        # Guard A: Discount requested for an existing quote (or recently discussed quote when no real surface draft is open)
        # NEVER trap in empty draft, NEVER reply with fake assistant_chat, NEVER create a new draft!
        if has_any_discount_req and has_existing_target and not ext_has_items and (explicit_ref_now or not active_draft_has_items):
            ai_intent = "modify_existing_order"
            extracted["return_pdf"] = True
            if explicit_ref_now and not extracted.get("quote_number"):
                extracted["quote_number"] = explicit_ref_now
            # Clean up any leftover empty pending_confirm draft so it never blocks follow-ups
            if active and active["status"] == "pending_confirm" and not active_draft_has_items:
                db.execute(
                    sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                    {"id": active["id"]},
                )
                db.commit()
                active = None

        # Guard B: if admin says "Mută pe data de 2.01 devizul ăsta" (no real pending_confirm draft, no surfaces, no new client,
        # only a date/team/time change) -> route cleanly to modify_existing_order instead of creating a bogus "Client necunoscut" draft!
        if (
            ai_intent in ("edit_draft", "create_quote", "create_order")
            and not has_pending_quote_draft
            and not ext_has_items
            and not (extracted.get("client_name") and str(extracted.get("client_name")).strip() and not explicit_ref_now)
            and ext_has_schedule_change
            and has_existing_target
        ):
            ai_intent = "modify_existing_order"

        # Guard C: if admin says "în loc de SRL KRS CONCEPT pune Isoflex ca client" / "ca client pune-l Isoflex"
        # when NO pending_confirm draft with surfaces is open (e.g. order was already created!) -> switch client on existing order
        # instead of creating a bogus empty 0 m² draft!
        u_norm_c = _norm_cmd(user_utterance)
        cand_new_cl = (extracted.get("new_client_name") or extracted.get("client_name") or "").strip()
        if (
            ai_intent in ("edit_draft", "create_quote", "create_order")
            and not has_pending_quote_draft
            and not ext_has_items
            and cand_new_cl
            and has_existing_target
            and re.search(r"\b(in\s+loc\s+de|ca\s+client|schimba\s+client|pune\s*l?\s+ca\s+client|clientul\s+(?:e|este|sa\s+fie|pune))\b", u_norm_c)
        ):
            ai_intent = "modify_existing_order"
            extracted["new_client_name"] = cand_new_cl
            extracted["client_name"] = None
            if not extracted.get("source_date") and extracted.get("approximate_date"):
                extracted["source_date"] = extracted.get("approximate_date")
                extracted["approximate_date"] = None

        # ── Smart Read-Only Dispatch & Operations Intents (Instant Answers, Zero DB Writes) ──

        if ai_intent == "generate_image":
            disabled_img_msg = f"Generarea de imagini este dezactivată în aplicație pentru a evita costurile suplimentare — te pot ajuta cu devize, planning, mesaje către clienți, meteo și rapoarte."
            send_whatsapp_group_text(group_id, disabled_img_msg)
            _save_chat_memory(db, org_id, group_id, user_utterance, disabled_img_msg, mark_greeted=True)
            return {"status": "generate_image_disabled"}

        if ai_intent == "draft_client_outreach":
            out_client_q = (extracted.get("client_name") or "").strip()
            out_phone = (extracted.get("client_phone") or "").strip()
            out_email = (extracted.get("client_email") or "").strip()
            matched_c = None
            if out_client_q or out_phone or out_email:
                matched_c, _ = match_existing_client(db, org_id, {
                    "client_name": out_client_q or None,
                    "client_phone": out_phone or None,
                    "client_email": out_email or None,
                })
            # Fallback: look up recent WorkOrder if client has quotes but no Client profile
            if not matched_c and out_client_q:
                wo_c = db.query(WorkOrder).filter(
                    WorkOrder.organization_id == org_id,
                    WorkOrder.client_name.ilike(f"%{out_client_q}%"),
                    WorkOrder.status.notin_(["deleted", "cancelled"]),
                ).order_by(WorkOrder.created_at.desc()).first()
                if wo_c:
                    out_client_q = wo_c.client_name or out_client_q
                    out_phone = out_phone or (wo_c.client_phone or "").strip()
                    out_email = out_email or (wo_c.client_email or "").strip()

            final_name = (matched_c.name if matched_c else out_client_q) or ""
            final_phone = (out_phone or (matched_c.phone if matched_c else "") or "").strip()
            final_email = (out_email or (matched_c.email if matched_c else "") or "").strip()

            if _is_no_outreach_client(final_name) or _is_no_outreach_client(out_client_q):
                blocked_iso = "🚫 Pentru *BV ISOFLEX* nu se trimite niciodată email sau WhatsApp din asistent."
                send_whatsapp_group_text(group_id, blocked_iso)
                _save_chat_memory(db, org_id, group_id, user_utterance, blocked_iso, mark_greeted=True)
                return {"status": "blocked_no_outreach_client"}

            if not final_name and not final_phone and not final_email:
                ask_c = f"{admin_name}, spune-mi cui vrei să trimitem mesajul (numele clientului, telefonul sau adresa de email)."
                send_whatsapp_group_text(group_id, ask_c)
                _save_chat_memory(db, org_id, group_id, user_utterance, ask_c, mark_greeted=True)
                return {"status": "outreach_missing_client"}

            if not final_phone and not final_email:
                no_contact = f"⚠️ {admin_name}, l-am găsit pe *{final_name}*, dar nu are încă număr de telefon sau email salvat în fișa clientului. Scrie-mi telefonul/emailul lui și pregătesc imediat mesajul."
                send_whatsapp_group_text(group_id, no_contact)
                _save_chat_memory(db, org_id, group_id, user_utterance, no_contact, mark_greeted=True)
                return {"status": "outreach_missing_contact"}

            out_ch = str(extracted.get("outreach_channels") or "both").strip().lower()
            if out_ch not in ("both", "whatsapp", "email"):
                out_ch = "both"
            out_subj = (extracted.get("outreach_subject") or "Message de Davide Chape").strip()
            out_body = (extracted.get("outreach_message") or "").strip()
            if not out_body:
                out_body = f"Bonjour {final_name},\n\nToute l'équipe de Davide Chape vous souhaite de très joyeuses fêtes et une excellente année !\n\nCordialement,\nDavide Chape"

            attach_img_url = None
            wants_img = bool(extracted.get("outreach_attach_last_image")) or bool(
                re.search(r"\b(poza|poză|imagine|felicitare|card|carte|foto)\b", user_utterance, flags=re.IGNORECASE)
            )
            if wants_img and chat_memory.get("last_generated_image_url"):
                attach_img_url = str(chat_memory["last_generated_image_url"])

            po_id = str(uuid.uuid4())
            po_payload = {
                "client_id": matched_c.id if matched_c else None,
                "client_name": final_name or "Client",
                "to_phone": final_phone,
                "to_email": final_email,
                "subject": out_subj,
                "body_text": out_body,
                "channels": out_ch,
                "image_url": attach_img_url,
            }
            db.execute(
                sqlt(
                    "INSERT INTO saas_app.voice_quote_drafts "
                    "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, created_at, updated_at) "
                    "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_outreach', CAST(:ed AS jsonb), clock_timestamp(), clock_timestamp())"
                ),
                {
                    "id": po_id,
                    "oid": org_id,
                    "gid": group_id,
                    "sp": sender_phone[:60],
                    "sn": sender_name[:160],
                    "ed": json.dumps(po_payload, ensure_ascii=False),
                },
            )
            db.commit()

            ch_disp = "WhatsApp + Email" if out_ch == "both" else ("WhatsApp" if out_ch == "whatsapp" else "Email")
            preview_lines = [
                "✉️ *VERIFICĂ MESAJUL CĂTRE CLIENT*",
                "",
                f"👤 *Client:* {final_name or 'Client'}",
            ]
            if final_phone:
                preview_lines.append(f"📞 *WhatsApp:* {final_phone}")
            if final_email:
                preview_lines.append(f"📧 *Email:* {final_email}")
            preview_lines.append(f"🚀 *Canale:* {ch_disp}")
            preview_lines.append(f"📌 *Subiect email:* {out_subj}")
            if attach_img_url:
                preview_lines.append("🖼️ *Imagine atașată:* Imaginea generată anterior în chat")
            preview_lines.extend([
                "",
                f"💬 *Mesaj:*\n{out_body}",
                "",
                "Apasă *TRIMITE* (WhatsApp + Email), *TRIMITE WHATSAPP*, *TRIMITE EMAIL* sau *ANULEAZĂ*.",
            ])
            prev_out_msg = "\n".join(preview_lines)
            send_whatsapp_group_text(group_id, prev_out_msg)
            _save_chat_memory(db, org_id, group_id, user_utterance, prev_out_msg, mark_greeted=True)
            return {"status": "pending_outreach_confirmation", "draft_id": po_id}

        if ai_intent == "help":
            help_msg = format_help_message_ro(admin_name)
            if suppress_greeting:
                help_msg = strip_repeated_greeting(help_msg)
            send_whatsapp_group_text(group_id, help_msg)
            _save_chat_memory(db, org_id, group_id, user_utterance, help_msg, mark_greeted=True)
            return {"status": "help_sent"}

        if ai_intent == "assistant_chat":
            reply_txt = (extracted.get("reply_text") or "").strip()
            if reply_txt:
                if suppress_greeting:
                    reply_txt = strip_repeated_greeting(reply_txt)
                send_whatsapp_group_text(group_id, reply_txt)
                _save_chat_memory(db, org_id, group_id, user_utterance, reply_txt, mark_greeted=True)
                return {"status": "assistant_replied"}
            return {"status": "ignored", "reason": "empty_assistant_reply"}

        if ai_intent == "daily_briefing":
            b_date = extracted.get("check_date") or extracted.get("approximate_date")
            msg_brief = handle_daily_briefing(db, org_id, b_date, admin_name)
            send_whatsapp_group_text(group_id, msg_brief)
            _save_chat_memory(
                db,
                org_id,
                group_id,
                user_utterance,
                msg_brief,
                checked_date=b_date or get_local_today().isoformat(),
                mark_greeted=True,
            )
            return {"status": "daily_briefing_sent", "date": b_date or get_local_today().isoformat()}

        if ai_intent == "check_date":
            q_date = extracted.get("check_date") or extracted.get("approximate_date") or chat_memory.get("last_checked_date")
            date_plan = get_date_planning_summary(db, org_id, q_date)
            if not date_plan:
                send_whatsapp_group_text(group_id, f"{admin_name}, nu am prins data exactă — spune-mi ex: *„ce avem pe 18 februarie”* sau *„ce e mâine”*.")
                return {"status": "check_date_invalid"}
            filter_tm = match_team_by_name(db, org_id, extracted.get("team_name")) if extracted.get("team_name") else None
            msg_date = format_date_schedule_smart_ro(db, org_id, date_plan, admin_name, filter_team=filter_tm)
            send_whatsapp_group_text(group_id, msg_date)
            single_wo = None
            dp_jobs = date_plan.get("jobs") or []
            if len(dp_jobs) == 1 and dp_jobs[0].get("id"):
                single_wo = db.query(WorkOrder).filter(WorkOrder.id == dp_jobs[0]["id"]).first()
            _save_chat_memory(db, org_id, group_id, user_utterance, msg_date, wo=single_wo, checked_date=date_plan["date"], mark_greeted=True)
            return {"status": "checked_date", "date": date_plan["date"], "jobs_count": date_plan["jobs_count"]}

        if ai_intent == "optimize_day_route":
            q_date = extracted.get("check_date") or extracted.get("approximate_date") or chat_memory.get("last_checked_date")
            if not q_date:
                send_whatsapp_group_text(group_id, f"Pentru ce dată vrei să optimizez ordinea șantierelor (ex: *„10 noiembrie”* sau *„mâine”*)?")
                return {"status": "optimize_route_missing_date"}
            filter_tm = match_team_by_name(db, org_id, extracted.get("team_name")) if extracted.get("team_name") else None
            req_start_h = 7
            if extracted.get("start_time"):
                m_sh = re.match(r"^(\d{1,2})", str(extracted["start_time"]).strip())
                if m_sh:
                    req_start_h = max(6, min(18, int(m_sh.group(1))))
            route_plan = compute_optimal_day_route(db, org_id, q_date, filter_team=filter_tm, start_hour=req_start_h)
            msg_route = format_optimal_route_ro(route_plan, admin_name)
            send_whatsapp_group_text(group_id, msg_route)
            _save_chat_memory(
                db, org_id, group_id, user_utterance, msg_route,
                checked_date=q_date,
                pending_route_plan=route_plan if (route_plan and route_plan.get("updates")) else None,
                mark_greeted=True,
            )
            return {"status": "optimized_route", "date": q_date}

        if ai_intent == "apply_route_order":
            q_date = extracted.get("check_date") or extracted.get("approximate_date")
            assign_tm = match_team_by_name(db, org_id, extracted.get("team_name")) if extracted.get("team_name") else None
            req_start_h = 7
            if extracted.get("start_time"):
                m_sh = re.match(r"^(\d{1,2})", str(extracted["start_time"]).strip())
                if m_sh:
                    req_start_h = max(6, min(18, int(m_sh.group(1))))
            eff_date = q_date or chat_memory.get("last_checked_date")
            if eff_date and re.match(r"^\d{4}-\d{2}-\d{2}$", str(eff_date)):
                try:
                    eff_d_obj = date.fromisoformat(str(eff_date))
                except ValueError:
                    eff_d_obj = None
                if eff_d_obj and eff_d_obj < get_local_today():
                    past_msg = (
                        f"🚫 {admin_name}, nu pot modifica lucrări dintr-o dată din trecut (*{eff_d_obj.strftime('%d.%m.%Y')}*).\n"
                        f"Verifică data (ex: *04.01.2027*) și încearcă din nou."
                    )
                    send_whatsapp_group_text(group_id, past_msg)
                    _save_chat_memory(db, org_id, group_id, user_utterance, past_msg, mark_greeted=True)
                    return {"status": "blocked_past_date", "date": str(eff_date)}

            # Always recompute fresh with consecutive full-hour Planning slots (07:00, 08:00, 09:00...)
            # NEVER commit in bulk without explicit confirmation (OK / ANULEAZĂ)!
            rp = None
            if eff_date and (q_date or assign_tm or extracted.get("start_time")):
                rp = compute_optimal_day_route(db, org_id, eff_date, assign_all_to_team=assign_tm, start_hour=req_start_h)
            if not rp or not rp.get("updates"):
                rp = chat_memory.get("pending_route_plan")
            if not rp or not rp.get("updates"):
                if eff_date:
                    rp = compute_optimal_day_route(db, org_id, eff_date, assign_all_to_team=assign_tm, start_hour=req_start_h)
            if not rp or not rp.get("updates"):
                send_whatsapp_group_text(
                    group_id,
                    f"Nu am găsit lucrări active nefinalizate pe data cerută ca să le aranjez în Planning — spune-mi data exactă (ex: *„04.01.2027”*).",
                )
                return {"status": "apply_route_missing"}

            # Double-check resolved route plan date is not in the past
            if rp.get("date") and re.match(r"^\d{4}-\d{2}-\d{2}$", str(rp["date"])):
                try:
                    if date.fromisoformat(str(rp["date"])) < get_local_today():
                        past_msg2 = (
                            f"🚫 {admin_name}, nu pot modifica lucrări dintr-o dată din trecut (*{rp.get('date_display') or rp['date']}*).\n"
                            f"Verifică data și încearcă din nou."
                        )
                        send_whatsapp_group_text(group_id, past_msg2)
                        _save_chat_memory(db, org_id, group_id, user_utterance, past_msg2, clear_route_plan=True, mark_greeted=True)
                        return {"status": "blocked_past_date", "date": str(rp["date"])}
                except ValueError:
                    pass

            # Detect count mismatch warning (e.g. user said "toate cele 3 lucrări", but date has 9!)
            _WORD_NUM = {
                "doi": 2, "doua": 2, "două": 2,
                "trei": 3, "patru": 4, "cinci": 5, "sase": 6, "șase": 6,
                "sapte": 7, "șapte": 7, "opt": 8, "noua": 9, "nouă": 9,
            }
            m_cnt = re.search(
                r"\b(?:toate|cele)\s+(2|3|4|5|6|7|8|9|doi|dou[aă]|trei|patru|cinci|[sș]ase|[sș]apte|opt|nou[aă])\b",
                _norm_cmd(user_utterance or ""),
            )
            warn_cnt_line = ""
            if m_cnt:
                raw_c = m_cnt.group(1)
                mentioned_cnt = int(raw_c) if raw_c.isdigit() else _WORD_NUM.get(raw_c, 0)
                actual_cnt = len(rp["updates"])
                if mentioned_cnt and mentioned_cnt != actual_cnt:
                    warn_cnt_line = (
                        f"⚠️ *Atenție:* ai menționat *{mentioned_cnt} lucrări*, dar pe *{rp['date_display']}* sunt *{actual_cnt} lucrări* active!\n\n"
                    )

            team_note = f" și atribuire la *{rp['assigned_team_name']}*" if rp.get("assigned_team_name") else ""
            lines_prev = [
                warn_cnt_line + f"🔎 *CONFIRMARE PLANNING — {rp['date_display']} ({rp['weekday_ro']})*",
                f"Propun să aranjez *{len(rp['updates'])} lucrări* active{team_note}:",
                "",
            ]
            for grp in (rp.get("groups") or []):
                lines_prev.append(f"👷 *{grp['team_name']}:*")
                for it in grp["items"]:
                    km_s = f" · ~{it['leg_km']:g} km" if it.get("leg_km") is not None else ""
                    m2_s = f" · {it['m2']:g} m²" if it["m2"] > 0 else ""
                    q_tag = f" ({it['quote_number']})" if it.get("quote_number") else ""
                    lines_prev.append(f"{it['pos']}. *{it['suggested_time']}* — *{it['client_name']}*{q_tag} ({it['address']}{km_s}{m2_s})")
            lines_prev.append("\n👉 *Aranjează-le așa?* Răspunde *OK* pentru a aplica în Planning sau *ANULEAZĂ*.")
            prev_r = "\n".join(lines_prev)
            send_whatsapp_group_text(group_id, prev_r)
            _save_chat_memory(
                db, org_id, group_id, user_utterance, prev_r,
                checked_date=rp.get("date"),
                pending_route_plan=rp,
                mark_greeted=True,
            )
            return {"status": "pending_route_plan_confirmation", "date": rp.get("date"), "count": len(rp["updates"])}

        if ai_intent == "order_from_screenshot":
            ordered_jobs = [it for it in (extracted.get("ordered_jobs") or []) if isinstance(it, dict)]
            if len(ordered_jobs) < 1:
                send_whatsapp_group_text(group_id, f"{admin_name}, nu am reușit să citesc o listă clară de lucrări din poza trimisă.")
                return {"status": "screenshot_order_empty"}
            eff_date = extracted.get("check_date") or extracted.get("approximate_date") or chat_memory.get("last_checked_date")
            if not eff_date:
                ask_dt = (
                    f"{admin_name}, am citit *{len(ordered_jobs)} lucrări* din poză, dar nu apare data. "
                    f"Spune-mi pentru ce zi vrei să le aranjez (ex: *04.01.2027*)."
                )
                send_whatsapp_group_text(group_id, ask_dt)
                return {"status": "screenshot_order_missing_date"}
            if re.match(r"^\d{4}-\d{2}-\d{2}$", str(eff_date)):
                try:
                    eff_d_obj = date.fromisoformat(str(eff_date))
                except ValueError:
                    eff_d_obj = None
                if eff_d_obj and eff_d_obj < get_local_today():
                    past_msg = (
                        f"🚫 {admin_name}, nu pot modifica lucrări dintr-o dată din trecut (*{eff_d_obj.strftime('%d.%m.%Y')}*).\n"
                        f"Verifică data și încearcă din nou."
                    )
                    send_whatsapp_group_text(group_id, past_msg)
                    _save_chat_memory(db, org_id, group_id, user_utterance, past_msg, mark_greeted=True)
                    return {"status": "blocked_past_date", "date": str(eff_date)}

            explicit_team_in_body = bool(
                re.search(r"\b(badea|petrea|vasea|vitiok|echip[aă]\s*5|team\s*5)\b", _norm_cmd(body or ""))
            )
            assign_tm = match_team_by_name(db, org_id, extracted.get("team_name")) if (explicit_team_in_body and extracted.get("team_name")) else None
            rp = build_route_plan_from_screenshot_order(db, org_id, str(eff_date), ordered_jobs, assign_team=assign_tm, start_hour=7)
            if not rp or not rp.get("updates"):
                unm_lines = []
                for it in ordered_jobs[:8]:
                    lbl = it.get("address") or it.get("city") or it.get("client_name") or it.get("ref_code") or "—"
                    unm_lines.append(f"• {lbl}")
                nf_msg = (
                    f"{admin_name}, nu am găsit în Planning pe *{eff_date}* (și nici în *Devize în așteptare*) lucrările din poză:\n"
                    + "\n".join(unm_lines)
                    + "\n\nÎncarcă mai întâi pozele fișelor individuale (poți selecta mai multe odată + poza cu ordinea) ca să le creez și să le ordonez automat."
                )
                send_whatsapp_group_text(group_id, nf_msg)
                _save_chat_memory(db, org_id, group_id, user_utterance, nf_msg, checked_date=str(eff_date), mark_greeted=True)
                return {"status": "screenshot_order_no_matches", "date": str(eff_date)}

            team_note = f" · atribuite la *{rp['assigned_team_name']}*" if rp.get("assigned_team_name") else ""
            lines_sc = [
                f"🔎 *CONFIRMARE PLANNING DIN SCREENSHOT — {rp['date_display']} ({rp['weekday_ro']})*",
                f"Am potrivit *{len(rp['updates'])} lucrări* în ordinea din poză{team_note}:",
                "",
            ]
            for grp in (rp.get("groups") or []):
                lines_sc.append(f"👷 *{grp['team_name']}:*")
                for it in grp["items"]:
                    m2_s = f" · {it['m2']:g} m²" if it["m2"] > 0 else ""
                    q_tag = f" ({it['quote_number']})" if it.get("quote_number") else ""
                    pend_tag = " _[din așteptare]_" if it.get("from_pending") else ""
                    lines_sc.append(f"{it['pos']}. *{it['suggested_time']}* — *{it['client_name']}*{q_tag} ({it['address']}{m2_s}){pend_tag}")
            unmatched = rp.get("unmatched_items") or []
            if unmatched:
                lines_sc.append("")
                lines_sc.append(f"⚠️ *Nepotrivite din poză ({len(unmatched)}):*")
                for u_it in unmatched[:6]:
                    rf = f" ({u_it['ref_code']})" if u_it.get("ref_code") else ""
                    lines_sc.append(f"• {u_it['label']}{rf}")
            lines_sc.append("\n👉 *Aranjează-le așa?* Răspunde *OK* pentru a aplica în Planning sau *ANULEAZĂ*.")
            sc_msg = "\n".join(lines_sc)
            send_whatsapp_group_text(group_id, sc_msg)
            _save_chat_memory(
                db, org_id, group_id, user_utterance, sc_msg,
                checked_date=rp.get("date"),
                pending_route_plan=rp,
                mark_greeted=True,
            )
            return {"status": "pending_screenshot_order_confirmation", "date": rp.get("date"), "count": len(rp["updates"])}

        if ai_intent == "batch_create_quotes":
            raw_batch = [it for it in (extracted.get("batch_quotes") or []) if isinstance(it, dict)]
            valid_batch = []
            for idx_b, b_it in enumerate(raw_batch, 1):
                has_work_b = bool(
                    any(float(s.get("surface") or 0) > 0 for s in (b_it.get("surfaces") or []) if isinstance(s, dict))
                    or any(float(i.get("surface") or 0) > 0 for i in (b_it.get("isolations") or []) if isinstance(i, dict))
                )
                has_addr_b = bool((b_it.get("site_address") or "").strip())
                if not has_work_b and not has_addr_b:
                    continue
                b_it.setdefault("order_pos", idx_b)
                if b_it.get("ref_code"):
                    cur_n = str(b_it.get("notes") or "").strip()
                    if str(b_it["ref_code"]).lower() not in cur_n.lower():
                        b_it["notes"] = f"{cur_n} | Ref: {b_it['ref_code']}".strip(" |")
                valid_batch.append(b_it)
            valid_batch.sort(key=lambda x: int(x.get("order_pos") or 999))

            if len(valid_batch) == 1:
                extracted.update(valid_batch[0])
                extracted["intent"] = "create_quote"
                ai_intent = "create_quote"
            elif len(valid_batch) >= 2:
                default_date = extracted.get("approximate_date") or extracted.get("check_date")
                fresh_items = []
                duplicate_entries = []
                client_names_seen = []
                for pos_i, item in enumerate(valid_batch, 1):
                    item_date = item.get("approximate_date") or default_date
                    if item_date:
                        item["approximate_date"] = item_date
                    if not default_date and item_date:
                        default_date = item_date
                    addr_raw = (item.get("site_address") or "").strip()
                    dist_km_i = 0.0
                    if addr_raw:
                        fmt_addr_i, lat_i, lng_i, dist_km_i = geocode_and_distance(db, org_id, addr_raw)
                        if fmt_addr_i:
                            item["resolved_address"] = fmt_addr_i
                            item["site_address"] = fmt_addr_i
                            item["site_latitude"] = lat_i
                            item["site_longitude"] = lng_i
                            item["distance_km"] = dist_km_i
                    dup_i = find_duplicate_work_order(db, org_id, item)
                    if dup_i:
                        duplicate_entries.append((item, dup_i))
                        continue
                    matched_ci, _ = match_existing_client(db, org_id, item)
                    sum_i, _, _ = compute_draft_pricing_and_volumes(db, org_id, item, matched_ci, dist_km_i)
                    c_disp_i = (matched_ci.name if matched_ci else None) or item.get("client_name") or "Client"
                    if c_disp_i not in client_names_seen:
                        client_names_seen.append(c_disp_i)
                    surfs_i = [s for s in (item.get("surfaces") or []) if isinstance(s, dict) and float(s.get("surface") or 0) > 0]
                    isos_i = [s for s in (item.get("isolations") or []) if isinstance(s, dict) and float(s.get("surface") or 0) > 0]
                    tot_m2_i = sum(float(s.get("surface") or 0) for s in surfs_i) + sum(float(s.get("surface") or 0) for s in isos_i)
                    thick_i = float(surfs_i[0].get("thickness") or 6) if surfs_i else (float(isos_i[0].get("thickness") or 0) if isos_i else 0)
                    item["preview_net"] = round(float(sum_i.get("total_net") or 0), 2)
                    item["preview_gross"] = round(float(sum_i.get("total_gross") or 0), 2)
                    item["preview_client_name"] = c_disp_i
                    item["preview_m2"] = round(tot_m2_i, 1)
                    item["preview_thickness"] = thick_i
                    item["order_pos"] = len(fresh_items) + 1
                    fresh_items.append(item)

                # If ALL uploaded batch items already exist -> block completely (ZERO draft, ZERO duplicate!)
                if len(fresh_items) == 0 and duplicate_entries:
                    dup_lines = [f"🚫 *ATENȚIE — TOATE CELE {len(duplicate_entries)} LUCRĂRI DEJA EXISTĂ!*", "", "Nu am creat niciun duplicat:"]
                    for di_idx, (_, dup_d) in enumerate(duplicate_entries, 1):
                        dup_lines.append(f"{di_idx}. {format_duplicate_wo_line(dup_d)}")
                        dup_lines.append(f"   🔗 {_short_admin_wo_url(dup_d['work_order_id'])}")
                    dup_lines.extend(["", "Dacă vrei să modifici echipa sau data, folosește direct cardurile lucrărilor de mai jos."])
                    dup_all_msg = "\n".join(dup_lines)
                    send_whatsapp_group_text(group_id, dup_all_msg)
                    _save_chat_memory(db, org_id, group_id, user_utterance, dup_all_msg, wo=duplicate_entries[0][1]["wo"], mark_greeted=True)
                    return {"status": "duplicate_batch_all_blocked", "count": len(duplicate_entries)}

                dup_warn_prefix = ""
                if duplicate_entries:
                    dw_lines = [f"⚠️ *AM OPRIT {len(duplicate_entries)} DUPLICAT(E) — DEJA EXISTĂ:*"]
                    for _, dup_d in duplicate_entries:
                        dw_lines.append(f"• {format_duplicate_wo_line(dup_d)}")
                    dup_warn_prefix = "\n".join(dw_lines) + "\n\n"

                if len(fresh_items) == 1:
                    # Only 1 new item left after filtering duplicates -> fall through to single-quote preview
                    sole_it = fresh_items[0]
                    extracted.pop("batch_quotes", None)
                    extracted.pop("ordered_jobs", None)
                    extracted.update(sole_it)
                    if dup_warn_prefix:
                        extracted["reply_intro"] = dup_warn_prefix + (extracted.get("reply_intro") or "")
                    extracted["intent"] = "create_quote"
                    ai_intent = "create_quote"
                else:
                    normalized_items = fresh_items
                    batch_id = str(uuid.uuid4())
                    batch_payload = {
                        "items": normalized_items,
                        "has_order_screenshot": bool(extracted.get("has_order_screenshot")),
                        "default_date": default_date,
                        "team_name": extracted.get("team_name") if re.search(r"\b(badea|petrea|vasea|vitiok|echip[aă]\s*5|team\s*5)\b", _norm_cmd(body or "")) else None,
                        "is_wappy_batch": any(bool(it.get("is_wappy_order")) for it in normalized_items),
                    }
                    db.execute(
                        sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE group_id = :gid AND status = 'pending_batch_confirm'"),
                        {"gid": group_id},
                    )
                    db.execute(
                        sqlt(
                            "INSERT INTO saas_app.voice_quote_drafts "
                            "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, created_at, updated_at) "
                            "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_batch_confirm', CAST(:ed AS jsonb), clock_timestamp(), clock_timestamp())"
                        ),
                        {
                            "id": batch_id,
                            "oid": org_id,
                            "gid": group_id,
                            "sp": sender_phone[:60],
                            "sn": sender_name[:160],
                            "ed": json.dumps(batch_payload, ensure_ascii=False),
                        },
                    )
                    db.commit()

                    order_tag = " _(ordonate din poza de traseu)_" if batch_payload["has_order_screenshot"] else ""
                    date_lbl = default_date or "fără dată"
                    if default_date and re.match(r"^\d{4}-\d{2}-\d{2}$", str(default_date)):
                        try:
                            date_lbl = date.fromisoformat(str(default_date)).strftime("%d.%m.%Y")
                        except ValueError:
                            pass
                    clients_lbl = ", ".join(client_names_seen[:3])
                    lines_b = [
                        dup_warn_prefix + f"🔎 *VERIFICĂ LOTUL DE {len(normalized_items)} LUCRĂRI*{order_tag}",
                        f"📅 Data: *{date_lbl}* · 👤 Client: *{clients_lbl}*",
                        "",
                    ]
                    for i_b, it in enumerate(normalized_items, 1):
                        slot_s = f"{min(20, 6 + i_b):02d}:00"
                        addr_short = re.sub(r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(it.get("resolved_address") or it.get("site_address") or "—"), flags=re.IGNORECASE).strip()
                        hint_s = f" · _Sugestie Wappy: {it['wappy_team_hint']}_" if it.get("wappy_team_hint") else ""
                        th_s = f" ({it['preview_thickness']:g} cm)" if it["preview_thickness"] > 0 else ""
                        lines_b.append(
                            f"{i_b}. *{slot_s}* — *{it['preview_m2']:g} m²*{th_s} · {addr_short} · "
                            f"*{it['preview_net']:,.2f} € HT* ({it['preview_gross']:,.2f} € TTC){hint_s}"
                        )
                    lines_b.extend([
                        "",
                        f"👉 *Confirmi crearea celor {len(normalized_items)} devize?*",
                        f"• *ÎN AȘTEPTARE* — creează toate {len(normalized_items)} în *Devize în așteptare*",
                        f"• *PLANNING* (sau alege o echipă mai jos) — creează și aranjează toate {len(normalized_items)} în *Planning* (`07:00, 08:00, 09:00...`)",
                        "• *ANULEAZĂ* — renunță",
                    ])
                    batch_msg = "\n".join(lines_b)
                    send_whatsapp_group_text(group_id, batch_msg)
                    _save_chat_memory(db, org_id, group_id, user_utterance, batch_msg, clear_route_plan=True, mark_greeted=True)
                    return {"status": "pending_batch_confirmation", "count": len(normalized_items), "draft_id": batch_id}

        if ai_intent == "check_week":
            q_date = extracted.get("check_date") or extracted.get("approximate_date")
            msg_w = handle_check_week(db, org_id, q_date, admin_name)
            send_whatsapp_group_text(group_id, msg_w)
            _save_chat_memory(db, org_id, group_id, user_utterance, msg_w, mark_greeted=True)
            return {"status": "checked_week"}

        if ai_intent == "check_free_teams":
            q_date = extracted.get("check_date") or extracted.get("approximate_date")
            surfs = extracted.get("surfaces") or []
            need_m2 = float(surfs[0].get("surface") or 0) if surfs else None
            need_th = float(surfs[0].get("thickness") or 6) if surfs else None
            msg_f = handle_check_free_teams(db, org_id, q_date, need_m2, need_th, admin_name)
            send_whatsapp_group_text(group_id, msg_f)
            _save_chat_memory(db, org_id, group_id, user_utterance, msg_f, checked_date=q_date, mark_greeted=True)
            return {"status": "checked_free_teams"}

        if ai_intent == "check_client":
            msg_c = handle_check_client(db, org_id, extracted.get("client_name") or "", admin_name)
            send_whatsapp_group_text(group_id, msg_c)
            _save_chat_memory(db, org_id, group_id, user_utterance, msg_c, mark_greeted=True)
            return {"status": "checked_client"}

        if ai_intent == "check_pending_quotes":
            msg_p = handle_check_pending_quotes(db, org_id, admin_name)
            send_whatsapp_group_text(group_id, msg_p)
            _save_chat_memory(db, org_id, group_id, user_utterance, msg_p, mark_greeted=True)
            return {"status": "checked_pending_quotes"}

        if ai_intent == "quick_price_estimate":
            msg_q = handle_quick_price_estimate(db, org_id, extracted, admin_name)
            send_whatsapp_group_text(group_id, msg_q)
            _save_chat_memory(db, org_id, group_id, user_utterance, msg_q, mark_greeted=True)
            return {"status": "quick_price_sent"}

        if ai_intent == "check_month_stats":
            msg_m = handle_check_month_stats(db, org_id, extracted.get("target_month"), admin_name)
            send_whatsapp_group_text(group_id, msg_m)
            _save_chat_memory(db, org_id, group_id, user_utterance, msg_m, mark_greeted=True)
            return {"status": "checked_month_stats"}

        if ai_intent == "check_sand_stations":
            lat_s, lng_s = None, None
            loc_q = extracted.get("site_address")
            if extracted.get("use_current_location") or not loc_q:
                gps_loc = resolve_current_gps_location(db, org_id, group_id)
                if gps_loc:
                    lat_s, lng_s = gps_loc["lat"], gps_loc["lng"]
                    loc_q = gps_loc.get("address") or "locația ta"
            msg_s = handle_check_sand_stations(db, org_id, loc_q, lat_s, lng_s, admin_name)
            send_whatsapp_group_text(group_id, msg_s)
            _save_chat_memory(db, org_id, group_id, user_utterance, msg_s, mark_greeted=True)
            return {"status": "checked_sand_stations"}

        if ai_intent == "check_weather":
            lat_w, lng_w = None, None
            loc_w = extracted.get("site_address")
            if extracted.get("use_current_location") or not loc_w:
                gps_loc = resolve_current_gps_location(db, org_id, group_id)
                if gps_loc:
                    lat_w, lng_w = gps_loc["lat"], gps_loc["lng"]
                    loc_w = gps_loc.get("address") or loc_w
            w_date = extracted.get("check_date") or extracted.get("approximate_date")
            w_days = extracted.get("weather_days") or 2
            msg_wx = handle_check_weather(db, org_id, loc_w, w_date, days_count=w_days, admin_name=admin_name, lat=lat_w, lng=lng_w)
            send_whatsapp_group_text(group_id, msg_wx)
            _save_chat_memory(db, org_id, group_id, user_utterance, msg_wx, checked_date=w_date, mark_greeted=True)
            return {"status": "checked_weather"}

        if ai_intent == "check_work_order":
            wo_found = find_work_order_by_ref(db, org_id, extracted.get("quote_number") or _extract_dev_ref_from_text(user_utterance), extracted.get("client_name"))
            if not wo_found and chat_memory.get("last_wo_id"):
                wo_found = db.query(WorkOrder).filter(WorkOrder.id == chat_memory["last_wo_id"]).first()
            if not wo_found and active and active.get("work_order_id"):
                wo_found = db.query(WorkOrder).filter(WorkOrder.id == active["work_order_id"]).first()
            if not wo_found:
                send_whatsapp_group_text(group_id, f"{admin_name}, nu am găsit lucrarea cerută — spune-mi numărul *DEV* sau numele clientului.")
                return {"status": "work_order_not_found"}
            status_msg = format_work_order_status_ro(db, wo_found, admin_name)
            send_whatsapp_group_text(group_id, status_msg)
            _save_chat_memory(db, org_id, group_id, extracted.get("transcript") or body, status_msg, wo=wo_found)
            return {"status": "checked_work_order", "work_order_id": wo_found.id}

        if ai_intent == "get_quote_pdf":
            wo_found = find_work_order_by_ref(db, org_id, extracted.get("quote_number") or _extract_dev_ref_from_text(user_utterance), extracted.get("client_name"))
            if not wo_found and chat_memory.get("last_wo_id"):
                wo_found = db.query(WorkOrder).filter(WorkOrder.id == chat_memory["last_wo_id"]).first()
            if not wo_found and active and active.get("work_order_id"):
                wo_found = db.query(WorkOrder).filter(WorkOrder.id == active["work_order_id"]).first()
            if not wo_found:
                # Fallback: most recently created quote in this WhatsApp group (last 24h)
                row_last = db.execute(
                    sqlt(
                        "SELECT work_order_id FROM saas_app.voice_quote_drafts "
                        "WHERE group_id = :gid AND work_order_id IS NOT NULL "
                        "ORDER BY updated_at DESC LIMIT 1"
                    ),
                    {"gid": group_id},
                ).fetchone()
                if row_last and row_last.work_order_id:
                    wo_found = db.query(WorkOrder).filter(WorkOrder.id == row_last.work_order_id).first()
            if not wo_found:
                send_whatsapp_group_text(group_id, f"{admin_name}, nu am găsit devizul cerut ca să-ți trimit PDF-ul.")
                return {"status": "pdf_work_order_not_found"}
            cl_found = db.query(Client).filter(Client.id == wo_found.client_id).first() if wo_found.client_id else None
            try:
                from app.services.pdf_generator import generate_quote_pdf
                pdf_p = await generate_quote_pdf(wo_found, cl_found)
                if pdf_p and os.path.exists(pdf_p):
                    qno = wo_found.quote_number or "Devis"
                    pdf_cap = f"Sigur, {admin_name}! Uite PDF-ul oficial pentru *{qno}* ({wo_found.client_name or 'Client'}).\n🔗 {_short_admin_wo_url(wo_found.id)}"
                    sent_ok = send_whatsapp_group_document(group_id, pdf_p, f"{qno}.pdf", pdf_cap)
                    if sent_ok:
                        _save_chat_memory(db, org_id, group_id, extracted.get("transcript") or body, pdf_cap, wo=wo_found)
                        return {"status": "sent_existing_pdf", "work_order_id": wo_found.id}
            except Exception as pdf_e:
                logger.error(f"[VoiceQuote] On-demand PDF failed: {pdf_e}")
            send_whatsapp_group_text(group_id, f"⚠️ {admin_name}, nu am putut genera sau trimite PDF-ul pentru {wo_found.quote_number or wo_found.id}.")
            return {"status": "pdf_error"}

        if ai_intent == "modify_existing_order":
            explicit_qref = extracted.get("quote_number") or _extract_dev_ref_from_text(user_utterance)
            req_client = (extracted.get("client_name") or "").strip() or None
            new_client_req = (extracted.get("new_client_name") or "").strip() or None
            if (
                not new_client_req
                and req_client
                and chat_memory.get("last_wo_id")
                and _norm_cmd(req_client) != _norm_cmd(str(chat_memory.get("last_client_name") or ""))
                and re.search(r"\bmodific[aă]\b.*\b(?:pe\s+nume(?:le)?|in\s+nume(?:le)?|client(?:ul)?)\b", _norm_cmd(user_utterance))
            ):
                existing_req_wo = db.query(WorkOrder.id).filter(
                    WorkOrder.organization_id == org_id,
                    WorkOrder.status.notin_(["cancelled", "deleted"]),
                    func.lower(func.trim(WorkOrder.client_name)) == req_client.lower(),
                ).first()
                if not existing_req_wo:
                    new_client_req = req_client
                    req_client = None
            src_date_str = extracted.get("source_date") or None
            new_date = extracted.get("approximate_date") or extracted.get("check_date")
            new_time = extracted.get("start_time")
            new_tm = match_team_by_name(db, org_id, extracted.get("team_name")) if extracted.get("team_name") else None
            has_disc_change = (ext_disc_pct is not None or ext_pur_disc is not None or ext_eps_disc is not None)
            has_vat_change = (ext_vat_rate is not None)

            # Avoid overwriting start_date with the same checked date when only team/time/discount/client/VAT was requested
            if (
                not extracted.get("approximate_date")
                and new_date
                and chat_memory.get("last_checked_date") == new_date
                and (new_tm or new_time or has_disc_change or has_vat_change or new_client_req)
            ):
                new_date = None
            # When changing client on a specific day ("lucrarea de luni 4 ianuarie, pune Isoflex ca client"), treat the date as source_date!
            if new_client_req and not src_date_str and new_date and not re.search(r"\b(muta|reprogrameaza|pe\s+data\s+noua)\b", _norm_cmd(user_utterance)):
                src_date_str = new_date
                new_date = None

            pending_mod_snapshot = None
            if new_date or new_tm or new_time or has_disc_change or has_vat_change or new_client_req:
                pending_mod_snapshot = {
                    "approximate_date": new_date,
                    "start_time": new_time,
                    "team_name": new_tm.name if new_tm else extracted.get("team_name"),
                    "new_client_name": new_client_req,
                    "discount_pct": ext_disc_pct,
                    "pur_discount_pct": ext_pur_disc,
                    "eps_discount_pct": ext_eps_disc,
                    "vat_rate": ext_vat_rate,
                    "notify_client": bool(extracted.get("notify_client")),
                    "notify_channels": extracted.get("notify_channels"),
                }

            wo_found = None
            # 1. Explicit DEV / quote number ALWAYS wins unambiguously
            if explicit_qref:
                wo_found = find_work_order_by_ref(db, org_id, explicit_qref, None)

            # 2. Filter by source_date (from "de pe data de X" or just-checked Planning day) BEFORE guessing by client_name!
            if not wo_found and not explicit_qref:
                cand_src_date = src_date_str
                if not cand_src_date and chat_memory.get("last_checked_date") and (
                    chat_memory.get("last_checked_date") != new_date or new_tm or new_time or has_disc_change or new_client_req
                ):
                    cand_src_date = chat_memory.get("last_checked_date")
                if cand_src_date and re.match(r"^\d{4}-\d{2}-\d{2}$", str(cand_src_date)):
                    try:
                        sd_obj = date.fromisoformat(str(cand_src_date))
                        day_wos = db.query(WorkOrder).filter(
                            WorkOrder.organization_id == org_id,
                            WorkOrder.start_date == sd_obj,
                            WorkOrder.status.notin_(["cancelled", "deleted"]),
                        ).order_by(WorkOrder.start_time.asc().nullslast()).all()
                        if req_client:
                            rc_low = req_client.lower()
                            day_matches = [
                                w for w in day_wos
                                if rc_low in str(w.client_name or "").lower() or rc_low in str(w.title or "").lower()
                            ]
                        else:
                            day_matches = day_wos
                        if len(day_matches) == 1:
                            wo_found = day_matches[0]
                        elif len(day_matches) > 1:
                            c_lines = [f"{admin_name}, am găsit *{len(day_matches)} lucrări* pe *{sd_obj.strftime('%d.%m.%Y')}* — pe care vrei să o modificăm?"]
                            for i_c, cw in enumerate(day_matches[:6], 1):
                                c_m2 = sum(float(v.get("quantity") or 0) for v in (cw.volumes or []) if isinstance(v, dict)) if isinstance(cw.volumes, list) else float(cw.actual_surface_m2 or 0)
                                c_lines.append(f"{i_c}. *{cw.quote_number or cw.id[:8]}* — {cw.client_name} · {c_m2:g} m² · {cw.site_address or '—'}")
                            c_lines.append("\nSpune-mi numărul devizului (ex: *„0006”*) sau apasă direct pe echipa/data dorită mai jos.")
                            amb_msg = "\n".join(c_lines)
                            send_whatsapp_group_text(group_id, amb_msg)
                            _save_chat_memory(
                                db, org_id, group_id, user_utterance, amb_msg,
                                checked_date=cand_src_date,
                                pending_modify_intent=pending_mod_snapshot,
                                mark_greeted=True,
                            )
                            return {"status": "modify_ambiguous_date"}
                    except ValueError:
                        pass

            # 3. Check client_name across org — NEVER guess blindly if client has 2+ active quotes!
            if not wo_found and req_client:
                c_wos = db.query(WorkOrder).filter(
                    WorkOrder.organization_id == org_id,
                    WorkOrder.status.notin_(["cancelled", "deleted"]),
                    WorkOrder.client_name.ilike(f"%{req_client}%"),
                ).order_by(WorkOrder.start_date.desc().nullslast(), WorkOrder.created_at.desc()).limit(8).all()
                if len(c_wos) == 1:
                    wo_found = c_wos[0]
                elif len(c_wos) > 1:
                    # Prefer chat_memory.last_wo_id ONLY if it belongs to this client AND wasn't ambiguous
                    mem_wo = next((w for w in c_wos if chat_memory.get("last_wo_id") and w.id == chat_memory["last_wo_id"]), None)
                    if mem_wo and src_date_str is None:
                        wo_found = mem_wo
                    else:
                        c_lines = [f"{admin_name}, *{req_client}* are *{len(c_wos)} devize/lucrări* active — pe care vrei să o modificăm?"]
                        for i_c, cw in enumerate(c_wos[:6], 1):
                            d_s = cw.start_date.strftime("%d.%m.%Y") if cw.start_date else "în așteptare"
                            c_m2 = sum(float(v.get("quantity") or 0) for v in (cw.volumes or []) if isinstance(v, dict)) if isinstance(cw.volumes, list) else float(cw.actual_surface_m2 or 0)
                            c_lines.append(f"{i_c}. *{cw.quote_number or cw.id[:8]}* — {d_s} · {c_m2:g} m² · {cw.site_address or '—'}")
                        c_lines.append("\nSpune-mi numărul devizului (ex: *„mută 0006 pe 2 ianuarie”*).")
                        amb_msg = "\n".join(c_lines)
                        send_whatsapp_group_text(group_id, amb_msg)
                        _save_chat_memory(
                            db, org_id, group_id, user_utterance, amb_msg,
                            pending_modify_intent=pending_mod_snapshot,
                            mark_greeted=True,
                        )
                        return {"status": "modify_ambiguous_client"}

            if not wo_found and chat_memory.get("last_wo_id"):
                wo_found = db.query(WorkOrder).filter(WorkOrder.id == chat_memory["last_wo_id"]).first()
            if not wo_found and active and active.get("work_order_id"):
                wo_found = db.query(WorkOrder).filter(WorkOrder.id == active["work_order_id"]).first()
            if not wo_found:
                not_found_m = f"{admin_name}, nu am găsit lucrarea pe care vrei s-o modificăm — spune-mi numărul *DEV* sau numele clientului."
                send_whatsapp_group_text(group_id, not_found_m)
                _save_chat_memory(
                    db, org_id, group_id, user_utterance, not_found_m,
                    pending_modify_intent=pending_mod_snapshot,
                    mark_greeted=True,
                )
                return {"status": "modify_target_not_found"}

            # Hard safety lock: NEVER modify completed, invoiced, or past-date work orders from AI Assistant
            if (
                str(wo_found.status or "").lower() == "completed"
                or bool(getattr(wo_found, "is_invoiced", False))
                or (wo_found.start_date and wo_found.start_date < get_local_today())
            ):
                d_lock = wo_found.start_date.strftime("%d.%m.%Y") if wo_found.start_date else "—"
                q_lock = wo_found.quote_number or wo_found.id[:8]
                blocked_msg = (
                    f"🚫 {admin_name}, nu pot modifica din asistent lucrarea *{q_lock}* ({wo_found.client_name}) — "
                    f"este deja finalizată, facturată sau dintr-o dată din trecut (*{d_lock}*). "
                    f"Pentru corecții istorice, modifică direct din fișa lucrării."
                )
                send_whatsapp_group_text(group_id, blocked_msg)
                _save_chat_memory(db, org_id, group_id, user_utterance, blocked_msg, clear_modify_intent=True, mark_greeted=True)
                return {"status": "blocked_protected_work_order", "work_order_id": wo_found.id}

            # Cancel any lingering empty draft so subsequent messages stay clean
            if active and active["status"] == "pending_confirm" and not active_draft_has_items:
                db.execute(
                    sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                    {"id": active["id"]},
                )
                db.commit()

            if not new_date and not new_tm and not new_time and not has_disc_change and not has_vat_change and not new_client_req:
                send_whatsapp_group_text(group_id, f"{admin_name}, spune-mi ce vrei să modificăm la *{wo_found.quote_number or wo_found.client_name}* (ex: *schimbă clientul în Isoflex*, *fără TVA*, *discount 20%*, *mută pe 5 ianuarie* sau *echipa Badea*).")
                return {"status": "modify_missing_fields"}

            if new_date and re.match(r"^\d{4}-\d{2}-\d{2}$", str(new_date)):
                try:
                    if date.fromisoformat(str(new_date)) < get_local_today():
                        q_past = wo_found.quote_number or wo_found.id[:8]
                        d_past = date.fromisoformat(str(new_date)).strftime("%d.%m.%Y")
                        past_msg = f"🚫 {admin_name}, nu pot muta lucrarea *{q_past}* pe o dată din trecut (*{d_past}*)."
                        send_whatsapp_group_text(group_id, past_msg)
                        _save_chat_memory(db, org_id, group_id, user_utterance, past_msg, clear_modify_intent=True, mark_greeted=True)
                        return {"status": "blocked_past_date", "work_order_id": wo_found.id}
                except ValueError:
                    pass

            only_chape_explicit = bool(
                re.search(r"\b(?:doar\s+(?:la\s+|pe\s+)?(?:chape|[sșş]ap[aă])|numai\s+(?:la\s+|pe\s+)?(?:chape|[sșş]ap[aă]))\b", user_utterance.lower())
            )
            mdata = {
                "work_order_id": wo_found.id,
                "quote_number": wo_found.quote_number,
                "client_name": wo_found.client_name,
                "new_date": str(new_date) if new_date else None,
                "new_time": str(new_time) if new_time else None,
                "new_team_id": str(new_tm.id) if new_tm else None,
                "new_team_name": new_tm.name if new_tm else None,
                "new_client_name": new_client_req or None,
                "has_disc_change": bool(has_disc_change),
                "ext_disc_pct": ext_disc_pct,
                "ext_pur_disc": ext_pur_disc,
                "ext_eps_disc": ext_eps_disc,
                "only_chape_explicit": only_chape_explicit,
                "vat_rate": ext_vat_rate,
                "return_pdf": bool(extracted.get("return_pdf")),
                "notify_client": bool(extracted.get("notify_client")),
                "notify_channels": extracted.get("notify_channels"),
            }

            _raw_body_strip = (body or "").strip()
            is_explicit_ui_card_cmd = (
                audio_bytes is None
                and not has_disc_change
                and not has_vat_change
                and not new_client_req
                and not extracted.get("notify_client")
                and bool(re.match(
                    r"^(?:Pune\s+DEV\d{4}-\d{3,5}\s+la\s+Echipa\s+[A-Za-z0-9À-ÿ_-]{1,24}|Mut[aă]\s+DEV\d{4}-\d{3,5}\s+pe\s+\d{2}\.\d{2}\.\d{4})$",
                    _raw_body_strip,
                    flags=re.IGNORECASE,
                ))
            )

            if is_explicit_ui_card_cmd:
                return await _apply_work_order_modification(
                    db, org_id, group_id, sender_phone, sender_name, admin_name,
                    wo_found, mdata, user_utterance=user_utterance,
                )

            # ALL voice notes, WhatsApp commands, and free-text AI requests MUST ask confirmation first!
            preview_changes = []
            if new_client_req:
                excl_p = {str(wo_found.client_id)} if wo_found.client_id else set()
                matched_nc_p, _ = match_existing_client(
                    db, org_id, {"client_name": new_client_req},
                    exclude_client_ids=excl_p, strict_only=True,
                )
                if matched_nc_p and _norm_cmd(matched_nc_p.name) == _norm_cmd(wo_found.client_name or "") and _norm_cmd(new_client_req) != _norm_cmd(wo_found.client_name or ""):
                    matched_nc_p = None
                nc_lbl = matched_nc_p.name if matched_nc_p else new_client_req
                preview_changes.append(f"👤 Client: *{wo_found.client_name or 'Client'}* → *{nc_lbl}*")
            if has_vat_change:
                cur_prices_p = wo_found.prices if isinstance(wo_found.prices, dict) else {}
                old_vat_p = cur_prices_p.get("vat_type")
                if old_vat_p in (None, ""):
                    old_vat_lbl = "standard"
                else:
                    old_vat_lbl = f"{float(old_vat_p):g}%"
                new_vat_lbl = f"{ext_vat_rate:g}% (fără TVA)" if ext_vat_rate == 0 else f"{ext_vat_rate:g}%"
                preview_changes.append(f"🧾 TVA: *{old_vat_lbl}* → *{new_vat_lbl}*")
            if has_disc_change:
                disc_parts = []
                if ext_disc_pct is not None:
                    disc_parts.append(f"{'Chape' if only_chape_explicit else 'General'}: {ext_disc_pct:g}%")
                if ext_pur_disc is not None:
                    disc_parts.append(f"PUR: {ext_pur_disc:g}%")
                if ext_eps_disc is not None:
                    disc_parts.append(f"EPS: {ext_eps_disc:g}%")
                disc_lbl = " · ".join(disc_parts) if disc_parts else "modificare reducere"
                preview_changes.append(f"🏷️ Reducere propusă: *{disc_lbl}*")
            old_date_s = wo_found.start_date.strftime("%d.%m.%Y") if wo_found.start_date else "neprogramat"
            if new_date:
                dp_prev = get_date_planning_summary(db, org_id, new_date)
                d_lbl_prev = f"{dp_prev['date_display']} ({dp_prev['weekday_ro']})" if dp_prev else new_date
                preview_changes.append(f"📅 Dată: *{old_date_s}* → *{d_lbl_prev}*")
            if new_time:
                preview_changes.append(f"⏰ Oră: *{wo_found.start_time or '07:00'}* → *{new_time}*")
            if new_tm:
                old_tm_obj = db.query(Team).filter(Team.id == wo_found.assigned_team_id).first() if wo_found.assigned_team_id else None
                old_tm_lbl = old_tm_obj.name if old_tm_obj else "nealocat"
                preview_changes.append(f"👷 Echipă: *{old_tm_lbl}* → *{new_tm.name}*")

            pm_id = str(uuid.uuid4())
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE group_id = :gid AND status = 'pending_modify'"),
                {"gid": group_id},
            )
            db.execute(
                sqlt(
                    "INSERT INTO saas_app.voice_quote_drafts "
                    "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, work_order_id, created_at, updated_at) "
                    "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_modify', CAST(:ed AS jsonb), :woid, clock_timestamp(), clock_timestamp())"
                ),
                {
                    "id": pm_id,
                    "oid": org_id,
                    "gid": group_id,
                    "sp": sender_phone[:60],
                    "sn": sender_name[:160],
                    "ed": json.dumps(mdata, ensure_ascii=False),
                    "woid": wo_found.id,
                },
            )
            db.commit()

            q_hdr = wo_found.quote_number or wo_found.id[:8]
            preview_mod_msg = (
                f"🔎 *VERIFICĂ MODIFICAREA — {q_hdr} ({wo_found.client_name})*\n"
                + "\n".join(preview_changes)
                + "\n\nConfirmi modificarea? Răspunde *OK* sau *ANULEAZĂ*."
            )
            send_whatsapp_group_text(group_id, preview_mod_msg)
            _save_chat_memory(
                db, org_id, group_id, user_utterance, preview_mod_msg,
                wo=wo_found,
                clear_route_plan=True,
                clear_modify_intent=True,
                mark_greeted=True,
            )
            return {"status": "pending_modify_confirmation", "work_order_id": wo_found.id, "draft_id": pm_id}

        # Route natural voice commands ("da e ok, pune la Badea", "trimite pe whatsapp", "anulează") into the exact command handlers below!
        if ai_intent in ("cancel", "accept", "accept_order", "accept_quote", "send_both", "send_whatsapp", "send_email"):
            cmd = ai_intent
            cmd_arg = extracted.get("team_name") or None

    # ── Command: CANCEL ──
    if cmd == "cancel":
        if active and active["status"] in ("pending_confirm", "pending_modify", "pending_send", "pending_outreach", "pending_batch_confirm"):
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                {"id": active["id"]},
            )
            db.commit()
            send_whatsapp_group_text(group_id, f"Nicio problemă, {admin_name}, am anulat!")
            return {"status": "cancelled", "draft_id": active["id"]}
        if chat_memory.get("pending_route_plan") or chat_memory.get("pending_modify_intent"):
            cancel_msg = f"Nicio problemă, {admin_name}, am anulat!"
            send_whatsapp_group_text(group_id, cancel_msg)
            _save_chat_memory(
                db, org_id, group_id, body or "ANULEAZĂ", cancel_msg,
                clear_route_plan=True,
                clear_modify_intent=True,
                mark_greeted=True,
            )
            return {"status": "cancelled_memory_pending"}
        return {"status": "ignored", "reason": "no_pending_draft_to_cancel"}

    # ── Command: CONFIRM & SEND custom client outreach / holiday greeting (pending_outreach) ──
    if (
        cmd in ("accept", "accept_order", "accept_quote", "send_both", "send_whatsapp", "send_email")
        and active
        and active["status"] == "pending_outreach"
    ):
        po = active.get("extracted_data") or {}
        eff_ch = str(po.get("channels") or "both").lower()
        if cmd == "send_both":
            eff_ch = "both"
        elif cmd == "send_whatsapp":
            eff_ch = "whatsapp"
        elif cmd == "send_email":
            eff_ch = "email"

        want_wa_o = eff_ch in ("both", "whatsapp")
        want_em_o = eff_ch in ("both", "email")
        to_ph_o = (po.get("to_phone") or "").strip()
        to_em_o = (po.get("to_email") or "").strip()
        c_name_o = (po.get("client_name") or "Client").strip()
        subj_o = (po.get("subject") or "Message de Davide Chape").strip()
        body_o = (po.get("body_text") or "").strip()
        img_o = (po.get("image_url") or "").strip() or None

        if _is_no_outreach_client(c_name_o):
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                {"id": active["id"]},
            )
            db.commit()
            blocked_iso = "🚫 Pentru *BV ISOFLEX* nu se trimite niciodată email sau WhatsApp din asistent."
            send_whatsapp_group_text(group_id, blocked_iso)
            _save_chat_memory(db, org_id, group_id, body or "TRIMITE", blocked_iso, mark_greeted=True)
            return {"status": "blocked_no_outreach_client"}

        sent_wa_o = False
        sent_em_o = False
        if want_wa_o and to_ph_o:
            from app.services.whatsapp_service import send_chat_image_whatsapp, send_custom_text_whatsapp
            if img_o:
                sent_wa_o = bool(send_chat_image_whatsapp(to_ph_o, img_o, body_o))
            else:
                sent_wa_o = bool(send_custom_text_whatsapp(to_ph_o, body_o))
        if want_em_o and to_em_o:
            from app.services.email_service import send_custom_client_email
            sent_em_o = bool(send_custom_client_email(to_em_o, c_name_o, subj_o, body_o, image_url=img_o, org_id=org_id))

        db.execute(
            sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'sent_to_client', updated_at = NOW() WHERE id = :id"),
            {"id": active["id"]},
        )
        db.commit()

        ch_res = []
        if want_wa_o:
            ch_res.append(f"WhatsApp {'✅' if sent_wa_o else ('❌ (lipsă tel)' if not to_ph_o else '❌')}")
        if want_em_o:
            ch_res.append(f"Email {'✅' if sent_em_o else ('❌ (lipsă email)' if not to_em_o else '❌')}")
        out_done = f"Trimis, {admin_name}! 🚀 *Mesaj trimis către {c_name_o}:*\n" + " · ".join(ch_res)
        send_whatsapp_group_text(group_id, out_done)
        _save_chat_memory(db, org_id, group_id, body or "TRIMITE", out_done, mark_greeted=True)
        return {"status": "sent_client_outreach", "whatsapp": sent_wa_o, "email": sent_em_o}

    # ── Command: ACCEPT pending external send confirmation (pending_send) ──
    if cmd in ("accept", "accept_order", "accept_quote") and active and active["status"] == "pending_send":
        ps_data = active["extracted_data"] or {}
        cmd = str(ps_data.get("channels") or "send_both")
        # Fall through to the SEND TO CLIENT block below with confirmed_pending_send=True!
        confirmed_pending_send_wo_id = ps_data.get("work_order_id") or active.get("work_order_id")
    else:
        confirmed_pending_send_wo_id = None

    # ── Command: ACCEPT existing-order modification/reschedule/address (pending_modify) ──
    if cmd in ("accept", "accept_order") and active and active["status"] == "pending_modify":
        mdata = active["extracted_data"] or {}
        wo_mod = db.query(WorkOrder).filter(
            WorkOrder.id == (mdata.get("work_order_id") or active.get("work_order_id")),
            WorkOrder.organization_id == org_id,
        ).first()
        if not wo_mod:
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                {"id": active["id"]},
            )
            db.commit()
            send_whatsapp_group_text(group_id, f"⚠️ {admin_name}, lucrarea nu mai există în bază.")
            return {"status": "modify_wo_missing"}
        return await _apply_work_order_modification(
            db, org_id, group_id, sender_phone, sender_name, admin_name,
            wo_mod, mdata, user_utterance=body or "OK", pending_draft_id=active["id"],
        )

    # ── Command: ACCEPT proposed optimal / screenshot route order if no active draft confirmation ──
    if (
        cmd == "accept"
        and (not active or active["status"] not in ("pending_confirm", "pending_modify", "pending_send", "pending_outreach", "pending_batch_confirm"))
        and chat_memory.get("pending_route_plan")
    ):
        rp = chat_memory["pending_route_plan"]
        rp_date_s = str(rp.get("date") or "")
        if rp_date_s and re.match(r"^\d{4}-\d{2}-\d{2}$", rp_date_s):
            try:
                if date.fromisoformat(rp_date_s) < get_local_today():
                    past_rp = f"🚫 {admin_name}, planul propus este pentru o dată din trecut (*{rp.get('date_display') or rp_date_s}*) — am anulat aplicarea."
                    send_whatsapp_group_text(group_id, past_rp)
                    _save_chat_memory(db, org_id, group_id, body or "OK", past_rp, clear_route_plan=True, mark_greeted=True)
                    return {"status": "blocked_past_date"}
            except ValueError:
                pass
        applied_cnt = 0
        for u in (rp.get("updates") or []):
            wo_r = db.query(WorkOrder).filter(WorkOrder.id == u["work_order_id"], WorkOrder.organization_id == org_id).first()
            if not wo_r:
                continue
            if str(wo_r.status or "").lower() == "completed" or bool(getattr(wo_r, "is_invoiced", False)):
                continue
            if u.get("start_date") and wo_r.start_date is None and re.match(r"^\d{4}-\d{2}-\d{2}$", str(u["start_date"])):
                u_d = date.fromisoformat(str(u["start_date"]))
                if u_d >= get_local_today():
                    wo_r.start_date = u_d
                    wo_r.approximate_date = str(u["start_date"])
            wo_r.start_time = u["start_time"]
            if u.get("assigned_team_id"):
                wo_r.assigned_team_id = u["assigned_team_id"]
            if wo_r.status in ("draft", "pending", "confirmed"):
                wo_r.status = "planning"
            applied_cnt += 1
        db.commit()
        done_r = (
            f"Gata, {admin_name}! ✅ Am aranjat în Planning orele celor *{applied_cnt} lucrări* de pe *{rp['date_display']}* în ordinea optimă de traseu.\n"
            f"🔕 _Modificare internă — nu s-a trimis nimic clienților._"
        )
        send_whatsapp_group_text(group_id, done_r)
        _save_chat_memory(db, org_id, group_id, body or "OK", done_r, checked_date=rp.get("date"), clear_route_plan=True, mark_greeted=True)
        return {"status": "applied_route_order", "count": applied_cnt}

    # ── Command: ACCEPT BATCH (create N quotes in order from pending_batch_confirm) ──
    if cmd in ("accept", "accept_order", "accept_quote") and active and active["status"] == "pending_batch_confirm":
        bdata = active["extracted_data"] or {}
        b_items = [it for it in (bdata.get("items") or []) if isinstance(it, dict)]
        if not b_items:
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                {"id": active["id"]},
            )
            db.commit()
            send_whatsapp_group_text(group_id, f"⚠️ {admin_name}, lotul nu mai conține lucrări valide.")
            return {"status": "batch_empty"}

        team_hint_b = cmd_arg or bdata.get("team_name")
        matched_team_b = match_team_by_name(db, org_id, team_hint_b) if team_hint_b else None
        is_sched_b = (cmd == "accept_order") or (cmd == "accept" and matched_team_b is not None)
        if cmd == "accept_quote":
            is_sched_b = False

        batch_date_iso = bdata.get("default_date")
        parsed_bd = None
        if batch_date_iso and re.match(r"^\d{4}-\d{2}-\d{2}$", str(batch_date_iso)):
            try:
                parsed_bd = date.fromisoformat(str(batch_date_iso))
            except ValueError:
                parsed_bd = None
        if is_sched_b and (not parsed_bd or parsed_bd < get_local_today()):
            if parsed_bd and parsed_bd < get_local_today():
                past_b = f"🚫 {admin_name}, nu pot programa lotul pe o dată din trecut (*{parsed_bd.strftime('%d.%m.%Y')}*)."
                send_whatsapp_group_text(group_id, past_b)
                return {"status": "blocked_past_date"}
            is_sched_b = False

        from app.services.sequence_service import get_next_quote_number
        created_wos = []
        created_lines = []
        skipped_dups = []
        for idx_c, ddata_i in enumerate(b_items, 1):
            dup_now = find_duplicate_work_order(db, org_id, ddata_i)
            if dup_now:
                skipped_dups.append(dup_now)
                continue
            item_date_s = ddata_i.get("approximate_date") or batch_date_iso
            item_d = parsed_bd
            if item_date_s and re.match(r"^\d{4}-\d{2}-\d{2}$", str(item_date_s)):
                try:
                    cand_d = date.fromisoformat(str(item_date_s))
                    if cand_d >= get_local_today():
                        item_d = cand_d
                except ValueError:
                    pass
            item_sched = is_sched_b and (item_d is not None)

            mc, _ = match_existing_client(db, org_id, ddata_i)
            c_name_i = ((mc.name if mc else None) or ddata_i.get("client_name") or "Client").strip()
            c_email_i = ddata_i.get("client_email") or (mc.email if mc else None) or None
            c_phone_i = ddata_i.get("client_phone") or (mc.phone if mc else None) or None
            c_type_i = ddata_i.get("client_type") or (mc.client_type if mc and mc.client_type else "fizica")
            c_lang_i = str(ddata_i.get("client_language") or (mc.preferred_language if mc else None) or "fr").lower()[:2]
            if c_lang_i not in ("fr", "nl", "en", "ro"):
                c_lang_i = "fr"
            if not mc:
                clean_ci = re.sub(r"\s+", " ", c_name_i.strip())
                mc = db.query(Client).filter(
                    Client.organization_id == org_id,
                    func.lower(func.trim(Client.name)) == clean_ci.lower(),
                ).first()
            if not mc:
                mc = Client(
                    organization_id=org_id,
                    name=re.sub(r"\s+", " ", c_name_i.strip()),
                    email=c_email_i,
                    phone=c_phone_i,
                    client_type=c_type_i,
                    cui=ddata_i.get("client_company_vat") if c_type_i in ("juridica", "pj") else None,
                    address=ddata_i.get("resolved_address") or ddata_i.get("site_address"),
                    preferred_language=c_lang_i,
                )
                db.add(mc)
                db.flush()

            dk_i = float(ddata_i.get("distance_km") or 0.0)
            sum_ci, vols_ci, prices_ci = compute_draft_pricing_and_volumes(db, org_id, ddata_i, mc, dk_i)
            has_ch = any(float(s.get("surface") or 0) > 0 for s in (ddata_i.get("surfaces") or []))
            has_is = any(float(i.get("surface") or 0) > 0 for i in (ddata_i.get("isolations") or []))
            pref_ci = "Demande de devis Chape + Isolation" if (has_ch and has_is) else ("Demande de devis Isolation" if has_is else "Demande de devis")
            sand_kg_ci = sum(
                float(s.get("surface") or 0) * float(s.get("thickness") or 6) * 16.0
                for s in (ddata_i.get("surfaces") or [])
                if float(s.get("surface") or 0) > 0
            )
            qnum_ci = get_next_quote_number(db, org_id, "DEV")
            st_time_ci = None
            if item_sched:
                st_time_ci = _next_free_team_slot_time(
                    db,
                    org_id,
                    item_d,
                    team_id=(str(matched_team_b.id) if matched_team_b else None),
                )
            wo_ci = WorkOrder(
                organization_id=org_id,
                token=secrets.token_urlsafe(32),
                title=f"{pref_ci} - {mc.name}",
                quote_number=qnum_ci,
                is_quote=True,
                status="planning" if item_sched else "pending",
                source_system="whatsapp_voice",
                work_type=ddata_i.get("work_type") or "new",
                approximate_date=item_date_s,
                start_date=item_d if item_sched else None,
                start_time=st_time_ci,
                assigned_team_id=matched_team_b.id if (item_sched and matched_team_b) else None,
                route_sand_kg=round(sand_kg_ci, 1) if sand_kg_ci > 0 else None,
                site_address=ddata_i.get("resolved_address") or ddata_i.get("site_address") or "",
                site_latitude=ddata_i.get("site_latitude"),
                site_longitude=ddata_i.get("site_longitude"),
                client_id=mc.id,
                client_name=mc.name,
                client_email=c_email_i,
                client_phone=c_phone_i,
                client_language=c_lang_i,
                access_notes=ddata_i.get("notes"),
                volumes=vols_ci,
                estimated_price=str(sum_ci["total_net"]) if sum_ci["total_net"] > 0 else None,
                prices=prices_ci,
                proforma_issued_at=datetime.utcnow(),
            )
            db.add(wo_ci)
            db.flush()
            wo_ci.proforma_path = f"/proforma/{wo_ci.id}"
            created_wos.append(wo_ci)
            addr_sh = re.sub(r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(wo_ci.site_address or "—"), flags=re.IGNORECASE).strip()
            tm_tag = f" ({st_time_ci})" if st_time_ci else ""
            created_lines.append(
                f"{idx_c}. *{qnum_ci}*{tm_tag} — {mc.name} · {addr_sh} · {sum_ci['total_net']:,.2f} € HT"
            )

        if not created_wos:
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                {"id": active["id"]},
            )
            db.commit()
            sd_lines = [f"🚫 *Toate lucrările existau deja — nu am creat duplicate:*", ""]
            for sd_i, sd in enumerate(skipped_dups, 1):
                sd_lines.append(f"{sd_i}. {format_duplicate_wo_line(sd)}")
            sd_msg = "\n".join(sd_lines)
            send_whatsapp_group_text(group_id, sd_msg)
            if skipped_dups:
                _save_chat_memory(db, org_id, group_id, body or cmd, sd_msg, wo=skipped_dups[0]["wo"], mark_greeted=True)
            return {"status": "duplicate_batch_all_blocked", "count": len(skipped_dups)}

        db.execute(
            sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'created_draft', work_order_id = :wid, updated_at = NOW() WHERE id = :id"),
            {"wid": created_wos[0].id, "id": active["id"]},
        )
        db.commit()

        where_lbl = (
            f"📅 *Direct în Planning* ({parsed_bd.strftime('%d.%m.%Y')})"
            + (f" · 👷 {matched_team_b.name}" if matched_team_b else "")
            if is_sched_b and parsed_bd
            else "⏳ *În Devize în așteptare*"
        )
        skipped_note = ""
        if skipped_dups:
            skipped_note = (
                f"\n\n⚠️ *Omise ca duplicate ({len(skipped_dups)}):*\n"
                + "\n".join(f"• {format_duplicate_wo_line(sd)}" for sd in skipped_dups)
            )
        done_b_msg = (
            f"Gata, {admin_name}! ✅ Am creat *{len(created_wos)} devize*:\n{where_lbl}\n\n"
            + "\n".join(created_lines)
            + skipped_note
            + "\n\n🔕 _Modificare internă — nu s-a trimis niciun email, WhatsApp sau PDF._"
        )
        send_whatsapp_group_text(group_id, done_b_msg)
        _save_chat_memory(
            db, org_id, group_id, body or cmd, done_b_msg,
            wo=created_wos[0],
            checked_date=parsed_bd.isoformat() if (is_sched_b and parsed_bd) else None,
            mark_greeted=True,
        )
        return {
            "status": "created_batch_orders" if is_sched_b else "created_batch_quotes",
            "count": len(created_wos),
            "work_order_ids": [w.id for w in created_wos],
        }

    # ── Command: ACCEPT (Quote Draft OR Direct Planning + Devize Order) ──
    if cmd in ("accept", "accept_order", "accept_quote"):
        if not active or active["status"] != "pending_confirm":
            if active and active["status"] == "created_draft" and active.get("work_order_id"):
                wo_ex = db.query(WorkOrder).filter(
                    WorkOrder.id == active["work_order_id"],
                    WorkOrder.organization_id == org_id,
                ).first()
                if wo_ex:
                    admin_url_ex = _short_admin_wo_url(wo_ex.id)
                    msg_ex = (
                        f"✅ *{wo_ex.quote_number or ''}* ({wo_ex.client_name}) este deja salvat — nu l-am modificat automat.\n"
                        f"Folosește cardul lucrării de mai sus pentru a schimba echipa sau data.\n"
                        f"🔗 {admin_url_ex}"
                    )
                    send_whatsapp_group_text(group_id, msg_ex)
                    _save_chat_memory(db, org_id, group_id, body or cmd, msg_ex, wo=wo_ex, mark_greeted=True)
                    return {"status": "already_created_draft", "work_order_id": wo_ex.id}

            if cmd == "accept_order" and not cmd_arg:
                today_iso = get_local_today().isoformat()
                dp_today = get_date_planning_summary(db, org_id, today_iso)
                if dp_today:
                    msg_today = format_date_schedule_smart_ro(db, org_id, dp_today, admin_name)
                    send_whatsapp_group_text(group_id, msg_today)
                    _save_chat_memory(db, org_id, group_id, body or "PLANNING", msg_today, checked_date=dp_today["date"], mark_greeted=True)
                    return {"status": "checked_date", "date": dp_today["date"], "jobs_count": dp_today["jobs_count"]}

            no_draft_msg = f"ℹ️ {admin_name}, nu mai există o ciornă neconfirmată activă — folosește cardul devizului sau trimite o comandă nouă."
            send_whatsapp_group_text(group_id, no_draft_msg)
            _save_chat_memory(db, org_id, group_id, body or cmd, no_draft_msg, mark_greeted=True)
            return {"status": "no_active_pending_draft"}

        ddata = active["extracted_data"]
        has_any_work = bool(
            any(float(s.get("surface") or 0) > 0 for s in (ddata.get("surfaces") or []))
            or any(float(i.get("surface") or 0) > 0 for i in (ddata.get("isolations") or []))
        )
        if not has_any_work:
            send_whatsapp_group_text(
                group_id,
                f"⚠️ {admin_name}, ciorna nu are încă suprafețe de Chape sau Izolație — spune-mi întâi suprafața și grosimea (sau *ANULEAZĂ*).",
            )
            return {"status": "empty_draft_blocked"}
        dup_now_single = find_duplicate_work_order(db, org_id, ddata)
        if dup_now_single:
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                {"id": active["id"]},
            )
            db.commit()
            tm_part = f" · 👷 {dup_now_single['team_name']}" if dup_now_single.get("team_name") else ""
            hr_part = f" ({dup_now_single['start_time']})" if dup_now_single.get("start_time") else ""
            dup_s_msg = (
                f"🚫 *ATENȚIE — ACEASTĂ LUCRARE DEJA EXISTĂ {dup_now_single['where_lbl'].upper()}!*\n\n"
                f"Nu am creat un duplicat ({dup_now_single['reason']}):\n"
                f"• *Deviz existent:* *{dup_now_single['quote_number']}* — {dup_now_single['client_name']}\n"
                f"• *Status:* *{dup_now_single['where_lbl']}* pe *{dup_now_single['date_display']}*{hr_part}{tm_part}\n"
                f"• *Detalii:* {dup_now_single['m2']:g} m² · {dup_now_single['address']}\n"
                f"🔗 {_short_admin_wo_url(dup_now_single['work_order_id'])}\n\n"
                f"Dacă vrei să îi schimbi echipa sau data, folosește direct cardul lucrării de mai jos."
            )
            send_whatsapp_group_text(group_id, dup_s_msg)
            _save_chat_memory(db, org_id, group_id, body or cmd, dup_s_msg, wo=dup_now_single["wo"], mark_greeted=True)
            return {
                "status": "duplicate_work_order_blocked",
                "work_order_id": dup_now_single["work_order_id"],
                "quote_number": dup_now_single["quote_number"],
            }
        matched_client, _ = match_existing_client(db, org_id, ddata)
        c_name = ((matched_client.name if matched_client else None) or ddata.get("client_name") or "Client").strip()
        c_email = (ddata.get("client_email") or (matched_client.email if matched_client else None) or None)
        c_phone = (ddata.get("client_phone") or (matched_client.phone if matched_client else None) or None)
        c_type = ddata.get("client_type") or (matched_client.client_type if matched_client and matched_client.client_type else "fizica")
        c_lang = str(ddata.get("client_language") or (matched_client.preferred_language if matched_client else None) or "fr").lower()[:2]
        if c_lang not in ("fr", "nl", "en", "ro"):
            c_lang = "fr"

        # Decide whether to schedule directly into Planning + Devize
        approx_date_str = ddata.get("approximate_date")
        parsed_start_date = None
        if approx_date_str and re.match(r"^\d{4}-\d{2}-\d{2}$", str(approx_date_str)):
            try:
                parsed_start_date = date.fromisoformat(str(approx_date_str))
            except ValueError:
                parsed_start_date = None

        if cmd == "accept_order":
            is_scheduled_order = parsed_start_date is not None
        elif cmd == "accept_quote":
            is_scheduled_order = False
        else:
            is_scheduled_order = (ddata.get("entry_mode") == "order" and parsed_start_date is not None)

        team_hint = cmd_arg or ddata.get("team_name")
        matched_team = match_team_by_name(db, org_id, team_hint) if team_hint else None
        if matched_team and parsed_start_date and cmd != "accept_quote" and ddata.get("entry_mode") != "quote":
            # Explicitly specifying a team with a date implies direct Planning scheduling (unless waiting was requested)
            is_scheduled_order = True

        was_new_client = not bool(matched_client)
        if not matched_client:
            clean_cn = re.sub(r"\s+", " ", c_name.strip())
            exact_existing = db.query(Client).filter(
                Client.organization_id == org_id,
                func.lower(func.trim(Client.name)) == clean_cn.lower(),
            ).first()
            if exact_existing:
                matched_client = exact_existing
                was_new_client = False
        if not matched_client:
            matched_client = Client(
                organization_id=org_id,
                name=re.sub(r"\s+", " ", c_name.strip()),
                email=c_email,
                phone=c_phone,
                client_type=c_type,
                cui=ddata.get("client_company_vat") if c_type in ("juridica", "pj") else None,
                address=ddata.get("resolved_address") or ddata.get("site_address"),
                preferred_language=c_lang,
            )
            db.add(matched_client)
            db.flush()
        else:
            if c_email and not matched_client.email:
                matched_client.email = c_email
            if c_phone and not matched_client.phone:
                matched_client.phone = c_phone
            db.add(matched_client)
            db.flush()

        dist_km = float(ddata.get("distance_km") or 0.0)
        summary_num, volumes, prices_dict = compute_draft_pricing_and_volumes(db, org_id, ddata, matched_client, dist_km)

        has_chape = any(float(s.get("surface") or 0) > 0 for s in (ddata.get("surfaces") or []))
        has_iso = any(float(i.get("surface") or 0) > 0 for i in (ddata.get("isolations") or []))
        prefix = "Demande de devis Chape + Isolation" if (has_chape and has_iso) else ("Demande de devis Isolation" if has_iso else "Demande de devis")
        chape_sand_kg = sum(
            float(s.get("surface") or 0) * float(s.get("thickness") or 6) * 16.0
            for s in (ddata.get("surfaces") or [])
            if float(s.get("surface") or 0) > 0
        )

        from app.services.sequence_service import get_next_quote_number
        quote_num = get_next_quote_number(db, org_id, "DEV")

        scheduled_start_time = None
        if is_scheduled_order:
            scheduled_start_time = ddata.get("start_time") or _next_free_team_slot_time(
                db,
                org_id,
                parsed_start_date,
                team_id=(str(matched_team.id) if matched_team else None),
            )

        wo = WorkOrder(
            organization_id=org_id,
            token=secrets.token_urlsafe(32),
            title=f"{prefix} - {matched_client.name}",
            quote_number=quote_num,
            is_quote=True,
            status="planning" if is_scheduled_order else "pending",
            source_system="whatsapp_voice",
            work_type=ddata.get("work_type") or "new",
            approximate_date=approx_date_str,
            start_date=parsed_start_date if is_scheduled_order else None,
            start_time=scheduled_start_time,
            assigned_team_id=matched_team.id if matched_team else None,
            route_sand_kg=round(chape_sand_kg, 1) if chape_sand_kg > 0 else None,
            site_address=ddata.get("resolved_address") or ddata.get("site_address") or "",
            site_latitude=ddata.get("site_latitude"),
            site_longitude=ddata.get("site_longitude"),
            client_id=matched_client.id,
            client_name=matched_client.name,
            client_email=c_email,
            client_phone=c_phone,
            client_language=c_lang,
            access_notes=ddata.get("notes"),
            volumes=volumes,
            estimated_price=str(summary_num["total_net"]) if summary_num["total_net"] > 0 else None,
            prices=prices_dict,
            proforma_issued_at=datetime.utcnow(),
        )
        db.add(wo)
        db.flush()
        wo.proforma_path = f"/proforma/{wo.id}"

        db.execute(
            sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'created_draft', work_order_id = :wid, updated_at = NOW() WHERE id = :id"),
            {"wid": wo.id, "id": active["id"]},
        )
        db.commit()
        db.refresh(wo)

        # If scheduled with a team, evaluate daily Grue need immediately so Iulian sees it right away
        grue_warning_line = ""
        if is_scheduled_order and matched_team and chape_sand_kg > 0:
            try:
                from app.services.site_logistics_service import evaluate_grue_need
                g_eval = evaluate_grue_need(db, wo, team=matched_team)
                if g_eval.get("needs_grue"):
                    grue_warning_line = (
                        f"\n⚠️ *Atenție Grue:* {matched_team.name} ajunge la *{g_eval['daily_total_sand_tons']} T* / "
                        f"{g_eval['truck_capacity_tons']} T (+{g_eval['deficit_tons']} T deficit)"
                    )
            except Exception:
                pass

        admin_url = _short_admin_wo_url(wo.id)
        if is_scheduled_order:
            plan_line = f"📅 *Direct în Planning + Lista Devize:* {parsed_start_date.strftime('%d.%m.%Y')} ({wo.start_time})"
            if matched_team:
                plan_line += f" · 👷 {matched_team.name}"
            header_ok = f"Gata, {admin_name}! ✅ *Comandă + Deviz creat: {wo.quote_number}*\n{plan_line}{grue_warning_line}"
        else:
            team_suffix = f" · 👷 {matched_team.name}" if matched_team else ""
            header_ok = f"Gata, {admin_name}! ✅ *Deviz creat: {wo.quote_number}*\n⏳ *În Devize în așteptare + Lista Devize*{team_suffix}"

        if _is_no_outreach_client(matched_client.name if matched_client else ""):
            caption = (
                f"{header_ok}\n"
                f"👤 {matched_client.name} · {summary_num['total_net']:,.2f} € HT ({summary_num['total_gross']:,.2f} € TTC)\n"
                f"🔗 {admin_url}\n\n"
                f"🔕 _Client BV ISOFLEX — nu se trimite niciodată email sau WhatsApp către client._"
            )
        else:
            caption = (
                f"{header_ok}\n"
                f"👤 {matched_client.name} · {summary_num['total_net']:,.2f} € HT ({summary_num['total_gross']:,.2f} € TTC)\n"
                f"🔗 {admin_url}\n\n"
                f"Dacă vrei PDF-ul sau să-l trimiți clientului, folosește butoanele de mai jos sau scrie *PDF* / *TRIMITE*."
            )
        # Attach official PDF ONLY when explicitly requested during creation (return_pdf=True)
        sent_with_pdf_create = False
        if ddata.get("return_pdf"):
            try:
                from app.services.pdf_generator import generate_quote_pdf
                pdf_create_p = await generate_quote_pdf(wo, matched_client)
                if pdf_create_p and os.path.exists(pdf_create_p):
                    qno_c = wo.quote_number or "Devis"
                    sent_with_pdf_create = bool(
                        send_whatsapp_group_document(group_id, pdf_create_p, f"{qno_c}.pdf", caption)
                    )
            except Exception as pdf_ce:
                logger.error(f"[VoiceQuote] PDF on accept failed for {wo.id}: {pdf_ce}")
        if not sent_with_pdf_create:
            send_whatsapp_group_text(group_id, caption)
        # Send 1-tap Contact Card (vCard) back to the group for BRAND-NEW clients so Iulian can save them into iPhone/Android Contacts in 1 tap!
        if was_new_client and matched_client and matched_client.phone:
            send_whatsapp_group_vcard(
                group_id,
                matched_client.name,
                matched_client.phone,
                email=matched_client.email,
                address=matched_client.address,
            )
        _save_chat_memory(db, org_id, group_id, body or "OK", header_ok, wo=wo)

        return {
            "status": "created_order_in_planning" if is_scheduled_order else "created_draft",
            "work_order_id": wo.id,
            "quote_number": wo.quote_number,
        }

    # ── Command: SEND TO CLIENT (WhatsApp / Email / Both) ──
    if cmd in ("send_both", "send_whatsapp", "send_email"):
        wo = None
        is_already_confirmed_send = bool(confirmed_pending_send_wo_id)
        if confirmed_pending_send_wo_id:
            wo = db.query(WorkOrder).filter(
                WorkOrder.id == confirmed_pending_send_wo_id,
                WorkOrder.organization_id == org_id,
            ).first()
        # Priority 1: explicit quote_number (from AI, WhatsApp swipe-to-reply, or short number like '0010') or client_name
        raw_utterance_send = (extracted.get("transcript") if extracted else None) or body or ""
        q_ref_send = (extracted.get("quote_number") if extracted else None) or quoted_dev_num or _extract_dev_ref_from_text(raw_utterance_send)
        c_ref_send = (extracted.get("client_name") if extracted else None)
        if not wo and (q_ref_send or c_ref_send):
            wo = find_work_order_by_ref(db, org_id, q_ref_send, c_ref_send)
        # Priority 2: most recently discussed WorkOrder in conversation memory (e.g. DEV2027-0010 just moved in Planning!)
        if not wo and chat_memory.get("last_wo_id"):
            wo = db.query(WorkOrder).filter(
                WorkOrder.id == chat_memory["last_wo_id"],
                WorkOrder.organization_id == org_id,
            ).first()
        # Priority 3: freshly created draft (ONLY if active is a fresh created_draft)
        if not wo and active and active["status"] == "created_draft" and active.get("work_order_id"):
            wo = db.query(WorkOrder).filter(WorkOrder.id == active["work_order_id"]).first()

        if not wo:
            send_whatsapp_group_text(group_id, f"{admin_name}, nu am găsit devizul pe care vrei să-l trimit — spune-mi numărul *DEV* sau numele clientului.")
            return {"status": "ignored", "reason": "no_work_order_to_send"}
        client = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None

        if _is_no_outreach_client(wo.client_name or (client.name if client else "")):
            if active and active["status"] == "pending_send":
                db.execute(
                    sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
                    {"id": active["id"]},
                )
                db.commit()
            blocked_iso = f"🚫 Pentru *BV ISOFLEX* ({wo.quote_number or ''}) nu se trimite niciodată email sau WhatsApp din asistent."
            send_whatsapp_group_text(group_id, blocked_iso)
            _save_chat_memory(db, org_id, group_id, raw_utterance_send, blocked_iso, wo=wo, mark_greeted=True)
            return {"status": "blocked_no_outreach_client", "work_order_id": wo.id}

        want_wa = cmd in ("send_both", "send_whatsapp")
        want_em = cmd in ("send_both", "send_email")
        to_phone = (wo.client_phone or (client.phone if client else "") or "").strip()
        to_email = (wo.client_email or (client.email if client else "") or "").strip()

        if want_wa and not to_phone and (not want_em or not to_email):
            send_whatsapp_group_text(group_id, f"⚠️ Nu pot trimite *{wo.quote_number or ''} ({wo.client_name})*: lipsește numărul de telefon al clientului.")
            return {"status": "missing_contact"}
        if want_em and not to_email and (not want_wa or not to_phone):
            send_whatsapp_group_text(group_id, f"⚠️ Nu pot trimite *{wo.quote_number or ''} ({wo.client_name})*: lipsește adresa de email a clientului.")
            return {"status": "missing_contact"}

        # ALWAYS require explicit pending_send confirmation before sending any email/WhatsApp to any external client
        if not is_already_confirmed_send:
            ch_lbl = "WhatsApp și Email" if cmd == "send_both" else ("WhatsApp" if cmd == "send_whatsapp" else "Email")
            d_str = wo.start_date.strftime("%d.%m.%Y") if wo.start_date else (wo.approximate_date or "neprogramat")
            c_parts = [p for p in [f"📞 {to_phone}" if to_phone else "", f"📧 {to_email}" if to_email else ""] if p]
            ps_id = str(uuid.uuid4())
            ps_payload = {
                "work_order_id": wo.id,
                "quote_number": wo.quote_number,
                "client_name": wo.client_name,
                "channels": cmd,
            }
            db.execute(
                sqlt(
                    "INSERT INTO saas_app.voice_quote_drafts "
                    "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, work_order_id, created_at, updated_at) "
                    "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_send', CAST(:ed AS jsonb), :woid, clock_timestamp(), clock_timestamp())"
                ),
                {
                    "id": ps_id,
                    "oid": org_id,
                    "gid": group_id,
                    "sp": sender_phone,
                    "sn": sender_name,
                    "ed": json.dumps(ps_payload, ensure_ascii=False),
                    "woid": wo.id,
                },
            )
            db.commit()
            confirm_send_msg = (
                f"🔎 La *{wo.quote_number or ''} — {wo.client_name}* ({d_str}"
                + (f" · {' · '.join(c_parts)}" if c_parts else "")
                + f") te-ai referit?\nConfirmi să-l trimit clientului pe *{ch_lbl}*? Răspunde *DA* sau *ANULEAZĂ*."
            )
            send_whatsapp_group_text(group_id, confirm_send_msg)
            _save_chat_memory(db, org_id, group_id, raw_utterance_send, confirm_send_msg, wo=wo, mark_greeted=True)
            return {"status": "pending_send_confirmation", "work_order_id": wo.id}

        from app.services.pdf_generator import generate_quote_pdf
        pdf_path = await generate_quote_pdf(wo, client)
        eff_lang = (wo.client_language or "fr").lower()[:2]
        proforma_url = f"https://davidechape.pontaj.app/confirm/{wo.token}?lang={eff_lang}"
        is_upd_send = bool((wo.prices or {}).get("quote_last_sent_at"))

        sent_wa = False
        sent_em = False
        if want_wa and to_phone:
            from app.services.whatsapp_service import send_quote_whatsapp
            sent_wa = bool(send_quote_whatsapp(
                to_phone, wo.client_name or "Client", eff_lang, proforma_url, pdf_path,
                quote_number=wo.quote_number or "Devis", is_updated=is_upd_send, send_followup=False,
            ))
        if want_em and to_email:
            from app.services.email_service import send_quote_email
            sent_em = bool(send_quote_email(
                to_email, wo.client_name or "Client", eff_lang, proforma_url, pdf_path, is_updated=is_upd_send,
            ))

        if sent_wa or sent_em:
            if wo.status == "draft":
                wo.status = "pending"
            p = dict(wo.prices or {})
            p["quote_last_sent_at"] = datetime.utcnow().isoformat() + "Z"
            p["quote_last_sent_by"] = sender_name or "WhatsApp Admin"
            p["quote_last_sent_channels"] = {"email": sent_em, "whatsapp": sent_wa}
            p["quote_unsent_changes"] = False
            wo.prices = p
            flag_modified(wo, "prices")
            if active and active.get("work_order_id") == wo.id:
                db.execute(
                    sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'sent_to_client', updated_at = NOW() WHERE id = :id"),
                    {"id": active["id"]},
                )
            db.commit()

        ch_list = []
        if want_wa:
            ch_list.append(f"WhatsApp {'✅' if sent_wa else ('❌ (lipsă tel)' if not to_phone else '❌')}")
        if want_em:
            ch_list.append(f"Email {'✅' if sent_em else ('❌ (lipsă email)' if not to_email else '❌')}")
        sent_reply = f"Trimis, {admin_name}! 🚀 *Deviz {wo.quote_number} trimis către {wo.client_name}!*\n" + " · ".join(ch_list)
        send_whatsapp_group_text(group_id, sent_reply)
        _save_chat_memory(db, org_id, group_id, (extracted.get("transcript") if extracted else None) or body, sent_reply, wo=wo, mark_greeted=True)
        return {"status": "sent_to_client", "work_order_id": wo.id, "sent_wa": sent_wa, "sent_em": sent_em}

    # ── Step 1 / Step 1b: Voice Note or Text Extraction -> Preview ONLY ──
    if not extracted or (not extracted.get("is_quote_request") and str(extracted.get("intent") or "") not in ("create_quote", "create_order", "edit_draft")):
        return {"status": "ignored", "reason": "not_a_quote_message"}

    existing_for_merge = active["extracted_data"] if (active and active["status"] == "pending_confirm") else None
    existing_has_items = bool(
        existing_for_merge and (
            any(float(s.get("surface") or 0) > 0 for s in (existing_for_merge.get("surfaces") or []))
            or any(float(i.get("surface") or 0) > 0 for i in (existing_for_merge.get("isolations") or []))
        )
    )
    incoming_client_name = (extracted.get("client_name") or "").strip()
    incoming_has_items = bool(
        any(float(s.get("surface") or 0) > 0 for s in (extracted.get("surfaces") or []))
        or any(float(i.get("surface") or 0) > 0 for i in (extracted.get("isolations") or []))
    )

    # If a quote was JUST created (created_draft) and admin says ONLY "adaugă adresa..." (no new client, no new surfaces),
    # update that just-created WorkOrder directly instead of creating an empty 0 EUR draft!
    if (
        active
        and active["status"] == "created_draft"
        and active.get("work_order_id")
        and not incoming_client_name
        and not incoming_has_items
        and (extracted.get("use_current_location") or (extracted.get("site_address") and str(extracted.get("site_address")).strip()))
    ):
        wo_upd = db.query(WorkOrder).filter(WorkOrder.id == active["work_order_id"]).first()
        if wo_upd:
            cl_upd = db.query(Client).filter(Client.id == wo_upd.client_id).first() if wo_upd.client_id else None
            fmt_addr, lat, lng, dist_km = None, None, None, 0.0
            if extracted.get("site_address") and str(extracted.get("site_address")).strip():
                fmt_addr, lat, lng, dist_km = geocode_and_distance(db, org_id, extracted.get("site_address"))
            else:
                gps_loc = resolve_current_gps_location(db, org_id, group_id)
                if gps_loc:
                    fmt_addr = gps_loc.get("address")
                    lat, lng = gps_loc["lat"], gps_loc["lng"]
                    dist_km = float(gps_loc.get("distance_km") or 0.0)
                    if not fmt_addr:
                        fmt_addr, lat, lng, dist_km = reverse_geocode_and_distance(db, org_id, lat, lng)
            if not fmt_addr:
                send_whatsapp_group_text(
                    group_id,
                    f"Da, {admin_name}! Trimite acum locația din WhatsApp (*📎 → Locație → Locația actuală*) și o adaug direct pe *{wo_upd.quote_number}* ({wo_upd.client_name})!",
                )
                return {"status": "waiting_location_for_created_wo", "work_order_id": wo_upd.id}
            if (
                str(wo_upd.status or "").lower() == "completed"
                or bool(getattr(wo_upd, "is_invoiced", False))
                or (wo_upd.start_date and wo_upd.start_date < get_local_today())
            ):
                d_lock = wo_upd.start_date.strftime("%d.%m.%Y") if wo_upd.start_date else "—"
                q_lock = wo_upd.quote_number or wo_upd.id[:8]
                blocked_msg = (
                    f"🚫 {admin_name}, nu pot modifica din asistent lucrarea *{q_lock}* ({wo_upd.client_name}) — "
                    f"este deja finalizată, facturată sau dintr-o dată din trecut (*{d_lock}*)."
                )
                send_whatsapp_group_text(group_id, blocked_msg)
                return {"status": "blocked_protected_work_order", "work_order_id": wo_upd.id}
            ed_prev = dict(active.get("extracted_data") or {})
            ed_prev.update({"site_address": fmt_addr, "resolved_address": fmt_addr, "site_latitude": lat, "site_longitude": lng, "distance_km": dist_km})
            summary_upd, _, _ = compute_draft_pricing_and_volumes(db, org_id, ed_prev, cl_upd, dist_km)
            pm_id = str(uuid.uuid4())
            pm_data = {
                "work_order_id": wo_upd.id,
                "quote_number": wo_upd.quote_number,
                "client_name": wo_upd.client_name,
                "new_address": fmt_addr,
                "new_lat": lat,
                "new_lng": lng,
                "new_dist_km": dist_km,
                "source_draft_id": active["id"],
            }
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE group_id = :gid AND status = 'pending_modify'"),
                {"gid": group_id},
            )
            db.execute(
                sqlt(
                    "INSERT INTO saas_app.voice_quote_drafts "
                    "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, work_order_id, created_at, updated_at) "
                    "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_modify', CAST(:ed AS jsonb), :woid, clock_timestamp(), clock_timestamp())"
                ),
                {
                    "id": pm_id,
                    "oid": org_id,
                    "gid": group_id,
                    "sp": sender_phone[:60],
                    "sn": sender_name[:160],
                    "ed": json.dumps(pm_data, ensure_ascii=False),
                    "woid": wo_upd.id,
                },
            )
            db.commit()
            qno = wo_upd.quote_number or wo_upd.id[:8]
            km_s = f" ({dist_km:.0f} km)" if dist_km > 0 else ""
            preview_addr_msg = (
                f"🔎 *VERIFICĂ MODIFICAREA — {qno} ({wo_upd.client_name})*\n"
                f"📍 Adresă nouă: *{fmt_addr}*{km_s}\n"
                f"💶 Total recalculat: *{summary_upd['total_net']:,.2f} € HT* ({summary_upd['total_gross']:,.2f} € TTC)\n\n"
                f"Confirmi modificarea? Răspunde *OK* sau *ANULEAZĂ*."
            )
            send_whatsapp_group_text(group_id, preview_addr_msg)
            _save_chat_memory(db, org_id, group_id, body or fmt_addr, preview_addr_msg, wo=wo_upd, clear_route_plan=True, mark_greeted=True)
            return {"status": "pending_modify_address_confirmation", "work_order_id": wo_upd.id, "draft_id": pm_id}

    # Deterministic check: if admin typed "client nou ..." explicitly, always set force_new_client=True
    if body and re.search(r"\b(client\s+nou|clent\s+nou|nouveau\s+client|new\s+client)\b", _norm_cmd(body)):
        extracted["force_new_client"] = True

    # If an active draft only holds a pre-typed client name or pasted phone number (no surfaces yet) and a voice/text message
    # arrives with the rest of the details -> ALWAYS merge into it!
    existing_has_phone_only = bool(
        existing_for_merge and not existing_has_items
        and (existing_for_merge.get("client_phone") or "").strip()
        and not (existing_for_merge.get("client_name") or "").strip()
    )
    if existing_for_merge and not existing_has_items and (
        (incoming_has_items and not incoming_client_name)
        or (existing_has_phone_only and not (extracted.get("client_phone") or "").strip())
    ):
        is_updating_pending = True
    else:
        is_updating_pending = bool(
            existing_for_merge
            and (str(extracted.get("intent") or "") == "edit_draft" or not extracted.get("is_new_quote"))
        )

    if str(extracted.get("intent") or "") == "create_order" and not extracted.get("entry_mode"):
        extracted["entry_mode"] = "order"
    merged = dict(existing_for_merge) if is_updating_pending else {}
    for k in (
        "entry_mode", "is_wappy_order", "wappy_team_hint", "team_name", "start_time", "use_current_location",
        "client_name", "client_type", "client_company_vat", "client_phone", "client_email",
        "client_language", "work_type", "site_address", "approximate_date", "surfaces",
        "isolations", "notes", "transcript", "discount_pct", "pur_discount_pct", "eps_discount_pct",
        "vat_rate", "return_pdf",
    ):
        val = extracted.get(k)
        if val is not None and val != "" and val != []:
            if k == "return_pdf" and val is False and merged.get("return_pdf") is True:
                continue
            merged[k] = val

    # Preserve force_new_client=True when follow-up voice note adds surfaces without changing client;
    # CRITICAL: When admin explicitly switches client on an active draft (e.g. "în loc de SRL KRS CONCEPT pune Isoflex"),
    # clear the previous client's phone/email/VAT so match_existing_client NEVER re-matches the old client by phone!
    if extracted.get("force_new_client") is True:
        merged["force_new_client"] = True
    elif incoming_client_name and existing_for_merge and _norm_cmd(incoming_client_name) != _norm_cmd(str(existing_for_merge.get("client_name") or "")):
        merged["force_new_client"] = False
        old_ph = str(existing_for_merge.get("client_phone") or "").strip()
        if old_ph and not (extracted.get("client_phone") or "").strip():
            merged.pop("client_phone", None)
            cur_n = str(merged.get("notes") or "").strip()
            if old_ph not in cur_n:
                merged["notes"] = f"{cur_n} | Contact șantier: {old_ph}".strip(" |")
        if not (extracted.get("client_email") or "").strip():
            merged.pop("client_email", None)
        if not (extracted.get("client_company_vat") or "").strip():
            merged.pop("client_company_vat", None)

    # If admin said "adresa unde mă aflu acuma" -> resolve recent WhatsApp Location / Live Location pin (or ask for 1-tap share)
    if merged.get("use_current_location") and not (extracted.get("site_address") and str(extracted.get("site_address")).strip()):
        gps_loc = resolve_current_gps_location(db, org_id, group_id)
        if gps_loc:
            if gps_loc.get("address"):
                fmt_addr = gps_loc["address"]
                lat, lng = gps_loc["lat"], gps_loc["lng"]
                dist_km = float(gps_loc.get("distance_km") or 0.0)
            else:
                fmt_addr, lat, lng, dist_km = reverse_geocode_and_distance(db, org_id, gps_loc["lat"], gps_loc["lng"])
            merged["site_address"] = fmt_addr
            merged["resolved_address"] = fmt_addr
            merged["site_latitude"] = lat
            merged["site_longitude"] = lng
            merged["distance_km"] = dist_km
            merged["gps_source_label"] = gps_loc.get("source_label") or "GPS"
            merged["needs_gps_location"] = False
            merged["use_current_location"] = False
        else:
            merged["needs_gps_location"] = True
            merged["gps_source_label"] = None
            merged.pop("resolved_address", None)
            merged.pop("site_address", None)
    else:
        # Geocode & distance whenever a spoken/typed address is present (and new/changed)
        raw_addr = merged.get("site_address")
        if raw_addr and (not is_updating_pending or raw_addr != (existing_for_merge or {}).get("site_address")):
            fmt_addr, lat, lng, dist_km = geocode_and_distance(db, org_id, raw_addr)
            merged["resolved_address"] = fmt_addr
            merged["site_latitude"] = lat
            merged["site_longitude"] = lng
            merged["distance_km"] = dist_km
            merged["needs_gps_location"] = False
            merged["gps_source_label"] = None

    matched_client, client_match_meta = match_existing_client(db, org_id, merged)
    if matched_client:
        if matched_client.client_type in ("juridica", "pj") or (matched_client.cui and len(str(matched_client.cui).strip()) >= 6):
            merged["client_type"] = "juridica"
        elif not merged.get("client_type") and matched_client.client_type:
            merged["client_type"] = matched_client.client_type
        if not merged.get("client_language") and matched_client.preferred_language:
            merged["client_language"] = matched_client.preferred_language

    dist_km = float(merged.get("distance_km") or 0.0)
    summary_num, _, _ = compute_draft_pricing_and_volumes(db, org_id, merged, matched_client, dist_km)
    date_plan = get_date_planning_summary(db, org_id, merged.get("approximate_date"))
    matched_team = match_team_by_name(db, org_id, merged.get("team_name")) if merged.get("team_name") else None
    if matched_team and date_plan and matched_team.id not in (date_plan.get("team_cap_map") or {}):
        from app.services.site_logistics_service import resolve_team_vehicle, DEFAULT_TRUCK_SAND_CAPACITY_TONS
        veh = resolve_team_vehicle(db, matched_team)
        cap = float(veh.sand_capacity_tons) if (veh and getattr(veh, "sand_capacity_tons", None) and float(veh.sand_capacity_tons) > 0) else DEFAULT_TRUCK_SAND_CAPACITY_TONS
        date_plan.setdefault("team_cap_map", {})[matched_team.id] = cap

    merged_has_items = bool(
        any(float(s.get("surface") or 0) > 0 for s in (merged.get("surfaces") or []))
        or any(float(i.get("surface") or 0) > 0 for i in (merged.get("isolations") or []))
    )

    # Hard duplicate block BEFORE creating pending_confirm draft!
    if not is_updating_pending and merged_has_items:
        dup_prev = find_duplicate_work_order(db, org_id, merged)
        if dup_prev:
            tm_part = f" · 👷 {dup_prev['team_name']}" if dup_prev.get("team_name") else ""
            hr_part = f" ({dup_prev['start_time']})" if dup_prev.get("start_time") else ""
            dup_p_msg = (
                f"🚫 *ATENȚIE — ACEASTĂ LUCRARE DEJA EXISTĂ {dup_prev['where_lbl'].upper()}!*\n\n"
                f"Nu am creat un duplicat ({dup_prev['reason']}):\n"
                f"• *Deviz existent:* *{dup_prev['quote_number']}* — {dup_prev['client_name']}\n"
                f"• *Status:* *{dup_prev['where_lbl']}* pe *{dup_prev['date_display']}*{hr_part}{tm_part}\n"
                f"• *Detalii:* {dup_prev['m2']:g} m² · {dup_prev['address']}\n"
                f"🔗 {_short_admin_wo_url(dup_prev['work_order_id'])}\n\n"
                f"Dacă vrei să îi schimbi echipa sau data, folosește direct cardul lucrării de mai jos."
            )
            send_whatsapp_group_text(group_id, dup_p_msg)
            _save_chat_memory(db, org_id, group_id, extracted.get("transcript") or body, dup_p_msg, wo=dup_prev["wo"], mark_greeted=True)
            return {
                "status": "duplicate_work_order_blocked",
                "work_order_id": dup_prev["work_order_id"],
                "quote_number": dup_prev["quote_number"],
            }

    if is_updating_pending and active:
        draft_id = active["id"]
        db.execute(
            sqlt("UPDATE saas_app.voice_quote_drafts SET extracted_data = CAST(:ed AS jsonb), updated_at = NOW() WHERE id = :id"),
            {"ed": json.dumps(merged, ensure_ascii=False), "id": draft_id},
        )
    else:
        # Expire any previous pending draft on this group
        db.execute(
            sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE group_id = :gid AND status = 'pending_confirm'"),
            {"gid": group_id},
        )
        draft_id = str(uuid.uuid4())
        db.execute(
            sqlt(
                "INSERT INTO saas_app.voice_quote_drafts "
                "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, created_at, updated_at) "
                "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_confirm', CAST(:ed AS jsonb), clock_timestamp(), clock_timestamp())"
            ),
            {
                "id": draft_id,
                "oid": org_id,
                "gid": group_id,
                "sp": sender_phone[:60],
                "sn": sender_name[:160],
                "ed": json.dumps(merged, ensure_ascii=False),
            },
        )
    db.commit()

    if not merged_has_items and (merged.get("client_name") or merged.get("client_phone") or matched_client):
        # Clean 2-line reply when admin pastes ONLY a phone number, shares a Contact vCard, or types ONLY the client name first!
        c_disp = (matched_client.name if matched_client else None) or merged.get("client_name")
        if matched_client:
            badge_s = "Client existent"
            if client_match_meta.get("match_type") == "fuzzy" and client_match_meta.get("spoken_name"):
                badge_s += f" · potrivit din „{client_match_meta['spoken_name']}”"
            extra_c = []
            if matched_client.phone or merged.get("client_phone"):
                extra_c.append(f"📞 {merged.get('client_phone') or matched_client.phone}")
            if matched_client.email or merged.get("client_email"):
                extra_c.append(f"📧 {merged.get('client_email') or matched_client.email}")
            extra_line = ("\n" + " · ".join(extra_c)) if extra_c else ""
            fuzzy_q = (
                f"\n🔎 _Dacă e client nou (nu {matched_client.name}), scrie „client nou {client_match_meta.get('spoken_name') or c_disp}”._"
                if client_match_meta.get("match_type") == "fuzzy"
                else ""
            )
            ready_msg = (
                f"Am pregătit clientul! 👤 *{c_disp}* ({badge_s}){extra_line}{fuzzy_q}\n"
                f"🎤 Trimite acum mesajul *vocal* (sau text) cu suprafețele, adresa, data și echipa."
            )
        elif not c_disp and merged.get("client_phone"):
            ready_msg = (
                f"📞 *Număr preluat:* *{merged['client_phone']}* _(Client nou)_\n"
                f"🎤 Trimite acum *vocalul* cu numele clientului, suprafețele, adresa și data (sau *📎 Locație*)."
            )
        else:
            extra_c = []
            if merged.get("client_phone"):
                extra_c.append(f"📞 {merged['client_phone']}")
            if merged.get("client_email"):
                extra_c.append(f"📧 {merged['client_email']}")
            if merged.get("resolved_address") or merged.get("site_address"):
                extra_c.append(f"📍 {merged.get('resolved_address') or merged.get('site_address')}")
            extra_line = ("\n" + " · ".join(extra_c)) if extra_c else ""
            ready_msg = (
                f"Adăugăm clientul nou! 👤 *{c_disp}*{extra_line}\n"
                f"🎤 Trimite acum mesajul *vocal* (sau text) cu suprafețele, adresa, data și echipa."
            )
        send_whatsapp_group_text(group_id, ready_msg)
        return {
            "status": "pending_client_header",
            "draft_id": draft_id,
            "client_name": c_disp or merged.get("client_phone"),
        }

    raw_intro = extracted.get("reply_intro")
    if raw_intro and suppress_greeting:
        raw_intro = strip_repeated_greeting(raw_intro)
    preview_msg = format_romanian_preview(
        merged,
        matched_client,
        summary_num,
        date_plan,
        matched_team=matched_team,
        available_teams=available_teams,
        client_match_meta=client_match_meta,
        admin_name=admin_name,
        reply_intro=raw_intro,
        is_update=is_updating_pending,
    )
    send_whatsapp_group_text(group_id, preview_msg)
    _save_chat_memory(db, org_id, group_id, extracted.get("transcript") or body, preview_msg[:220], mark_greeted=True)
    return {
        "status": "pending_confirm",
        "draft_id": draft_id,
        "date_plan": date_plan,
        "total_net": summary_num["total_net"],
    }
