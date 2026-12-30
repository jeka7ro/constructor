import html as html_lib
import logging
import os
import re
import uuid
from datetime import datetime
from playwright.async_api import async_playwright

logger = logging.getLogger(__name__)

# Inline crisp Lucide-style SVG icons (#F7CA31 inside #0f172a circular badges — matching DevisView.jsx)
_SVG_USER = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#F7CA31" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>'
_SVG_PHONE = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#F7CA31" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>'
_SVG_PIN = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#F7CA31" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>'
_SVG_MAIL = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#F7CA31" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>'

_DEVIS_LANG = {
    "fr": {
        "devis": "DEVIS",
        "facture": "FACTURE",
        "valid_days": "Valable 30 jours",
        "date": "Date :",
        "client": "CLIENT",
        "chantier": "CHANTIER / ADRESSE",
        "desc": "DESCRIPTION",
        "qty": "QTÉ",
        "unit": "UNITÉ",
        "pu": "P.U. (€)",
        "total": "TOTAL (€)",
        "total_label": "TOTAL",
        "total_net": "Total Net",
        "vat_label": "TVA",
        "vat_none": "TVA non appliquée",
        "discount": "Remise Chape",
        "cond_title": "Conditions",
        "cond_text": "Ce document est un devis estimatif. Les prix sont valables 30 jours à compter de la date d'émission. Pour confirmer, retournez ce devis signé avec la mention «Bon pour accord».",
        "inv_footer": "Merci pour votre confiance. En cas de questions concernant cette facture, n'hésitez pas à nous contacter.",
        "date_est": "Date estimée d'intervention :",
        "chape_pose": "Pose de chape",
        "extra_thick": "Épaisseur supplémentaire",
        "foil": "Feuille de plastique (Visqueen)",
        "mesh": "Armature (Paillasse)",
        "fiber": "Fibre + Duramint",
        "transport": "Transport",
        "labor": "Main-d'œuvre",
        "chape": "Chape",
        "chape_header": "Chape",
        "isolation_header": "Isolation",
        "subtotal_chape": "Sous-total Chape",
        "subtotal_isolation": "Sous-total Isolation",
        "sign_client": "Cachet / Signature",
        "accepted_online": "Accepté en ligne",
        "accepted_no_sig": "(sans signature manuscrite)",
        "tbd": "À déterminer",
    },
    "nl": {
        "devis": "OFFERTE",
        "facture": "FACTUUR",
        "valid_days": "Geldig 30 dagen",
        "date": "Datum:",
        "client": "KLANT",
        "chantier": "WERF / ADRES",
        "desc": "OMSCHRIJVING",
        "qty": "AANTAL",
        "unit": "EENHEID",
        "pu": "E.P. (€)",
        "total": "TOTAAL (€)",
        "total_label": "TOTAAL",
        "total_net": "Totaal Netto",
        "vat_label": "BTW",
        "vat_none": "BTW niet toegepast",
        "discount": "Korting Chape",
        "cond_title": "Voorwaarden",
        "cond_text": "Dit document is een vrijblijvende offerte. Prijzen zijn 30 dagen geldig. Om te bevestigen, stuur deze offerte ondertekend terug met de vermelding «Bon pour accord».",
        "inv_footer": "Bedankt voor uw vertrouwen. Bij vragen over deze factuur, neem gerust contact met ons op.",
        "date_est": "Geschatte werkdatum:",
        "chape_pose": "Dekvloer leggen",
        "extra_thick": "Extra dikte",
        "foil": "Plastiekfolie (Visqueen)",
        "mesh": "Wapeningsnet",
        "fiber": "Vezel + Duramint",
        "transport": "Transport",
        "labor": "Arbeidskosten",
        "chape": "Chape",
        "chape_header": "Dekvloer (Chape)",
        "isolation_header": "Isolatie",
        "subtotal_chape": "Subtotaal Dekvloer",
        "subtotal_isolation": "Subtotaal Isolatie",
        "sign_client": "Stempel / Handtekening",
        "accepted_online": "Online aanvaard",
        "accepted_no_sig": "(zonder handgeschreven handtekening)",
        "tbd": "Te bepalen",
    },
    "en": {
        "devis": "QUOTE",
        "facture": "INVOICE",
        "valid_days": "Valid 30 days",
        "date": "Date:",
        "client": "CLIENT",
        "chantier": "SITE / ADDRESS",
        "desc": "DESCRIPTION",
        "qty": "QTY",
        "unit": "UNIT",
        "pu": "U.P. (€)",
        "total": "TOTAL (€)",
        "total_label": "TOTAL",
        "total_net": "Total Net",
        "vat_label": "VAT",
        "vat_none": "VAT not applied",
        "discount": "Screed Discount",
        "cond_title": "Terms & Conditions",
        "cond_text": "This document is an estimate. Prices are valid for 30 days from the date of issue. To confirm, please return this quote signed with the mention «Bon pour accord».",
        "inv_footer": "Thank you for your business. If you have any questions about this invoice, please contact us.",
        "date_est": "Estimated work date:",
        "chape_pose": "Screed placement",
        "extra_thick": "Additional thickness",
        "foil": "Plastic sheet (Visqueen)",
        "mesh": "Reinforcement mesh",
        "fiber": "Fibre + Duramint",
        "transport": "Transport",
        "labor": "Labor",
        "chape": "Screed",
        "chape_header": "Chape / Screed",
        "isolation_header": "Insulation",
        "subtotal_chape": "Subtotal Chape",
        "subtotal_isolation": "Subtotal Insulation",
        "sign_client": "Stamp / Signature",
        "accepted_online": "Accepted online",
        "accepted_no_sig": "(without handwritten signature)",
        "tbd": "To be determined",
    },
}


def _esc(val) -> str:
    return html_lib.escape("" if val is None else str(val))


def _fmt_qty(val) -> str:
    try:
        n = float(val)
        if abs(n - round(n)) < 1e-6:
            return str(int(round(n)))
        return f"{n:g}"
    except Exception:
        return str(val or "")


def _fmt_num(val) -> str:
    try:
        return f"{float(val):.2f}"
    except Exception:
        return "0.00"


def _fmt_date_str(val) -> str:
    if not val:
        return ""
    if hasattr(val, "strftime"):
        return val.strftime("%d/%m/%Y")
    s = str(val).strip()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        return f"{m.group(3)}/{m.group(2)}/{m.group(1)}"
    return s[:10]


def _resolve_opt_qty(raw_val, full_surface: float) -> float:
    try:
        if raw_val not in (None, ""):
            v = float(raw_val)
            if v > 0:
                return min(full_surface, v)
    except Exception:
        pass
    return full_surface


def _compute_pdf_data(work_order, client, is_invoice: bool = False):
    from app.database import SessionLocal
    from app.models import Organization, PricingSetting

    db = SessionLocal()
    pricing_settings = None
    org = None
    try:
        client_id = getattr(work_order, "client_id", None) or (getattr(client, "id", None) if client else None)
        org_id = getattr(work_order, "organization_id", None)
        wo_prices = getattr(work_order, "prices", None) or {}
        allow_pref = not bool(wo_prices.get("disable_preferential_pricing"))

        if org_id:
            org = db.query(Organization).filter(Organization.id == org_id).first()
        if not org:
            org = db.query(Organization).first()

        if allow_pref and client_id and org_id:
            pricing_settings = db.query(PricingSetting).filter(
                PricingSetting.organization_id == org_id,
                PricingSetting.client_id == client_id,
            ).first()
        if not pricing_settings and org_id:
            pricing_settings = db.query(PricingSetting).filter(
                PricingSetting.organization_id == org_id,
                PricingSetting.client_id.is_(None),
            ).first()
        if not pricing_settings:
            pricing_settings = db.query(PricingSetting).filter(PricingSetting.client_id.is_(None)).first()
    finally:
        db.close()

    def safe_str(val):
        return str(val).strip() if val is not None else ""

    doc_number = safe_str(work_order.invoice_number if is_invoice else work_order.quote_number)
    if not doc_number:
        doc_number = "N/A"

    date_val = (work_order.invoiced_at if is_invoice else work_order.created_at) or datetime.utcnow()
    issue_date = _fmt_date_str(date_val)

    lang = (getattr(work_order, "client_language", None) or "fr").lower().split("-")[0].strip()
    if lang not in _DEVIS_LANG:
        lang = "fr"
    _t = _DEVIS_LANG[lang]

    client_name = safe_str(
        getattr(work_order, "client_name", None)
        or (getattr(client, "name", None) if client else None)
        or "Client"
    )
    client_phone = safe_str(
        getattr(work_order, "client_phone", None)
        or (getattr(client, "phone", None) if client else None)
    )
    client_email = safe_str(
        getattr(work_order, "client_email", None)
        or (getattr(client, "email", None) if client else None)
    )
    client_cui = safe_str(
        getattr(work_order, "client_cui", None)
        or (getattr(client, "cui", None) if client else None)
    )
    client_billing_address = safe_str(getattr(client, "address", None) if client else None)
    site_address = safe_str(
        getattr(work_order, "site_address", None)
        or (getattr(getattr(work_order, "site", None), "address", None))
        or client_billing_address
        or "—"
    )

    prices = work_order.prices or {}
    proforma = work_order.proforma_data or {}
    is_manual_override = bool(proforma.get("manual_override"))
    raw_proforma_items = proforma.get("items") or []

    structured_items = []

    if raw_proforma_items and is_manual_override:
        for it in raw_proforma_items:
            if not isinstance(it, dict):
                continue
            structured_items.append(dict(it))
    else:
        volumes = [v for v in (work_order.volumes or []) if isinstance(v, dict) and float(v.get("quantity") or 0) > 0]
        chape_vols = [
            v for v in volumes
            if (
                "chape" in str(v.get("label", "")).lower()
                or "sapa" in str(v.get("label", "")).lower()
                or "apă" in str(v.get("label", "")).lower()
                or str(v.get("label", "")).isdigit()
            )
            and "isolation" not in str(v.get("label", "")).lower()
        ]
        pur_vols = [v for v in volumes if "isolation" in str(v.get("label", "")).lower() and "pur" in str(v.get("label", "")).lower()]
        eps_vols = [v for v in volumes if "isolation" in str(v.get("label", "")).lower() and "eps" in str(v.get("label", "")).lower()]

        has_mult_chape = len(chape_vols) > 1
        has_mult_pur = len(pur_vols) > 1
        has_mult_eps = len(eps_vols) > 1

        c_idx = p_idx = e_idx = 0
        chape_items = []
        isolation_items = []
        other_items = []
        total_chape_surf = sum(float(v.get("quantity", 0) or 0) for v in chape_vols)

        def _get_price(key_snap, key_ps, default_val):
            v = prices.get(key_snap)
            if v is not None and v != "":
                return float(v)
            if pricing_settings is not None:
                ps_v = getattr(pricing_settings, key_ps, None)
                if ps_v is not None:
                    return float(ps_v)
            return float(default_val)

        for vol in volumes:
            surface = float(vol.get("quantity", 0) or 0)
            thick = float(vol.get("thickness", 0) or 0)
            lbl = str(vol.get("label", "")).lower()
            if surface <= 0:
                continue

            if ("chape" in lbl or "sapa" in lbl or "apă" in lbl or lbl.isdigit()) and "isolation" not in lbl:
                c_idx += 1
                std_thick = _get_price("standard_thickness", "standard_thickness_cm", 5.0)
                extra_thick = max(0.0, thick - std_thick)
                chape_num_suffix = f" {c_idx}" if has_mult_chape else ""

                base_thresh = _get_price("base_threshold", "base_large_threshold_sqm", 200.0)
                base_small = _get_price("base_price_sqm", "base_price_sqm", prices.get("base", 12.5) if prices.get("base") is not None else 12.5)
                base_large = _get_price("base_large", "base_price_sqm_large", base_small)
                base_rate = base_large if total_chape_surf > base_thresh else base_small
                if prices.get("base") is not None and prices.get("base_large") is None:
                    base_rate = float(prices["base"])

                chape_items.append({
                    "desc": f"{_t['chape_pose']}{chape_num_suffix} ({surface:g} m² × {thick:g} cm)",
                    "qty": surface,
                    "unit": "m²",
                    "price": base_rate,
                })

                if extra_thick > 0:
                    extra_thresh = _get_price("extra_threshold", "extra_thickness_large_threshold_sqm", 200.0)
                    extra_small = _get_price("extra_thickness_price_per_cm", "extra_thickness_price_per_cm", prices.get("extra", 1.25) if prices.get("extra") is not None else 1.25)
                    extra_large = _get_price("extra_large", "extra_thickness_price_per_cm_large", extra_small)
                    extra_rate = extra_large if total_chape_surf > extra_thresh else extra_small
                    if prices.get("extra") is not None and prices.get("extra_large") is None:
                        extra_rate = float(prices["extra"])
                    chape_items.append({
                        "desc": f"{_t['extra_thick']}{chape_num_suffix} (+{extra_thick:g} cm · {surface:g} m²)",
                        "qty": surface,
                        "unit": "m²",
                        "price": extra_thick * extra_rate,
                    })

                if vol.get("has_foil"):
                    foil_qty = _resolve_opt_qty(vol.get("foil_surface"), surface)
                    foil_desc = f"{_t['foil']} (Chape {c_idx})" if has_mult_chape else _t["foil"]
                    foil_rate = _get_price("foil", "plastic_foil_price_sqm", 1.2)
                    chape_items.append({"desc": foil_desc, "qty": foil_qty, "unit": "m²", "price": foil_rate})

                if vol.get("has_mesh"):
                    mesh_qty = _resolve_opt_qty(vol.get("mesh_surface"), surface)
                    mesh_desc = f"{_t['mesh']} (Chape {c_idx})" if has_mult_chape else _t["mesh"]
                    mesh_rate = _get_price("mesh", "metal_mesh_price_sqm", 2.5)
                    chape_items.append({"desc": mesh_desc, "qty": mesh_qty, "unit": "m²", "price": mesh_rate})

                if vol.get("has_fiber") or vol.get("has_duramint"):
                    fiber_qty = _resolve_opt_qty(vol.get("fiber_surface"), surface)
                    fiber_desc = f"{_t['fiber']} (Chape {c_idx})" if has_mult_chape else _t["fiber"]
                    fiber_thresh = _get_price("fiber_threshold", "fiber_large_threshold_sqm", 200.0)
                    fiber_small = _get_price("fiber_price_sqm", "fiber_price_sqm", prices.get("fiber", 2.5) if prices.get("fiber") is not None else 2.5)
                    fiber_large = _get_price("fiber_large", "fiber_price_sqm_large", fiber_small)
                    fiber_rate = fiber_large if total_chape_surf > fiber_thresh else fiber_small
                    if prices.get("fiber") is not None and prices.get("fiber_large") is None:
                        fiber_rate = float(prices["fiber"])
                    chape_items.append({"desc": fiber_desc, "qty": fiber_qty, "unit": "m²", "price": fiber_rate})

            elif "isolation" in lbl and "pur" in lbl:
                from app.services.pur_pricing import (
                    calculate_legacy_pur_price,
                    calculate_pur_price,
                    get_pur_option_price,
                    is_legacy_pur_snapshot,
                )
                p_idx += 1
                pur_num_suffix = f" {p_idx}" if has_mult_pur else ""
                pur_thick = thick or 3
                legacy_pur = is_legacy_pur_snapshot(prices)
                if legacy_pur:
                    pur_calc = calculate_legacy_pur_price(surface, pur_thick, prices)
                    opt_asp = float(prices.get("pur_opt_aspiration") if prices.get("pur_opt_aspiration") is not None else 2.00)
                    opt_niv = float(prices.get("pur_opt_niveller") if prices.get("pur_opt_niveller") is not None else 4.25)
                    opt_pon = float(prices.get("pur_opt_poncage") if prices.get("pur_opt_poncage") is not None else 1.50)
                    opt_pro = float(prices.get("pur_opt_protection") if prices.get("pur_opt_protection") is not None else 1.50)
                else:
                    pur_calc = calculate_pur_price(surface, pur_thick, prices)
                    opt_asp = get_pur_option_price(prices, "pur_opt_aspiration")
                    opt_niv = get_pur_option_price(prices, "pur_opt_niveller")
                    opt_pon = get_pur_option_price(prices, "pur_opt_poncage")
                    opt_pro = get_pur_option_price(prices, "pur_opt_protection")

                if pur_calc["is_forfait"]:
                    isolation_items.append({
                        "desc": f"Isolation PUR{pur_num_suffix} ({surface:g} m² × {pur_thick:g} cm — Forfait <50 m²)",
                        "qty": 1,
                        "unit": "forfait",
                        "price": pur_calc["unit_price"],
                    })
                else:
                    isolation_items.append({
                        "desc": f"Isolation PUR{pur_num_suffix} ({surface:g} m² × {pur_thick:g} cm)",
                        "qty": surface,
                        "unit": "m²",
                        "price": pur_calc["unit_price"],
                    })

                asp_qty = _resolve_opt_qty(vol.get("pur_aspiration_surface"), surface) if vol.get("pur_aspiration") else 0.0
                niv_qty = _resolve_opt_qty(vol.get("pur_niveller_surface"), surface) if vol.get("pur_niveller") else 0.0
                pon_qty = _resolve_opt_qty(vol.get("pur_poncage_surface"), surface) if vol.get("pur_poncage") else 0.0
                pro_qty = _resolve_opt_qty(vol.get("pur_protection_surface"), surface) if vol.get("pur_protection") else 0.0

                if vol.get("pur_aspiration"):
                    isolation_items.append({"desc": f"{'Aspiration' if legacy_pur else 'Nettoyage'}{pur_num_suffix}", "qty": asp_qty, "unit": "m²", "price": opt_asp})
                if vol.get("pur_niveller"):
                    isolation_items.append({"desc": f"{'Nivellement au laser' if legacy_pur else 'Projection PUR au laser'}{pur_num_suffix}", "qty": niv_qty, "unit": "m²", "price": opt_niv})
                if vol.get("pur_poncage"):
                    isolation_items.append({"desc": f"{'Ponçage' if legacy_pur else 'Rabotage'}{pur_num_suffix}", "qty": pon_qty, "unit": "m²", "price": opt_pon})
                if vol.get("pur_protection"):
                    isolation_items.append({"desc": f"Protection{pur_num_suffix}", "qty": pro_qty, "unit": "m²", "price": opt_pro})

                pur_discount_pct = float(prices.get("pur_discount_pct", 0) or 0)
                if pur_discount_pct > 0:
                    total_pur = pur_calc["total"] + opt_asp * asp_qty + opt_niv * niv_qty + opt_pon * pon_qty + opt_pro * pro_qty
                    isolation_items.append({
                        "desc": f"Remise PUR{pur_num_suffix} ({pur_discount_pct:g}%)",
                        "qty": 1,
                        "unit": "forfait",
                        "price": -(total_pur * pur_discount_pct / 100.0),
                    })

            elif "isolation" in lbl and "eps" in lbl:
                e_idx += 1
                eps_num_suffix = f" {e_idx}" if has_mult_eps else ""
                eps_vol = float(vol.get("volume_m3") or (surface * thick / 100.0))
                eps_price = 0.0
                if prices.get("custom_eps_price_flat") not in (None, ""):
                    eps_price = float(prices["custom_eps_price_flat"])
                elif prices.get("custom_eps_price_per_m3") not in (None, ""):
                    eps_price = eps_vol * float(prices["custom_eps_price_per_m3"])
                else:
                    tiers = prices.get("eps_volume_thresholds") or (getattr(pricing_settings, "eps_volume_thresholds", None) if pricing_settings else None) or []
                    if not tiers:
                        tiers = [
                            {"max_m3": 10, "price_flat": 1495},
                            {"max_m3": 20, "price_per_m3": 160},
                            {"max_m3": 40, "price_per_m3": 155},
                            {"max_m3": 99999, "price_per_m3": 150},
                        ]
                    for tier in tiers:
                        if eps_vol <= float(tier.get("max_m3", 99999)):
                            if tier.get("price_flat"):
                                eps_price = float(tier["price_flat"])
                            else:
                                eps_price = eps_vol * float(tier.get("price_per_m3", 150))
                            break
                isolation_items.append({
                    "desc": f"Isolation EPS{eps_num_suffix} ({surface:g} m² × {thick:g} cm · {eps_vol:.2f} m³)",
                    "qty": 1,
                    "unit": "forfait",
                    "price": eps_price,
                })
                eps_discount_pct = float(prices.get("eps_discount_pct", 0) or 0)
                if eps_discount_pct > 0:
                    isolation_items.append({
                        "desc": f"Remise EPS ({eps_discount_pct:g}%)",
                        "qty": 1,
                        "unit": "forfait",
                        "price": -(eps_price * eps_discount_pct / 100.0),
                    })
            else:
                other_items.append({
                    "desc": vol.get("label") or "Volume",
                    "qty": surface,
                    "unit": vol.get("unit") or "m²",
                    "price": float(work_order.estimated_price or 0) / (surface or 1),
                })

        # Forfait (Seuil de surface) — imediat după Chape
        if total_chape_surf > 0:
            custom_thresh = prices.get("custom_threshold")
            threshold_charge = 0.0
            threshold_label = "Forfait"
            if custom_thresh not in (None, ""):
                threshold_charge = float(custom_thresh)
            else:
                thresholds = prices.get("surface_thresholds") or (getattr(pricing_settings, "surface_thresholds", None) if pricing_settings else None) or []
                for th in thresholds:
                    min_s = float(th.get("min_sqm", 0))
                    max_s = float(th.get("max_sqm", 999999))
                    if min_s <= total_chape_surf <= max_s:
                        threshold_charge = float(th.get("extra_charge", 0))
                        threshold_label = f"Forfait ({min_s:g}–{max_s:g} m²)"
                        break
            if threshold_charge > 0:
                chape_items.append({"id": "threshold", "desc": threshold_label, "qty": 1, "unit": "forfait", "price": threshold_charge})

        has_chape = len(chape_items) > 0
        has_iso = len(isolation_items) > 0
        show_chape_sub = has_chape and (has_iso or len(chape_vols) > 1)
        show_iso_sub = has_iso and (has_chape or (len(pur_vols) + len(eps_vols) > 1))

        chape_subtotal = sum(float(i.get("qty", 1)) * float(i.get("price", 0)) for i in chape_items)
        iso_subtotal = sum(float(i.get("qty", 1)) * float(i.get("price", 0)) for i in isolation_items)

        if show_chape_sub:
            structured_items.append({"isHeader": True, "headerLabel": _t["chape_header"]})
        structured_items.extend(chape_items)
        if show_chape_sub:
            structured_items.append({"isSubtotal": True, "subtotalLabel": _t["subtotal_chape"], "subtotalAmount": chape_subtotal})

        if show_iso_sub:
            structured_items.append({"isHeader": True, "headerLabel": _t["isolation_header"]})
        structured_items.extend(isolation_items)
        if show_iso_sub:
            structured_items.append({"isSubtotal": True, "subtotalLabel": _t["subtotal_isolation"], "subtotalAmount": iso_subtotal})

        structured_items.extend(other_items)

    # Transport (Single Source of Truth — matches DevisView.jsx / Rule 4)
    has_transport = any(
        "transport" in str(item.get("id", "")).lower() or "transport" in str(item.get("desc", "")).lower()
        for item in structured_items
    )
    if not has_transport:
        truck_cost = float(prices.get("truck_cost") or 0)
        dist_km = float(getattr(work_order, "route_distance_km", None) or 0)
        if dist_km <= 0:
            dist_km = float(prices.get("distance_km") or 0) * 2

        total_chape_surface = sum(
            float(v.get("quantity") or 0)
            for v in (work_order.volumes or [])
            if isinstance(v, dict)
            and ("chape" in str(v.get("label", "")).lower() or "sapa" in str(v.get("label", "")).lower() or "apă" in str(v.get("label", "")).lower())
            and "isolation" not in str(v.get("label", "")).lower()
        )
        if truck_cost <= 0 and pricing_settings and dist_km > 0 and total_chape_surface > 0:
            truck_flat = float(getattr(pricing_settings, "truck_extra_price_flat", 0) or 0)
            dist_threshold = float(getattr(pricing_settings, "truck_distance_threshold_km", 125) or 125)
            surf_threshold = float(getattr(pricing_settings, "truck_surface_threshold_free_sqm", 500) or 500)
            one_way = dist_km if dist_km > 500 else dist_km / 2.0
            if truck_flat > 0 and one_way > dist_threshold and total_chape_surface <= surf_threshold:
                truck_cost = truck_flat

        if truck_cost > 0:
            dist_label = f"{_t['transport']} ({int(round(dist_km))} km)" if dist_km > 0 else _t["transport"]
            structured_items.append({"id": "transport_auto", "desc": dist_label, "qty": 1, "unit": "forfait", "price": truck_cost})

    raw_net = 0.0
    clean_items = []
    for item in structured_items:
        if item.get("isHeader") or item.get("isSubtotal"):
            clean_items.append(item)
            continue
        qty = float(item.get("qty", 1) or 0)
        price = float(item.get("price", 0) or 0)
        raw_net += qty * price
        desc = str(item.get("desc") or "")
        if re.match(r"^[sșş]ap[aăâ]$", desc.strip(), re.I):
            desc = _t["chape"]
        elif re.search(r"manoper", desc, re.I):
            desc = _t["labor"]
        unit = str(item.get("unit") or ("forfait" if abs(qty - 1.0) < 1e-6 and "forfait" in desc.lower() else "m²"))
        clean_items.append({
            "desc": desc,
            "qty": qty,
            "unit": unit,
            "price": price,
            "total": qty * price,
        })

    discount_pct = float(proforma.get("discountPct") or prices.get("discount_pct") or 0)
    discount_amount = float(proforma.get("discountAmount") or 0)
    if discount_amount == 0 and (discount_pct > 0 or float(prices.get("discount") or 0) > 0):
        chape_total = sum(
            float(it.get("total", 0))
            for it in clean_items
            if not it.get("isHeader") and not it.get("isSubtotal")
            and not any(k in str(it.get("desc", "")).lower() for k in ("pur", "eps", "aspiration", "nettoyage", "nivellement", "laser", "ponçage", "rabotage", "protection", "isolation"))
        )
        discount_amount = chape_total * (discount_pct / 100.0) + float(prices.get("discount") or 0)

    total_net = max(0.0, raw_net - discount_amount)

    # VAT rate matching DevisView.jsx
    vat_percent = None
    if proforma.get("vatRate") not in (None, ""):
        try:
            vat_percent = float(proforma["vatRate"])
        except Exception:
            vat_percent = None
    if vat_percent is None:
        if prices.get("vat_type") not in (None, ""):
            try:
                vat_percent = float(prices["vat_type"])
            except Exception:
                vat_percent = None
    if vat_percent is None:
        client_type = (
            getattr(client, "client_type", None)
            or getattr(work_order, "client_type", None)
            or "fizica"
        )
        if str(client_type).lower() == "juridica":
            vat_percent = 0.0
        else:
            work_type = str(getattr(work_order, "work_type", None) or "new").lower()
            vat_percent = 6.0 if work_type in ("repair", "renovation") else 21.0

    total_vat = total_net * (vat_percent / 100.0)
    total_gross = total_net + total_vat

    approx_d = getattr(work_order, "approximate_date", None) or getattr(work_order, "start_date", None)
    intervention_date = _fmt_date_str(approx_d) if approx_d else ""

    org_name = (getattr(org, "name", None) if org else None) or "Davide Chape"
    org_logo = (getattr(org, "logo_url", None) if org else None) or "https://davidechape.pontaj.app/davide_logo.png"
    primary_color = (getattr(org, "primary_color", None) if org else None) or "#068bb7"

    sig_value = getattr(work_order, "final_client_signature", None) or getattr(work_order, "client_signature", None)
    sig_date = getattr(work_order, "final_confirmed_at", None) or getattr(work_order, "confirmed_at", None)

    return {
        "doc_number": doc_number,
        "issue_date": issue_date,
        "intervention_date": intervention_date,
        "client_name": client_name,
        "client_phone": client_phone,
        "client_email": client_email,
        "client_billing_address": client_billing_address,
        "site_address": site_address,
        "client_cui": client_cui,
        "items": clean_items,
        "discount_pct": discount_pct,
        "discount_amount": discount_amount,
        "total_net": total_net,
        "total_vat": total_vat,
        "vat_percent": vat_percent,
        "total_gross": total_gross,
        "lang": lang,
        "org_name": org_name,
        "org_logo": org_logo,
        "primary_color": primary_color,
        "signature": sig_value,
        "signature_date": _fmt_date_str(sig_date) if sig_date else "",
        "is_invoice": is_invoice,
    }


def _render_official_document_html(data: dict) -> str:
    """Renders the official Davide Chape Devis / Facture layout matching DevisView.jsx 1:1."""
    lang = data.get("lang", "fr")
    _t = _DEVIS_LANG.get(lang, _DEVIS_LANG["fr"])
    is_invoice = bool(data.get("is_invoice"))

    doc_title = _t["facture"] if is_invoice else _t["devis"]
    primary = data.get("primary_color") or "#068bb7"
    org_name = _esc(data.get("org_name") or "Davide Chape")
    org_logo = _esc(data.get("org_logo") or "https://davidechape.pontaj.app/davide_logo.png")

    # Build card-style item rows matching DevisView.jsx
    rows_html_parts = []
    for idx, item in enumerate(data.get("items") or []):
        if item.get("isHeader"):
            h_lbl = _esc(item.get("headerLabel") or item.get("desc") or "")
            mt = "0" if idx == 0 else "12px"
            rows_html_parts.append(
                f'<div class="sec-header" style="margin-top:{mt};">{h_lbl}</div>'
            )
        elif item.get("isSubtotal"):
            st_lbl = _esc(item.get("subtotalLabel") or "Sous-total")
            st_amt = _fmt_num(item.get("subtotalAmount", 0))
            rows_html_parts.append(
                f'<div class="sub-row">'
                f'  <div class="sub-lbl">{st_lbl} :</div>'
                f'  <div class="sub-val">{st_amt} €</div>'
                f'</div>'
            )
        else:
            desc = _esc(item.get("desc") or "")
            qty_str = _fmt_qty(item.get("qty", 1))
            unit_str = _esc(item.get("unit") or "m²").upper()
            pu_str = _fmt_num(item.get("price", 0))
            tot_str = _fmt_num(item.get("total", float(item.get("qty", 1)) * float(item.get("price", 0))))
            rows_html_parts.append(
                f'<div class="item-row">'
                f'  <div class="col-desc">{desc}</div>'
                f'  <div class="col-qty">{qty_str}</div>'
                f'  <div class="col-unit">{unit_str}</div>'
                f'  <div class="col-pu">{pu_str}</div>'
                f'  <div class="col-tot">{tot_str}</div>'
                f'</div>'
            )
    rows_html = "\n".join(rows_html_parts)

    # Client card rows
    client_rows = [
        f'<div class="info-row info-name"><span class="ico">{_SVG_USER}</span><span>{_esc(data["client_name"])}</span></div>'
    ]
    if data.get("client_phone"):
        client_rows.append(
            f'<div class="info-row"><span class="ico">{_SVG_PHONE}</span><span>{_esc(data["client_phone"])}</span></div>'
        )
    if data.get("client_billing_address"):
        client_rows.append(
            f'<div class="info-row"><span class="ico">{_SVG_PIN}</span><span>{_esc(data["client_billing_address"])}</span></div>'
        )
    if data.get("client_cui"):
        client_rows.append(
            f'<div class="info-vat">N° TVA : {_esc(data["client_cui"])}</div>'
        )

    # Chantier card rows
    chantier_rows = [
        f'<div class="info-row info-site"><span class="ico">{_SVG_PIN}</span><span>{_esc(data["site_address"])}</span></div>'
    ]
    if data.get("client_email"):
        chantier_rows.append(
            f'<div class="info-row"><span class="ico">{_SVG_MAIL}</span><span style="word-break:break-all;">{_esc(data["client_email"])}</span></div>'
        )

    # Totals section
    totals_parts = []
    if data.get("discount_amount", 0) > 0:
        disc_lbl = f"{_t['discount']} ({data['discount_pct']:g}%)" if data.get("discount_pct", 0) > 0 else _t["discount"]
        totals_parts.append(
            f'<div class="tot-line tot-disc"><span>{_esc(disc_lbl)}</span><span>- {_fmt_num(data["discount_amount"])} €</span></div>'
        )
    totals_parts.append(
        f'<div class="tot-line"><span>{_esc(_t["total_net"])}</span><span>{_fmt_num(data["total_net"])} €</span></div>'
    )
    if data.get("vat_percent", 0) > 0:
        vat_str = _fmt_qty(data["vat_percent"])
        totals_parts.append(
            f'<div class="tot-line"><span>{_esc(_t["vat_label"])} ({vat_str}%)</span><span>{_fmt_num(data["total_vat"])} €</span></div>'
        )
    else:
        totals_parts.append(
            f'<div class="tot-line tot-muted"><span>{_esc(_t["vat_none"])}</span><span>0.00 €</span></div>'
        )
    totals_parts.append(
        f'<div class="tot-final"><span>{_esc(_t["total_label"])}</span><span>{_fmt_num(data["total_gross"])} €</span></div>'
    )
    totals_html = "\n".join(totals_parts)

    # Signature box (Client left, Company right — matches DevisView.jsx)
    sig_val = data.get("signature")
    if sig_val == "accepted_without_signature":
        client_sig_html = (
            f'<div class="sig-box sig-signed">'
            f'  <div class="sig-ok">{_esc(_t["accepted_online"])}</div>'
            f'  <div class="sig-ok-sub">{_esc(_t["accepted_no_sig"])}</div>'
            f'</div>'
            f'<div class="sig-date">Date : {_esc(data.get("signature_date") or data["issue_date"])}</div>'
        )
    elif sig_val and str(sig_val).startswith(("data:image", "http://", "https://")):
        client_sig_html = (
            f'<div class="sig-box sig-signed">'
            f'  <img src="{_esc(sig_val)}" alt="Signature" style="max-height:58px;object-fit:contain;" />'
            f'</div>'
            f'<div class="sig-date">Date : {_esc(data.get("signature_date") or data["issue_date"])}</div>'
        )
    else:
        client_sig_html = (
            f'<div class="sig-box"></div>'
            f'<div class="sig-date">Date : _______________</div>'
        )

    date_est_html = ""
    if data.get("intervention_date"):
        date_est_html = (
            f'<div class="est-date">'
            f'  <span class="est-lbl">{_esc(_t["date_est"])}</span> '
            f'  <span class="est-val">{_esc(data["intervention_date"])}</span>'
            f'</div>'
        )

    footer_text = _t["inv_footer"] if is_invoice else _t["cond_text"]

    return f"""<!DOCTYPE html>
<html lang="{lang}">
<head>
<meta charset="UTF-8" />
<style>
  @page {{
    size: A4;
    margin: 12mm 12mm 14mm 12mm;
  }}
  * {{
    box-sizing: border-box;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }}
  body {{
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", Arial, sans-serif;
    margin: 0;
    padding: 0;
    color: #1e293b;
    background: #ffffff;
    font-size: 12px;
    line-height: 1.45;
  }}
  .sheet {{
    width: 100%;
    background: #ffffff;
  }}
  /* Header */
  .top-row {{
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
  }}
  .brand-logo {{
    height: 46px;
    max-width: 220px;
    object-fit: contain;
    display: block;
    margin-bottom: 6px;
  }}
  .brand-meta {{
    font-size: 10.5px;
    color: #64748b;
    line-height: 1.45;
  }}
  .doc-meta {{
    text-align: right;
    white-space: nowrap;
  }}
  .doc-title {{
    font-size: 14px;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #334155;
  }}
  .doc-num {{
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #64748b;
    margin-top: 2px;
  }}
  .doc-dates {{
    margin-top: 8px;
    font-size: 11px;
    color: #64748b;
    line-height: 1.5;
  }}
  .doc-dates strong {{
    color: #1e293b;
  }}
  .accent-line {{
    margin-top: 14px;
    height: 2px;
    border-radius: 999px;
    background: {primary}55;
  }}
  /* Client & Chantier 2-col cards */
  .cards-grid {{
    margin-top: 14px;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
  }}
  .info-card {{
    background: #f8fafc;
    border: 1px solid #f1f5f9;
    border-radius: 14px;
    padding: 13px 15px;
  }}
  .card-eyebrow {{
    font-size: 9.5px;
    font-weight: 900;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #94a3b8;
    margin-bottom: 8px;
  }}
  .info-row {{
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11.5px;
    color: #475569;
    margin-top: 5px;
  }}
  .info-row:first-of-type {{
    margin-top: 0;
  }}
  .info-name {{
    font-size: 13px;
    font-weight: 700;
    color: #1e293b;
  }}
  .info-site {{
    font-size: 12px;
    font-weight: 600;
    color: #334155;
  }}
  .info-vat {{
    font-size: 10.5px;
    color: #94a3b8;
    margin-top: 6px;
    padding-left: 26px;
  }}
  .ico {{
    width: 19px;
    height: 19px;
    border-radius: 999px;
    background: #0f172a;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }}
  /* Items 5-col card rows (exact DevisView.jsx look) */
  .items-wrap {{
    margin-top: 16px;
  }}
  .cols-head {{
    display: grid;
    grid-template-columns: 5fr 1fr 1.6fr 2fr 2fr;
    gap: 10px;
    padding: 6px 14px;
    font-size: 9.5px;
    font-weight: 900;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #94a3b8;
  }}
  .sec-header {{
    background: #0f172a;
    color: #F7CA31;
    border-radius: 10px;
    padding: 7px 14px;
    font-size: 11px;
    font-weight: 900;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    margin-bottom: 6px;
    page-break-inside: avoid;
    break-inside: avoid;
  }}
  .item-row {{
    display: grid;
    grid-template-columns: 5fr 1fr 1.6fr 2fr 2fr;
    gap: 10px;
    align-items: center;
    background: #f8fafc;
    border: 1px solid #f1f5f9;
    border-radius: 10px;
    padding: 9px 14px;
    margin-bottom: 5px;
    page-break-inside: avoid;
    break-inside: avoid;
  }}
  .col-desc {{
    font-size: 12px;
    font-weight: 500;
    color: #334155;
    word-break: break-word;
  }}
  .col-qty {{
    text-align: center;
    font-size: 12px;
    font-weight: 500;
    color: #475569;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }}
  .col-unit {{
    text-align: center;
    font-size: 9.5px;
    font-weight: 700;
    color: #64748b;
    text-transform: uppercase;
    white-space: nowrap;
  }}
  .col-pu {{
    text-align: right;
    font-size: 12px;
    color: #475569;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }}
  .col-tot {{
    text-align: right;
    font-size: 12px;
    font-weight: 700;
    color: #1e293b;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }}
  .sub-row {{
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 16px;
    background: #f1f5f9;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    padding: 7px 14px;
    margin: 4px 0 8px 0;
    page-break-inside: avoid;
    break-inside: avoid;
  }}
  .sub-lbl {{
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #475569;
  }}
  .sub-val {{
    font-size: 12px;
    font-weight: 900;
    color: #0f172a;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    min-width: 82px;
    text-align: right;
  }}
  /* Totals */
  .totals-wrap {{
    display: flex;
    justify-content: flex-end;
    margin-top: 14px;
    page-break-inside: avoid;
    break-inside: avoid;
  }}
  .totals-box {{
    width: 270px;
  }}
  .tot-line {{
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 4px 12px;
    font-size: 12.5px;
    font-weight: 700;
    color: #475569;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }}
  .tot-disc {{
    color: #059669;
  }}
  .tot-muted {{
    color: #94a3b8;
    font-size: 11px;
    font-style: italic;
    font-weight: 600;
  }}
  .tot-final {{
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-top: 6px;
    padding: 10px 14px;
    border-radius: 12px;
    background: #0f172a;
    color: #F7CA31;
    font-size: 15px;
    font-weight: 900;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }}
  /* Footer & Signatures */
  .footer-block {{
    margin-top: 18px;
    padding-top: 14px;
    border-top: 1px solid #f1f5f9;
    page-break-inside: avoid;
    break-inside: avoid;
  }}
  .est-date {{
    margin-bottom: 8px;
    font-size: 11.5px;
  }}
  .est-lbl {{
    font-weight: 700;
    color: #64748b;
  }}
  .est-val {{
    font-weight: 800;
    color: #1e293b;
  }}
  .cond-title {{
    font-size: 11px;
    font-weight: 700;
    color: #64748b;
    margin: 0 0 3px 0;
  }}
  .cond-text {{
    font-size: 10.5px;
    color: #94a3b8;
    margin: 0;
    line-height: 1.5;
  }}
  .sig-grid {{
    margin-top: 18px;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 24px;
  }}
  .sig-lbl {{
    font-size: 9.5px;
    font-weight: 900;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #94a3b8;
    margin-bottom: 6px;
  }}
  .sig-box {{
    height: 76px;
    border: 2px dashed #e2e8f0;
    border-radius: 14px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 8px;
  }}
  .sig-signed {{
    border-style: solid;
    border-color: #a7f3d0;
    background: #ecfdf5;
  }}
  .sig-ok {{
    color: #047857;
    font-weight: 700;
    font-size: 12px;
  }}
  .sig-ok-sub {{
    color: #059669;
    font-size: 10px;
  }}
  .sig-date {{
    margin-top: 6px;
    font-size: 10px;
    color: #94a3b8;
    font-weight: 600;
  }}
</style>
</head>
<body>
  <div class="sheet">
    <div class="top-row">
      <div>
        <img src="{org_logo}" alt="{org_name}" class="brand-logo" />
        <div class="brand-meta">
          Rue de Clair Fontaine 162, 7160 Chapelle-lez-Herlaimont<br/>
          N° TVA : BE0755686913 · Belgique
        </div>
      </div>
      <div class="doc-meta">
        <div class="doc-title">{_esc(doc_title)}</div>
        <div class="doc-num">N° {_esc(data["doc_number"])}</div>
        <div class="doc-dates">
          <div>{_esc(_t["date"])} <strong>{_esc(data["issue_date"])}</strong></div>
          {"" if is_invoice else f'<div>{_esc(_t["valid_days"])}</div>'}
        </div>
      </div>
    </div>

    <div class="accent-line"></div>

    <div class="cards-grid">
      <div class="info-card">
        <div class="card-eyebrow">{_esc(_t["client"])}</div>
        {"".join(client_rows)}
      </div>
      <div class="info-card">
        <div class="card-eyebrow">{_esc(_t["chantier"])}</div>
        {"".join(chantier_rows)}
      </div>
    </div>

    <div class="items-wrap">
      <div class="cols-head">
        <div>{_esc(_t["desc"])}</div>
        <div style="text-align:center;">{_esc(_t["qty"])}</div>
        <div style="text-align:center;">{_esc(_t["unit"])}</div>
        <div style="text-align:right;">{_esc(_t["pu"])}</div>
        <div style="text-align:right;">{_esc(_t["total"])}</div>
      </div>
      {rows_html}
    </div>

    <div class="totals-wrap">
      <div class="totals-box">
        {totals_html}
      </div>
    </div>

    <div class="footer-block">
      {date_est_html}
      <p class="cond-title">{_esc(_t["cond_title"])}</p>
      <p class="cond-text">{_esc(footer_text)}</p>

      <div class="sig-grid">
        <div>
          <div class="sig-lbl">{_esc(data["client_name"] or _t["sign_client"])}</div>
          {client_sig_html}
        </div>
        <div>
          <div class="sig-lbl">{org_name}</div>
          <div class="sig-box">
            <img src="{org_logo}" alt="{org_name}" style="max-height:46px;max-width:140px;object-fit:contain;opacity:0.35;" />
          </div>
          <div class="sig-date">&nbsp;</div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>"""


def get_html_template(work_order, client=None):
    """Generates the official HTML template for the PDF Invoice (Facture)."""
    data = _compute_pdf_data(work_order, client, is_invoice=True)
    return _render_official_document_html(data)


def get_quote_html_template(work_order, client=None):
    """Generates the official HTML template for the PDF Quote (Devis) matching DevisView.jsx."""
    data = _compute_pdf_data(work_order, client, is_invoice=False)
    return _render_official_document_html(data)


async def generate_invoice_pdf(work_order, client=None):
    """Generates an Invoice PDF using Playwright asynchronously."""
    try:
        html_content = get_html_template(work_order, client)
        upload_dir = os.path.join(os.getcwd(), "uploads", "pdfs")
        os.makedirs(upload_dir, exist_ok=True)
        filename = f"facture_{work_order.invoice_number or work_order.id[:8]}_{uuid.uuid4().hex[:6]}.pdf"
        filepath = os.path.join(upload_dir, filename)

        async with async_playwright() as p:
            browser = await p.chromium.launch(headless=True)
            page = await browser.new_page()
            await page.set_content(html_content, wait_until="networkidle")
            await page.pdf(path=filepath, format="A4", print_background=True)
            await browser.close()

        logger.info(f"Invoice PDF generated successfully at {filepath}")
        return filepath
    except Exception as e:
        logger.error(f"Error generating Invoice PDF: {e}")
        return None


async def generate_quote_pdf(work_order, client=None):
    """Generates a Quote PDF (Devis) using Playwright asynchronously."""
    try:
        html_content = get_quote_html_template(work_order, client)
        upload_dir = os.path.join(os.getcwd(), "uploads", "pdfs")
        os.makedirs(upload_dir, exist_ok=True)
        filename = f"devis_{work_order.quote_number or work_order.id[:8]}_{uuid.uuid4().hex[:6]}.pdf"
        filepath = os.path.join(upload_dir, filename)

        async with async_playwright() as p:
            browser = await p.chromium.launch(headless=True)
            page = await browser.new_page()
            await page.set_content(html_content, wait_until="networkidle")
            await page.pdf(path=filepath, format="A4", print_background=True)
            await browser.close()

        logger.info(f"Quote PDF generated successfully at {filepath}")
        return filepath
    except Exception as e:
        logger.error(f"Error generating Quote PDF: {e}")
        return None
