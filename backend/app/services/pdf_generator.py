import os
import uuid
from datetime import datetime
from playwright.sync_api import sync_playwright
import logging

logger = logging.getLogger(__name__)

def _compute_pdf_data(work_order, client, is_invoice=False):
    from app.database import SessionLocal
    from app.models import PricingSetting
    db = SessionLocal()
    pricing_settings = None
    client_id = getattr(work_order, 'client_id', None) or (getattr(client, 'id', None) if client else None)
    org_id = getattr(work_order, 'organization_id', None)
    wo_prices = getattr(work_order, 'prices', None) or {}
    allow_pref = not bool(wo_prices.get("disable_preferential_pricing"))
    if allow_pref and client_id and org_id:
        pricing_settings = db.query(PricingSetting).filter(
            PricingSetting.organization_id == org_id,
            PricingSetting.client_id == client_id
        ).first()
    if not pricing_settings and org_id:
        pricing_settings = db.query(PricingSetting).filter(
            PricingSetting.organization_id == org_id,
            PricingSetting.client_id == None
        ).first()
    if not pricing_settings:
        pricing_settings = db.query(PricingSetting).filter(PricingSetting.client_id == None).first()
    db.close()
    
    def safe_str(val):
        return str(val) if val is not None else ""
        
    doc_number = safe_str(work_order.invoice_number if is_invoice else work_order.quote_number)
    if not doc_number:
        doc_number = f"INV-{work_order.id[:6]}" if is_invoice else f"DEV-{work_order.id[:6]}"
        
    date_val = work_order.invoiced_at if is_invoice else work_order.created_at
    from datetime import datetime
    issue_date = date_val.strftime('%d.%m.%Y') if date_val else datetime.now().strftime('%d.%m.%Y')
    
    lang = getattr(work_order, 'client_language', 'fr')
    if not lang: lang = 'fr'
    lang = lang.lower().split('-')[0]
    if lang not in ['fr', 'nl', 'en']: lang = 'fr'
    
    t = {
        'fr': {
            'chape_pose': "Pose de chape",
            'extra_thick': "Épaisseur supplémentaire",
            'foil': "Feuille de plastique (Visqueen)",
            'mesh': "Armature (Paillasse)",
            'fiber': "Fibre + Duramint",
            'transport': "Transport",
            'labor': "Main-d'œuvre",
            'chape': "Chape",
            'discount': "Remise",
            'tbd': "À déterminer"
        },
        'nl': {
            'chape_pose': "Chape plaatsing",
            'extra_thick': "Extra dikte",
            'foil': "Plastic folie (Visqueen)",
            'mesh': "Wapening (Netten)",
            'fiber': "Vezel + Duramint",
            'transport': "Transport",
            'labor': "Arbeidskosten",
            'chape': "Chape",
            'discount': "Korting",
            'tbd': "Te bepalen"
        },
        'en': {
            'chape_pose': "Screed placement",
            'extra_thick': "Extra thickness",
            'foil': "Plastic foil (Visqueen)",
            'mesh': "Mesh reinforcement",
            'fiber': "Fiber + Duramint",
            'transport': "Transport",
            'labor': "Labor",
            'chape': "Screed",
            'discount': "Discount",
            'tbd': "To be determined"
        }
    }
    _t = t[lang]
    
    client_name = safe_str(client.name if client else work_order.client_name)
    client_cui = safe_str(client.cui if client else "")
    client_address = safe_str(client.address if client else work_order.site_address)
    
    prices = work_order.prices or {}
    proforma = work_order.proforma_data or {}
    items = proforma.get("items") or []
    
    if not items:
        volumes = work_order.volumes or []
        chape_vols = [v for v in volumes if isinstance(v, dict) and ('chape' in str(v.get('label', '')).lower() or 'sapa' in str(v.get('label', '')).lower() or 'apă' in str(v.get('label', '')).lower() or str(v.get('label', '')).isdigit())]
        has_mult_chape = len(chape_vols) > 1
        
        pur_vols = [v for v in volumes if isinstance(v, dict) and 'isolation' in str(v.get('label', '')).lower() and 'pur' in str(v.get('label', '')).lower()]
        has_mult_pur = len(pur_vols) > 1
        
        eps_vols = [v for v in volumes if isinstance(v, dict) and 'isolation' in str(v.get('label', '')).lower() and 'eps' in str(v.get('label', '')).lower()]
        has_mult_eps = len(eps_vols) > 1

        c_idx = 0
        p_idx = 0
        e_idx = 0

        chape_items = []
        isolation_items = []
        other_items = []
        total_chape_surf = sum(float(v.get('quantity', 0) or 0) for v in chape_vols)

        for vol in volumes:
            surface = float(vol.get('quantity', 0) or 0)
            thick = float(vol.get('thickness', 0) or 0)
            lbl = str(vol.get('label', '')).lower()
            
            if surface > 0:
                if 'chape' in lbl or 'sapa' in lbl or 'apă' in lbl or lbl.isdigit():
                    c_idx += 1
                    std_thick = float(prices.get('standard_thickness', 5))
                    extra_thick = max(0, thick - std_thick)
                    
                    chape_num_suffix = f" {c_idx}" if has_mult_chape else ""
                    base_rate = float(prices.get('base', 12.5))
                    if prices.get('base_large') is not None and prices.get('base_threshold') is not None:
                        base_rate = float(prices['base_large']) if total_chape_surf > float(prices['base_threshold']) else float(prices.get('base_price_sqm', prices.get('base', 12.5)))
                    chape_vol_m3 = (surface * thick) / 100.0
                    chape_items.append({"desc": f"{_t['chape_pose']}{chape_num_suffix} ({surface:g} m² × {thick:g} cm · {chape_vol_m3:.2f} m³)", "qty": surface, "price": base_rate})
                    if extra_thick > 0:
                        extra_rate = float(prices.get('extra', prices.get('extra_thickness_price_per_cm', 1.25)))
                        if prices.get('extra_large') is not None and prices.get('extra_threshold') is not None:
                            extra_rate = float(prices['extra_large']) if total_chape_surf > float(prices['extra_threshold']) else float(prices.get('extra_thickness_price_per_cm', prices.get('extra', 1.25)))
                        chape_items.append({"desc": f"{_t['extra_thick']}{chape_num_suffix} (+{extra_thick:g} cm · {surface:g} m²)", "qty": surface, "price": extra_thick * extra_rate})
                    if vol.get('has_foil'):
                        foil_desc = f"{_t['foil']} (Chape {c_idx})" if has_mult_chape else _t['foil']
                        chape_items.append({"desc": foil_desc, "qty": surface, "price": float(prices.get('foil', 1.2))})
                    if vol.get('has_mesh'):
                        mesh_desc = f"{_t['mesh']} (Chape {c_idx})" if has_mult_chape else _t['mesh']
                        chape_items.append({"desc": mesh_desc, "qty": surface, "price": float(prices.get('mesh', 2.5))})
                    if vol.get('has_fiber') or vol.get('has_duramint'):
                        fiber_desc = f"{_t['fiber']} (Chape {c_idx})" if has_mult_chape else _t['fiber']
                        fiber_rate = float(prices.get('fiber', 2.5 if total_chape_surf <= 200 else 2.0))
                        if prices.get('fiber_large') is not None and prices.get('fiber_threshold') is not None:
                            fiber_rate = float(prices['fiber_large']) if total_chape_surf > float(prices['fiber_threshold']) else float(prices.get('fiber_price_sqm', prices.get('fiber', 2.5)))
                        chape_items.append({"desc": fiber_desc, "qty": surface, "price": fiber_rate})
                        
                elif 'isolation' in lbl and 'pur' in lbl:
                    from app.services.pur_pricing import (
                        calculate_pur_price,
                        calculate_legacy_pur_price,
                        get_pur_option_price,
                        is_legacy_pur_snapshot,
                    )
                    p_idx += 1
                    pur_num_suffix = f" {p_idx}" if has_mult_pur else ""
                    pur_thick = thick or 3
                    legacy_pur = is_legacy_pur_snapshot(prices)
                    if legacy_pur:
                        pur_calc = calculate_legacy_pur_price(surface, pur_thick, prices)
                        opt_asp = float(prices.get('pur_opt_aspiration') if prices.get('pur_opt_aspiration') is not None else 2.00)
                        opt_niv = float(prices.get('pur_opt_niveller') if prices.get('pur_opt_niveller') is not None else 4.25)
                        opt_pon = float(prices.get('pur_opt_poncage') if prices.get('pur_opt_poncage') is not None else 1.50)
                        opt_pro = float(prices.get('pur_opt_protection') if prices.get('pur_opt_protection') is not None else 1.50)
                    else:
                        pur_calc = calculate_pur_price(surface, pur_thick, prices)
                        opt_asp = get_pur_option_price(prices, 'pur_opt_aspiration')
                        opt_niv = get_pur_option_price(prices, 'pur_opt_niveller')
                        opt_pon = get_pur_option_price(prices, 'pur_opt_poncage')
                        opt_pro = get_pur_option_price(prices, 'pur_opt_protection')
                    
                    pur_vol_m3 = (surface * pur_thick) / 100.0
                    if pur_calc["is_forfait"]:
                        isolation_items.append({"desc": f"Isolation PUR{pur_num_suffix} ({surface:g} m² × {pur_thick:g} cm · {pur_vol_m3:.2f} m³ — Forfait <50 m²)", "qty": 1, "price": pur_calc["unit_price"]})
                    else:
                        isolation_items.append({"desc": f"Isolation PUR{pur_num_suffix} ({surface:g} m² × {pur_thick:g} cm · {pur_vol_m3:.2f} m³)", "qty": surface, "price": pur_calc["unit_price"]})
                    if vol.get('pur_aspiration'):
                        isolation_items.append({"desc": f"{'Aspiration' if legacy_pur else 'Nettoyage'}{pur_num_suffix}", "qty": surface, "price": opt_asp})
                    if vol.get('pur_niveller'):
                        isolation_items.append({"desc": f"{'Nivellement au laser' if legacy_pur else 'Projection PUR au laser'}{pur_num_suffix}", "qty": surface, "price": opt_niv})
                    if vol.get('pur_poncage'):
                        isolation_items.append({"desc": f"{'Ponçage' if legacy_pur else 'Rabotage'}{pur_num_suffix}", "qty": surface, "price": opt_pon})
                    if vol.get('pur_protection'):
                        isolation_items.append({"desc": f"Protection{pur_num_suffix}", "qty": surface, "price": opt_pro})
                        
                    pur_discount_pct = float(prices.get('pur_discount_pct', 0))
                    if pur_discount_pct > 0:
                        total_pur = pur_calc["total"]
                        if vol.get('pur_aspiration'): total_pur += opt_asp * surface
                        if vol.get('pur_niveller'): total_pur += opt_niv * surface
                        if vol.get('pur_poncage'): total_pur += opt_pon * surface
                        if vol.get('pur_protection'): total_pur += opt_pro * surface
                        
                        isolation_items.append({"desc": f"Remise PUR{pur_num_suffix} ({pur_discount_pct}%)", "qty": 1, "price": -(total_pur * pur_discount_pct / 100)})
                        
                elif 'isolation' in lbl and 'eps' in lbl:
                    e_idx += 1
                    eps_num_suffix = f" {e_idx}" if has_mult_eps else ""
                    eps_vol = float(vol.get('volume_m3') or (surface * thick / 100))
                    eps_price = 0
                    if prices.get('custom_eps_price_flat') not in (None, ""):
                        eps_price = float(prices['custom_eps_price_flat'])
                    elif prices.get('custom_eps_price_per_m3') not in (None, ""):
                        eps_price = eps_vol * float(prices['custom_eps_price_per_m3'])
                    else:
                        tiers = prices.get('eps_volume_thresholds', [])
                        if not tiers:
                            tiers = [{'max_m3': 10, 'price_flat': 1495}, {'max_m3': 20, 'price_per_m3': 160},
                                     {'max_m3': 40, 'price_per_m3': 155}, {'max_m3': 99999, 'price_per_m3': 150}]
                        for t in tiers:
                            if eps_vol <= float(t.get('max_m3', 99999)):
                                if t.get('price_flat'):
                                    eps_price = float(t['price_flat'])
                                else:
                                    eps_price = eps_vol * float(t.get('price_per_m3', 150))
                                break
                    isolation_items.append({"desc": f"Isolation EPS{eps_num_suffix} ({surface:g} m² × {thick:g} cm · {eps_vol:.2f} m³)", "qty": 1, "price": eps_price})
                    
                    eps_discount_pct = float(prices.get('eps_discount_pct', 0))
                    if eps_discount_pct > 0:
                        isolation_items.append({"desc": f"{_t['discount']} EPS ({eps_discount_pct}%)", "qty": 1, "price": -(eps_price * eps_discount_pct / 100)})
                else:
                    other_items.append({"desc": lbl or "Volume", "qty": surface, "price": float(work_order.estimated_price or 0) / (surface or 1)})

        # Forfait (Seuil de surface) - imediat după Chape
        total_chape_surf = sum(float(v.get('quantity', 0) or 0) for v in chape_vols)
        if total_chape_surf > 0:
            custom_thresh = prices.get('custom_threshold')
            threshold_charge = 0
            threshold_label = "Forfait"
            if custom_thresh not in (None, ""):
                threshold_charge = float(custom_thresh)
            else:
                thresholds = prices.get('surface_thresholds') or []
                for t in thresholds:
                    min_s = float(t.get('min_sqm', 0))
                    max_s = float(t.get('max_sqm', 999999))
                    if min_s <= total_chape_surf <= max_s:
                        threshold_charge = float(t.get('extra_charge', 0))
                        threshold_label = f"Forfait ({min_s:g}–{max_s:g} m²)"
                        break
            if threshold_charge > 0:
                chape_items.append({"id": "threshold", "desc": threshold_label, "qty": 1, "price": threshold_charge})

        has_chape = len(chape_items) > 0
        has_iso = len(isolation_items) > 0
        show_chape_sub = has_chape and (has_iso or len(chape_vols) > 1)
        show_iso_sub = has_iso and (has_chape or (len(pur_vols) + len(eps_vols) > 1))

        chape_subtotal = sum(float(i.get('qty', 1)) * float(i.get('price', 0)) for i in chape_items)
        iso_subtotal = sum(float(i.get('qty', 1)) * float(i.get('price', 0)) for i in isolation_items)

        items = []
        if show_chape_sub:
            items.append({"isHeader": True, "headerLabel": "Chape"})
        items.extend(chape_items)
        if show_chape_sub:
            items.append({"isSubtotal": True, "subtotalLabel": "Sous-total Chape", "subtotalAmount": chape_subtotal})

        if show_iso_sub:
            items.append({"isHeader": True, "headerLabel": "Isolation"})
        items.extend(isolation_items)
        if show_iso_sub:
            items.append({"isSubtotal": True, "subtotalLabel": "Sous-total Isolation", "subtotalAmount": iso_subtotal})

        items.extend(other_items)

    has_transport = any("transport" in str(item.get("id", "")).lower() or "transport" in str(item.get("desc", "")).lower() for item in items)
    if not has_transport:
        truck_cost = float(prices.get("truck_cost") or 0)
        dist_km = float(work_order.route_distance_km or 0)
        if dist_km <= 0:
            dist_km = float(prices.get("distance_km") or 0) * 2
        
        if truck_cost <= 0 and pricing_settings and dist_km > 0:
            truck_flat = float(pricing_settings.truck_extra_price_flat or 0)
            dist_threshold = float(pricing_settings.truck_distance_threshold_km or 50)
            surf_threshold = float(pricing_settings.truck_surface_threshold_free_sqm or 500)
            
            total_surface = 0
            for v in (work_order.volumes or []):
                lbl = str(v.get('label', '')).lower()
                if 'chape' in lbl or 'sapa' in lbl or 'apă' in lbl:
                    total_surface += float(v.get('quantity') or 0)
                    
            one_way = dist_km if dist_km > 500 else dist_km / 2
            if truck_flat > 0 and one_way > dist_threshold and total_surface <= surf_threshold:
                truck_cost = truck_flat
                
        if truck_cost > 0:
            desc = _t['transport']
            items.append({"id": "transport_auto", "desc": desc, "qty": 1, "price": truck_cost})

    table_rows = ""
    total_net = 0.0
    for item in items:
        if item.get("isHeader"):
            h_lbl = item.get("headerLabel") or item.get("desc") or ""
            table_rows += f"""
            <tr style="background-color: #0f172a;">
                <td colspan="4" style="font-weight: 800; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #F7CA31; padding: 6px 10px;">{h_lbl}</td>
            </tr>
            """
            continue
        if item.get("isSubtotal"):
            st_lbl = item.get("subtotalLabel") or "Sous-total"
            st_amt = float(item.get("subtotalAmount", 0))
            table_rows += f"""
            <tr style="background-color: #f8fafc; border-top: 1px dashed #cbd5e1; border-bottom: 1px dashed #cbd5e1;">
                <td colspan="3" style="font-weight: 700; text-align: right; text-transform: uppercase; font-size: 11px; color: #475569; padding: 6px 10px;">{st_lbl} :</td>
                <td style="font-weight: 800; text-align: right; font-size: 11px; color: #0f172a; padding: 6px 10px;">€{st_amt:.2f}</td>
            </tr>
            """
            continue

        qty = float(item.get('qty', 1))
        price = float(item.get('price', 0))
        row_total = qty * price
        total_net += row_total
        
        desc = item.get('desc', '')
        desc_lower = desc.lower()
        if 'șapă' in desc_lower or 'sapa' in desc_lower:
            desc = _t['chape']
        elif 'manoper' in desc_lower:
            desc = _t['labor']
            
        table_rows += f"""
        <tr>
            <td>{desc}</td>
            <td style="text-align: right;">{qty}</td>
            <td style="text-align: right;">€{price:.2f}</td>
            <td style="text-align: right;">€{row_total:.2f}</td>
        </tr>
        """

    discount_amount = float(proforma.get("discountAmount", 0))
    if discount_amount == 0 and float(prices.get("discount_pct", 0)) > 0:
        # Match computeChapeTotal / DevisView isChapeItem:
        # Include base, extra, foil, mesh, fiber, threshold, transport
        # Exclude PUR, EPS, aspiration, nivellement, ponçage, protection
        chape_total = 0
        for item in items:
            if item.get("isHeader") or item.get("isSubtotal"):
                continue
            d = str(item.get('desc', '')).lower()
            if not ('pur' in d or 'eps' in d or 'aspiration' in d or 'nivellement' in d or 'ponçage' in d or 'protection' in d or 'isolation' in d):
                chape_total += float(item.get('qty', 1)) * float(item.get('price', 0))
        discount_amount = chape_total * (float(prices.get("discount_pct", 0)) / 100) + float(prices.get("discount", 0))

    if discount_amount > 0:
        table_rows += f"""
        <tr>
            <td>{_t['discount']} {_t['chape']}</td>
            <td style="text-align: right;"></td>
            <td style="text-align: right;"></td>
            <td style="text-align: right; color: red;">-€{discount_amount:.2f}</td>
        </tr>
        """
        total_net -= discount_amount

    vat_percent = 21.0
    if 'vat_type' in prices:
        try:
            vat_percent = float(prices['vat_type'] or 21)
        except:
            pass
            
    total_vat = total_net * (vat_percent / 100)
    total_gross = total_net + total_vat

    start_d = getattr(work_order, 'start_date', None)
    approx_d = getattr(work_order, 'approximate_date', None)
    
    if start_d:
        if hasattr(start_d, 'strftime'):
            intervention_date = start_d.strftime('%d.%m.%Y')
        else:
            intervention_date = str(start_d)[:10]
    elif approx_d:
        if hasattr(approx_d, 'strftime'):
            intervention_date = approx_d.strftime('%d.%m.%Y')
        else:
            intervention_date = str(approx_d)[:10]
    else:
        intervention_date = _t['tbd']

    return {
        "doc_number": doc_number,
        "issue_date": issue_date,
        "intervention_date": intervention_date,
        "client_name": client_name,
        "client_address": client_address,
        "client_cui": client_cui,
        "table_rows": table_rows,
        "total_net": total_net,
        "total_vat": total_vat,
        "vat_percent": vat_percent,
        "total_gross": total_gross,
        "lang": lang
    }


def get_html_template(work_order, client=None):
    """Generates the HTML template for the PDF invoice/quote"""
    data = _compute_pdf_data(work_order, client, is_invoice=True)
    lang = data.get('lang', 'fr')
    
    t = {
        'fr': {
            'billed_to': "Facturé à:",
            'cui': "CUI / TVA",
            'invoice_title': "FACTURE",
            'invoice_no': "N° de facture:",
            'issue_date': "Date d'émission:",
            'intervention': "Date d'intervention:",
            'desc': "Description",
            'qty': "Quantité",
            'unit_price': "Prix Unitaire",
            'total': "Total",
            'subtotal': "Sous-total (Net):",
            'vat': "TVA",
            'grand_total': "TOTAL À PAYER:",
            'footer': "Merci pour votre confiance. En cas de questions concernant cette facture, n'hésitez pas à nous contacter."
        },
        'nl': {
            'billed_to': "Gefactureerd aan:",
            'cui': "BTW",
            'invoice_title': "FACTUUR",
            'invoice_no': "Factuur Nr:",
            'issue_date': "Uitgiftedatum:",
            'intervention': "Uitvoeringsdatum:",
            'desc': "Beschrijving",
            'qty': "Hoeveelheid",
            'unit_price': "Eenheidsprijs",
            'total': "Totaal",
            'subtotal': "Subtotaal (Netto):",
            'vat': "BTW",
            'grand_total': "TOTAAL TE BETALEN:",
            'footer': "Bedankt voor uw vertrouwen. Bij vragen over deze factuur, neem gerust contact met ons op."
        },
        'en': {
            'billed_to': "Billed to:",
            'cui': "VAT",
            'invoice_title': "INVOICE",
            'invoice_no': "Invoice No:",
            'issue_date': "Issue Date:",
            'intervention': "Intervention Date:",
            'desc': "Description",
            'qty': "Quantity",
            'unit_price': "Unit Price",
            'total': "Total",
            'subtotal': "Subtotal (Net):",
            'vat': "VAT",
            'grand_total': "TOTAL TO PAY:",
            'footer': "Thank you for your business. If you have any questions about this invoice, please contact us."
        }
    }
    _t = t[lang]
    invoice_number = data['doc_number']
    issue_date = data['issue_date']
    intervention_date = data['intervention_date']
    client_name = data['client_name']
    client_cui = data['client_cui']
    client_address = data['client_address']
    table_rows = data['table_rows']
    total_net = data['total_net']
    total_vat = data['total_vat']
    vat_percent = data['vat_percent']
    total_gross = data['total_gross']

    html = f"""
    <!DOCTYPE html>
    <html lang="fr">
    <head>
        <meta charset="UTF-8">
        <style>
            body {{
                font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;
                margin: 0;
                padding: 40px;
                color: #333;
                font-size: 14px;
            }}
            .header {{
                display: flex;
                justify-content: space-between;
                border-bottom: 2px solid #0056b3;
                padding-bottom: 20px;
                margin-bottom: 30px;
            }}
            .company-details {{
                font-size: 14px;
                color: #555;
            }}
            .company-name {{
                font-size: 24px;
                font-weight: bold;
                color: #0056b3;
                margin-bottom: 5px;
            }}
            .client-section {{
                display: flex;
                justify-content: space-between;
                margin-bottom: 40px;
            }}
            .client-details {{
                background-color: #f8f9fa;
                padding: 15px;
                border-radius: 8px;
                width: 45%;
            }}
            .invoice-meta {{
                width: 45%;
                text-align: right;
            }}
            .invoice-title {{
                font-size: 28px;
                color: #333;
                font-weight: bold;
                margin-bottom: 10px;
            }}
            table {{
                width: 100%;
                border-collapse: collapse;
                margin-bottom: 30px;
            }}
            th {{
                background-color: #0056b3;
                color: white;
                padding: 12px;
                text-align: left;
            }}
            th.right {{ text-align: right; }}
            td {{
                padding: 12px;
                border-bottom: 1px solid #ddd;
            }}
            .totals-section {{
                width: 100%;
                display: flex;
                justify-content: flex-end;
            }}
            .totals-table {{
                width: 300px;
                border-collapse: collapse;
            }}
            .totals-table td {{
                padding: 8px 12px;
                border-bottom: none;
            }}
            .totals-table tr.bold td {{
                font-weight: bold;
                font-size: 16px;
                background-color: #0f172a;
                color: #F7CA31;
                border-top: none;
            }}
            .footer {{
                margin-top: 50px;
                font-size: 12px;
                color: #777;
                text-align: center;
                border-top: 1px solid #eee;
                padding-top: 20px;
            }}
        </style>
    </head>
    <body>
        <div class="header">
            <div>
                <img src="https://davidechape.pontaj.app/davide_logo.png" alt="Davide Chape" style="max-height: 80px; margin-bottom: 10px;" />
                <div class="company-details">
                    Chappelles lez Herlemont<br>
                    Rue de Clair Fontaine 162<br>
                    BE0755686913<br>
                    Belgique
                </div>
            </div>
        </div>

        <div class="client-section">
            <div class="client-details">
                <strong>{_t['billed_to']}</strong><br><br>
                <strong>{client_name}</strong><br>
                {client_address}<br>
                {f"{_t['cui']}: {client_cui}" if client_cui else ""}
            </div>
            <div class="invoice-meta">
                <div class="invoice-title">{_t['invoice_title']}</div>
                <strong>{_t['invoice_no']}</strong> {invoice_number}<br>
                <strong>{_t['issue_date']}</strong> {issue_date}<br>
                <strong>{_t['intervention']}</strong> {intervention_date}
            </div>
        </div>

        <table>
            <thead>
                <tr>
                    <th>{_t['desc']}</th>
                    <th class="right">{_t['qty']}</th>
                    <th class="right">{_t['unit_price']}</th>
                    <th class="right">{_t['total']}</th>
                </tr>
            </thead>
            <tbody>
                {table_rows}
            </tbody>
        </table>

        <div class="totals-section">
            <table class="totals-table">
                <tr>
                    <td>{_t['subtotal']}</td>
                    <td style="text-align: right;">€{total_net:.2f}</td>
                </tr>
                <tr>
                    <td>{_t['vat']} ({vat_percent}%):</td>
                    <td style="text-align: right;">€{total_vat:.2f}</td>
                </tr>
                <tr class="bold">
                    <td>{_t['grand_total']}</td>
                    <td style="text-align: right;">€{total_gross:.2f}</td>
                </tr>
            </table>
        </div>

        <div class="footer">
            {_t['footer']}
        </div>
    </body>
    </html>
    """
    return html

def get_quote_html_template(work_order, client=None):
    """Generates the HTML template for the PDF quote (Devis)"""
    
    data = _compute_pdf_data(work_order, client, is_invoice=False)
    lang = data.get('lang', 'fr')
    
    t = {
        'fr': {
            'quote_for': "Devis pour:",
            'cui': "CUI / TVA",
            'quote_title': "DEVIS ESTIMATIF",
            'quote_no': "N° de devis:",
            'date': "Date:",
            'intervention': "Date d'intervention:",
            'desc': "Description",
            'qty': "Quantité",
            'unit_price': "Prix Unitaire",
            'total': "Total",
            'subtotal': "Sous-total (Net):",
            'vat': "TVA",
            'grand_total': "TOTAL ESTIMATIF:",
            'footer': "Merci pour votre confiance. Ce devis est valable pour une durée de 30 jours."
        },
        'nl': {
            'quote_for': "Offerte voor:",
            'cui': "BTW",
            'quote_title': "RICHTOFFERTE",
            'quote_no': "Offerte Nr:",
            'date': "Datum:",
            'intervention': "Uitvoeringsdatum:",
            'desc': "Beschrijving",
            'qty': "Hoeveelheid",
            'unit_price': "Eenheidsprijs",
            'total': "Totaal",
            'subtotal': "Subtotaal (Netto):",
            'vat': "BTW",
            'grand_total': "TOTAAL RAMING:",
            'footer': "Bedankt voor uw vertrouwen. Deze offerte is 30 dagen geldig."
        },
        'en': {
            'quote_for': "Quote for:",
            'cui': "VAT",
            'quote_title': "ESTIMATED QUOTE",
            'quote_no': "Quote No:",
            'date': "Date:",
            'intervention': "Intervention Date:",
            'desc': "Description",
            'qty': "Quantity",
            'unit_price': "Unit Price",
            'total': "Total",
            'subtotal': "Subtotal (Net):",
            'vat': "VAT",
            'grand_total': "ESTIMATED TOTAL:",
            'footer': "Thank you for your trust. This quote is valid for 30 days."
        }
    }
    _t = t[lang]

    quote_number = data['doc_number']
    issue_date = data['issue_date']
    intervention_date = data['intervention_date']
    client_name = data['client_name']
    client_cui = data['client_cui']
    client_address = data['client_address']
    table_rows = data['table_rows']
    total_net = data['total_net']
    total_vat = data['total_vat']
    vat_percent = data['vat_percent']
    total_gross = data['total_gross']

    html = f"""
    <!DOCTYPE html>
    <html lang="{lang}">
    <head>
        <meta charset="UTF-8">
        <style>
            body {{
                font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;
                margin: 0;
                padding: 40px;
                color: #333;
                font-size: 14px;
            }}
            .header {{
                display: flex;
                justify-content: space-between;
                border-bottom: 2px solid #0056b3;
                padding-bottom: 20px;
                margin-bottom: 30px;
            }}
            .company-details {{
                font-size: 14px;
                color: #555;
            }}
            .company-name {{
                font-size: 24px;
                font-weight: bold;
                color: #0056b3;
                margin-bottom: 5px;
            }}
            .client-section {{
                display: flex;
                justify-content: space-between;
                margin-bottom: 40px;
            }}
            .client-details {{
                background-color: #f8f9fa;
                padding: 15px;
                border-radius: 8px;
                width: 45%;
            }}
            .invoice-meta {{
                width: 45%;
                text-align: right;
            }}
            .invoice-title {{
                font-size: 28px;
                color: #333;
                font-weight: bold;
                margin-bottom: 10px;
            }}
            table {{
                width: 100%;
                border-collapse: collapse;
                margin-bottom: 30px;
            }}
            th {{
                background-color: #0056b3;
                color: white;
                padding: 12px;
                text-align: left;
            }}
            th.right {{ text-align: right; }}
            td {{
                padding: 12px;
                border-bottom: 1px solid #ddd;
            }}
            .totals-section {{
                width: 100%;
                display: flex;
                justify-content: flex-end;
            }}
            .totals-table {{
                width: 300px;
                border-collapse: collapse;
            }}
            .totals-table td {{
                padding: 8px 12px;
                border-bottom: none;
            }}
            .totals-table tr.bold td {{
                font-weight: bold;
                font-size: 16px;
                background-color: #0f172a;
                color: #F7CA31;
                border-top: none;
            }}
            .footer {{
                margin-top: 50px;
                font-size: 12px;
                color: #777;
                text-align: center;
                border-top: 1px solid #eee;
                padding-top: 20px;
            }}
        </style>
    </head>
    <body>
        <div class="header">
            <div>
                <img src="https://davidechape.pontaj.app/davide_logo.png" alt="Davide Chape" style="max-height: 80px; margin-bottom: 10px;" />
                <div class="company-details">
                    Chappelles lez Herlemont<br>
                    Rue de Clair Fontaine 162<br>
                    BE0755686913<br>
                    Belgique
                </div>
            </div>
        </div>

        <div class="client-section">
            <div class="client-details">
                <strong>{_t['quote_for']}</strong><br><br>
                <strong>{client_name}</strong><br>
                {client_address}<br>
                {f"{_t['cui']}: {client_cui}" if client_cui else ""}
            </div>
            <div class="invoice-meta">
                <div class="invoice-title">{_t['quote_title']}</div>
                <strong>{_t['quote_no']}</strong> {quote_number}<br>
                <strong>{_t['date']}</strong> {issue_date}<br>
                <strong>{_t['intervention']}</strong> {intervention_date}
            </div>
        </div>

        <table>
            <thead>
                <tr>
                    <th>{_t['desc']}</th>
                    <th class="right">{_t['qty']}</th>
                    <th class="right">{_t['unit_price']}</th>
                    <th class="right">{_t['total']}</th>
                </tr>
            </thead>
            <tbody>
                {table_rows}
            </tbody>
        </table>

        <div class="totals-section">
            <table class="totals-table">
                <tr>
                    <td>{_t['subtotal']}</td>
                    <td style="text-align: right;">€{total_net:.2f}</td>
                </tr>
                <tr>
                    <td>{_t['vat']} ({vat_percent}%):</td>
                    <td style="text-align: right;">€{total_vat:.2f}</td>
                </tr>
                <tr class="bold">
                    <td>{_t['grand_total']}</td>
                    <td style="text-align: right;">€{total_gross:.2f}</td>
                </tr>
            </table>
        </div>

        <div class="footer">
            {_t['footer']}
        </div>
    </body>
    </html>
    """
    return html

from playwright.async_api import async_playwright
import logging

logger = logging.getLogger(__name__)

async def generate_invoice_pdf(work_order, client=None):
    """
    Generates a PDF using Playwright asynchronously and saves it to the uploads folder.
    Returns the relative path to the generated PDF.
    """
    try:
        html_content = get_html_template(work_order, client)
        
        # Ensure uploads folder exists
        upload_dir = os.path.join(os.getcwd(), "uploads", "pdfs")
        os.makedirs(upload_dir, exist_ok=True)
        
        # Generate unique filename
        filename = f"facture_{work_order.invoice_number or work_order.id[:8]}_{uuid.uuid4().hex[:6]}.pdf"
        filepath = os.path.join(upload_dir, filename)
        
        async with async_playwright() as p:
            browser = await p.chromium.launch(headless=True)
            page = await browser.new_page()
            await page.set_content(html_content, wait_until="networkidle")
            await page.pdf(path=filepath, format="A4", print_background=True)
            await browser.close()
            
        logger.info(f"PDF generated successfully at {filepath}")
        return filepath
    except Exception as e:
        logger.error(f"Error generating PDF: {e}")
        return None

async def generate_quote_pdf(work_order, client=None):
    """
    Generates a Quote PDF (Devis) using Playwright asynchronously.
    """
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
