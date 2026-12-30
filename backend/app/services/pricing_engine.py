def calculate_quote_price(payload: dict, pricing: dict) -> dict:
    """
    Calculates the exact pricing for a quote.
    This is the Single Source of Truth for all engines (devis_online, public_calculator, frontend).
    
    payload: dict containing:
        - surface: float
        - thickness: float
        - has_foil: bool
        - has_mesh: bool
        - needs_isolation: bool
        - isolation_type: str ("pur" | "eps" | None)
        - isolation_surface: float
        - isolation_thickness: float
        - isolation_pur_aspiration: bool
        - isolation_pur_niveller: bool
        - isolation_pur_poncage: bool
        - isolation_pur_protection: bool
        - distance_km: float (ONE WAY straight distance from Base to Client)
    
    pricing: dict containing PricingSettings fields
    """
    if not isinstance(pricing, dict):
        # Allow passing SQLAlchemy model directly
        pricing_dict = {}
        for column in pricing.__table__.columns:
            pricing_dict[column.name] = getattr(pricing, column.name)
        try:
            from sqlalchemy.orm import object_session
            from app.services.pur_pricing import read_setting_pur_matrix
            sess = object_session(pricing)
            if sess is not None and getattr(pricing, "id", None):
                saved_m = read_setting_pur_matrix(sess, pricing.id)
                if saved_m is not None:
                    pricing_dict["pur_price_matrix"] = saved_m
        except Exception:
            pass
        pricing = pricing_dict
        
    surfaces_data = payload.get('surfaces', [])
    if not surfaces_data and payload.get('surface'):
        surfaces_data = [{
            "surface": float(payload.get('surface', 0)),
            "thickness": float(payload.get('thickness', 0)),
            "has_foil": payload.get('has_foil', False),
            "has_mesh": payload.get('has_mesh', False),
            "has_fiber": payload.get('has_fiber', False),
            "has_duramint": payload.get('has_duramint', False),
        }]
        
    total_surface = sum(float(s.get('surface', 0)) for s in surfaces_data)
    distance_km = float(payload.get('distance_km', 0))
    
    if total_surface <= 0 and not payload.get('isolations') and not payload.get('needs_isolation'):
        return {
            "base": 0, "extra": 0, "foil": 0, "mesh": 0, "fiber": 0, 
            "threshold": 0, "truck_cost": 0, "isolation_cost": 0, 
            "total_net": 0, "vat_amount": 0, "distance_km": distance_km,
            "isolation_pur_base": 0, "isolation_pur_opt": 0, "isolation_eps_base": 0,
            "pur_discount_pct": 0, "eps_discount_pct": 0, "min_invoice_adj": 0
        }

    # 1. Base Cost
    base_large_threshold = float(pricing.get('base_large_threshold_sqm', 200.0))
    base_rate_small = float(pricing.get('base_price_sqm', 12.5))
    base_rate_large = float(pricing.get('base_price_sqm_large', base_rate_small))
    base_rate = base_rate_large if total_surface > base_large_threshold else base_rate_small

    # 2. Extra Thickness Cost
    standard_thickness = float(pricing.get('standard_thickness_cm', 5.0))
    extra_thresh = float(pricing.get('extra_thickness_large_threshold_sqm', 200.0))
    extra_rate_small = float(pricing.get('extra_thickness_price_per_cm', 1.25))
    extra_rate_large = float(pricing.get('extra_thickness_price_per_cm_large', extra_rate_small))
    extra_price = extra_rate_large if total_surface > extra_thresh else extra_rate_small

    # 3. Materials Cost
    fiber_thresh = float(pricing.get('fiber_large_threshold_sqm', 200.0))
    fiber_rate_small = float(pricing.get('fiber_price_sqm', 2.5))
    fiber_rate_large = float(pricing.get('fiber_price_sqm_large', fiber_rate_small))
    fiber_rate = fiber_rate_large if total_surface > fiber_thresh else fiber_rate_small

    base_cost = 0.0
    extra_cost = 0.0
    foil_cost = 0.0
    mesh_cost = 0.0
    fiber_cost = 0.0
    items = []

    has_mult_surfaces = len(surfaces_data) > 1
    for s_idx, s in enumerate(surfaces_data):
        s_area = float(s.get('surface', 0))
        s_thick = float(s.get('thickness', 0))
        lbl = s.get('label')
        if not lbl or str(lbl).isdigit() or str(lbl).lower() in ['chape', 'șapă', 'sapa']:
            lbl = f"Chape {s_idx + 1}" if has_mult_surfaces else ""
        lbl_prefix = f"{lbl} - " if lbl else ""
        
        base_cost += base_rate * s_area
        items.append({'label': f'{lbl_prefix}Pose de chape ({s_area:g} m² × {s_thick:g} cm)', 'quantity': s_area, 'unit': 'm²', 'price': base_rate, 'total': base_rate * s_area})
        
        extra_thick = max(0.0, s_thick - standard_thickness)
        if extra_thick > 0:
            extra_cost += extra_thick * extra_price * s_area
            items.append({'label': f'{lbl_prefix}Épaisseur Extra (+{extra_thick:g} cm · {s_area:g} m² × {s_thick:g} cm)', 'quantity': s_area, 'unit': 'm²', 'price': extra_thick * extra_price, 'total': extra_thick * extra_price * s_area})
        
        def _opt_qty(custom_val, fallback):
            try:
                v = float(custom_val)
                return min(fallback, v) if v > 0 else fallback
            except (TypeError, ValueError):
                return fallback

        if s.get('has_foil'):
            foil_rate = float(pricing.get('plastic_foil_price_sqm', 1.2))
            q = _opt_qty(s.get('foil_surface'), s_area)
            foil_cost += foil_rate * q
            items.append({'label': f'{lbl_prefix}Film plastique', 'quantity': q, 'unit': 'm²', 'price': foil_rate, 'total': foil_rate * q})
            
        if s.get('has_mesh'):
            mesh_rate = float(pricing.get('metal_mesh_price_sqm', 2.5))
            q = _opt_qty(s.get('mesh_surface'), s_area)
            mesh_cost += mesh_rate * q
            items.append({'label': f'{lbl_prefix}Treillis métallique', 'quantity': q, 'unit': 'm²', 'price': mesh_rate, 'total': mesh_rate * q})
            
        if s.get('has_fiber') or s.get('has_duramint'):
            q = _opt_qty(s.get('fiber_surface'), s_area)
            fiber_cost += fiber_rate * q
            items.append({'label': f'{lbl_prefix}Fibre / Duramint', 'quantity': q, 'unit': 'm²', 'price': fiber_rate, 'total': fiber_rate * q})

    # 4. Thresholds Cost
    hidden_extra = 0.0
    if total_surface > 0:
        thresholds = pricing.get('surface_thresholds', []) or []
        if isinstance(thresholds, list) and len(thresholds) > 0:
            sorted_thresh = sorted(thresholds, key=lambda x: float(x.get("min_sqm", 0) or 0))
            matched_thresh = None
            for thresh in sorted_thresh:
                min_s = float(thresh.get("min_sqm", 0) or 0)
                max_s = float(thresh.get("max_sqm", 999999) or 999999)
                if min_s <= total_surface < max_s:
                    matched_thresh = thresh
                    break
            if not matched_thresh:
                for thresh in sorted_thresh:
                    min_s = float(thresh.get("min_sqm", 0) or 0)
                    max_s = float(thresh.get("max_sqm", 999999) or 999999)
                    if min_s <= total_surface <= max_s:
                        matched_thresh = thresh
                        break
            if not matched_thresh:
                # Handle decimal surfaces falling between integer gaps (e.g. 40.5 between 40 and 41)
                import math
                floored_surf = math.floor(total_surface)
                for thresh in sorted_thresh:
                    min_s = float(thresh.get("min_sqm", 0) or 0)
                    max_s = float(thresh.get("max_sqm", 999999) or 999999)
                    if min_s <= floored_surf <= max_s:
                        matched_thresh = thresh
                        break
            if matched_thresh:
                charge = float(matched_thresh.get("extra_charge", 0) or 0)
                hidden_extra = charge
                if charge > 0:
                    t_min = float(matched_thresh.get("min_sqm", 0) or 0)
                    t_max = float(matched_thresh.get("max_sqm", 0) or 0)
                    items.append({'label': f'Forfait ({t_min:g}–{t_max:g} m²)', 'quantity': 1, 'unit': 'Forfait', 'price': charge, 'total': charge})

    # 5. Truck Cost
    truck_cost = 0.0
    if total_surface > 0:
        truck_surface_threshold = float(pricing.get('truck_surface_threshold_free_sqm', 500.0))
        if total_surface <= truck_surface_threshold:
            truck_distance_threshold = float(pricing.get('truck_distance_threshold_km', 50.0))
            if distance_km > truck_distance_threshold:
                truck_cost = float(pricing.get('truck_extra_price_flat', 0.0))
                if truck_cost > 0:
                    items.append({'label': f'Transport / Déplacement ({round(distance_km)} km)', 'quantity': 1, 'unit': 'Forfait', 'price': truck_cost, 'total': truck_cost})

    # 6. Isolation Cost
    isolation_cost = 0.0
    iso_pur_opt_total = 0.0
    iso_pur_base = 0.0
    iso_eps_base = 0.0
    
    isolations_data = payload.get('isolations', [])
    if not isolations_data and payload.get('needs_isolation') and payload.get('isolation_type') and payload.get('isolation_surface'):
        isolations_data = [{
            "type": payload.get('isolation_type'),
            "surface": float(payload.get('isolation_surface', 0)),
            "thickness": float(payload.get('isolation_thickness', 3.0)),
            "pur_aspiration": payload.get('isolation_pur_aspiration', False),
            "pur_niveller": payload.get('isolation_pur_niveller', False),
            "pur_poncage": payload.get('isolation_pur_poncage', False),
            "pur_protection": payload.get('isolation_pur_protection', False)
        }]

    has_pur = False
    pur_count = sum(1 for i in isolations_data if i.get('type') == 'pur')
    eps_count = sum(1 for i in isolations_data if i.get('type') == 'eps')
    pur_idx = 0
    eps_idx = 0
    
    from app.services.pur_pricing import calculate_pur_price, get_pur_option_price
    for iso in isolations_data:
        iso_type = iso.get('type')
        iso_surface = float(iso.get('surface', 0))
        iso_thick = float(iso.get('thickness', 3.0))
        
        if iso_type == "pur":
            has_pur = True
            pur_idx += 1
            pur_lbl = f"Isolation PUR {pur_idx}" if pur_count > 1 else "Isolation PUR"
            pur_calc = calculate_pur_price(iso_surface, iso_thick, pricing)
            iso_pur_base += pur_calc["total"]
            if pur_calc["total"] > 0:
                if pur_calc["is_forfait"]:
                    items.append({
                        'label': f'{pur_lbl} ({iso_surface:g} m² × {iso_thick:g} cm — Forfait <50 m²)',
                        'quantity': 1,
                        'unit': 'Forfait',
                        'price': pur_calc["unit_price"],
                        'total': pur_calc["total"],
                    })
                else:
                    items.append({
                        'label': f'{pur_lbl} ({iso_surface:g} m² × {iso_thick:g} cm)',
                        'quantity': iso_surface,
                        'unit': 'm²',
                        'price': pur_calc["unit_price"],
                        'total': pur_calc["total"],
                    })
            
            # Options PUR (added per m² on top of base / forfait; 0 valid for preferential clients; supports custom partial m² per option)
            # Only fallback to top-level payload flags on single-zone payloads to prevent zone 1 bleeding into zone 2+
            single_pur = (pur_count <= 1)
            def _pur_opt_qty(custom_val):
                try:
                    v = float(custom_val)
                    return min(iso_surface, v) if v > 0 else iso_surface
                except (TypeError, ValueError):
                    return iso_surface

            if iso.get('pur_aspiration') or iso.get('isolation_pur_aspiration') or (single_pur and payload.get('isolation_pur_aspiration')) or (iso.get('pur_aspiration') is not False and pricing.get('is_pur_aspiration_mandatory')):
                val = get_pur_option_price(pricing, 'pur_opt_aspiration')
                q = _pur_opt_qty(iso.get('pur_aspiration_surface'))
                iso_pur_opt_total += val * q
                items.append({'label': f'Nettoyage ({pur_lbl})' if pur_count > 1 else 'Nettoyage PUR', 'quantity': q, 'unit': 'm²', 'price': val, 'total': val * q})
            if iso.get('pur_niveller') or iso.get('isolation_pur_niveller') or (single_pur and payload.get('isolation_pur_niveller')) or (iso.get('pur_niveller') is not False and pricing.get('is_pur_niveller_mandatory')):
                val = get_pur_option_price(pricing, 'pur_opt_niveller')
                q = _pur_opt_qty(iso.get('pur_niveller_surface'))
                iso_pur_opt_total += val * q
                items.append({'label': f'Projection PUR au laser ({pur_lbl})' if pur_count > 1 else 'Projection PUR au laser', 'quantity': q, 'unit': 'm²', 'price': val, 'total': val * q})
            if iso.get('pur_poncage') or iso.get('isolation_pur_poncage') or (single_pur and payload.get('isolation_pur_poncage')) or (iso.get('pur_poncage') is not False and pricing.get('is_pur_poncage_mandatory')):
                val = get_pur_option_price(pricing, 'pur_opt_poncage')
                q = _pur_opt_qty(iso.get('pur_poncage_surface'))
                iso_pur_opt_total += val * q
                items.append({'label': f'Rabotage ({pur_lbl})' if pur_count > 1 else 'Rabotage PUR', 'quantity': q, 'unit': 'm²', 'price': val, 'total': val * q})
            if iso.get('pur_protection') or iso.get('isolation_pur_protection') or (single_pur and payload.get('isolation_pur_protection')) or (iso.get('pur_protection') is not False and pricing.get('is_pur_protection_mandatory')):
                val = get_pur_option_price(pricing, 'pur_opt_protection')
                q = _pur_opt_qty(iso.get('pur_protection_surface'))
                iso_pur_opt_total += val * q
                items.append({'label': f'Protection ({pur_lbl})' if pur_count > 1 else 'Protection PUR', 'quantity': q, 'unit': 'm²', 'price': val, 'total': val * q})
            
        elif iso_type == "eps":
            eps_idx += 1
            eps_lbl = f"Isolation EPS {eps_idx}" if eps_count > 1 else "Isolation EPS"
            vol_m3 = (iso_surface * iso_thick) / 100.0
            
            eps_cost = 0
            if pricing.get('custom_eps_price_flat') is not None and pricing.get('custom_eps_price_flat') != '':
                eps_cost = float(pricing['custom_eps_price_flat'])
            elif pricing.get('custom_eps_price_per_m3') is not None and pricing.get('custom_eps_price_per_m3') != '':
                eps_cost = vol_m3 * float(pricing['custom_eps_price_per_m3'])
            else:
                eps_thresholds = pricing.get('eps_volume_thresholds', [])
                for t in sorted(eps_thresholds, key=lambda x: float(x.get('max_m3', 99999))):
                    t_min = float(t.get('min_m3', 0))
                    t_max = float(t.get('max_m3', 99999))
                    if t_min <= vol_m3 <= t_max:
                        if t.get('price_flat'):
                            eps_cost = float(t['price_flat'])
                        else:
                            eps_cost = vol_m3 * float(t.get('price_per_m3', 150))
                        break
            
            iso_eps_base += eps_cost
            if eps_cost > 0:
                items.append({'label': f'{eps_lbl} ({iso_surface:g} m² × {iso_thick:g} cm · {vol_m3:.2f} m³)', 'quantity': 1, 'unit': 'Forfait', 'price': eps_cost, 'total': eps_cost})

    pur_cost = (iso_pur_base + iso_pur_opt_total) if has_pur else 0.0

    # Apply discounts
    pur_discount_pct = float(pricing.get('pur_discount_pct', 0))
    eps_discount_pct = float(pricing.get('eps_discount_pct', 0))
    global_discount_pct = float(pricing.get('discount_pct', 0))
    
    final_pur = pur_cost * (1 - pur_discount_pct / 100.0) if has_pur else 0.0
    final_eps = iso_eps_base * (1 - eps_discount_pct / 100.0) if iso_eps_base > 0 else 0.0
    isolation_cost = final_pur + final_eps
        
    gross_before_discount = base_cost + extra_cost + foil_cost + mesh_cost + fiber_cost + hidden_extra + truck_cost
    discount_amount = gross_before_discount * (global_discount_pct / 100.0)
    chape_net = gross_before_discount - discount_amount

    total_net = chape_net + isolation_cost
    
    # ── FACTURARE MINIMĂ (Preferențiali) ──────────────────────────────────────
    min_invoice_adj = 0.0
    min_threshold = float(pricing.get('min_invoice_threshold_sqm') or 0.0)
    
    if min_threshold > 0 and total_surface > 0:
        fixed_under = float(pricing.get('min_invoice_fixed_price_under') or 0.0)
        min_over = float(pricing.get('min_invoice_min_price_over') or 0.0)
        
        # Calculate reference surface. First try 'surface_m2' directly from payload
        surf_check = float(payload.get('surface_m2') or payload.get('quantity') or total_surface)
        
        if surf_check <= min_threshold and fixed_under > 0:
            if total_net != fixed_under:
                min_invoice_adj = fixed_under - total_net
        elif surf_check > min_threshold and min_over > 0:
            if total_net < min_over:
                min_invoice_adj = min_over - total_net
                
    total_net += min_invoice_adj
    
    # 7. VAT
    vat_rate = 21.0
    if pricing.get('vat_type') is not None and pricing.get('vat_type') != '':
        vat_rate = float(pricing.get('vat_type'))
    else:
        client_type = payload.get('client_type', 'fizica')
        if client_type == "juridica":
            vat_rate = float(pricing.get('vat_legal_entity', 0.0))
        else:
            work_type = payload.get('work_type', 'new')
            if work_type == "repair":
                vat_rate = float(pricing.get('vat_physical_repair', 6.0))
            else:
                vat_rate = float(pricing.get('vat_physical_new', 21.0))
                
    if pricing.get('useVat') is False:
        vat_rate = 0.0
            
    vat_amount = total_net * (vat_rate / 100.0)

    return {
        "base": base_cost,
        "extra": extra_cost,
        "foil": foil_cost,
        "mesh": mesh_cost,
        "fiber": fiber_cost,
        "threshold": hidden_extra,
        "min_invoice_adj": min_invoice_adj,
        "truck_cost": truck_cost,
        "isolation_cost": isolation_cost,
        "isolation_pur_base": iso_pur_base,
        "isolation_pur_opt": iso_pur_opt_total,
        "isolation_eps_base": iso_eps_base,
        "total_net": total_net,
        "vat_amount": vat_amount,
        "total_gross": total_net + vat_amount,
        "vat_rate": vat_rate,
        "distance_km": distance_km,
        "discount_amount": discount_amount,
        "discount_pct": global_discount_pct,
        "pur_discount_pct": pur_discount_pct,
        "eps_discount_pct": eps_discount_pct,
        "items": items
    }
