"""
100% READ-ONLY 50-Quote Calculation Simulation Suite.
Never writes, inserts, or modifies any database record.
Reads live PricingSettings (Global + preferential clients like BV ISOFLEX & Ets Lemeer)
and evaluates 50 comprehensive edge-case quotes through the real backend pricing_engine.
"""
from typing import Any, Dict, List, Optional
from sqlalchemy.orm import Session

from app.models import Client, PricingSetting
from app.services.pricing_engine import calculate_quote_price
from app.services.pur_pricing import normalize_pur_matrix, read_setting_pur_matrix


def _serialize_live_setting(db: Session, setting: PricingSetting) -> Dict[str, Any]:
    saved_matrix = read_setting_pur_matrix(db, setting.id)
    has_saved_matrix = saved_matrix is not None
    return {
        "base_price_sqm": setting.base_price_sqm,
        "base_price_sqm_large": setting.base_price_sqm_large if setting.base_price_sqm_large is not None else setting.base_price_sqm,
        "base_large_threshold_sqm": setting.base_large_threshold_sqm if setting.base_large_threshold_sqm is not None else 250.0,
        "extra_thickness_price_per_cm": setting.extra_thickness_price_per_cm,
        "extra_thickness_price_per_cm_large": setting.extra_thickness_price_per_cm_large if setting.extra_thickness_price_per_cm_large is not None else setting.extra_thickness_price_per_cm,
        "extra_thickness_large_threshold_sqm": setting.extra_thickness_large_threshold_sqm if setting.extra_thickness_large_threshold_sqm is not None else 250.0,
        "standard_thickness_cm": setting.standard_thickness_cm,
        "plastic_foil_price_sqm": setting.plastic_foil_price_sqm,
        "metal_mesh_price_sqm": setting.metal_mesh_price_sqm,
        "fiber_price_sqm": setting.fiber_price_sqm,
        "fiber_price_sqm_large": setting.fiber_price_sqm_large if setting.fiber_price_sqm_large is not None else setting.fiber_price_sqm,
        "fiber_large_threshold_sqm": setting.fiber_large_threshold_sqm if setting.fiber_large_threshold_sqm is not None else 250.0,
        "surface_thresholds": setting.surface_thresholds or [],
        "min_invoice_threshold_sqm": getattr(setting, "min_invoice_threshold_sqm", 40.0),
        "min_invoice_fixed_price_under": getattr(setting, "min_invoice_fixed_price_under", None),
        "min_invoice_min_price_over": getattr(setting, "min_invoice_min_price_over", None),
        "vat_legal_entity": setting.vat_legal_entity,
        "vat_physical_new": setting.vat_physical_new,
        "vat_physical_repair": setting.vat_physical_repair,
        "truck_distance_threshold_km": setting.truck_distance_threshold_km if setting.truck_distance_threshold_km is not None else 50.0,
        "truck_extra_price_flat": setting.truck_extra_price_flat if setting.truck_extra_price_flat is not None else 0.0,
        "truck_surface_threshold_free_sqm": setting.truck_surface_threshold_free_sqm if setting.truck_surface_threshold_free_sqm is not None else 500.0,
        "pur_base_price_3cm": getattr(setting, "pur_base_price_3cm", 14.70),
        "pur_step_price_up_to_10cm": getattr(setting, "pur_step_price_up_to_10cm", 1.65),
        "pur_extra_price_above_10cm": getattr(setting, "pur_extra_price_above_10cm", 1.80),
        "pur_minimum_execution_price": getattr(setting, "pur_minimum_execution_price", 1495.00),
        "pur_surface_discount_step": getattr(setting, "pur_surface_discount_step", -0.50),
        "pur_opt_aspiration": getattr(setting, "pur_opt_aspiration", 1.45) if has_saved_matrix else 1.45,
        "pur_opt_niveller": getattr(setting, "pur_opt_niveller", 2.00) if has_saved_matrix else 2.00,
        "pur_opt_poncage": getattr(setting, "pur_opt_poncage", 1.00) if has_saved_matrix else 1.00,
        "pur_opt_protection": getattr(setting, "pur_opt_protection", 1.50),
        "pur_price_matrix": normalize_pur_matrix(saved_matrix),
        "eps_volume_thresholds": getattr(setting, "eps_volume_thresholds", []) or [],
    }


def _build_50_scenarios() -> List[Dict[str, Any]]:
    """50 comprehensive test scenarios covering every threshold, option, VAT, and preferential client."""
    return [
        # ── 1-14: CHAPE (ȘAPĂ) — TOATE PRAGURILE DE FORFAIT & SUPRAFAȚĂ ──
        {
            "id": 1, "category": "chape", "pricing_profile": "global",
            "title": "Chape 12 m² × 5 cm (Forfait 0–40 m²)",
            "note": "Sub 40 m² → +600 € taxă suprafață mică, grosime standard 5 cm, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [{"label": "Chape", "surface": 12, "thickness": 5}],
            "isolations": [],
        },
        {
            "id": 2, "category": "chape", "pricing_profile": "global",
            "title": "Chape 25 m² × 8 cm + Fibre (Forfait 0–40 m²)",
            "note": "0–40 m² (+600 €) + 3 cm extra + Fibră, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 40,
            "surfaces": [{"label": "Chape", "surface": 25, "thickness": 8, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 3, "category": "chape", "pricing_profile": "global",
            "title": "Chape 40 m² × 6 cm + Folie + Plasă (Limită exactă 40 m²)",
            "note": "Exact 40 m² (+600 €), Renovare TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 20,
            "surfaces": [{"label": "Chape", "surface": 40, "thickness": 6, "has_foil": True, "has_mesh": True}],
            "isolations": [],
        },
        {
            "id": 4, "category": "chape", "pricing_profile": "global",
            "title": "Chape 40.5 m² × 7 cm + Fibre (Zecimală 40–41 m²)",
            "note": "Suprafață zecimală între 40 și 41 m², TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 25,
            "surfaces": [{"label": "Chape", "surface": 40.5, "thickness": 7, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 5, "category": "chape", "pricing_profile": "global",
            "title": "Chape 41 m² × 5 cm (Limită exactă 41–60 m²)",
            "note": "Exact 41 m² → +500 € taxă suprafață mică, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 35,
            "surfaces": [{"label": "Chape", "surface": 41, "thickness": 5}],
            "isolations": [],
        },
        {
            "id": 6, "category": "chape", "pricing_profile": "global",
            "title": "Chape 55 m² × 10 cm + Folie + Fibre (Prag 41–60 m²)",
            "note": "41–60 m² (+500 €), +5 cm extra, Renovare TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 50,
            "surfaces": [{"label": "Chape", "surface": 55, "thickness": 10, "has_foil": True, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 7, "category": "chape", "pricing_profile": "global",
            "title": "Chape 60 m² × 8 cm + Plasă (Limită superioară 60 m²)",
            "note": "Exact 60 m² → +500 € taxă, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 45,
            "surfaces": [{"label": "Chape", "surface": 60, "thickness": 8, "has_mesh": True}],
            "isolations": [],
        },
        {
            "id": 8, "category": "chape", "pricing_profile": "global",
            "title": "Chape 61 m² × 6 cm (Limită exactă 61–119 m²)",
            "note": "Exact 61 m² → +300 € taxă, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 60,
            "surfaces": [{"label": "Chape", "surface": 61, "thickness": 6}],
            "isolations": [],
        },
        {
            "id": 9, "category": "chape", "pricing_profile": "global",
            "title": "Chape 95 m² × 9 cm + Folie + Plasă + Fibre (Prag 61–119 m²)",
            "note": "61–119 m² (+300 €), toate opțiunile șapă, TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 80,
            "surfaces": [{"label": "Chape", "surface": 95, "thickness": 9, "has_foil": True, "has_mesh": True, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 10, "category": "chape", "pricing_profile": "global",
            "title": "Chape 119 m² × 7 cm + Fibre (Limită 119 m²)",
            "note": "Exact 119 m² → încă +300 € taxă, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 50,
            "surfaces": [{"label": "Chape", "surface": 119, "thickness": 7, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 11, "category": "chape", "pricing_profile": "global",
            "title": "Chape 120 m² × 7 cm + Fibre (Graniță 120 m²)",
            "note": "Test exact la 120 m² (verifică pragul activ din Pagina de Tarife), TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 50,
            "surfaces": [{"label": "Chape", "surface": 120, "thickness": 7, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 12, "category": "chape", "pricing_profile": "global",
            "title": "Chape 250 m² × 8 cm + Fibre (Exact 250 m² — tarif mic)",
            "note": "250 m² (≤ 250): încă 12.50 €/m², extra 1.25 €, fibră 2.50 €, B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 70,
            "surfaces": [{"label": "Chape", "surface": 250, "thickness": 8, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 13, "category": "chape", "pricing_profile": "global",
            "title": "Chape 251 m² × 8 cm + Fibre (> 250 m² — tarif mare!)",
            "note": "251 m² (> 250): trece la 12.00 €/m², extra 1.20 €, fibră 2.00 €, B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 70,
            "surfaces": [{"label": "Chape", "surface": 251, "thickness": 8, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 14, "category": "chape", "pricing_profile": "global",
            "title": "Chape 420 m² × 10 cm + Folie + Fibre (Șantier mare B2B)",
            "note": "420 m² (> 250): tarife mari, TVA 0% autoliquidation",
            "client_type": "juridica", "work_type": "new", "distance_km": 90,
            "surfaces": [{"label": "Chape", "surface": 420, "thickness": 10, "has_foil": True, "has_fiber": True}],
            "isolations": [],
        },

        # ── 15-18: MULTI-ȘAPĂ (PRAG CUMULAT PE ȘANTIER) ──
        {
            "id": 15, "category": "chape", "pricing_profile": "global",
            "title": "Multi-Chape: 20 m²×6 cm + 25 m²×8 cm (Cumulat 45 m²)",
            "note": "45 m² cumulat → prag 41–60 m² (+500 €), NU +600 €!",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [
                {"label": "Chape 1", "surface": 20, "thickness": 6},
                {"label": "Chape 2", "surface": 25, "thickness": 8},
            ],
            "isolations": [],
        },
        {
            "id": 16, "category": "chape", "pricing_profile": "global",
            "title": "Multi-Chape: 50 m²×7 cm (Fibre) + 75 m²×9 cm (Plasă) = 125 m²",
            "note": "125 m² cumulat → 0 € taxă forfait! Opțiuni diferite per etaj",
            "client_type": "fizica", "work_type": "repair", "distance_km": 40,
            "surfaces": [
                {"label": "Chape 1", "surface": 50, "thickness": 7, "has_fiber": True},
                {"label": "Chape 2", "surface": 75, "thickness": 9, "has_mesh": True},
            ],
            "isolations": [],
        },
        {
            "id": 17, "category": "chape", "pricing_profile": "global",
            "title": "Multi-Chape: 140 m²×6 cm + 130 m²×8 cm (Cumulat 270 m² > 250)",
            "note": "270 m² cumulat (> 250 m²) → tarif mare 12.00 / 1.20 / 2.00 pe AMBELE șape!",
            "client_type": "juridica", "work_type": "new", "distance_km": 85,
            "surfaces": [
                {"label": "Chape 1", "surface": 140, "thickness": 6, "has_fiber": True},
                {"label": "Chape 2", "surface": 130, "thickness": 8, "has_fiber": True},
            ],
            "isolations": [],
        },
        {
            "id": 18, "category": "chape", "pricing_profile": "global",
            "title": "3 Șape: 30 m²×5 cm + 40 m²×7 cm (Folie) + 55 m²×10 cm (Fibre+Plasă)",
            "note": "125 m² cumulat pe 3 zone distincte, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 55,
            "surfaces": [
                {"label": "Chape 1", "surface": 30, "thickness": 5},
                {"label": "Chape 2", "surface": 40, "thickness": 7, "has_foil": True},
                {"label": "Chape 3", "surface": 55, "thickness": 10, "has_fiber": True, "has_mesh": True},
            ],
            "isolations": [],
        },

        # ── 19-32: IZOLAȚIE PUR 2026 — TOATE PRAGURILE (FORFAIT <50, 50-100, 100-200, 200-400, 400+) ──
        {
            "id": 19, "category": "pur", "pricing_profile": "global",
            "title": "PUR 18 m² × 3 cm (Forfait <50 m²)",
            "note": "Forfait <50 m² la 3 cm = 1495.00 €, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 18, "thickness": 3}],
        },
        {
            "id": 20, "category": "pur", "pricing_profile": "global",
            "title": "PUR 45 m² × 10 cm (Forfait <50 m²)",
            "note": "Forfait <50 m² la 10 cm = 1495.00 €, Renovare TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 45, "thickness": 10}],
        },
        {
            "id": 21, "category": "pur", "pricing_profile": "global",
            "title": "PUR 49 m² × 11 cm (Forfait <50 m² — prag 11 cm)",
            "note": "Forfait <50 m² la 11 cm = 1585.00 €, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 49, "thickness": 11}],
        },
        {
            "id": 22, "category": "pur", "pricing_profile": "global",
            "title": "PUR 49.5 m² × 15 cm (Forfait <50 m² — 15 cm)",
            "note": "Sub 50 m² la 15 cm = 1945.00 €, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 49.5, "thickness": 15}],
        },
        {
            "id": 23, "category": "pur", "pricing_profile": "global",
            "title": "PUR 35 m² × 18 cm (Forfait <50 m² extrapolat >15 cm)",
            "note": "1945 € + 3 cm × 90 € = 2215.00 €, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 35, "thickness": 18}],
        },
        {
            "id": 24, "category": "pur", "pricing_profile": "global",
            "title": "PUR 40 m² × 8 cm + Rabotage + Nettoyage + Laser",
            "note": "Forfait <50 m² + toate 3 opțiunile per m² (tarifele live din Pagina de Tarife)",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 40, "thickness": 8, "pur_poncage": True, "pur_aspiration": True, "pur_niveller": True}],
        },
        {
            "id": 25, "category": "pur", "pricing_profile": "global",
            "title": "PUR 50 m² × 6 cm (Prag exact 50–100 m²)",
            "note": "Exact 50 m² → tarif per m² din matrice (NU forfait <50 m²)",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 50, "thickness": 6}],
        },
        {
            "id": 26, "category": "pur", "pricing_profile": "global",
            "title": "PUR 85 m² × 10 cm + Rabotage (Prag 50–100 m²)",
            "note": "85 m² × (tarif 10 cm + Rabotage activ), Renovare TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 85, "thickness": 10, "pur_poncage": True}],
        },
        {
            "id": 27, "category": "pur", "pricing_profile": "global",
            "title": "PUR 100 m² × 8 cm + Nettoyage (Prag exact 100–200 m²)",
            "note": "Exact 100 m² → coloana 100–200 m² + Nettoyage activ, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 100, "thickness": 8, "pur_aspiration": True}],
        },
        {
            "id": 28, "category": "pur", "pricing_profile": "global",
            "title": "PUR 160 m² × 12 cm + Laser + Rabotage (Prag 100–200 m²)",
            "note": "160 m² × (tarif 12 cm + Laser + Rabotage active), B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 160, "thickness": 12, "pur_niveller": True, "pur_poncage": True}],
        },
        {
            "id": 29, "category": "pur", "pricing_profile": "global",
            "title": "PUR 200 m² × 7 cm (Prag exact 200–400 m²)",
            "note": "Exact 200 m² → 200 × 20.40 = 4080.00 €",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 200, "thickness": 7}],
        },
        {
            "id": 30, "category": "pur", "pricing_profile": "global",
            "title": "PUR 320 m² × 14 cm + Protection (Prag 200–400 m²)",
            "note": "320 × (32.60 + 1.50) = 10912.00 €, B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 320, "thickness": 14, "pur_protection": True}],
        },
        {
            "id": 31, "category": "pur", "pricing_profile": "global",
            "title": "PUR 400 m² × 5 cm (Prag exact 400+ m²)",
            "note": "Exact 400 m² → 400 × 16.10 = 6440.00 €, B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 400, "thickness": 5}],
        },
        {
            "id": 32, "category": "pur", "pricing_profile": "global",
            "title": "PUR 520 m² × 17 cm + Rabotage + Nettoyage + Laser (400+ extrapolat)",
            "note": "400+ m² extrapolat (+2 cm × 1.80 €) + toate 3 opțiunile active, B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 520, "thickness": 17, "pur_poncage": True, "pur_aspiration": True, "pur_niveller": True}],
        },

        # ── 33-36: IZOLAȚIE EPS — TOATE PRAGURILE DE VOLUM (m³) ──
        {
            "id": 33, "category": "eps", "pricing_profile": "global",
            "title": "EPS 80 m² × 10 cm = 8.0 m³ (Forfait ≤ 10 m³)",
            "note": "8.0 m³ (≤ 10 m³) → Forfait 1495.00 €, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 80, "thickness": 10}],
        },
        {
            "id": 34, "category": "eps", "pricing_profile": "global",
            "title": "EPS 150 m² × 10 cm = 15.0 m³ (Prag 10–20 m³)",
            "note": "15.0 m³ × 155 €/m³ = 2325.00 €, Renovare TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 150, "thickness": 10}],
        },
        {
            "id": 35, "category": "eps", "pricing_profile": "global",
            "title": "EPS 250 m² × 12 cm = 30.0 m³ (Prag 20–40 m³)",
            "note": "30.0 m³ × 150 €/m³ = 4500.00 €, B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 250, "thickness": 12}],
        },
        {
            "id": 36, "category": "eps", "pricing_profile": "global",
            "title": "EPS 400 m² × 12 cm = 48.0 m³ (Prag > 40 m³)",
            "note": "48.0 m³ × 145 €/m³ = 6960.00 €, B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 400, "thickness": 12}],
        },

        # ── 37-41: DEVIZE MIXTE (CHAPE + PUR + EPS) ──
        {
            "id": 37, "category": "mix", "pricing_profile": "global",
            "title": "Mix mic: Chape 35 m²×7 cm (Fibre) + PUR 35 m²×8 cm (Rabotage)",
            "note": "Ambele sub prag forfait: Chape +600 €, PUR forfait 1495 € + Rabotage 35 €",
            "client_type": "fizica", "work_type": "new", "distance_km": 40,
            "surfaces": [{"label": "Chape", "surface": 35, "thickness": 7, "has_fiber": True}],
            "isolations": [{"type": "pur", "surface": 35, "thickness": 8, "pur_poncage": True}],
        },
        {
            "id": 38, "category": "mix", "pricing_profile": "global",
            "title": "Mix mediu: Chape 90 m²×8 cm (Folie+Fibre) + PUR 90 m²×10 cm (Nettoyage)",
            "note": "Chape prag 61–119 (+300 €) + PUR prag 50–100 m², TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 60,
            "surfaces": [{"label": "Chape", "surface": 90, "thickness": 8, "has_foil": True, "has_fiber": True}],
            "isolations": [{"type": "pur", "surface": 90, "thickness": 10, "pur_aspiration": True}],
        },
        {
            "id": 39, "category": "mix", "pricing_profile": "global",
            "title": "Mix: Chape 140 m²×6 cm + EPS 140 m²×8 cm (11.2 m³)",
            "note": "Chape ≥120 m² (0 € taxă) + EPS 11.2 m³ (155 €/m³)",
            "client_type": "fizica", "work_type": "new", "distance_km": 50,
            "surfaces": [{"label": "Chape", "surface": 140, "thickness": 6}],
            "isolations": [{"type": "eps", "surface": 140, "thickness": 8}],
        },
        {
            "id": 40, "category": "mix", "pricing_profile": "global",
            "title": "Mix mare: Chape 280 m²×8 cm (Fibre) + PUR 280 m²×10 cm (Laser) + 160 km",
            "note": "Chape >250 m² (tarif mare), Transport >125 km (+250 €, ≤290 m²), PUR 200–400",
            "client_type": "juridica", "work_type": "new", "distance_km": 160,
            "surfaces": [{"label": "Chape", "surface": 280, "thickness": 8, "has_fiber": True}],
            "isolations": [{"type": "pur", "surface": 280, "thickness": 10, "pur_niveller": True}],
        },
        {
            "id": 41, "category": "mix", "pricing_profile": "global",
            "title": "Mix complet (3 tipuri): Chape 120 m²×7 cm + PUR 80 m²×6 cm + EPS 120 m²×10 cm",
            "note": "Toate 3 serviciile pe același deviz, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 70,
            "surfaces": [{"label": "Chape", "surface": 120, "thickness": 7, "has_fiber": True}],
            "isolations": [
                {"type": "pur", "surface": 80, "thickness": 6, "pur_poncage": True},
                {"type": "eps", "surface": 120, "thickness": 10},
            ],
        },

        # ── 42-45: TRANSPORT & DISTANȚĂ (125 KM / 126 KM / 290 m² / 291 m²) ──
        {
            "id": 42, "category": "transport", "pricing_profile": "global",
            "title": "Transport: Chape 130 m² × 7 cm · 125 km (Exact prag 125 km)",
            "note": "125 km (≤ 125 km) → Transport 0.00 €",
            "client_type": "fizica", "work_type": "new", "distance_km": 125,
            "surfaces": [{"label": "Chape", "surface": 130, "thickness": 7}],
            "isolations": [],
        },
        {
            "id": 43, "category": "transport", "pricing_profile": "global",
            "title": "Transport: Chape 130 m² × 7 cm · 126 km (Peste 125 km)",
            "note": "126 km (> 125 km, ≤ 290 m²) → Transport +250.00 €",
            "client_type": "fizica", "work_type": "new", "distance_km": 126,
            "surfaces": [{"label": "Chape", "surface": 130, "thickness": 7}],
            "isolations": [],
        },
        {
            "id": 44, "category": "transport", "pricing_profile": "global",
            "title": "Transport: Chape 290 m² × 7 cm · 210 km (Exact limită 290 m²)",
            "note": "290 m² (≤ 290 m²) & 210 km → Transport +250.00 € + tarif mare >250 m²",
            "client_type": "juridica", "work_type": "new", "distance_km": 210,
            "surfaces": [{"label": "Chape", "surface": 290, "thickness": 7}],
            "isolations": [],
        },
        {
            "id": 45, "category": "transport", "pricing_profile": "global",
            "title": "Transport GRATUIT: Chape 291 m² × 7 cm · 210 km (> 290 m²)",
            "note": "291 m² (> 290 m²) → Transport GRATUIT 0.00 € chiar la 210 km!",
            "client_type": "juridica", "work_type": "new", "distance_km": 210,
            "surfaces": [{"label": "Chape", "surface": 291, "thickness": 7}],
            "isolations": [],
        },

        # ── 46-50: CLIENȚI PREFERENȚIALI (BV ISOFLEX & ETS LEMEER) ──
        {
            "id": 46, "category": "preferential", "pricing_profile": "isoflex",
            "title": "BV ISOFLEX: 25 m² × 6 cm + Fibre (0 €) — Forfait fix ≤ 40 m²",
            "note": "≤ 40 m² → Facturare minimă fixă 850.00 €, Fibră 0 €, B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 80,
            "surfaces": [{"label": "Chape", "surface": 25, "thickness": 6, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 47, "category": "preferential", "pricing_profile": "isoflex",
            "title": "BV ISOFLEX: 40 m² × 8 cm + Folie + Fibre (0 €) — Limită 40 m²",
            "note": "Exact 40 m² → Forfait fix 850.00 € (chiar dacă are folie/extra)",
            "client_type": "juridica", "work_type": "new", "distance_km": 60,
            "surfaces": [{"label": "Chape", "surface": 40, "thickness": 8, "has_foil": True, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 48, "category": "preferential", "pricing_profile": "isoflex",
            "title": "BV ISOFLEX: 55 m² × 6 cm + Fibre (0 €) — Minim > 40 m² = 1050 €",
            "note": "> 40 m², calcul normal 671 € < 1050 € → ajustat automat la 1050.00 €",
            "client_type": "juridica", "work_type": "new", "distance_km": 90,
            "surfaces": [{"label": "Chape", "surface": 55, "thickness": 6, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 49, "category": "preferential", "pricing_profile": "isoflex",
            "title": "BV ISOFLEX: 180 m² × 9 cm + Folie + Plasă + Fibre (0 €)",
            "note": "Calcul normal peste 1050 €: bază 11 €, extra 1.2 €, folie 0.7 €, plasă 0.5 €, fibră 0 €",
            "client_type": "juridica", "work_type": "new", "distance_km": 110,
            "surfaces": [{"label": "Chape", "surface": 180, "thickness": 9, "has_foil": True, "has_mesh": True, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 50, "category": "preferential", "pricing_profile": "lemeer",
            "title": "Ets Lemeer: 65 m² × 8 cm + Fibre (1.05 €) — Prag propriu 51–75 m²",
            "note": "Tarif preferențial Lemeer: bază 12 €, extra 1.2 €, fibră 1.05 €, prag 51–75 (+400 €)",
            "client_type": "juridica", "work_type": "new", "distance_km": 80,
            "surfaces": [{"label": "Chape", "surface": 65, "thickness": 8, "has_fiber": True}],
            "isolations": [],
        },

        # ═══════════════════════════════════════════════════════════════════════
        # LOT 2 (#51–#100): CAZURI LIMITĂ, ZECIMALE, MULTI-ZONE, CAPCANE REALE
        # ═══════════════════════════════════════════════════════════════════════

        # ── 51–58: ZECIMALE & GRANIȚE CAPCANĂ LA PRAGURI ȘAPĂ ──
        {
            "id": 51, "category": "chape", "pricing_profile": "global",
            "title": "Chape ultra-mică: 1 m² × 5 cm",
            "note": "Test limită minimă 1 m² → bază 12.50 € + forfait 600 € = 612.50 €, TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 15,
            "surfaces": [{"label": "Chape", "surface": 1, "thickness": 5}],
            "isolations": [],
        },
        {
            "id": 52, "category": "chape", "pricing_profile": "global",
            "title": "Chape 39.9 m² × 5 cm (Chiar sub 40 m²)",
            "note": "39.9 m² → prag 0–40 m² (+600 €), TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 20,
            "surfaces": [{"label": "Chape", "surface": 39.9, "thickness": 5}],
            "isolations": [],
        },
        {
            "id": 53, "category": "chape", "pricing_profile": "global",
            "title": "Chape 40.99 m² × 5 cm (Zecimală în gap 40–41 m²)",
            "note": "floor(40.99)=40 → prag 0–40 m² (+600 €), verifică lipsa pierderii taxei în gap decimal",
            "client_type": "fizica", "work_type": "new", "distance_km": 20,
            "surfaces": [{"label": "Chape", "surface": 40.99, "thickness": 5}],
            "isolations": [],
        },
        {
            "id": 54, "category": "chape", "pricing_profile": "global",
            "title": "Chape 60.5 m² × 6 cm (Zecimală în gap 60–61 m²)",
            "note": "floor(60.5)=60 → prag 41–60 m² (+500 €), TVA 6% renovare",
            "client_type": "fizica", "work_type": "repair", "distance_km": 30,
            "surfaces": [{"label": "Chape", "surface": 60.5, "thickness": 6}],
            "isolations": [],
        },
        {
            "id": 55, "category": "chape", "pricing_profile": "global",
            "title": "Chape 119.5 m² × 6 cm (Zecimală în gap 119–120 m²)",
            "note": "floor(119.5)=119 → prag 61–119 m² (+300 €), verifică gap-ul 119–120",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [{"label": "Chape", "surface": 119.5, "thickness": 6}],
            "isolations": [],
        },
        {
            "id": 56, "category": "chape", "pricing_profile": "global",
            "title": "Chape 121 m² × 6 cm (Imediat peste pragul 61–120 m²)",
            "note": "Exact 121 m² → 0 € taxă forfait!",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [{"label": "Chape", "surface": 121, "thickness": 6}],
            "isolations": [],
        },
        {
            "id": 57, "category": "chape", "pricing_profile": "global",
            "title": "Chape 250.5 m² × 8 cm + Fibre (Zecimală > 250 m²)",
            "note": "250.5 m² (> 250) → tarif mare 12.00 / 1.20 / 2.00, B2B TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 40,
            "surfaces": [{"label": "Chape", "surface": 250.5, "thickness": 8, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 58, "category": "chape", "pricing_profile": "global",
            "title": "Chape grosime sub standard: 15 m² × 3 cm",
            "note": "3 cm (< 5 cm standard) → extra grosime trebuie să fie 0 € (niciodată negativ!)",
            "client_type": "fizica", "work_type": "repair", "distance_km": 20,
            "surfaces": [{"label": "Chape", "surface": 15, "thickness": 3}],
            "isolations": [],
        },

        # ── 59–64: MULTI-ȘAPĂ COMPLEXĂ (GRANIȚE EXACTE CUMULATE) ──
        {
            "id": 59, "category": "chape", "pricing_profile": "global",
            "title": "Multi-Chape: 18.5 m²×4 cm (Folie) + 22 m²×9 cm (Fibre) = 40.5 m²",
            "note": "Prima sub 5 cm (0 extra), a doua +4 cm, cumulat 40.5 m² (+600 €)",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [
                {"label": "Chape 1", "surface": 18.5, "thickness": 4, "has_foil": True},
                {"label": "Chape 2", "surface": 22, "thickness": 9, "has_fiber": True},
            ],
            "isolations": [],
        },
        {
            "id": 60, "category": "chape", "pricing_profile": "global",
            "title": "Multi-Chape exact 60 m²: 30 m²×5 cm + 30 m²×5 cm",
            "note": "Cumulat exact 60 m² → prag 41–60 m² (+500 €)",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [
                {"label": "Chape 1", "surface": 30, "thickness": 5},
                {"label": "Chape 2", "surface": 30, "thickness": 5},
            ],
            "isolations": [],
        },
        {
            "id": 61, "category": "chape", "pricing_profile": "global",
            "title": "Multi-Chape exact 61 m²: 30 m²×5 cm + 31 m²×5 cm",
            "note": "Cumulat exact 61 m² → prag 61–119 m² (+300 €)",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [
                {"label": "Chape 1", "surface": 30, "thickness": 5},
                {"label": "Chape 2", "surface": 31, "thickness": 5},
            ],
            "isolations": [],
        },
        {
            "id": 62, "category": "chape", "pricing_profile": "global",
            "title": "Multi-Chape 121 m²: 60 m²×7 cm + 61 m²×7 cm",
            "note": "Cumulat 121 m² (> 120 m²) → 0 € taxă forfait!",
            "client_type": "fizica", "work_type": "repair", "distance_km": 30,
            "surfaces": [
                {"label": "Chape 1", "surface": 60, "thickness": 7},
                {"label": "Chape 2", "surface": 61, "thickness": 7},
            ],
            "isolations": [],
        },
        {
            "id": 63, "category": "chape", "pricing_profile": "global",
            "title": "Multi-Chape exact 250 m²: 125 m²×8 cm + 125 m²×8 cm (Fibre)",
            "note": "Cumulat exact 250 m² (≤ 250) → încă tarif mic 12.50 / 1.25 / 2.50",
            "client_type": "juridica", "work_type": "new", "distance_km": 50,
            "surfaces": [
                {"label": "Chape 1", "surface": 125, "thickness": 8, "has_fiber": True},
                {"label": "Chape 2", "surface": 125, "thickness": 8, "has_fiber": True},
            ],
            "isolations": [],
        },
        {
            "id": 64, "category": "chape", "pricing_profile": "global",
            "title": "Multi-Chape 251 m²: 125 m²×8 cm + 126 m²×8 cm (Fibre)",
            "note": "Cumulat 251 m² (> 250) → tarif mare 12.00 / 1.20 / 2.00 pe AMBELE șape!",
            "client_type": "juridica", "work_type": "new", "distance_km": 50,
            "surfaces": [
                {"label": "Chape 1", "surface": 125, "thickness": 8, "has_fiber": True},
                {"label": "Chape 2", "surface": 126, "thickness": 8, "has_fiber": True},
            ],
            "isolations": [],
        },

        # ── 65–74: IZOLAȚIE PUR 2026 — GRANIȚE ZECIMALE, CLAMP & MULTI-PUR ──
        {
            "id": 65, "category": "pur", "pricing_profile": "global",
            "title": "PUR grosime sub minim: 10 m² × 2 cm",
            "note": "2 cm (< 3 cm minim matrice) → clamp la 3 cm Forfait = 1495.00 €",
            "client_type": "fizica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 10, "thickness": 2}],
        },
        {
            "id": 66, "category": "pur", "pricing_profile": "global",
            "title": "PUR 49.99 m² × 4 cm (Exact sub 50 m²)",
            "note": "49.99 m² (< 50 m²) → Forfait 1495.00 €",
            "client_type": "fizica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 49.99, "thickness": 4}],
        },
        {
            "id": 67, "category": "pur", "pricing_profile": "global",
            "title": "PUR 50.01 m² × 4 cm (Exact peste 50 m²)",
            "note": "50.01 m² → 50.01 × 16.10 €/m² = 805.16 €",
            "client_type": "fizica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 50.01, "thickness": 4}],
        },
        {
            "id": 68, "category": "pur", "pricing_profile": "global",
            "title": "PUR 99.9 m² × 9 cm + Rabotage + Nettoyage (Limită 50–100)",
            "note": "99.9 m² → coloana 50–100 + Rabotage + Nettoyage (tarife live)",
            "client_type": "fizica", "work_type": "repair", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 99.9, "thickness": 9, "pur_poncage": True, "pur_aspiration": True}],
        },
        {
            "id": 69, "category": "pur", "pricing_profile": "global",
            "title": "PUR 100.1 m² × 9 cm + Rabotage + Nettoyage (Limită 100–200)",
            "note": "100.1 m² → coloana 100–200 + Rabotage + Nettoyage (tarife live)",
            "client_type": "fizica", "work_type": "repair", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 100.1, "thickness": 9, "pur_poncage": True, "pur_aspiration": True}],
        },
        {
            "id": 70, "category": "pur", "pricing_profile": "global",
            "title": "PUR 199.9 m² × 13 cm + Laser (Limită 100–200)",
            "note": "199.9 m² → coloana 100–200 + Laser (tarife live)",
            "client_type": "juridica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 199.9, "thickness": 13, "pur_niveller": True}],
        },
        {
            "id": 71, "category": "pur", "pricing_profile": "global",
            "title": "PUR 200.1 m² × 13 cm + Laser (Limită 200–400)",
            "note": "200.1 m² → coloana 200–400 + Laser (tarife live)",
            "client_type": "juridica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 200.1, "thickness": 13, "pur_niveller": True}],
        },
        {
            "id": 72, "category": "pur", "pricing_profile": "global",
            "title": "PUR 399.9 m² × 15 cm (Limită 200–400)",
            "note": "399.9 m² → coloana 200–400 (34.40 €/m²)",
            "client_type": "juridica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 399.9, "thickness": 15}],
        },
        {
            "id": 73, "category": "pur", "pricing_profile": "global",
            "title": "PUR 400.1 m² × 15 cm (Limită 400+)",
            "note": "400.1 m² → coloana 400+ (33.90 €/m²)",
            "client_type": "juridica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 400.1, "thickness": 15}],
        },
        {
            "id": 74, "category": "pur", "pricing_profile": "global",
            "title": "2 Zone PUR: 30 m²×8 cm (Rabotage) + 120 m²×10 cm (Laser)",
            "note": "PUR 1 sub 50 m² (Forfait 1495 € + 30 €) + PUR 2 (120×25.80 + 240 €)",
            "client_type": "fizica", "work_type": "new", "distance_km": 30,
            "surfaces": [],
            "isolations": [
                {"type": "pur", "surface": 30, "thickness": 8, "pur_poncage": True},
                {"type": "pur", "surface": 120, "thickness": 10, "pur_niveller": True},
            ],
        },

        # ── 75–80: IZOLAȚIE EPS — TOATE GRANIȚELE EXACTE (10 / 20 / 40 m³) ──
        {
            "id": 75, "category": "eps", "pricing_profile": "global",
            "title": "EPS exact 10.0 m³ (100 m² × 10 cm)",
            "note": "Exact 10.0 m³ (≤ 10) → Forfait 1495.00 €",
            "client_type": "fizica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 100, "thickness": 10}],
        },
        {
            "id": 76, "category": "eps", "pricing_profile": "global",
            "title": "EPS 10.1 m³ (101 m² × 10 cm)",
            "note": "10.1 m³ (> 10, ≤ 20) → 10.1 × 155 €/m³ = 1565.50 €",
            "client_type": "fizica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 101, "thickness": 10}],
        },
        {
            "id": 77, "category": "eps", "pricing_profile": "global",
            "title": "EPS exact 20.0 m³ (200 m² × 10 cm)",
            "note": "Exact 20.0 m³ (≤ 20) → 20.0 × 155 €/m³ = 3100.00 €",
            "client_type": "fizica", "work_type": "repair", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 200, "thickness": 10}],
        },
        {
            "id": 78, "category": "eps", "pricing_profile": "global",
            "title": "EPS 20.1 m³ (201 m² × 10 cm)",
            "note": "20.1 m³ (> 20, ≤ 40) → 20.1 × 150 €/m³ = 3015.00 €",
            "client_type": "fizica", "work_type": "repair", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 201, "thickness": 10}],
        },
        {
            "id": 79, "category": "eps", "pricing_profile": "global",
            "title": "EPS exact 40.0 m³ (400 m² × 10 cm)",
            "note": "Exact 40.0 m³ (≤ 40) → 40.0 × 150 €/m³ = 6000.00 €",
            "client_type": "juridica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 400, "thickness": 10}],
        },
        {
            "id": 80, "category": "eps", "pricing_profile": "global",
            "title": "EPS 40.1 m³ (401 m² × 10 cm)",
            "note": "40.1 m³ (> 40) → 40.1 × 145 €/m³ = 5814.50 €",
            "client_type": "juridica", "work_type": "new", "distance_km": 20,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 401, "thickness": 10}],
        },

        # ── 81–86: TRANSPORT & DISTANȚE EXTREME ──
        {
            "id": 81, "category": "transport", "pricing_profile": "global",
            "title": "Transport + Forfait mic: Chape 35 m²×6 cm · 180 km",
            "note": "Forfait 0–40 (+600 €) + Transport 180 km (+250 €), TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 180,
            "surfaces": [{"label": "Chape", "surface": 35, "thickness": 6}],
            "isolations": [],
        },
        {
            "id": 82, "category": "transport", "pricing_profile": "global",
            "title": "Transport lung 391 km: Chape 50 m²×8 cm · 391 km",
            "note": "Forfait 41–60 (+500 €) + Transport 391 km (+250 €), TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 391,
            "surfaces": [{"label": "Chape", "surface": 50, "thickness": 8}],
            "isolations": [],
        },
        {
            "id": 83, "category": "transport", "pricing_profile": "global",
            "title": "Transport Multi-Chape 290 m² (150+140) · 150 km",
            "note": "Cumulat exact 290 m² (≤ 290) & 150 km → Transport +250.00 €",
            "client_type": "juridica", "work_type": "new", "distance_km": 150,
            "surfaces": [
                {"label": "Chape 1", "surface": 150, "thickness": 7},
                {"label": "Chape 2", "surface": 140, "thickness": 7},
            ],
            "isolations": [],
        },
        {
            "id": 84, "category": "transport", "pricing_profile": "global",
            "title": "Transport GRATUIT Multi-Chape 291 m² (150+141) · 150 km",
            "note": "Cumulat 291 m² (> 290) → Transport GRATUIT 0.00 €!",
            "client_type": "juridica", "work_type": "new", "distance_km": 150,
            "surfaces": [
                {"label": "Chape 1", "surface": 150, "thickness": 7},
                {"label": "Chape 2", "surface": 141, "thickness": 7},
            ],
            "isolations": [],
        },
        {
            "id": 85, "category": "transport", "pricing_profile": "global",
            "title": "Doar PUR fără șapă la 200 km: PUR 120 m²×10 cm · 200 km",
            "note": "Transport camion șapă NU se aplică fără șapă (0 € transport)",
            "client_type": "fizica", "work_type": "new", "distance_km": 200,
            "surfaces": [],
            "isolations": [{"type": "pur", "surface": 120, "thickness": 10}],
        },
        {
            "id": 86, "category": "transport", "pricing_profile": "global",
            "title": "Doar EPS fără șapă la 200 km: EPS 150 m²×10 cm · 200 km",
            "note": "Transport camion șapă NU se aplică fără șapă (0 € transport)",
            "client_type": "fizica", "work_type": "new", "distance_km": 200,
            "surfaces": [],
            "isolations": [{"type": "eps", "surface": 150, "thickness": 10}],
        },

        # ── 87–92: MIXTE COMPLEXE & TOATE OPȚIUNILE ──
        {
            "id": 87, "category": "mix", "pricing_profile": "global",
            "title": "Mix Full-Options mic: Chape 12 m²×12 cm + PUR 12 m²×14 cm · 140 km",
            "note": "Toate opțiunile Chape + toate 4 opțiunile PUR + Forfait + Transport 140 km",
            "client_type": "fizica", "work_type": "new", "distance_km": 140,
            "surfaces": [{"label": "Chape", "surface": 12, "thickness": 12, "has_foil": True, "has_mesh": True, "has_fiber": True}],
            "isolations": [{"type": "pur", "surface": 12, "thickness": 14, "pur_poncage": True, "pur_aspiration": True, "pur_niveller": True, "pur_protection": True}],
        },
        {
            "id": 88, "category": "mix", "pricing_profile": "global",
            "title": "Mix Renovare: Chape 60 m²×8 cm + EPS 60 m²×10 cm (6.0 m³) · 130 km",
            "note": "Chape prag 41–60 (+500 €) + EPS forfait (1495 €) + Transport (+250 €), TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 130,
            "surfaces": [{"label": "Chape", "surface": 60, "thickness": 8}],
            "isolations": [{"type": "eps", "surface": 60, "thickness": 10}],
        },
        {
            "id": 89, "category": "mix", "pricing_profile": "global",
            "title": "Mix B2B: Chape 260 m²×9 cm (Folie+Fibre) + PUR 260 m²×11 cm (Rabotage+Laser) · 180 km",
            "note": "Chape >250 (tarif mare) + Transport (≤290 → +250 €) + PUR 200–400, TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 180,
            "surfaces": [{"label": "Chape", "surface": 260, "thickness": 9, "has_foil": True, "has_fiber": True}],
            "isolations": [{"type": "pur", "surface": 260, "thickness": 11, "pur_poncage": True, "pur_niveller": True}],
        },
        {
            "id": 90, "category": "mix", "pricing_profile": "global",
            "title": "Mega Mix: Chape 310 m²×7 cm + PUR 310 m²×8 cm + EPS 310 m²×12 cm · 250 km",
            "note": "Chape >290 m² → Transport GRATUIT (0 €) + tarif mare >250 + PUR 200–400 + EPS 37.2 m³",
            "client_type": "juridica", "work_type": "new", "distance_km": 250,
            "surfaces": [{"label": "Chape", "surface": 310, "thickness": 7, "has_fiber": True}],
            "isolations": [
                {"type": "pur", "surface": 310, "thickness": 8},
                {"type": "eps", "surface": 310, "thickness": 12},
            ],
        },
        {
            "id": 91, "category": "mix", "pricing_profile": "global",
            "title": "Multi-Chape (80+80 m²) + Multi-PUR (45 m² forfait + 115 m² standard)",
            "note": "2 șape (160 m² → 0 € taxă) + 2 zone PUR (una sub 50 m², una 100–200), TVA 6%",
            "client_type": "fizica", "work_type": "repair", "distance_km": 40,
            "surfaces": [
                {"label": "Chape 1", "surface": 80, "thickness": 6, "has_fiber": True},
                {"label": "Chape 2", "surface": 80, "thickness": 8, "has_mesh": True},
            ],
            "isolations": [
                {"type": "pur", "surface": 45, "thickness": 7, "pur_poncage": True},
                {"type": "pur", "surface": 115, "thickness": 9, "pur_aspiration": True},
            ],
        },
        {
            "id": 92, "category": "chape", "pricing_profile": "global",
            "title": "Chape groasă 15 cm: 75 m² × 15 cm + Folie + Plasă + Fibre",
            "note": "+10 cm extra grosime (10×1.25 = 12.50 €/m²) + prag 61–119 (+300 €), TVA 21%",
            "client_type": "fizica", "work_type": "new", "distance_km": 50,
            "surfaces": [{"label": "Chape", "surface": 75, "thickness": 15, "has_foil": True, "has_mesh": True, "has_fiber": True}],
            "isolations": [],
        },

        # ── 93–100: CLIENȚI PREFERENȚIALI — CAZURI LIMITĂ GRELE ──
        {
            "id": 93, "category": "preferential", "pricing_profile": "isoflex",
            "title": "BV ISOFLEX: 10 m² × 5 cm + Fibre (0 €) — Forfait fix ≤ 40 m²",
            "note": "10 m² (≤ 40 m²) → Forfait fix 850.00 €, Fibră 0 €",
            "client_type": "juridica", "work_type": "new", "distance_km": 100,
            "surfaces": [{"label": "Chape", "surface": 10, "thickness": 5, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 94, "category": "preferential", "pricing_profile": "isoflex",
            "title": "BV ISOFLEX: 40.5 m² × 5 cm + Fibre (0 €) — Zecimală > 40 m²",
            "note": "40.5 m² (> 40 m²) → sare imediat la pragul minim 1050.00 €!",
            "client_type": "juridica", "work_type": "new", "distance_km": 100,
            "surfaces": [{"label": "Chape", "surface": 40.5, "thickness": 5, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 95, "category": "preferential", "pricing_profile": "isoflex",
            "title": "BV ISOFLEX: 80 m² × 7 cm + Fibre (0 €) — Exact peste 1050 €",
            "note": "80 × (11.00 + 2×1.20) = 1072.00 € (> 1050 € → fără ajustare minimă!)",
            "client_type": "juridica", "work_type": "new", "distance_km": 70,
            "surfaces": [{"label": "Chape", "surface": 80, "thickness": 7, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 96, "category": "preferential", "pricing_profile": "isoflex",
            "title": "BV ISOFLEX: 201 m² × 8 cm + Folie + Plasă + Fibre (0 €)",
            "note": "Peste pragul Isoflex 200 m²: bază 11 €, extra 1.2 €, folie 0.7 €, plasă 0.5 €, fibră 0 €",
            "client_type": "juridica", "work_type": "new", "distance_km": 90,
            "surfaces": [{"label": "Chape", "surface": 201, "thickness": 8, "has_foil": True, "has_mesh": True, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 97, "category": "preferential", "pricing_profile": "isoflex",
            "title": "BV ISOFLEX Multi-Chape: 20 m²×6 cm + 25 m²×8 cm = 45 m²",
            "note": "45 m² cumulat (> 40 m²), calcul normal < 1050 € → ajustat la minim 1050.00 €",
            "client_type": "juridica", "work_type": "new", "distance_km": 80,
            "surfaces": [
                {"label": "Chape 1", "surface": 20, "thickness": 6, "has_fiber": True},
                {"label": "Chape 2", "surface": 25, "thickness": 8, "has_fiber": True},
            ],
            "isolations": [],
        },
        {
            "id": 98, "category": "preferential", "pricing_profile": "lemeer",
            "title": "Ets Lemeer: 50 m² × 7 cm + Fibre (1.05 €) — Limită 0–50 m²",
            "note": "Exact 50 m² → prag Lemeer 0–50 (+500 €), bază 12 €, extra 1.2 €, fibră 1.05 €",
            "client_type": "juridica", "work_type": "new", "distance_km": 60,
            "surfaces": [{"label": "Chape", "surface": 50, "thickness": 7, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 99, "category": "preferential", "pricing_profile": "lemeer",
            "title": "Ets Lemeer: 76 m² × 7 cm + Fibre (1.05 €) — Limită 76–100 m²",
            "note": "Exact 76 m² → prag Lemeer 76–100 (+300 €), TVA 0%",
            "client_type": "juridica", "work_type": "new", "distance_km": 60,
            "surfaces": [{"label": "Chape", "surface": 76, "thickness": 7, "has_fiber": True}],
            "isolations": [],
        },
        {
            "id": 100, "category": "preferential", "pricing_profile": "lemeer",
            "title": "Ets Lemeer: 260 m² × 9 cm + Fibre (2.00 € > 250 m²) · 150 km",
            "note": ">250 m² Lemeer: fibră trece la 2.00 €/m², 0 € forfait, Transport 150 km (+250 €)",
            "client_type": "juridica", "work_type": "new", "distance_km": 150,
            "surfaces": [{"label": "Chape", "surface": 260, "thickness": 9, "has_fiber": True}],
            "isolations": [],
        },
    ]


def _scenario_to_mock_wo(sc: Dict[str, Any], pricing_dict: Dict[str, Any]) -> Dict[str, Any]:
    """
    Build the exact WorkOrder shape that frontend buildQuoteItems(wo, pricingSettings) expects.
    """
    volumes = []
    for s in sc.get("surfaces", []):
        volumes.append({
            "label": s.get("label") or "Chape",
            "quantity": s["surface"],
            "thickness": s["thickness"],
            "has_foil": bool(s.get("has_foil", False)),
            "has_mesh": bool(s.get("has_mesh", False)),
            "has_fiber": bool(s.get("has_fiber", False)),
            "has_duramint": bool(s.get("has_duramint", False)),
        })
    for idx, iso in enumerate(sc.get("isolations", [])):
        if iso["type"] == "pur":
            volumes.append({
                "label": "Isolation PUR",
                "quantity": iso["surface"],
                "thickness": iso["thickness"],
                "pur_aspiration": bool(iso.get("pur_aspiration", False)),
                "pur_niveller": bool(iso.get("pur_niveller", False)),
                "pur_poncage": bool(iso.get("pur_poncage", False)),
                "pur_protection": bool(iso.get("pur_protection", False)),
            })
        elif iso["type"] == "eps":
            volumes.append({
                "label": "Isolation EPS",
                "quantity": iso["surface"],
                "thickness": iso["thickness"],
            })

    total_chape_surf = sum(s["surface"] for s in sc.get("surfaces", []))
    return {
        "id": f"sim-{sc['id']}",
        "client_type": sc["client_type"],
        "work_type": sc["work_type"],
        "route_distance_km": sc["distance_km"],
        "surface_m2": total_chape_surf,
        "volumes": volumes,
        "prices": {
            "distance_km": sc["distance_km"],
            "pur_price_matrix": pricing_dict.get("pur_price_matrix"),
        },
    }


def run_50_quote_simulations(db: Session, org_id: str) -> Dict[str, Any]:
    """
    Read live PricingSettings (read-only) and evaluate all 50 scenarios.
    """
    global_row = (
        db.query(PricingSetting)
        .filter(PricingSetting.organization_id == org_id, PricingSetting.client_id.is_(None))
        .first()
    )
    if not global_row:
        raise ValueError("No global PricingSetting found for organization")

    global_dict = _serialize_live_setting(db, global_row)

    # Load preferential client profiles if present in this organization
    custom_rows = (
        db.query(PricingSetting, Client)
        .join(Client, Client.id == PricingSetting.client_id)
        .filter(PricingSetting.organization_id == org_id, PricingSetting.client_id.isnot(None))
        .all()
    )
    profiles: Dict[str, Dict[str, Any]] = {"global": global_dict}
    profile_names: Dict[str, str] = {"global": "Tarif Standard (Global)"}

    for ps_row, cli in custom_rows:
        cname_low = (cli.name or "").lower()
        if "isoflex" in cname_low and "isoflex" not in profiles:
            profiles["isoflex"] = _serialize_live_setting(db, ps_row)
            profile_names["isoflex"] = cli.name
        elif "lemeer" in cname_low and "lemeer" not in profiles:
            profiles["lemeer"] = _serialize_live_setting(db, ps_row)
            profile_names["lemeer"] = cli.name

    scenarios = _build_50_scenarios()
    results = []

    for sc in scenarios:
        prof_key = sc["pricing_profile"]
        if prof_key not in profiles:
            prof_key = "global"
        pricing_dict = profiles[prof_key]

        backend_payload = {
            "surfaces": sc["surfaces"],
            "isolations": sc["isolations"],
            "distance_km": sc["distance_km"],
            "client_type": sc["client_type"],
            "work_type": sc["work_type"],
        }
        backend_calc = calculate_quote_price(backend_payload, pricing_dict)
        mock_wo = _scenario_to_mock_wo(sc, pricing_dict)

        results.append({
            "id": sc["id"],
            "category": sc["category"],
            "pricing_profile": prof_key,
            "profile_label": profile_names.get(prof_key, "Standard"),
            "title": sc["title"],
            "note": sc["note"],
            "client_type": sc["client_type"],
            "work_type": sc["work_type"],
            "distance_km": sc["distance_km"],
            "surfaces": sc["surfaces"],
            "isolations": sc["isolations"],
            "mock_wo": mock_wo,
            "backend": {
                "total_net": round(float(backend_calc.get("total_net", 0)), 2),
                "vat_rate": float(backend_calc.get("vat_rate", 0)),
                "vat_amount": round(float(backend_calc.get("vat_amount", 0)), 2),
                "total_gross": round(float(backend_calc.get("total_gross", 0)), 2),
                "threshold": round(float(backend_calc.get("threshold", 0)), 2),
                "truck_cost": round(float(backend_calc.get("truck_cost", 0)), 2),
                "min_invoice_adj": round(float(backend_calc.get("min_invoice_adj", 0)), 2),
                "items": backend_calc.get("items", []),
            },
        })

    return {
        "total": len(results),
        "profiles": profiles,
        "profile_names": profile_names,
        "scenarios": results,
    }
