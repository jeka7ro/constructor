from fastapi import APIRouter, Request, Depends, HTTPException, BackgroundTasks
from fastapi.responses import PlainTextResponse
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified
from sqlalchemy import desc, text
from app.database import get_db, SessionLocal
from app.models import WorkOrder, WorkOrderMessage
import asyncio
import logging
import re
import os
import threading
import time

logger = logging.getLogger(__name__)

router = APIRouter()

# UltraMsg webhook deduplication & per-group FIFO lock (prevents timeout retry storms & DB races)
_ULTRAMSG_SEEN_IDS: dict = {}
_ULTRAMSG_DEDUP_LOCK = threading.Lock()
_ULTRAMSG_GROUP_LOCKS: dict = {}
_ULTRAMSG_BG_TASKS: set = set()


def _is_duplicate_ultramsg_id(msg_id: str, ttl_sec: float = 900.0) -> bool:
    """Thread-safe TTL deduplication for UltraMsg webhook message IDs."""
    if not msg_id:
        return False
    now = time.monotonic()
    with _ULTRAMSG_DEDUP_LOCK:
        expired = [k for k, ts in _ULTRAMSG_SEEN_IDS.items() if (now - ts) > ttl_sec]
        for k in expired:
            del _ULTRAMSG_SEEN_IDS[k]
        if msg_id in _ULTRAMSG_SEEN_IDS:
            return True
        _ULTRAMSG_SEEN_IDS[msg_id] = now
        return False


async def _process_ultramsg_group_bg(
    group_id: str,
    sender_phone: str,
    sender_name: str,
    body: str,
    media_url: str,
    message_type: str,
    raw_data: dict,
) -> None:
    """Processes incoming @g.us messages strictly FIFO per group in background so UltraMsg receives instant 200 OK."""
    lock = _ULTRAMSG_GROUP_LOCKS.setdefault(group_id, asyncio.Lock())
    async with lock:
        db_bg = SessionLocal()
        try:
            try:
                from app.services.voice_quote_service import handle_voice_quote_group_message
                vq_res = await handle_voice_quote_group_message(
                    db=db_bg,
                    group_id=group_id,
                    sender_phone=sender_phone,
                    sender_name=sender_name,
                    body=body,
                    media_url=media_url,
                    message_type=message_type,
                    raw_data=raw_data,
                )
                if vq_res is not None:
                    return
            except Exception as vq_err:
                logger.error(f"Voice quote WhatsApp group handler error: {vq_err}", exc_info=True)
                try:
                    db_bg.rollback()
                except Exception:
                    pass

            try:
                from app.services.site_logistics_service import handle_team_whatsapp_group_message
                await handle_team_whatsapp_group_message(
                    db=db_bg,
                    group_id=group_id,
                    sender_name=sender_name,
                    body=body,
                    media_url=media_url,
                    message_type=message_type,
                )
            except Exception as grp_err:
                logger.error(f"Team WhatsApp group handler error: {grp_err}", exc_info=True)
                try:
                    db_bg.rollback()
                except Exception:
                    pass
        finally:
            try:
                db_bg.close()
            except Exception:
                pass


def _find_best_work_order_for_phone(db: Session, phone_suffix: str):
    """
    Finds the best matching active WorkOrder for an incoming WhatsApp message.
    If the client has multiple work orders sharing the same phone number, prioritizes:
    1. A work order with a pending unconfirmed reminder (reminder_sent_at set, reminder_confirmed_at not set)
    2. The work order that most recently had an outgoing admin message in WorkOrderMessage
    3. The most recently created work order
    """
    candidates = db.query(WorkOrder).filter(
        WorkOrder.client_phone.ilike(f"%{phone_suffix}%"),
        WorkOrder.status != 'deleted'
    ).order_by(desc(WorkOrder.created_at)).all()

    if not candidates:
        return None
    if len(candidates) == 1:
        return candidates[0]

    # 1. Prioritize any active/upcoming candidate with a pending unconfirmed reminder
    #    (reminder_sent_at set and either no reminder_confirmed_at or reminder_sent_at > reminder_confirmed_at)
    from datetime import date as _date
    today_iso = _date.today().isoformat()
    with_pending_reminder = []
    for wo in candidates:
        if wo.status in ("done", "completed", "cancelled"):
            continue
        p = wo.prices if isinstance(wo.prices, dict) else {}
        sent_at = p.get("reminder_sent_at")
        conf_at = p.get("reminder_confirmed_at")
        if sent_at and (not conf_at or str(sent_at) > str(conf_at)):
            wo_date_iso = str(wo.start_date or wo.deadline_date or "").split("T")[0]
            is_upcoming = 1 if (not wo_date_iso or wo_date_iso >= today_iso) else 0
            with_pending_reminder.append((is_upcoming, str(sent_at), wo))
    if with_pending_reminder:
        with_pending_reminder.sort(key=lambda x: (x[0], x[1]), reverse=True)
        return with_pending_reminder[0][2]

    # 2. Prioritize the active (non-completed/cancelled) candidate with the most recent admin message
    active_cands = [wo for wo in candidates if wo.status not in ("done", "completed", "cancelled")]
    search_pool = active_cands if active_cands else candidates
    cand_ids = [wo.id for wo in search_pool]
    latest_admin_msg = db.query(WorkOrderMessage).filter(
        WorkOrderMessage.work_order_id.in_(cand_ids),
        WorkOrderMessage.sender == 'admin'
    ).order_by(desc(WorkOrderMessage.created_at)).first()
    if latest_admin_msg:
        for wo in search_pool:
            if wo.id == latest_admin_msg.work_order_id:
                return wo

    return search_pool[0]

@router.get("/whatsapp")
async def verify_whatsapp_webhook(request: Request):
    """
    Verification endpoint for Meta WhatsApp Cloud API Webhook.
    """
    params = request.query_params
    mode = params.get("hub.mode")
    token = params.get("hub.verify_token")
    challenge = params.get("hub.challenge")
    
    verify_token = os.getenv("WHATSAPP_VERIFY_TOKEN", "davide_whatsapp_secret_2026")
    
    if mode == "subscribe" and token == verify_token:
        logger.info("WhatsApp webhook verified successfully by Meta.")
        return PlainTextResponse(content=challenge or "", status_code=200)
    else:
        logger.warning(f"WhatsApp webhook verification failed. Token received: {token}")
        raise HTTPException(status_code=403, detail="Verification token mismatch")

@router.post("/whatsapp")
async def whatsapp_webhook(request: Request, db: Session = Depends(get_db)):
    """
    Webhook for receiving incoming WhatsApp messages, reactions and delivery statuses from Meta Cloud API.
    """
    import hmac
    import hashlib
    raw_body = await request.body()
    app_secret = os.getenv("WHATSAPP_APP_SECRET", "").strip()
    if app_secret:
        sig_header = request.headers.get("X-Hub-Signature-256", "")
        expected_sig = "sha256=" + hmac.new(app_secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
        if not sig_header or not hmac.compare_digest(sig_header, expected_sig):
            logger.warning("Meta WhatsApp webhook rejected: invalid X-Hub-Signature-256")
            raise HTTPException(status_code=401, detail="Invalid webhook signature")

    try:
        import json as _json
        payload = _json.loads(raw_body.decode("utf-8")) if raw_body else {}
        logger.info(f"Meta WhatsApp webhook received: {payload}")
    except Exception as e:
        logger.error(f"Failed to parse Meta WhatsApp payload: {e}")
        return {"status": "error", "message": "Invalid JSON"}

    entry = payload.get("entry", [])
    if not entry:
        return {"status": "ignored"}

    for item in entry:
        changes = item.get("changes", [])
        for change in changes:
            value = change.get("value", {})
            
            # 1. Handle delivery statuses (sent, delivered, read, failed)
            statuses = value.get("statuses", [])
            for status_item in statuses:
                status_id = status_item.get("id")
                status_str = status_item.get("status")
                if status_id and status_str:
                    try:
                        target_msg = db.query(WorkOrderMessage).filter(text("translations->>'_wamid' = :wamid")).params(wamid=status_id).first()
                        if target_msg:
                            trans = dict(target_msg.translations or {})
                            trans["_delivery_status"] = status_str
                            trans["_delivery_channel"] = "whatsapp"
                            target_msg.translations = trans
                            flag_modified(target_msg, "translations")
                            db.commit()
                            logger.info(f"Updated WhatsApp status for message {status_id} -> {status_str}")
                    except Exception as err:
                        logger.error(f"Error updating WhatsApp status for {status_id}: {err}")
                        db.rollback()

            # 2. Handle incoming messages & reactions
            messages = value.get("messages", [])
            for msg_item in messages:
                sender = msg_item.get("from", "")
                msg_id = msg_item.get("id", "")
                msg_type = msg_item.get("type", "text")
                
                # Handle client emoji reaction from WhatsApp
                if msg_type == "reaction":
                    reaction_data = msg_item.get("reaction", {})
                    target_wamid = reaction_data.get("message_id")
                    emoji = reaction_data.get("emoji")
                    if target_wamid:
                        try:
                            reacted_msg = db.query(WorkOrderMessage).filter(text("translations->>'_wamid' = :wamid")).params(wamid=target_wamid).first()
                            if reacted_msg:
                                reactions = dict(reacted_msg.reactions or {})
                                for e in list(reactions.keys()):
                                    if "client" in reactions[e]:
                                        reactions[e].remove("client")
                                        if not reactions[e]:
                                            del reactions[e]
                                if emoji:
                                    if emoji not in reactions:
                                        reactions[emoji] = []
                                    reactions[emoji].append("client")
                                reacted_msg.reactions = reactions
                                flag_modified(reacted_msg, "reactions")
                                db.commit()
                                logger.info(f"Updated client WhatsApp reaction '{emoji}' on message {target_wamid}")
                                if emoji in ("👍", "👍🏻", "👍🏼", "👍🏽", "👍🏾", "👍🏿", "✅", "☑️", "✔️", "👌", "👌🏻", "👌🏼", "👌🏽", "🙏", "🙏🏻", "🙏🏼", "❤️", "🤝", "💯", "🙌", "👏", "💪"):
                                    reacted_wo = db.query(WorkOrder).filter(WorkOrder.id == reacted_msg.work_order_id).first()
                                    if reacted_wo and reacted_wo.status not in ("done", "completed", "cancelled", "deleted") and (reacted_wo.start_date or reacted_wo.confirmed_at or (isinstance(reacted_wo.prices, dict) and reacted_wo.prices.get("reminder_sent_at"))):
                                        from app.services.translation_service import mark_work_order_reminder_confirmed
                                        mark_work_order_reminder_confirmed(reacted_wo, db, source="whatsapp", detail=f"Reacție {emoji}")
                        except Exception as err:
                            logger.error(f"Error updating client reaction for {target_wamid}: {err}")
                            db.rollback()
                    continue

                body = ""
                if msg_type == "text":
                    body = msg_item.get("text", {}).get("body", "")
                elif msg_type == "button":
                    body = msg_item.get("button", {}).get("text", "")
                elif msg_type == "interactive":
                    body = msg_item.get("interactive", {}).get("button_reply", {}).get("title", "")
                else:
                    body = f"[{msg_type}]"

                if not sender or len(sender) < 9:
                    continue

                phone_suffix = sender[-9:]
                recent_wo = _find_best_work_order_for_phone(db, phone_suffix)

                if recent_wo:
                    msg_translations = {"_wamid": msg_id, "_delivery_status": "delivered", "_delivery_channel": "whatsapp"} if msg_id else {}
                    if body and body.strip():
                        try:
                            from app.services.translation_service import translate_text
                            ro_trans = translate_text(body, 'ro')
                            if ro_trans:
                                msg_translations['ro'] = ro_trans
                        except Exception as e:
                            logger.warning(f"Webhook message auto-translation failed: {e}")

                    new_msg = WorkOrderMessage(
                        work_order_id=recent_wo.id,
                        sender="client",
                        message=body if body else "Mesaj primit via WhatsApp",
                        is_read_by_admin=False,
                        translations=msg_translations,
                        attachments=[]
                    )
                    db.add(new_msg)
                    db.commit()
                    logger.info(f"WhatsApp message from {sender} attached to WorkOrder {recent_wo.id}")

                    # Auto-detect client reminder response (OK / REPORT + date / ANNULER) from WhatsApp reply
                    handled_reminder_action = False
                    if body and body.strip():
                        try:
                            from app.services.translation_service import (
                                parse_client_reminder_reply,
                                mark_work_order_reminder_confirmed,
                                mark_work_order_reminder_issue,
                            )
                            has_pending_or_active_date = bool(
                                recent_wo.status not in ("done", "completed", "cancelled", "deleted")
                                and (
                                    recent_wo.start_date
                                    or recent_wo.confirmed_at
                                    or (isinstance(recent_wo.prices, dict) and recent_wo.prices.get("reminder_sent_at"))
                                )
                            )
                            if has_pending_or_active_date:
                                parsed = parse_client_reminder_reply(body, ref_date=recent_wo.start_date)
                                if parsed["intent"] == "confirm":
                                    handled_reminder_action = mark_work_order_reminder_confirmed(recent_wo, db, source="whatsapp", detail=body)
                                elif parsed["intent"] in ("reschedule", "cancel"):
                                    handled_reminder_action = mark_work_order_reminder_issue(
                                        recent_wo,
                                        db,
                                        issue_type=parsed["intent"],
                                        requested_date_iso=parsed.get("requested_date"),
                                        requested_date_display=parsed.get("requested_date_display"),
                                        client_message=body,
                                        source="whatsapp"
                                    )
                        except Exception as e:
                            logger.warning(f"Failed auto-confirm/issue detection on Meta WhatsApp message: {e}")

                        is_abusive_meta = False
                        try:
                            from app.services.moderation_service import detect_abusive_message, get_calm_moderation_reply
                            is_abusive_meta, detected_abuse_lang = detect_abusive_message(body)
                            if is_abusive_meta:
                                calm_reply = get_calm_moderation_reply(
                                    detected_abuse_lang,
                                    fallback_lang=getattr(recent_wo, 'client_language', 'fr') or 'fr'
                                )
                                from app.services.whatsapp_service import send_chat_text_whatsapp
                                send_chat_text_whatsapp(sender or getattr(recent_wo, 'client_phone', ''), calm_reply)
                                db.add(WorkOrderMessage(
                                    work_order_id=recent_wo.id,
                                    sender="admin",
                                    sender_name="Davide Chape",
                                    message=calm_reply,
                                    is_read_by_admin=True,
                                    translations={"_auto_moderation": True}
                                ))
                                db.commit()
                        except Exception as mod_err:
                            logger.warning(f"Meta webhook auto-moderation failed: {mod_err}")

                        if not handled_reminder_action:
                            try:
                                chat_group_id = os.getenv("WHATSAPP_CHAT_GROUP_ID", "120363433622725886@g.us")
                                if chat_group_id:
                                    from app.services.whatsapp_service import send_admin_client_message_whatsapp
                                    send_admin_client_message_whatsapp(
                                        target_id=chat_group_id,
                                        client_name=recent_wo.client_name or "Client",
                                        client_phone=sender or getattr(recent_wo, 'client_phone', '') or '',
                                        message_text=body.strip(),
                                        quote_number=getattr(recent_wo, 'quote_number', None),
                                        wo_id=recent_wo.id,
                                        token=recent_wo.token,
                                        client_language=getattr(recent_wo, 'client_language', 'fr') or 'fr',
                                        sender_label="🛡️ Mesaj agresiv — răspuns calm trimis automat" if is_abusive_meta else None,
                                        translated_ro=msg_translations.get('ro')
                                    )
                            except Exception as e:
                                logger.warning(f"Failed to forward Meta WhatsApp message to Chat group: {e}")
                            try:
                                import threading
                                from app.services.telegram_assistant_service import notify_telegram_admins_client_message
                                threading.Thread(
                                    target=notify_telegram_admins_client_message,
                                    kwargs={
                                        "org_id": str(recent_wo.organization_id),
                                        "wo_id": str(recent_wo.id),
                                        "client_name": recent_wo.client_name or "Client",
                                        "message_text": body.strip(),
                                        "quote_number": getattr(recent_wo, "quote_number", None),
                                        "client_language": getattr(recent_wo, "client_language", "fr") or "fr",
                                        "translated_ro": msg_translations.get("ro"),
                                    },
                                    daemon=True,
                                ).start()
                            except Exception:
                                pass

    return {"status": "success"}

@router.post("/ultramsg")
async def ultramsg_webhook(request: Request, db: Session = Depends(get_db)):
    """
    Webhook for receiving incoming WhatsApp messages from UltraMsg.
    """
    import hmac
    expected_secret = os.getenv("ULTRAMSG_WEBHOOK_SECRET", "").strip()
    if expected_secret:
        provided = (request.headers.get("X-Webhook-Secret") or request.query_params.get("secret") or "").strip()
        if not provided or not hmac.compare_digest(provided, expected_secret):
            logger.warning("UltraMsg webhook rejected: invalid webhook secret")
            raise HTTPException(status_code=401, detail="Invalid webhook secret")

    try:
        payload = await request.json()
        logger.info(f"UltraMsg webhook received: {payload}")
    except Exception as e:
        logger.error(f"Failed to parse UltraMsg payload: {e}")
        return {"status": "error", "message": "Invalid JSON"}

    event_type = payload.get("event_type")
    
    # We only care about incoming messages
    if event_type != "message_received":
        return {"status": "ignored", "message": f"Event type {event_type} ignored"}

    data = payload.get("data", {})
    sender = data.get("from", "")
    
    # Always ignore messages sent by the bot itself to prevent any feedback loop
    if data.get("from_me") is True or data.get("fromMe") is True:
        return {"status": "ignored", "message": "Self message ignored"}

    msg_id = str(data.get("id") or "").strip()
    if msg_id and _is_duplicate_ultramsg_id(msg_id):
        logger.info(f"UltraMsg webhook duplicate ignored: {msg_id}")
        return {"status": "duplicate_ignored", "msg_id": msg_id}

    # Handle registered WhatsApp groups (@g.us) asynchronously with per-group FIFO lock
    # so UltraMsg gets HTTP 200 OK in <10ms and NEVER retries slow AI calls in parallel!
    if "@g.us" in str(sender):
        sender_name = str(data.get("pushname") or data.get("author") or "Echipă")
        sender_phone = str(data.get("author") or "")
        task = asyncio.create_task(
            _process_ultramsg_group_bg(
                group_id=str(sender),
                sender_phone=sender_phone,
                sender_name=sender_name,
                body=str(data.get("body") or ""),
                media_url=str(data.get("media") or ""),
                message_type=str(data.get("type") or "chat"),
                raw_data=data,
            )
        )
        _ULTRAMSG_BG_TASKS.add(task)
        task.add_done_callback(_ULTRAMSG_BG_TASKS.discard)
        return {"status": "accepted_async", "msg_id": msg_id}

    message_type = data.get("type", "chat")
    body = data.get("body", "")
    media_url = data.get("media", "")

    # Extract clean phone number (remove @c.us)
    phone_match = re.search(r'^(\d+)', sender)
    if not phone_match:
        return {"status": "error", "message": "Invalid sender format"}
        
    clean_phone = phone_match.group(1)

    # We need to find the most recent active WorkOrder that matches this phone number
    if len(clean_phone) < 9:
        return {"status": "error", "message": "Phone number too short"}
        
    phone_suffix = clean_phone[-9:]
    
    # Find the most relevant active work order for this client
    recent_wo = _find_best_work_order_for_phone(db, phone_suffix)

    if not recent_wo:
        # Even for unknown numbers, calmly auto-reply if the message is abusive/profane
        if body and body.strip():
            try:
                from app.services.moderation_service import detect_abusive_message, get_calm_moderation_reply
                is_abusive_unknown, detected_abuse_lang = detect_abusive_message(body)
                if is_abusive_unknown:
                    calm_reply = get_calm_moderation_reply(detected_abuse_lang, fallback_lang="fr")
                    from app.services.whatsapp_service import send_chat_text_whatsapp
                    send_chat_text_whatsapp(clean_phone, calm_reply)
                    logger.info(f"Sent calm auto-moderation reply to unknown number {clean_phone}")
            except Exception as mod_err:
                logger.warning(f"Auto-moderation for unknown WhatsApp sender failed: {mod_err}")
        logger.info(f"No matching WorkOrder found for WhatsApp number {clean_phone}")
        return {"status": "ignored", "message": "No matching work order"}

    # Determine attachments
    attachments = []
    if media_url and message_type in ["image", "document", "video", "audio"]:
        filename = "Fisier WhatsApp"
        if message_type == "image":
            filename = "Imagine_WhatsApp.jpg"
        elif message_type == "video":
            filename = "Video_WhatsApp.mp4"
        elif message_type == "audio":
            filename = "Audio_WhatsApp.ogg"
            
        attachments.append({
            "url": media_url,
            "name": filename,
            "type": message_type
        })
        
    # Translate incoming message to Romanian for admin
    msg_translations = {"_delivery_channel": "whatsapp", "_delivery_status": "delivered"}
    if body and body.strip():
        try:
            from app.services.translation_service import translate_text
            ro_trans = translate_text(body, 'ro')
            if ro_trans:
                msg_translations['ro'] = ro_trans
        except Exception as e:
            logger.warning(f"UltraMsg webhook message auto-translation failed: {e}")

    # Create the message
    msg = WorkOrderMessage(
        work_order_id=recent_wo.id,
        sender="client",
        message=body if body else "Atașament primit via WhatsApp",
        is_read_by_admin=False,
        translations=msg_translations,
        attachments=attachments
    )
    
    db.add(msg)
    db.commit()
    
    logger.info(f"WhatsApp message from {clean_phone} attached to WorkOrder {recent_wo.id}")

    # Auto-detect client reminder response (OK / REPORT + date / ANNULER) from UltraMsg WhatsApp reply
    handled_reminder_action = False
    if body and body.strip():
        try:
            from app.services.translation_service import (
                parse_client_reminder_reply,
                mark_work_order_reminder_confirmed,
                mark_work_order_reminder_issue,
            )
            has_pending_or_active_date = bool(
                recent_wo.status not in ("done", "completed", "cancelled", "deleted")
                and (
                    recent_wo.start_date
                    or recent_wo.confirmed_at
                    or (isinstance(recent_wo.prices, dict) and recent_wo.prices.get("reminder_sent_at"))
                )
            )
            if has_pending_or_active_date:
                parsed = parse_client_reminder_reply(body, ref_date=recent_wo.start_date)
                if parsed["intent"] == "confirm":
                    handled_reminder_action = mark_work_order_reminder_confirmed(recent_wo, db, source="whatsapp", detail=body)
                elif parsed["intent"] in ("reschedule", "cancel"):
                    handled_reminder_action = mark_work_order_reminder_issue(
                        recent_wo,
                        db,
                        issue_type=parsed["intent"],
                        requested_date_iso=parsed.get("requested_date"),
                        requested_date_display=parsed.get("requested_date_display"),
                        client_message=body,
                        source="whatsapp"
                    )
        except Exception as e:
            logger.warning(f"Failed auto-confirm/issue detection on UltraMsg WhatsApp message: {e}")

        is_abusive_ultra = False
        try:
            from app.services.moderation_service import detect_abusive_message, get_calm_moderation_reply
            is_abusive_ultra, detected_abuse_lang = detect_abusive_message(body)
            if is_abusive_ultra:
                calm_reply = get_calm_moderation_reply(
                    detected_abuse_lang,
                    fallback_lang=getattr(recent_wo, 'client_language', 'fr') or 'fr'
                )
                from app.services.whatsapp_service import send_chat_text_whatsapp
                send_chat_text_whatsapp(clean_phone or getattr(recent_wo, 'client_phone', ''), calm_reply)
                db.add(WorkOrderMessage(
                    work_order_id=recent_wo.id,
                    sender="admin",
                    sender_name="Davide Chape",
                    message=calm_reply,
                    is_read_by_admin=True,
                    translations={"_auto_moderation": True}
                ))
                db.commit()
        except Exception as mod_err:
            logger.warning(f"UltraMsg webhook auto-moderation failed: {mod_err}")

        if not handled_reminder_action:
            try:
                chat_group_id = os.getenv("WHATSAPP_CHAT_GROUP_ID", "120363433622725886@g.us")
                if chat_group_id:
                    from app.services.whatsapp_service import send_admin_client_message_whatsapp
                    send_admin_client_message_whatsapp(
                        target_id=chat_group_id,
                        client_name=recent_wo.client_name or "Client",
                        client_phone=clean_phone or getattr(recent_wo, 'client_phone', '') or '',
                        message_text=body.strip(),
                        quote_number=getattr(recent_wo, 'quote_number', None),
                        wo_id=recent_wo.id,
                        token=recent_wo.token,
                        client_language=getattr(recent_wo, 'client_language', 'fr') or 'fr',
                        sender_label="🛡️ Mesaj agresiv — răspuns calm trimis automat" if is_abusive_ultra else None,
                        translated_ro=msg_translations.get('ro')
                    )
            except Exception as e:
                logger.warning(f"Failed to forward UltraMsg WhatsApp message to Chat group: {e}")
            try:
                import threading
                from app.services.telegram_assistant_service import notify_telegram_admins_client_message
                threading.Thread(
                    target=notify_telegram_admins_client_message,
                    kwargs={
                        "org_id": str(recent_wo.organization_id),
                        "wo_id": str(recent_wo.id),
                        "client_name": recent_wo.client_name or "Client",
                        "message_text": body.strip(),
                        "quote_number": getattr(recent_wo, "quote_number", None),
                        "client_language": getattr(recent_wo, "client_language", "fr") or "fr",
                        "translated_ro": msg_translations.get("ro"),
                    },
                    daemon=True,
                ).start()
            except Exception:
                pass

    return {"status": "success"}


_PROCESSED_TG_UPDATE_IDS: list = []


def _run_telegram_update_in_thread(update: dict) -> None:
    """Runs Telegram Assistant AI processing in an isolated worker thread + fresh DB session so the FastAPI event loop never blocks and Telegram always gets 200 OK in <20ms."""
    import asyncio
    from app.database import SessionLocal
    from app.services.telegram_assistant_service import handle_telegram_assistant_update

    bg_db = SessionLocal()
    try:
        asyncio.run(handle_telegram_assistant_update(bg_db, update))
    except Exception as e:
        logger.error(f"[TelegramAssistant] Background update error: {e}", exc_info=True)
    finally:
        try:
            bg_db.close()
        except Exception:
            pass


@router.post("/telegram-assistant")
async def receive_telegram_assistant_webhook(request: Request):
    """
    Receives incoming Telegram Bot API updates (voice notes, video notes, text, photos/screenshots,
    shared contacts, GPS location, inline button callbacks) for the AI Voice & Dispatch Assistant.
    Returns HTTP 200 OK immediately (<20ms) and processes AI/TTS/PDF in a dedicated background thread
    so Telegram NEVER hits Read Timeout (499) or retry loops.
    """
    import threading

    expected_secret = (os.getenv("TELEGRAM_WEBHOOK_SECRET") or "").strip()
    if expected_secret:
        provided_secret = (request.headers.get("X-Telegram-Bot-Api-Secret-Token") or "").strip()
        if provided_secret != expected_secret:
            raise HTTPException(status_code=403, detail="Invalid Telegram webhook secret")

    try:
        update = await request.json()
    except Exception as e:
        logger.warning(f"[TelegramAssistant] Invalid JSON payload: {e}")
        return {"status": "ignored", "reason": "invalid_json"}

    upd_id = update.get("update_id") if isinstance(update, dict) else None
    if upd_id is not None:
        if upd_id in _PROCESSED_TG_UPDATE_IDS:
            return {"status": "duplicate_ignored", "update_id": upd_id}
        _PROCESSED_TG_UPDATE_IDS.append(upd_id)
        if len(_PROCESSED_TG_UPDATE_IDS) > 500:
            del _PROCESSED_TG_UPDATE_IDS[:250]

    threading.Thread(target=_run_telegram_update_in_thread, args=(update,), daemon=True).start()
    return {"status": "accepted", "update_id": upd_id}
