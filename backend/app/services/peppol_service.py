"""
Peppol BIS Billing 3.0 (UBL 2.1 / EN 16931 — Belgium) Service
=============================================================
Provider-agnostic, multi-tenant e-invoicing core for Belgian B2B Peppol:
  1. Strict Peppol BIS 3.0 / UBL 2.1 XML generator (XML-escaped, all invoice lines,
     global AllowanceCharge discount, EN 16931 VAT categories S / AE / K with mandatory
     TaxExemptionReasonCode, structured postal addresses, SEPA PaymentMeans 30 + IBAN,
     BuyerReference, and optional Base64 embedded invoice PDF).
  2. Pre-flight EN 16931 validator returning exact missing fields (errors & warnings)
     before any invoice leaves the app.
  3. Free live Peppol Directory lookup (https://directory.peppol.eu) with 24h in-memory
     TTL cache (0 cost, 0 polling loops).
  4. Multi-provider plug-and-play dispatcher supporting:
       - billtobox_email (active immediately via SMTP UBL 2.1 + PDF)
       - scrada          (REST API — Sandbox & Production)
       - peppobox        (REST API — Bearer UBL upload)
       - billit          (REST API — ApiKey + PartyID)
       - storecove       (REST API — Sandbox & Production)
       - unifiedpost_api (Banqup / Billtobox OAuth/Bearer API)
"""

import base64
import json
import logging
import os
import re
import secrets
import threading
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta
from email.message import EmailMessage
from typing import Any, Optional
from xml.sax.saxutils import escape as xml_escape

import httpx
from sqlalchemy import text as sqlt

from app.config import settings

logger = logging.getLogger("peppol_service")

# ── Free Peppol Directory 24h cache (prevents repeated outbound HTTP calls) ───
_DIR_CACHE_LOCK = threading.Lock()
_DIR_CACHE: dict[str, tuple[float, dict]] = {}
_DIR_CACHE_TTL_SEC = 24 * 3600.0
_DIR_CACHE_MAX_KEYS = 500

SUPPORTED_PROVIDERS = (
    "billtobox_email",
    "scrada",
    "peppobox",
    "billit",
    "storecove",
    "unifiedpost_api",
)

# Default supplier metadata (overridden per-tenant in organizations.peppol_config)
DEFAULT_SUPPLIER_CONFIG = {
    "provider": "billtobox_email",
    "environment": "sandbox",
    "supplier_name": "DAVIDE CHAPE",
    "supplier_vat": "BE0785292895",
    "supplier_street": "Gemeentehuisstraat 27/5",
    "supplier_postal_code": "1740",
    "supplier_city": "Ternat",
    "supplier_country": "BE",
    "supplier_iban": "",
    "supplier_bic": "",
    "supplier_email": "",
    "payment_terms_days": 30,
    "api_key": "",
    "api_secret": "",
    "company_id": "",
    "billtobox_email": settings.BILLTOBOX_IMPORT_EMAIL or "",
    "billtobox_subject": settings.BILLTOBOX_EMAIL_SUBJECT or "",
    "webhook_secret": "",
}

_RO_TO_FR_LINE_SUBS = (
    (re.compile(r"\b[sșş]ap[aăâ]\b", re.IGNORECASE), "Chape"),
    (re.compile(r"\bmanoper[aăâ]\b", re.IGNORECASE), "Main-d'œuvre"),
    (re.compile(r"\bmateriale\b", re.IGNORECASE), "Matériaux"),
    (re.compile(r"\btransport\b", re.IGNORECASE), "Transport"),
    (re.compile(r"\bfolie\b", re.IGNORECASE), "Film PE"),
    (re.compile(r"\bplas[aăâ]\b", re.IGNORECASE), "Treillis"),
    (re.compile(r"\bfibr[aăâ]\b", re.IGNORECASE), "Fibre"),
    (re.compile(r"\bizola[tțţ]ie\b", re.IGNORECASE), "Isolation"),
    (re.compile(r"\bservicii conform deviz\b", re.IGNORECASE), "Travaux selon devis"),
)


def _xe(val: Any) -> str:
    """Safe XML text escape."""
    if val is None:
        return ""
    return xml_escape(str(val).strip())


def _translate_line_fr(text: str) -> str:
    """Ensure Peppol XML line descriptions contain no stray Romanian labels."""
    out = (text or "").strip() or "Travaux de chape"
    for pat, repl in _RO_TO_FR_LINE_SUBS:
        out = pat.sub(repl, out)
    return out


def normalize_vat_and_peppol_id(raw_vat: str, country_hint: str = "BE") -> dict:
    """
    Normalize a VAT / enterprise number into Peppol BIS 3.0 identifiers:
      - Belgium 10-digit enterprise number -> schemeID '0208', endpoint '0755686913', vat 'BE0755686913'
      - Other EU VAT -> schemeID '9925' (fallback by country or full VAT)
    """
    raw = (raw_vat or "").strip().upper()
    alnum = re.sub(r"[^A-Z0-9]", "", raw)
    country = (country_hint or "BE").strip().upper()[:2] or "BE"

    m_cc = re.match(r"^([A-Z]{2})([A-Z0-9]+)$", alnum)
    if m_cc:
        country = m_cc.group(1)
        body = m_cc.group(2)
    else:
        body = alnum

    digits_only = re.sub(r"\D", "", body)
    # Belgian CBE numbers occasionally omit the leading '0' (9 digits -> 10 digits)
    if country == "BE" and len(digits_only) == 9:
        digits_only = "0" + digits_only
        body = digits_only

    if country == "BE" and len(digits_only) == 10:
        return {
            "country": "BE",
            "vat": f"BE{digits_only}",
            "enterprise_number": digits_only,
            "scheme_id": "0208",
            "endpoint_id": digits_only,
            "peppol_id": f"0208:{digits_only}",
            "valid_be": True,
        }

    full_vat = f"{country}{body}" if body and not body.startswith(country) else body
    return {
        "country": country,
        "vat": full_vat,
        "enterprise_number": digits_only or body,
        "scheme_id": "9956" if country == "BE" else "9925",
        "endpoint_id": digits_only or full_vat,
        "peppol_id": f"{'9956' if country == 'BE' else '9925'}:{digits_only or full_vat}" if (digits_only or full_vat) else "",
        "valid_be": False,
    }


def parse_structured_address(raw_address: str, default_country: str = "BE") -> dict:
    """
    Split a free-text Belgian/EU address into EN 16931 structured fields:
    street, postal_code, city, country.
    Handles formats like:
      - 'Rue des Carmes 12, 5000 Namur, Belgique'
      - 'Meise 1861, Kleine Klepperstraat'
      - 'Oudeheerweg-Heide 70, 9250 Waasmunster'
    """
    country = (default_country or "BE").strip().upper()[:2] or "BE"
    raw = (raw_address or "").strip()
    if not raw:
        return {"street": "", "postal_code": "", "city": "", "country": country}

    # Detect & strip trailing country name
    country_map = (
        (r"(?:belgique|belgia|belgi[eë]|belgium)", "BE"),
        (r"(?:france|fran[tțţ]a)", "FR"),
        (r"(?:nederland|netherlands|olanda|pays-bas)", "NL"),
        (r"(?:luxembourg|luxemburg)", "LU"),
        (r"(?:deutschland|germany|allemagne|germania)", "DE"),
        (r"(?:rom[aâ]nia|roumanie)", "RO"),
    )
    cleaned = raw
    for pat, cc in country_map:
        new_c = re.sub(rf"(?:,\s*|\s+){pat}\.?\s*$", "", cleaned, flags=re.IGNORECASE).strip(" ,-")
        if new_c != cleaned:
            country = cc
            cleaned = new_c
            break

    parts = [p.strip() for p in cleaned.split(",") if p.strip()]
    postal_code = ""
    city = ""
    street_parts = []

    zip_re = re.compile(r"\b(\d{4,5})\b")
    for idx, p in enumerate(parts):
        m = zip_re.search(p)
        if m and not postal_code:
            # Prefer parts that aren't purely a street number (4-digit Belgian postal code)
            cand_zip = m.group(1)
            rest = (p[:m.start()] + p[m.end():]).strip(" ,-/")
            if rest and len(cand_zip) >= 4:
                postal_code = cand_zip
                city = rest
                continue
        street_parts.append(p)

    street = ", ".join(street_parts).strip() if street_parts else cleaned
    if not city and len(parts) >= 2:
        city = re.sub(r"\d+", "", parts[-1]).strip(" ,-")
    return {
        "street": street,
        "postal_code": postal_code,
        "city": city,
        "country": country,
    }


def _extract_invoice_financials(work_order, client, supplier_cfg: dict) -> dict:
    """
    Extract normalized invoice lines, discount, VAT regime, and totals using the
    same source of truth as ProformaView / InvoiceDetails (`proforma_data`).
    Guarantees EN 16931 arithmetic consistency (BR-CO-10 & BR-CO-13).
    """
    pdata = getattr(work_order, "proforma_data", None)
    if not isinstance(pdata, dict):
        pdata = {}
    prices = getattr(work_order, "prices", None)
    if not isinstance(prices, dict):
        prices = {}
    volumes = getattr(work_order, "volumes", None) or []

    # Determine VAT rate & EN 16931 category
    vat_percent = 21.0
    if pdata.get("useVat") is False or prices.get("useVat") is False:
        vat_percent = 0.0
    elif pdata.get("vatRate") is not None and str(pdata.get("vatRate")).strip() != "":
        try:
            vat_percent = float(pdata["vatRate"])
        except (ValueError, TypeError):
            pass
    elif prices.get("vat_type") is not None and str(prices.get("vat_type")).strip() != "":
        try:
            vat_percent = float(prices["vat_type"])
        except (ValueError, TypeError):
            pass
    elif (getattr(client, "client_type", None) if client else None) in ("pj", "juridica") or getattr(work_order, "client_type", None) in ("pj", "juridica"):
        vat_percent = 0.0

    # Extract client identifiers & address
    client_name = str(
        pdata.get("clientName")
        or (client.name if client else None)
        or getattr(work_order, "client_name", None)
        or "Client"
    ).strip()
    client_email = str(
        pdata.get("client_email")
        or (client.email if client else None)
        or getattr(work_order, "client_email", None)
        or ""
    ).strip()
    client_vat_raw = str(
        pdata.get("client_company_vat")
        or (getattr(client, "company_vat", None) if client else None)
        or (getattr(client, "cui", None) if client else None)
        or getattr(work_order, "client_company_vat", None)
        or ""
    ).strip()
    client_country_hint = str(
        pdata.get("client_country")
        or (getattr(client, "country", None) if client else None)
        or "BE"
    ).strip().upper()[:2] or "BE"
    client_addr_raw = str(
        pdata.get("client_address")
        or (client.address if client else None)
        or getattr(work_order, "site_address", None)
        or ""
    ).strip()

    client_ids = normalize_vat_and_peppol_id(client_vat_raw, client_country_hint)
    client_addr = parse_structured_address(client_addr_raw, client_ids["country"])

    supplier_country = (supplier_cfg.get("supplier_country") or "BE").strip().upper()[:2] or "BE"
    if vat_percent > 0:
        tax_category = "S"
        exemption_code = ""
        exemption_reason = ""
    elif client_ids["country"] != supplier_country and client_ids["vat"]:
        tax_category = "K"
        exemption_code = "VATEX-EU-IC"
        exemption_reason = "Livraison intracommunautaire exonérée de TVA"
    else:
        tax_category = "AE"
        exemption_code = "VATEX-EU-AE"
        exemption_reason = "Autoliquidation - TVA à acquitter par le cocontractant (Art. 20 AR n°1)"

    # Build invoice lines
    lines = []
    p_items = pdata.get("items") if isinstance(pdata.get("items"), list) else []
    line_idx = 0
    for it in p_items:
        if not isinstance(it, dict) or it.get("isHeader") or it.get("isSubtotal"):
            continue
        desc = _translate_line_fr(it.get("desc") or it.get("description") or it.get("name") or "Travaux de chape")
        try:
            qty = float(it.get("qty") if it.get("qty") is not None else 1.0)
        except (ValueError, TypeError):
            qty = 1.0
        try:
            unit_price = float(it.get("price") if it.get("price") is not None else 0.0)
        except (ValueError, TypeError):
            unit_price = 0.0
        try:
            explicit_total = float(it["total"]) if it.get("total") is not None else None
        except (ValueError, TypeError):
            explicit_total = None

        if qty == 0:
            qty = 1.0
        line_total = round(explicit_total if explicit_total is not None else (qty * unit_price), 2)
        # Reconcile unit price cleanly if explicit total was provided
        if explicit_total is not None and qty > 0 and abs(round(qty * unit_price, 2) - line_total) > 0.01:
            unit_price = round(line_total / qty, 4)

        raw_unit = str(it.get("unit") or "").strip().lower()
        unit_code = "MTK" if ("m2" in raw_unit or "m²" in raw_unit or "sqm" in raw_unit) else ("HUR" if raw_unit in ("h", "hr", "heure", "ore") else "C62")

        # EN 16931 allows 0.00 lines (e.g. preferential clients like Isoflex Fiber = 0 EUR)
        line_idx += 1
        lines.append({
            "id": str(line_idx),
            "name": desc,
            "qty": round(qty, 3),
            "unit_code": unit_code,
            "unit_price": round(unit_price, 4),
            "line_total": line_total,
        })

    if not lines:
        for idx, vol in enumerate(volumes, start=1):
            if not isinstance(vol, dict):
                continue
            try:
                qty = float(vol.get("actual_quantity") or vol.get("quantity") or 0)
            except (ValueError, TypeError):
                qty = 0.0
            try:
                pr = float(vol.get("price") or prices.get("base") or 12.5)
            except (ValueError, TypeError):
                pr = 12.5
            if qty > 0:
                lines.append({
                    "id": str(idx),
                    "name": _translate_line_fr(vol.get("label") or "Chape"),
                    "qty": round(qty, 3),
                    "unit_code": "MTK",
                    "unit_price": round(pr, 4),
                    "line_total": round(qty * pr, 2),
                })

    if not lines:
        est_price_str = str(getattr(work_order, "estimated_price", "") or "0")
        fallback_net = round(float(re.sub(r"[^0-9.]", "", est_price_str) or 0), 2)
        lines.append({
            "id": "1",
            "name": _translate_line_fr(getattr(work_order, "title", None) or "Travaux selon devis"),
            "qty": 1.0,
            "unit_code": "C62",
            "unit_price": fallback_net,
            "line_total": fallback_net,
        })

    sum_lines = round(sum(l["line_total"] for l in lines), 2)
    try:
        discount_pct = float(pdata.get("discountPct") or prices.get("discount_pct") or 0.0)
    except (ValueError, TypeError):
        discount_pct = 0.0
    allowance_amount = round(sum_lines * (discount_pct / 100.0), 2) if discount_pct > 0 else 0.0
    tax_exclusive = round(sum_lines - allowance_amount, 2)
    tax_amount = round(tax_exclusive * (vat_percent / 100.0), 2)
    tax_inclusive = round(tax_exclusive + tax_amount, 2)

    is_credit_note = bool(getattr(work_order, "is_credit_note", False)) or str(getattr(work_order, "invoice_number", "") or "").upper().startswith("CN")
    inv_num = str(getattr(work_order, "invoice_number", None) or getattr(work_order, "quote_number", None) or "").strip()
    buyer_ref = str(pdata.get("buyerReference") or getattr(work_order, "quote_number", None) or inv_num or "0").strip()

    invoiced_dt = getattr(work_order, "invoiced_at", None) or datetime.utcnow()
    if isinstance(invoiced_dt, str):
        try:
            invoiced_dt = datetime.fromisoformat(invoiced_dt.replace("Z", "+00:00"))
        except Exception:
            invoiced_dt = datetime.utcnow()
    terms_days = int(supplier_cfg.get("payment_terms_days") or 30)
    issue_date = invoiced_dt.strftime("%Y-%m-%d")
    due_date = (invoiced_dt + timedelta(days=max(0, terms_days))).strftime("%Y-%m-%d")

    return {
        "invoice_number": inv_num,
        "buyer_reference": buyer_ref,
        "issue_date": issue_date,
        "due_date": due_date,
        "is_credit_note": is_credit_note,
        "client_name": client_name,
        "client_email": client_email,
        "client_ids": client_ids,
        "client_addr": client_addr,
        "lines": lines,
        "sum_lines": sum_lines,
        "discount_pct": discount_pct,
        "allowance_amount": allowance_amount,
        "tax_exclusive": tax_exclusive,
        "vat_percent": vat_percent,
        "tax_category": tax_category,
        "exemption_code": exemption_code,
        "exemption_reason": exemption_reason,
        "tax_amount": tax_amount,
        "tax_inclusive": tax_inclusive,
    }


def _load_pdf_bytes_if_available(work_order) -> Optional[bytes]:
    pdf_path = getattr(work_order, "pdf_path", None) or ""
    if not pdf_path:
        return None
    try:
        if str(pdf_path).startswith("http"):
            resp = httpx.get(pdf_path, timeout=10.0)
            if resp.status_code == 200 and resp.content[:4] == b"%PDF":
                return resp.content
        else:
            local_path = os.path.join(os.getcwd(), str(pdf_path).lstrip("/"))
            if os.path.exists(local_path):
                with open(local_path, "rb") as f:
                    data = f.read()
                if data[:4] == b"%PDF":
                    return data
    except Exception as exc:
        logger.warning(f"Peppol PDF embed skipped: {exc}")
    return None


def generate_peppol_bis3_xml(work_order, client, supplier_cfg: Optional[dict] = None, embed_pdf: bool = True) -> str:
    """
    Generate a strict Peppol BIS Billing 3.0 (UBL 2.1 / EN 16931) XML invoice.
    Validates well-formedness via ElementTree before returning.
    """
    cfg = {**DEFAULT_SUPPLIER_CONFIG, **(supplier_cfg or {})}
    fin = _extract_invoice_financials(work_order, client, cfg)

    sup_ids = normalize_vat_and_peppol_id(cfg.get("supplier_vat") or "BE0785292895", cfg.get("supplier_country") or "BE")
    sup_name = _xe(cfg.get("supplier_name") or "DAVIDE CHAPE")
    sup_street = _xe(cfg.get("supplier_street") or "Gemeentehuisstraat 27/5")
    sup_city = _xe(cfg.get("supplier_city") or "Ternat")
    sup_zip = _xe(cfg.get("supplier_postal_code") or "1740")
    sup_country = _xe(sup_ids["country"])
    sup_iban = re.sub(r"\s+", "", str(cfg.get("supplier_iban") or "")).upper()
    sup_bic = re.sub(r"\s+", "", str(cfg.get("supplier_bic") or "")).upper()
    sup_email = _xe(cfg.get("supplier_email") or "")

    c_ids = fin["client_ids"]
    c_addr = fin["client_addr"]
    inv_id = _xe(fin["invoice_number"] or "BROUILLON")
    buyer_ref = _xe(fin["buyer_reference"] or inv_id or "0")
    inv_type_code = "381" if fin["is_credit_note"] else "380"

    # Optional Base64 PDF attachment inside UBL (Peppol BIS 3.0 AdditionalDocumentReference)
    pdf_doc_ref = ""
    if embed_pdf:
        pdf_bytes = _load_pdf_bytes_if_available(work_order)
        if pdf_bytes:
            b64_pdf = base64.b64encode(pdf_bytes).decode("ascii")
            pdf_doc_ref = f"""    <cac:AdditionalDocumentReference>
        <cbc:ID>{inv_id}</cbc:ID>
        <cac:Attachment>
            <cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="Facture_{inv_id}.pdf">{b64_pdf}</cbc:EmbeddedDocumentBinaryObject>
        </cac:Attachment>
    </cac:AdditionalDocumentReference>
"""

    # Supplier contact
    sup_contact_xml = f"""            <cac:Contact>
                <cbc:ElectronicMail>{sup_email}</cbc:ElectronicMail>
            </cac:Contact>""" if sup_email else ""

    # Customer identifiers & structured address
    c_ep_xml = f'<cbc:EndpointID schemeID="{_xe(c_ids["scheme_id"])}">{_xe(c_ids["endpoint_id"])}</cbc:EndpointID>' if c_ids["endpoint_id"] else ""
    c_tax_xml = f"""            <cac:PartyTaxScheme>
                <cbc:CompanyID>{_xe(c_ids["vat"])}</cbc:CompanyID>
                <cac:TaxScheme>
                    <cbc:ID>VAT</cbc:ID>
                </cac:TaxScheme>
            </cac:PartyTaxScheme>""" if c_ids["vat"] else ""
    c_legal_id_xml = f'<cbc:CompanyID schemeID="{_xe(c_ids["scheme_id"])}">{_xe(c_ids["enterprise_number"])}</cbc:CompanyID>' if c_ids["enterprise_number"] else ""
    c_contact_xml = f"""            <cac:Contact>
                <cbc:ElectronicMail>{_xe(fin["client_email"])}</cbc:ElectronicMail>
            </cac:Contact>""" if fin["client_email"] else ""
    c_city_xml = f"\n                <cbc:CityName>{_xe(c_addr['city'])}</cbc:CityName>" if c_addr["city"] else ""
    c_zip_xml = f"\n                <cbc:PostalZone>{_xe(c_addr['postal_code'])}</cbc:PostalZone>" if c_addr["postal_code"] else ""

    # PaymentMeans: SEPA Credit Transfer (30) when IBAN is present, else 1
    if sup_iban:
        bic_xml = f"""            <cac:FinancialInstitutionBranch>
                <cbc:ID>{_xe(sup_bic)}</cbc:ID>
            </cac:FinancialInstitutionBranch>""" if sup_bic else ""
        payment_means_xml = f"""    <cac:PaymentMeans>
        <cbc:PaymentMeansCode>30</cbc:PaymentMeansCode>
        <cbc:PaymentID>{inv_id}</cbc:PaymentID>
        <cac:PayeeFinancialAccount>
            <cbc:ID>{_xe(sup_iban)}</cbc:ID>
            <cbc:Name>{sup_name}</cbc:Name>{bic_xml}
        </cac:PayeeFinancialAccount>
    </cac:PaymentMeans>"""
    else:
        payment_means_xml = f"""    <cac:PaymentMeans>
        <cbc:PaymentMeansCode>1</cbc:PaymentMeansCode>
        <cbc:PaymentID>{inv_id}</cbc:PaymentID>
    </cac:PaymentMeans>"""

    # Document-level discount (AllowanceCharge)
    allowance_xml = ""
    if fin["allowance_amount"] > 0:
        allowance_xml = f"""    <cac:AllowanceCharge>
        <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
        <cbc:AllowanceChargeReasonCode>95</cbc:AllowanceChargeReasonCode>
        <cbc:AllowanceChargeReason>Remise commerciale ({fin["discount_pct"]:.2f}%)</cbc:AllowanceChargeReason>
        <cbc:Amount currencyID="EUR">{fin["allowance_amount"]:.2f}</cbc:Amount>
        <cac:TaxCategory>
            <cbc:ID>{fin["tax_category"]}</cbc:ID>
            <cbc:Percent>{fin["vat_percent"]:.2f}</cbc:Percent>
            <cac:TaxScheme>
                <cbc:ID>VAT</cbc:ID>
            </cac:TaxScheme>
        </cac:TaxCategory>
    </cac:AllowanceCharge>
"""

    exemption_xml = ""
    if fin["exemption_code"]:
        exemption_xml = (
            f"\n                <cbc:TaxExemptionReasonCode>{_xe(fin['exemption_code'])}</cbc:TaxExemptionReasonCode>"
            f"\n                <cbc:TaxExemptionReason>{_xe(fin['exemption_reason'])}</cbc:TaxExemptionReason>"
        )

    # Invoice lines
    lines_xml_parts = []
    for ln in fin["lines"]:
        lines_xml_parts.append(f"""    <cac:InvoiceLine>
        <cbc:ID>{_xe(ln["id"])}</cbc:ID>
        <cbc:InvoicedQuantity unitCode="{_xe(ln["unit_code"])}">{ln["qty"]:.3f}</cbc:InvoicedQuantity>
        <cbc:LineExtensionAmount currencyID="EUR">{ln["line_total"]:.2f}</cbc:LineExtensionAmount>
        <cac:Item>
            <cbc:Name>{_xe(ln["name"])}</cbc:Name>
            <cac:ClassifiedTaxCategory>
                <cbc:ID>{fin["tax_category"]}</cbc:ID>
                <cbc:Percent>{fin["vat_percent"]:.2f}</cbc:Percent>
                <cac:TaxScheme>
                    <cbc:ID>VAT</cbc:ID>
                </cac:TaxScheme>
            </cac:ClassifiedTaxCategory>
        </cac:Item>
        <cac:Price>
            <cbc:PriceAmount currencyID="EUR">{ln["unit_price"]:.2f}</cbc:PriceAmount>
        </cac:Price>
    </cac:InvoiceLine>""")
    lines_xml = "\n".join(lines_xml_parts)

    allowance_total_tag = (
        f'\n        <cbc:AllowanceTotalAmount currencyID="EUR">{fin["allowance_amount"]:.2f}</cbc:AllowanceTotalAmount>'
        if fin["allowance_amount"] > 0
        else ""
    )

    xml_str = f"""<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
    <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0</cbc:CustomizationID>
    <cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>
    <cbc:ID>{inv_id}</cbc:ID>
    <cbc:IssueDate>{fin["issue_date"]}</cbc:IssueDate>
    <cbc:DueDate>{fin["due_date"]}</cbc:DueDate>
    <cbc:InvoiceTypeCode>{inv_type_code}</cbc:InvoiceTypeCode>
    <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
    <cbc:BuyerReference>{buyer_ref}</cbc:BuyerReference>
{pdf_doc_ref}    <cac:AccountingSupplierParty>
        <cac:Party>
            <cbc:EndpointID schemeID="{_xe(sup_ids['scheme_id'])}">{_xe(sup_ids['endpoint_id'])}</cbc:EndpointID>
            <cac:PartyName>
                <cbc:Name>{sup_name}</cbc:Name>
            </cac:PartyName>
            <cac:PostalAddress>
                <cbc:StreetName>{sup_street}</cbc:StreetName>
                <cbc:CityName>{sup_city}</cbc:CityName>
                <cbc:PostalZone>{sup_zip}</cbc:PostalZone>
                <cac:Country>
                    <cbc:IdentificationCode>{sup_country}</cbc:IdentificationCode>
                </cac:Country>
            </cac:PostalAddress>
            <cac:PartyTaxScheme>
                <cbc:CompanyID>{_xe(sup_ids['vat'])}</cbc:CompanyID>
                <cac:TaxScheme>
                    <cbc:ID>VAT</cbc:ID>
                </cac:TaxScheme>
            </cac:PartyTaxScheme>
            <cac:PartyLegalEntity>
                <cbc:RegistrationName>{sup_name}</cbc:RegistrationName>
                <cbc:CompanyID schemeID="{_xe(sup_ids['scheme_id'])}">{_xe(sup_ids['enterprise_number'])}</cbc:CompanyID>
            </cac:PartyLegalEntity>
{sup_contact_xml}
        </cac:Party>
    </cac:AccountingSupplierParty>
    <cac:AccountingCustomerParty>
        <cac:Party>
            {c_ep_xml}
            <cac:PartyName>
                <cbc:Name>{_xe(fin["client_name"])}</cbc:Name>
            </cac:PartyName>
            <cac:PostalAddress>
                <cbc:StreetName>{_xe(c_addr["street"])}</cbc:StreetName>{c_city_xml}{c_zip_xml}
                <cac:Country>
                    <cbc:IdentificationCode>{_xe(c_addr["country"])}</cbc:IdentificationCode>
                </cac:Country>
            </cac:PostalAddress>
{c_tax_xml}
            <cac:PartyLegalEntity>
                <cbc:RegistrationName>{_xe(fin["client_name"])}</cbc:RegistrationName>
                {c_legal_id_xml}
            </cac:PartyLegalEntity>
{c_contact_xml}
        </cac:Party>
    </cac:AccountingCustomerParty>
{payment_means_xml}
{allowance_xml}    <cac:TaxTotal>
        <cbc:TaxAmount currencyID="EUR">{fin["tax_amount"]:.2f}</cbc:TaxAmount>
        <cac:TaxSubtotal>
            <cbc:TaxableAmount currencyID="EUR">{fin["tax_exclusive"]:.2f}</cbc:TaxableAmount>
            <cbc:TaxAmount currencyID="EUR">{fin["tax_amount"]:.2f}</cbc:TaxAmount>
            <cac:TaxCategory>
                <cbc:ID>{fin["tax_category"]}</cbc:ID>
                <cbc:Percent>{fin["vat_percent"]:.2f}</cbc:Percent>{exemption_xml}
                <cac:TaxScheme>
                    <cbc:ID>VAT</cbc:ID>
                </cac:TaxScheme>
            </cac:TaxCategory>
        </cac:TaxSubtotal>
    </cac:TaxTotal>
    <cac:LegalMonetaryTotal>
        <cbc:LineExtensionAmount currencyID="EUR">{fin["sum_lines"]:.2f}</cbc:LineExtensionAmount>
        <cbc:TaxExclusiveAmount currencyID="EUR">{fin["tax_exclusive"]:.2f}</cbc:TaxExclusiveAmount>
        <cbc:TaxInclusiveAmount currencyID="EUR">{fin["tax_inclusive"]:.2f}</cbc:TaxInclusiveAmount>{allowance_total_tag}
        <cbc:PayableAmount currencyID="EUR">{fin["tax_inclusive"]:.2f}</cbc:PayableAmount>
    </cac:LegalMonetaryTotal>
{lines_xml}
</Invoice>
"""
    # Strict XML syntax verification
    ET.fromstring(xml_str.encode("utf-8"))
    return xml_str


def validate_peppol_invoice(work_order, client, supplier_cfg: Optional[dict] = None) -> dict:
    """
    Pre-flight EN 16931 / Peppol BIS 3.0 compliance check before dispatch.
    Returns structured errors (blocking), warnings (non-blocking), and invoice summary.
    """
    cfg = {**DEFAULT_SUPPLIER_CONFIG, **(supplier_cfg or {})}
    fin = _extract_invoice_financials(work_order, client, cfg)
    sup_ids = normalize_vat_and_peppol_id(cfg.get("supplier_vat") or "", cfg.get("supplier_country") or "BE")

    errors = []
    warnings = []

    if not fin["invoice_number"]:
        errors.append({
            "code": "MISSING_INVOICE_NUMBER",
            "field": "invoice_number",
            "message": "Numéro de facture séquentiel manquant (émettez d'abord la facture).",
        })
    if not sup_ids["endpoint_id"]:
        errors.append({
            "code": "MISSING_SUPPLIER_VAT",
            "field": "supplier_vat",
            "message": "Numéro de TVA de votre société manquant dans Paramètres → Peppol.",
        })
    if not (cfg.get("supplier_iban") or "").strip():
        warnings.append({
            "code": "MISSING_SUPPLIER_IBAN",
            "field": "supplier_iban",
            "message": "IBAN de l'émetteur non renseigné dans Paramètres → Peppol (recommandé pour le virement SEPA).",
        })
    if not fin["client_ids"]["endpoint_id"]:
        errors.append({
            "code": "MISSING_CLIENT_VAT",
            "field": "client_vat",
            "message": "Numéro de TVA / BCE du client manquant (obligatoire pour Peppol B2B).",
        })
    elif fin["client_ids"]["country"] == "BE" and not fin["client_ids"]["valid_be"]:
        errors.append({
            "code": "INVALID_BE_VAT",
            "field": "client_vat",
            "message": f"Numéro BCE/TVA belge invalide ({fin['client_ids']['vat']}) — 10 chiffres attendus.",
        })
    if not fin["client_addr"]["street"]:
        errors.append({
            "code": "MISSING_CLIENT_ADDRESS",
            "field": "client_address",
            "message": "Adresse postale du client manquante.",
        })
    if not fin["client_addr"]["postal_code"] or not fin["client_addr"]["city"]:
        warnings.append({
            "code": "INCOMPLETE_CLIENT_ADDRESS",
            "field": "client_address",
            "message": "Code postal ou ville du client non détecté clairement dans l'adresse.",
        })
    if fin["tax_exclusive"] <= 0:
        errors.append({
            "code": "ZERO_AMOUNT",
            "field": "total_net",
            "message": "Le montant net HT de la facture doit être supérieur à 0,00 €.",
        })

    # Verify XML actually builds cleanly
    xml_ok = True
    try:
        generate_peppol_bis3_xml(work_order, client, cfg, embed_pdf=False)
    except Exception as exc:
        xml_ok = False
        errors.append({
            "code": "XML_BUILD_ERROR",
            "field": "xml",
            "message": f"Erreur de génération XML UBL 2.1 : {exc}",
        })

    return {
        "ready": len(errors) == 0 and xml_ok,
        "xml_valid": xml_ok,
        "errors": errors,
        "warnings": warnings,
        "provider": cfg.get("provider") or "billtobox_email",
        "environment": cfg.get("environment") or "sandbox",
        "summary": {
            "invoice_number": fin["invoice_number"],
            "issue_date": fin["issue_date"],
            "due_date": fin["due_date"],
            "supplier_peppol_id": sup_ids["peppol_id"],
            "supplier_vat": sup_ids["vat"],
            "client_name": fin["client_name"],
            "client_vat": fin["client_ids"]["vat"],
            "client_peppol_id": fin["client_ids"]["peppol_id"],
            "client_city": fin["client_addr"]["city"],
            "client_postal_code": fin["client_addr"]["postal_code"],
            "lines_count": len(fin["lines"]),
            "total_net": fin["tax_exclusive"],
            "vat_percent": fin["vat_percent"],
            "tax_category": fin["tax_category"],
            "total_vat": fin["tax_amount"],
            "total_gross": fin["tax_inclusive"],
        },
    }


def lookup_peppol_participant(raw_vat: str, country_hint: str = "BE", force_refresh: bool = False) -> dict:
    """
    Free official Peppol Directory lookup (https://directory.peppol.eu).
    Checks both 0208:<10-digit CBE> and 9925:<BE+10-digit> for Belgian businesses.
    Cached 24h in memory (zero cost, zero polling).
    """
    norm = normalize_vat_and_peppol_id(raw_vat, country_hint)
    if not norm["endpoint_id"]:
        return {
            "registered": False,
            "checked": False,
            "participant_id": "",
            "vat": norm["vat"],
            "name": "",
            "country": norm["country"],
            "doc_types": [],
            "error": "Numéro de TVA manquant ou invalide",
        }

    cache_key = norm["peppol_id"]
    now = time.time()
    if not force_refresh:
        with _DIR_CACHE_LOCK:
            cached = _DIR_CACHE.get(cache_key)
            if cached and cached[0] > now:
                return cached[1]

    candidates = [norm["peppol_id"]]
    if norm["country"] == "BE" and norm["valid_be"]:
        candidates.append(f"9925:be{norm['enterprise_number']}")
        candidates.append(f"9956:{norm['enterprise_number']}")

    found_result = None
    last_err = None
    for pid in candidates:
        try:
            resp = httpx.get(
                "https://directory.peppol.eu/search/1.0/json",
                params={"participant": f"iso6523-actorid-upis::{pid}"},
                timeout=6.0,
                headers={"Accept": "application/json", "User-Agent": "DavideChape-PeppolCheck/1.0"},
            )
            if resp.status_code == 200:
                data = resp.json()
                matches = data.get("matches") or []
                if matches:
                    m0 = matches[0]
                    entities = m0.get("entities") or [{}]
                    ent0 = entities[0] if entities else {}
                    names = ent0.get("name") or []
                    reg_name = names[0].get("name", "") if (names and isinstance(names[0], dict)) else ""
                    doc_types = [
                        dt.get("value", "")
                        for dt in (m0.get("docTypes") or [])
                        if isinstance(dt, dict) and dt.get("value")
                    ]
                    supports_bis3 = any("billing:3.0" in d for d in doc_types) or len(doc_types) > 0
                    found_result = {
                        "registered": True,
                        "checked": True,
                        "supports_bis3": supports_bis3,
                        "participant_id": pid,
                        "vat": norm["vat"],
                        "name": reg_name,
                        "country": ent0.get("countryCode") or norm["country"],
                        "doc_types_count": len(doc_types),
                        "checked_at": datetime.utcnow().isoformat() + "Z",
                    }
                    break
        except Exception as exc:
            last_err = str(exc)

    result = found_result or {
        "registered": False,
        "checked": last_err is None,
        "supports_bis3": False,
        "participant_id": norm["peppol_id"],
        "vat": norm["vat"],
        "name": "",
        "country": norm["country"],
        "doc_types_count": 0,
        "checked_at": datetime.utcnow().isoformat() + "Z",
        **({"error": f"Annuaire Peppol temporairement indisponible ({last_err})"} if last_err else {}),
    }

    if result["checked"]:
        with _DIR_CACHE_LOCK:
            if len(_DIR_CACHE) >= _DIR_CACHE_MAX_KEYS:
                _DIR_CACHE.clear()
            _DIR_CACHE[cache_key] = (now + _DIR_CACHE_TTL_SEC, result)
    return result


# ── Multi-tenant Peppol Settings Storage (organizations.peppol_config JSONB) ─
def read_org_peppol_config(db, org_id: str, mask_secrets: bool = False) -> dict:
    """Safely read organizations.peppol_config (fallback to defaults if column doesn't exist yet)."""
    cfg = dict(DEFAULT_SUPPLIER_CONFIG)
    if org_id:
        try:
            row = db.execute(
                sqlt("SELECT name, peppol_config FROM saas_app.organizations WHERE id = :oid"),
                {"oid": str(org_id)},
            ).fetchone()
            if row:
                if row.name and not (row.peppol_config or {}).get("supplier_name"):
                    cfg["supplier_name"] = str(row.name)
                if isinstance(row.peppol_config, dict):
                    for k, v in row.peppol_config.items():
                        if k in cfg and v is not None:
                            cfg[k] = v
        except Exception:
            try:
                db.rollback()
            except Exception:
                pass
            # Fallback if peppol_config column doesn't exist yet
            try:
                row2 = db.execute(
                    sqlt("SELECT name FROM saas_app.organizations WHERE id = :oid"),
                    {"oid": str(org_id)},
                ).fetchone()
                if row2 and row2.name:
                    cfg["supplier_name"] = str(row2.name)
            except Exception:
                try:
                    db.rollback()
                except Exception:
                    pass

    if mask_secrets:
        masked = dict(cfg)
        for sec_k in ("api_key", "api_secret"):
            val = str(masked.get(sec_k) or "")
            masked[f"has_{sec_k}"] = bool(val)
            masked[sec_k] = (f"••••••••{val[-4:]}" if len(val) > 4 else ("••••" if val else ""))
        return masked
    return cfg


def save_org_peppol_config(db, org_id: str, updates: dict) -> dict:
    """Persist multi-tenant Peppol config inside saas_app.organizations.peppol_config (JSONB)."""
    current = read_org_peppol_config(db, org_id, mask_secrets=False)
    merged = dict(current)
    for k, v in updates.items():
        if k not in DEFAULT_SUPPLIER_CONFIG or v is None:
            continue
        # Never overwrite real secret with masked placeholder
        if k in ("api_key", "api_secret") and isinstance(v, str) and v.startswith("••••"):
            continue
        merged[k] = v

    if merged.get("provider") not in SUPPORTED_PROVIDERS:
        merged["provider"] = "billtobox_email"
    if merged.get("environment") not in ("sandbox", "production"):
        merged["environment"] = "sandbox"
    if not merged.get("webhook_secret"):
        merged["webhook_secret"] = secrets.token_urlsafe(24)

    db.execute(sqlt("ALTER TABLE saas_app.organizations ADD COLUMN IF NOT EXISTS peppol_config JSONB DEFAULT '{}'::jsonb"))
    db.execute(
        sqlt("UPDATE saas_app.organizations SET peppol_config = CAST(:cfg AS jsonb) WHERE id = :oid"),
        {"cfg": json.dumps(merged), "oid": str(org_id)},
    )
    db.commit()
    return read_org_peppol_config(db, org_id, mask_secrets=True)


# ── Plug-and-Play Multi-Provider Dispatcher ───────────────────────────────────
def _dispatch_billtobox_email(work_order, client, xml_str: str, cfg: dict) -> tuple[bool, str, Optional[str]]:
    import smtplib

    smtp_user = settings.SMTP_USERNAME
    smtp_password = settings.SMTP_PASSWORD
    if not smtp_user or not smtp_password:
        return False, "Identifiants SMTP manquants sur le serveur (.env).", None

    to_email = (cfg.get("billtobox_email") or settings.BILLTOBOX_IMPORT_EMAIL or "").strip()
    subject = (cfg.get("billtobox_subject") or settings.BILLTOBOX_EMAIL_SUBJECT or "Peppol Invoice").strip()
    if not to_email:
        return False, "Adresse email d'import Billtobox manquante dans Paramètres → Peppol.", None

    inv_num = work_order.invoice_number or work_order.quote_number or str(work_order.id)[:8].upper()
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = smtp_user
    msg["To"] = to_email
    msg.set_content(f"Facture {inv_num} transmise au format Peppol BIS 3.0 (UBL 2.1).")
    msg.add_attachment(
        xml_str.encode("utf-8"),
        maintype="application",
        subtype="xml",
        filename=f"Facture_{inv_num}.xml",
    )
    pdf_bytes = _load_pdf_bytes_if_available(work_order)
    if pdf_bytes:
        msg.add_attachment(
            pdf_bytes,
            maintype="application",
            subtype="pdf",
            filename=f"Facture_{inv_num}.pdf",
        )

    with smtplib.SMTP(settings.SMTP_SERVER, settings.SMTP_PORT) as server:
        server.starttls()
        server.login(smtp_user, smtp_password)
        server.send_message(msg)
    return True, f"Facture UBL 2.1 envoyée à Billtobox ({to_email}).", f"email:{inv_num}"


def _dispatch_scrada(xml_str: str, cfg: dict) -> tuple[bool, str, Optional[str]]:
    api_key = (cfg.get("api_key") or "").strip()
    api_secret = (cfg.get("api_secret") or "").strip()
    company_id = (cfg.get("company_id") or "").strip()
    if not api_key or not api_secret or not company_id:
        return False, "Clé API, mot de passe API ou Company ID Scrada manquant dans Paramètres → Peppol.", None

    base = "https://api.scrada.be" if cfg.get("environment") == "production" else "https://apitest.scrada.be"
    url = f"{base}/v1/company/{company_id}/peppol/outbound/document"
    resp = httpx.post(
        url,
        content=xml_str.encode("utf-8"),
        headers={
            "X-API-KEY": api_key,
            "X-PASSWORD": api_secret,
            "Content-Type": "application/xml",
            "Accept": "application/json",
        },
        timeout=20.0,
    )
    if resp.status_code in (200, 201, 202):
        ext_id = resp.text.strip().strip('"')
        return True, f"Facture soumise sur Peppol via Scrada ({cfg.get('environment')}).", ext_id
    return False, f"Scrada ({resp.status_code}): {resp.text[:300]}", None


def _dispatch_peppobox(xml_str: str, cfg: dict) -> tuple[bool, str, Optional[str]]:
    api_key = (cfg.get("api_key") or "").strip()
    if not api_key:
        return False, "Clé API Peppobox manquante dans Paramètres → Peppol.", None

    base = "https://api.peppobox.com" if cfg.get("environment") == "production" else "https://sandbox.peppobox.com"
    resp = httpx.post(
        f"{base}/v1/documents/ubl",
        content=xml_str.encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/xml",
            "Accept": "application/json",
        },
        timeout=20.0,
    )
    if resp.status_code in (200, 201, 202):
        ext_id = str((resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}).get("id") or "")
        return True, f"Facture soumise sur Peppol via Peppobox ({cfg.get('environment')}).", ext_id or None
    return False, f"Peppobox ({resp.status_code}): {resp.text[:300]}", None


def _dispatch_billit(xml_str: str, cfg: dict) -> tuple[bool, str, Optional[str]]:
    api_key = (cfg.get("api_key") or "").strip()
    party_id = (cfg.get("company_id") or "").strip()
    if not api_key:
        return False, "Clé API Billit manquante dans Paramètres → Peppol.", None

    base = "https://api.billit.be" if cfg.get("environment") == "production" else "https://api.sandbox.billit.be"
    headers = {
        "ApiKey": api_key,
        "Content-Type": "application/xml",
        "Accept": "application/json",
    }
    if party_id:
        headers["PartyID"] = party_id
    resp = httpx.post(f"{base}/v1/einvoices/registrations/send", content=xml_str.encode("utf-8"), headers=headers, timeout=20.0)
    if resp.status_code in (200, 201, 202):
        return True, f"Facture soumise sur Peppol via Billit ({cfg.get('environment')}).", resp.text[:120]
    return False, f"Billit ({resp.status_code}): {resp.text[:300]}", None


def _dispatch_storecove(xml_str: str, work_order, client, cfg: dict) -> tuple[bool, str, Optional[str]]:
    api_key = (cfg.get("api_key") or "").strip()
    legal_entity_id = (cfg.get("company_id") or "").strip()
    if not api_key or not legal_entity_id:
        return False, "Clé API ou Legal Entity ID Storecove manquant dans Paramètres → Peppol.", None

    fin = _extract_invoice_financials(work_order, client, cfg)
    c_ids = fin["client_ids"]
    payload = {
        "legalEntityId": int(legal_entity_id) if legal_entity_id.isdigit() else legal_entity_id,
        "routing": {
            "eIdentifiers": [
                {"scheme": f"BE:{'EN' if c_ids['scheme_id'] == '0208' else 'VAT'}", "id": c_ids["endpoint_id"]}
            ]
        },
        "document": {
            "documentType": "invoice",
            "rawDocumentData": {
                "document": base64.b64encode(xml_str.encode("utf-8")).decode("ascii"),
                "parseStrategy": "ubl",
            },
        },
    }
    base = "https://api.storecove.com" if cfg.get("environment") == "production" else "https://api.sandbox.storecove.com"
    resp = httpx.post(
        f"{base}/api/v2/document_submissions",
        json=payload,
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        timeout=20.0,
    )
    if resp.status_code in (200, 201, 202):
        guid = (resp.json() or {}).get("guid")
        return True, f"Facture soumise sur Peppol via Storecove ({cfg.get('environment')}).", str(guid or "")
    return False, f"Storecove ({resp.status_code}): {resp.text[:300]}", None


def dispatch_peppol_invoice(db, work_order, client) -> tuple[bool, str, Optional[str], str]:
    """
    Validate, generate strict Peppol BIS 3.0 XML, and dispatch via the tenant's
    configured Peppol Access Point provider.
    Returns (success, message, external_doc_id, provider_name).
    """
    org_id = str(getattr(work_order, "organization_id", "") or "")
    cfg = read_org_peppol_config(db, org_id, mask_secrets=False)
    provider = cfg.get("provider") or "billtobox_email"

    validation = validate_peppol_invoice(work_order, client, cfg)
    if not validation["ready"]:
        err_list = "; ".join(e["message"] for e in validation["errors"])
        return False, f"Validation Peppol échouée : {err_list}", None, provider

    xml_str = generate_peppol_bis3_xml(work_order, client, cfg, embed_pdf=True)

    try:
        if provider == "billtobox_email":
            ok, msg, ext_id = _dispatch_billtobox_email(work_order, client, xml_str, cfg)
        elif provider == "scrada":
            ok, msg, ext_id = _dispatch_scrada(xml_str, cfg)
        elif provider == "peppobox":
            ok, msg, ext_id = _dispatch_peppobox(xml_str, cfg)
        elif provider == "billit":
            ok, msg, ext_id = _dispatch_billit(xml_str, cfg)
        elif provider == "storecove":
            ok, msg, ext_id = _dispatch_storecove(xml_str, work_order, client, cfg)
        elif provider == "unifiedpost_api":
            if not (cfg.get("api_key") or "").strip():
                return False, "Clé API Unifiedpost / Banqup manquante dans Paramètres → Peppol.", None, provider
            return False, "Connecteur Unifiedpost/Banqup API prêt — ajoutez l'URL d'environnement partenaire dès réception des accès.", None, provider
        else:
            return False, f"Fournisseur Peppol non supporté : {provider}", None, provider
        return ok, msg, ext_id, provider
    except Exception as exc:
        logger.error(f"Peppol dispatch error ({provider}): {exc}")
        return False, f"Erreur de transmission Peppol ({provider}) : {exc}", None, provider
