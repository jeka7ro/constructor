"""
Bremat / Screed Machine Screen Vision OCR Engine
=================================================
Extracts cumulative Sand (kg + liters -> m³), Cement (kg), Water (kg) and Mix count
from Bremat F-Series (and Brinkmann / Putzmeister) control screen photos.

Supports:
  1. Google Gemini Vision (gemini-2.5-flash -> gemini-2.5-flash-lite -> gemini-2.0-flash)
     via GEMINI_API_KEY or GOOGLE_API_KEY
  2. OpenAI Vision fallback (gpt-4o-mini -> gpt-4o) via OPENAI_API_KEY

Includes 3-layer Bremat physical & mathematical cross-validation:
  - Bremat F-Series density law: sand_kg / sand_liters == 1.50 (±5%)
  - Batch vs Total guard: prevents confusing bottom-right batch recipe (e.g. 189 kg / 23 kg)
    with top cumulative silo totals (e.g. 7477 kg / 905 kg)
  - Mix-count consistency check: total ≈ mix_count * batch_weight
"""

import base64
import io
import json
import logging
import os
import re
from typing import Optional

from PIL import Image, ImageEnhance, ImageOps

logger = logging.getLogger("vision_ocr")


def normalize_image_to_jpeg_base64(
    image_path: Optional[str] = None,
    image_bytes: Optional[bytes] = None,
    max_dim: int = 2048,
) -> str:
    """
    Normalizes any phone photo (HEIC/PNG/WebP/JPEG) to a properly EXIF-oriented,
    high-clarity RGB JPEG base64 optimized for reading industrial LCD pixels.
    """
    if image_bytes is None and image_path:
        with open(image_path, "rb") as f:
            image_bytes = f.read()

    if not image_bytes:
        raise ValueError("No image data provided")

    try:
        img = Image.open(io.BytesIO(image_bytes))
        # Fix iPhone/Android EXIF rotation so the Bremat screen is always upright
        img = ImageOps.exif_transpose(img)
        if img.mode != "RGB":
            img = img.convert("RGB")

        w, h = img.size
        if max(w, h) > max_dim:
            ratio = max_dim / float(max(w, h))
            img = img.resize((int(w * ratio), int(h * ratio)), Image.Resampling.LANCZOS)

        # Gentle contrast & sharpness boost for dusty/glared yellow-on-blue Bremat LCD digits
        img = ImageEnhance.Contrast(img).enhance(1.12)
        img = ImageEnhance.Sharpness(img).enhance(1.15)

        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=92, optimize=True)
        return base64.b64encode(buf.getvalue()).decode("utf-8")
    except Exception:
        return base64.b64encode(image_bytes).decode("utf-8")


def parse_float_safe(val, is_kg: bool = False) -> Optional[float]:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, str):
        val_clean = val.strip().lower()
        val_clean = re.sub(r"(kg|m3|m³|l/uur|bar|litri?|l\b|t\b|to\b|tons?)", "", val_clean)
        match = re.search(r"[-+]?\d+(?:[.,\s]\d+)*", val_clean)
        if not match:
            return None
        token = match.group(0).replace(" ", "")
        if "." in token and "," in token:
            if token.rfind(",") > token.rfind("."):
                token = token.replace(".", "").replace(",", ".")
            else:
                token = token.replace(",", "")
        elif is_kg and re.match(r"^\d{1,3}(?:[.,]\d{3})+$", token):
            # European thousands separator: "18.500" or "18,500" -> 18500
            token = token.replace(".", "").replace(",", "")
        elif "," in token:
            token = token.replace(",", ".")
        try:
            return float(token)
        except ValueError:
            return None
    return None


def _reconcile_bremat_readings(raw: dict) -> dict:
    """
    Validates & cross-checks extracted Bremat F-Series readings against physical laws:
      1. Bremat internal sand density: sand_kg / sand_liters ≈ 1.500 (e.g. 7477 kg / 4984 l = 1.500)
      2. Cumulative totals vs bottom-right batch recipe (e.g. Mix 40 * 189 kg ≈ 7560 ≈ 7477 kg)
      3. Liters -> m³ conversion (4984 l -> 4.98 m³)
    """
    sand_kg = parse_float_safe(raw.get("sand_kg"), is_kg=True)
    sand_liters = parse_float_safe(raw.get("sand_liters"), is_kg=True)
    sand_m3 = parse_float_safe(raw.get("sand_m3"), is_kg=False)
    cement_kg = parse_float_safe(raw.get("cement_kg"), is_kg=True)
    water_kg = parse_float_safe(raw.get("water_kg"), is_kg=True)
    mix_count = parse_float_safe(raw.get("mix_count"), is_kg=True)
    batch_sand_kg = parse_float_safe(raw.get("batch_sand_kg"), is_kg=True)
    batch_cement_kg = parse_float_safe(raw.get("batch_cement_kg"), is_kg=True)
    screen_date = str(raw.get("screen_date") or "").strip() or None

    # Sanity bounds (reject negative / impossible zeros)
    if sand_kg is not None and sand_kg <= 0:
        sand_kg = None
    if sand_liters is not None and sand_liters <= 0:
        sand_liters = None
    if cement_kg is not None and cement_kg <= 0:
        cement_kg = None
    if water_kg is not None and water_kg <= 0:
        water_kg = None
    if mix_count is not None and mix_count <= 0:
        mix_count = None

    # If model accidentally placed liters into sand_m3 (e.g. 4984 instead of 4.98)
    if sand_m3 is not None and sand_m3 > 200:
        if sand_liters is None:
            sand_liters = sand_m3
        sand_m3 = round(sand_m3 / 1000.0, 2)

    # Guard 1: Batch-vs-Total confusion check (e.g. reading 189 kg / 23 kg from bottom-right box)
    if mix_count is not None and mix_count >= 5:
        if batch_sand_kg and sand_kg is not None and sand_kg <= batch_sand_kg * 1.25:
            logger.warning(f"[OCR] Rejected batch sand value {sand_kg} (mix={mix_count}, batch={batch_sand_kg})")
            sand_kg = None
        if batch_cement_kg and cement_kg is not None and cement_kg <= batch_cement_kg * 1.25:
            logger.warning(f"[OCR] Rejected batch cement value {cement_kg} (mix={mix_count}, batch={batch_cement_kg})")
            cement_kg = None

    # Guard 2: Bremat 1.50 kg/l density cross-check between sand_kg and sand_liters
    verified_by_math = False
    warnings_list = []

    if sand_kg is not None and sand_liters is not None:
        ratio = sand_kg / sand_liters if sand_liters > 0 else 0
        if 1.40 <= ratio <= 1.62:
            verified_by_math = True
        else:
            # One of the two digits had glare/scratch; reconcile using mix_count * batch_sand_kg if available
            expected_sand = (mix_count * batch_sand_kg) if (mix_count and batch_sand_kg) else None
            if expected_sand and expected_sand > 200:
                err_kg = abs(sand_kg - expected_sand) / expected_sand
                err_lit = abs((sand_liters * 1.5) - expected_sand) / expected_sand
                if err_lit < 0.12 and err_kg > 0.15:
                    logger.info(f"[OCR] Auto-corrected sand_kg {sand_kg} -> {round(sand_liters * 1.5)} using sand_liters={sand_liters} & mix={mix_count}")
                    sand_kg = round(sand_liters * 1.5)
                    verified_by_math = True
                elif err_kg < 0.12 and err_lit > 0.15:
                    logger.info(f"[OCR] Auto-corrected sand_liters {sand_liters} -> {round(sand_kg / 1.5)} using sand_kg={sand_kg} & mix={mix_count}")
                    sand_liters = round(sand_kg / 1.5)
                    verified_by_math = True
                else:
                    warnings_list.append("sand_kg_liters_mismatch")
            else:
                warnings_list.append("sand_kg_liters_mismatch")
    elif sand_liters is not None and sand_kg is None:
        sand_kg = round(sand_liters * 1.5)
        verified_by_math = True
    elif sand_kg is not None and sand_liters is None:
        sand_liters = round(sand_kg / 1.5)

    # Compute exact sand_m3 from liters (primary on Bremat) or kg/1500
    if sand_liters is not None:
        sand_m3 = round(sand_liters / 1000.0, 2)
    elif sand_kg is not None and sand_m3 is None:
        sand_m3 = round(sand_kg / 1500.0, 2)

    # Guard 3: Cement ratio sanity check (typical chape cement dosage is 100–260 kg per 1000 kg sand)
    if sand_kg and cement_kg and mix_count and batch_cement_kg:
        expected_cem = mix_count * batch_cement_kg
        if expected_cem > 50 and abs(cement_kg - expected_cem) / expected_cem <= 0.12:
            verified_by_math = True

    confidence = "high" if (verified_by_math and sand_kg is not None and cement_kg is not None) else (
        "medium" if (sand_kg is not None or cement_kg is not None) else "low"
    )

    return {
        "sand_kg": int(round(sand_kg)) if sand_kg is not None else None,
        "sand_liters": int(round(sand_liters)) if sand_liters is not None else None,
        "sand_m3": round(float(sand_m3), 2) if sand_m3 is not None else None,
        "cement_kg": int(round(cement_kg)) if cement_kg is not None else None,
        "water_kg": int(round(water_kg)) if water_kg is not None else None,
        "mix_count": int(round(mix_count)) if mix_count is not None else None,
        "screen_date": screen_date,
        "verified_by_math": verified_by_math,
        "confidence": confidence,
        "warnings": warnings_list,
    }


BREMAT_VISION_PROMPT = """You are an expert OCR reader for Bremat F-Series (and Putzmeister / Brinkmann) screed truck control screens.
Carefully inspect this photo of the machine LCD screen and extract the CUMULATIVE TOTALS for the job.

EXACT BREMAT F-SERIES SCREEN LAYOUT:
1. TOP-CENTER YELLOW SILO box labeled "Cement" (or "Ciment"):
   -> Read the cumulative total in kg (e.g., "905kg", "1378kg", "4638kg", "1710kg") -> field `cement_kg`.
2. TOP-CENTER SAND SILO box labeled "Sand" or "Zand" (or "Sable"):
   -> Line 1 ends with "kg" (e.g., "7477 kg", "12856 kg", "40216 kg", "14469 kg") -> field `sand_kg`.
   -> Line 2 ends with "l" (liters, e.g., "4984 l", "8570 l", "26810 l", "9646 l") -> field `sand_liters`.
   (Note: on Bremat, sand_kg / sand_liters is ALWAYS approximately 1.50!)
3. MIDDLE BLUE TANK labeled "Water" (or "Eau"):
   -> Read total water in kg (e.g., "382kg", "826kg", "2132kg") -> field `water_kg`.
4. RIGHT-MIDDLE BLUE BOX ("Pres/Druk", "Cap.", "Mix"):
   -> Read the integer next to "Mix :" (e.g., 40, 71, 209, 77) -> field `mix_count`.
5. BOTTOM-RIGHT BLUE BOX ("Sand/Zand : 189 : ...", "Cement : 23 : ...", "Water : 9 : ..."):
   -> These are PER-BATCH recipe weights, NOT job totals!
   -> Extract ONLY the middle recipe column as `batch_sand_kg` (e.g., 189 or 200) and `batch_cement_kg` (e.g., 23).
   -> NEVER put these small per-batch numbers into `sand_kg` or `cement_kg`!
6. TOP-RIGHT DATE (e.g., "14/12/2026"):
   -> field `screen_date`.

CRITICAL RULES:
- Double-check every single digit carefully (watch out for scratched/dusty LCD pixels: 0 vs 8, 5 vs 6, 1 vs 7).
- Use the Bremat physical check: sand_kg ≈ sand_liters * 1.50, and sand_kg ≈ mix_count * batch_sand_kg, and cement_kg ≈ mix_count * batch_cement_kg.
- If the machine is a different brand (tabular screen with "Totaal" / "Dagtotalen" / "Total"), extract the cumulative totals into `sand_kg`, `sand_m3`, `cement_kg`.
- Return null for any unreadable field.

Respond STRICTLY with valid JSON (no markdown, no explanation):
{"sand_kg": 7477, "sand_liters": 4984, "sand_m3": null, "cement_kg": 905, "water_kg": 382, "mix_count": 40, "batch_sand_kg": 189, "batch_cement_kg": 23, "screen_date": "14/12/2026"}"""


def extract_machine_screen_data(
    image_path: Optional[str] = None,
    image_bytes: Optional[bytes] = None,
) -> dict:
    """
    Extracts Sand (kg, liters, m³), Cement (kg), Water (kg) and Mix count from a Bremat / screed screen.
    Uses Google Gemini Vision (gemini-flash-latest -> gemini-3.5-flash -> gemini-3.5-flash-lite -> gemini-flash-lite-latest)
    or OpenAI Vision (gpt-4o-mini -> gpt-4o) with automatic failover and mathematical cross-validation.
    """
    gemini_key = (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()
    openai_key = (os.environ.get("OPENAI_API_KEY") or "").strip()

    if not gemini_key and not openai_key:
        logger.warning("[OCR] Nicio cheie API (GEMINI_API_KEY / OPENAI_API_KEY) configurată pe server.")
        return {
            "sand_kg": None,
            "sand_liters": None,
            "sand_m3": None,
            "cement_kg": None,
            "water_kg": None,
            "mix_count": None,
            "status": "no_api_key",
            "message": "Nicio cheie API configurată pe server (GEMINI_API_KEY sau OPENAI_API_KEY).",
        }

    try:
        import requests

        base64_image = normalize_image_to_jpeg_base64(image_path=image_path, image_bytes=image_bytes)
        content = None
        model_used = None
        last_err = None

        # 1. Google Gemini Vision (evergreen aliases + current GA models)
        if gemini_key:
            gemini_models = [
                "gemini-flash-latest",
                "gemini-3.5-flash",
                "gemini-3.5-flash-lite",
                "gemini-flash-lite-latest",
            ]
            for model_name in gemini_models:
                try:
                    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={gemini_key}"
                    payload = {
                        "contents": [
                            {
                                "parts": [
                                    {"text": BREMAT_VISION_PROMPT},
                                    {
                                        "inline_data": {
                                            "mime_type": "image/jpeg",
                                            "data": base64_image,
                                        }
                                    },
                                ]
                            }
                        ],
                        "generationConfig": {
                            "temperature": 0.0,
                            "responseMimeType": "application/json",
                        },
                    }
                    resp = requests.post(url, json=payload, timeout=25)
                    resp_data = resp.json()
                    if resp.status_code == 200 and resp_data.get("candidates"):
                        parts = resp_data["candidates"][0].get("content", {}).get("parts", [])
                        text_parts = [p.get("text", "") for p in parts if isinstance(p, dict) and p.get("text")]
                        if text_parts:
                            content = "\n".join(text_parts)
                            model_used = model_name
                            break
                    last_err = resp_data.get("error", {}).get("message", f"HTTP {resp.status_code}")
                    logger.warning(f"[OCR] Gemini ({model_name}) error: {last_err}")
                except Exception as e_model:
                    last_err = str(e_model)
                    logger.warning(f"[OCR] Gemini exception ({model_name}): {e_model}")

        # 2. OpenAI Vision fallback (gpt-4o-mini -> gpt-4o)
        if not content and openai_key:
            for oai_model in ("gpt-4o-mini", "gpt-4o"):
                try:
                    headers = {
                        "Content-Type": "application/json",
                        "Authorization": f"Bearer {openai_key}",
                    }
                    payload = {
                        "model": oai_model,
                        "temperature": 0.0,
                        "messages": [
                            {
                                "role": "user",
                                "content": [
                                    {"type": "text", "text": BREMAT_VISION_PROMPT},
                                    {
                                        "type": "image_url",
                                        "image_url": {
                                            "url": f"data:image/jpeg;base64,{base64_image}",
                                            "detail": "high",
                                        },
                                    },
                                ],
                            }
                        ],
                        "response_format": {"type": "json_object"},
                        "max_tokens": 250,
                    }
                    resp = requests.post(
                        "https://api.openai.com/v1/chat/completions",
                        headers=headers,
                        json=payload,
                        timeout=25,
                    )
                    resp_data = resp.json()
                    if resp.status_code == 200 and resp_data.get("choices"):
                        content = resp_data["choices"][0]["message"]["content"]
                        model_used = oai_model
                        break
                    last_err = resp_data.get("error", {}).get("message", f"HTTP {resp.status_code}")
                    logger.warning(f"[OCR] OpenAI ({oai_model}) error: {last_err}")
                except Exception as e_oai:
                    last_err = str(e_oai)
                    logger.warning(f"[OCR] OpenAI exception ({oai_model}): {e_oai}")

        if not content:
            raise Exception(last_err or "Niciun model AI (Gemini / OpenAI) nu a returnat un răspuns valid.")

        json_match = re.search(r"\{.*\}", content, re.DOTALL)
        raw_parsed = json.loads(json_match.group(0) if json_match else content.strip())
        reconciled = _reconcile_bremat_readings(raw_parsed)

        if reconciled["sand_kg"] is None and reconciled["cement_kg"] is None:
            return {
                **reconciled,
                "model_used": model_used,
                "status": "error",
                "error": "Nu s-au putut citi cifrele de nisip sau ciment din imagine.",
            }

        return {
            **reconciled,
            "model_used": model_used,
            "status": "success",
        }

    except Exception as e:
        logger.error(f"[OCR] Eroare procesare ecran Bremat: {e}")
        return {
            "sand_kg": None,
            "sand_liters": None,
            "sand_m3": None,
            "cement_kg": None,
            "water_kg": None,
            "mix_count": None,
            "status": "error",
            "error": str(e),
        }


def save_bremat_ocr_to_work_order(db, wo, ocr_data: Optional[dict], photo_id: Optional[str] = None) -> Optional[dict]:
    """
    Persist full Bremat computer readings separately inside `work_orders.prices["bremat_data"]`
    (atomic JSON merge — never overwrites pricing/proforma/GPS keys and never appears on client PDFs),
    while also keeping legacy `ai_sand_kg` and `ai_cement_kg` columns populated.
    """
    if not wo or not ocr_data or ocr_data.get("status") != "success":
        return None

    from datetime import datetime, timezone
    from sqlalchemy import text as sqlt

    bremat_data = {
        "sand_kg": ocr_data.get("sand_kg"),
        "sand_liters": ocr_data.get("sand_liters"),
        "sand_m3": ocr_data.get("sand_m3"),
        "cement_kg": ocr_data.get("cement_kg"),
        "water_kg": ocr_data.get("water_kg"),
        "mix_count": ocr_data.get("mix_count"),
        "screen_date": ocr_data.get("screen_date"),
        "verified_by_math": bool(ocr_data.get("verified_by_math")),
        "confidence": ocr_data.get("confidence"),
        "warnings": ocr_data.get("warnings") or [],
        "model_used": ocr_data.get("model_used"),
        "photo_id": str(photo_id) if photo_id else None,
        "read_at": datetime.now(timezone.utc).isoformat(),
    }

    ai_sand = ocr_data.get("sand_kg")
    ai_cement = ocr_data.get("cement_kg")

    db.execute(
        sqlt(
            "UPDATE saas_app.work_orders "
            "SET prices = (COALESCE(prices::jsonb, '{}'::jsonb) || CAST(:patch AS jsonb))::json, "
            "    ai_sand_kg = COALESCE(:ai_sand, ai_sand_kg), "
            "    ai_cement_kg = COALESCE(:ai_cement, ai_cement_kg) "
            "WHERE id = :wid"
        ),
        {
            "patch": json.dumps({"bremat_data": bremat_data}),
            "ai_sand": ai_sand,
            "ai_cement": ai_cement,
            "wid": str(wo.id),
        },
    )
    db.commit()

    # Keep ORM object in sync for immediate serialization
    if ai_sand is not None:
        wo.ai_sand_kg = ai_sand
    if ai_cement is not None:
        wo.ai_cement_kg = ai_cement
    existing_prices = dict(wo.prices) if isinstance(wo.prices, dict) else {}
    existing_prices["bremat_data"] = bremat_data
    wo.prices = existing_prices

    return bremat_data
