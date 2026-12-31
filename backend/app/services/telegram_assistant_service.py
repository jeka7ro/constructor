"""
Telegram AI Voice & Dispatch Assistant for Davide Chape (multi-tenant, zero hardcoding).

Reuses 100% of the shared AI brain (`voice_quote_service.py` + `voice_assistant_skills.py`) via
contextvars transport injection while adding Telegram-native superpowers:
  - Live `typing` / `upload_document` indicators
  - Context-aware 1-tap Inline Keyboard buttons under previews, PDFs, confirmations & route plans
  - Direct multipart PDF upload (instant, zero intermediate upload latency)
  - Native Voice (`.ogg`), Photo/Screenshot, Contact, Location & Swipe-to-Reply support
  - Native 1-tap `sendContact` card back to Telegram when a brand-new client is created
  - Zero-friction `/id` discovery command + `/menu` quick actions + 1-click webhook registration
"""
from __future__ import annotations

import html
import json
import logging
import os
import re
import uuid
from typing import Any, Dict, List, Optional, Tuple

import httpx
from sqlalchemy import text as sqlt
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)


# ─── Formatting & Smart Context-Aware Inline Keyboards ───────────────────────
def wa_markdown_to_tg_html(text: str) -> str:
    """Converts WhatsApp-style *bold* / _italic_ into safe Telegram HTML (<b> / <i>)."""
    if not text:
        return ""
    s = html.escape(str(text), quote=False)
    # Bold: *text* (non-greedy, not starting/ending with space)
    s = re.sub(r"\*(?!\s)([^*\n]+?)(?<!\s)\*", r"<b>\1</b>", s)
    # Italic: _text_ (avoid matching inside URLs or snake_case identifiers!)
    s = re.sub(r"(?<![A-Za-z0-9/])_(?!\s)([^_\n]+?)(?<!\s)_(?![A-Za-z0-9/])", r"<i>\1</i>", s)
    return s


def build_inline_keyboard_for_message(text: str, team_names: Optional[List[str]] = None) -> Optional[dict]:
    """Automatically attaches smart 1-tap Telegram Inline Keyboards based on the assistant's reply."""
    s = str(text or "")
    # 1. Draft preview waiting for approval -> 1-tap Quote / Planning / Team / Cancel
    if "VERIFICĂ DEVIZUL" in s or "VERIFICĂ COMANDA" in s:
        rows: List[List[dict]] = [
            [
                {"text": "⏳ În Așteptare", "callback_data": "cmd:accept_quote"},
                {"text": "📅 Direct în Planning", "callback_data": "cmd:accept_order"},
            ]
        ]
        t_clean = [t.strip() for t in (team_names or []) if t and "grue" not in t.lower()][:4]
        if t_clean:
            team_row = []
            for tname in t_clean:
                short_lbl = re.sub(r"^Echipa\s+", "", tname, flags=re.IGNORECASE).strip() or tname
                cb = f"cmd:plan:{short_lbl[:18]}"
                team_row.append({"text": f"👷 {short_lbl[:12]}", "callback_data": cb})
            rows.append(team_row)
        rows.append([{"text": "❌ Anulează", "callback_data": "cmd:cancel"}])
        return {"inline_keyboard": rows}

    # 2. Created quote / PDF -> 1-tap Send to client (WA+Email / WA / Email)
    if "Verifică PDF-ul" in s or ("TRIMITE WHATSAPP" in s and "TRIMITE EMAIL" in s):
        return {
            "inline_keyboard": [
                [{"text": "🚀 Trimite WhatsApp + Email", "callback_data": "cmd:send_both"}],
                [
                    {"text": "📱 Doar WhatsApp", "callback_data": "cmd:send_whatsapp"},
                    {"text": "✉️ Doar Email", "callback_data": "cmd:send_email"},
                ],
            ]
        }

    # 3. External send confirmation (`pending_send`) -> 1-tap DA / Anulează
    if "Confirmi să-l trimit clientului" in s:
        return {
            "inline_keyboard": [
                [
                    {"text": "✅ DA, trimite acum", "callback_data": "cmd:accept"},
                    {"text": "❌ Anulează", "callback_data": "cmd:cancel"},
                ]
            ]
        }

    # 4. Optimal route proposal -> 1-tap Apply 07/08/09 in Planning
    if "Aranjează-le așa" in s:
        return {
            "inline_keyboard": [
                [
                    {"text": "✅ Aranjează în Planning (07/08/09)", "callback_data": "cmd:accept"},
                    {"text": "❌ Renunță", "callback_data": "cmd:cancel"},
                ]
            ]
        }

    # 5. Client-only header waiting for voice note -> quick Cancel button
    if "Trimite acum mesajul" in s and "vocal" in s:
        return {"inline_keyboard": [[{"text": "❌ Anulează ciorna", "callback_data": "cmd:cancel"}]]}

    return None


def build_main_menu_keyboard() -> dict:
    return {
        "inline_keyboard": [
            [
                {"text": "➕ Deviz nou", "callback_data": "wiz:new"},
            ],
            [
                {"text": "📅 Azi", "callback_data": "q:ce avem azi"},
                {"text": "📅 Mâine", "callback_data": "q:ce avem mâine"},
            ],
            [
                {"text": "📆 Săptămâna asta", "callback_data": "q:cum stăm săptămâna asta"},
                {"text": "📆 Săptămâna viitoare", "callback_data": "q:ce avem săptămâna viitoare"},
            ],
            [
                {"text": "⏳ Devize în așteptare", "callback_data": "q:câte devize avem în așteptare"},
                {"text": "🌦️ Vremea azi+mâine", "callback_data": "q:care este vremea azi și mâine"},
            ],
            [
                {"text": "👥 Clienți noi", "callback_data": "q:ce clienți noi avem"},
                {"text": "❓ Ajutor", "callback_data": "q:ajutor"},
            ],
        ]
    }


def _build_wizard_client_type_kb() -> dict:
    return {
        "inline_keyboard": [
            [
                {"text": "🆕 Client nou", "callback_data": "wiz:c_new"},
                {"text": "👤 Client existent", "callback_data": "wiz:c_exist"},
            ],
            [{"text": "❌ Anulează", "callback_data": "wiz:cancel"}],
        ]
    }


def _build_wizard_work_type_kb() -> dict:
    return {
        "inline_keyboard": [
            [{"text": "🧱 Doar Chape (Șapă)", "callback_data": "wiz:wt:chape"}],
            [
                {"text": "🫧 Izolație PUR", "callback_data": "wiz:wt:pur"},
                {"text": "💧 Izolație EPS", "callback_data": "wiz:wt:eps"},
            ],
            [
                {"text": "🧱+🫧 Chape + PUR", "callback_data": "wiz:wt:chape_pur"},
                {"text": "🧱+💧 Chape + EPS", "callback_data": "wiz:wt:chape_eps"},
            ],
            [{"text": "❌ Anulează", "callback_data": "wiz:cancel"}],
        ]
    }


def _build_wizard_location_reply_kb() -> dict:
    return {
        "keyboard": [
            [{"text": "📍 Trimite locația mea actuală", "request_location": True}],
            [{"text": "⏭️ Fără adresă acum"}],
        ],
        "resize_keyboard": True,
        "one_time_keyboard": True,
    }


def _parse_dims_fast(text: str, default_thickness: float = 6.0) -> Optional[Tuple[float, float, dict]]:
    """Fast parser for short surface/thickness inputs like '140 cu 7', '140x7', '140 8', '140 m2 7 cm plasa folie'."""
    s = (text or "").strip()
    if not s:
        return None
    low = s.lower()
    m = re.search(r"(\d+(?:[.,]\d+)?)\s*(?:m2|m²|mp)?\s*(?:cu|x|×|\*|pe|/|de|,|\s+)\s*(\d+(?:[.,]\d+)?)\s*(?:cm)?", low)
    if m:
        surf = float(m.group(1).replace(",", "."))
        th = float(m.group(2).replace(",", "."))
    else:
        m1 = re.search(r"(\d+(?:[.,]\d+)?)\s*(?:m2|m²|mp)?$", low)
        if not m1:
            return None
        surf = float(m1.group(1).replace(",", "."))
        th = default_thickness
    if surf <= 0 or surf > 50000 or th <= 0 or th > 100:
        return None
    opts = {
        "has_mesh": bool(re.search(r"(plas|treillis|metal|armat)", low)),
        "has_foil": bool(re.search(r"(foli|film|plast)", low)),
        "has_duramint": True,
        "aspiration": bool(re.search(r"(aspir)", low)),
        "niveller": bool(re.search(r"(laser|nivel)", low)),
        "poncage": bool(re.search(r"(ponc|ponç|slef|șlef|rabot)", low)),
        "protection": bool(re.search(r"(protec|1\s*m)", low)),
    }
    return surf, th, opts


# ─── Low-Level Telegram Bot API Helpers ──────────────────────────────────────
def _tg_api_url(bot_token: str, method: str) -> str:
    return f"https://api.telegram.org/bot{bot_token.strip()}/{method}"


def tg_send_chat_action(bot_token: str, chat_id: str, action: str = "typing") -> None:
    if not bot_token or not chat_id:
        return
    try:
        httpx.post(
            _tg_api_url(bot_token, "sendChatAction"),
            json={"chat_id": chat_id, "action": action},
            timeout=5.0,
        )
    except Exception:
        pass


def tg_send_message(
    bot_token: str,
    chat_id: str,
    text: str,
    reply_markup: Optional[dict] = None,
    parse_mode: str = "HTML",
    already_html: bool = False,
) -> bool:
    if not bot_token or not chat_id or not text:
        return False
    formatted = text if (already_html or parse_mode != "HTML") else wa_markdown_to_tg_html(text)
    payload: Dict[str, Any] = {
        "chat_id": chat_id,
        "text": formatted,
        "disable_web_page_preview": True,
    }
    if parse_mode:
        payload["parse_mode"] = parse_mode
    if reply_markup:
        payload["reply_markup"] = reply_markup
    try:
        r = httpx.post(_tg_api_url(bot_token, "sendMessage"), json=payload, timeout=12.0)
        if r.status_code == 200:
            return True
        # Fallback without HTML formatting if Telegram rejected a tag
        if parse_mode == "HTML" and r.status_code == 400:
            payload.pop("parse_mode", None)
            payload["text"] = text
            r2 = httpx.post(_tg_api_url(bot_token, "sendMessage"), json=payload, timeout=12.0)
            return r2.status_code == 200
        logger.warning(f"[TelegramAssistant] sendMessage HTTP {r.status_code}: {r.text[:200]}")
        return False
    except Exception as e:
        logger.error(f"[TelegramAssistant] sendMessage failed: {e}")
        return False


def tg_send_document(
    bot_token: str,
    chat_id: str,
    pdf_path: str,
    filename: str,
    caption: str,
    reply_markup: Optional[dict] = None,
) -> bool:
    if not bot_token or not chat_id or not pdf_path or not os.path.exists(pdf_path):
        return False
    tg_send_chat_action(bot_token, chat_id, "upload_document")
    cap_html = wa_markdown_to_tg_html(caption or "")
    # Telegram caption limit is 1024 chars
    if len(cap_html) > 1000:
        cap_html = cap_html[:995] + "…"
    data: Dict[str, Any] = {
        "chat_id": chat_id,
        "caption": cap_html,
        "parse_mode": "HTML",
    }
    if reply_markup:
        data["reply_markup"] = json.dumps(reply_markup, ensure_ascii=False)
    try:
        with open(pdf_path, "rb") as f:
            r = httpx.post(
                _tg_api_url(bot_token, "sendDocument"),
                data=data,
                files={"document": (filename or "Devis.pdf", f, "application/pdf")},
                timeout=30.0,
            )
        if r.status_code == 200:
            return True
        # Fallback plain caption if HTML failed
        if r.status_code == 400:
            data.pop("parse_mode", None)
            data["caption"] = (caption or "")[:1000]
            with open(pdf_path, "rb") as f:
                r2 = httpx.post(
                    _tg_api_url(bot_token, "sendDocument"),
                    data=data,
                    files={"document": (filename or "Devis.pdf", f, "application/pdf")},
                    timeout=30.0,
                )
            return r2.status_code == 200
        logger.warning(f"[TelegramAssistant] sendDocument HTTP {r.status_code}: {r.text[:200]}")
        return False
    except Exception as e:
        logger.error(f"[TelegramAssistant] sendDocument failed: {e}")
        return False


def tg_send_audio_bytes(
    bot_token: str,
    chat_id: str,
    audio_bytes: bytes,
    media_type: str = "audio/mpeg",
    title: str = "Răspuns vocal Davide Chape",
) -> bool:
    """Sends a synthesized studio Neural voice reply directly into Telegram when admin spoke by voice."""
    if not bot_token or not chat_id or not audio_bytes:
        return False
    ext = "mp3" if "mpeg" in media_type else "wav"
    try:
        r = httpx.post(
            _tg_api_url(bot_token, "sendAudio"),
            data={"chat_id": chat_id, "title": title[:64], "performer": "Davide Chape AI"},
            files={"audio": (f"raspuns_asistent.{ext}", audio_bytes, media_type)},
            timeout=25.0,
        )
        return r.status_code == 200
    except Exception as e:
        logger.warning(f"[TelegramAssistant] sendAudio failed: {e}")
        return False


def tg_send_contact(
    bot_token: str,
    chat_id: str,
    full_name: str,
    phone: str,
    email: Optional[str] = None,
    address: Optional[str] = None,
) -> bool:
    """Sends a native 1-tap Telegram Contact card so Iulian can save a new client straight to phone Contacts."""
    if not bot_token or not chat_id or not full_name or not phone:
        return False
    digits = re.sub(r"\D", "", str(phone))
    if digits.startswith("00"):
        digits = digits[2:]
    elif digits.startswith("0") and len(digits) in (9, 10):
        digits = "32" + digits[1:]
    if len(digits) < 8:
        return False
    parts = str(full_name).strip().split(None, 1)
    first_name = parts[0] if parts else str(full_name).strip()
    last_name = parts[1] if len(parts) > 1 else ""
    payload: Dict[str, Any] = {
        "chat_id": chat_id,
        "phone_number": f"+{digits}",
        "first_name": first_name[:64],
    }
    if last_name:
        payload["last_name"] = last_name[:64]
    try:
        r = httpx.post(_tg_api_url(bot_token, "sendContact"), json=payload, timeout=10.0)
        return r.status_code == 200
    except Exception as e:
        logger.warning(f"[TelegramAssistant] sendContact failed: {e}")
        return False


def tg_answer_callback_query(bot_token: str, callback_query_id: str, text: str = "") -> None:
    if not bot_token or not callback_query_id:
        return
    try:
        httpx.post(
            _tg_api_url(bot_token, "answerCallbackQuery"),
            json={"callback_query_id": callback_query_id, "text": text[:180]},
            timeout=6.0,
        )
    except Exception:
        pass


async def tg_download_file(bot_token: str, file_id: str) -> Tuple[Optional[bytes], Optional[str]]:
    """Downloads a voice note or photo from Telegram Bot API via getFile -> file bytes."""
    if not bot_token or not file_id:
        return None, None
    try:
        async with httpx.AsyncClient(timeout=25.0) as client_http:
            r_meta = await client_http.get(_tg_api_url(bot_token, "getFile"), params={"file_id": file_id})
            r_meta.raise_for_status()
            j = r_meta.json()
            fpath = (j.get("result") or {}).get("file_path")
            if not fpath:
                return None, None
            dl_url = f"https://api.telegram.org/file/bot{bot_token.strip()}/{fpath}"
            r_bin = await client_http.get(dl_url)
            r_bin.raise_for_status()
            ct = (r_bin.headers.get("content-type") or "").lower()
            ext = fpath.lower().rsplit(".", 1)[-1] if "." in fpath else ""
            if ext in ("oga", "ogg", "opus") or "ogg" in ct:
                mime = "audio/ogg"
            elif ext == "mp3" or "mpeg" in ct:
                mime = "audio/mpeg"
            elif ext in ("m4a", "mp4"):
                mime = "audio/mp4"
            elif ext == "png" or "png" in ct:
                mime = "image/png"
            elif ext == "webp" or "webp" in ct:
                mime = "image/webp"
            elif ext in ("jpg", "jpeg") or "jpeg" in ct:
                mime = "image/jpeg"
            else:
                mime = ct or "application/octet-stream"
            return r_bin.content, mime
    except Exception as e:
        logger.error(f"[TelegramAssistant] File download failed ({file_id}): {e}")
        return None, None


def register_telegram_assistant_webhook(
    bot_token: str,
    webhook_url: str,
    secret_token: Optional[str] = None,
) -> dict:
    """Registers the webhook URL + quick slash commands on Telegram Bot API and returns bot username."""
    tok = (bot_token or "").strip()
    if not tok:
        return {"ok": False, "error": "Missing bot token"}
    try:
        r_me = httpx.get(_tg_api_url(tok, "getMe"), timeout=10.0)
        me_json = r_me.json() if r_me.status_code == 200 else {}
        if not me_json.get("ok"):
            return {"ok": False, "error": f"Invalid Telegram Bot Token ({r_me.status_code})"}
        bot_info = me_json.get("result") or {}

        wh_payload: Dict[str, Any] = {
            "url": webhook_url,
            "allowed_updates": ["message", "callback_query"],
            "drop_pending_updates": False,
        }
        if secret_token and secret_token.strip():
            wh_payload["secret_token"] = secret_token.strip()
        r_wh = httpx.post(_tg_api_url(tok, "setWebhook"), json=wh_payload, timeout=12.0)
        wh_json = r_wh.json() if r_wh.status_code == 200 else {"ok": False, "description": r_wh.text[:200]}

        # Set handy Romanian/French slash commands in Telegram's "/" button
        cmds = [
            {"command": "nou", "description": "➕ Creează rapid un deviz nou (ghidat cu butoane)"},
            {"command": "menu", "description": "Meniu rapid (Deviz nou, Azi, Mâine, Vremea)"},
            {"command": "azi", "description": "Lucrările programate azi"},
            {"command": "maine", "description": "Lucrările programate mâine"},
            {"command": "asteptare", "description": "Devize în așteptare"},
            {"command": "vremea", "description": "Prognoză meteo Belgia (azi + mâine)"},
            {"command": "help", "description": "Ce știe să facă asistentul"},
            {"command": "id", "description": "Afișează ID-ul acestui chat/grup"},
        ]
        try:
            httpx.post(_tg_api_url(tok, "setMyCommands"), json={"commands": cmds}, timeout=8.0)
        except Exception:
            pass

        return {
            "ok": bool(wh_json.get("ok")),
            "bot_username": bot_info.get("username"),
            "bot_name": bot_info.get("first_name"),
            "webhook_url": webhook_url,
            "description": wh_json.get("description"),
        }
    except Exception as e:
        return {"ok": False, "error": str(e)}


# ─── Organization Lookup (Multi-Tenant, Zero Hardcoding) ─────────────────────
def _find_org_for_telegram_chat(db: Session, chat_id: str) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """
    Returns (organization_id, bot_token, fallback_bot_token):
      - If `chat_id` is whitelisted in an org's `telegram_assistant_chat_ids` AND `telegram_assistant_enabled=TRUE`,
        returns `(org_id, bot_token, bot_token)`.
      - Otherwise returns `(None, None, any_configured_bot_token)` so `/id` or `/start` can still tell the admin their chat_id!
    """
    env_tok = (os.getenv("TELEGRAM_VOICE_BOT_TOKEN") or "").strip()
    fallback_tok = env_tok or None
    cid = str(chat_id or "").strip()
    try:
        rows = db.execute(
            sqlt(
                "SELECT id, COALESCE(telegram_assistant_enabled, FALSE) AS en, "
                "COALESCE(telegram_assistant_bot_token, '') AS tok, "
                "COALESCE(telegram_assistant_chat_ids, '') AS cids "
                "FROM saas_app.organizations"
            )
        ).fetchall()
        for row in rows:
            row_tok = str(row.tok or "").strip() or env_tok
            if row_tok and not fallback_tok:
                fallback_tok = row_tok
            if not bool(row.en):
                continue
            allowed_list = [x.strip() for x in re.split(r"[,;\s]+", str(row.cids or "")) if x.strip()]
            if cid and cid in allowed_list:
                return str(row.id), row_tok, fallback_tok
    except Exception as e:
        try:
            db.rollback()
        except Exception:
            pass
        logger.debug(f"[TelegramAssistant] org lookup note: {e}")
    return None, None, fallback_tok


# ─── Guided Quick-Quote Wizard (1-tap Buttons + Voice/Text/GPS) ─────────────
def _get_tg_wizard_draft(db: Session, tg_group_key: str) -> Optional[dict]:
    row = db.execute(
        sqlt(
            "SELECT id, extracted_data FROM saas_app.voice_quote_drafts "
            "WHERE group_id = :gid AND status = 'pending_confirm' "
            "  AND updated_at >= NOW() - INTERVAL '45 minutes' "
            "ORDER BY updated_at DESC LIMIT 1"
        ),
        {"gid": tg_group_key},
    ).fetchone()
    if row and isinstance(row.extracted_data, dict) and row.extracted_data.get("tg_wizard"):
        return {"id": row.id, "data": dict(row.extracted_data)}
    return None


def _save_tg_wizard_draft(
    db: Session,
    org_id: str,
    tg_group_key: str,
    sender_id: str,
    sender_name: str,
    data: dict,
    draft_id: Optional[str] = None,
) -> str:
    if draft_id:
        db.execute(
            sqlt("UPDATE saas_app.voice_quote_drafts SET extracted_data = CAST(:ed AS jsonb), updated_at = NOW() WHERE id = :id"),
            {"ed": json.dumps(data, ensure_ascii=False), "id": draft_id},
        )
        db.commit()
        return draft_id
    # Expire any prior pending_confirm for this Telegram chat so wizard starts completely fresh
    db.execute(
        sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE group_id = :gid AND status = 'pending_confirm'"),
        {"gid": tg_group_key},
    )
    new_id = str(uuid.uuid4())
    db.execute(
        sqlt(
            "INSERT INTO saas_app.voice_quote_drafts "
            "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, created_at, updated_at) "
            "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_confirm', CAST(:ed AS jsonb), NOW(), NOW())"
        ),
        {
            "id": new_id,
            "oid": org_id,
            "gid": tg_group_key,
            "sp": f"tg:{sender_id}",
            "sn": sender_name[:160],
            "ed": json.dumps(data, ensure_ascii=False),
        },
    )
    db.commit()
    return new_id


def _finalize_wizard_to_preview(
    db: Session,
    org_id: str,
    bot_token: str,
    chat_id: str,
    tg_group_key: str,
    sender_id: str,
    sender_name: str,
    draft_id: str,
    data: dict,
    team_names: List[str],
) -> dict:
    """Closes the wizard state, computes exact Davide Chape pricing + sand tons, and sends the official 1-tap preview!"""
    from app.services.voice_quote_service import (
        match_existing_client,
        compute_draft_pricing_and_volumes,
        get_date_planning_summary,
        match_team_by_name,
        format_romanian_preview,
        _save_chat_memory,
    )
    from app.services.voice_assistant_skills import resolve_admin_first_name

    data.pop("tg_wizard", None)
    dist_km = float(data.get("distance_km") or 0.0)
    matched_client, client_match_meta = match_existing_client(db, org_id, data)
    summary_num, _, _ = compute_draft_pricing_and_volumes(db, org_id, data, matched_client, dist_km)
    date_plan = get_date_planning_summary(db, org_id, data.get("approximate_date"))
    matched_team = match_team_by_name(db, org_id, data.get("team_name")) if data.get("team_name") else None
    _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)

    admin_name = resolve_admin_first_name(sender_name)
    preview_msg = format_romanian_preview(
        data,
        matched_client,
        summary_num,
        date_plan,
        matched_team=matched_team,
        available_teams=team_names,
        client_match_meta=client_match_meta,
        admin_name=admin_name,
        reply_intro=f"Gata, {admin_name}, uite calculul complet — verifică și apasă butonul dorit:",
        is_update=False,
    )
    kb = build_inline_keyboard_for_message(preview_msg, team_names=team_names)
    tg_send_message(bot_token, chat_id, preview_msg, reply_markup=kb)
    _save_chat_memory(db, org_id, tg_group_key, "Deviz nou (wizard)", preview_msg[:220], mark_greeted=True)
    return {"status": "wizard_completed_preview", "draft_id": draft_id, "total_net": summary_num["total_net"]}


def _prompt_wizard_address(bot_token: str, chat_id: str, client_summary: str) -> None:
    tg_send_message(
        bot_token,
        chat_id,
        f"✅ Client: {client_summary}\n\n"
        f"📍 <b>Pas 2 — Adresa șantierului:</b>\n"
        f"Apasă butonul <b>📍 Trimite locația mea actuală</b> de jos (1 tap GPS!) — sau scrie / spune vocal adresa:",
        reply_markup=_build_wizard_location_reply_kb(),
        parse_mode="HTML",
        already_html=True,
    )


def _prompt_wizard_work_type(bot_token: str, chat_id: str, addr_note: str) -> None:
    # First remove the temporary GPS ReplyKeyboard cleanly, then show the inline work-type buttons
    tg_send_message(
        bot_token,
        chat_id,
        f"{addr_note}\n\n🧱 <b>Pas 3 — Ce lucrare facem?</b>",
        reply_markup={"remove_keyboard": True},
        parse_mode="HTML",
        already_html=True,
    )
    tg_send_message(
        bot_token,
        chat_id,
        "Alege prestația:",
        reply_markup=_build_wizard_work_type_kb(),
    )


def _prompt_wizard_iso_dims(bot_token: str, chat_id: str, iso_type: str, chape_surf: Optional[float] = None) -> None:
    lbl = "Izolație PUR (spumă)" if iso_type == "pur" else "Izolație EPS (lichidă)"
    if chape_surf and chape_surf > 0:
        s_disp = f"{chape_surf:g}"
        kb = {
            "inline_keyboard": [
                [
                    {"text": f"= {s_disp} m² · 6 cm", "callback_data": "wiz:iso_quick:6"},
                    {"text": f"= {s_disp} m² · 8 cm", "callback_data": "wiz:iso_quick:8"},
                ],
                [
                    {"text": f"= {s_disp} m² · 10 cm", "callback_data": "wiz:iso_quick:10"},
                    {"text": f"= {s_disp} m² · 12 cm", "callback_data": "wiz:iso_quick:12"},
                ],
                [{"text": "❌ Anulează", "callback_data": "wiz:cancel"}],
            ]
        }
        tg_send_message(
            bot_token,
            chat_id,
            f"🫧 <b>{lbl}</b> — apasă pentru aceeași suprafață (<b>{s_disp} m²</b>) sau scrie / zi vocal altă suprafață și grosime (ex: <code>100 cu 8, aspirare, ponçage</code>):",
            reply_markup=kb,
            parse_mode="HTML",
            already_html=True,
        )
    else:
        tg_send_message(
            bot_token,
            chat_id,
            f"🫧 <b>{lbl}</b> — scrie sau spune vocal <b>suprafața (m²) și grosimea (cm)</b> (ex: <code>120 cu 8</code> sau <code>100 cu 10, aspirare, ponçage</code>):",
            reply_markup={"inline_keyboard": [[{"text": "❌ Anulează", "callback_data": "wiz:cancel"}]]},
            parse_mode="HTML",
            already_html=True,
        )


async def _handle_telegram_wizard(
    db: Session,
    org_id: str,
    bot_token: str,
    chat_id: str,
    tg_group_key: str,
    sender_id: str,
    sender_name: str,
    team_names: List[str],
    cb_id: str = "",
    cb_data: str = "",
    msg: Optional[dict] = None,
    raw_text: str = "",
    cmd_word: str = "",
) -> Optional[dict]:
    """
    Handles the Telegram guided Quick-Quote Wizard (`➕ Deviz nou`).
    Returns a response dict if handled by the wizard, or None to fall through to normal AI chat!
    """
    from app.models import Client, WorkOrder
    from sqlalchemy import func
    from app.services.voice_quote_service import (
        _parse_phone_paste_shortcut,
        extract_quote_from_message,
        geocode_and_distance,
        match_existing_client,
        reverse_geocode_and_distance,
    )

    # 1. Start new wizard via button (`wiz:new`) or `/nou`
    if cb_data == "wiz:new" or cmd_word == "/nou":
        if cb_id:
            tg_answer_callback_query(bot_token, cb_id, "Deviz nou...")
        data = {
            "entry_mode": "quote",
            "work_type": "new",
            "client_language": "fr",
            "tg_wizard": {"step": "client_type"},
        }
        _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data)
        tg_send_message(
            bot_token,
            chat_id,
            "➕ <b>Deviz nou — Pas 1:</b>\nAlege tipul de client:",
            reply_markup=_build_wizard_client_type_kb(),
            parse_mode="HTML",
            already_html=True,
        )
        return {"status": "wizard_started"}

    # 2. Cancel wizard explicitly
    if cb_data == "wiz:cancel":
        if cb_id:
            tg_answer_callback_query(bot_token, cb_id, "Anulat")
        db.execute(
            sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE group_id = :gid AND status = 'pending_confirm'"),
            {"gid": tg_group_key},
        )
        db.commit()
        tg_send_message(bot_token, chat_id, "Am anulat devizul nou.", reply_markup={"remove_keyboard": True})
        return {"status": "wizard_cancelled"}

    wiz = _get_tg_wizard_draft(db, tg_group_key)
    if not wiz:
        if cb_data.startswith("wiz:"):
            if cb_id:
                tg_answer_callback_query(bot_token, cb_id, "Sesiunea a expirat — apasă ➕ Deviz nou.")
            return {"status": "wizard_expired"}
        return None

    # Allow normal non-wizard buttons (`q:...`, `cmd:...`) or slash commands to exit wizard cleanly
    if (cb_data and not cb_data.startswith("wiz:")) or (cmd_word and cmd_word != "/nou"):
        return None
    if raw_text and raw_text.strip().lower() in ("anuleaza", "anulează", "stop", "cancel", "renunta", "renunță"):
        db.execute(
            sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE id = :id"),
            {"id": wiz["id"]},
        )
        db.commit()
        tg_send_message(bot_token, chat_id, "Am anulat devizul nou.", reply_markup={"remove_keyboard": True})
        return {"status": "wizard_cancelled"}

    draft_id = wiz["id"]
    data = wiz["data"]
    wstate = dict(data.get("tg_wizard") or {})
    step = str(wstate.get("step") or "")

    # ── Callback actions inside wizard ──
    if cb_data == "wiz:c_new":
        tg_answer_callback_query(bot_token, cb_id, "Client nou")
        data["force_new_client"] = True
        wstate["step"] = "client_new_info"
        data["tg_wizard"] = wstate
        _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)
        tg_send_message(
            bot_token,
            chat_id,
            "🆕 <b>Client nou:</b>\nTrimite <b>Nume Prenume + Telefon</b> (scris, vocal, număr lipit din Apeluri, Contact 📎 sau screenshot):",
            reply_markup={"inline_keyboard": [[{"text": "❌ Anulează", "callback_data": "wiz:cancel"}]]},
            parse_mode="HTML",
            already_html=True,
        )
        return {"status": "wizard_client_new_prompt"}

    if cb_data == "wiz:c_exist":
        tg_answer_callback_query(bot_token, cb_id, "Client existent")
        data["force_new_client"] = False
        wstate["step"] = "client_existing_pick"
        data["tg_wizard"] = wstate
        _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)

        # Fetch top 6 real clients (by work_order activity, fallback recent)
        top_rows = (
            db.query(Client, func.count(WorkOrder.id).label("cnt"))
            .outerjoin(WorkOrder, WorkOrder.client_id == Client.id)
            .filter(Client.organization_id == org_id)
            .group_by(Client.id)
            .order_by(func.count(WorkOrder.id).desc(), Client.created_at.desc())
            .limit(12)
            .all()
        )
        picks: List[Client] = []
        for cl, _cnt in top_rows:
            nm = (cl.name or "").strip()
            if not nm or nm.lower() in ("client", "client necunoscut", "none"):
                continue
            picks.append(cl)
            if len(picks) >= 6:
                break

        rows_kb: List[List[dict]] = []
        for i in range(0, len(picks), 2):
            row_btns = []
            for cl in picks[i:i + 2]:
                row_btns.append({"text": f"👤 {cl.name[:22]}", "callback_data": f"wiz:pick_c:{cl.id}"})
            rows_kb.append(row_btns)
        rows_kb.append([{"text": "🆕 Mai bine Client nou", "callback_data": "wiz:c_new"}, {"text": "❌ Anulează", "callback_data": "wiz:cancel"}])
        tg_send_message(
            bot_token,
            chat_id,
            "👤 <b>Client existent:</b>\nAlege rapid de mai jos sau <b>scrie / spune vocal numele clientului</b>:",
            reply_markup={"inline_keyboard": rows_kb},
            parse_mode="HTML",
            already_html=True,
        )
        return {"status": "wizard_client_existing_prompt"}

    if cb_data.startswith("wiz:pick_c:"):
        cid_pick = cb_data.split("wiz:pick_c:", 1)[1].strip()
        cl = db.query(Client).filter(Client.id == cid_pick, Client.organization_id == org_id).first()
        if not cl:
            tg_answer_callback_query(bot_token, cb_id, "Client negăsit")
            return {"status": "wizard_client_missing"}
        tg_answer_callback_query(bot_token, cb_id, cl.name[:40])
        data["client_name"] = cl.name
        data["force_new_client"] = False
        if cl.phone:
            data["client_phone"] = cl.phone
        if cl.email:
            data["client_email"] = cl.email
        if cl.client_type:
            data["client_type"] = cl.client_type
        if cl.preferred_language:
            data["client_language"] = cl.preferred_language
        wstate["step"] = "address"
        data["tg_wizard"] = wstate
        _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)
        ph_s = f" · 📞 {html.escape(cl.phone)}" if cl.phone else ""
        _prompt_wizard_address(bot_token, chat_id, f"<b>{html.escape(cl.name)}</b> (existent){ph_s}")
        return {"status": "wizard_client_picked"}

    if cb_data.startswith("wiz:wt:"):
        wt = cb_data.split("wiz:wt:", 1)[1].strip()
        tg_answer_callback_query(bot_token, cb_id, "Selectat!")
        wstate["work_choice"] = wt
        if wt in ("chape", "chape_pur", "chape_eps"):
            wstate["step"] = "chape_dims"
            data["tg_wizard"] = wstate
            _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)
            tg_send_message(
                bot_token,
                chat_id,
                "🧱 <b>Chape (Șapă) — Pas 4:</b>\nScrie sau spune vocal <b>suprafața (m²) și grosimea (cm)</b> (ex: <code>140 cu 7</code> sau <code>180 cu 8, plasă, folie</code>):",
                reply_markup={"inline_keyboard": [[{"text": "❌ Anulează", "callback_data": "wiz:cancel"}]]},
                parse_mode="HTML",
                already_html=True,
            )
            return {"status": "wizard_chape_dims_prompt"}
        else:
            iso_t = "pur" if wt == "pur" else "eps"
            wstate["iso_type"] = iso_t
            wstate["step"] = "iso_dims"
            data["tg_wizard"] = wstate
            _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)
            _prompt_wizard_iso_dims(bot_token, chat_id, iso_t, chape_surf=None)
            return {"status": "wizard_iso_dims_prompt"}

    if cb_data.startswith("wiz:iso_quick:"):
        th_val = float(cb_data.split("wiz:iso_quick:", 1)[1] or 8)
        tg_answer_callback_query(bot_token, cb_id, f"{th_val:g} cm")
        iso_t = wstate.get("iso_type") or ("eps" if "eps" in str(wstate.get("work_choice") or "") else "pur")
        surfs = data.get("surfaces") or []
        base_m2 = float(surfs[0]["surface"]) if surfs else 0.0
        if base_m2 <= 0:
            return {"status": "wizard_missing_base_m2"}
        data["isolations"] = [{
            "type": iso_t,
            "surface": base_m2,
            "thickness": th_val,
            "isolation_pur_aspiration": False,
            "isolation_pur_niveller": False,
            "isolation_pur_poncage": False,
            "isolation_pur_protection": False,
        }]
        return _finalize_wizard_to_preview(db, org_id, bot_token, chat_id, tg_group_key, sender_id, sender_name, draft_id, data, team_names)

    # ── Message inputs (text, voice, contact, photo, GPS location) during an active wizard step ──
    if not msg:
        return None

    tg_send_chat_action(bot_token, chat_id, "typing")

    # Helper to download voice/photo when user answers a wizard step by voice or photo!
    async def _extract_via_ai_if_media() -> Optional[dict]:
        m_bytes, m_mime, is_img = None, None, False
        if msg.get("voice") or msg.get("audio"):
            v_obj = msg.get("voice") or msg.get("audio")
            m_bytes, m_mime = await tg_download_file(bot_token, v_obj.get("file_id"))
        elif msg.get("photo"):
            m_bytes, m_mime = await tg_download_file(bot_token, msg["photo"][-1].get("file_id"))
            is_img = True
        if m_bytes:
            return extract_quote_from_message(
                text_body=raw_text,
                audio_bytes=None if is_img else m_bytes,
                audio_mime="audio/ogg" if is_img else (m_mime or "audio/ogg"),
                image_bytes=m_bytes if is_img else None,
                image_mime=(m_mime or "image/jpeg") if is_img else "image/jpeg",
                existing_draft=data,
                active_status="pending_confirm",
                available_teams=team_names,
                admin_name=sender_name,
                suppress_greeting=True,
            )
        return None

    # STEP: client_existing_pick (typed or spoken client name)
    if step == "client_existing_pick":
        q_name = raw_text
        ai_res = await _extract_via_ai_if_media()
        if ai_res:
            q_name = (ai_res.get("client_name") or ai_res.get("transcript") or raw_text or "").strip()
        if not q_name:
            tg_send_message(bot_token, chat_id, "Spune-mi numele clientului existent (sau apasă un buton de mai sus).")
            return {"status": "wizard_retry_client"}
        matched_c, _meta = match_existing_client(db, org_id, {"client_name": q_name})
        if matched_c:
            data["client_name"] = matched_c.name
            if matched_c.phone:
                data["client_phone"] = matched_c.phone
            if matched_c.email:
                data["client_email"] = matched_c.email
            if matched_c.client_type:
                data["client_type"] = matched_c.client_type
            if matched_c.preferred_language:
                data["client_language"] = matched_c.preferred_language
            ph_s = f" · 📞 {html.escape(matched_c.phone)}" if matched_c.phone else ""
            c_lbl = f"<b>{html.escape(matched_c.name)}</b> (existent){ph_s}"
        else:
            data["client_name"] = q_name
            data["force_new_client"] = True
            c_lbl = f"<b>{html.escape(q_name)}</b> (client nou — nu era în bază)"
        wstate["step"] = "address"
        data["tg_wizard"] = wstate
        _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)
        _prompt_wizard_address(bot_token, chat_id, c_lbl)
        return {"status": "wizard_client_entered"}

    # STEP: client_new_info (name + phone via text, pasted phone, contact, voice, or screenshot)
    if step == "client_new_info":
        if msg.get("contact"):
            ct = msg["contact"]
            fn = " ".join(p for p in [ct.get("first_name"), ct.get("last_name")] if p).strip()
            ph = str(ct.get("phone_number") or "").strip()
            if fn:
                data["client_name"] = fn
            if ph:
                data["client_phone"] = ph
        else:
            ai_res = await _extract_via_ai_if_media()
            if ai_res:
                for k in ("client_name", "client_phone", "client_email", "client_type", "site_address", "surfaces", "isolations", "approximate_date", "team_name"):
                    if ai_res.get(k):
                        data[k] = ai_res[k]
            else:
                ph_sc = _parse_phone_paste_shortcut(raw_text, has_pending_draft=True)
                if ph_sc:
                    if ph_sc.get("client_phone"):
                        data["client_phone"] = ph_sc["client_phone"]
                    if ph_sc.get("client_name"):
                        data["client_name"] = ph_sc["client_name"]
                elif raw_text:
                    # Extract optional email + phone + remaining name
                    rem = raw_text
                    m_em = re.search(r"[\w.+-]+@[\w-]+\.[\w.-]+", rem)
                    if m_em:
                        data["client_email"] = m_em.group(0).strip()
                        rem = rem.replace(m_em.group(0), " ")
                    m_ph = re.search(r"((?:\+|00)?\d[\d\s./()-]{7,18}\d)", rem)
                    if m_ph:
                        digs = re.sub(r"\D", "", m_ph.group(1))
                        if 8 <= len(digs) <= 15:
                            data["client_phone"] = ("+" + digs[2:]) if digs.startswith("00") else (("+" + digs) if m_ph.group(1).strip().startswith("+") else digs)
                            rem = rem.replace(m_ph.group(0), " ")
                    clean_nm = re.sub(r"\s+", " ", rem).strip(" ,;-:")
                    if clean_nm:
                        data["client_name"] = clean_nm

        # If user pasted ONLY a phone number first, ask 1 short line for the name!
        if data.get("client_phone") and not data.get("client_name"):
            _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)
            tg_send_message(
                bot_token,
                chat_id,
                f"📞 Număr salvat: <b>{html.escape(data['client_phone'])}</b>\nAcum scrie sau spune vocal <b>Numele și Prenumele clientului</b>:",
                parse_mode="HTML",
                already_html=True,
            )
            return {"status": "wizard_waiting_client_name"}

        if not data.get("client_name"):
            tg_send_message(bot_token, chat_id, "Scrie sau spune vocal numele clientului (și opțional telefonul).")
            return {"status": "wizard_retry_client_new"}

        # Shortcut: if user dictated surfaces right away in their voice note -> jump straight to final preview!
        if data.get("surfaces") or data.get("isolations"):
            if data.get("site_address") and not data.get("resolved_address"):
                fmt_a, la, lo, dkm = geocode_and_distance(db, org_id, data["site_address"])
                data.update({"site_address": fmt_a, "resolved_address": fmt_a, "site_latitude": la, "site_longitude": lo, "distance_km": dkm})
            return _finalize_wizard_to_preview(db, org_id, bot_token, chat_id, tg_group_key, sender_id, sender_name, draft_id, data, team_names)

        wstate["step"] = "address"
        data["tg_wizard"] = wstate
        _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)
        ph_s = f" · 📞 {html.escape(data['client_phone'])}" if data.get("client_phone") else ""
        _prompt_wizard_address(bot_token, chat_id, f"<b>{html.escape(data['client_name'])}</b> (nou){ph_s}")
        return {"status": "wizard_client_new_saved"}

    # STEP: address (1-tap GPS pin, skip button, text address, or voice address)
    if step == "address":
        addr_note = "⏭️ Adresă lăsată necompletată deocamdată."
        if msg.get("location"):
            loc = msg["location"]
            fmt_a, la, lo, dkm = reverse_geocode_and_distance(db, org_id, float(loc["latitude"]), float(loc["longitude"]))
            data.update({
                "site_address": fmt_a,
                "resolved_address": fmt_a,
                "site_latitude": la,
                "site_longitude": lo,
                "distance_km": dkm,
                "gps_source_label": "Locație Telegram GPS",
            })
            km_s = f" ({dkm:.0f} km)" if dkm > 0 else ""
            addr_note = f"📍 Adresă GPS preluată: <b>{html.escape(fmt_a)}</b>{km_s}"
        elif raw_text and "fără adresă" in raw_text.lower():
            pass
        else:
            addr_in = raw_text
            ai_res = await _extract_via_ai_if_media()
            if ai_res:
                addr_in = (ai_res.get("site_address") or ai_res.get("transcript") or raw_text or "").strip()
            if addr_in:
                fmt_a, la, lo, dkm = geocode_and_distance(db, org_id, addr_in)
                data.update({
                    "site_address": fmt_a,
                    "resolved_address": fmt_a,
                    "site_latitude": la,
                    "site_longitude": lo,
                    "distance_km": dkm,
                })
                km_s = f" ({dkm:.0f} km)" if dkm > 0 else ""
                addr_note = f"📍 Adresă: <b>{html.escape(fmt_a)}</b>{km_s}"
        wstate["step"] = "work_type"
        data["tg_wizard"] = wstate
        _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)
        _prompt_wizard_work_type(bot_token, chat_id, addr_note)
        return {"status": "wizard_address_saved"}

    # STEP: chape_dims
    if step == "chape_dims":
        ai_res = await _extract_via_ai_if_media()
        if ai_res and ai_res.get("surfaces"):
            data["surfaces"] = ai_res["surfaces"]
            if ai_res.get("isolations"):
                data["isolations"] = ai_res["isolations"]
            if ai_res.get("approximate_date"):
                data["approximate_date"] = ai_res["approximate_date"]
            if ai_res.get("team_name"):
                data["team_name"] = ai_res["team_name"]
        else:
            parsed_d = _parse_dims_fast(raw_text, default_thickness=6.0)
            if not parsed_d:
                ai_txt = extract_quote_from_message(
                    text_body=f"Chape: {raw_text}",
                    existing_draft=data,
                    active_status="pending_confirm",
                    available_teams=team_names,
                    admin_name=sender_name,
                    suppress_greeting=True,
                )
                if ai_txt and ai_txt.get("surfaces"):
                    data["surfaces"] = ai_txt["surfaces"]
                else:
                    tg_send_message(bot_token, chat_id, "Nu am prins suprafața — scrie ex: <code>140 cu 7</code> (140 m², grosime 7 cm).", parse_mode="HTML", already_html=True)
                    return {"status": "wizard_retry_chape_dims"}
            else:
                surf, th, opts = parsed_d
                data["surfaces"] = [{
                    "surface": surf,
                    "thickness": th,
                    "has_foil": opts["has_foil"],
                    "has_mesh": opts["has_mesh"],
                    "has_duramint": True,
                }]

        wc = str(wstate.get("work_choice") or "chape")
        if wc in ("chape_pur", "chape_eps") and not data.get("isolations"):
            iso_t = "pur" if wc == "chape_pur" else "eps"
            wstate["iso_type"] = iso_t
            wstate["step"] = "iso_dims"
            data["tg_wizard"] = wstate
            _save_tg_wizard_draft(db, org_id, tg_group_key, sender_id, sender_name, data, draft_id=draft_id)
            ch_m2 = float((data.get("surfaces") or [{}])[0].get("surface") or 0)
            _prompt_wizard_iso_dims(bot_token, chat_id, iso_t, chape_surf=ch_m2)
            return {"status": "wizard_chape_done_ask_iso"}

        return _finalize_wizard_to_preview(db, org_id, bot_token, chat_id, tg_group_key, sender_id, sender_name, draft_id, data, team_names)

    # STEP: iso_dims
    if step == "iso_dims":
        iso_t = wstate.get("iso_type") or ("eps" if "eps" in str(wstate.get("work_choice") or "") else "pur")
        ai_res = await _extract_via_ai_if_media()
        if ai_res and ai_res.get("isolations"):
            data["isolations"] = ai_res["isolations"]
        else:
            parsed_d = _parse_dims_fast(raw_text, default_thickness=8.0)
            if not parsed_d:
                ai_txt = extract_quote_from_message(
                    text_body=f"Izolație {iso_t.upper()}: {raw_text}",
                    existing_draft=data,
                    active_status="pending_confirm",
                    available_teams=team_names,
                    admin_name=sender_name,
                    suppress_greeting=True,
                )
                if ai_txt and ai_txt.get("isolations"):
                    data["isolations"] = ai_txt["isolations"]
                else:
                    tg_send_message(bot_token, chat_id, "Nu am prins suprafața de izolație — scrie ex: <code>120 cu 8</code>.", parse_mode="HTML", already_html=True)
                    return {"status": "wizard_retry_iso_dims"}
            else:
                surf, th, opts = parsed_d
                data["isolations"] = [{
                    "type": iso_t,
                    "surface": surf,
                    "thickness": th,
                    "isolation_pur_aspiration": opts["aspiration"],
                    "isolation_pur_niveller": opts["niveller"],
                    "isolation_pur_poncage": opts["poncage"],
                    "isolation_pur_protection": opts["protection"],
                }]
        return _finalize_wizard_to_preview(db, org_id, bot_token, chat_id, tg_group_key, sender_id, sender_name, draft_id, data, team_names)

    return None


# ─── Instant Telegram Alert & 1-Tap AI Client-Reply Flow (WhatsApp + Chat) ──
def notify_telegram_admins_client_message(
    org_id: str,
    wo_id: str,
    client_name: str,
    message_text: str,
    quote_number: Optional[str] = None,
    client_language: str = "fr",
    translated_ro: Optional[str] = None,
) -> None:
    """
    Sends a crisp instant Telegram notification to configured org admin chat IDs when a client
    messages on WhatsApp/Chat, with 1-tap `Propune răspuns AI` and `Răspunde vocal/text` buttons!
    Runs in its own DB session (safe to invoke from a daemon thread).
    """
    if not org_id or not wo_id or not (message_text or "").strip():
        return
    from app.database import SessionLocal
    db = SessionLocal()
    try:
        row = db.execute(
            sqlt(
                "SELECT COALESCE(telegram_assistant_enabled, FALSE) AS en, "
                "COALESCE(telegram_assistant_bot_token, '') AS tok, "
                "COALESCE(telegram_assistant_chat_ids, '') AS cids "
                "FROM saas_app.organizations WHERE id = :oid"
            ),
            {"oid": str(org_id)},
        ).fetchone()
        if not row or not bool(row.en):
            return
        bot_token = str(row.tok or "").strip() or (os.getenv("TELEGRAM_VOICE_BOT_TOKEN") or "").strip()
        chat_ids = [x.strip() for x in re.split(r"[,;\s]+", str(row.cids or "")) if x.strip()]
        if not bot_token or not chat_ids:
            return

        lang_u = (client_language or "fr").strip().upper()[:2]
        q_part = f" (<b>{html.escape(str(quote_number))}</b>)" if quote_number else ""
        msg_clean = html.escape(str(message_text).strip()[:600])
        ro_part = ""
        if translated_ro and translated_ro.strip() and translated_ro.strip().lower() != message_text.strip().lower():
            ro_part = f"\n🇷🇴 <i>Traducere RO:</i> {html.escape(translated_ro.strip()[:500])}"

        body_html = (
            f"💬 <b>Mesaj nou de la client</b>\n"
            f"👤 <b>{html.escape(client_name or 'Client')}</b>{q_part} · Limbă: <b>{lang_u}</b>\n\n"
            f"„{msg_clean}”{ro_part}"
        )
        kb = {
            "inline_keyboard": [
                [
                    {"text": "✨ Propune răspuns AI", "callback_data": f"creply:suggest:{wo_id}"},
                    {"text": "🎤 Răspunde (vocal/text)", "callback_data": f"creply:start:{wo_id}"},
                ]
            ]
        }
        for cid in chat_ids:
            tg_send_message(bot_token, cid, body_html, reply_markup=kb, parse_mode="HTML", already_html=True)
    except Exception as e:
        logger.debug(f"[TelegramAssistant] client message alert skipped: {e}")
    finally:
        try:
            db.close()
        except Exception:
            pass


def _get_pending_client_reply_draft(db: Session, tg_group_key: str) -> Optional[dict]:
    row = db.execute(
        sqlt(
            "SELECT id, extracted_data, work_order_id FROM saas_app.voice_quote_drafts "
            "WHERE group_id = :gid AND status = 'pending_client_reply' "
            "  AND updated_at >= NOW() - INTERVAL '30 minutes' "
            "ORDER BY updated_at DESC LIMIT 1"
        ),
        {"gid": tg_group_key},
    ).fetchone()
    if row and isinstance(row.extracted_data, dict):
        return {"id": row.id, "work_order_id": row.work_order_id, "data": dict(row.extracted_data)}
    return None


def _save_pending_client_reply_draft(
    db: Session,
    org_id: str,
    tg_group_key: str,
    sender_id: str,
    sender_name: str,
    wo_id: str,
    data: dict,
) -> str:
    db.execute(
        sqlt(
            "UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() "
            "WHERE group_id = :gid AND status = 'pending_client_reply'"
        ),
        {"gid": tg_group_key},
    )
    did = str(uuid.uuid4())
    db.execute(
        sqlt(
            "INSERT INTO saas_app.voice_quote_drafts "
            "(id, organization_id, group_id, sender_phone, sender_name, status, extracted_data, work_order_id, created_at, updated_at) "
            "VALUES (:id, :oid, :gid, :sp, :sn, 'pending_client_reply', CAST(:ed AS jsonb), :woid, NOW(), NOW())"
        ),
        {
            "id": did,
            "oid": org_id,
            "gid": tg_group_key,
            "sp": f"tg:{sender_id}",
            "sn": sender_name[:160],
            "ed": json.dumps(data, ensure_ascii=False),
            "woid": wo_id,
        },
    )
    db.commit()
    return did


async def _handle_telegram_client_reply(
    db: Session,
    org_id: str,
    bot_token: str,
    chat_id: str,
    tg_group_key: str,
    sender_id: str,
    sender_name: str,
    cb_id: str,
    cb_data: str,
    msg: Optional[dict],
    raw_text: str,
) -> Optional[dict]:
    """Handles 1-tap `Propune răspuns AI` & `Răspunde vocal/text` client replies directly from Telegram."""
    from app.api.admin_assistant import draft_client_reply_with_gemini, send_admin_reply_to_client_chat

    # 1. Button callbacks (`creply:...`)
    if cb_data.startswith("creply:"):
        parts = cb_data.split(":", 2)
        action = parts[1] if len(parts) > 1 else ""
        arg = parts[2] if len(parts) > 2 else ""

        if action == "cancel":
            tg_answer_callback_query(bot_token, cb_id, "Anulat")
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'cancelled', updated_at = NOW() WHERE group_id = :gid AND status = 'pending_client_reply'"),
                {"gid": tg_group_key},
            )
            db.commit()
            tg_send_message(bot_token, chat_id, "Răspunsul către client a fost anulat.")
            return {"status": "creply_cancelled"}

        if action == "start" and arg:
            tg_answer_callback_query(bot_token, cb_id, "Dictează sau scrie răspunsul...")
            _save_pending_client_reply_draft(
                db, org_id, tg_group_key, sender_id, sender_name, arg,
                {"step": "awaiting_instruction", "wo_id": arg},
            )
            tg_send_message(
                bot_token,
                chat_id,
                "🎤 <b>Trimite acum mesajul vocal sau text în română</b> cu ce vrei să îi răspundem clientului.\n"
                "Eu îl redactez politicos în limba lui și ți-l arăt spre confirmare înainte să îl trimit!",
                reply_markup={"inline_keyboard": [[{"text": "❌ Anulează", "callback_data": "creply:cancel:now"}]]},
                parse_mode="HTML",
                already_html=True,
            )
            return {"status": "creply_awaiting_instruction", "wo_id": arg}

        if action == "suggest" and arg:
            tg_answer_callback_query(bot_token, cb_id, "Generez propuneri AI...")
            tg_send_chat_action(bot_token, chat_id, "typing")
            try:
                draft = draft_client_reply_with_gemini(db, org_id, arg)
                sugs = draft.get("suggestions") or []
                if not sugs:
                    tg_send_message(bot_token, chat_id, "⚠️ Nu am putut genera propuneri acum. Apasă *Răspunde (vocal/text)* ca să dictezi.")
                    return {"status": "creply_no_suggestions"}
                did = _save_pending_client_reply_draft(
                    db, org_id, tg_group_key, sender_id, sender_name, arg,
                    {
                        "step": "awaiting_confirm",
                        "wo_id": arg,
                        "target_lang": draft.get("target_lang", "fr"),
                        "suggestions": sugs,
                    },
                )
                lang_u = str(draft.get("target_lang") or "fr").upper()
                lines = [
                    f"✨ <b>Propuneri AI pentru {html.escape(draft.get('client_name') or 'Client')} ({lang_u}):</b>\n"
                ]
                btn_row = []
                for idx, sg in enumerate(sugs[:2], 1):
                    lbl = html.escape(str(sg.get("label_ro") or f"Varianta {idx}"))
                    rc = html.escape(str(sg.get("reply_client") or ""))
                    rro = html.escape(str(sg.get("reply_ro") or ""))
                    lines.append(f"<b>{idx}. {lbl}</b>\n💬 <code>{rc}</code>\n🇷🇴 <i>{rro}</i>\n")
                    btn_row.append({"text": f"✅ Trimite #{idx}", "callback_data": f"creply:send:{idx - 1}"})
                kb = {
                    "inline_keyboard": [
                        btn_row,
                        [
                            {"text": "🎤 Dictează alt răspuns", "callback_data": f"creply:start:{arg}"},
                            {"text": "❌ Anulează", "callback_data": "creply:cancel:now"},
                        ],
                    ]
                }
                tg_send_message(bot_token, chat_id, "\n".join(lines), reply_markup=kb, parse_mode="HTML", already_html=True)
                return {"status": "creply_suggestions_sent", "draft_id": did}
            except Exception as e:
                logger.warning(f"[TelegramAssistant] creply suggest error: {e}")
                tg_send_message(bot_token, chat_id, "⚠️ Eroare la generarea propunerilor AI. Încearcă din nou.")
                return {"status": "creply_error"}

        if action == "send":
            pending = _get_pending_client_reply_draft(db, tg_group_key)
            if not pending:
                tg_answer_callback_query(bot_token, cb_id, "Propunerea a expirat.")
                return {"status": "creply_expired"}
            d = pending["data"]
            reply_client = ""
            reply_ro = ""
            if arg.isdigit() and isinstance(d.get("suggestions"), list):
                idx = int(arg)
                if 0 <= idx < len(d["suggestions"]):
                    reply_client = str(d["suggestions"][idx].get("reply_client") or "")
                    reply_ro = str(d["suggestions"][idx].get("reply_ro") or "")
            else:
                reply_client = str(d.get("reply_client") or "")
                reply_ro = str(d.get("reply_ro") or "")
            if not reply_client:
                tg_answer_callback_query(bot_token, cb_id, "Lipsea textul de trimis.")
                return {"status": "creply_empty"}

            tg_answer_callback_query(bot_token, cb_id, "Trimit clientului...")
            sent = send_admin_reply_to_client_chat(
                db=db,
                org_id=org_id,
                work_order_id=pending["work_order_id"],
                reply_client_text=reply_client,
                reply_ro_text=reply_ro,
                target_lang=str(d.get("target_lang") or "fr"),
                sender_name=sender_name,
            )
            db.execute(
                sqlt("UPDATE saas_app.voice_quote_drafts SET status = 'sent_to_client', updated_at = NOW() WHERE id = :id"),
                {"id": pending["id"]},
            )
            db.commit()
            ch_lbl = "WhatsApp ✅" if sent.get("whatsapp_sent") else ("Email ✅" if sent.get("email_sent") else "Chat Portal ✅")
            tg_send_message(
                bot_token,
                chat_id,
                f"🚀 <b>Trimis către {html.escape(sent.get('client_name') or 'Client')}</b> ({ch_lbl}):\n\n"
                f"„{html.escape(reply_client)}”",
                parse_mode="HTML",
                already_html=True,
            )
            return {"status": "creply_sent", "channel": sent.get("channel")}

    # 2. Active `awaiting_instruction` state -> intercept admin's Romanian voice note or text!
    if msg and not raw_text.startswith("/"):
        pending = _get_pending_client_reply_draft(db, tg_group_key)
        if pending and pending["data"].get("step") == "awaiting_instruction":
            tg_send_chat_action(bot_token, chat_id, "typing")
            a_bytes = None
            a_mime = None
            if msg.get("voice") or msg.get("audio") or msg.get("video_note"):
                v_obj = msg.get("voice") or msg.get("audio") or msg.get("video_note")
                a_bytes, a_mime = await tg_download_file(bot_token, v_obj.get("file_id"))
            if not raw_text and not a_bytes:
                return None
            try:
                draft = draft_client_reply_with_gemini(
                    db=db,
                    org_id=org_id,
                    work_order_id=pending["work_order_id"],
                    instruction=raw_text,
                    audio_bytes=a_bytes,
                    audio_mime=a_mime,
                )
                rc = str(draft.get("reply_client") or "").strip()
                rro = str(draft.get("reply_ro") or "").strip()
                lang_u = str(draft.get("target_lang") or "fr").upper()
                _save_pending_client_reply_draft(
                    db, org_id, tg_group_key, sender_id, sender_name, pending["work_order_id"],
                    {
                        "step": "awaiting_confirm",
                        "wo_id": pending["work_order_id"],
                        "target_lang": draft.get("target_lang", "fr"),
                        "reply_client": rc,
                        "reply_ro": rro,
                    },
                )
                kb = {
                    "inline_keyboard": [
                        [
                            {"text": "✅ Trimite clientului", "callback_data": "creply:send:main"},
                            {"text": "🎤 Refă vocal", "callback_data": f"creply:start:{pending['work_order_id']}"},
                        ],
                        [{"text": "❌ Anulează", "callback_data": "creply:cancel:now"}],
                    ]
                }
                tg_send_message(
                    bot_token,
                    chat_id,
                    f"📝 <b>Preview răspuns pentru {html.escape(draft.get('client_name') or 'Client')} ({lang_u}):</b>\n\n"
                    f"💬 <code>{html.escape(rc)}</code>\n\n"
                    f"🇷🇴 <i>Traducere RO:</i> {html.escape(rro)}",
                    reply_markup=kb,
                    parse_mode="HTML",
                    already_html=True,
                )
                return {"status": "creply_preview_sent"}
            except Exception as e:
                logger.warning(f"[TelegramAssistant] creply voice draft failed: {e}")
                tg_send_message(bot_token, chat_id, "⚠️ Nu am putut pregăti răspunsul acum. Încearcă din nou.")
                return {"status": "creply_draft_error"}

    return None


# ─── Main Async Webhook Handler ──────────────────────────────────────────────
async def handle_telegram_assistant_update(db: Session, update: dict) -> dict:
    """Handles any incoming Telegram Bot webhook update (`message` or `callback_query`)."""
    from app.services.voice_quote_service import (
        _ACTIVE_CHANNEL_TRANSPORT,
        ensure_voice_quote_schema,
        get_active_team_names,
        handle_voice_quote_group_message,
    )

    ensure_voice_quote_schema(db)

    cb = update.get("callback_query")
    msg = update.get("message") or update.get("edited_message")

    if not cb and not msg:
        return {"status": "ignored", "reason": "unsupported_update_type"}

    # Determine chat_id, sender_name, sender_id
    if cb:
        cb_msg = cb.get("message") or {}
        chat = cb_msg.get("chat") or {}
        sender = cb.get("from") or {}
        chat_id = str(chat.get("id") or "")
        cb_id = str(cb.get("id") or "")
        cb_data = str(cb.get("data") or "")
    else:
        chat = msg.get("chat") or {}
        sender = msg.get("from") or {}
        chat_id = str(chat.get("id") or "")
        cb_id = ""
        cb_data = ""

    if not chat_id:
        return {"status": "ignored", "reason": "missing_chat_id"}

    if sender.get("is_bot"):
        return {"status": "ignored", "reason": "bot_message"}

    sender_name = " ".join(p for p in [sender.get("first_name"), sender.get("last_name")] if p).strip() or sender.get("username") or "Admin"
    sender_id = str(sender.get("id") or "")

    org_id, bot_token, fallback_tok = _find_org_for_telegram_chat(db, chat_id)

    # Allow `/id` or `/start` even BEFORE chat_id is registered so onboarding takes 10 seconds!
    raw_text = str((msg or {}).get("text") or (msg or {}).get("caption") or "").strip() if msg else ""
    cmd_word = raw_text.split()[0].split("@")[0].lower() if raw_text.startswith("/") else ""

    if not org_id:
        if cmd_word in ("/id", "/start") and fallback_tok:
            tg_send_message(
                fallback_tok,
                chat_id,
                f"🆔 ID-ul acestui chat/grup Telegram este: `{chat_id}`\n\n"
                f"Copiază acest ID în *Admin → Setări → Assistant Telegram* și activează comutatorul ON ca să îl legăm de Davide Chape!",
                parse_mode="Markdown",
            )
            return {"status": "sent_chat_id_helper", "chat_id": chat_id}
        if cb and fallback_tok:
            tg_answer_callback_query(fallback_tok, cb_id, "Chat neautorizat în Setări.")
        return {"status": "ignored", "reason": "telegram_chat_not_authorized", "chat_id": chat_id}

    if not bot_token:
        logger.warning("[TelegramAssistant] Org matched but no Telegram bot token configured")
        return {"status": "error", "reason": "missing_bot_token"}

    if cmd_word == "/id":
        tg_send_message(bot_token, chat_id, f"🆔 Chat ID activ: <code>{html.escape(chat_id)}</code> (conectat ✅)", parse_mode="HTML", already_html=True)
        return {"status": "sent_chat_id"}

    if cmd_word in ("/start", "/menu"):
        from app.services.voice_assistant_skills import resolve_admin_first_name, get_time_greeting_ro
        adm = resolve_admin_first_name(sender_name)
        greet = get_time_greeting_ro()
        tg_send_message(
            bot_token,
            chat_id,
            f"👋 {greet}, <b>{html.escape(adm)}</b>! Asistentul <b>Davide Chape</b> este conectat pe Telegram.\n\n"
            f"🎤 Trimite <b>mesaje vocale</b>, <b>text</b>, <b>numere copiate</b>, <b>contacte</b>, <b>poze/screenshot-uri</b> sau <b>locație GPS</b> — ori apasă un buton rapid mai jos:",
            reply_markup=build_main_menu_keyboard(),
            parse_mode="HTML",
            already_html=True,
        )
        return {"status": "sent_menu"}

    # Fetch active team names once so inline keyboards have real team buttons
    team_names = get_active_team_names(db, org_id)

    # Check if this tap/message belongs to a 1-tap AI Client Reply flow (WhatsApp + Chat)
    tg_group_key = f"tg:{chat_id}"
    cr_res = await _handle_telegram_client_reply(
        db=db,
        org_id=org_id,
        bot_token=bot_token,
        chat_id=chat_id,
        tg_group_key=tg_group_key,
        sender_id=sender_id,
        sender_name=sender_name,
        cb_id=cb_id,
        cb_data=cb_data,
        msg=msg,
        raw_text=raw_text,
    )
    if cr_res is not None:
        return cr_res

    # Check if this tap/command/message belongs to the Telegram Guided Quick-Quote Wizard (`➕ Deviz nou` / `/nou`)
    wiz_res = await _handle_telegram_wizard(
        db=db,
        org_id=org_id,
        bot_token=bot_token,
        chat_id=chat_id,
        tg_group_key=tg_group_key,
        sender_id=sender_id,
        sender_name=sender_name,
        team_names=team_names,
        cb_id=cb_id,
        cb_data=cb_data,
        msg=msg,
        raw_text=raw_text,
        cmd_word=cmd_word,
    )
    if wiz_res is not None:
        return wiz_res

    # Inject Telegram channel transport into contextvars for this request!
    incoming_is_voice = bool(msg and (msg.get("voice") or msg.get("audio") or msg.get("video_note")))
    sent_text_replies: List[str] = []

    def _tg_text(_gid: str, body_text: str) -> bool:
        sent_text_replies.append(str(body_text or ""))
        kb = build_inline_keyboard_for_message(body_text, team_names=team_names)
        return tg_send_message(bot_token, chat_id, body_text, reply_markup=kb)

    def _tg_doc(_gid: str, pdf_path: str, filename: str, caption: str) -> bool:
        sent_text_replies.append(str(caption or ""))
        kb = build_inline_keyboard_for_message(caption, team_names=team_names)
        return tg_send_document(bot_token, chat_id, pdf_path, filename, caption, reply_markup=kb)

    def _tg_image(_gid: str, img_bytes_val: bytes, mime_t: str, filename: str, caption: str) -> bool:
        sent_text_replies.append(str(caption or ""))
        try:
            tg_send_chat_action(bot_token, chat_id, "upload_photo")
            r = httpx.post(
                _tg_api_url(bot_token, "sendPhoto"),
                data={"chat_id": str(chat_id), "caption": wa_markdown_to_tg_html(caption)[:1024], "parse_mode": "HTML"},
                files={"photo": (filename or "image.jpg", img_bytes_val, mime_t or "image/jpeg")},
                timeout=30.0,
            )
            return r.status_code == 200
        except Exception as pe:
            logger.error(f"[TelegramAssistant] sendPhoto failed: {pe}")
            return False

    def _tg_vcard(_gid: str, full_name: str, phone: str, email: Optional[str] = None, address: Optional[str] = None) -> bool:
        return tg_send_contact(bot_token, chat_id, full_name, phone, email=email, address=address)

    transport_token = _ACTIVE_CHANNEL_TRANSPORT.set({
        "channel": "telegram",
        "send_text": _tg_text,
        "send_document": _tg_doc,
        "send_image": _tg_image,
        "send_vcard": _tg_vcard,
    })

    try:
        tg_group_key = f"tg:{chat_id}"
        message_type = "chat"
        body = ""
        raw_data: Dict[str, Any] = {}
        media_bytes: Optional[bytes] = None
        media_mime: Optional[str] = None

        if cb:
            tg_answer_callback_query(bot_token, cb_id, "Procesez...")
            tg_send_chat_action(bot_token, chat_id, "typing")
            if cb_data == "cmd:accept":
                body = "OK"
            elif cb_data == "cmd:accept_quote":
                body = "ÎN AȘTEPTARE"
            elif cb_data == "cmd:accept_order":
                body = "PLANNING"
            elif cb_data.startswith("cmd:plan:"):
                body = f"PLANNING {cb_data.split('cmd:plan:', 1)[1]}"
            elif cb_data == "cmd:cancel":
                body = "ANULEAZĂ"
            elif cb_data == "cmd:send_both":
                body = "TRIMITE"
            elif cb_data == "cmd:send_whatsapp":
                body = "TRIMITE WHATSAPP"
            elif cb_data == "cmd:send_email":
                body = "TRIMITE EMAIL"
            elif cb_data.startswith("q:"):
                body = cb_data.split("q:", 1)[1]
            else:
                return {"status": "ignored", "reason": "unknown_callback"}
        else:
            tg_send_chat_action(bot_token, chat_id, "typing")

            # Swipe-to-reply awareness (identic cu WhatsApp quotedMsg!)
            rep = msg.get("reply_to_message")
            if isinstance(rep, dict):
                q_txt = str(rep.get("text") or rep.get("caption") or "").strip()
                if q_txt:
                    raw_data["quotedMsg"] = {"body": q_txt}

            # 1. Location pin
            if msg.get("location"):
                loc = msg["location"]
                message_type = "location"
                raw_data["location"] = {"latitude": loc.get("latitude"), "longitude": loc.get("longitude")}
            # 2. Shared Contact
            elif msg.get("contact"):
                ct = msg["contact"]
                fn = " ".join(p for p in [ct.get("first_name"), ct.get("last_name")] if p).strip() or "Client"
                ph = str(ct.get("phone_number") or "").strip()
                message_type = "vcard"
                body = f"BEGIN:VCARD\nVERSION:3.0\nFN:{fn}\nTEL;TYPE=CELL:{ph}\nEND:VCARD"
            # 3. Voice note / audio / round video_note (Gemini transcribes video/mp4 audio natively too!)
            elif msg.get("voice") or msg.get("audio") or msg.get("video_note"):
                v_obj = msg.get("voice") or msg.get("audio") or msg.get("video_note")
                fid = v_obj.get("file_id")
                media_bytes, media_mime = await tg_download_file(bot_token, fid)
                if not media_bytes:
                    tg_send_message(bot_token, chat_id, "⚠️ Nu am putut descărca mesajul vocal de pe Telegram. Încearcă din nou.")
                    return {"status": "error", "reason": "tg_voice_download_failed"}
                if msg.get("video_note") and (not media_mime or "octet" in media_mime):
                    media_mime = "video/mp4"
                message_type = "ptt"
                body = raw_text
            # 4. Photo / Screenshot (pick highest resolution)
            elif msg.get("photo"):
                photos = msg.get("photo") or []
                fid = photos[-1].get("file_id") if photos else None
                media_bytes, media_mime = await tg_download_file(bot_token, fid)
                if not media_bytes:
                    tg_send_message(bot_token, chat_id, "⚠️ Nu am putut descărca poza de pe Telegram. Încearcă din nou.")
                    return {"status": "error", "reason": "tg_photo_download_failed"}
                message_type = "image"
                body = raw_text
            # 5. Text / Slash shortcuts
            else:
                if cmd_word == "/azi":
                    body = "ce avem azi"
                elif cmd_word == "/maine":
                    body = "ce avem mâine"
                elif cmd_word == "/asteptare":
                    body = "câte devize avem în așteptare"
                elif cmd_word == "/vremea":
                    body = "care este vremea azi și mâine"
                elif cmd_word == "/help":
                    body = "ajutor"
                else:
                    body = raw_text

        res = await handle_voice_quote_group_message(
            db=db,
            group_id=tg_group_key,
            sender_phone=f"tg:{sender_id}",
            sender_name=sender_name,
            body=body,
            media_url="",
            message_type=message_type,
            raw_data=raw_data,
            override_org_id=org_id,
            override_media_bytes=media_bytes,
            override_media_mime=media_mime,
        )
        # If admin sent a voice note on Telegram, also send a crisp studio Neural spoken reply for hands-free driving!
        if incoming_is_voice and sent_text_replies:
            try:
                from app.api.admin_assistant import synthesize_speech_audio
                audio_bin, media_t = await synthesize_speech_audio(sent_text_replies[-1], lang="ro")
                if audio_bin:
                    tg_send_audio_bytes(bot_token, chat_id, audio_bin, media_type=media_t)
            except Exception as tts_err:
                logger.debug(f"[TelegramAssistant] Optional voice reply skipped: {tts_err}")
        return res or {"status": "ignored"}
    finally:
        _ACTIVE_CHANNEL_TRANSPORT.reset(transport_token)
