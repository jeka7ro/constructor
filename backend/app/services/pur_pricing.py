"""
Single Source of Truth — Tarifs Isolation PUR 2026 (Matrice Épaisseur × Surface)
=================================================================================
Exact transcription of "Prețurile P. izolație 2026":
  - Rows: 3 cm .. 15 cm (smoothly extrapolated above 15 cm using last row step: +1.80 €/m² & +90 €/cm forfait)
  - Columns:
      * Forfait <50 m²  (flat execution price in €)
      * 50–100 m²       (€/m²)
      * 100–200 m²      (€/m²)
      * 200–400 m²      (€/m²)
      * 400+ m²         (€/m²)
  - Options (always added per m² on top of base / forfait; 0 is a valid preferential price):
      * Rabotage (Ponçage)              : 1.00 €/m²
      * Nettoyage (Aspiration)          : 1.45 €/m²
      * Projection PUR au laser         : 2.00 €/m²
"""

from __future__ import annotations

import json
import math
import threading
from typing import Any, Dict, List, Optional
from sqlalchemy import text as sqlt

_PUR_COL_ENSURED = False
_PUR_COL_LOCK = threading.Lock()


def ensure_pur_matrix_column(db) -> None:
    """Idempotently ensure saas_app.pricing_settings.pur_price_matrix JSONB exists (zero-lock check first)."""
    global _PUR_COL_ENSURED
    if _PUR_COL_ENSURED:
        return
    with _PUR_COL_LOCK:
        if _PUR_COL_ENSURED:
            return
        try:
            exists = db.execute(
                sqlt(
                    "SELECT 1 FROM information_schema.columns "
                    "WHERE table_schema = 'saas_app' AND table_name = 'pricing_settings' "
                    "AND column_name = 'pur_price_matrix' LIMIT 1"
                )
            ).fetchone()
            if exists:
                _PUR_COL_ENSURED = True
                return
            db.execute(
                sqlt("ALTER TABLE saas_app.pricing_settings ADD COLUMN IF NOT EXISTS pur_price_matrix JSONB")
            )
            db.commit()
            _PUR_COL_ENSURED = True
        except Exception:
            try:
                db.rollback()
            except Exception:
                pass


def read_setting_pur_matrix(db, setting_id: Optional[str]) -> Optional[List[Dict[str, float]]]:
    """Safely read raw pur_price_matrix JSONB from saas_app.pricing_settings (returns None if not saved yet)."""
    if not setting_id:
        return None
    try:
        ensure_pur_matrix_column(db)
        row = db.execute(
            sqlt("SELECT pur_price_matrix FROM saas_app.pricing_settings WHERE id = :sid"),
            {"sid": str(setting_id)},
        ).fetchone()
        if row and isinstance(row.pur_price_matrix, list) and len(row.pur_price_matrix) > 0:
            return normalize_pur_matrix(row.pur_price_matrix)
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    return None


def save_setting_pur_matrix(db, setting_id: str, raw_matrix: Any) -> List[Dict[str, float]]:
    """Safely persist normalized pur_price_matrix JSONB onto saas_app.pricing_settings."""
    ensure_pur_matrix_column(db)
    norm = normalize_pur_matrix(raw_matrix)
    db.execute(
        sqlt("UPDATE saas_app.pricing_settings SET pur_price_matrix = CAST(:m AS jsonb) WHERE id = :sid"),
        {"m": json.dumps(norm), "sid": str(setting_id)},
    )
    return norm

DEFAULT_PUR_PRICE_MATRIX_2026: List[Dict[str, float]] = [
    {"cm": 3,  "forfait_under_50": 1495.0, "sqm_50_100": 14.70, "sqm_100_200": 14.20, "sqm_200_400": 13.80, "sqm_400_plus": 13.30},
    {"cm": 4,  "forfait_under_50": 1495.0, "sqm_50_100": 16.10, "sqm_100_200": 15.60, "sqm_200_400": 15.20, "sqm_400_plus": 14.70},
    {"cm": 5,  "forfait_under_50": 1495.0, "sqm_50_100": 17.50, "sqm_100_200": 17.00, "sqm_200_400": 16.60, "sqm_400_plus": 16.10},
    {"cm": 6,  "forfait_under_50": 1495.0, "sqm_50_100": 19.40, "sqm_100_200": 18.90, "sqm_200_400": 18.50, "sqm_400_plus": 18.00},
    {"cm": 7,  "forfait_under_50": 1495.0, "sqm_50_100": 21.30, "sqm_100_200": 20.80, "sqm_200_400": 20.40, "sqm_400_plus": 19.90},
    {"cm": 8,  "forfait_under_50": 1495.0, "sqm_50_100": 23.20, "sqm_100_200": 22.70, "sqm_200_400": 22.30, "sqm_400_plus": 21.80},
    {"cm": 9,  "forfait_under_50": 1495.0, "sqm_50_100": 25.10, "sqm_100_200": 24.60, "sqm_200_400": 24.20, "sqm_400_plus": 23.70},
    {"cm": 10, "forfait_under_50": 1495.0, "sqm_50_100": 26.30, "sqm_100_200": 25.80, "sqm_200_400": 25.40, "sqm_400_plus": 24.90},
    {"cm": 11, "forfait_under_50": 1585.0, "sqm_50_100": 28.10, "sqm_100_200": 27.60, "sqm_200_400": 27.20, "sqm_400_plus": 26.70},
    {"cm": 12, "forfait_under_50": 1675.0, "sqm_50_100": 29.90, "sqm_100_200": 29.40, "sqm_200_400": 29.00, "sqm_400_plus": 28.50},
    {"cm": 13, "forfait_under_50": 1765.0, "sqm_50_100": 31.70, "sqm_100_200": 31.20, "sqm_200_400": 30.80, "sqm_400_plus": 30.30},
    {"cm": 14, "forfait_under_50": 1855.0, "sqm_50_100": 33.50, "sqm_100_200": 33.00, "sqm_200_400": 32.60, "sqm_400_plus": 32.10},
    {"cm": 15, "forfait_under_50": 1945.0, "sqm_50_100": 35.30, "sqm_100_200": 34.80, "sqm_200_400": 34.40, "sqm_400_plus": 33.90},
]

DEFAULT_PUR_OPTIONS_2026 = {
    "pur_opt_poncage": 1.00,      # Rabotage
    "pur_opt_aspiration": 1.45,   # Nettoyage
    "pur_opt_niveller": 2.00,     # Proiectarea PUR cu laser
    "pur_opt_protection": 1.50,
}

_MATRIX_COLS = ("forfait_under_50", "sqm_50_100", "sqm_100_200", "sqm_200_400", "sqm_400_plus")


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    if isinstance(val, str):
        s = val.strip().replace(",", ".")
        if not s:
            return default
        try:
            return float(s)
        except ValueError:
            return default
    try:
        return float(val)
    except (ValueError, TypeError):
        return default


def normalize_pur_matrix(raw_matrix: Optional[Any]) -> List[Dict[str, float]]:
    """Validate and normalize a PUR matrix; returns a fresh copy of DEFAULT_PUR_PRICE_MATRIX_2026 if empty."""
    if not isinstance(raw_matrix, list) or len(raw_matrix) == 0:
        return [dict(r) for r in DEFAULT_PUR_PRICE_MATRIX_2026]

    by_cm: Dict[int, Dict[str, float]] = {}
    for row in raw_matrix:
        if not isinstance(row, dict):
            continue
        cm_val = int(round(_safe_float(row.get("cm"), 0)))
        if cm_val <= 0:
            continue
        entry: Dict[str, float] = {"cm": cm_val}
        for col in _MATRIX_COLS:
            entry[col] = round(max(0.0, _safe_float(row.get(col), 0.0)), 2)
        by_cm[cm_val] = entry

    if not by_cm:
        return [dict(r) for r in DEFAULT_PUR_PRICE_MATRIX_2026]
    return [by_cm[k] for k in sorted(by_cm.keys())]


def _pick_tier_key(surface: float) -> str:
    if surface < 50.0:
        return "forfait_under_50"
    if surface < 100.0:
        return "sqm_50_100"
    if surface < 200.0:
        return "sqm_100_200"
    if surface < 400.0:
        return "sqm_200_400"
    return "sqm_400_plus"


def _resolve_matrix_value(rows: List[Dict[str, float]], thickness_cm: float, col: str) -> float:
    """Resolve price for any thickness (exact, linear interpolation for decimals, or step extrapolation > max cm)."""
    if not rows:
        return 0.0
    t = float(thickness_cm or 3.0)
    if t <= rows[0]["cm"]:
        return float(rows[0][col])
    if t >= rows[-1]["cm"]:
        extra_cm = t - rows[-1]["cm"]
        if extra_cm <= 0:
            return float(rows[-1][col])
        if len(rows) >= 2:
            cm_span = max(1.0, float(rows[-1]["cm"] - rows[-2]["cm"]))
            step = (float(rows[-1][col]) - float(rows[-2][col])) / cm_span
        else:
            step = 90.0 if col == "forfait_under_50" else 1.80
        return round(max(0.0, float(rows[-1][col]) + extra_cm * step), 2)

    # Exact match or linear interpolation between neighboring rows
    for i in range(len(rows) - 1):
        r1 = rows[i]
        r2 = rows[i + 1]
        if abs(t - r1["cm"]) < 1e-9:
            return float(r1[col])
        if r1["cm"] < t <= r2["cm"]:
            if abs(t - r2["cm"]) < 1e-9:
                return float(r2[col])
            ratio = (t - r1["cm"]) / float(r2["cm"] - r1["cm"])
            return round(float(r1[col]) + ratio * (float(r2[col]) - float(r1[col])), 2)
    return float(rows[-1][col])


def is_legacy_pur_snapshot(prices: Optional[Dict[str, Any]]) -> bool:
    """
    Returns True if a WorkOrder's frozen prices snapshot was created under the old linear PUR formula
    (has pur_base_price_3cm and does NOT have pur_price_matrix).
    Past quotes MUST keep their exact historical calculation and never be altered by 2026 tariff updates.
    """
    if not isinstance(prices, dict):
        return False
    matrix = prices.get("pur_price_matrix")
    if isinstance(matrix, list) and len(matrix) > 0:
        return False
    base3 = prices.get("pur_base_price_3cm")
    return base3 is not None and str(base3).strip() != ""


def calculate_legacy_pur_price(surface: float, thickness_cm: float, prices: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Exact pre-2026 linear PUR formula for historical WorkOrders."""
    surf = max(0.0, _safe_float(surface, 0.0))
    thick = max(1.0, _safe_float(thickness_cm, 3.0))
    if surf <= 0:
        return {"is_forfait": False, "unit_price": 0.0, "total": 0.0, "tier_key": "legacy"}
    p = prices if isinstance(prices, dict) else {}
    pur_base = _safe_float(p.get("pur_base_price_3cm"), 13.95)
    step_10 = _safe_float(p.get("pur_step_price_up_to_10cm"), 1.65)
    extra_10 = _safe_float(p.get("pur_extra_price_above_10cm"), 2.10)
    disc_step = _safe_float(p.get("pur_surface_discount_step"), -0.50)
    if 3 < thick <= 10:
        pur_base += (thick - 3.0) * step_10
    elif thick > 10:
        pur_base += 7.0 * step_10 + (thick - 10.0) * extra_10
    if surf > 100.0:
        import math
        pur_base += math.floor((surf - 100.0) / 100.0) * disc_step
    pur_base = max(0.0, pur_base)
    return {
        "is_forfait": False,
        "unit_price": round(pur_base, 4),
        "total": round(pur_base * surf, 2),
        "tier_key": "legacy",
    }


def calculate_pur_price(surface: float, thickness_cm: float, pricing: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """
    Calculate base PUR isolation price from the 2026 matrix (or custom client matrix).
    Returns: { is_forfait, unit_price, total, tier_key }
    """
    surf = max(0.0, _safe_float(surface, 0.0))
    thick = max(1.0, _safe_float(thickness_cm, 3.0))
    if surf <= 0:
        return {"is_forfait": False, "unit_price": 0.0, "total": 0.0, "tier_key": "sqm_50_100"}

    raw_matrix = pricing.get("pur_price_matrix") if isinstance(pricing, dict) else None
    rows = normalize_pur_matrix(raw_matrix)
    tier_key = _pick_tier_key(surf)
    val = _resolve_matrix_value(rows, thick, tier_key)

    if tier_key == "forfait_under_50":
        return {
            "is_forfait": True,
            "unit_price": round(val, 2),
            "total": round(val, 2),
            "tier_key": tier_key,
        }

    return {
        "is_forfait": False,
        "unit_price": round(val, 2),
        "total": round(val * surf, 2),
        "tier_key": tier_key,
    }


_LEGACY_PUR_OPTION_DEFAULTS: Dict[str, float] = {
    "pur_opt_aspiration": 2.00,
    "pur_opt_niveller": 4.25,
    "pur_opt_poncage": 1.50,
}


def get_pur_option_price(pricing: Optional[Dict[str, Any]], key: str) -> float:
    """Respect 0 as a valid preferential price; upgrade untouched legacy defaults to 2026 defaults."""
    default_val = DEFAULT_PUR_OPTIONS_2026.get(key, 0.0)
    if not isinstance(pricing, dict):
        return default_val
    raw = pricing.get(key)
    if raw is None or (isinstance(raw, str) and raw.strip() == ""):
        return default_val
    val = max(0.0, _safe_float(raw, default_val))
    if val == 0.0:
        return 0.0
    if not pricing.get("pur_price_matrix") and key in _LEGACY_PUR_OPTION_DEFAULTS:
        if abs(val - _LEGACY_PUR_OPTION_DEFAULTS[key]) < 1e-6:
            return default_val
    return val
