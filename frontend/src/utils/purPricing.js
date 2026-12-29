/**
 * Single Source of Truth — Tarifs Isolation PUR 2026 (Matrice Épaisseur × Surface)
 * 1:1 mirror of backend/app/services/pur_pricing.py
 */

export const DEFAULT_PUR_PRICE_MATRIX_2026 = [
    { cm: 3,  forfait_under_50: 1495.0, sqm_50_100: 14.70, sqm_100_200: 14.20, sqm_200_400: 13.80, sqm_400_plus: 13.30 },
    { cm: 4,  forfait_under_50: 1495.0, sqm_50_100: 16.10, sqm_100_200: 15.60, sqm_200_400: 15.20, sqm_400_plus: 14.70 },
    { cm: 5,  forfait_under_50: 1495.0, sqm_50_100: 17.50, sqm_100_200: 17.00, sqm_200_400: 16.60, sqm_400_plus: 16.10 },
    { cm: 6,  forfait_under_50: 1495.0, sqm_50_100: 19.40, sqm_100_200: 18.90, sqm_200_400: 18.50, sqm_400_plus: 18.00 },
    { cm: 7,  forfait_under_50: 1495.0, sqm_50_100: 21.30, sqm_100_200: 20.80, sqm_200_400: 20.40, sqm_400_plus: 19.90 },
    { cm: 8,  forfait_under_50: 1495.0, sqm_50_100: 23.20, sqm_100_200: 22.70, sqm_200_400: 22.30, sqm_400_plus: 21.80 },
    { cm: 9,  forfait_under_50: 1495.0, sqm_50_100: 25.10, sqm_100_200: 24.60, sqm_200_400: 24.20, sqm_400_plus: 23.70 },
    { cm: 10, forfait_under_50: 1495.0, sqm_50_100: 26.30, sqm_100_200: 25.80, sqm_200_400: 25.40, sqm_400_plus: 24.90 },
    { cm: 11, forfait_under_50: 1585.0, sqm_50_100: 28.10, sqm_100_200: 27.60, sqm_200_400: 27.20, sqm_400_plus: 26.70 },
    { cm: 12, forfait_under_50: 1675.0, sqm_50_100: 29.90, sqm_100_200: 29.40, sqm_200_400: 29.00, sqm_400_plus: 28.50 },
    { cm: 13, forfait_under_50: 1765.0, sqm_50_100: 31.70, sqm_100_200: 31.20, sqm_200_400: 30.80, sqm_400_plus: 30.30 },
    { cm: 14, forfait_under_50: 1855.0, sqm_50_100: 33.50, sqm_100_200: 33.00, sqm_200_400: 32.60, sqm_400_plus: 32.10 },
    { cm: 15, forfait_under_50: 1945.0, sqm_50_100: 35.30, sqm_100_200: 34.80, sqm_200_400: 34.40, sqm_400_plus: 33.90 },
];

export const DEFAULT_PUR_OPTIONS_2026 = {
    pur_opt_poncage: 1.00,     // Rabotage
    pur_opt_aspiration: 1.45,  // Nettoyage
    pur_opt_niveller: 2.00,    // Projection PUR au laser
    pur_opt_protection: 1.50,
};

const MATRIX_COLS = ['forfait_under_50', 'sqm_50_100', 'sqm_100_200', 'sqm_200_400', 'sqm_400_plus'];
const SQM_COLS = ['sqm_50_100', 'sqm_100_200', 'sqm_200_400', 'sqm_400_plus'];

function safeNum(val, fallback = 0) {
    if (val === null || val === undefined || val === '') return fallback;
    const n = typeof val === 'string' ? parseFloat(val.replace(',', '.').trim()) : Number(val);
    return Number.isFinite(n) ? n : fallback;
}

export function normalizePurMatrix(rawMatrix) {
    if (!Array.isArray(rawMatrix) || rawMatrix.length === 0) {
        return DEFAULT_PUR_PRICE_MATRIX_2026.map(r => ({ ...r }));
    }
    const byCm = new Map();
    for (const row of rawMatrix) {
        if (!row || typeof row !== 'object') continue;
        const cm = Math.round(safeNum(row.cm, 0));
        if (cm <= 0) continue;
        const entry = { cm };
        for (const col of MATRIX_COLS) {
            entry[col] = Math.round(Math.max(0, safeNum(row[col], 0)) * 100) / 100;
        }
        byCm.set(cm, entry);
    }
    if (byCm.size === 0) {
        return DEFAULT_PUR_PRICE_MATRIX_2026.map(r => ({ ...r }));
    }
    return Array.from(byCm.values()).sort((a, b) => a.cm - b.cm);
}

export function applyBulkPurDelta(matrix, sqmDelta = 0, forfaitDelta = 0) {
    const rows = normalizePurMatrix(matrix);
    const dSqm = safeNum(sqmDelta, 0);
    const dForfait = safeNum(forfaitDelta, 0);
    return rows.map(row => {
        const next = { ...row };
        if (dSqm !== 0) {
            for (const col of SQM_COLS) {
                next[col] = Math.round(Math.max(0, next[col] + dSqm) * 100) / 100;
            }
        }
        if (dForfait !== 0) {
            next.forfait_under_50 = Math.round(Math.max(0, next.forfait_under_50 + dForfait) * 100) / 100;
        }
        return next;
    });
}

function pickTierKey(surface) {
    if (surface < 50) return 'forfait_under_50';
    if (surface < 100) return 'sqm_50_100';
    if (surface < 200) return 'sqm_100_200';
    if (surface < 400) return 'sqm_200_400';
    return 'sqm_400_plus';
}

function resolveMatrixValue(rows, thicknessCm, col) {
    if (!rows || rows.length === 0) return 0;
    const t = safeNum(thicknessCm, 3);
    if (t <= rows[0].cm) return rows[0][col];
    const last = rows[rows.length - 1];
    if (t >= last.cm) {
        const extraCm = t - last.cm;
        if (extraCm <= 0) return last[col];
        let step = col === 'forfait_under_50' ? 90.0 : 1.80;
        if (rows.length >= 2) {
            const prev = rows[rows.length - 2];
            const cmSpan = Math.max(1, last.cm - prev.cm);
            step = (last[col] - prev[col]) / cmSpan;
        }
        return Math.round(Math.max(0, last[col] + extraCm * step) * 100) / 100;
    }
    for (let i = 0; i < rows.length - 1; i++) {
        const r1 = rows[i];
        const r2 = rows[i + 1];
        if (Math.abs(t - r1.cm) < 1e-9) return r1[col];
        if (r1.cm < t && t <= r2.cm) {
            if (Math.abs(t - r2.cm) < 1e-9) return r2[col];
            const ratio = (t - r1.cm) / (r2.cm - r1.cm);
            return Math.round((r1[col] + ratio * (r2[col] - r1[col])) * 100) / 100;
        }
    }
    return last[col];
}

export function isLegacyPurSnapshot(woPrices) {
    if (!woPrices || typeof woPrices !== 'object') return false;
    if (Array.isArray(woPrices.pur_price_matrix) && woPrices.pur_price_matrix.length > 0) return false;
    const base3 = woPrices.pur_base_price_3cm;
    return base3 !== undefined && base3 !== null && String(base3).trim() !== '';
}

export function calculateLegacyPurPrice(surface, thicknessCm, woPrices = null) {
    const surf = Math.max(0, safeNum(surface, 0));
    const thick = Math.max(1, safeNum(thicknessCm, 3));
    if (surf <= 0) {
        return { isForfait: false, unitPrice: 0, total: 0, tierKey: 'legacy' };
    }
    const p = woPrices && typeof woPrices === 'object' ? woPrices : {};
    let purBase = safeNum(p.pur_base_price_3cm, 13.95);
    const step10 = safeNum(p.pur_step_price_up_to_10cm, 1.65);
    const extra10 = safeNum(p.pur_extra_price_above_10cm, 2.10);
    const discStep = safeNum(p.pur_surface_discount_step, -0.50);
    if (thick > 3 && thick <= 10) {
        purBase += (thick - 3) * step10;
    } else if (thick > 10) {
        purBase += 7 * step10 + (thick - 10) * extra10;
    }
    if (surf > 100) {
        purBase += Math.floor((surf - 100) / 100) * discStep;
    }
    purBase = Math.max(0, purBase);
    return {
        isForfait: false,
        unitPrice: purBase,
        total: Math.round(purBase * surf * 100) / 100,
        tierKey: 'legacy',
    };
}

export function calculatePurPrice(surface, thicknessCm, pricing = null) {
    const surf = Math.max(0, safeNum(surface, 0));
    const thick = Math.max(1, safeNum(thicknessCm, 3));
    if (surf <= 0) {
        return { isForfait: false, unitPrice: 0, total: 0, tierKey: 'sqm_50_100' };
    }
    const rawMatrix = pricing && Array.isArray(pricing.pur_price_matrix) && pricing.pur_price_matrix.length > 0
        ? pricing.pur_price_matrix
        : null;
    const rows = normalizePurMatrix(rawMatrix);
    const tierKey = pickTierKey(surf);
    const val = resolveMatrixValue(rows, thick, tierKey);

    if (tierKey === 'forfait_under_50') {
        return {
            isForfait: true,
            unitPrice: Math.round(val * 100) / 100,
            total: Math.round(val * 100) / 100,
            tierKey,
        };
    }
    return {
        isForfait: false,
        unitPrice: Math.round(val * 100) / 100,
        total: Math.round(val * surf * 100) / 100,
        tierKey,
    };
}

const LEGACY_PUR_OPTION_DEFAULTS = {
    pur_opt_aspiration: 2.00,
    pur_opt_niveller: 4.25,
    pur_opt_poncage: 1.50,
};

export function getPurOptionPrice(pricing, key) {
    const def = DEFAULT_PUR_OPTIONS_2026[key] ?? 0;
    if (!pricing || typeof pricing !== 'object') return def;
    const raw = pricing[key];
    if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
        return def;
    }
    const val = Math.max(0, safeNum(raw, def));
    if (val === 0) return 0;
    if ((!Array.isArray(pricing.pur_price_matrix) || pricing.pur_price_matrix.length === 0) && key in LEGACY_PUR_OPTION_DEFAULTS) {
        if (Math.abs(val - LEGACY_PUR_OPTION_DEFAULTS[key]) < 1e-6) {
            return def;
        }
    }
    return val;
}
