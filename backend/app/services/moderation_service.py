"""
Multilingual profanity & aggression moderation for incoming client messages
(web chat + WhatsApp UltraMsg / Meta Cloud API).

When an abusive/provocative message is detected across FR / NL / EN / RO / RU / DE / IT / ES / PL,
returns a calm, dignified, firm reply in the appropriate language inviting the client to reach
out respectfully when they genuinely need Davide Chape's services.
"""
import re
import unicodedata
from typing import Optional, Tuple


def _normalize_latin(text: str) -> str:
    """Lowercase and strip Latin diacritics while keeping Cyrillic characters intact."""
    if not text:
        return ""
    out = []
    for ch in text.lower():
        if "\u0400" <= ch <= "\u04ff":
            out.append("е" if ch == "ё" else ch)
        else:
            decomp = unicodedata.normalize("NFKD", ch)
            out.append("".join(c for c in decomp if not unicodedata.combining(c)))
    return "".join(out)


# Compiled per-language profanity / aggression patterns (word-boundary safe to avoid false positives)
_PATTERNS: Tuple[Tuple[str, re.Pattern], ...] = (
    # Russian (Cyrillic + Latin transliteration)
    (
        "ru",
        re.compile(
            r"(?:"
            r"(?:^|[^а-яa-z])(?:"
            r"бляд[а-я]*|блять|сук[аиуе]|сучк[аи]|нах[уйя][а-я]*|пош[её]л\s+нах|"
            r"ху[йяеюи][а-я]*|пизд[а-я]*|еба[а-я]*|ёба[а-я]*|заеб[а-я]*|отъеб[а-я]*|похуй|"
            r"мудак[а-я]*|долбо[её]б[а-я]*|гандон[а-я]*|пидор[а-я]*|шлюх[аи]|"
            r"тварь|сволоч[а-я]*|урод[ы]?|дебил[ы]?|идиот[ы]?|херн[яю]"
            r")(?=$|[^а-яa-z])"
            r"|"
            r"\b(?:blyat|blyad|suka|cyka|nahui|nahuy|naxui|pizda|pizdec|ebat|yebat|mudak|pidor|dolboeb|gandon|poshel\s+nah|idinah|idi\s+nah)\b"
            r")",
            re.IGNORECASE,
        ),
    ),
    # Romanian (diacritics stripped)
    (
        "ro",
        re.compile(
            r"\b(?:"
            r"pula|pule|pulii|pizda|pizde|muie|mui[es]t[ei]?|fut[aeiu]?|futut[aei]?|futu-?ti|"
            r"curva|curve|cacat|cacati|rahat|dracu|dracului|"
            r"mortii\s+t[ae]i|mortii\s+matii|dumnezeii\s+t[ae]i|"
            r"dobitoc|boule|cretin|retardat|tampit|jegos|nenorocit|gunoi|sugi\s+pula|"
            r"fmm|fgm|plm|baga-?mi-?as|bagamias|du-?te\s+dracu|mars\s+in"
            r")\b",
            re.IGNORECASE,
        ),
    ),
    # French
    (
        "fr",
        re.compile(
            r"\b(?:"
            r"putain|merde|connard|connasse|salope|salopard|encul[eé]r?s?|fdp|"
            r"fils\s+de\s+pute|nique\s+ta\s+mere|ntm|va\s+te\s+faire|ferme\s+ta\s+gueule|"
            r"ta\s+gueule|batard|ordure|crevard|abruti|debile|escroc|arnaqueur|voleurs?|"
            r"casse-?toi|va\s+chier|bordel\s+de\s+merde|couille|couillon|petasse"
            r")\b",
            re.IGNORECASE,
        ),
    ),
    # Dutch / Flemish
    (
        "nl",
        re.compile(
            r"\b(?:"
            r"kut|klootzak|kanker\w*|tering\w*|tyfus\w*|godverdomme|hoer|flikker|"
            r"eikel|hufter|rot\s+op|bek\s+dicht|hou\s+je\s+bek|oplichter|oplichters|"
            r"mongool|debiel|klere\w*|lul\b"
            r")\b",
            re.IGNORECASE,
        ),
    ),
    # English
    (
        "en",
        re.compile(
            r"\b(?:"
            r"fuck\w*|shit\w*|bullshit|bitch\w*|asshole|bastard|cunt|dickhead|"
            r"motherfucker|stfu|scammer|scammers|moron|retard\w*|go\s+to\s+hell|f\s+off|piece\s+of\s+shit"
            r")\b",
            re.IGNORECASE,
        ),
    ),
    # German / Italian / Spanish / Polish (common EU profanity)
    (
        "de",
        re.compile(
            r"\b(?:"
            r"arschloch|scheisse|scheiss|hurensohn|wichser|fotze|verpiss\s+dich|"
            r"vaffanculo|stronzo|testa\s+di\s+cazzo|pezzo\s+di\s+merda|puttana|"
            r"hijo\s+de\s+puta|cabron|gilipollas|vete\s+a\s+la\s+mierda|"
            r"kurwa|chuj|pierdol\w*|spierdalaj|skurwysyn"
            r")\b",
            re.IGNORECASE,
        ),
    ),
)


CALM_REPLIES = {
    "fr": (
        "Bonjour,\n\n"
        "Nous ne répondons pas aux provocations ni aux propos déplacés. "
        "Notre équipe reste toutefois à votre disposition lorsque vous aurez réellement besoin de nos services professionnels. "
        "Nous vous invitons à revenir vers nous de manière respectueuse.\n\n"
        "L'équipe Davide Chape"
    ),
    "nl": (
        "Hallo,\n\n"
        "Wij reageren niet op provocaties of ongepast taalgebruik. "
        "Ons team blijft echter graag tot uw beschikking wanneer u echt gebruik wilt maken van onze professionele diensten. "
        "U bent welkom om op een respectvolle manier opnieuw contact op te nemen.\n\n"
        "Het Davide Chape Team"
    ),
    "en": (
        "Hello,\n\n"
        "We do not respond to provocations or disrespectful language. "
        "However, our team remains at your disposal whenever you genuinely need our professional services. "
        "Please feel free to reach out again respectfully.\n\n"
        "The Davide Chape Team"
    ),
    "ro": (
        "Bună ziua,\n\n"
        "Nu răspundem la provocări sau la un limbaj nepotrivit. "
        "Echipa noastră rămâne însă la dispoziția dumneavoastră atunci când aveți cu adevărat nevoie de serviciile noastre profesionale. "
        "Vă rugăm să reveniți într-un mod respectuos.\n\n"
        "Echipa Davide Chape"
    ),
    "ru": (
        "Здравствуйте,\n\n"
        "Мы не отвечаем на провокации и грубость. "
        "Однако наша команда остаётся в вашем распоряжении, когда вам действительно понадобятся наши профессиональные услуги. "
        "Пожалуйста, обращайтесь в уважительной форме.\n\n"
        "Команда Davide Chape"
    ),
    "de": (
        "Hallo,\n\n"
        "Wir reagieren nicht auf Provokationen oder unangemessene Sprache. "
        "Unser Team steht Ihnen jedoch gerne zur Verfügung, wenn Sie unsere professionellen Dienstleistungen wirklich benötigen. "
        "Melden Sie sich gerne respektvoll wieder.\n\n"
        "Das Davide Chape Team"
    ),
}


def detect_abusive_message(text: str) -> Tuple[bool, Optional[str]]:
    """
    Checks if text contains profanity or aggressive insults in common languages.
    Returns (is_abusive, detected_lang_or_none).
    """
    if not text or not str(text).strip():
        return False, None
    normalized = _normalize_latin(str(text))
    for lang, pattern in _PATTERNS:
        if pattern.search(normalized):
            return True, lang
    return False, None


def get_calm_moderation_reply(detected_lang: Optional[str] = None, fallback_lang: Optional[str] = "fr") -> str:
    """
    Returns the calm, polite Davide Chape moderation message in the best matching language.
    Prefers detected language when it's one of RO/RU/FR/NL/EN/DE; otherwise falls back to client_language or FR.
    """
    if detected_lang in CALM_REPLIES:
        # For generic EU bucket ("de") where Italian/Spanish/Polish triggered, prefer client's fallback_lang if known
        if detected_lang == "de":
            fb = str(fallback_lang or "fr").lower().split("-")[0].strip()
            if fb in CALM_REPLIES:
                return CALM_REPLIES[fb]
        return CALM_REPLIES[detected_lang]
    fb = str(fallback_lang or "fr").lower().split("-")[0].strip()
    return CALM_REPLIES.get(fb, CALM_REPLIES["fr"])
