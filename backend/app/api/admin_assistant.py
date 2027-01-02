"""
Dedicated ChatGPT-style Multi-Conversation Admin AI Assistant API (`/api/admin/assistant`).

Features:
  - Multiple persistent conversations (`saas_app.admin_assistant_threads`) per admin:
    create new, switch between past conversations, auto-title from first message/voice transcript,
    rename, and delete individual threads.
  - Per-thread isolated AI memory & quote drafts (`web:{org_id}:{admin_id}:{thread_id}`).
  - Reuses 100% of the shared Frontier Pro AI brain (`voice_quote_service.py` + `voice_assistant_skills.py`).
  - Returns structured Lucide-icon action chips (open quote, Direct Planning, Teams, WA+Email, route apply).
"""
from __future__ import annotations

import base64
import io
import json
import logging
import os
import re
import struct
import uuid
import wave
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel
from sqlalchemy import text as sqlt
from sqlalchemy.orm import Session

from app.api.admin_auth import get_current_admin
from app.database import get_db

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/admin/assistant", tags=["Admin AI Assistant"])


class ThreadCreatePayload(BaseModel):
    title: Optional[str] = None


class ThreadRenamePayload(BaseModel):
    title: str


class TTSRequestPayload(BaseModel):
    text: str
    lang: Optional[str] = "ro"


class AdminPreferencesPayload(BaseModel):
    ui_language: Optional[str] = None
    assistant_auto_speak: Optional[bool] = None


_VALID_UI_LANGS = {"ro", "fr", "nl", "en", "de"}


_RO_MONTHS_SPOKEN = {
    1: "ianuarie", 2: "februarie", 3: "martie", 4: "aprilie",
    5: "mai", 6: "iunie", 7: "iulie", 8: "august",
    9: "septembrie", 10: "octombrie", 11: "noiembrie", 12: "decembrie",
}


def _expand_ro_date(m: re.Match) -> str:
    try:
        dd = int(m.group(1))
        mm = int(m.group(2))
        yyyy = m.group(3)
        m_name = _RO_MONTHS_SPOKEN.get(mm)
        if m_name and 1 <= dd <= 31:
            return f"{dd} {m_name} {yyyy}" if yyyy else f"{dd} {m_name}"
    except Exception:
        pass
    return m.group(0)


def clean_text_for_speech(text: str, lang: str = "ro") -> str:
    """Converts WhatsApp/Web assistant text into crisp, natural spoken prose (zero URLs, zero raw markdown/emojis)."""
    if not text:
        return ""
    s = str(text)
    # Remove full URLs so TTS never reads "https://..."
    s = re.sub(r"https?://\S+", "", s)
    # Remove markdown formatting
    s = s.replace("*", "").replace("_", " ").replace("`", "")
    # Remove emojis & symbol blocks while keeping Latin/Romanian/French/Dutch diacritics, degree sign, and punctuation
    s = re.sub(r"[^\w\s.,:;!?%€$°+\-/()'’ăâîșşțţĂÂÎȘŞȚŢéèêëàâäçîïôöùûüœæÉÈÊËÀÂÄÇÎÏÔÖÙÛÜŒÆ]", " ", s)
    # Friendly expansion of quote codes & units
    is_fr = str(lang or "").lower().startswith("fr")
    is_nl = str(lang or "").lower().startswith("nl")
    if is_fr:
        s = re.sub(r"\bDEV\d{4}-0*(\d+)\b", r"devis numéro \1", s, flags=re.IGNORECASE)
        s = re.sub(r"(-?\d+(?:[.,]\d+)?)\s*°\s*C?\b", r"\1 degrés", s, flags=re.IGNORECASE)
        s = re.sub(r"\bm²|\bm2\b", " mètres carrés", s, flags=re.IGNORECASE)
        s = re.sub(r"€\s*HT\b", " euros hors TVA", s, flags=re.IGNORECASE)
        s = re.sub(r"€\s*TTC\b", " euros TTC", s, flags=re.IGNORECASE)
        s = s.replace("€", " euros")
        s = re.sub(r"\b(\d+(?:[.,]\d+)?)\s*km\b", r"\1 kilomètres", s, flags=re.IGNORECASE)
        s = re.sub(r"\b(\d+(?:[.,]\d+)?)\s*cm\b", r"\1 centimètres", s, flags=re.IGNORECASE)
        s = re.sub(r"\b(\d+(?:[.,]\d+)?)\s*T\b", r"\1 tonnes", s)
        s = re.sub(r"(?<![\d.])(\d+)[.,](\d+)(?![\d.])", r"\1 virgule \2", s)
    elif is_nl:
        s = re.sub(r"\b(\d+(?:[.,]\d+)?)\s*km\b", r"\1 kilometer", s, flags=re.IGNORECASE)
    else:
        s = re.sub(r"\bDEV\d{4}-0*(\d+)\b", r"devizul \1", s, flags=re.IGNORECASE)
        # Expand DD.MM.YYYY dates before decimal conversion so 01.01.2027 -> "1 ianuarie 2027"
        s = re.sub(r"\b(0?[1-9]|[12]\d|3[01])\.(0?[1-9]|1[0-2])\.(20\d{2})\b", _expand_ro_date, s)
        # Expand times like (07:00) -> "ora 7", (07:30) -> "ora 7 și 30"
        s = re.sub(r"\b0?(\d{1,2}):00\b", r"ora \1", s)
        s = re.sub(r"\b0?(\d{1,2}):([1-5]\d)\b", r"ora \1 și \2", s)
        # Expand Romanian address abbreviations: str. -> strada, ap.3 -> apartamentul 3, etc.
        s = re.sub(r"\bstr\.\s*", "strada ", s, flags=re.IGNORECASE)
        s = re.sub(r"\bap\.\s*", "apartamentul ", s, flags=re.IGNORECASE)
        s = re.sub(r"\bnr\.\s*", "numărul ", s, flags=re.IGNORECASE)
        s = re.sub(r"\bbl\.\s*", "blocul ", s, flags=re.IGNORECASE)
        s = re.sub(r"\bsc\.\s*", "scara ", s, flags=re.IGNORECASE)
        s = re.sub(r"\bet\.\s*", "etajul ", s, flags=re.IGNORECASE)
        s = re.sub(r"\b(?:bd|b-dul)\.\s*", "bulevardul ", s, flags=re.IGNORECASE)
        s = re.sub(r"\b[sșş]os\.\s*", "șoseaua ", s, flags=re.IGNORECASE)
        # Expand units before converting decimals so 36.8 T -> 36 virgulă 8 tone
        s = re.sub(r"(-?\d+(?:[.,]\d+)?)\s*°\s*C?\b", r"\1 grade", s, flags=re.IGNORECASE)
        s = re.sub(r"\bm²|\bm2\b", " metri pătrați", s, flags=re.IGNORECASE)
        s = re.sub(r"€\s*HT\b", " euro fără TVA", s, flags=re.IGNORECASE)
        s = re.sub(r"€\s*TTC\b", " euro cu TVA", s, flags=re.IGNORECASE)
        s = s.replace("€", " euro")
        s = re.sub(r"\b(\d+(?:[.,]\d+)?)\s*km\b", r"\1 kilometri", s, flags=re.IGNORECASE)
        s = re.sub(r"\b(\d+(?:[.,]\d+)?)\s*cm\b", r"\1 centimetri", s, flags=re.IGNORECASE)
        s = re.sub(r"\b(\d+(?:[.,]\d+)?)\s*T\b", r"\1 tone", s)
        # Spoken decimals: 36.8 or 36,8 -> "36 virgulă 8" (never two separate numbers!)
        s = re.sub(r"(?<![\d.])(\d+)[.,](\d+)(?![\d.])", r"\1 virgulă \2", s)
        s = re.sub(r"\bvocal/text\b", "vocal sau text", s, flags=re.IGNORECASE)
        # Natural Romanian pronunciation for French construction terms when read by ro-RO voice
        s = re.sub(r"\bChape\b", "șapă", s, flags=re.IGNORECASE)
        s = re.sub(r"\bIsolation\s+PUR\b", "izolație PUR", s, flags=re.IGNORECASE)
        s = re.sub(r"\bIsolation\s+EPS\b", "izolație EPS", s, flags=re.IGNORECASE)
    # Collapse whitespace & newlines into natural sentence pauses
    lines = [re.sub(r"\s+", " ", ln).strip(" -·•|") for ln in s.splitlines()]
    lines = [ln for ln in lines if ln]
    spoken = ". ".join(lines)
    spoken = re.sub(r"\.\s*\.", ".", spoken)
    spoken = re.sub(r"\s+", " ", spoken).strip()
    if len(spoken) > 650:
        cut = spoken[:650].rsplit(".", 1)[0]
        spoken = (cut + ".") if len(cut) > 120 else (spoken[:650].rstrip() + ".")
    return spoken


_BE_FR_STREET_RE = re.compile(
    r"\b(?:Rue|Chauss[eé]e|Avenue|Boulevard|Place|Chemin|All[eé]e|Dr[eè]ve|Clos|Square|Sentier|Route|Voie|Impasse|Quai|Grand-Place|Domaine|Parvis|Esplanade)\b",
    re.IGNORECASE,
)
_BE_NL_STREET_RE = re.compile(
    r"\b[A-Za-zÀ-ÿ0-9\-']+(?:straat|steenweg|laan|plein|dreef|weg|baan|lei|kaai|berg|veld|heide|hof|dam|gracht|markt|hoek|kouter|bos|broek|kapel|molen|kerk|schuur|dries|akker|beemd|meers|sluis|brug|poort|vest|singel)\b",
    re.IGNORECASE,
)
_BE_NL_CITIES_RE = re.compile(
    r"\b(?:Pajottegem|Gooik|Ternat|Dilbeek|Affligem|Lennik|Asse|Halle|Zaventem|Leuven|Gent|Antwerpen|Brugge|Mechelen|Hasselt|Kortrijk|Oostende|Roeselare|Sint-Niklaas|Genk|Vilvoorde|Grimbergen|Meise|Wemmel|Zemst|Overijse|Tervuren|Hoeilaart|Beersel|Sint-Pieters-Leeuw|Liedekerke|Roosdaal|Geraardsbergen|Ninove|Aalst|Zottegem|Wetteren|Dendermonde|Lokeren|Ronse|Oudenaarde|Galmaarden|Herne|Bever|Merchtem|Opwijk|Londerzeel|Kapelle-op-den-Bos|Steenokkerzeel|Kampenhout|Kortenberg|Herent|Tienen|Diest|Aarschot|Nijvel)\b",
    re.IGNORECASE,
)
_BE_FR_CITIES_RE = re.compile(
    r"\b(?:Bruxelles|Chi[eè]vres|Le\s+R[oœ]e?ulx|Ottignies-Louvain-la-Neuve|Louvain-la-Neuve|Ottignies|Nivelles|Wavre|Waterloo|Mons|Charleroi|Li[eè]ge|Namur|Tournai|Ath|Enghien|Soignies|Tubize|Braine-l['’]Alleud|Braine-le-Comte|La\s+Louvi[eè]re|Binche|Mouscron|Arlon|Verviers|Seraing|Huy|Dinant|Gembloux|Jodoigne|Perwez|Rixensart|Lasne|Genappe|Uccle|Ixelles|Etterbeek|Schaerbeek|Anderlecht|Molenbeek|Woluwe(?:-[A-Za-z]+)?|Auderghem|Forest|Saint-Gilles|Jette|Evere|Laeken|Ganshoren|Berchem-Sainte-Agathe|Koekelberg|Watermael-Boitsfort)\b",
    re.IGNORECASE,
)
# Matches explicit Belgian addresses either tagged with 📍 or inline street+number+postal/city
_BE_INLINE_ADDRESS_RE = re.compile(
    r"(?:"
    r"📍\s*\*([^*\n]{4,120})\*"
    r"|"
    r"📍\s*([^\n()📍]{4,120}?)(?=\s*(?:\(|\n|📍|\.\s+(?:\d|[A-ZĂÂÎȘȚ])|\s+[—–]\s+|$))"
    r"|"
    r"\b((?:Rue|Chauss[eé]e|Avenue|Boulevard|Place|Chemin|All[eé]e|Dr[eè]ve|Clos|Square|Sentier|Route|Voie|Impasse|Quai|Grand-Place)\s+[A-Za-zÀ-ÿ0-9'’\-\s]{2,55}(?:,\s*\d{4}\s+[A-Za-zÀ-ÿ'’\-\s]{2,35})?(?:,\s*(?:Belgique|Belgi[eë]|Belgium))?)"
    r"|"
    r"\b([A-Za-zÀ-ÿ'\-]+(?:straat|steenweg|laan|plein|dreef|weg|baan|lei|kaai|berg|veld|heide|hof|markt|kouter|schuur)(?:\s+\d+[A-Za-z]?)?(?:,\s*\d{4}\s+[A-Za-zÀ-ÿ'’\-\s]{2,35})?(?:,\s*(?:Belgique|Belgi[eë]|Belgium))?)"
    r")",
    re.IGNORECASE,
)


def _classify_belgian_address_voice(addr_text: str) -> str:
    """Chooses native Belgian Dutch (`nl-BE`) or Belgian French (`fr-BE`) female neural voice for a Belgian address."""
    s = str(addr_text or "").strip()
    if _BE_FR_STREET_RE.search(s):
        return "fr-BE"
    if _BE_NL_STREET_RE.search(s):
        return "nl-BE"
    m_pc = re.search(r"\b([1-9]\d{3})\b", s)
    if m_pc:
        pc = int(m_pc.group(1))
        if (1500 <= pc <= 3999) or (8000 <= pc <= 9999):
            return "nl-BE"
        if (1300 <= pc <= 1499) or (4000 <= pc <= 7999):
            return "fr-BE"
        # 1000-1299 Brussels-Capital defaults to FR unless NL street/city already matched
        return "fr-BE"
    if _BE_NL_CITIES_RE.search(s):
        return "nl-BE"
    if _BE_FR_CITIES_RE.search(s):
        return "fr-BE"
    return "fr-BE"


def _clean_belgian_address_chunk(addr_text: str, voice_code: str) -> str:
    s = str(addr_text or "").replace("*", "").replace("_", " ").strip(" ,.;:-•|📍")
    # Remove redundant country suffix so nl-BE voice doesn't stumble on French "Belgique"
    s = re.sub(r",?\s*\b(?:Belgique|Belgi[eë]|Belgium)\b\.?$", "", s, flags=re.IGNORECASE).strip(" ,.;:-")
    # Also strip trailing distance like "(30 km)" if captured
    s = re.sub(r"\(\s*\d+\s*km\s*\)$", "", s, flags=re.IGNORECASE).strip(" ,.;:-")
    return re.sub(r"\s+", " ", s).strip()


def _split_text_for_multilingual_tts(raw_text: str, base_lang: str = "ro") -> List[Tuple[str, str]]:
    """
    Splits a message into ordered `(spoken_text, lang_code)` chunks so:
      - Romanian prose is spoken by `ro-RO-AlinaNeural` (100% native Romanian female)
      - Belgian Flemish/Dutch addresses & cities are spoken by `nl-BE-DenaNeural` (100% native Flemish female)
      - Belgian French/Walloon/Brussels addresses & cities are spoken by `fr-BE-CharlineNeural` (100% native Belgian French female)
    """
    src = str(raw_text or "")
    if not src.strip():
        return []
    # Strip URLs first so they never pollute segments
    src = re.sub(r"https?://\S+", "", src)

    raw_chunks: List[Tuple[str, str]] = []
    pos = 0
    for m in _BE_INLINE_ADDRESS_RE.finditer(src):
        before = src[pos:m.start()]
        if before.strip():
            raw_chunks.append((before, base_lang))
        addr_raw = m.group(1) or m.group(2) or m.group(3) or m.group(4) or ""
        v_lang = _classify_belgian_address_voice(addr_raw)
        addr_clean = _clean_belgian_address_chunk(addr_raw, v_lang)
        if addr_clean:
            raw_chunks.append((addr_clean, v_lang))
        pos = m.end()
    tail = src[pos:]
    if tail.strip():
        raw_chunks.append((tail, base_lang))

    if not raw_chunks:
        raw_chunks = [(src, base_lang)]

    # Second pass: inside base_lang (`ro`) chunks, isolate standalone Belgian city names
    # (e.g. "Vremea în Ternat", "Chièvres", "Ottignies-Louvain-la-Neuve", "Le Rœulx", "Pajottegem")
    city_combined_re = re.compile(
        f"({_BE_FR_CITIES_RE.pattern}|{_BE_NL_CITIES_RE.pattern})",
        re.IGNORECASE,
    )
    num_group_re = re.compile(r"(\d+(?:[A-Za-z]\b)?(?:[\s,./-]+\d+(?:[A-Za-z]\b)?)*)")
    final_segments: List[Tuple[str, str]] = []
    total_chars = 0
    for chunk_txt, chunk_lang in raw_chunks:
        if chunk_lang in ("fr-BE", "nl-BE"):
            cleaned = clean_text_for_speech(chunk_txt, lang=chunk_lang[:2])
            if cleaned:
                # Keep street & city names in native Belgian FR/NL, but read house numbers & postal codes in `base_lang` (e.g. Romanian)
                npos = 0
                for nm in num_group_re.finditer(cleaned):
                    pre_txt = cleaned[npos:nm.start()].strip(" ,.;:-")
                    if pre_txt:
                        final_segments.append((pre_txt, chunk_lang))
                        total_chars += len(pre_txt)
                    num_txt = nm.group(1).strip(" ,.;:-")
                    if num_txt:
                        final_segments.append((num_txt, base_lang))
                        total_chars += len(num_txt)
                    npos = nm.end()
                post_txt = cleaned[npos:].strip(" ,.;:-")
                if post_txt:
                    final_segments.append((post_txt, chunk_lang))
                    total_chars += len(post_txt)
        else:
            # Split around Belgian city names inside Romanian text
            cpos = 0
            for cm in city_combined_re.finditer(chunk_txt):
                pre = chunk_txt[cpos:cm.start()]
                if pre.strip():
                    c_pre = clean_text_for_speech(pre, lang=chunk_lang)
                    if c_pre:
                        final_segments.append((c_pre, chunk_lang))
                        total_chars += len(c_pre)
                city_str = cm.group(1).strip()
                c_lang = "nl-BE" if _BE_NL_CITIES_RE.fullmatch(city_str) else "fr-BE"
                final_segments.append((city_str, c_lang))
                total_chars += len(city_str)
                cpos = cm.end()
            rem = chunk_txt[cpos:]
            if rem.strip():
                c_rem = clean_text_for_speech(rem, lang=chunk_lang)
                if c_rem:
                    final_segments.append((c_rem, chunk_lang))
                    total_chars += len(c_rem)
        if total_chars >= 680:
            break

    # Merge adjacent chunks sharing the same language & skip punctuation-only chunks
    merged: List[Tuple[str, str]] = []
    for txt, lg in final_segments:
        if not re.search(r"[A-Za-zÀ-ÿ0-9ăâîșşțţĂÂÎȘŞȚŢ]", txt):
            continue
        if merged and merged[-1][1] == lg:
            merged[-1] = (f"{merged[-1][0]} {txt}".strip(), lg)
        else:
            merged.append((txt, lg))
    return merged


def _pcm16_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)  # 16-bit PCM
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def _detect_speech_lang(text: str, hint_lang: str = "ro") -> str:
    """Defaults strictly to Romanian female Neural voice (`ro-RO-AlinaNeural`), switching to French only if text is unmistakably pure French."""
    s = str(text or "")
    low = s.lower()
    if re.search(r"[ăâîșşțţĂÂÎȘŞȚŢ]", s) or re.search(r"\b(gata|deviz|lucr[aă]ri|echipa|m[aâ]ine|s[aă]pt[aă]m[aâ]na|a[sș]teptare|vremea|clien[tț]i|pentru|este|sunt|nu am|am g[aă]sit|loca[tț]ia|salvat)\b", low):
        return "ro"
    if re.search(r"\b(bonjour|bonsoir|voici|chantiers|aujourd'hui|demain|veuillez|votre devis)\b", low):
        return "fr"
    return "ro"


async def _edge_tts_segment_mp3(segment_text: str, voice_name: str, rate: str = "+18%", pitch: str = "+2Hz") -> bytes:
    import edge_tts
    comm = edge_tts.Communicate(segment_text, voice=voice_name, rate=rate, pitch=pitch)
    buf = bytearray()
    async for chunk in comm.stream():
        if chunk.get("type") == "audio" and chunk.get("data"):
            buf.extend(chunk["data"])
    return bytes(buf)


async def synthesize_speech_audio(text: str, lang: str = "ro") -> Tuple[Optional[bytes], str]:
    """
    Synthesizes studio-quality human female voice audio with **native Belgian French & Dutch address pronunciation**:
      1. Primary (fast ~0.5s, 0 €, identical on localhost & Railway): Multi-Voice Studio Neural (`edge-tts` MP3)
         - Romanian sentences -> `ro-RO-AlinaNeural` (crisp, energetic Romanian dispatch assistant)
         - Belgian Flemish/Dutch addresses & cities -> `nl-BE-DenaNeural` (native Belgian Dutch female)
         - Belgian French/Walloon/Brussels addresses & cities -> `fr-BE-CharlineNeural` (native Belgian French female)
         All 3 voices share identical MPEG-2 Layer 3 24kHz 48kbps mono frames, so parallel chunks join seamlessly!
      2. Fallback (when `GEMINI_API_KEY` is configured): Gemini Multilingual Female TTS (`Aoede`).
    Returns (audio_bytes, media_type).
    """
    import asyncio
    eff_lang = _detect_speech_lang(text, lang)
    segments = _split_text_for_multilingual_tts(text, base_lang=eff_lang)
    if not segments:
        return None, "audio/mpeg"

    voice_map = {
        "ro": "ro-RO-AlinaNeural",
        "fr": "fr-BE-CharlineNeural",
        "fr-BE": "fr-BE-CharlineNeural",
        "nl": "nl-BE-DenaNeural",
        "nl-BE": "nl-BE-DenaNeural",
        "en": "en-GB-SoniaNeural",
        "de": "de-DE-KatjaNeural",
    }

    # 1. Primary: Multi-Voice Studio Neural MP3 (native RO + native Belgian NL-BE + native Belgian FR-BE)
    try:
        tasks = [
            _edge_tts_segment_mp3(
                seg_txt,
                voice_map.get(seg_lang, "ro-RO-AlinaNeural"),
                rate="+12%" if seg_lang in ("fr-BE", "nl-BE") else "+18%",
                pitch="+0Hz" if seg_lang in ("fr-BE", "nl-BE") else "+2Hz",
            )
            for seg_txt, seg_lang in segments
        ]
        parts = await asyncio.gather(*tasks)
        combined = b"".join(p for p in parts if p)
        if len(combined) > 800:
            return combined, "audio/mpeg"
    except Exception as e:
        logger.warning(f"[AdminAssistant TTS] Multi-voice edge-tts failed: {e}")

    # 2. Fallback: Gemini Multilingual Female TTS (`Aoede`)
    if (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip():
        wav = synthesize_speech_wav(text, lang=eff_lang)
        if wav:
            return wav, "audio/wav"

    return None, "audio/mpeg"


def synthesize_speech_wav(text: str, lang: str = "ro") -> Optional[bytes]:
    """Synthesizes natural spoken WAV audio via Gemini Multilingual Female TTS (`Aoede`) with accurate Belgian FR/NL street pronunciation."""
    gemini_key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    spoken = clean_text_for_speech(text, lang=lang)
    if not gemini_key or not spoken:
        return None

    if str(lang or "").lower().startswith("fr"):
        tts_prompt = (
            "Lis d'une voix féminine jeune, chaleureuse, naturelle et claire en français de Belgique "
            "(prononce correctement les noms de rues et villes flamandes/néerlandaises et françaises de Belgique, "
            "sans rien ajouter ni commenter) :\n"
            f"{spoken}"
        )
    else:
        tts_prompt = (
            "Citește cu o voce feminină tânără, caldă, naturală și clară în limba română. "
            "IMPORTANT: toate adresele, străzile, localitățile și firmele din Belgia "
            "(ex: Rue, Chaussée, Avenue, Chièvres, Bruxelles, Dilbeek, Snikbergstraat, Leuven, Gooik, Ternat, Isoflex, Chape) "
            "pronunță-le CORECT în franceză sau olandeză/flamandă, exact cum se pronunță în Belgia! "
            "Nu adăuga comentarii în plus:\n"
            f"{spoken}"
        )

    for tts_model in ("gemini-2.5-flash-preview-tts", "gemini-3.8-flash-tts"):
        try:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{tts_model}:generateContent?key={gemini_key}"
            resp = httpx.post(
                url,
                json={
                    "contents": [{"parts": [{"text": tts_prompt}]}],
                    "generationConfig": {
                        "responseModalities": ["AUDIO"],
                        "speechConfig": {
                            "voiceConfig": {
                                "prebuiltVoiceConfig": {"voiceName": "Aoede"}
                            }
                        },
                    },
                },
                timeout=22.0,
            )
            if resp.status_code != 200:
                logger.warning(f"[AdminAssistant TTS] {tts_model} HTTP {resp.status_code}: {resp.text[:160]}")
                continue
            cands = resp.json().get("candidates") or []
            parts = ((cands[0].get("content") or {}).get("parts") or []) if cands else []
            for p in parts:
                inl = p.get("inlineData") or p.get("inline_data")
                if isinstance(inl, dict) and inl.get("data"):
                    raw_bin = base64.b64decode(inl["data"])
                    mt = str(inl.get("mimeType") or inl.get("mime_type") or "").lower()
                    if "wav" in mt or raw_bin[:4] == b"RIFF":
                        return raw_bin
                    # Default Gemini TTS audio/L16;codec=pcm;rate=24000 -> wrap as standard WAV
                    sr = 24000
                    m_sr = re.search(r"rate=(\d+)", mt)
                    if m_sr:
                        sr = int(m_sr.group(1))
                    return _pcm16_to_wav_bytes(raw_bin, sample_rate=sr)
        except Exception as e:
            logger.warning(f"[AdminAssistant TTS] {tts_model} failed: {e}")
    return None


_ASSISTANT_TABLES_ENSURED = False


def _ensure_assistant_chat_tables(db: Session) -> None:
    """Checks `information_schema` lock-free first and runs DDL at most once per process."""
    global _ASSISTANT_TABLES_ENSURED
    if _ASSISTANT_TABLES_ENSURED:
        return
    try:
        tbls = {
            r[0]
            for r in db.execute(
                sqlt(
                    "SELECT table_name FROM information_schema.tables "
                    "WHERE table_schema = 'saas_app' AND table_name IN ('admin_assistant_threads', 'admin_assistant_messages', 'admin_assistant_attachments', 'admin_ui_preferences')"
                )
            ).fetchall()
        }
        has_tid_col = bool(
            db.execute(
                sqlt(
                    "SELECT 1 FROM information_schema.columns "
                    "WHERE table_schema = 'saas_app' AND table_name = 'admin_assistant_messages' AND column_name = 'thread_id'"
                )
            ).fetchone()
        )
        has_avatar_col = bool(
            db.execute(
                sqlt(
                    "SELECT 1 FROM information_schema.columns "
                    "WHERE table_schema = 'saas_app' AND table_name = 'admin_ui_preferences' AND column_name = 'avatar_url'"
                )
            ).fetchone()
        )
        if {"admin_assistant_threads", "admin_assistant_messages", "admin_assistant_attachments", "admin_ui_preferences"}.issubset(tbls) and has_tid_col and has_avatar_col:
            _ASSISTANT_TABLES_ENSURED = True
            return

        db.execute(sqlt("""
            CREATE TABLE IF NOT EXISTS saas_app.admin_ui_preferences (
                admin_id VARCHAR(36) PRIMARY KEY,
                organization_id VARCHAR(36) NOT NULL,
                ui_language VARCHAR(8),
                assistant_auto_speak BOOLEAN,
                avatar_url TEXT,
                updated_at TIMESTAMP DEFAULT NOW()
            )
        """))
        if not has_avatar_col:
            db.execute(sqlt("ALTER TABLE saas_app.admin_ui_preferences ADD COLUMN IF NOT EXISTS avatar_url TEXT"))

        db.execute(sqlt("""
            CREATE TABLE IF NOT EXISTS saas_app.admin_assistant_threads (
                id VARCHAR(36) PRIMARY KEY,
                organization_id VARCHAR(36) NOT NULL,
                admin_id VARCHAR(36) NOT NULL,
                title VARCHAR(160) NOT NULL DEFAULT '',
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW()
            )
        """))
        db.execute(sqlt("""
            CREATE TABLE IF NOT EXISTS saas_app.admin_assistant_messages (
                id VARCHAR(36) PRIMARY KEY,
                organization_id VARCHAR(36) NOT NULL,
                admin_id VARCHAR(36) NOT NULL,
                thread_id VARCHAR(36),
                role VARCHAR(20) NOT NULL,
                content TEXT NOT NULL,
                meta JSONB DEFAULT '{}'::jsonb,
                created_at TIMESTAMP DEFAULT NOW()
            )
        """))
        db.execute(sqlt("""
            CREATE TABLE IF NOT EXISTS saas_app.admin_assistant_attachments (
                id VARCHAR(36) PRIMARY KEY,
                organization_id VARCHAR(36) NOT NULL,
                thread_id VARCHAR(36),
                kind VARCHAR(20) NOT NULL,
                filename VARCHAR(200) NOT NULL,
                mime_type VARCHAR(100) NOT NULL,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                data BYTEA NOT NULL,
                created_at TIMESTAMP DEFAULT NOW()
            )
        """))
        if not has_tid_col:
            db.execute(sqlt(
                "ALTER TABLE saas_app.admin_assistant_messages ADD COLUMN IF NOT EXISTS thread_id VARCHAR(36)"
            ))
        db.execute(sqlt(
            "CREATE INDEX IF NOT EXISTS idx_admin_assistant_threads_org_adm_upd "
            "ON saas_app.admin_assistant_threads (organization_id, admin_id, updated_at DESC)"
        ))
        db.execute(sqlt(
            "CREATE INDEX IF NOT EXISTS idx_admin_assistant_msgs_thread_dt "
            "ON saas_app.admin_assistant_messages (thread_id, created_at ASC)"
        ))
        db.execute(sqlt(
            "CREATE INDEX IF NOT EXISTS idx_admin_assistant_att_thread "
            "ON saas_app.admin_assistant_attachments (organization_id, thread_id)"
        ))
        db.commit()
        _ASSISTANT_TABLES_ENSURED = True
    except Exception as e:
        try:
            db.rollback()
        except Exception:
            pass
        logger.debug(f"[AdminAssistant] ensure tables note: {e}")


def _save_assistant_attachment(
    db: Session,
    org_id: str,
    thread_id: str,
    kind: str,
    filename: str,
    mime_type: str,
    raw_bytes: bytes,
) -> Optional[dict]:
    """Persists chat photos & generated quote PDFs in Postgres so they display inline like WhatsApp and survive container restarts."""
    if not raw_bytes or len(raw_bytes) > 8 * 1024 * 1024:
        return None
    data_to_store = raw_bytes
    eff_mime = mime_type or "application/octet-stream"
    # Optimize large uploaded phone photos cleanly to crisp JPEG <= 1280px so chat loads instantly
    if kind == "image" and len(raw_bytes) > 450 * 1024:
        try:
            from PIL import Image
            img = Image.open(io.BytesIO(raw_bytes))
            if img.mode in ("RGBA", "P"):
                img = img.convert("RGB")
            img.thumbnail((1400, 1400))
            out_buf = io.BytesIO()
            img.save(out_buf, format="JPEG", quality=82, optimize=True)
            if out_buf.tell() > 0:
                data_to_store = out_buf.getvalue()
                eff_mime = "image/jpeg"
        except Exception:
            pass

    att_id = str(uuid.uuid4())
    clean_fn = re.sub(r"[^A-Za-z0-9._\- ]+", "_", str(filename or "file"))[:180] or "file"
    try:
        db.execute(
            sqlt(
                "INSERT INTO saas_app.admin_assistant_attachments "
                "(id, organization_id, thread_id, kind, filename, mime_type, size_bytes, data, created_at) "
                "VALUES (:id, :oid, :tid, :kind, :fn, :mt, :sz, :data, NOW())"
            ),
            {
                "id": att_id,
                "oid": org_id,
                "tid": thread_id,
                "kind": kind,
                "fn": clean_fn,
                "mt": eff_mime,
                "sz": len(data_to_store),
                "data": data_to_store,
            },
        )
        db.commit()
        return {
            "id": att_id,
            "kind": kind,
            "filename": clean_fn,
            "mime_type": eff_mime,
            "size_bytes": len(data_to_store),
        }
    except Exception as e:
        try:
            db.rollback()
        except Exception:
            pass
        logger.warning(f"[AdminAssistant] Failed saving attachment ({clean_fn}): {e}")
        return None


def _migrate_orphan_messages_if_any(db: Session, org_id: str, admin_id: str) -> None:
    """Groups any legacy messages without a `thread_id` into one neat conversation thread."""
    try:
        orphan = db.execute(
            sqlt(
                "SELECT id, content, created_at FROM saas_app.admin_assistant_messages "
                "WHERE organization_id = :oid AND admin_id = :aid AND thread_id IS NULL "
                "ORDER BY created_at ASC LIMIT 1"
            ),
            {"oid": org_id, "aid": admin_id},
        ).fetchone()
        if not orphan:
            return
        tid = str(uuid.uuid4())
        title = _auto_title_from_text(orphan.content) or "Conversație"
        now_dt = orphan.created_at or datetime.utcnow()
        db.execute(
            sqlt(
                "INSERT INTO saas_app.admin_assistant_threads (id, organization_id, admin_id, title, created_at, updated_at) "
                "VALUES (:id, :oid, :aid, :title, :dt, NOW())"
            ),
            {"id": tid, "oid": org_id, "aid": admin_id, "title": title, "dt": now_dt},
        )
        db.execute(
            sqlt(
                "UPDATE saas_app.admin_assistant_messages SET thread_id = :tid "
                "WHERE organization_id = :oid AND admin_id = :aid AND thread_id IS NULL"
            ),
            {"tid": tid, "oid": org_id, "aid": admin_id},
        )
        db.commit()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass


def _auto_title_from_text(text: Optional[str]) -> str:
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    if not s:
        return ""
    if len(s) <= 46:
        return s
    return s[:45].rstrip(" ,.;:-") + "…"


def _get_ordered_team_items(db: Session, org_id: str) -> List[dict]:
    """Returns up to 6 active non-grue teams ordered named-first, numeric-last with real Team.color hex."""
    try:
        from app.models import Team

        teams_all = db.query(Team).filter(
            Team.organization_id == org_id,
            Team.is_active == True,
        ).order_by(Team.name.asc()).all()
        named_t: List[dict] = []
        num_t: List[dict] = []
        for t in teams_all:
            if not t.name:
                continue
            if "grue" in t.name.lower():
                continue
            short_t = re.sub(r"^echip[aă]\s+", "", t.name.strip(), flags=re.IGNORECASE).strip() or t.name.strip()
            t_color = str(getattr(t, "color", None) or "").strip() or "#8E8E93"
            entry = {"name": short_t, "color": t_color}
            (num_t if short_t.isdigit() else named_t).append(entry)
        return (named_t + num_t)[:6]
    except Exception as e:
        logger.debug(f"[AdminAssistant] _get_ordered_team_items skipped: {e}")
        return []


def _extract_web_actions(
    text: str,
    team_names: List[str],
    work_order_id: Optional[str] = None,
    draft_id: Optional[str] = None,
    has_wo_controls: bool = False,
    item_kind: str = "text",
    team_items: Optional[List[dict]] = None,
) -> List[dict]:
    """Builds smart, context-aware UI action buttons tailored to each topic (Lucide icons, zero emoji, zero duplicates)."""
    s = str(text or "")
    s_low = s.lower()
    actions: List[dict] = []

    wo_id = work_order_id
    wo_href = f"/admin/work-orders/{wo_id}" if wo_id else ""
    if not wo_id:
        m_wo = re.search(r"/admin/work-orders/([0-9a-fA-F-]{36})", s)
        if m_wo:
            wo_id = m_wo.group(1)
            wo_href = f"/admin/work-orders/{wo_id}"
        else:
            m_ws = re.search(r"/w/([0-9a-fA-F]{6,12})\b", s)
            if m_ws:
                wo_id = m_ws.group(1)
                wo_href = f"/w/{wo_id}"

    m_dev_first = re.search(r"\b(DEV\d{4}-\d{3,5})\b", s, flags=re.IGNORECASE)
    first_qno = m_dev_first.group(1).upper() if m_dev_first else None

    # Never duplicate "Ouvrir la fiche" at the bottom when the inline WorkOrder card already displays it!
    if wo_id and not has_wo_controls:
        actions.append({
            "label": "Ouvrir la fiche",
            "href": wo_href,
            "icon": "external-link",
            "variant": "secondary",
        })

    if "VERIFICĂ MESAJUL CĂTRE CLIENT" in s:
        actions.append({"label": "Envoyer WhatsApp + Email", "cmd": "TRIMITE", "icon": "send", "variant": "primary"})
        actions.append({"label": "WhatsApp", "cmd": "TRIMITE WHATSAPP", "icon": "message", "variant": "secondary"})
        actions.append({"label": "Email", "cmd": "TRIMITE EMAIL", "icon": "mail", "variant": "secondary"})
        actions.append({"label": "Annuler", "cmd": "ANULEAZĂ", "icon": "x", "variant": "danger"})
        return actions

    if "VERIFICĂ DEVIZUL" in s or "VERIFICĂ COMANDA" in s or "VERIFICĂ LOTUL DE" in s:
        is_batch_preview = "VERIFICĂ LOTUL DE" in s
        is_quote_preview = is_batch_preview or ("VERIFICĂ DEVIZUL" in s) or ("wappy" in s_low) or ("isoflex" in s_low)
        if draft_id and not is_batch_preview:
            actions.append({
                "label": "Voir PDF",
                "preview_draft_id": str(draft_id),
                "icon": "file",
                "variant": "secondary",
            })
        actions.append({
            "label": "En attente",
            "cmd": "ÎN AȘTEPTARE",
            "icon": "clock",
            "variant": "primary" if is_quote_preview else "secondary",
        })
        actions.append({
            "label": "Direct Planning",
            "cmd": "PLANNING",
            "icon": "calendar",
            "variant": "secondary" if is_quote_preview else "primary",
        })
        actions.append({"label": "Annuler", "cmd": "ANULEAZĂ", "icon": "x", "variant": "danger"})
        raw_items: List[dict] = []
        if team_items:
            raw_items = [it for it in team_items if isinstance(it, dict) and str(it.get("name") or "").strip()]
        else:
            named_fb: List[dict] = []
            num_fb: List[dict] = []
            for tn in [t.strip() for t in (team_names or []) if t and "grue" not in t.lower()]:
                short_lbl = re.sub(r"^echip[aă]\s+", "", tn, flags=re.IGNORECASE).strip() or tn
                entry = {"name": short_lbl, "color": "#8E8E93"}
                (num_fb if short_lbl.isdigit() else named_fb).append(entry)
            raw_items = named_fb + num_fb
        for it in raw_items[:6]:
            short_lbl = str(it.get("name") or "").strip()
            t_color = str(it.get("color") or "").strip() or "#8E8E93"
            actions.append({
                "label": short_lbl,
                "cmd": f"PLANNING {short_lbl}",
                "icon": "truck",
                "dot_color": t_color,
                "is_team": True,
                "variant": "secondary",
            })
        return actions

    is_no_outreach = "isoflex" in s_low
    m_dt = re.search(r"\b(\d{2}\.\d{2}\.\d{4})\b", s)
    date_full = m_dt.group(1) if m_dt else None
    date_short = date_full[:5] if date_full else None
    date_iso = None
    if date_full:
        _dp = date_full.split(".")
        if len(_dp) == 3:
            date_iso = f"{_dp[2]}-{_dp[1]}-{_dp[0]}"

    if first_qno and ("Deviz creat:" in s or "Comandă + Deviz creat:" in s):
        if not is_no_outreach:
            actions.append({
                "label": "Envoyer WhatsApp + Email",
                "cmd": f"Trimite {first_qno} clientului pe WhatsApp și Email",
                "icon": "send",
                "variant": "primary",
            })
            actions.append({
                "label": "WhatsApp",
                "cmd": f"Trimite {first_qno} clientului pe WhatsApp",
                "icon": "message",
                "variant": "secondary",
            })
            actions.append({
                "label": "Email",
                "cmd": f"Trimite {first_qno} clientului pe Email",
                "icon": "mail",
                "variant": "secondary",
            })
        actions.append({
            "label": "Voir PDF",
            "cmd": f"Trimite-mi PDF-ul de la {first_qno}",
            "icon": "file",
            "variant": "secondary",
        })
        if date_iso and date_full and "Direct în Planning" in s:
            actions.append({
                "label": f"Ordine {date_short}",
                "reorder_date": date_iso,
                "icon": "list-ordered",
                "variant": "secondary",
            })
            actions.append({
                "label": f"Optimizează ruta {date_short}",
                "cmd": f"Care ar fi ordinea optimă a lucrărilor pe {date_full}?",
                "icon": "truck",
                "variant": "secondary",
            })
        return actions

    if "Verifică PDF-ul" in s or ("TRIMITE WHATSAPP" in s and "TRIMITE EMAIL" in s):
        if not is_no_outreach:
            actions.append({"label": "Envoyer WhatsApp + Email", "cmd": "TRIMITE", "icon": "send", "variant": "primary"})
            actions.append({"label": "WhatsApp", "cmd": "TRIMITE WHATSAPP", "icon": "message", "variant": "secondary"})
            actions.append({"label": "Email", "cmd": "TRIMITE EMAIL", "icon": "mail", "variant": "secondary"})
        return actions

    if "Confirmi să-l trimit clientului" in s:
        if not is_no_outreach:
            actions.append({"label": "Confirmer l'envoi", "cmd": "OK", "icon": "check", "variant": "primary"})
        actions.append({"label": "Annuler", "cmd": "ANULEAZĂ", "icon": "x", "variant": "danger"})
        return actions

    if "VERIFICĂ MODIFICAREA" in s or "Confirmi modificarea" in s:
        actions.append({"label": "Confirmer", "cmd": "OK", "icon": "check", "variant": "primary"})
        actions.append({"label": "Annuler", "cmd": "ANULEAZĂ", "icon": "x", "variant": "danger"})
        return actions

    if "Aranjează-le așa" in s:
        actions.append({"label": "Appliquer dans le Planning (07/08/09)", "cmd": "OK", "icon": "calendar", "variant": "primary"})
        actions.append({"label": "Annuler", "cmd": "ANULEAZĂ", "icon": "x", "variant": "secondary"})
        return actions

    # Internal modification (date/team/time/discount changed, not yet sent to client) -> 1-tap notify client (never for ISOFLEX)!
    if first_qno and ("Modificare internă" in s or "NU s-a trimis niciun email" in s):
        if not is_no_outreach:
            actions.append({
                "label": "Envoyer WhatsApp + Email",
                "cmd": f"Trimite {first_qno} clientului pe WhatsApp și Email",
                "icon": "send",
                "variant": "primary",
            })
            actions.append({
                "label": "WhatsApp",
                "cmd": f"Trimite {first_qno} clientului pe WhatsApp",
                "icon": "message",
                "variant": "secondary",
            })
            actions.append({
                "label": "Email",
                "cmd": f"Trimite {first_qno} clientului pe Email",
                "icon": "mail",
                "variant": "secondary",
            })
        actions.append({
            "label": "Voir PDF",
            "cmd": f"Trimite-mi PDF-ul de la {first_qno}",
            "icon": "file",
            "variant": "secondary",
        })
        return actions

    # Generated image / holiday card -> 1-tap prefill to send to any client
    if item_kind == "image" or "imaginea generată" in s_low:
        actions.append({
            "label": "Envoyer à un client",
            "prefill": "Trimite poza asta pe WhatsApp și Email lui ",
            "icon": "send",
            "variant": "primary",
        })
        return actions

    # Contextual smart follow-up chips (zero extra LLM cost — deterministic next best actions)
    if ("Am aranjat în Planning" in s or ("Am creat *" in s and "Direct în Planning" in s)) and date_iso and date_short:
        actions.append({
            "label": f"Ordine {date_short}",
            "reorder_date": date_iso,
            "icon": "list-ordered",
            "variant": "secondary",
        })
        if "Am creat *" in s and date_full:
            actions.append({
                "label": f"Optimizează ruta {date_short}",
                "cmd": f"Care ar fi ordinea optimă a lucrărilor pe {date_full}?",
                "icon": "truck",
                "variant": "secondary",
            })
        return actions

    if "Briefing operațional" in s:
        if date_full and "0 lucrări" not in s and "Zi liberă" not in s:
            actions.append({
                "label": f"Optimizează ruta {date_short}",
                "cmd": f"Care ar fi ordinea optimă a lucrărilor pe {date_full}?",
                "icon": "truck",
                "variant": "secondary",
            })
            if date_iso:
                actions.append({
                    "label": f"Ordine {date_short}",
                    "reorder_date": date_iso,
                    "icon": "list-ordered",
                    "variant": "secondary",
                })
        if date_full:
            actions.append({
                "label": f"Meteo {date_short}",
                "cmd": f"Care este vremea pe șantiere pe {date_full}?",
                "icon": "clock",
                "variant": "secondary",
            })
        if re.search(r"Devize în așteptare:\*\*\s*\*?[1-9]|Devize în așteptare:\*\s*\*[1-9]", s):
            actions.append({
                "label": "Devize în așteptare",
                "cmd": "Câte devize avem în așteptare?",
                "icon": "file",
                "variant": "secondary",
            })
        if re.search(r"Mesaje clienți necitite:\*\s*\*[1-9]", s):
            actions.append({
                "label": "Chat Clienți",
                "href": "/admin/chats",
                "icon": "message",
                "variant": "secondary",
            })
        return actions

    if date_full and ("Uite ce avem pe" in s or "programul pentru" in s):
        if "Zi complet liberă" not in s and "0 lucrări" not in s:
            actions.append({
                "label": f"Optimizează ruta {date_short}",
                "cmd": f"Care ar fi ordinea optimă a lucrărilor pe {date_full}?",
                "icon": "truck",
                "variant": "secondary",
            })
            if date_iso:
                actions.append({
                    "label": f"Ordine {date_short}",
                    "reorder_date": date_iso,
                    "icon": "list-ordered",
                    "variant": "secondary",
                })
        actions.append({
            "label": f"Meteo {date_short}",
            "cmd": f"Care este vremea pe șantiere pe {date_full}?",
            "icon": "clock",
            "variant": "secondary",
        })
        actions.append({
            "label": f"Briefing {date_short}",
            "cmd": f"Briefing complet pentru {date_full}",
            "icon": "calendar",
            "variant": "secondary",
        })
        return actions

    if "săptămâna" in s_low and "total săptămână" in s_low:
        actions.append({"label": "Briefing azi", "cmd": "Briefing complet pentru azi", "icon": "calendar", "variant": "secondary"})
        actions.append({"label": "Cine e liber mâine?", "cmd": "Cine e liber mâine?", "icon": "truck", "variant": "secondary"})
        actions.append({"label": "Meteo Belgia", "cmd": "Care este vremea azi și mâine în Belgia?", "icon": "clock", "variant": "secondary"})
        return actions

    if "devize în așteptare" in s_low or "devize neprogramate" in s_low:
        actions.append({"label": "Deschide Devize", "href": "/admin/quotes", "icon": "file", "variant": "secondary"})
        actions.append({"label": "Briefing azi", "cmd": "Briefing complet pentru azi", "icon": "calendar", "variant": "secondary"})
        return actions

    if "°C" in s and ("Prognoz" in s or "Meteo" in s or "vremea" in s_low):
        actions.append({"label": "Planning mâine", "cmd": "Ce avem mâine în planning?", "icon": "calendar", "variant": "secondary"})
        actions.append({"label": "Săptămâna viitoare", "cmd": "Ce avem săptămâna viitoare?", "icon": "calendar", "variant": "secondary"})
        return actions

    # Single work order status / details -> PDF + Notify Client (never for ISOFLEX)
    if first_qno and ("status" in s_low or "fișa" in s_low or "stadiu" in s_low or "devizul" in s_low):
        actions.append({
            "label": "Voir PDF",
            "cmd": f"Trimite-mi PDF-ul de la {first_qno}",
            "icon": "file",
            "variant": "primary",
        })
        if not is_no_outreach:
            actions.append({
                "label": "Envoyer WhatsApp + Email",
                "cmd": f"Trimite {first_qno} clientului pe WhatsApp și Email",
                "icon": "send",
                "variant": "secondary",
            })
            actions.append({
                "label": "WhatsApp",
                "cmd": f"Trimite {first_qno} clientului pe WhatsApp",
                "icon": "message",
                "variant": "secondary",
            })
            actions.append({
                "label": "Email",
                "cmd": f"Trimite {first_qno} clientului pe Email",
                "icon": "mail",
                "variant": "secondary",
            })
        return actions

    # Specific client card -> 1-tap prefill message (never for ISOFLEX) + Clients page
    m_cl = re.search(r"Fișa clientului \*([^*]+)\*", s)
    if m_cl:
        cl_name = m_cl.group(1).strip()
        if not is_no_outreach and "isoflex" not in cl_name.lower():
            actions.append({
                "label": "Envoyer un message",
                "prefill": f"Trimite un mesaj lui {cl_name} pe WhatsApp și Email: ",
                "icon": "message",
                "variant": "primary",
            })
        actions.append({"label": "Clients", "href": "/admin/clients", "icon": "external-link", "variant": "secondary"})
        return actions

    # General clients overview
    if "clienți în bază" in s_low:
        actions.append({"label": "Clients", "href": "/admin/clients", "icon": "external-link", "variant": "secondary"})
        actions.append({"label": "Devize în așteptare", "cmd": "Câte devize avem în așteptare?", "icon": "file", "variant": "secondary"})
        actions.append({"label": "Briefing azi", "cmd": "Briefing complet pentru azi", "icon": "calendar", "variant": "secondary"})
        return actions

    # Free teams / availability
    if "disponibilitate pe" in s_low or "locurile libere" in s_low:
        if date_full:
            actions.append({"label": f"Planning {date_short}", "cmd": f"Ce avem pe {date_full}?", "icon": "calendar", "variant": "secondary"})
            actions.append({"label": f"Meteo {date_short}", "cmd": f"Care este vremea pe șantiere pe {date_full}?", "icon": "clock", "variant": "secondary"})
        actions.append({"label": "Devize în așteptare", "cmd": "Câte devize avem în așteptare?", "icon": "file", "variant": "secondary"})
        return actions

    # Quick price estimate -> schedule check follow-ups
    if ("estimare" in s_low or "necesar estimat" in s_low) and "€" in s:
        actions.append({"label": "Cine e liber mâine?", "cmd": "Cine e liber mâine?", "icon": "truck", "variant": "secondary"})
        actions.append({"label": "Planning mâine", "cmd": "Ce avem mâine în planning?", "icon": "calendar", "variant": "secondary"})
        actions.append({"label": "Săptămâna viitoare", "cmd": "Ce avem săptămâna viitoare?", "icon": "calendar", "variant": "secondary"})
        return actions

    # Month stats -> Reports + Week + Pending
    if "total lun" in s_low or "bilanț" in s_low or "statistici" in s_low:
        actions.append({"label": "Rapports", "href": "/admin/reports", "icon": "external-link", "variant": "secondary"})
        actions.append({"label": "Săptămâna asta", "cmd": "Ce avem săptămâna asta?", "icon": "calendar", "variant": "secondary"})
        actions.append({"label": "Devize în așteptare", "cmd": "Câte devize avem în așteptare?", "icon": "file", "variant": "secondary"})
        return actions

    # Sand stations -> Planning + Weather
    if "stați" in s_low and "nisip" in s_low:
        actions.append({"label": "Planning azi", "cmd": "Ce avem azi în planning?", "icon": "calendar", "variant": "secondary"})
        actions.append({"label": "Planning mâine", "cmd": "Ce avem mâine în planning?", "icon": "calendar", "variant": "secondary"})
        actions.append({"label": "Meteo Belgia", "cmd": "Care este vremea azi și mâine în Belgia?", "icon": "clock", "variant": "secondary"})
        return actions

    return actions


def _build_wo_quick_controls(
    db: Session,
    org_id: str,
    text: str,
    team_names: List[str],
    work_order_id: Optional[str] = None,
) -> List[dict]:
    """
    Returns compact structured WorkOrder quick controls (1-tap Team switcher + inline Calendar date picker)
    for every existing DEV work order referenced in an assistant reply (up to 6).
    """
    s = str(text or "")
    if not s and not work_order_id:
        return []
    # Skip unconfirmed draft previews (not saved WorkOrders yet — they already have their dedicated buttons)
    if any(marker in s for marker in ("VERIFICĂ DEVIZUL", "VERIFICĂ COMANDA", "VERIFICĂ LOTUL DE", "VERIFICĂ MESAJUL CĂTRE CLIENT")):
        return []

    found_qnos: List[str] = []
    for m in re.finditer(r"\b(DEV\d{4}-\d{3,5})\b", s, flags=re.IGNORECASE):
        qn = m.group(1).upper()
        if qn not in found_qnos:
            found_qnos.append(qn)
        if len(found_qnos) >= 6:
            break

    if not found_qnos and not work_order_id:
        return []

    try:
        from app.models import WorkOrder, Team
        from sqlalchemy import or_

        conds = []
        if found_qnos:
            conds.append(WorkOrder.quote_number.in_(found_qnos))
        if work_order_id:
            conds.append(WorkOrder.id == work_order_id)

        wos = db.query(WorkOrder).filter(
            WorkOrder.organization_id == org_id,
            WorkOrder.status.notin_(["deleted", "cancelled"]),
            or_(*conds),
        ).all()
        if not wos:
            return []

        # Order matched WOs in the same order they appeared in the reply
        qno_order = {qn: idx for idx, qn in enumerate(found_qnos)}
        wos.sort(key=lambda w: qno_order.get(str(w.quote_number or "").upper(), 99))

        teams_all = db.query(Team).filter(
            Team.organization_id == org_id,
            Team.is_active == True,
        ).order_by(Team.name.asc()).all()
        team_id_to_short = {}
        named_teams: List[dict] = []
        numeric_teams: List[dict] = []
        for t in teams_all:
            if not t.name:
                continue
            short_t = re.sub(r"^echip[aă]\s+", "", t.name.strip(), flags=re.IGNORECASE).strip() or t.name.strip()
            t_color = str(getattr(t, "color", None) or "").strip() or "#8E8E93"
            team_id_to_short[str(t.id)] = short_t
            if "grue" in t.name.lower():
                continue
            t_entry = {"name": short_t, "color": t_color}
            if short_t.isdigit():
                numeric_teams.append(t_entry)
            else:
                named_teams.append(t_entry)
        ordered_team_items = named_teams + numeric_teams
        if not ordered_team_items and team_names:
            ordered_team_items = [
                {
                    "name": re.sub(r"^echip[aă]\s+", "", t.strip(), flags=re.IGNORECASE).strip() or t.strip(),
                    "color": "#8E8E93",
                }
                for t in team_names
                if t and "grue" not in t.lower()
            ]
        ordered_team_items = ordered_team_items[:6]
        ordered_teams = [it["name"] for it in ordered_team_items]

        controls: List[dict] = []
        for w in wos[:6]:
            if not w.quote_number:
                continue
            cname = (w.client_name if w.client_name and w.client_name != "None" else (w.title or "Client")).strip()
            cur_tm = team_id_to_short.get(str(w.assigned_team_id), "") if w.assigned_team_id else ""
            controls.append({
                "id": str(w.id),
                "quote_number": str(w.quote_number),
                "client_name": cname,
                "no_outreach": ("isoflex" in cname.lower()),
                "token": str(w.token or ""),
                "client_language": (str(w.client_language or "fr").lower().split("-")[0].strip() or "fr"),
                "site_address": str(w.site_address or "").strip(),
                "site_latitude": float(w.site_latitude) if w.site_latitude is not None else None,
                "site_longitude": float(w.site_longitude) if w.site_longitude is not None else None,
                "start_date": w.start_date.isoformat() if w.start_date else "",
                "start_date_display": w.start_date.strftime("%d.%m.%Y") if w.start_date else "",
                "team_name": cur_tm,
                "teams": ordered_teams,
                "team_items": ordered_team_items,
            })
        return controls
    except Exception as e:
        logger.debug(f"[AdminAssistant] _build_wo_quick_controls skipped: {e}")
        return []


def _enrich_messages_wo_controls(db: Session, org_id: str, messages_out: List[dict]) -> None:
    """
    Batched (2 queries total) enrichment so ALL assistant messages mentioning DEV quote numbers
    (including older history) show live team assignment, live date, and real Team.color dots.
    """
    if not messages_out:
        return
    msg_qnos: Dict[int, List[str]] = {}
    draft_action_idxs: List[int] = []
    all_qnos: set = set()
    for idx, m in enumerate(messages_out):
        if m.get("role") != "assistant":
            continue
        txt = str(m.get("content") or "")
        if "VERIFICĂ DEVIZUL" in txt or "VERIFICĂ COMANDA" in txt or "VERIFICĂ LOTUL DE" in txt:
            draft_action_idxs.append(idx)
            continue
        if "VERIFICĂ MESAJUL CĂTRE CLIENT" in txt:
            continue
        found: List[str] = []
        for match in re.finditer(r"\b(DEV\d{4}-\d{3,5})\b", txt, flags=re.IGNORECASE):
            qn = match.group(1).upper()
            if qn not in found:
                found.append(qn)
            if len(found) >= 6:
                break
        if found:
            msg_qnos[idx] = found
            all_qnos.update(found)
    if not all_qnos and not draft_action_idxs:
        return
    try:
        from app.models import WorkOrder, Team

        teams_all = db.query(Team).filter(
            Team.organization_id == org_id,
            Team.is_active == True,
        ).order_by(Team.name.asc()).all()
        team_id_to_short = {}
        named_t: List[dict] = []
        num_t: List[dict] = []
        for t in teams_all:
            if not t.name:
                continue
            short_t = re.sub(r"^echip[aă]\s+", "", t.name.strip(), flags=re.IGNORECASE).strip() or t.name.strip()
            t_color = str(getattr(t, "color", None) or "").strip() or "#8E8E93"
            team_id_to_short[str(t.id)] = short_t
            if "grue" in t.name.lower():
                continue
            entry = {"name": short_t, "color": t_color}
            (num_t if short_t.isdigit() else named_t).append(entry)
        ordered_items = (named_t + num_t)[:6]
        ordered_names = [it["name"] for it in ordered_items]

        # Upgrade draft preview messages (including older history) with ALL 5 teams + real Team.color dots
        for d_idx in draft_action_idxs:
            meta_d = messages_out[d_idx].setdefault("meta", {})
            if not isinstance(meta_d, dict):
                continue
            existing_draft_id = None
            for old_act in (meta_d.get("actions") or []):
                if isinstance(old_act, dict) and old_act.get("preview_draft_id"):
                    existing_draft_id = str(old_act["preview_draft_id"])
                    break
            msg_txt = str(messages_out[d_idx].get("content") or "")
            meta_d["actions"] = _extract_web_actions(
                msg_txt,
                ordered_names,
                draft_id=existing_draft_id,
                item_kind=str(meta_d.get("kind") or "text"),
                team_items=ordered_items,
            )

        if not all_qnos:
            return

        wos = db.query(WorkOrder).filter(
            WorkOrder.organization_id == org_id,
            WorkOrder.status.notin_(["deleted", "cancelled"]),
            WorkOrder.quote_number.in_(list(all_qnos)),
        ).all()
        wo_by_qno = {str(w.quote_number).upper(): w for w in wos if w.quote_number}
        if not wo_by_qno:
            return

        for idx, qlist in msg_qnos.items():
            ctrls = []
            for qn in qlist:
                w = wo_by_qno.get(qn)
                if not w:
                    continue
                cname = (w.client_name if w.client_name and w.client_name != "None" else (w.title or "Client")).strip()
                cur_tm = team_id_to_short.get(str(w.assigned_team_id), "") if w.assigned_team_id else ""
                ctrls.append({
                    "id": str(w.id),
                    "quote_number": str(w.quote_number),
                    "client_name": cname,
                    "no_outreach": ("isoflex" in cname.lower()),
                    "token": str(w.token or ""),
                    "client_language": (str(w.client_language or "fr").lower().split("-")[0].strip() or "fr"),
                    "site_address": str(w.site_address or "").strip(),
                    "site_latitude": float(w.site_latitude) if w.site_latitude is not None else None,
                    "site_longitude": float(w.site_longitude) if w.site_longitude is not None else None,
                    "start_date": w.start_date.isoformat() if w.start_date else "",
                    "start_date_display": w.start_date.strftime("%d.%m.%Y") if w.start_date else "",
                    "team_name": cur_tm,
                    "teams": ordered_names,
                    "team_items": ordered_items,
                })
            if ctrls:
                meta_d = messages_out[idx].setdefault("meta", {})
                if isinstance(meta_d, dict):
                    meta_d["wo_quick_controls"] = ctrls
                    # Remove redundant bottom "Ouvrir la fiche" & refresh smart client-notify actions on internal modifications
                    msg_txt = str(messages_out[idx].get("content") or "")
                    if "Modificare internă" in msg_txt or "NU s-a trimis niciun email" in msg_txt:
                        meta_d["actions"] = _extract_web_actions(
                            msg_txt,
                            ordered_names,
                            work_order_id=meta_d.get("work_order_id"),
                            has_wo_controls=True,
                            item_kind=str(meta_d.get("kind") or "text"),
                        )
                    elif isinstance(meta_d.get("actions"), list):
                        meta_d["actions"] = [
                            a for a in meta_d["actions"]
                            if not (isinstance(a, dict) and str(a.get("href") or "").startswith("/admin/work-orders/"))
                        ]
    except Exception as e:
        logger.debug(f"[AdminAssistant] _enrich_messages_wo_controls skipped: {e}")


def _admin_display_name(admin_obj) -> str:
    return (
        str(getattr(admin_obj, "full_name", None) or "").strip()
        or str(getattr(admin_obj, "email", None) or "").strip()
        or "Admin"
    )


def _is_super_admin(admin_obj) -> bool:
    return bool(getattr(admin_obj, "is_super_admin", False)) or str(getattr(admin_obj, "role", "") or "").lower() in ("super_admin", "owner")


def _create_thread_row(db: Session, org_id: str, admin_id: str, admin_name: str = "Admin", title: str = "") -> dict:
    tid = str(uuid.uuid4())
    now_dt = datetime.utcnow()
    clean_title = (title or "").strip()[:150]
    db.execute(
        sqlt(
            "INSERT INTO saas_app.admin_assistant_threads "
            "(id, organization_id, admin_id, title, created_at, updated_at) "
            "VALUES (:id, :oid, :aid, :title, :dt, :dt)"
        ),
        {"id": tid, "oid": org_id, "aid": admin_id, "title": clean_title, "dt": now_dt},
    )
    db.commit()
    return {
        "id": tid,
        "title": clean_title,
        "admin_id": admin_id,
        "admin_name": admin_name,
        "last_admin_name": admin_name,
        "is_mine": True,
        "can_manage": True,
        "created_at": now_dt.isoformat() + "Z",
        "updated_at": now_dt.isoformat() + "Z",
        "message_count": 0,
        "preview": "",
    }


def _list_threads(db: Session, org_id: str, current_admin_id: str, is_super: bool = False, limit: int = 80) -> List[dict]:
    """Lists strictly the current admin's own private assistant conversations (never mixed across admins)."""
    rows = db.execute(
        sqlt("""
            SELECT
                t.id,
                t.admin_id,
                COALESCE(NULLIF(TRIM(a.full_name), ''), NULLIF(TRIM(a.email), ''), 'Admin') AS admin_name,
                COALESCE(
                    NULLIF(TRIM(p.avatar_url), ''),
                    (SELECT u.avatar_path FROM saas_app.users u WHERE LOWER(u.email) = LOWER(a.email) AND NULLIF(TRIM(u.avatar_path), '') IS NOT NULL LIMIT 1)
                ) AS admin_avatar,
                t.title,
                t.created_at,
                t.updated_at,
                COUNT(m.id) AS msg_count,
                (
                    SELECT m2.content
                    FROM saas_app.admin_assistant_messages m2
                    WHERE m2.thread_id = t.id
                    ORDER BY m2.created_at DESC
                    LIMIT 1
                ) AS last_preview,
                (
                    SELECT COALESCE(NULLIF(TRIM(a2.full_name), ''), NULLIF(TRIM(a2.email), ''), 'Admin')
                    FROM saas_app.admin_assistant_messages m3
                    LEFT JOIN saas_app.admins a2 ON a2.id = m3.admin_id
                    WHERE m3.thread_id = t.id AND m3.role = 'user'
                    ORDER BY m3.created_at DESC
                    LIMIT 1
                ) AS last_admin_name
            FROM saas_app.admin_assistant_threads t
            LEFT JOIN saas_app.admins a ON a.id = t.admin_id
            LEFT JOIN saas_app.admin_ui_preferences p ON p.admin_id = t.admin_id
            LEFT JOIN saas_app.admin_assistant_messages m ON m.thread_id = t.id
            WHERE t.organization_id = :oid AND t.admin_id = :aid
            GROUP BY t.id, t.admin_id, a.full_name, a.email, p.avatar_url, t.title, t.created_at, t.updated_at
            ORDER BY t.updated_at DESC
            LIMIT :lim
        """),
        {"oid": org_id, "aid": current_admin_id, "lim": limit},
    ).fetchall()
    out = []
    for r in rows:
        is_mine = str(r.admin_id or "") == str(current_admin_id or "")
        out.append({
            "id": r.id,
            "title": r.title or "",
            "admin_id": r.admin_id,
            "admin_name": r.admin_name or "Admin",
            "admin_avatar": r.admin_avatar or None,
            "last_admin_name": r.last_admin_name or r.admin_name or "Admin",
            "is_mine": is_mine,
            "can_manage": bool(is_mine or is_super),
            "created_at": (r.created_at.isoformat() + "Z") if r.created_at else None,
            "updated_at": (r.updated_at.isoformat() + "Z") if r.updated_at else None,
            "message_count": int(r.msg_count or 0),
            "preview": (str(r.last_preview or "").replace("\n", " ")[:90]),
        })
    return out


def _get_thread_messages(db: Session, org_id: str, current_admin_id: str, thread_id: str, limit: int = 120) -> List[dict]:
    rows = db.execute(
        sqlt("""
            SELECT
                m.id,
                m.admin_id,
                COALESCE(NULLIF(TRIM(a.full_name), ''), NULLIF(TRIM(a.email), ''), 'Admin') AS admin_name,
                COALESCE(
                    NULLIF(TRIM(p.avatar_url), ''),
                    (SELECT u.avatar_path FROM saas_app.users u WHERE LOWER(u.email) = LOWER(a.email) AND NULLIF(TRIM(u.avatar_path), '') IS NOT NULL LIMIT 1)
                ) AS admin_avatar,
                m.role,
                m.content,
                m.meta,
                m.created_at
            FROM saas_app.admin_assistant_messages m
            LEFT JOIN saas_app.admins a ON a.id = m.admin_id
            LEFT JOIN saas_app.admin_ui_preferences p ON p.admin_id = m.admin_id
            WHERE m.organization_id = :oid AND m.thread_id = :tid
            ORDER BY m.created_at ASC
            LIMIT :lim
        """),
        {"oid": org_id, "tid": thread_id, "lim": limit},
    ).fetchall()
    # Lookup latest real quote draft (NEVER chat_memory / recent_location!) so legacy preview cards open the exact PDF
    latest_draft_id = None
    try:
        dr = db.execute(
            sqlt(
                "SELECT id FROM saas_app.voice_quote_drafts "
                "WHERE organization_id = :oid AND status IN ('pending_confirm', 'created_draft') "
                "AND (group_id = :g1 OR group_id LIKE :g2 OR group_id LIKE :g3) "
                "ORDER BY updated_at DESC LIMIT 1"
            ),
            {
                "oid": org_id,
                "g1": f"web:{org_id}:thread:{thread_id}",
                "g2": f"web:{org_id}:%:{thread_id}",
                "g3": f"web:%:{thread_id}",
            },
        ).fetchone()
        if dr and dr.id:
            latest_draft_id = str(dr.id)
    except Exception:
        pass

    out = []
    for r in rows:
        meta_d = dict(r.meta or {}) if isinstance(r.meta, dict) else {}
        if (
            r.role == "assistant"
            and latest_draft_id
            and ("VERIFICĂ DEVIZUL" in str(r.content or "") or "VERIFICĂ COMANDA" in str(r.content or ""))
            and isinstance(meta_d.get("actions"), list)
            and not any(a.get("preview_draft_id") for a in meta_d["actions"] if isinstance(a, dict))
        ):
            meta_d["actions"] = [
                {"label": "Voir PDF", "preview_draft_id": latest_draft_id, "icon": "file", "variant": "secondary"},
                *meta_d["actions"],
            ]
        a_name = str(r.admin_name or meta_d.get("author_name") or "Admin")
        out.append({
            "id": r.id,
            "admin_id": r.admin_id,
            "admin_name": a_name,
            "admin_avatar": getattr(r, "admin_avatar", None) or None,
            "is_mine": str(r.admin_id or "") == str(current_admin_id or ""),
            "role": r.role,
            "content": r.content,
            "meta": meta_d,
            "created_at": (r.created_at.isoformat() + "Z") if r.created_at else None,
        })
    _enrich_messages_wo_controls(db, org_id, out)
    return out


def _save_web_message(
    db: Session,
    org_id: str,
    admin_id: str,
    thread_id: str,
    role: str,
    content: str,
    meta: Optional[dict] = None,
    admin_name: str = "Admin",
) -> dict:
    msg_id = str(uuid.uuid4())
    now_dt = datetime.utcnow()
    meta_dict = dict(meta or {})
    if admin_name and not meta_dict.get("author_name"):
        meta_dict["author_name"] = admin_name
    db.execute(
        sqlt(
            "INSERT INTO saas_app.admin_assistant_messages "
            "(id, organization_id, admin_id, thread_id, role, content, meta, created_at) "
            "VALUES (:id, :oid, :aid, :tid, :role, :content, CAST(:meta AS jsonb), :dt)"
        ),
        {
            "id": msg_id,
            "oid": org_id,
            "aid": admin_id,
            "tid": thread_id,
            "role": role,
            "content": content,
            "meta": json.dumps(meta_dict, ensure_ascii=False),
            "dt": now_dt,
        },
    )
    db.execute(
        sqlt("UPDATE saas_app.admin_assistant_threads SET updated_at = :dt WHERE id = :tid"),
        {"dt": now_dt, "tid": thread_id},
    )
    db.commit()
    return {
        "id": msg_id,
        "thread_id": thread_id,
        "admin_id": admin_id,
        "admin_name": admin_name,
        "is_mine": True,
        "role": role,
        "content": content,
        "meta": meta_dict,
        "created_at": now_dt.isoformat() + "Z",
    }


@router.get("/threads")
def list_assistant_threads(
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    from app.services.voice_quote_service import get_active_ai_model_info, get_active_team_names
    from app.services.voice_assistant_skills import resolve_admin_first_name

    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    _ensure_assistant_chat_tables(db)
    _migrate_orphan_messages_if_any(db, org_id, admin_id)
    threads = _list_threads(db, org_id, admin_id, is_super=_is_super_admin(current_admin))

    admin_full = _admin_display_name(current_admin)
    model_info = get_active_ai_model_info()
    return {
        "threads": threads,
        "current_admin_id": admin_id,
        "current_admin_name": admin_full,
        "admin_name": resolve_admin_first_name(admin_full),
        "teams": get_active_team_names(db, org_id),
        **model_info,
    }


@router.post("/threads")
def create_assistant_thread(
    payload: Optional[ThreadCreatePayload] = None,
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    _ensure_assistant_chat_tables(db)
    thread = _create_thread_row(
        db,
        org_id,
        admin_id,
        admin_name=_admin_display_name(current_admin),
        title=(payload.title if payload and payload.title else ""),
    )
    return {"thread": thread}


@router.get("/threads/{thread_id}/messages")
def get_assistant_thread_messages(
    thread_id: str,
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    _ensure_assistant_chat_tables(db)
    row = db.execute(
        sqlt("""
            SELECT
                t.id,
                t.admin_id,
                COALESCE(NULLIF(TRIM(a.full_name), ''), NULLIF(TRIM(a.email), ''), 'Admin') AS admin_name,
                t.title,
                t.created_at,
                t.updated_at
            FROM saas_app.admin_assistant_threads t
            LEFT JOIN saas_app.admins a ON a.id = t.admin_id
            WHERE t.id = :tid AND t.organization_id = :oid AND t.admin_id = :aid
        """),
        {"tid": thread_id, "oid": org_id, "aid": admin_id},
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Conversation not found")

    msgs = _get_thread_messages(db, org_id, admin_id, thread_id)
    is_mine = str(row.admin_id or "") == admin_id
    return {
        "thread": {
            "id": row.id,
            "admin_id": row.admin_id,
            "admin_name": row.admin_name or "Admin",
            "is_mine": is_mine,
            "can_manage": bool(is_mine or _is_super_admin(current_admin)),
            "title": row.title or "",
            "created_at": (row.created_at.isoformat() + "Z") if row.created_at else None,
            "updated_at": (row.updated_at.isoformat() + "Z") if row.updated_at else None,
        },
        "messages": msgs,
    }


@router.patch("/threads/{thread_id}")
def rename_assistant_thread(
    thread_id: str,
    payload: ThreadRenamePayload,
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    clean_title = (payload.title or "").strip()[:150]
    if not clean_title:
        raise HTTPException(status_code=422, detail="Title cannot be empty")

    _ensure_assistant_chat_tables(db)
    res = db.execute(
        sqlt(
            "UPDATE saas_app.admin_assistant_threads SET title = :title, updated_at = NOW() "
            "WHERE id = :tid AND organization_id = :oid AND admin_id = :aid"
        ),
        {"title": clean_title, "tid": thread_id, "oid": org_id, "aid": admin_id},
    )
    db.commit()
    if res.rowcount == 0:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return {"id": thread_id, "title": clean_title}


@router.delete("/threads/{thread_id}")
def delete_assistant_thread(
    thread_id: str,
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    _ensure_assistant_chat_tables(db)
    t_row = db.execute(
        sqlt("SELECT admin_id FROM saas_app.admin_assistant_threads WHERE id = :tid AND organization_id = :oid AND admin_id = :aid"),
        {"tid": thread_id, "oid": org_id, "aid": admin_id},
    ).fetchone()
    if not t_row:
        raise HTTPException(status_code=404, detail="Conversation not found")

    db.execute(
        sqlt("DELETE FROM saas_app.admin_assistant_attachments WHERE thread_id = :tid AND organization_id = :oid"),
        {"tid": thread_id, "oid": org_id},
    )
    db.execute(
        sqlt("DELETE FROM saas_app.admin_assistant_messages WHERE thread_id = :tid AND organization_id = :oid"),
        {"tid": thread_id, "oid": org_id},
    )
    db.execute(
        sqlt("DELETE FROM saas_app.admin_assistant_threads WHERE id = :tid AND organization_id = :oid"),
        {"tid": thread_id, "oid": org_id},
    )
    try:
        db.execute(
            sqlt("DELETE FROM saas_app.voice_quote_drafts WHERE group_id LIKE :pat1 OR group_id = :pat2 OR group_id LIKE :pat3"),
            {"pat1": f"web:{org_id}:%:{thread_id}", "pat2": f"web:{org_id}:thread:{thread_id}", "pat3": f"web:%:{thread_id}"},
        )
    except Exception:
        pass
    db.commit()
    return {"status": "deleted", "id": thread_id}


def _get_admin_ui_prefs(db: Session, admin_id: str) -> dict:
    """Returns per-admin persistent UI preferences (ui_language & assistant_auto_speak) synced across Mac/iPhone/iPad."""
    if not admin_id:
        return {"ui_language": None, "assistant_auto_speak": None}
    try:
        row = db.execute(
            sqlt(
                "SELECT ui_language, assistant_auto_speak "
                "FROM saas_app.admin_ui_preferences WHERE admin_id = :aid"
            ),
            {"aid": admin_id},
        ).fetchone()
        if not row:
            return {"ui_language": None, "assistant_auto_speak": None}
        lang = str(row.ui_language or "").strip().lower()[:2]
        return {
            "ui_language": lang if lang in _VALID_UI_LANGS else None,
            "assistant_auto_speak": (bool(row.assistant_auto_speak) if row.assistant_auto_speak is not None else None),
        }
    except Exception as e:
        logger.debug(f"[AdminAssistant] get prefs fallback: {e}")
        return {"ui_language": None, "assistant_auto_speak": None}


@router.get("/preferences")
def get_admin_preferences(
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    admin_id = str(getattr(current_admin, "id", "") or "")
    _ensure_assistant_chat_tables(db)
    return _get_admin_ui_prefs(db, admin_id)


@router.put("/preferences")
def update_admin_preferences(
    payload: AdminPreferencesPayload,
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id or not admin_id:
        raise HTTPException(status_code=400, detail="Admin context missing")

    _ensure_assistant_chat_tables(db)
    clean_lang: Optional[str] = None
    if payload.ui_language is not None:
        cand = str(payload.ui_language).strip().lower()[:2]
        if cand in _VALID_UI_LANGS:
            clean_lang = cand

    auto_speak_val = payload.assistant_auto_speak if isinstance(payload.assistant_auto_speak, bool) else None

    db.execute(
        sqlt("""
            INSERT INTO saas_app.admin_ui_preferences (admin_id, organization_id, ui_language, assistant_auto_speak, updated_at)
            VALUES (:aid, :oid, :lang, :auto_speak, NOW())
            ON CONFLICT (admin_id) DO UPDATE SET
                organization_id = EXCLUDED.organization_id,
                ui_language = COALESCE(EXCLUDED.ui_language, saas_app.admin_ui_preferences.ui_language),
                assistant_auto_speak = COALESCE(EXCLUDED.assistant_auto_speak, saas_app.admin_ui_preferences.assistant_auto_speak),
                updated_at = NOW()
        """),
        {"aid": admin_id, "oid": org_id, "lang": clean_lang, "auto_speak": auto_speak_val},
    )
    db.commit()
    return _get_admin_ui_prefs(db, admin_id)


@router.get("/history")
def get_assistant_history(
    limit: int = 50,
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    """Returns organization-shared conversation threads + messages of the most recent thread."""
    from app.services.voice_quote_service import get_active_ai_model_info, get_active_team_names
    from app.services.voice_assistant_skills import resolve_admin_first_name

    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    _ensure_assistant_chat_tables(db)
    _migrate_orphan_messages_if_any(db, org_id, admin_id)
    threads = _list_threads(db, org_id, admin_id, is_super=_is_super_admin(current_admin))
    active_thread = threads[0] if threads else None
    messages = _get_thread_messages(db, org_id, admin_id, active_thread["id"], limit=limit) if active_thread else []
    prefs = _get_admin_ui_prefs(db, admin_id)

    admin_full = _admin_display_name(current_admin)
    model_info = get_active_ai_model_info()
    return {
        "threads": threads,
        "active_thread_id": active_thread["id"] if active_thread else None,
        "messages": messages,
        "preferences": prefs,
        "current_admin_id": admin_id,
        "current_admin_name": admin_full,
        "admin_name": resolve_admin_first_name(admin_full),
        "teams": get_active_team_names(db, org_id),
        **model_info,
    }


@router.delete("/history")
def clear_assistant_history(
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    _ensure_assistant_chat_tables(db)
    db.execute(
        sqlt("DELETE FROM saas_app.admin_assistant_messages WHERE organization_id = :oid AND admin_id = :aid"),
        {"oid": org_id, "aid": admin_id},
    )
    db.execute(
        sqlt("DELETE FROM saas_app.admin_assistant_threads WHERE organization_id = :oid AND admin_id = :aid"),
        {"oid": org_id, "aid": admin_id},
    )
    try:
        db.execute(
            sqlt("DELETE FROM saas_app.voice_quote_drafts WHERE group_id LIKE :pfx"),
            {"pfx": f"web:{org_id}:{admin_id}%"},
        )
    except Exception:
        pass
    db.commit()
    return {"status": "cleared"}


@router.get("/drafts/{draft_id}/preview-pdf")
async def preview_assistant_draft_pdf(
    draft_id: str,
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    """Generates an official 1:1 preview PDF for a pending assistant draft (ZERO DB writes, ZERO DEV sequence consumed)."""
    from types import SimpleNamespace
    from app.models import WorkOrder, Client
    from app.services.pdf_generator import generate_quote_pdf
    from app.services.voice_quote_service import (
        match_existing_client,
        compute_draft_pricing_and_volumes,
    )

    org_id = str(getattr(current_admin, "organization_id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    row = db.execute(
        sqlt(
            "SELECT id, status, work_order_id, extracted_data "
            "FROM saas_app.voice_quote_drafts "
            "WHERE id = :did AND organization_id = :oid AND status IN ('pending_confirm', 'created_draft', 'cancelled')"
        ),
        {"did": draft_id, "oid": org_id},
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Draft not found")

    pdf_path = None
    filename = "Apercu_Devis.pdf"

    if row.work_order_id:
        wo_real = db.query(WorkOrder).filter(
            WorkOrder.id == row.work_order_id,
            WorkOrder.organization_id == org_id,
        ).first()
        if wo_real:
            cl_real = db.query(Client).filter(Client.id == wo_real.client_id).first() if wo_real.client_id else None
            pdf_path = await generate_quote_pdf(wo_real, cl_real)
            qno = wo_real.quote_number or "Devis"
            filename = f"Devis_{qno}.pdf"

    if not pdf_path:
        ddata = dict(row.extracted_data or {}) if isinstance(row.extracted_data, dict) else {}
        matched_client, _ = match_existing_client(db, org_id, ddata)
        dist_km = float(ddata.get("distance_km") or 0.0)
        summary_num, volumes, prices_dict = compute_draft_pricing_and_volumes(db, org_id, ddata, matched_client, dist_km)

        c_name = ((matched_client.name if matched_client else None) or ddata.get("client_name") or "Client").strip()
        c_email = ddata.get("client_email") or (matched_client.email if matched_client else "") or ""
        c_phone = ddata.get("client_phone") or (matched_client.phone if matched_client else "") or ""
        c_type = ddata.get("client_type") or (matched_client.client_type if matched_client and matched_client.client_type else "fizica")
        c_lang = str(ddata.get("client_language") or (matched_client.preferred_language if matched_client else None) or "fr").lower()[:2]
        if c_lang not in ("fr", "nl", "en", "de"):
            c_lang = "fr"

        temp_wo = SimpleNamespace(
            id=f"draft-{str(draft_id)[:8]}",
            organization_id=org_id,
            quote_number="APERÇU",
            invoice_number=None,
            is_quote=True,
            is_invoiced=False,
            work_type=ddata.get("work_type") or "new",
            client_type=c_type,
            client_id=matched_client.id if matched_client else None,
            client_name=c_name,
            client_email=c_email,
            client_phone=c_phone,
            client_language=c_lang,
            site_address=ddata.get("resolved_address") or ddata.get("site_address") or "",
            approximate_date=ddata.get("approximate_date"),
            start_date=None,
            volumes=volumes,
            prices=prices_dict,
            estimated_price=str(summary_num.get("total_net") or 0),
            route_distance_km=round(dist_km * 2.0, 1) if dist_km > 0 else 0,
            proforma_data=None,
            proforma_issued_at=datetime.utcnow(),
            created_at=datetime.utcnow(),
            final_client_signature=None,
            client_signature=None,
            final_confirmed_at=None,
            confirmed_at=None,
        )
        pdf_path = await generate_quote_pdf(temp_wo, matched_client)

    if not pdf_path or not os.path.exists(pdf_path):
        raise HTTPException(status_code=500, detail="Impossible de générer l'aperçu PDF")

    try:
        with open(pdf_path, "rb") as f:
            pdf_bytes = f.read()
    finally:
        try:
            os.remove(pdf_path)
        except Exception:
            pass

    safe_fn = re.sub(r"[^A-Za-z0-9._-]", "_", filename)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{safe_fn}"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/message")
async def send_assistant_message(
    text: Optional[str] = Form(default=""),
    thread_id: Optional[str] = Form(default=""),
    latitude: Optional[float] = Form(default=None),
    longitude: Optional[float] = Form(default=None),
    quoted_text: Optional[str] = Form(default=""),
    audio: Optional[UploadFile] = File(default=None),
    image: Optional[UploadFile] = File(default=None),
    images: List[UploadFile] = File(default=[]),
    document: Optional[UploadFile] = File(default=None),
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    """
    Multimodal Admin AI Assistant endpoint bound to a specific conversation thread.
    Automatically creates a new thread if `thread_id` is omitted, and auto-titles empty threads.
    """
    from app.services.voice_quote_service import (
        _ACTIVE_CHANNEL_TRANSPORT,
        ensure_voice_quote_schema,
        get_active_ai_model_info,
        get_active_team_names,
        handle_voice_quote_group_message,
    )

    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    ensure_voice_quote_schema(db)
    _ensure_assistant_chat_tables(db)

    clean_text = (text or "").strip()
    audio_bytes: Optional[bytes] = None
    audio_mime: Optional[str] = None
    image_bytes: Optional[bytes] = None
    image_mime: Optional[str] = None
    doc_bytes: Optional[bytes] = None
    doc_mime: Optional[str] = None
    doc_filename: str = "document.pdf"

    if audio is not None:
        raw_a = await audio.read()
        if raw_a:
            audio_bytes = raw_a
            ct = (audio.content_type or "").lower()
            if "mp4" in ct or "m4a" in ct or "aac" in ct:
                audio_mime = "audio/mp4"
            elif "mpeg" in ct or "mp3" in ct:
                audio_mime = "audio/mpeg"
            elif "wav" in ct:
                audio_mime = "audio/wav"
            elif "webm" in ct:
                audio_mime = "audio/webm"
            else:
                audio_mime = "audio/ogg"

    uploaded_images: List[tuple] = []
    raw_img_uploads: List[UploadFile] = []
    if images:
        raw_img_uploads = [u for u in images if u is not None]
    elif image is not None:
        raw_img_uploads = [image]

    for img_up in raw_img_uploads[:10]:
        raw_i = await img_up.read()
        if not raw_i:
            continue
        ct = (img_up.content_type or "").lower()
        if "png" in ct:
            im_m = "image/png"
        elif "webp" in ct:
            im_m = "image/webp"
        else:
            im_m = "image/jpeg"
        im_fn = getattr(img_up, "filename", None) or "photo.jpg"
        uploaded_images.append((raw_i, im_m, im_fn))

    if uploaded_images:
        image_bytes = uploaded_images[0][0]
        image_mime = uploaded_images[0][1]

    if document is not None:
        raw_d = await document.read()
        if raw_d:
            doc_bytes = raw_d
            doc_filename = getattr(document, "filename", None) or "document.pdf"
            ct_d = (document.content_type or "").lower()
            ext_d = doc_filename.lower().rsplit(".", 1)[-1] if "." in doc_filename else ""
            if "pdf" in ct_d or ext_d == "pdf":
                doc_mime = "application/pdf"
            elif "csv" in ct_d or ext_d == "csv":
                doc_mime = "text/csv"
            elif "plain" in ct_d or ext_d == "txt":
                doc_mime = "text/plain"
            elif ct_d:
                doc_mime = ct_d
            else:
                doc_mime = "application/octet-stream"

    has_gps = latitude is not None and longitude is not None
    if not clean_text and not audio_bytes and not image_bytes and not doc_bytes and not has_gps:
        raise HTTPException(status_code=422, detail="Empty assistant message")

    admin_full = _admin_display_name(current_admin)

    # Resolve or create the current admin's own private conversation thread (never shared across admins)
    active_tid = (thread_id or "").strip()
    thread_title = ""
    if active_tid:
        t_row = db.execute(
            sqlt(
                "SELECT id, title FROM saas_app.admin_assistant_threads "
                "WHERE id = :tid AND organization_id = :oid AND admin_id = :aid"
            ),
            {"tid": active_tid, "oid": org_id, "aid": admin_id},
        ).fetchone()
        if t_row:
            thread_title = str(t_row.title or "")
        else:
            active_tid = ""

    if not active_tid:
        created_t = _create_thread_row(db, org_id, admin_id, admin_name=admin_full, title="")
        active_tid = created_t["id"]
        thread_title = ""

    # Keep group_id well under VARCHAR(120) (49 chars: "web:<8-char-admin>:<36-char-thread>") while staying 100% admin-isolated
    web_group_key = f"web:{admin_id[:8]}:{active_tid}"
    team_names = get_active_team_names(db, org_id)

    raw_data: Dict[str, Any] = {}
    if (quoted_text or "").strip():
        raw_data["quotedMsg"] = {"body": quoted_text.strip()[:260]}

    user_meta: Dict[str, Any] = {"author_name": admin_full}
    extra_media_images = None
    if has_gps and not clean_text and not audio_bytes and not image_bytes:
        message_type = "location"
        raw_data["location"] = {"latitude": float(latitude), "longitude": float(longitude)}
        user_display = f"GPS ({float(latitude):.5f}, {float(longitude):.5f})"
        user_meta["attachment_type"] = "location"
        media_bytes = None
        media_mime = None
    elif audio_bytes:
        message_type = "ptt"
        user_display = clean_text or "Mesaj vocal"
        user_meta["attachment_type"] = "audio"
        media_bytes = audio_bytes
        media_mime = audio_mime
        if uploaded_images:
            saved_atts = []
            for idx_img, (raw_i, im_m, im_fn) in enumerate(uploaded_images, 1):
                saved_one = _save_assistant_attachment(
                    db, org_id, active_tid, "image", im_fn or f"photo_{idx_img}.jpg", im_m, raw_i
                )
                if saved_one:
                    saved_atts.append(saved_one)
            if saved_atts:
                user_meta["attachment"] = saved_atts[0]
                user_meta["attachments"] = saved_atts
            extra_media_images = [(raw_i, im_m) for (raw_i, im_m, _) in uploaded_images]
    elif doc_bytes:
        message_type = "document"
        user_display = clean_text or ""
        user_meta["attachment_type"] = "document"
        saved_doc_att = _save_assistant_attachment(
            db, org_id, active_tid, "document", doc_filename, doc_mime or "application/pdf", doc_bytes
        )
        if saved_doc_att:
            user_meta["attachment"] = saved_doc_att
        # Gemini 3.1 Pro natively reads application/pdf, text/plain, text/csv via inline_data!
        if (doc_mime or "") in ("application/pdf", "text/plain", "text/csv"):
            media_bytes = doc_bytes
            media_mime = doc_mime
        else:
            # Extract text cleanly if possible, otherwise describe filename for AI context
            media_bytes = None
            media_mime = None
            if not clean_text:
                clean_text = f"Am atașat fișierul {doc_filename}."
    elif image_bytes:
        message_type = "image"
        user_display = clean_text or ""
        user_meta["attachment_type"] = "image"
        saved_atts = []
        for idx_img, (raw_i, im_m, im_fn) in enumerate(uploaded_images, 1):
            saved_one = _save_assistant_attachment(
                db, org_id, active_tid, "image", im_fn or f"photo_{idx_img}.jpg", im_m, raw_i
            )
            if saved_one:
                saved_atts.append(saved_one)
        if saved_atts:
            user_meta["attachment"] = saved_atts[0]
            user_meta["attachments"] = saved_atts
        media_bytes = image_bytes
        media_mime = image_mime
        extra_media_images = [(raw_i, im_m) for (raw_i, im_m, _) in uploaded_images[1:]]
    else:
        message_type = "chat"
        user_display = clean_text
        media_bytes = None
        media_mime = None
        extra_media_images = None

    captured: List[dict] = []
    transport_state: Dict[str, Any] = {
        "channel": "web",
        "last_model": None,
        "last_transcript": None,
    }

    def _cap_text(_gid: str, body_text: str) -> bool:
        captured.append({"kind": "text", "content": str(body_text or "")})
        return True

    def _cap_doc(_gid: str, pdf_path: str, filename: str, caption: str) -> bool:
        pdf_bytes_val = None
        try:
            if pdf_path and os.path.isfile(pdf_path):
                with open(pdf_path, "rb") as pf:
                    pdf_bytes_val = pf.read()
        except Exception as pe:
            logger.warning(f"[AdminAssistant] Could not read generated PDF {pdf_path}: {pe}")
        captured.append({
            "kind": "document",
            "content": str(caption or ""),
            "filename": str(filename or "Devis.pdf"),
            "pdf_path": str(pdf_path or ""),
            "pdf_bytes": pdf_bytes_val,
        })
        return True

    def _cap_image(_gid: str, img_bytes_val: bytes, mime_t: str, filename: str, caption: str) -> bool:
        captured.append({
            "kind": "image",
            "content": str(caption or ""),
            "filename": str(filename or "image.jpg"),
            "mime_type": str(mime_t or "image/jpeg"),
            "image_bytes": img_bytes_val,
        })
        return True

    def _cap_vcard(_gid: str, full_name: str, phone: str, email: Optional[str] = None, address: Optional[str] = None) -> bool:
        captured.append({
            "kind": "contact",
            "content": f"Contact: {full_name} ({phone})",
            "contact": {"name": full_name, "phone": phone, "email": email, "address": address},
        })
        return True

    transport_state["send_text"] = _cap_text
    transport_state["send_document"] = _cap_doc
    transport_state["send_image"] = _cap_image
    transport_state["send_vcard"] = _cap_vcard

    effective_ai_body = clean_text
    if len(uploaded_images) > 1 and not effective_ai_body:
        effective_ai_body = (
            f"Am atașat {len(uploaded_images)} poze/printscreen-uri. "
            "Dacă sunt lucrări separate (ex. Wappy) și/sau un printscreen cu ordinea lor, "
            "extrage fiecare lucrare separat în ordinea din listă și arată-mi previzualizarea înainte de a crea ceva. "
            "Dacă e o listă de ordine pentru lucrări existente, propune ordinea pentru confirmare."
        )
    elif (doc_bytes or image_bytes) and not effective_ai_body:
        effective_ai_body = (
            "Analizează planul / documentul / imaginea atașată, extrage toate suprafețele (m²), "
            "grosimile (cm), datele clientului și adresa din Belgia, și pregătește devizul."
        )

    token = _ACTIVE_CHANNEL_TRANSPORT.set(transport_state)
    res_obj: Optional[dict] = None
    try:
        res_obj = await handle_voice_quote_group_message(
            db=db,
            group_id=web_group_key,
            sender_phone=f"web:{admin_id}",
            sender_name=admin_full,
            body=effective_ai_body,
            media_url="",
            message_type=message_type,
            raw_data=raw_data,
            override_org_id=org_id,
            override_media_bytes=media_bytes,
            override_media_mime=media_mime,
            override_extra_images=extra_media_images,
        )
    except Exception as exc:
        logger.error(f"[AdminAssistant] Pipeline error: {exc}", exc_info=True)
        captured.append({"kind": "text", "content": f"Eroare temporară la procesare: {str(exc)[:140]}"})
    finally:
        _ACTIVE_CHANNEL_TRANSPORT.reset(token)

    _GENERIC_TITLES = {"", "message vocal", "mesaj vocal", "voice message", "nouvelle conversation", "conversație nouă"}
    if audio_bytes and transport_state.get("last_transcript"):
        tr_clean = str(transport_state["last_transcript"]).strip()
        if tr_clean and tr_clean.lower() not in _GENERIC_TITLES:
            user_meta["transcript"] = tr_clean
            if not clean_text:
                user_display = tr_clean

    # Auto-title thread from the first real user prompt / voice transcript (replaces generic "Message vocal"!)
    if (thread_title or "").strip().lower() in _GENERIC_TITLES:
        title_source = ""
        if (user_display or "").strip().lower() not in _GENERIC_TITLES:
            title_source = user_display
        elif captured:
            first_reply = str(captured[0].get("content") or "")
            m_dev = re.search(r"\bDEV\d{4}-\d{3,5}\b", first_reply)
            if m_dev:
                title_source = f"Deviz {m_dev.group(0)}"
            else:
                first_line = re.sub(r"[*_`#]", "", first_reply.splitlines()[0] if first_reply.splitlines() else "").strip()
                title_source = first_line
        auto_t = _auto_title_from_text(title_source)
        if auto_t and auto_t.lower() not in _GENERIC_TITLES:
            thread_title = auto_t
            db.execute(
                sqlt("UPDATE saas_app.admin_assistant_threads SET title = :title, updated_at = NOW() WHERE id = :tid"),
                {"title": thread_title, "tid": active_tid},
            )
            db.commit()

    saved_user = _save_web_message(
        db, org_id, admin_id, active_tid, "user", user_display, meta=user_meta, admin_name=admin_full
    )

    if not captured:
        if transport_state.get("ai_error_code") == 402:
            captured.append({
                "kind": "text",
                "content": "Creditele Google AI Studio sunt epuizate (HTTP 402). Reîncarcă proiectul în https://aistudio.google.com/spend ca să revină comenzile vocale și pozele — butoanele rapide din aplicație funcționează în continuare fără Gemini.",
            })
        elif transport_state.get("ai_error_code") in (401, 403):
            captured.append({
                "kind": "text",
                "content": f"Cheia Google Gemini API a fost respinsă (HTTP {transport_state.get('ai_error_code')}). Verifică variabila GEMINI_API_KEY în Railway.",
            })
        elif transport_state.get("rate_limited"):
            captured.append({
                "kind": "text",
                "content": "Google Gemini este momentan suprasolicitat (limită temporară de cereri / 429). Încearcă din nou în 15–30 de secunde — butoanele rapide de Planning, Briefing, Devize, Echipă și Calendar funcționează instant și fără Gemini.",
            })
        else:
            captured.append({
                "kind": "text",
                "content": "Nu am găsit o acțiune activă pentru mesajul ăsta — folosește butoanele rapide sau spune-mi numărul DEV / data.",
            })

    model_info = get_active_ai_model_info()
    used_model = transport_state.get("last_model") or model_info["active_model"]
    wo_id_res = (res_obj or {}).get("work_order_id") if isinstance(res_obj, dict) else None
    draft_id_res = (res_obj or {}).get("draft_id") if isinstance(res_obj, dict) else None

    ordered_team_items = _get_ordered_team_items(db, org_id)
    saved_replies: List[dict] = []
    for item in captured:
        c_text = item.get("content") or ""
        wo_controls = _build_wo_quick_controls(db, org_id, c_text, team_names, work_order_id=wo_id_res)
        a_meta: Dict[str, Any] = {
            "kind": item.get("kind", "text"),
            "model_used": used_model,
            "actions": _extract_web_actions(
                c_text,
                team_names,
                work_order_id=wo_id_res,
                draft_id=draft_id_res,
                has_wo_controls=bool(wo_controls),
                item_kind=item.get("kind", "text"),
                team_items=ordered_team_items,
            ),
        }
        if wo_controls:
            a_meta["wo_quick_controls"] = wo_controls
        if item.get("filename"):
            a_meta["filename"] = item["filename"]
        if item.get("pdf_bytes"):
            saved_pdf_att = _save_assistant_attachment(
                db,
                org_id,
                active_tid,
                "document",
                item.get("filename") or "Devis.pdf",
                "application/pdf",
                item["pdf_bytes"],
            )
            if saved_pdf_att:
                a_meta["attachment"] = saved_pdf_att
        if item.get("image_bytes"):
            saved_gen_img = _save_assistant_attachment(
                db,
                org_id,
                active_tid,
                "image",
                item.get("filename") or "image.jpg",
                item.get("mime_type") or "image/jpeg",
                item["image_bytes"],
            )
            if saved_gen_img:
                a_meta["attachment"] = saved_gen_img
        if item.get("contact"):
            a_meta["contact"] = item["contact"]
        if wo_id_res:
            a_meta["work_order_id"] = wo_id_res
        saved_replies.append(
            _save_web_message(db, org_id, admin_id, active_tid, "assistant", c_text, meta=a_meta, admin_name=admin_full)
        )

    return {
        "thread": {
            "id": active_tid,
            "admin_id": admin_id,
            "admin_name": admin_full,
            "title": thread_title,
            "updated_at": datetime.utcnow().isoformat() + "Z",
        },
        "threads": _list_threads(db, org_id, admin_id, is_super=_is_super_admin(current_admin)),
        "user_message": saved_user,
        "assistant_messages": saved_replies,
        **get_active_ai_model_info(),
    }


@router.get("/attachments/{attachment_id}")
def get_assistant_attachment(
    attachment_id: str,
    download: int = 0,
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    """Streams an authenticated chat photo or generated quote PDF inline or as download (admin-isolated)."""
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    admin_id = str(getattr(current_admin, "id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    _ensure_assistant_chat_tables(db)
    row = db.execute(
        sqlt(
            "SELECT a.filename, a.mime_type, a.data "
            "FROM saas_app.admin_assistant_attachments a "
            "LEFT JOIN saas_app.admin_assistant_threads t ON t.id = a.thread_id "
            "WHERE a.id = :id AND a.organization_id = :oid "
            "AND (a.thread_id IS NULL OR t.admin_id = :aid)"
        ),
        {"id": attachment_id, "oid": org_id, "aid": admin_id},
    ).fetchone()
    if not row or row.data is None:
        raise HTTPException(status_code=404, detail="Attachment not found")

    disp = "attachment" if download else "inline"
    safe_fn = re.sub(r'[^A-Za-z0-9._\- ]+', '_', str(row.filename or "document"))
    return Response(
        content=bytes(row.data),
        media_type=row.mime_type or "application/octet-stream",
        headers={
            "Content-Disposition": f'{disp}; filename="{safe_fn}"',
            "Cache-Control": "private, max-age=86400",
        },
    )


@router.post("/tts")
async def generate_assistant_tts(
    payload: TTSRequestPayload,
    current_admin=Depends(get_current_admin),
):
    """Generates studio-quality Neural spoken audio (ro-RO-AlinaNeural / fr-BE-CharlineNeural MP3, fallback Gemini TTS WAV)."""
    audio_bytes, media_type = await synthesize_speech_audio(payload.text, lang=payload.lang or "ro")
    if not audio_bytes:
        return Response(status_code=204)
    return Response(
        content=audio_bytes,
        media_type=media_type,
        headers={"Cache-Control": "no-store"},
    )


def draft_client_reply_with_gemini(
    db: Session,
    org_id: str,
    work_order_id: str,
    instruction: str = "",
    audio_bytes: Optional[bytes] = None,
    audio_mime: Optional[str] = None,
    target_lang: Optional[str] = None,
) -> dict:
    """
    Uses Gemini 3.1 Pro to:
      - Mode A (instruction or voice note provided): transcribe Romanian voice/text instruction and craft a polished,
        natural, accurate reply in the client's language (FR/NL/EN/DE/RO) + Romanian back-translation for verification.
      - Mode B (empty instruction): analyze the client's latest message(s) + WorkOrder context and propose 2 crisp,
        ready-to-send reply options in the client's language with Romanian summaries.
    """
    from app.models import WorkOrder, WorkOrderMessage, Organization
    from app.services.voice_quote_service import get_preferred_gemini_models

    wo = db.query(WorkOrder).filter(
        WorkOrder.id == work_order_id,
        WorkOrder.organization_id == org_id,
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")

    org = db.query(Organization).filter(Organization.id == org_id).first()
    org_name = (org.name if org and org.name else "Davide Chape")

    recent_msgs = (
        db.query(WorkOrderMessage)
        .filter(WorkOrderMessage.work_order_id == wo.id, WorkOrderMessage.message != "[reaction]")
        .order_by(WorkOrderMessage.created_at.desc())
        .limit(10)
        .all()
    )
    recent_msgs.reverse()

    eff_lang = (target_lang or getattr(wo, "client_language", None) or "fr").strip().lower()[:2]
    if eff_lang not in ("fr", "nl", "en", "de", "ro"):
        eff_lang = "fr"
    lang_names = {
        "fr": "français (Belgique)",
        "nl": "Nederlands (Vlaams / België)",
        "en": "English",
        "de": "Deutsch",
        "ro": "română",
    }
    lang_full = lang_names.get(eff_lang, "français (Belgique)")

    conv_lines = []
    for m in recent_msgs:
        who = "CLIENT" if m.sender == "client" else ("ADMIN" if m.sender == "admin" else "SISTEM")
        txt = str(m.message or "").strip()
        if txt:
            conv_lines.append(f"{who}: {txt[:320]}")
    conv_block = "\n".join(conv_lines) if conv_lines else "(niciun mesaj anterior)"

    vols = wo.volumes if isinstance(wo.volumes, list) else []
    m2_tot = sum(float(v.get("quantity") or 0) for v in vols if isinstance(v, dict)) or float(wo.actual_surface_m2 or 0)
    date_s = wo.start_date.strftime("%d.%m.%Y") if wo.start_date else "neprogramat"
    wo_ctx = (
        f"Firmă: {org_name} (șapă/chape + izolație PUR/EPS în Belgia)\n"
        f"Client: {wo.client_name or 'Client'} | Deviz: {wo.quote_number or wo.id[:8]} | Status: {wo.status}\n"
        f"Dată planificată: {date_s} ({wo.start_time or '08:00'}) | Suprafață: {m2_tot:g} m² | Adresă: {wo.site_address or '—'}\n"
        f"Limbă client: {lang_full} ({eff_lang.upper()})"
    )

    davide_chape_rules = (
        f"REGULI TEHNICE & DE MESERIE {org_name} (OBLIGATORIU):\n"
        f"- CE FACEM: EXCLUSIV Chape semi-uscată / șapă (grosime minimă ~5–6 cm, fibre Duramint, plasă metalică/treillis, folie PE/film PE, compatibilă încălzire în pardoseală), Isolation PUR (spumă poliuretanică pulverizată: aspirare, nivelare, șlefuire/ponçage, protecție) și Isolation EPS (izolație lichidă).\n"
        f"- CE NU FACEM: NU turnăm placă de beton armat (dalle en béton / béton armé / fundație garaj exterior), NU facem autonivelantă subțire (ragréage < 3–4 cm), NU montăm gresie (carrelage), NU facem zidărie/demolări/terasamente.\n"
        f"- INTERZISĂ PROMISIUNEA DE VIZITĂ: ESTE STRICT INTERZIS să propui automat „visite technique”, „passer sur place”, „rendez-vous sur chantier” sau deplasare pe șantier dacă adminul NU a cerut explicit asta!\n"
        f"- CALIFICARE ÎN CHAT: când cererea e neclară sau poate implica dalle en béton / ragréage / grosime necunoscută, pune 2–3 întrebări tehnice clare în chat (există deja placă de beton dedesubt? câți cm grosime sunt disponibili — minim 5–6 cm pentru șapă? poze cu șantierul? localitate / acces camion?).\n"
    )

    has_instruction = bool((instruction or "").strip() or audio_bytes)
    if has_instruction:
        prompt = (
            f"Ești asistentul de comunicare cu clienții și expert tehnic șapă/izolație pentru {org_name}.\n"
            f"Context lucrare:\n{wo_ctx}\n\n"
            f"{davide_chape_rules}\n"
            f"Ultimele mesaje din conversația cu clientul:\n{conv_block}\n\n"
            f"Administratorul (vorbitor de română) îți dă mai jos instrucțiunea (text sau mesaj vocal) despre CE vrea să îi răspundă clientului.\n"
            f"Sarcina ta:\n"
            f"1. Dacă e mesaj vocal, transcrie fidel ce a spus adminul în română.\n"
            f"2. Redactează un răspuns politicos, natural, clar și profesionist (stil firmă serioasă belgiană, fără salut exagerat dacă e conversație în curs, fără informații inventate și fără a promite vizite necerute!) în limba **{lang_full}**, folosind termenii corecți de șantier (`chape`, `dalle en béton`, `ragréage`, `isolation PUR/EPS`, `treillis`, `film PE`).\n"
            f"3. Oferă traducerea exactă înapoi în română (`reply_ro`) ca adminul să verifice 100% ce va trimite clientului.\n"
            f"4. Dacă adminul a scris ceva foarte dur/colocvial, reformulează diplomatic și profesionist și menționează scurt asta în `tech_note_ro` (altfel `null`).\n"
            f"Returnează STRICT JSON valid:\n"
            f'{{"transcript": "ce a dictat/scris adminul", "target_lang": "{eff_lang}", "tech_note_ro": "notă internă scurtă în română sau null", "reply_client": "mesajul final în {lang_full}", "reply_ro": "traducerea exactă în română"}}'
        )
        if (instruction or "").strip():
            prompt += f"\n\nInstrucțiunea adminului: {instruction.strip()}"
    else:
        prompt = (
            f"Ești asistentul de comunicare cu clienții și șeful de șantier virtual pentru {org_name}.\n"
            f"Context lucrare:\n{wo_ctx}\n\n"
            f"{davide_chape_rules}\n"
            f"Ultimele mesaje din conversația cu clientul:\n{conv_block}\n\n"
            f"Analizează atent ultimul mesaj al clientului:\n"
            f"- Verifică dacă cere ceva în afara domeniului {org_name} (ex: `chape pour recevoir un garage extérieur` → probabil **dalle en béton**; `égalisation d'une chape` → probabil **ragréage** subțire). Dacă există cea mai mică suspiciune tehnică, scrie un avertisment clar de 1–2 rânduri în `tech_note_ro` (ex: *\"Atenție: clientul cere probabil placă de beton (dalle) pentru garaj și/sau ragréage subțire — nu facem așa ceva, clarifică suportul și grosimea în cm înainte!\"*). Altfel pune `tech_note_ro: null`.\n"
            f"- Propune EXACT 2 variante diferite, concise, inteligente și realiste în limba **{lang_full}** (FĂRĂ a inventa prețuri/reduceri și FĂRĂ a promite „visite technique”!):\n"
            f"  1. Varianta 1: *Clarificare tehnică* — întrebări concrete în chat (placă de beton existentă? grosime în cm disponibilă — minim 5–6 cm pentru șapă? poze? adresă/comună?).\n"
            f"  2. Varianta 2: *Refuz politicos / alternativă strict șapă* (dacă cere servicii pe care nu le facem) SAU *Pas următor concret* (dacă e 100% lucrare de șapă/PUR/EPS).\n"
            f"Returnează STRICT JSON valid:\n"
            f'{{"target_lang": "{eff_lang}", "tech_note_ro": "avertisment tehnic scurt pentru admin în română sau null", "suggestions": [{{"label_ro": "titlu scurt max 4 cuvinte în română", "reply_client": "răspuns complet în {lang_full}", "reply_ro": "traducere în română"}}]}}'
        )

    gemini_key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    if not gemini_key:
        raise HTTPException(status_code=503, detail="GEMINI_API_KEY lipsește pe server")

    parts: List[dict] = [{"text": prompt}]
    if audio_bytes:
        parts.append({
            "inline_data": {
                "mime_type": audio_mime or "audio/webm",
                "data": base64.b64encode(audio_bytes).decode("utf-8"),
            }
        })

    models = get_preferred_gemini_models(gemini_key, prefer_pro=False)
    for model_name in models:
        try:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={gemini_key}"
            gen_cfg: Dict[str, Any] = {
                "temperature": 0.25,
                "responseMimeType": "application/json",
            }
            if model_name == "gemini-2.5-flash":
                gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}
            resp = httpx.post(
                url,
                json={
                    "contents": [{"parts": parts}],
                    "generationConfig": gen_cfg,
                },
                timeout=35.0,
            )
            if resp.status_code != 200:
                continue
            cands = resp.json().get("candidates") or []
            p_list = ((cands[0].get("content") or {}).get("parts") or []) if cands else []
            raw_json_txt = "".join(str(p.get("text") or "") for p in p_list).strip()
            raw_json_txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_json_txt, flags=re.IGNORECASE).strip()
            parsed = json.loads(raw_json_txt)
            if isinstance(parsed, dict):
                parsed["target_lang"] = eff_lang
                parsed["tech_note_ro"] = str(parsed.get("tech_note_ro") or "").strip() or None
                parsed["client_name"] = wo.client_name or "Client"
                parsed["quote_number"] = wo.quote_number
                parsed["work_order_id"] = wo.id
                parsed["model_used"] = model_name
                return parsed
        except Exception as e:
            logger.warning(f"[AdminAssistant] draft_client_reply {model_name} failed: {e}")

    raise HTTPException(status_code=502, detail="Nu am putut genera propunerea AI acum. Încearcă din nou.")


def send_admin_reply_to_client_chat(
    db: Session,
    org_id: str,
    work_order_id: str,
    reply_client_text: str,
    reply_ro_text: str = "",
    target_lang: str = "fr",
    sender_name: str = "Davide Chape",
) -> dict:
    """Persists an approved AI-drafted reply into `WorkOrderMessage` and sends it to the client's WhatsApp (with Email fallback)."""
    from app.models import WorkOrder, WorkOrderMessage, Client
    from app.services.whatsapp_service import send_chat_text_whatsapp

    wo = db.query(WorkOrder).filter(
        WorkOrder.id == work_order_id,
        WorkOrder.organization_id == org_id,
    ).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")

    clean_msg = str(reply_client_text or "").strip()
    if not clean_msg:
        raise HTTPException(status_code=422, detail="Empty reply message")

    cl = db.query(Client).filter(Client.id == wo.client_id).first() if wo.client_id else None
    to_phone = (wo.client_phone or (cl.phone if cl else "") or "").strip()
    to_email = (wo.client_email or (cl.email if cl else "") or "").strip()

    channel_used = "chat"
    wa_ok = False
    if to_phone:
        try:
            wa_res = send_chat_text_whatsapp(to_phone, clean_msg)
            wa_ok = bool(isinstance(wa_res, dict) and wa_res.get("success"))
            if wa_ok:
                channel_used = "whatsapp"
        except Exception as we:
            logger.warning(f"[AdminAssistant] WhatsApp client reply send failed: {we}")

    email_ok = False
    if not wa_ok and to_email:
        try:
            from app.services.email_service import send_chat_notification_email
            email_ok = bool(send_chat_notification_email(
                to_email,
                wo.client_name or "Client",
                clean_msg,
                wo.token,
                lang=(target_lang or wo.client_language or "fr")[:2],
            ))
            if email_ok:
                channel_used = "email"
        except Exception as ee:
            logger.warning(f"[AdminAssistant] Email client reply fallback failed: {ee}")

    translations_payload: Dict[str, Any] = {
        "_target_lang": "none",
        "_delivery_channel": channel_used,
        "_delivery_status": "sent" if (wa_ok or email_ok) else "chat_only",
        "_ai_assisted": True,
    }
    if reply_ro_text and reply_ro_text.strip() and reply_ro_text.strip().lower() != clean_msg.lower():
        translations_payload["ro"] = reply_ro_text.strip()

    new_msg = WorkOrderMessage(
        work_order_id=wo.id,
        sender="admin",
        sender_name=sender_name or "Davide Chape",
        message=clean_msg,
        is_read_by_admin=True,
        translations=translations_payload,
    )
    db.add(new_msg)
    db.commit()
    db.refresh(new_msg)

    try:
        import threading
        from app.services.whatsapp_service import send_admin_reply_log_whatsapp
        threading.Thread(
            target=send_admin_reply_log_whatsapp,
            kwargs={
                "client_name": wo.client_name or "Client",
                "admin_name": sender_name or "Davide Chape",
                "sent_text": clean_msg,
                "quote_number": wo.quote_number,
                "wo_id": wo.id,
                "translated_ro": reply_ro_text,
                "whatsapp_sent": wa_ok,
                "email_sent": email_ok,
            },
            daemon=True,
        ).start()
    except Exception:
        pass

    return {
        "id": new_msg.id,
        "work_order_id": wo.id,
        "client_name": wo.client_name or "Client",
        "quote_number": wo.quote_number,
        "channel": channel_used,
        "whatsapp_sent": wa_ok,
        "email_sent": email_ok,
        "message": clean_msg,
    }


class DayOrderGroupInput(BaseModel):
    team_id: Optional[str] = None
    work_order_ids: List[str] = []


class DayOrderSavePayload(BaseModel):
    date: str
    groups: List[DayOrderGroupInput] = []


@router.get("/day-order")
def api_get_day_order(
    date_str: str = Query(..., alias="date"),
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    """Returns active (non-completed, non-invoiced) jobs for a given date grouped by team for manual ▲/▼ ordering."""
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", str(date_str or "")):
        raise HTTPException(status_code=400, detail="Invalid date format (expected YYYY-MM-DD)")

    from datetime import date as _date
    from sqlalchemy import or_
    from app.models import WorkOrder, Team
    from app.services.voice_assistant_skills import get_local_today

    target_d = _date.fromisoformat(date_str)
    is_past = target_d < get_local_today()

    teams_all = db.query(Team).filter(
        Team.organization_id == org_id,
        Team.is_active == True,
    ).order_by(Team.name.asc()).all()
    team_by_id = {str(t.id): t for t in teams_all}
    ordered_t_ids: List[str] = []
    named_ids: List[str] = []
    num_ids: List[str] = []
    for t in teams_all:
        short_t = re.sub(r"^echip[aă]\s+", "", (t.name or "").strip(), flags=re.IGNORECASE).strip() or (t.name or "")
        if short_t.isdigit():
            num_ids.append(str(t.id))
        else:
            named_ids.append(str(t.id))
    ordered_t_ids = named_ids + num_ids

    wos = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.start_date == target_d,
        WorkOrder.status.notin_(["cancelled", "deleted", "completed"]),
        or_(WorkOrder.is_invoiced.is_(None), WorkOrder.is_invoiced == False),
    ).all()

    by_team: Dict[str, List[WorkOrder]] = {}
    for w in wos:
        key = str(w.assigned_team_id) if w.assigned_team_id else "__none__"
        by_team.setdefault(key, []).append(w)

    groups_out: List[dict] = []
    for tid in ordered_t_ids + [k for k in by_team.keys() if k != "__none__" and k not in ordered_t_ids] + (["__none__"] if "__none__" in by_team else []):
        items = by_team.get(tid) or []
        if not items:
            continue
        items.sort(key=lambda w: (str(w.start_time or "99:99"), str(w.quote_number or ""), str(w.id)))
        t_obj = team_by_id.get(tid)
        jobs_out = []
        for w in items:
            m2 = 0.0
            if isinstance(w.volumes, list):
                for v in w.volumes:
                    if isinstance(v, dict):
                        try:
                            m2 += float(v.get("quantity") or 0)
                        except (TypeError, ValueError):
                            pass
            cname = (w.client_name if w.client_name and w.client_name != "None" else (w.title or "Client")).strip()
            addr = re.sub(r",\s*(Belgi[eë]|Belgique|Belgium)\s*$", "", str(w.site_address or ""), flags=re.IGNORECASE).strip()
            jobs_out.append({
                "id": str(w.id),
                "quote_number": str(w.quote_number or ""),
                "client_name": cname,
                "site_address": addr,
                "start_time": str(w.start_time or ""),
                "m2": round(m2, 1),
            })
        groups_out.append({
            "team_id": None if tid == "__none__" else tid,
            "team_name": (t_obj.name if t_obj else "Neatribuită"),
            "team_color": (str(getattr(t_obj, "color", None) or "").strip() or "#8E8E93") if t_obj else "#8E8E93",
            "jobs": jobs_out,
        })

    return {
        "date": target_d.isoformat(),
        "date_display": target_d.strftime("%d.%m.%Y"),
        "is_past": is_past,
        "groups": groups_out,
    }


@router.post("/day-order")
def api_save_day_order(
    payload: DayOrderSavePayload,
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    """Saves manual ▲/▼ job order per team consecutively from 07:00 (07:00, 08:00, 09:00...). Blocks past dates & completed/invoiced WOs."""
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", str(payload.date or "")):
        raise HTTPException(status_code=400, detail="Invalid date format (expected YYYY-MM-DD)")

    from datetime import date as _date
    from app.models import WorkOrder
    from app.services.voice_assistant_skills import get_local_today

    target_d = _date.fromisoformat(payload.date)
    if target_d < get_local_today():
        raise HTTPException(status_code=400, detail="Cannot reorder past-date work orders from assistant")

    all_ids = [wid for grp in payload.groups for wid in (grp.work_order_ids or []) if wid]
    if not all_ids:
        return {"ok": True, "updated_count": 0}

    wos = db.query(WorkOrder).filter(
        WorkOrder.organization_id == org_id,
        WorkOrder.start_date == target_d,
        WorkOrder.id.in_(all_ids),
    ).all()
    wo_map = {str(w.id): w for w in wos}

    updated_cnt = 0
    for grp in payload.groups:
        hour = 7
        for wid in (grp.work_order_ids or []):
            w = wo_map.get(str(wid))
            if not w:
                continue
            if str(w.status or "").lower() in ("cancelled", "deleted", "completed") or bool(getattr(w, "is_invoiced", False)):
                continue
            w.start_time = f"{min(hour, 18):02d}:00"
            if grp.team_id:
                w.assigned_team_id = grp.team_id
            if w.status in ("draft", "pending", "confirmed"):
                w.status = "planning"
            hour += 1
            updated_cnt += 1

    db.commit()
    return {"ok": True, "updated_count": updated_cnt, "date": target_d.isoformat()}


@router.post("/draft-client-reply")
async def api_draft_client_reply(
    work_order_id: str = Form(...),
    instruction: Optional[str] = Form(default=""),
    target_lang: Optional[str] = Form(default=""),
    audio: Optional[UploadFile] = File(default=None),
    db: Session = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    """Generates an AI-crafted reply in the client's language from a Romanian voice/text instruction or auto-suggests 2 replies."""
    org_id = str(getattr(current_admin, "organization_id", "") or "")
    if not org_id:
        raise HTTPException(status_code=400, detail="Organization context missing")

    audio_bytes: Optional[bytes] = None
    audio_mime: Optional[str] = None
    if audio is not None:
        raw_a = await audio.read()
        if raw_a:
            audio_bytes = raw_a
            ct = (audio.content_type or "").lower()
            if "mp4" in ct or "m4a" in ct or "aac" in ct:
                audio_mime = "audio/mp4"
            elif "mpeg" in ct or "mp3" in ct:
                audio_mime = "audio/mpeg"
            elif "wav" in ct:
                audio_mime = "audio/wav"
            elif "webm" in ct:
                audio_mime = "audio/webm"
            else:
                audio_mime = "audio/ogg"

    return draft_client_reply_with_gemini(
        db=db,
        org_id=org_id,
        work_order_id=work_order_id,
        instruction=(instruction or "").strip(),
        audio_bytes=audio_bytes,
        audio_mime=audio_mime,
        target_lang=(target_lang or "").strip() or None,
    )
