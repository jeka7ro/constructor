import os
import time
import httpx
import logging
import re
import urllib.parse

logger = logging.getLogger(__name__)

def normalize_phone_number(phone_number: str) -> str:
    """
    Cleans and converts phone numbers to international format without plus sign.
    e.g.:
    - Belgian mobile: '0488 12 34 56' -> '32488123456'
    - French mobile: '06 12 34 56 78' -> '33612345678'
    - Romanian mobile: '0722 123 456' -> '40722123456'
    - With country code: '+32 488 12 34 56' -> '32488123456'
    - With double zero: '0032 488 12 34 56' -> '32488123456'
    """
    if not phone_number:
        return ""
    
    digits = re.sub(r"[^\d]", "", str(phone_number))
    
    if digits.startswith("00"):
        digits = digits[2:]
        
    # Belgian mobile numbers (04xx xxx xxx -> 10 digits)
    if digits.startswith("04") and len(digits) == 10:
        digits = "32" + digits[1:]
    # Belgian landline or general (02, 03, 09 etc -> 9 digits)
    elif digits.startswith("0") and len(digits) == 9:
        digits = "32" + digits[1:]
    # French mobile numbers (06, 07 -> 10 digits)
    elif digits.startswith("06") and len(digits) == 10:
        digits = "33" + digits[1:]
    elif digits.startswith("07") and len(digits) == 10:
        digits = "40" + digits[1:]
            
    return digits


def is_ultramsg_connected() -> bool:
    """Checks if UltraMsg instance is currently authenticated and connected."""
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    if not instance_id or not api_token:
        return False
    try:
        r = httpx.get(
            f"https://api.ultramsg.com/{instance_id}/instance/status",
            params={"token": api_token},
            timeout=5.0
        )
        if r.status_code == 200:
            status_val = r.json().get("status", {}).get("accountStatus", {}).get("status")
            return status_val == "authenticated"
    except Exception as e:
        logger.warning(f"Failed checking UltraMsg status: {e}")
    return False


def send_quote_whatsapp(
    phone_number: str,
    client_name: str,
    client_language: str,
    signing_url: str,
    pdf_path_or_url: str,
    quote_number: str = "Devis",
    is_updated: bool = False,
    send_followup: bool = True
) -> bool:
    """
    Sends the quote via WhatsApp using Meta Cloud API with the 'devis_client' template.
    Template requires:
    - Document Header: PDF link
    - Body parameter 1: Client name
    - Body parameter 2: Signing URL
    """
    access_token = os.getenv("WHATSAPP_ACCESS_TOKEN")
    phone_number_id = os.getenv("WHATSAPP_PHONE_NUMBER_ID", "1285477127985012")

    formatted_phone = normalize_phone_number(phone_number)
    if not formatted_phone:
        logger.warning("Empty or invalid phone number provided for WhatsApp.")
        return False

    # Normalize language ('fr', 'nl', 'en')
    lang_clean = (client_language or "fr").lower().split("-")[0].strip()
    if lang_clean not in ["fr", "nl", "en"]:
        lang_clean = "fr"

    meta_lang_code = lang_clean

    # Determine public PDF URL first so both UltraMsg and Meta Cloud API can attach the actual PDF file
    if pdf_path_or_url and (pdf_path_or_url.startswith("http://") or pdf_path_or_url.startswith("https://")):
        pdf_public_url = pdf_path_or_url
    elif pdf_path_or_url and os.path.exists(pdf_path_or_url):
        try:
            from app.storage import upload_file
            filename = os.path.basename(pdf_path_or_url)
            with open(pdf_path_or_url, "rb") as f:
                content = f.read()
            pdf_public_url = upload_file(content, f"pdfs/{filename}", "application/pdf")
            logger.info(f"Uploaded quote PDF to storage: {pdf_public_url}")
        except Exception as e:
            logger.error(f"Failed to upload PDF to storage: {e}")
            filename = os.path.basename(pdf_path_or_url)
            pdf_public_url = f"https://davidechape.pontaj.app/uploads/pdfs/{filename}"
    elif pdf_path_or_url:
        filename = os.path.basename(pdf_path_or_url)
        pdf_public_url = f"https://davidechape.pontaj.app/uploads/pdfs/{filename}"
    else:
        pdf_public_url = signing_url

    clean_quote_no = str(quote_number or "Devis").replace("/", "_").replace(" ", "")

    # 1. PRIMARY: UltraMsg (instant, sends the actual PDF document when pdf_public_url is available)
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    if instance_id and api_token and is_ultramsg_connected():
        try:
            if pdf_public_url and pdf_public_url != signing_url:
                q_line_fr = f"📄 Numéro de devis : {clean_quote_no}\n" if clean_quote_no else ""
                q_line_nl = f"📄 Offertenummer : {clean_quote_no}\n" if clean_quote_no else ""
                q_line_en = f"📄 Quote number : {clean_quote_no}\n" if clean_quote_no else ""
                if is_updated:
                    caption_text = f"Bonjour {client_name},\n\nVotre devis Davide Chape a été mis à jour.\n{q_line_fr}Vous trouverez ci-joint la version actualisée de votre devis officiel (PDF).\n\nConsulter et valider en ligne (même lien) :\n{signing_url}\n\nCordialement,\nL'équipe Davide Chape"
                    if lang_clean == "nl":
                        caption_text = f"Hallo {client_name},\n\nUw offerte bij Davide Chape werd bijgewerkt.\n{q_line_nl}In de bijlage vindt u de bijgewerkte versie van uw officiële offerte (PDF).\n\nBekijken en ondertekenen (zelfde link) :\n{signing_url}\n\nMet vriendelijke groet,\nHet Davide Chape Team"
                    elif lang_clean == "en":
                        caption_text = f"Hello {client_name},\n\nYour Davide Chape quote has been updated.\n{q_line_en}Please find attached the updated version of your official quote (PDF).\n\nReview and sign online (same link) :\n{signing_url}\n\nBest regards,\nDavide Chape Team"
                else:
                    caption_text = f"Bonjour {client_name},\n\nMerci d'avoir demandé un devis chez Davide Chape.\n{q_line_fr}Vous trouverez ci-joint votre devis officiel (PDF).\n\nConsulter et valider en ligne :\n{signing_url}\n\nCordialement,\nL'équipe Davide Chape"
                    if lang_clean == "nl":
                        caption_text = f"Hallo {client_name},\n\nBedankt voor uw offerteaanvraag bij Davide Chape.\n{q_line_nl}In de bijlage vindt u uw officiële offerte (PDF).\n\nBekijken en ondertekenen :\n{signing_url}\n\nMet vriendelijke groet,\nHet Davide Chape Team"
                    elif lang_clean == "en":
                        caption_text = f"Hello {client_name},\n\nThank you for requesting a quote with Davide Chape.\n{q_line_en}Please find your official quote attached (PDF).\n\nReview and sign online :\n{signing_url}\n\nBest regards,\nDavide Chape Team"

                doc_url = f"https://api.ultramsg.com/{instance_id}/messages/document"
                doc_resp = httpx.post(doc_url, data={
                    "token": api_token,
                    "to": formatted_phone,
                    "document": pdf_public_url,
                    "filename": f"Devis_{clean_quote_no}.pdf",
                    "caption": caption_text
                }, timeout=15.0)
                if doc_resp.status_code < 400:
                    logger.info(f"Quote PDF document sent via UltraMsg to {formatted_phone}")
                    if send_followup and not is_updated:
                        _send_quote_followup_question_whatsapp(formatted_phone, lang_clean, signing_url)
                    return True
            success = send_whatsapp_message(formatted_phone, client_name, client_language, signing_url, quote_number, is_updated=is_updated)
            if success:
                logger.info(f"Quote WhatsApp successfully sent via UltraMsg to {formatted_phone}")
                if send_followup and not is_updated:
                    _send_quote_followup_question_whatsapp(formatted_phone, lang_clean, signing_url)
                return True
            else:
                logger.warning(f"UltraMsg quote send failed for {formatted_phone}, trying Meta fallback...")
        except Exception as e:
            logger.error(f"UltraMsg exception for {formatted_phone}: {e}, trying Meta fallback...")
    elif instance_id and api_token:
        logger.warning(f"UltraMsg instance {instance_id} is not authenticated (standby/qr). Using Meta Cloud API fallback for {formatted_phone}.")

    # 2. FALLBACK: Meta Cloud API
    access_token = os.getenv("WHATSAPP_ACCESS_TOKEN")
    phone_number_id = os.getenv("WHATSAPP_PHONE_NUMBER_ID", "1285477127985012")

    if not access_token or not phone_number_id:
        logger.warning("WHATSAPP credentials not set in env.")
        return False

    url = f"https://graph.facebook.com/v21.0/{phone_number_id}/messages"
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json"
    }

    payload = {
        "messaging_product": "whatsapp",
        "recipient_type": "individual",
        "to": formatted_phone,
        "type": "template",
        "template": {
            "name": "devis_client",
            "language": {
                "code": meta_lang_code
            },
            "components": [
                {
                    "type": "header",
                    "parameters": [
                        {
                            "type": "document",
                            "document": {
                                "link": pdf_public_url,
                                "filename": f"Devis_{clean_quote_no}.pdf"
                            }
                        }
                    ]
                },
                {
                    "type": "body",
                    "parameters": [
                        {
                            "type": "text",
                            "text": str(client_name or "Client")
                        },
                        {
                            "type": "text",
                            "text": str(signing_url)
                        }
                    ]
                }
            ]
        }
    }

    try:
        response = httpx.post(url, json=payload, headers=headers, timeout=15.0)
        res_data = response.json()
        if response.status_code >= 400:
            q_line_fr = f"📄 Numéro de devis : {clean_quote_no}\n" if clean_quote_no else ""
            q_line_nl = f"📄 Offertenummer : {clean_quote_no}\n" if clean_quote_no else ""
            q_line_en = f"📄 Quote number : {clean_quote_no}\n" if clean_quote_no else ""
            if is_updated:
                caption_text = f"Bonjour {client_name},\n\nVotre devis Davide Chape a été mis à jour.\n{q_line_fr}Vous trouverez ci-joint la version actualisée de votre devis officiel (PDF).\n\nConsulter et valider en ligne (même lien) :\n{signing_url}\n\nCordialement,\nL'équipe Davide Chape"
                if lang_clean == "nl":
                    caption_text = f"Hallo {client_name},\n\nUw offerte bij Davide Chape werd bijgewerkt.\n{q_line_nl}In de bijlage vindt u de bijgewerkte versie van uw officiële offerte (PDF).\n\nBekijken en ondertekenen (zelfde link) :\n{signing_url}\n\nMet vriendelijke groet,\nHet Davide Chape Team"
                elif lang_clean == "en":
                    caption_text = f"Hello {client_name},\n\nYour Davide Chape quote has been updated.\n{q_line_en}Please find attached the updated version of your official quote (PDF).\n\nReview and sign online (same link) :\n{signing_url}\n\nBest regards,\nDavide Chape Team"
            else:
                caption_text = f"Bonjour {client_name},\n\nMerci d'avoir demandé un devis chez Davide Chape.\n{q_line_fr}Vous trouverez ci-joint votre devis officiel (PDF).\n\nConsulter et valider en ligne :\n{signing_url}\n\nCordialement,\nL'équipe Davide Chape"
                if lang_clean == "nl":
                    caption_text = f"Hallo {client_name},\n\nBedankt voor uw offerteaanvraag bij Davide Chape.\n{q_line_nl}In de bijlage vindt u uw officiële offerte (PDF).\n\nBekijken en ondertekenen :\n{signing_url}\n\nMet vriendelijke groet,\nHet Davide Chape Team"
                elif lang_clean == "en":
                    caption_text = f"Hello {client_name},\n\nThank you for requesting a quote with Davide Chape.\n{q_line_en}Please find your official quote attached (PDF).\n\nReview and sign online :\n{signing_url}\n\nBest regards,\nDavide Chape Team"

            doc_payload = {
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": formatted_phone,
                "type": "document",
                "document": {
                    "link": pdf_public_url,
                    "caption": caption_text,
                    "filename": f"Devis_{clean_quote_no}.pdf"
                }
            }
            doc_res = httpx.post(url, json=doc_payload, headers=headers, timeout=15.0)
            if doc_res.status_code < 400:
                logger.info(f"Meta WhatsApp direct document quote sent successfully to {formatted_phone}: {doc_res.json()}")
                if send_followup and not is_updated:
                    _send_quote_followup_question_whatsapp(formatted_phone, lang_clean, signing_url)
                return True
            else:
                logger.error(f"Meta WhatsApp direct document also failed ({doc_res.status_code}): {doc_res.json()}")
                logger.info(f"Falling back to UltraMsg quote for {formatted_phone}...")
                ok = send_whatsapp_message(formatted_phone, client_name, client_language, signing_url, quote_number, is_updated=is_updated)
                if ok and send_followup and not is_updated:
                    _send_quote_followup_question_whatsapp(formatted_phone, lang_clean, signing_url)
                return ok

        logger.info(f"Meta WhatsApp quote sent successfully to {formatted_phone}: {res_data}")
        if send_followup and not is_updated:
            _send_quote_followup_question_whatsapp(formatted_phone, lang_clean, signing_url)
        return True
    except Exception as e:
        logger.error(f"Failed to send Meta WhatsApp quote to {formatted_phone}: {e}")
        logger.info(f"Falling back to UltraMsg quote for {formatted_phone}...")
        ok = send_whatsapp_message(formatted_phone, client_name, client_language, signing_url, quote_number, is_updated=is_updated)
        if ok and send_followup and not is_updated:
            _send_quote_followup_question_whatsapp(formatted_phone, lang_clean, signing_url)
        return ok


def _send_quote_followup_question_whatsapp(phone_number: str, client_language: str = "fr", signing_url: str = None) -> bool:
    """
    Immediately sends a short, natural follow-up WhatsApp message right after the quote
    in the client's exact language (FR / NL / EN, reading ?lang= from signing_url if present),
    inviting them to reply directly here if they need help or have any questions.
    """
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    if not instance_id or not api_token or not phone_number:
        return False

    # Prefer explicit ?lang= in signing_url, fallback to client_language
    lang_clean = str(client_language or "fr").lower().split("-")[0].strip()
    if signing_url:
        try:
            parsed_q = urllib.parse.parse_qs(urllib.parse.urlparse(str(signing_url)).query)
            url_lang = (parsed_q.get("lang") or [None])[0]
            if url_lang and str(url_lang).lower().split("-")[0].strip() in ("fr", "nl", "en"):
                lang_clean = str(url_lang).lower().split("-")[0].strip()
        except Exception:
            pass
    if lang_clean not in ("fr", "nl", "en"):
        lang_clean = "fr"

    followup_texts = {
        "fr": "💬 Avez-vous une question ou pouvons-nous vous aider avec quoi que ce soit concernant votre devis ? N'hésitez pas à nous écrire directement ici, notre équipe vous répondra dans les plus brefs délais.\n\nL'équipe Davide Chape",
        "nl": "💬 Heeft u een vraag of kunnen wij u ergens mee helpen rond uw offerte? Stuur ons gerust hier een berichtje, ons team reageert zo snel mogelijk.\n\nHet Davide Chape Team",
        "en": "💬 Do you have any questions or is there anything we can help you with regarding your quote? Feel free to reply directly here and our team will get back to you as soon as possible.\n\nThe Davide Chape Team",
    }
    body_text = followup_texts[lang_clean]
    formatted_phone = str(phone_number).replace("+", "").replace(" ", "").replace("-", "")
    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"

    try:
        # Short pause so WhatsApp always orders this message strictly AFTER the quote message
        time.sleep(1.5)
        res = httpx.post(url, data={
            "token": api_token,
            "to": formatted_phone,
            "body": body_text,
        }, timeout=10.0)
        res.raise_for_status()
        logger.info(f"Quote follow-up question ({lang_clean}) sent via UltraMsg to {formatted_phone}")
        return True
    except Exception as e:
        logger.warning(f"Failed to send quote follow-up question to {formatted_phone}: {e}")
        return False


def send_whatsapp_message(phone_number: str, client_name: str, client_language: str, signing_url: str, quote_number: str = None, is_updated: bool = False):
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    
    if not instance_id or not api_token:
        logger.warning("ULTRAMSG credentials not set. WhatsApp message not sent.")
        return False

    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"
    
    # Format phone number for UltraMsg (requires country code, without + if possible)
    formatted_phone = phone_number.replace("+", "").replace(" ", "").replace("-", "")

    # Quote reference badge for easy searching in WhatsApp
    quote_ref_fr = f"\n\n📄 *Numéro de devis : {quote_number}*" if quote_number else ""
    quote_ref_ro = f"\n\n📄 *Număr deviz : {quote_number}*" if quote_number else ""
    quote_ref_nl = f"\n\n📄 *Offertenummer : {quote_number}*" if quote_number else ""
    quote_ref_en = f"\n\n📄 *Quote number : {quote_number}*" if quote_number else ""

    lang_clean = str(client_language or "fr").lower().split("-")[0].strip()
    if lang_clean not in ("fr", "nl", "en"):
        lang_clean = "fr"

    # Default to French (Belgian clients: FR / NL / EN — never accidental RO)
    if is_updated:
        body_text = f"Bonjour {client_name},\n\nVotre devis Davide Chape a été mis à jour.{quote_ref_fr}\n\nConsultez et validez la version actualisée via le même lien :\n{signing_url}\n\nCordialement,\nL'équipe Davide Chape"
        if lang_clean == "nl":
            body_text = f"Hallo {client_name},\n\nUw offerte bij Davide Chape werd bijgewerkt.{quote_ref_nl}\n\nBekijk en onderteken de bijgewerkte versie via dezelfde link :\n{signing_url}\n\nMet vriendelijke groet,\nDavide Chape Team"
        elif lang_clean == "en":
            body_text = f"Hello {client_name},\n\nYour Davide Chape quote has been updated.{quote_ref_en}\n\nView and review the updated version using the same link :\n{signing_url}\n\nBest regards,\nDavide Chape Team"
    else:
        body_text = f"Bonjour {client_name},\n\nMerci d'avoir demandé un devis chez Davide Chape.{quote_ref_fr}\n\nVeuillez trouver et valider votre devis en cliquant sur ce lien :\n{signing_url}\n\nCordialement,\nL'équipe Davide Chape"
        if lang_clean == "nl":
            body_text = f"Hallo {client_name},\n\nBedankt voor uw offerteaanvraag bij Davide Chape.{quote_ref_nl}\n\nU kunt uw offerte hier bekijken en ondertekenen:\n{signing_url}\n\nMet vriendelijke groet,\nDavide Chape Team"
        elif lang_clean == "en":
            body_text = f"Hello {client_name},\n\nThank you for requesting a quote with Davide Chape.{quote_ref_en}\n\nPlease find and review your quote by clicking here:\n{signing_url}\n\nBest regards,\nDavide Chape Team"

    payload = {
        "token": api_token,
        "to": formatted_phone,
        "body": body_text
    }

    try:
        response = httpx.post(url, data=payload, timeout=10.0)
        response.raise_for_status()
        logger.info(f"WhatsApp sent successfully to {formatted_phone}")
        return True
    except Exception as e:
        logger.error(f"Failed to send WhatsApp to {formatted_phone}: {e}")
        return False

def send_planning_update_whatsapp(phone_number: str, client_name: str, client_language: str, signing_url: str, new_date: str):
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    
    if not instance_id or not api_token:
        return False

    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"
    formatted_phone = normalize_phone_number(phone_number) or phone_number.replace("+", "").replace(" ", "").replace("-", "")
    lang_clean = str(client_language or "fr").lower().split("-")[0].strip()
    if lang_clean not in ("fr", "nl", "en"):
        lang_clean = "fr"

    body_text = (
        f"Bonjour {client_name},\n\n"
        f"La date de vos travaux de chape a été mise à jour par l'équipe Davide Chape : *{new_date}*.\n\n"
        f"Merci de reconfirmer cette nouvelle date en répondant directement à ce message WhatsApp :\n"
        f"✅ Répondez OK pour confirmer la nouvelle date\n"
        f"📅 Répondez REPORT + la date souhaitée (ex: REPORT 28.11 ou 2 déc) pour demander une autre date (sous réserve de confirmation par notre équipe)\n"
        f"❌ Répondez ANNULER pour annuler l'intervention\n\n"
        f"🔗 Ou confirmez en ligne :\n{signing_url}\n\n"
        f"Cordialement,\nL'équipe Davide Chape"
    )
    
    if lang_clean == "nl":
        body_text = (
            f"Hallo {client_name},\n\n"
            f"De datum van uw chapewerken is bijgewerkt door het Davide Chape team: *{new_date}*.\n\n"
            f"Gelieve deze nieuwe datum te herbevestigen door rechtstreeks op dit WhatsApp-bericht te antwoorden :\n"
            f"✅ Antwoord OK om de nieuwe datum te bevestigen\n"
            f"📅 Antwoord VERPLAATSEN + gewenste datum (bv. VERPLAATSEN 28.11 of 2 dec) om een andere datum aan te vragen (onder voorbehoud van bevestiging door ons team)\n"
            f"❌ Antwoord ANNULEREN om te annuleren\n\n"
            f"🔗 Of bevestig online :\n{signing_url}\n\n"
            f"Met vriendelijke groet,\nHet Davide Chape Team"
        )
    elif lang_clean == "en":
        body_text = (
            f"Hello {client_name},\n\n"
            f"The date of your screed works has been updated by the Davide Chape team: *{new_date}*.\n\n"
            f"Please re-confirm this new date by replying directly to this WhatsApp message :\n"
            f"✅ Reply OK to confirm the new date\n"
            f"📅 Reply RESCHEDULE + preferred date (e.g. RESCHEDULE 28.11 or 2 dec) to request another date (subject to confirmation by our team)\n"
            f"❌ Reply CANCEL to cancel the appointment\n\n"
            f"🔗 Or confirm online :\n{signing_url}\n\n"
            f"Best regards,\nThe Davide Chape Team"
        )

    payload = {
        "token": api_token,
        "to": formatted_phone,
        "body": body_text
    }

    try:
        response = httpx.post(url, data=payload, timeout=10.0)
        response.raise_for_status()
        return True
    except Exception as e:
        logger.error(f"Failed to send planning update WhatsApp to {formatted_phone}: {e}")
        return False


def calculate_sand_requirement(volumes: list) -> str:
    """Calculates sand requirement in tons strictly for chape volumes."""
    if not volumes or not isinstance(volumes, list):
        return ""
    total_sand_kg = 0.0
    for v in volumes:
        if not isinstance(v, dict):
            continue
        label = str(v.get("label") or "").strip().lower()
        v_type = str(v.get("type") or "").strip().lower()
        if "pur" in label or "pur" in v_type or "eps" in label or "eps" in v_type or "isol" in label or "isol" in v_type:
            continue
        try:
            qty = float(v.get("quantity") or 0)
        except (ValueError, TypeError):
            qty = 0.0
        try:
            thick = float(v.get("thickness") or 0)
        except (ValueError, TypeError):
            thick = 0.0
        if qty > 0 and thick > 0:
            total_sand_kg += (qty * thick * 16)
    if total_sand_kg > 0:
        sand_tons = total_sand_kg / 1000.0
        sand_tons_str = f"{sand_tons:.1f}" if round(sand_tons, 1) == round(sand_tons, 2) else f"{sand_tons:.2f}"
        return sand_tons_str
    return ""


def format_volumes_and_materials(volumes: list) -> list:
    """Formats surfaces, thicknesses, and client-selected materials/options grouped by category (Șapă, Izolație)."""
    if not volumes or not isinstance(volumes, list):
        return []

    chape_vols = [
        v for v in volumes if isinstance(v, dict) and 
        "pur" not in str(v.get("label", "")).lower() and "pur" not in str(v.get("type", "")).lower() and
        "eps" not in str(v.get("label", "")).lower() and "eps" not in str(v.get("type", "")).lower() and
        "isol" not in str(v.get("label", "")).lower() and "isol" not in str(v.get("type", "")).lower()
    ]
    iso_vols = [
        v for v in volumes if isinstance(v, dict) and (
            "pur" in str(v.get("label", "")).lower() or "pur" in str(v.get("type", "")).lower() or
            "eps" in str(v.get("label", "")).lower() or "eps" in str(v.get("type", "")).lower() or
            "isol" in str(v.get("label", "")).lower() or "isol" in str(v.get("type", "")).lower()
        )
    ]

    has_multiple_chape = len(chape_vols) > 1
    pur_vols = [v for v in iso_vols if "pur" in str(v.get("label", "")).lower() or "pur" in str(v.get("type", "")).lower()]
    eps_vols = [v for v in iso_vols if "eps" in str(v.get("label", "")).lower() or "eps" in str(v.get("type", "")).lower()]
    has_multiple_pur = len(pur_vols) > 1
    has_multiple_eps = len(eps_vols) > 1
    has_multiple_iso = len(iso_vols) > 1

    blocks = []

    # --- CATEGORY 1: ȘAPĂ ---
    if chape_vols:
        chape_lines = ["🏠 *ȘAPĂ:*"]
        total_chape_m2 = 0.0
        foil_m2 = 0.0
        mesh_m2 = 0.0
        has_foil = False
        has_mesh = False
        has_fiber = False
        has_sound_insulation = False
        has_floor_heating_add = False

        for idx, v in enumerate(chape_vols):
            label = str(v.get("label") or "").strip()
            try:
                qty = float(v.get("quantity") or 0)
            except (ValueError, TypeError):
                qty = 0.0
            try:
                thick = float(v.get("thickness") or 0)
            except (ValueError, TypeError):
                thick = 0.0
            unit = str(v.get("unit") or "m²").strip()

            clean_label = label
            if label.isdigit():
                clean_label = f"Șapă {label}" if has_multiple_chape else "Șapă"
            elif not label or label.lower() in ["chape", "șapă", "sapa"] or label.lower().startswith("chape ") or label.lower().startswith("șapă ") or label.lower().startswith("sapa "):
                clean_label = f"Șapă {idx + 1}" if has_multiple_chape else "Șapă"

            thick_str = f"{thick:.1f}" if thick % 1 != 0 else f"{thick:.0f}"
            chape_lines.append(f"• {clean_label}: {qty:.0f} {unit} x {thick_str} cm")
            total_chape_m2 += qty

            if v.get("has_foil"):
                has_foil = True
                foil_m2 += qty
            if v.get("has_mesh"):
                has_mesh = True
                mesh_m2 += qty
            if v.get("has_duramint") or v.get("has_fiber"):
                has_fiber = True
            if v.get("has_sound_insulation"):
                has_sound_insulation = True
            if v.get("has_floor_heating_add"):
                has_floor_heating_add = True

        if has_multiple_chape and total_chape_m2 > 0:
            chape_lines.append(f"➡️ *Total suprafață șapă:* {total_chape_m2:.0f} m²")

        chape_mat_lines = []
        if has_mesh:
            chape_mat_lines.append(f"✅ Plasă armare (Treillis): Da (~{mesh_m2:.0f} m²)")
        if has_foil:
            chape_mat_lines.append(f"✅ Folie PE (Film): Da (~{foil_m2:.0f} m²)")
        if has_fiber:
            chape_mat_lines.append("✅ Fibră / Duramint: Da")
        if has_sound_insulation:
            chape_mat_lines.append("✅ Izolație acustică: Da")
        if has_floor_heating_add:
            chape_mat_lines.append("✅ Additiv încălzire pardoseală: Da")

        if chape_mat_lines:
            chape_lines.append("📋 *Materiale șapă:*")
            chape_lines.extend(chape_mat_lines)

        blocks.append(chape_lines)

    # --- CATEGORY 2: IZOLAȚIE ---
    if iso_vols:
        iso_lines = ["☀️ *IZOLAȚIE:*"]
        total_iso_m2 = 0.0

        other_iso_vols = [v for v in iso_vols if v not in pur_vols and v not in eps_vols]

        # 1. PUR Section
        if pur_vols:
            pur_options = []
            iso_lines.append("🟡 *Izolație PUR (Spumă):*")
            total_pur_m2 = 0.0
            for idx, v in enumerate(pur_vols):
                try:
                    qty = float(v.get("quantity") or 0)
                except (ValueError, TypeError):
                    qty = 0.0
                try:
                    thick = float(v.get("thickness") or 0)
                except (ValueError, TypeError):
                    thick = 0.0
                unit = str(v.get("unit") or "m²").strip()
                thick_str = f"{thick:.1f}" if thick % 1 != 0 else f"{thick:.0f}"
                pur_lbl = f"Strat PUR {idx + 1}" if has_multiple_pur else "Suprafață"
                iso_lines.append(f"• {pur_lbl}: {qty:.0f} {unit} x {thick_str} cm")
                total_pur_m2 += qty
                total_iso_m2 += qty

                pfx = f"PUR {idx + 1} - " if has_multiple_pur else ""
                if v.get("pur_aspiration") or v.get("isolation_pur_aspiration"):
                    pur_options.append(f"{pfx}Aspirare suport")
                if v.get("pur_niveller") or v.get("isolation_pur_niveller"):
                    pur_options.append(f"{pfx}Nivelare laser")
                if v.get("pur_poncage") or v.get("isolation_pur_poncage"):
                    pur_options.append(f"{pfx}Șlefuire spumă (Ponçage)")
                if v.get("pur_protection") or v.get("isolation_pur_protection"):
                    pur_options.append(f"{pfx}Protecție peste 1M")

            if has_multiple_pur and total_pur_m2 > 0:
                iso_lines.append(f"➡️ *Total suprafață PUR:* {total_pur_m2:.0f} m²")

            if pur_options:
                iso_lines.append("📋 *Opțiuni PUR bifate:*")
                for opt in pur_options:
                    iso_lines.append(f"✅ Opțiune PUR - {opt}: Da" if not opt.startswith("Opțiune PUR") and " - " not in opt else f"✅ {opt}: Da")

        # 2. EPS Section
        if eps_vols:
            iso_lines.append("⚪ *Izolație EPS (Plăci):*")
            total_eps_m2 = 0.0
            for idx, v in enumerate(eps_vols):
                try:
                    qty = float(v.get("quantity") or 0)
                except (ValueError, TypeError):
                    qty = 0.0
                try:
                    thick = float(v.get("thickness") or 0)
                except (ValueError, TypeError):
                    thick = 0.0
                unit = str(v.get("unit") or "m²").strip()
                thick_str = f"{thick:.1f}" if thick % 1 != 0 else f"{thick:.0f}"
                eps_lbl = f"Strat EPS {idx + 1}" if has_multiple_eps else "Suprafață"
                iso_lines.append(f"• {eps_lbl}: {qty:.0f} {unit} x {thick_str} cm")
                total_eps_m2 += qty
                total_iso_m2 += qty

            if has_multiple_eps and total_eps_m2 > 0:
                iso_lines.append(f"➡️ *Total suprafață EPS:* {total_eps_m2:.0f} m²")

        # 3. Other generic isolation (if any)
        if other_iso_vols:
            for idx, v in enumerate(other_iso_vols):
                label = str(v.get("label") or "Izolație").strip()
                try:
                    qty = float(v.get("quantity") or 0)
                except (ValueError, TypeError):
                    qty = 0.0
                try:
                    thick = float(v.get("thickness") or 0)
                except (ValueError, TypeError):
                    thick = 0.0
                unit = str(v.get("unit") or "m²").strip()
                thick_str = f"{thick:.1f}" if thick % 1 != 0 else f"{thick:.0f}"
                iso_lines.append(f"• {label}: {qty:.0f} {unit} x {thick_str} cm")
                total_iso_m2 += qty

        if (len(pur_vols) + len(eps_vols) + len(other_iso_vols)) > 1 and total_iso_m2 > 0 and (pur_vols and eps_vols):
            iso_lines.append(f"➡️ *Total cumulat izolație:* {total_iso_m2:.0f} m²")

        blocks.append(iso_lines)

    result = []
    for i, b in enumerate(blocks):
        if i > 0:
            result.append("")
        result.extend(b)

    return result


def format_client_language_with_flag(lang_code: str) -> str:
    code = str(lang_code or '').lower().split('-')[0].strip()
    if code in ['nl', 'dutch', 'vlaams']:
        return "🇳🇱 Olandeză (NL)"
    elif code in ['en', 'eng', 'english']:
        return "🇬🇧 Engleză (EN)"
    elif code in ['de', 'german', 'deutsch']:
        return "🇩🇪 Germană (DE)"
    elif code in ['ro', 'romana', 'romanian']:
        return "🇷🇴 Română (RO)"
    else:
        return "🇫🇷 Franceză (FR)"


def get_jobs_on_date(target_date_str: str, org_id: str = None):
    """
    Returns (count, client_names_list) of scheduled work orders on a specific date.
    """
    if not target_date_str:
        return None
    try:
        from app.database import SessionLocal
        from app.models import WorkOrder
        from datetime import datetime, timedelta
        
        clean_d = str(target_date_str).split("T")[0].strip()
        if "-" in clean_d:
            d = datetime.strptime(clean_d, "%Y-%m-%d").date()
        elif "/" in clean_d:
            parts = clean_d.split("/")
            if len(parts[0]) == 4:
                d = datetime.strptime(clean_d, "%Y/%m/%d").date()
            else:
                d = datetime.strptime(clean_d, "%d/%m/%Y").date()
        else:
            return None

        with SessionLocal() as db:
            q = db.query(WorkOrder).filter(
                WorkOrder.start_date.isnot(None),
                WorkOrder.status != 'cancelled'
            )
            if org_id:
                q = q.filter(WorkOrder.organization_id == org_id)
            wos = q.all()
            
            client_names = []
            count = 0
            for wo in wos:
                dur = max(1, getattr(wo, 'duration_days', 1) or 1)
                wo_end = wo.start_date + timedelta(days=dur)
                if wo.start_date <= d < wo_end:
                    count += 1
                    raw_name = (wo.client_name or (wo.client.name if getattr(wo, 'client', None) else '') or wo.title or '').strip()
                    clean_name = ' '.join(raw_name.split())
                    if clean_name:
                        client_names.append(clean_name)
                    else:
                        client_names.append("Client")
            return count, client_names
    except Exception as e:
        logger.error(f"Error checking jobs on date {target_date_str}: {e}")
        return None


def format_jobs_availability_str(target_date_str: str, org_id: str = None) -> str:
    """
    Returns formatted string with availability status and client names in parentheses, e.g.:
    - ' (✅ Liber - 0 lucrări)'
    - ' (⚠️ Ocupat - 1 lucrare: Elena Cazmal)'
    - ' (⚠️ Ocupat - 2 lucrări: Elena Cazmal, Mihalache Construct)'
    """
    jobs_info = get_jobs_on_date(target_date_str, org_id)
    if jobs_info is None:
        return ""
    count, client_names = jobs_info
    if count == 0:
        return " (✅ Liber - 0 lucrări)"
    
    unique_clients = []
    for c in client_names:
        if c and c not in unique_clients:
            unique_clients.append(c)
            
    if count == 1:
        c_str = f": {unique_clients[0]}" if unique_clients else ""
        return f" (⚠️ Ocupat - 1 lucrare{c_str})"
    else:
        if len(unique_clients) > 3:
            c_str = ": " + ", ".join(unique_clients[:3]) + f" + încă {len(unique_clients) - 3}"
        elif unique_clients:
            c_str = ": " + ", ".join(unique_clients)
        else:
            c_str = ""
        return f" (⚠️ Ocupat - {count} lucrări{c_str})"


def _build_admin_short_wo_url(wo_id, base_url: str = "https://davidechape.pontaj.app") -> str:
    wo_str = str(wo_id or "").strip()
    if not wo_str:
        return ""
    short_code = wo_str.split("-")[0] if "-" in wo_str else wo_str[:8]
    if len(short_code) < 6:
        return f"{base_url.rstrip('/')}/admin/work-orders/{wo_str}"
    return f"{base_url.rstrip('/')}/w/{short_code}"


def send_admin_new_quote_whatsapp(
    target_id: str,
    client_name: str,
    client_phone: str,
    proforma_url: str,
    quote_number: str = None,
    site_address: str = None,
    total_amount: str = None,
    distance_km: float = None,
    volumes: list = None,
    client_language: str = None,
    approximate_date: str = None,
    org_id: str = None,
    wo_id: str = None
):
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    
    if not instance_id or not api_token or not target_id:
        return False

    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"
    
    if "@g.us" in target_id:
        formatted_target = target_id.strip()
    else:
        formatted_target = target_id.replace("+", "").replace(" ", "").replace("-", "")

    quote_str = f" *({quote_number})*" if quote_number else ""
    clean_client_phone = normalize_phone_number(client_phone) if client_phone else ""
    wa_link = f"https://wa.me/{clean_client_phone}" if clean_client_phone else ""

    lines = [
        f"🚨 *Deviz Nou Primit!*{quote_str}",
        "",
        f"👤 *Client:* {client_name or 'Nespecificat'}",
        f"📞 *Telefon:* {client_phone or '-'}",
    ]
    if client_language:
        lines.append(f"🌐 *Limbă client:* {format_client_language_with_flag(client_language)}")
    if site_address:
        encoded_addr = urllib.parse.quote_plus(site_address.strip())
        maps_link = f"https://maps.google.com/?q={encoded_addr}"
        lines.append(f"📍 *Adresă șantier:* {site_address}")
        if distance_km:
            try:
                d_val = f"{float(distance_km):.1f}"
            except Exception:
                d_val = str(distance_km)
            lines.append(f"🚗 *Distanță de la bază:* {d_val} km")
        lines.append(f"🗺️ *Deschide în Google Maps:*\n{maps_link}")
    
    if approximate_date:
        try:
            if "-" in str(approximate_date) and len(str(approximate_date).split("-")) == 3:
                parts = str(approximate_date).split("-")
                day = parts[2].split("T")[0].strip()
                formatted_date = f"{day}/{parts[1]}/{parts[0]}"
            else:
                formatted_date = str(approximate_date)
        except Exception:
            formatted_date = str(approximate_date)
            
        avail_str = format_jobs_availability_str(approximate_date, org_id)
        lines.append(f"📅 *Data solicitată de client:* {formatted_date}{avail_str}")
    else:
        lines.append("📅 *Data solicitată de client:* Nespecificată")

    if total_amount:
        lines.append(f"💰 *Total:* {total_amount}")
    
    sand_str = calculate_sand_requirement(volumes)
    if sand_str:
        lines.append(f"🏖️ *Necesar Nisip:* {sand_str} tone")

    if volumes:
        mat_block = format_volumes_and_materials(volumes)
        if mat_block:
            lines.append("")
            lines.extend(mat_block)

    seller_url = f"{proforma_url}{'&' if '?' in proforma_url else '?'}role=seller"
    admin_app_url = _build_admin_short_wo_url(wo_id)
    if admin_app_url:
        lines.append("")
        lines.append(f"📄 *Deviz în App (Admin):*\n{admin_app_url}")
    lines.append("")
    lines.append(f"🛠️ *Link Davide Chape:*\n{seller_url}")
    lines.append("")
    lines.append(f"👤 *Link Client:*\n{proforma_url}")
    if wa_link:
        lines.append("")
        lines.append(f"💬 *Scrie direct clientului pe WhatsApp:*\n{wa_link}")

    body_text = "\n".join(lines)

    payload = {
        "token": api_token,
        "to": formatted_target,
        "body": body_text
    }

    try:
        response = httpx.post(url, data=payload, timeout=10.0)
        response.raise_for_status()
        logger.info(f"Admin new quote WhatsApp sent to {formatted_target}")
        return True
    except Exception as e:
        logger.error(f"Failed to send admin WhatsApp alert to {formatted_target}: {e}")
        return False


def send_admin_quote_confirmed_whatsapp(
    target_id: str,
    client_name: str,
    client_phone: str,
    quote_number: str = None,
    confirmed_by_name: str = None,
    site_address: str = None,
    intervention_date: str = None,
    wo_id: int = None,
    distance_km: float = None,
    volumes: list = None,
    client_language: str = None,
    org_id: str = None,
    token: str = None
):
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    
    if not instance_id or not api_token or not target_id:
        return False

    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"
    
    if "@g.us" in target_id:
        formatted_target = target_id.strip()
    else:
        formatted_target = target_id.replace("+", "").replace(" ", "").replace("-", "")

    quote_str = f" *({quote_number})*" if quote_number else ""
    clean_client_phone = normalize_phone_number(client_phone) if client_phone else ""
    wa_link = f"https://wa.me/{clean_client_phone}" if clean_client_phone else ""

    lines = [
        f"📝 *Deviz Acceptat de Client!*{quote_str}",
        "",
        f"👤 *Client:* {client_name or 'Client'}",
    ]
    if confirmed_by_name and confirmed_by_name != client_name:
        lines.append(f"✍️ *Semnat de:* {confirmed_by_name}")
    if client_phone:
        lines.append(f"📞 *Telefon:* {client_phone}")
    if client_language:
        lines.append(f"🌐 *Limbă client:* {format_client_language_with_flag(client_language)}")
    if site_address:
        encoded_addr = urllib.parse.quote_plus(site_address.strip())
        maps_link = f"https://maps.google.com/?q={encoded_addr}"
        lines.append(f"📍 *Adresă șantier:* {site_address}")
        if distance_km:
            try:
                d_val = f"{float(distance_km):.1f}"
            except Exception:
                d_val = str(distance_km)
            lines.append(f"🚗 *Distanță de la bază:* {d_val} km")
        lines.append(f"🗺️ *Deschide în Google Maps:*\n{maps_link}")
    if intervention_date:
        avail_str = format_jobs_availability_str(intervention_date, org_id)
        lines.append(f"📅 *Data solicitată de client:* {intervention_date}{avail_str}")
        lines.append("⚠️ *STATUS DATĂ:* Neconfirmată încă! Data este doar o solicitare a clientului.")
        lines.append("👉 *Acțiune:* Davide Chape trebuie să valideze data și să adauge lucrarea în planning.")

    sand_str = calculate_sand_requirement(volumes)
    if sand_str:
        lines.append(f"🏖️ *Necesar Nisip:* {sand_str} tone")

    if volumes:
        mat_block = format_volumes_and_materials(volumes)
        if mat_block:
            lines.append("")
            lines.extend(mat_block)
    
    admin_app_url = _build_admin_short_wo_url(wo_id)
    if admin_app_url:
        lines.append("")
        lines.append(f"📄 *Deviz în App (Admin):*\n{admin_app_url}")

    confirm_key = token or wo_id
    if confirm_key:
        clean_lang = client_language if client_language in ['fr', 'nl', 'en', 'ro'] else 'fr'
        confirm_url = f"https://davidechape.pontaj.app/confirm/{confirm_key}?lang={clean_lang}"
        seller_url = f"{confirm_url}&role=seller"
        lines.append("")
        lines.append(f"🛠️ *Link Davide Chape:*\n{seller_url}")
        lines.append("")
        lines.append(f"👤 *Link Client:*\n{confirm_url}")
    
    if wa_link:
        lines.append("")
        lines.append(f"💬 *Contactează clientul pe WhatsApp:*\n{wa_link}")

    body_text = "\n".join(lines)

    payload = {
        "token": api_token,
        "to": formatted_target,
        "body": body_text
    }

    try:
        response = httpx.post(url, data=payload, timeout=10.0)
        response.raise_for_status()
        logger.info(f"Quote confirmed WhatsApp sent to {formatted_target}")
        return True
    except Exception as e:
        logger.error(f"Failed to send quote confirmed WhatsApp to {formatted_target}: {e}")
        return False


def send_admin_client_message_whatsapp(
    target_id: str,
    client_name: str,
    client_phone: str,
    message_text: str,
    quote_number: str = None,
    wo_id: int = None,
    token: str = None,
    client_language: str = None,
    sender_label: str = None,
    translated_ro: str = None
):
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    
    if not instance_id or not api_token or not target_id:
        return False

    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"
    
    if "@g.us" in target_id:
        formatted_target = target_id.strip()
    else:
        formatted_target = target_id.replace("+", "").replace(" ", "").replace("-", "")

    quote_str = f" · {quote_number}" if quote_number else ""
    clean_client_phone = normalize_phone_number(client_phone) if client_phone else ""
    wa_link = f"https://wa.me/{clean_client_phone}" if clean_client_phone else ""
    header_title = sender_label or "Mesaj Nou de la Client!"

    lines = [
        f"💬 *{header_title}* ({client_name}{quote_str})",
        "",
        f"\"{message_text}\"",
    ]
    if translated_ro and translated_ro.strip() and translated_ro.strip().lower() != (message_text or "").strip().lower():
        lines.append(f"🇷🇴 _{translated_ro.strip()}_")
    lines.append("")
    admin_app_url = _build_admin_short_wo_url(wo_id)
    if admin_app_url:
        lines.append(f"📄 *Deviz în App (Admin):*\n{admin_app_url}")
        lines.append("")
    confirm_key = token or wo_id
    if confirm_key:
        clean_lang = client_language if client_language in ['fr', 'nl', 'en', 'ro'] else 'fr'
        confirm_url = f"https://davidechape.pontaj.app/confirm/{confirm_key}?lang={clean_lang}"
        seller_url = f"{confirm_url}&role=seller#chat-section"
        lines.append(f"🛠️ *Link Davide Chape (Răspunde în Chat):*\n{seller_url}")
        lines.append("")
        lines.append(f"👤 *Link Client:*\n{confirm_url}")
    if wa_link:
        lines.append("")
        lines.append(f"👉 *Răspunde-i direct pe WhatsApp:*\n{wa_link}")

    body_text = "\n".join(lines)

    payload = {
        "token": api_token,
        "to": formatted_target,
        "body": body_text
    }

    try:
        response = httpx.post(url, data=payload, timeout=10.0)
        response.raise_for_status()
        logger.info(f"Admin client message WhatsApp notification sent to {formatted_target}")
        return True
    except Exception as e:
        logger.error(f"Failed to send client message notification to {formatted_target}: {e}")
        return False


def send_admin_date_confirmed_whatsapp(
    wo,
    confirmation_source: str = "link",
    client_reply_text: str = None
) -> bool:
    """
    Sends a clear notification to the dedicated Devis/Clients WhatsApp group when a client confirms
    the scheduled work date (either via the confirmation link or via an affirmative reply to a reminder).
    Never uses UUID fallbacks.
    """
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    target_id = os.getenv("WHATSAPP_DEVIS_GROUP_ID", "120363413844142419@g.us")

    if not instance_id or not api_token or not target_id or not wo:
        return False

    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"
    formatted_target = target_id.strip() if "@g.us" in target_id else target_id.replace("+", "").replace(" ", "").replace("-", "")

    client_name = (getattr(wo, "client_name", None) or (wo.client.name if getattr(wo, "client", None) else None) or getattr(wo, "title", None) or "Client").strip()
    quote_no = getattr(wo, "quote_number", None)
    quote_suffix = f" · {quote_no}" if quote_no and not len(str(quote_no)) > 20 else ""

    # Format scheduled date DD/MM/YYYY (without internal planning hour)
    raw_date = getattr(wo, "start_date", None) or getattr(wo, "deadline_date", None)
    if hasattr(raw_date, "strftime") and raw_date:
        date_str = raw_date.strftime("%d/%m/%Y")
    elif raw_date:
        parts = str(raw_date).split("T")[0].split("-")
        date_str = f"{parts[2]}/{parts[1]}/{parts[0]}" if len(parts) == 3 else str(raw_date)
    else:
        date_str = "—"

    site_addr = (getattr(wo, "site_address", None) or (wo.site.address if getattr(wo, "site", None) else None) or "").strip()
    vols = getattr(wo, "volumes", None) or []
    total_m2 = 0.0
    if isinstance(vols, list):
        for v in vols:
            if isinstance(v, dict):
                try:
                    total_m2 += float(v.get("quantity") or 0)
                except (ValueError, TypeError):
                    pass
    if total_m2 <= 0:
        try:
            total_m2 = float(getattr(wo, "surface_area", 0) or getattr(wo, "surface", 0) or 0)
        except (ValueError, TypeError):
            total_m2 = 0.0

    surf_str = f" ({total_m2:.0f} m²)" if total_m2 > 0 else ""

    lines = [
        f"✅ *DATA LUCRĂRII CONFIRMATĂ DE CLIENT!*",
        "",
        f"👤 *Client:* {client_name}{quote_suffix}",
        f"📅 *Data confirmată:* {date_str}{surf_str}",
    ]
    if site_addr:
        lines.append(f"📍 *Șantier:* {site_addr}")

    if client_reply_text and client_reply_text.strip():
        via_lbl = "WhatsApp" if confirmation_source == "whatsapp" else "Chat"
        lines.append(f"💬 *Răspuns client ({via_lbl}):* \"{client_reply_text.strip()}\"")
    else:
        lines.append(f"🔗 *Confirmare:* Buton confirmare din link-ul lucrării")

    admin_app_url = _build_admin_short_wo_url(getattr(wo, "id", None))
    if admin_app_url:
        lines.append("")
        lines.append(f"📄 *Deviz în App (Admin):*\n{admin_app_url}")

    confirm_key = getattr(wo, "token", None) or getattr(wo, "id", None)
    if confirm_key:
        client_lang = (getattr(wo, "client_language", None) or "fr").lower().split("-")[0].strip()
        if client_lang not in ("fr", "nl", "en", "ro"):
            client_lang = "fr"
        confirm_url = f"https://davidechape.pontaj.app/confirm/{confirm_key}?lang={client_lang}"
        seller_url = f"{confirm_url}&role=seller"
        lines.append("")
        lines.append(f"🛠️ *Link Davide Chape:*\n{seller_url}")

    payload = {
        "token": api_token,
        "to": formatted_target,
        "body": "\n".join(lines)
    }

    try:
        response = httpx.post(url, data=payload, timeout=10.0)
        response.raise_for_status()
        logger.info(f"Date confirmed WhatsApp notification sent to group {formatted_target} for WO {wo.id}")
        return True
    except Exception as e:
        logger.error(f"Failed to send date confirmed WhatsApp notification to {formatted_target}: {e}")
        return False


def send_admin_reminder_issue_whatsapp(
    wo,
    issue_type: str = "reschedule",
    requested_date_display: str = None,
    client_reply_text: str = None,
    source: str = "whatsapp"
) -> bool:
    """
    Sends a clear alert to the dedicated Devis/Clients WhatsApp group when a client requests
    a reschedule (with desired date) or cancellation in response to a reminder.
    """
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    target_id = os.getenv("WHATSAPP_DEVIS_GROUP_ID", "120363413844142419@g.us")

    if not instance_id or not api_token or not target_id or not wo:
        return False

    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"
    formatted_target = target_id.strip() if "@g.us" in target_id else target_id.replace("+", "").replace(" ", "").replace("-", "")

    client_name = (getattr(wo, "client_name", None) or (wo.client.name if getattr(wo, "client", None) else None) or getattr(wo, "title", None) or "Client").strip()
    quote_no = getattr(wo, "quote_number", None)
    quote_suffix = f" · {quote_no}" if quote_no and len(str(quote_no)) <= 20 else ""

    raw_date = getattr(wo, "start_date", None) or getattr(wo, "deadline_date", None)
    if hasattr(raw_date, "strftime") and raw_date:
        date_str = raw_date.strftime("%d/%m/%Y")
    elif raw_date:
        parts = str(raw_date).split("T")[0].split("-")
        date_str = f"{parts[2]}/{parts[1]}/{parts[0]}" if len(parts) == 3 else str(raw_date)
    else:
        date_str = "—"

    site_addr = (getattr(wo, "site_address", None) or (wo.site.address if getattr(wo, "site", None) else None) or "").strip()

    if issue_type == "cancel":
        header = "🚨 *CERERE DE ANULARE LUCRARE DE LA CLIENT!*"
    else:
        header = "⚠️ *CERERE DE REPROGRAMARE DE LA CLIENT!*"

    lines = [
        header,
        "",
        f"👤 *Client:* {client_name}{quote_suffix}",
    ]
    if issue_type == "reschedule" and requested_date_display:
        lines.append(f"📅 *Data actuală:* {date_str} ➔ *Data dorită de client:* *{requested_date_display}*")
    else:
        lines.append(f"📅 *Data programată:* {date_str}")

    if site_addr:
        lines.append(f"📍 *Șantier:* {site_addr}")

    if client_reply_text and client_reply_text.strip():
        lines.append(f"💬 *Mesaj client:* \"{client_reply_text.strip()}\"")
        try:
            from app.services.translation_service import translate_text
            ro_tr = translate_text(client_reply_text.strip(), "ro")
            if ro_tr and ro_tr.strip().lower() != client_reply_text.strip().lower():
                lines.append(f"🇷🇴 *Traducere (RO):* \"{ro_tr.strip()}\"")
        except Exception:
            pass

    admin_app_url = _build_admin_short_wo_url(getattr(wo, "id", None))
    if admin_app_url:
        lines.append("")
        lines.append(f"📄 *Deviz în App (Admin):*\n{admin_app_url}")

    confirm_key = getattr(wo, "token", None) or getattr(wo, "id", None)
    if confirm_key:
        client_lang = (getattr(wo, "client_language", None) or "fr").lower().split("-")[0].strip()
        if client_lang not in ("fr", "nl", "en", "ro"):
            client_lang = "fr"
        confirm_url = f"https://davidechape.pontaj.app/confirm/{confirm_key}?lang={client_lang}"
        seller_url = f"{confirm_url}&role=seller"
        lines.append("")
        lines.append(f"🛠️ *Link Davide Chape:*\n{seller_url}")

    payload = {
        "token": api_token,
        "to": formatted_target,
        "body": "\n".join(lines)
    }

    try:
        response = httpx.post(url, data=payload, timeout=10.0)
        response.raise_for_status()
        logger.info(f"Reminder issue ({issue_type}) WhatsApp alert sent to group {formatted_target} for WO {wo.id}")
        return True
    except Exception as e:
        logger.error(f"Failed to send reminder issue WhatsApp alert to {formatted_target}: {e}")
        return False

def send_chat_text_whatsapp(phone_number: str, text: str):
    """
    Sends chat text strictly via UltraMsg (Official Company WhatsApp Number).
    American Meta test number is disabled to prevent confusion.
    """
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")

    if not instance_id or not api_token or not phone_number or not text:
        logger.warning("UltraMsg credentials missing or invalid chat text payload.")
        return {"success": False, "wamid": None, "error": "not_configured"}

    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"
    formatted_phone_ultramsg = normalize_phone_number(phone_number)
    if not formatted_phone_ultramsg:
        return {"success": False, "wamid": None, "error": "invalid_phone"}

    payload = {
        "token": api_token,
        "to": formatted_phone_ultramsg,
        "body": text
    }

    try:
        response = httpx.post(url, data=payload, timeout=10.0)
        response.raise_for_status()
        logger.info(f"Chat text sent via UltraMsg WhatsApp to {formatted_phone_ultramsg}")
        return {"success": True, "wamid": None}
    except Exception as e:
        logger.error(f"Failed to send UltraMsg WhatsApp chat text to {formatted_phone_ultramsg}: {e}")
        return {"success": False, "wamid": None, "error": str(e)}

def send_whatsapp_reaction(phone_number: str, message_wamid: str, emoji: str):
    """
    Sends an emoji reaction to a specific WhatsApp message via Meta Cloud API.
    To remove a reaction, emoji should be an empty string "".
    """
    access_token = os.getenv("WHATSAPP_ACCESS_TOKEN")
    phone_number_id = os.getenv("WHATSAPP_PHONE_NUMBER_ID", "1285477127985012")

    formatted_phone = normalize_phone_number(phone_number)
    if not formatted_phone or not message_wamid:
        return False

    if access_token and phone_number_id:
        url = f"https://graph.facebook.com/v21.0/{phone_number_id}/messages"
        headers = {
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json"
        }
        payload = {
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            "to": formatted_phone,
            "type": "reaction",
            "reaction": {
                "message_id": message_wamid,
                "emoji": emoji or ""
            }
        }
        try:
            res = httpx.post(url, json=payload, headers=headers, timeout=10.0)
            if res.status_code < 400:
                logger.info(f"Reaction '{emoji}' sent via Meta WhatsApp for {message_wamid}: {res.json()}")
                return True
            else:
                logger.error(f"Meta WhatsApp reaction error ({res.status_code}): {res.json()}")
                return False
        except Exception as e:
            logger.error(f"Failed to send Meta WhatsApp reaction: {e}")
            return False

    return False

def send_chat_attachment_whatsapp(phone_number: str, file_url: str, filename: str):
    """
    Sends chat attachments strictly via UltraMsg (Official Company WhatsApp Number).
    """
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")

    if not instance_id or not api_token or not phone_number or not file_url:
        return False

    formatted_phone_ultramsg = normalize_phone_number(phone_number)
    if not formatted_phone_ultramsg:
        return False
    url = f"https://api.ultramsg.com/{instance_id}/messages/document"
    payload = {
        "token": api_token,
        "to": formatted_phone_ultramsg,
        "document": file_url,
        "filename": filename
    }

    try:
        response = httpx.post(url, data=payload, timeout=15.0)
        response.raise_for_status()
        logger.info(f"Chat attachment sent via UltraMsg WhatsApp to {formatted_phone_ultramsg}")
        return True
    except Exception as e:
        logger.error(f"Failed to send UltraMsg WhatsApp chat attachment to {formatted_phone_ultramsg}: {e}")
        return False


def send_gps_site_presence_whatsapp(
    target_id: str,
    event_type: str,
    team_or_vehicle_name: str,
    client_name: str,
    site_address: str = "",
    arrived_at: str = "",
    departed_at: str = "",
    duration_minutes=None,
    client_phone: str = "",
    work_order_id: str = "",
    vehicle_id: str = "",
    estimated_finish_at: str = "",
    estimated_work_minutes=None,
    public_token: str = "",
    client_language: str = "fr",
    job_index=None,
    job_total=None,
    is_crane: bool = False,
    crane_visit_num: int = 1,
    next_client_name: str = "",
    next_client_city: str = "",
    next_public_token: str = "",
    next_client_language: str = "fr",
    est_surface_m2=None,
    est_thickness_cm=None,
    actual_surface_m2=None,
    sand_tons=None,
    real_km=None,
    est_km=None,
    return_km=None,
    team_color: str = "",
    next_est_km=None,
    next_drive_minutes=None,
    next_eta_hhmm: str = "",
    missing_real_data: bool = False,
    missing_site_photos: bool = False,
) -> bool:
    """
    Sends a compact Romanian WhatsApp notification to the internal group when a chape team
    or crane (Grue) arrives at ('at_site') or departs from ('departed') a today's work order by GPS.
    Uses compact short links (/g/, /w/, /t/) and includes:
      - Chape arrival: estimated m² + thickness, sand tons, real vs estimated km, arrival + estimated finish
      - Chape departure: actual m² (or estimated fallback), arrival -> departure + duration, next client short live link
      - Grue arrival: real km only (no surface/sand), arrival + estimated departure
      - Grue departure: arrival -> departure + duration
    """
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    if not instance_id or not api_token or not target_id:
        return False

    target_clean = str(target_id).strip()
    if "@g.us" in target_clean or "@c.us" in target_clean:
        formatted_target = target_clean
    else:
        formatted_target = normalize_phone_number(target_clean)
    if not formatted_target:
        return False

    def _hex_to_circle_emoji(hex_str: str) -> str:
        s = (hex_str or "").strip().lstrip("#")
        if len(s) == 3:
            s = "".join(ch * 2 for ch in s)
        if len(s) != 6:
            return "🟢"
        try:
            r, g, b = int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)
        except ValueError:
            return "🟢"
        palette = (
            ("🔴", (235, 45, 45)),
            ("🟠", (245, 130, 32)),
            ("🟡", (235, 210, 20)),
            ("🟢", (35, 200, 75)),
            ("🔵", (45, 125, 230)),
            ("🟣", (150, 50, 235)),
            ("🟤", (130, 88, 30)),
            ("⚫", (20, 20, 20)),
            ("⚪", (240, 240, 240)),
        )
        best_emoji, _ = min(
            palette,
            key=lambda item: (r - item[1][0]) ** 2 + (g - item[1][1]) ** 2 + (b - item[1][2]) ** 2,
        )
        return best_emoji

    team_dot = _hex_to_circle_emoji(team_color)

    def _fmt_num(val) -> str:
        try:
            f = float(val)
        except (ValueError, TypeError):
            return ""
        return f"{int(round(f))}" if abs(f - round(f)) < 0.05 else f"{f:.1f}"

    base_url = (os.getenv("FRONTEND_URL") or "https://davidechape.pontaj.app").strip().rstrip("/")
    vid_clean = (vehicle_id or "").strip()
    wo_clean = (work_order_id or "").strip()

    gps_link = f"{base_url}/g/{vid_clean[:8]}" if len(vid_clean) >= 8 else f"{base_url}/admin/tracking"
    links_parts = [f"🛰️ GPS : {gps_link}"]
    if len(wo_clean) >= 8:
        links_parts.append(f"📄 Deviz : {base_url}/w/{wo_clean[:8]}")
    elif wo_clean:
        links_parts.append(f"📄 Deviz : {base_url}/admin/work-orders/{wo_clean}")
    links_block = "\n\n" + "\n".join(links_parts)

    # Next client compact live tracking link — ONLY on chape departure when team has another job today
    next_client_block = ""
    clean_next_token = (next_public_token or "").strip()
    if event_type != "at_site" and not is_crane and clean_next_token:
        next_name_clean = (next_client_name or "Client").strip()
        next_city_clean = (next_client_city or "").strip()
        city_part = f" ({next_city_clean})" if next_city_clean else ""
        short_next_url = f"{base_url}/t/{clean_next_token[:10]}" if len(clean_next_token) >= 10 else f"{base_url}/track/{clean_next_token}"
        next_trip_parts = []
        if next_est_km is not None and float(next_est_km or 0) >= 0.5:
            next_trip_parts.append(f"*~{_fmt_num(next_est_km)} km*")
        if next_drive_minutes is not None and int(next_drive_minutes or 0) > 0:
            nm = int(next_drive_minutes)
            nh, nrem = nm // 60, nm % 60
            dur_txt = f"~{nh}h {nrem:02d}m" if nh > 0 else f"~{nrem} min"
            eta_part = f" (sosire *~{next_eta_hhmm}*)" if next_eta_hhmm else ""
            next_trip_parts.append(f"{dur_txt}{eta_part}")
        next_trip_line = f"\n🛣️ {' · '.join(next_trip_parts)}" if next_trip_parts else ""
        next_client_block = (
            f"\n\n⏭️ *Următorul client : {next_name_clean}*{city_part}"
            f"{next_trip_line}\n"
            f"📍 Live Client : {short_next_url}"
        )

    raw_team = (team_or_vehicle_name or "").strip()
    team_headline = raw_team if raw_team.lower().startswith("echip") else f"Echipa {raw_team}"
    visit_suffix = f" (cursa #{int(crane_visit_num)})" if (is_crane and crane_visit_num and int(crane_visit_num) >= 2) else ""
    seq_suffix = f" ({int(job_index)}/{int(job_total)})" if (not is_crane and job_index and job_total and int(job_total) >= 1) else ""

    clean_addr = re.sub(
        r"(?:,\s*|\s+)(?:belgique|belgia|belgi[eë]|belgium)\.?\s*$",
        "",
        (site_address or "").strip(),
        flags=re.IGNORECASE,
    ).strip(" ,·-")
    client_addr_line = f"🏢 *{client_name}* · {clean_addr}" if clean_addr else f"🏢 *{client_name}*"
    clean_phone = (client_phone or "").strip()
    phone_line = f"\n📞 {clean_phone}" if (clean_phone and not is_crane) else ""

    est_m2_str = _fmt_num(est_surface_m2) if (est_surface_m2 is not None and float(est_surface_m2 or 0) > 0) else ""
    est_th_str = _fmt_num(est_thickness_cm) if (est_thickness_cm is not None and float(est_thickness_cm or 0) > 0) else ""
    act_m2_str = _fmt_num(actual_surface_m2) if (actual_surface_m2 is not None and float(actual_surface_m2 or 0) > 0) else ""
    sand_str = _fmt_num(sand_tons) if (sand_tons is not None and float(sand_tons or 0) > 0) else ""
    real_km_val = float(real_km) if (real_km is not None and float(real_km or 0) >= 0.5) else None
    est_km_val = float(est_km) if (est_km is not None and float(est_km or 0) >= 0.5) else None
    ret_km_val = float(return_km) if (return_km is not None and float(return_km or 0) >= 0.5) else None

    if event_type == "at_site":
        # Compact time line: arrival + estimated finish/departure
        time_parts = []
        if arrived_at:
            time_parts.append(f"Sosire *{arrived_at}*")
        if estimated_finish_at:
            est_dur_str = ""
            if estimated_work_minutes and estimated_work_minutes > 0:
                eh = int(estimated_work_minutes) // 60
                em = int(estimated_work_minutes) % 60
                est_dur_str = f" (~{eh}h {em:02d}m)" if eh > 0 else f" (~{em} min)"
            est_label = "Plecare est." if is_crane else "Est. final"
            time_parts.append(f"{est_label} *~{estimated_finish_at}*{est_dur_str}")
        time_line = f"\n🕐 {' · '.join(time_parts)}" if time_parts else ""

        if is_crane:
            # Crane: NO surface/sand, ONLY real driven km
            km_line = f"\n🛣️ *{_fmt_num(real_km_val)} km* real" if real_km_val is not None else ""
            crane_prefix = f"{team_dot}🏗️" if team_color else "🏗️"
            body = (
                f"{crane_prefix} *{raw_team}{visit_suffix} a ajuns pe șantier*\n"
                f"{client_addr_line}"
                f"{km_line}"
                f"{time_line}"
                f"{links_block}"
            )
        else:
            # Chape: estimated surface + sand on 1 compact line, real vs estimated km on 1 line
            spec_parts = []
            if est_m2_str:
                th_part = f" ({est_th_str} cm)" if est_th_str else ""
                spec_parts.append(f"📐 *{est_m2_str} m²* est.{th_part}")
            if sand_str:
                spec_parts.append(f"⏳ *{sand_str} t* nisip")
            spec_line = f"\n{' · '.join(spec_parts)}" if spec_parts else ""

            km_line = ""
            ret_suffix = f" · + {_fmt_num(ret_km_val)} km retur la bază" if ret_km_val is not None else ""
            if real_km_val is not None and est_km_val is not None:
                km_line = f"\n🛣️ *{_fmt_num(real_km_val)} km* real (est. {_fmt_num(est_km_val)} km){ret_suffix}"
            elif real_km_val is not None:
                km_line = f"\n🛣️ *{_fmt_num(real_km_val)} km* real{ret_suffix}"
            elif est_km_val is not None:
                km_line = f"\n🛣️ *{_fmt_num(est_km_val)} km* est.{ret_suffix}"

            body = (
                f"{team_dot} *{team_headline} a ajuns pe șantier*{seq_suffix}\n"
                f"{client_addr_line}"
                f"{spec_line}"
                f"{km_line}"
                f"{time_line}"
                f"{phone_line}"
                f"{links_block}"
            )
    else:
        dur_str = ""
        if duration_minutes and duration_minutes > 0:
            hrs = int(duration_minutes) // 60
            mins = int(duration_minutes) % 60
            dur_str = f" ({hrs}h {mins:02d}m)" if hrs > 0 else f" ({mins} min)"
        if arrived_at and departed_at:
            time_line = f"\n🕐 *{arrived_at} → {departed_at}*{dur_str}"
        elif departed_at:
            time_line = f"\n🕐 Plecare *{departed_at}*{dur_str}"
        elif arrived_at:
            time_line = f"\n🕐 Sosire *{arrived_at}*{dur_str}"
        else:
            time_line = ""

        if is_crane:
            crane_dep_prefix = f"{team_dot}🏗️✅" if team_color else "🏗️✅"
            body = (
                f"{crane_dep_prefix} *{raw_team}{visit_suffix} a plecat de pe șantier*\n"
                f"{client_addr_line}"
                f"{time_line}"
                f"{links_block}"
            )
        else:
            # Chape departure: actual surface if entered by team lead, else estimated surface
            surf_line = ""
            if act_m2_str:
                est_ref = f" (est. {est_m2_str} m²)" if est_m2_str else ""
                surf_line = f"\n📐 *{act_m2_str} m² real*{est_ref}"
            elif est_m2_str:
                surf_line = f"\n📐 *{est_m2_str} m² est.*"

            missing_parts = []
            if missing_real_data:
                missing_parts.append("datele reale (m² / cm / nisip)")
            if missing_site_photos:
                missing_parts.append("pozele de pe șantier / display camion")
            missing_warning_line = (
                f"\n🔴 *ATENȚIE ȘEF ECHIPĂ: Nu ați introdus {' și '.join(missing_parts)}!*"
                if missing_parts
                else ""
            )

            dep_prefix = f"{team_dot}🔴" if missing_parts else (f"{team_dot}✅" if team_color else "✅")
            body = (
                f"{dep_prefix} *{team_headline} a plecat de pe șantier*{seq_suffix}\n"
                f"{client_addr_line}"
                f"{surf_line}"
                f"{time_line}"
                f"{missing_warning_line}"
                f"{phone_line}"
                f"{links_block}"
                f"{next_client_block}"
            )

    url = f"https://api.ultramsg.com/{instance_id}/messages/chat"
    try:
        response = httpx.post(
            url,
            data={"token": api_token, "to": formatted_target, "body": body},
            timeout=10.0,
        )
        response.raise_for_status()
        logger.info(f"GPS site presence ({event_type}) WhatsApp sent to {formatted_target} for {client_name}")
        return True
    except Exception as e:
        logger.error(f"Failed to send GPS site presence WhatsApp to {formatted_target}: {e}")
        return False


def send_admin_reply_log_whatsapp(
    client_name: str,
    admin_name: str,
    sent_text: str,
    quote_number: str = None,
    wo_id: str = None,
    translated_ro: str = None,
    whatsapp_sent: bool = False,
    email_sent: bool = False,
    target_id: str = None,
):
    """Mirrors an outgoing admin reply to the dedicated 'Chat - Davide Chape' WhatsApp group so the whole team sees the client was answered."""
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    grp_id = (target_id or os.getenv("WHATSAPP_CHAT_GROUP_ID", "120363433622725886@g.us") or "").strip()
    if not instance_id or not api_token or not grp_id or not (sent_text or "").strip():
        return False

    q_str = f" · {quote_number}" if quote_number else ""
    ch_parts = []
    if whatsapp_sent:
        ch_parts.append("WhatsApp ✅")
    if email_sent:
        ch_parts.append("Email ✅")
    ch_line = f"📲 {' · '.join(ch_parts)}" if ch_parts else "💬 Doar în Chat App"

    lines = [
        f"✅ *Răspuns trimis de {admin_name or 'Admin'}* → *{client_name or 'Client'}*{q_str}",
        ch_line,
        "",
        f'"{sent_text.strip()}"',
    ]
    if translated_ro and translated_ro.strip() and translated_ro.strip().lower() != sent_text.strip().lower():
        lines.append(f"🇷🇴 _{translated_ro.strip()}_")

    admin_app_url = _build_admin_short_wo_url(wo_id)
    if admin_app_url:
        lines.append("")
        lines.append(f"📄 {admin_app_url}")

    try:
        resp = httpx.post(
            f"https://api.ultramsg.com/{instance_id}/messages/chat",
            data={"token": api_token, "to": grp_id, "body": "\n".join(lines)},
            timeout=10.0,
        )
        resp.raise_for_status()
        logger.info(f"Admin reply mirror sent to Chat WhatsApp group {grp_id} for {client_name}")
        return True
    except Exception as e:
        logger.warning(f"Failed sending admin reply mirror to Chat WhatsApp group {grp_id}: {e}")
        return False


def send_custom_text_whatsapp(phone_number: str, text: str) -> bool:
    """Sends a custom direct WhatsApp message (e.g. holiday greeting or client outreach) via UltraMsg."""
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    formatted_phone = normalize_phone_number(phone_number)
    if not instance_id or not api_token or not formatted_phone or not (text or "").strip():
        return False
    try:
        resp = httpx.post(
            f"https://api.ultramsg.com/{instance_id}/messages/chat",
            data={"token": api_token, "to": formatted_phone, "body": str(text).strip()},
            timeout=12.0,
        )
        resp.raise_for_status()
        logger.info(f"Custom WhatsApp message sent to {formatted_phone}")
        return True
    except Exception as e:
        logger.error(f"Failed sending custom WhatsApp message to {formatted_phone}: {e}")
        return False


def send_chat_image_whatsapp(phone_number: str, image_url: str, caption: str = "") -> bool:
    """Sends an image with caption to a client phone via UltraMsg (falls back to text if no image URL)."""
    if not (image_url or "").strip():
        return send_custom_text_whatsapp(phone_number, caption)
    instance_id = os.getenv("ULTRAMSG_INSTANCE_ID")
    api_token = os.getenv("ULTRAMSG_API_TOKEN")
    formatted_phone = normalize_phone_number(phone_number)
    if not instance_id or not api_token or not formatted_phone:
        return False
    try:
        resp = httpx.post(
            f"https://api.ultramsg.com/{instance_id}/messages/image",
            data={
                "token": api_token,
                "to": formatted_phone,
                "image": str(image_url).strip(),
                "caption": str(caption or "").strip(),
            },
            timeout=18.0,
        )
        resp.raise_for_status()
        logger.info(f"Custom WhatsApp image sent to {formatted_phone}")
        return True
    except Exception as e:
        logger.error(f"Failed sending custom WhatsApp image to {formatted_phone}: {e}")
        return False
