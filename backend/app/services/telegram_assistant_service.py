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
                {"text": "📅 Azi", "callback_data": "q:ce avem azi"},
                {"text": "📅 Mâine", "callback_data": "q:ce avem mâine"},
                {"text": "📆 Săptămâna asta", "callback_data": "q:cum stăm săptămâna asta"},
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
) -> bool:
    if not bot_token or not chat_id or not text:
        return False
    payload: Dict[str, Any] = {
        "chat_id": chat_id,
        "text": wa_markdown_to_tg_html(text) if parse_mode == "HTML" else text,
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
            {"command": "menu", "description": "Meniu rapid (Azi, Mâine, Vremea, Devize)"},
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
        tg_send_message(bot_token, chat_id, f"🆔 Chat ID activ: <code>{html.escape(chat_id)}</code> (conectat ✅)", parse_mode="HTML")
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
        )
        return {"status": "sent_menu"}

    # Fetch active team names once so inline keyboards have real team buttons
    team_names = get_active_team_names(db, org_id)

    # Inject Telegram channel transport into contextvars for this request!
    def _tg_text(_gid: str, body_text: str) -> bool:
        kb = build_inline_keyboard_for_message(body_text, team_names=team_names)
        return tg_send_message(bot_token, chat_id, body_text, reply_markup=kb)

    def _tg_doc(_gid: str, pdf_path: str, filename: str, caption: str) -> bool:
        kb = build_inline_keyboard_for_message(caption, team_names=team_names)
        return tg_send_document(bot_token, chat_id, pdf_path, filename, caption, reply_markup=kb)

    def _tg_vcard(_gid: str, full_name: str, phone: str, email: Optional[str] = None, address: Optional[str] = None) -> bool:
        return tg_send_contact(bot_token, chat_id, full_name, phone, email=email, address=address)

    transport_token = _ACTIVE_CHANNEL_TRANSPORT.set({
        "channel": "telegram",
        "send_text": _tg_text,
        "send_document": _tg_doc,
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
            # 3. Voice note / audio
            elif msg.get("voice") or msg.get("audio"):
                v_obj = msg.get("voice") or msg.get("audio")
                fid = v_obj.get("file_id")
                media_bytes, media_mime = await tg_download_file(bot_token, fid)
                if not media_bytes:
                    tg_send_message(bot_token, chat_id, "⚠️ Nu am putut descărca mesajul vocal de pe Telegram. Încearcă din nou.")
                    return {"status": "error", "reason": "tg_voice_download_failed"}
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
        return res or {"status": "ignored"}
    finally:
        _ACTIVE_CHANNEL_TRANSPORT.reset(transport_token)
