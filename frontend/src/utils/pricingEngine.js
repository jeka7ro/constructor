import { calculatePurPrice, calculateLegacyPurPrice, getPurOptionPrice, isLegacyPurSnapshot } from './purPricing.js';

/**
 * MOTOR UNIC DE CALCUL — Singura Sursă de Adevăr pentru Frontend.
 * 
 * Această funcție alimentează: ecranul (WorkOrderDetail), PDF-ul (ProformaView),
 * devizul client (DevisView), și Analytics.
 * 
 * REGULI:
 * - Toate prețurile vin din pricingSettings (Pagina de Tarife), inclusiv clienți preferențiali
 * - TVA se determină automat: construcție nouă/veche × fizică/juridică
 * - Valoarea 0 EUR este validă (clienți preferențiali) — nu se forțează la etalon
 * - Dacă manual_override este true, nu se recalculează automat
 */

/**
 * Helper: extrage preț din pricing settings cu fallback.
 * Acceptă 0 ca valoare validă (clienți preferențiali).
 */
const getVal = (pricing, key, defaultVal) => {
    if (!pricing) return defaultVal;
    const v = pricing[key];
    if (v !== undefined && v !== null && v !== '') return parseFloat(v);
    return defaultVal;
};

/**
 * Construiește lista completă de itemi și totaluri pentru un work order.
 * 
 * @param {Object} wo - Work Order complet din API (volumes, client_type, work_type, prices etc.)
 * @param {Object} pricingSettings - Tarife din GET /admin/pricing-settings?client_id=...
 * @param {Object} [options] - Opțiuni suplimentare
 * @param {boolean} [options.useInvoiceData] - Dacă true, folosește datele reale (actual_surface_m2 etc.)
 * @returns {{ items: Array, net: number, vatRate: number, vatAmount: number, totalGross: number, breakdown: Object }}
 */
export const buildQuoteItems = (wo, pricingSettings, options = {}) => {
    const woP = wo.prices ? { ...wo.prices } : {};
    
    // Mapare shorthand din online deviz -> full names
    const fieldMap = {
        'base': 'base_price_sqm',
        'base_large': 'base_price_sqm_large',
        'base_threshold': 'base_large_threshold_sqm',
        'extra': 'extra_thickness_price_per_cm',
        'extra_large': 'extra_thickness_price_per_cm_large',
        'extra_threshold': 'extra_thickness_large_threshold_sqm',
        'standard_thickness': 'standard_thickness_cm',
        'foil': 'plastic_foil_price_sqm',
        'mesh': 'metal_mesh_price_sqm',
        'fiber': 'fiber_price_sqm',
        'fiber_large': 'fiber_price_sqm_large',
        'fiber_threshold': 'fiber_large_threshold_sqm',
    };
    for (const [short, full] of Object.entries(fieldMap)) {
        if (woP[short] !== undefined && woP[full] === undefined) {
            woP[full] = woP[short];
        }
    }

    // Protecție devize istorice PUR: dacă devizul are snapshot vechi (pur_base_price_3cm fără pur_price_matrix),
    // NU lăsăm noua matrice 2026 din pricingSettings să suprascrie prețurile înghețate ale devizului din trecut!
    const isLegacyPur = isLegacyPurSnapshot(woP);

    // Sursa Universală de Adevăr: Prioritate snapshot (woP), fallback la etalon (pricingSettings)
    const ps = { ...(pricingSettings || {}) };
    if (isLegacyPur) {
        delete ps.pur_price_matrix;
    }
    for (const key in woP) {
        if (woP[key] !== undefined && woP[key] !== null && woP[key] !== '') {
            ps[key] = woP[key];
        }
    }
    
    // ── Mapare câmpuri pricing settings → format intern ──
    const baseRate = getVal(ps, 'base_price_sqm', 12.5);
    const baseLargeRate = getVal(ps, 'base_price_sqm_large', baseRate);
    const baseLargeThreshold = getVal(ps, 'base_large_threshold_sqm', 200);
    const standardThickness = getVal(ps, 'standard_thickness_cm', 5);
    const extraRate = getVal(ps, 'extra_thickness_price_per_cm', 1.25);
    const extraLargeRate = getVal(ps, 'extra_thickness_price_per_cm_large', extraRate);
    const extraLargeThreshold = getVal(ps, 'extra_thickness_large_threshold_sqm', 200);
    const foilRate = getVal(ps, 'plastic_foil_price_sqm', 1.2);
    const meshRate = getVal(ps, 'metal_mesh_price_sqm', 2.5);
    const fiberRate = getVal(ps, 'fiber_price_sqm', 2.5);
    const fiberLargeRate = getVal(ps, 'fiber_price_sqm_large', fiberRate);
    const fiberLargeThreshold = getVal(ps, 'fiber_large_threshold_sqm', 200);
    
    // ── Determinare date reale / facturare ──
    const hasPerChapeRealData = Array.isArray(wo.volumes) && wo.volumes.some(v => parseFloat(v?.actual_quantity || 0) > 0);
    const shouldUseInvoiceData = options.useInvoiceData === true || (options.isInvoice === true && (hasPerChapeRealData || parseFloat(wo.actual_surface_m2 || 0) > 0 || parseFloat(wo.actual_thickness_cm || 0) > 0));
    const invoiceFlags = (shouldUseInvoiceData && wo.prices?.invoice) ? wo.prices.invoice : null;

    // ── Iterez volumes[] ──
    let rawVolumes = Array.isArray(wo.volumes) && wo.volumes.length > 0 ? wo.volumes.map(v => ({ ...v })) : [];
    if (rawVolumes.length === 0 && (parseFloat(wo.actual_surface_m2 || 0) > 0 || parseFloat(wo.surface_m2 || 0) > 0)) {
        rawVolumes = [{
            label: 'Chape',
            quantity: parseFloat(wo.actual_surface_m2 || wo.surface_m2 || 0),
            thickness: parseFloat(wo.actual_thickness_cm || wo.thickness_cm || standardThickness),
            has_foil: wo.has_foil || false,
            has_mesh: wo.has_mesh || false,
            has_fiber: wo.has_fiber || false,
            has_duramint: wo.has_duramint || false
        }];
    }

    // Dacă folosim doar un actual_surface_m2 global (fără actual_quantity per șapă) sau options.surface > 0,
    // consolidăm volumele de tip Chape într-un singur volum real (ca să nu dublăm suprafața reală pe fiecare cameră)
    const hasGlobalRealSurface = (options.surface !== undefined && parseFloat(options.surface) > 0) || (shouldUseInvoiceData && !hasPerChapeRealData && parseFloat(wo.actual_surface_m2 || 0) > 0);
    if (hasGlobalRealSurface && rawVolumes.length > 0) {
        const chapeVols = [];
        const nonChapeVols = [];
        rawVolumes.forEach(vol => {
            const label = (vol.label || '');
            const labelNorm = label.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            const isPUR = /isolation\s*pur/i.test(labelNorm);
            const isEPS = /isolation\s*eps/i.test(labelNorm);
            const isChape = /chape|[s\u0219\u015f]ap[a\u0103\u00e2]/i.test(label) || (!isPUR && !isEPS && label);
            if (isChape) chapeVols.push(vol);
            else nonChapeVols.push(vol);
        });
        if (chapeVols.length > 0) {
            const firstChape = chapeVols[0];
            const combinedChape = {
                ...firstChape,
                label: 'Chape',
                has_foil: invoiceFlags?.has_foil !== undefined ? !!invoiceFlags.has_foil : chapeVols.some(v => !!v.has_foil),
                has_mesh: invoiceFlags?.has_mesh !== undefined ? !!invoiceFlags.has_mesh : chapeVols.some(v => !!v.has_mesh),
                has_fiber: invoiceFlags?.has_fiber !== undefined ? !!invoiceFlags.has_fiber : chapeVols.some(v => !!v.has_fiber),
                has_duramint: invoiceFlags?.has_duramint !== undefined ? !!invoiceFlags.has_duramint : chapeVols.some(v => !!v.has_duramint),
            };
            rawVolumes = [combinedChape, ...nonChapeVols];
        }
    } else if (invoiceFlags) {
        rawVolumes = rawVolumes.map(vol => {
            const label = (vol.label || '');
            const labelNorm = label.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            const isPUR = /isolation\s*pur/i.test(labelNorm);
            const isEPS = /isolation\s*eps/i.test(labelNorm);
            const isChape = /chape|[s\u0219\u015f]ap[a\u0103\u00e2]/i.test(label) || (!isPUR && !isEPS && label);
            if (!isChape) return vol;
            return {
                ...vol,
                has_foil: invoiceFlags.has_foil !== undefined ? !!invoiceFlags.has_foil : vol.has_foil,
                has_mesh: invoiceFlags.has_mesh !== undefined ? !!invoiceFlags.has_mesh : vol.has_mesh,
                has_fiber: invoiceFlags.has_fiber !== undefined ? !!invoiceFlags.has_fiber : vol.has_fiber,
                has_duramint: invoiceFlags.has_duramint !== undefined ? !!invoiceFlags.has_duramint : vol.has_duramint,
            };
        });
    }
    const volumes = rawVolumes;
    let totalChapeSurface = 0;
    let chapeCount = 0;
    let purCount = 0;
    let epsCount = 0;
    
    // Prima trecere: calculez suprafața totală de chape (pentru threshold-uri) și număr tipurile
    volumes.forEach(vol => {
        const label = (vol.label || '');
        const labelNorm = label.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const isPUR = /isolation\s*pur/i.test(labelNorm);
        const isEPS = /isolation\s*eps/i.test(labelNorm);
        const isChape = /chape|[s\u0219\u015f]ap[a\u0103\u00e2]/i.test(label) || (!isPUR && !isEPS && label);
        if (isChape) {
            let s = parseFloat(vol.quantity || 0);
            if (options.surface !== undefined && parseFloat(options.surface) > 0) {
                s = parseFloat(options.surface);
            } else if (shouldUseInvoiceData && parseFloat(vol.actual_quantity || 0) > 0) {
                s = parseFloat(vol.actual_quantity);
            } else if (shouldUseInvoiceData && !hasPerChapeRealData && parseFloat(wo.actual_surface_m2 || 0) > 0) {
                s = parseFloat(wo.actual_surface_m2);
            }
            totalChapeSurface += s;
            chapeCount++;
        } else if (isPUR) {
            purCount++;
        } else if (isEPS) {
            epsCount++;
        }
    });
    
    // A doua trecere: construiesc items pe categorii (Chape, Isolation, etc.)
    let chapeIdx = 0;
    let purIdx = 0;
    let epsIdx = 0;

    const chapeItems = [];
    const isolationItems = [];
    const otherItems = [];

    volumes.forEach((vol, idx) => {
        const label = vol.label || '';
        const labelNorm = label.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        let surface = parseFloat(vol.quantity || 0);
        let thickness = parseFloat(vol.thickness || 0);
        
        const isPUR = /isolation\s*pur/i.test(labelNorm);
        const isEPS = /isolation\s*eps/i.test(labelNorm);
        const isChape = /chape|[s\u0219\u015f]ap[a\u0103\u00e2]/i.test(label) || (!isPUR && !isEPS && label);
        
        if (isChape) {
            if (options.surface !== undefined && parseFloat(options.surface) > 0) {
                surface = parseFloat(options.surface);
            } else if (shouldUseInvoiceData && parseFloat(vol.actual_quantity || 0) > 0) {
                surface = parseFloat(vol.actual_quantity);
            } else if (shouldUseInvoiceData && !hasPerChapeRealData && parseFloat(wo.actual_surface_m2 || 0) > 0) {
                surface = parseFloat(wo.actual_surface_m2);
            }

            if (options.thickness !== undefined && parseFloat(options.thickness) > 0) {
                thickness = parseFloat(options.thickness);
            } else if (shouldUseInvoiceData && parseFloat(vol.actual_thickness || 0) > 0) {
                thickness = parseFloat(vol.actual_thickness);
            } else if (shouldUseInvoiceData && !hasPerChapeRealData && parseFloat(wo.actual_thickness_cm || 0) > 0) {
                thickness = parseFloat(wo.actual_thickness_cm);
            }
        }

        if (surface <= 0) return;
        
        if (isChape) {
            chapeIdx++;
            const chapeLabel = chapeCount > 1 ? `Chape ${chapeIdx}` : `Chape`;
            // ── CHAPE ──
            const effectiveBaseRate = totalChapeSurface > baseLargeThreshold ? baseLargeRate : baseRate;
            const effectiveExtraRate = totalChapeSurface > extraLargeThreshold ? extraLargeRate : extraRate;
            const effectiveFiberRate = totalChapeSurface > fiberLargeThreshold ? fiberLargeRate : fiberRate;
            const extraThick = Math.max(0, thickness - standardThickness);
            
            chapeItems.push({ 
                id: `chape_base_${idx}`, 
                type: 'chape', 
                desc: `${chapeLabel} - Base (${surface} m² × ${thickness} cm)`, 
                qty: surface, 
                unit: 'm²', 
                price: effectiveBaseRate,
                thickness: thickness,
                chapeIndex: chapeIdx,
                isMultipleChape: chapeCount > 1
            });
            
            if (extraThick > 0) {
                chapeItems.push({ 
                    id: `chape_extra_${idx}`, 
                    type: 'chape', 
                    desc: `${chapeLabel} - Épaisseur Extra (+${extraThick} cm · ${surface} m² × ${thickness} cm)`, 
                    qty: surface, 
                    unit: 'm²', 
                    price: extraThick * effectiveExtraRate,
                    thickness: thickness,
                    extraThickness: extraThick,
                    chapeIndex: chapeIdx,
                    isMultipleChape: chapeCount > 1
                });
            }
            const optQty = (customSurf) => {
                const v = parseFloat(customSurf);
                return (!isNaN(v) && v > 0) ? Math.min(surface, v) : surface;
            };
            if (vol.has_foil) {
                const q = optQty(vol.foil_surface);
                chapeItems.push({ 
                    id: `chape_foil_${idx}`, 
                    type: 'chape', 
                    desc: chapeCount > 1 ? `Feuille de plastique (${chapeLabel})` : `Feuille de plastique (Visqueen)`, 
                    qty: q, 
                    unit: 'm²', 
                    price: foilRate,
                    chapeIndex: chapeIdx
                });
            }
            if (vol.has_mesh) {
                const q = optQty(vol.mesh_surface);
                chapeItems.push({ 
                    id: `chape_mesh_${idx}`, 
                    type: 'chape', 
                    desc: chapeCount > 1 ? `Armature (Paillasse - ${chapeLabel})` : `Armature (Paillasse)`, 
                    qty: q, 
                    unit: 'm²', 
                    price: meshRate,
                    chapeIndex: chapeIdx
                });
            }
            if (vol.has_fiber || vol.has_duramint) {
                const q = optQty(vol.fiber_surface);
                chapeItems.push({ 
                    id: `chape_fiber_${idx}`, 
                    type: 'chape', 
                    desc: chapeCount > 1 ? `Fibre / Duramint (${chapeLabel})` : `Fibre / Duramint`, 
                    qty: q, 
                    unit: 'm²', 
                    price: effectiveFiberRate,
                    chapeIndex: chapeIdx
                });
            }
            
        } else if (isPUR) {
            purIdx++;
            const purLabel = purCount > 1 ? `Isolation PUR ${purIdx}` : `Isolation PUR`;
            const purCalc = isLegacyPur
                ? calculateLegacyPurPrice(surface, thickness, ps)
                : calculatePurPrice(surface, thickness, ps);
            
            if (purCalc.isForfait) {
                isolationItems.push({ 
                    id: `pur_base_${idx}`, 
                    type: 'pur', 
                    desc: `${purLabel} (${surface} m² × ${thickness} cm — Forfait <50 m²)`, 
                    qty: 1, 
                    unit: 'forfait', 
                    price: purCalc.total,
                    surface: surface,
                    thickness: thickness,
                    isForfait: true,
                    purIndex: purIdx,
                    isMultiplePur: purCount > 1
                });
            } else {
                isolationItems.push({ 
                    id: `pur_base_${idx}`, 
                    type: 'pur', 
                    desc: `${purLabel} (${surface} m² × ${thickness} cm)`, 
                    qty: surface, 
                    unit: 'm²', 
                    price: purCalc.unitPrice,
                    surface: surface,
                    thickness: thickness,
                    purIndex: purIdx,
                    isMultiplePur: purCount > 1
                });
            }
            
            const purOptQty = (customSurf) => {
                const v = parseFloat(customSurf);
                return (!isNaN(v) && v > 0) ? Math.min(surface, v) : surface;
            };
            if (vol.pur_aspiration) isolationItems.push({ id: `pur_aspiration_${idx}`, type: 'pur', desc: purCount > 1 ? `${isLegacyPur ? 'Aspiration' : 'Nettoyage'} (${purLabel})` : (isLegacyPur ? 'Aspiration' : 'Nettoyage'), qty: purOptQty(vol.pur_aspiration_surface), unit: 'm²', price: isLegacyPur ? getVal(ps, 'pur_opt_aspiration', 2.00) : getPurOptionPrice(ps, 'pur_opt_aspiration') });
            if (vol.pur_niveller) isolationItems.push({ id: `pur_niveller_${idx}`, type: 'pur', desc: purCount > 1 ? `${isLegacyPur ? 'Nivellement au laser' : 'Projection PUR au laser'} (${purLabel})` : (isLegacyPur ? 'Nivellement au laser' : 'Projection PUR au laser'), qty: purOptQty(vol.pur_niveller_surface), unit: 'm²', price: isLegacyPur ? getVal(ps, 'pur_opt_niveller', 4.25) : getPurOptionPrice(ps, 'pur_opt_niveller') });
            if (vol.pur_poncage) isolationItems.push({ id: `pur_poncage_${idx}`, type: 'pur', desc: purCount > 1 ? `${isLegacyPur ? 'Pon\u00e7age de la mousse' : 'Rabotage'} (${purLabel})` : (isLegacyPur ? 'Pon\u00e7age de la mousse' : 'Rabotage'), qty: purOptQty(vol.pur_poncage_surface), unit: 'm²', price: isLegacyPur ? getVal(ps, 'pur_opt_poncage', 1.50) : getPurOptionPrice(ps, 'pur_opt_poncage') });
            if (vol.pur_protection) isolationItems.push({ id: `pur_protection_${idx}`, type: 'pur', desc: purCount > 1 ? `Protection au-dessus 1M (${purLabel})` : `Protection au-dessus 1M`, qty: purOptQty(vol.pur_protection_surface), unit: 'm²', price: isLegacyPur ? getVal(ps, 'pur_opt_protection', 1.50) : getPurOptionPrice(ps, 'pur_opt_protection') });
            
        } else if (isEPS) {
            epsIdx++;
            const epsLabel = epsCount > 1 ? `Isolation EPS ${epsIdx}` : `Isolation EPS`;
            const epsVol = parseFloat(vol.volume_m3 || (surface * (thickness || 1) / 100));
            let epsPrice = 0;
            
            // Prioritate: wo.prices (snapshot per deviz) → pricingSettings (Tarife)
            const woP = wo.prices || {};
            const customFlat = woP.custom_eps_price_flat !== undefined && woP.custom_eps_price_flat !== null
                ? woP.custom_eps_price_flat : ps.custom_eps_price_flat;
            const customPerM3 = woP.custom_eps_price_per_m3 !== undefined && woP.custom_eps_price_per_m3 !== null
                ? woP.custom_eps_price_per_m3 : ps.custom_eps_price_per_m3;
            
            if (customFlat !== undefined && customFlat !== null && customFlat !== '' && !isNaN(customFlat)) {
                epsPrice = parseFloat(customFlat);
            } else if (customPerM3 !== undefined && customPerM3 !== null && customPerM3 !== '' && !isNaN(customPerM3)) {
                epsPrice = epsVol * parseFloat(customPerM3);
            } else {
                const tiers = woP.eps_volume_thresholds || ps.eps_volume_thresholds || [
                    { max_m3: 10, price_flat: 1495 }, { max_m3: 20, price_per_m3: 160 },
                    { max_m3: 40, price_per_m3: 155 }, { max_m3: 99999, price_per_m3: 150 }
                ];
                for (const tier of [...tiers].sort((a, b) => parseFloat(a.max_m3 || 99999) - parseFloat(b.max_m3 || 99999))) {
                    if (epsVol <= parseFloat(tier.max_m3 || 99999)) {
                        if (tier.price_flat !== undefined && tier.price_flat !== null && tier.price_flat !== '') {
                            epsPrice = parseFloat(tier.price_flat);
                        } else {
                            epsPrice = epsVol * parseFloat(tier.price_per_m3 || 150);
                        }
                        break;
                    }
                }
            }

            // Allow custom surface multiplier
            const epsThickVal = parseFloat(vol.thickness || 1);
            const epsVolStr = `${epsVol.toFixed(2)} m³`;
            if (woP.custom_eps_price_per_m2 !== undefined && woP.custom_eps_price_per_m2 !== null && woP.custom_eps_price_per_m2 !== '' && !isNaN(woP.custom_eps_price_per_m2)) {
                epsPrice = surface * parseFloat(woP.custom_eps_price_per_m2);
                isolationItems.push({ id: `eps_${idx}`, type: 'eps', desc: `${epsLabel} (${surface} m² × ${epsThickVal} cm · ${epsVolStr})`, qty: surface, unit: 'm²', price: parseFloat(woP.custom_eps_price_per_m2), epsIndex: epsIdx, isMultipleEps: epsCount > 1 });
            } else if (ps.custom_eps_price_per_m2 !== undefined && ps.custom_eps_price_per_m2 !== null && ps.custom_eps_price_per_m2 !== '' && !isNaN(ps.custom_eps_price_per_m2) && (woP.custom_eps_price_per_m2 === undefined || woP.custom_eps_price_per_m2 === null)) {
                epsPrice = surface * parseFloat(ps.custom_eps_price_per_m2);
                isolationItems.push({ id: `eps_${idx}`, type: 'eps', desc: `${epsLabel} (${surface} m² × ${epsThickVal} cm · ${epsVolStr})`, qty: surface, unit: 'm²', price: parseFloat(ps.custom_eps_price_per_m2), epsIndex: epsIdx, isMultipleEps: epsCount > 1 });
            } else {
                isolationItems.push({ id: `eps_${idx}`, type: 'eps', desc: `${epsLabel} (${surface} m² × ${epsThickVal} cm · ${epsVolStr})`, qty: 1, unit: 'forfait', price: epsPrice, epsIndex: epsIdx, isMultipleEps: epsCount > 1 });
            }
        } else {
            otherItems.push({ id: `vol_${idx}`, type: 'other', desc: label || `Volume ${idx + 1}`, qty: surface, unit: 'm\u00b2', price: 0 });
        }
    });
    
    // ── Seuil de Surface (Forfait) ──
    // Se adaugă direct în chapeItems (imediat după Fibre / Duramint pentru Chape)
    if (totalChapeSurface > 0) {
        // Prioritate: 1. wo.prices.custom_threshold (override per deviz)
        //             2. wo.prices.surface_thresholds (snapshot salvat la creare)
        //             3. ps.surface_thresholds (din Tarife)
        const woP = wo.prices || {};
        const customThreshold = woP.custom_threshold !== undefined && woP.custom_threshold !== null && woP.custom_threshold !== ''
            ? woP.custom_threshold
            : ps.custom_threshold;
        
        if (customThreshold !== undefined && customThreshold !== null && customThreshold !== '') {
            const charge = parseFloat(customThreshold) || 0;
            if (charge > 0) chapeItems.push({ id: 'threshold', type: 'chape', desc: 'Forfait', qty: 1, unit: 'Forfait', price: charge });
        } else {
            const rawThresholds = woP.surface_thresholds || ps.surface_thresholds || [];
            if (Array.isArray(rawThresholds) && rawThresholds.length > 0) {
                const sorted = [...rawThresholds].sort((a, b) => parseFloat(a.min_sqm || 0) - parseFloat(b.min_sqm || 0));
                let match = sorted.find(thresh => {
                    const minS = parseFloat(thresh.min_sqm || 0);
                    const maxS = parseFloat(thresh.max_sqm || 999999);
                    return totalChapeSurface >= minS && totalChapeSurface < maxS;
                });
                if (!match) {
                    match = sorted.find(thresh => {
                        const minS = parseFloat(thresh.min_sqm || 0);
                        const maxS = parseFloat(thresh.max_sqm || 999999);
                        return totalChapeSurface >= minS && totalChapeSurface <= maxS;
                    });
                }
                if (!match) {
                    const floored = Math.floor(totalChapeSurface);
                    match = sorted.find(thresh => {
                        const minS = parseFloat(thresh.min_sqm || 0);
                        const maxS = parseFloat(thresh.max_sqm || 999999);
                        return floored >= minS && floored <= maxS;
                    });
                }
                if (match) {
                    const charge = parseFloat(match.extra_charge || 0);
                    if (charge > 0) {
                        const rangeLabel = `${match.min_sqm ?? 0}–${match.max_sqm} m²`;
                        chapeItems.push({ id: `threshold_${match.min_sqm || 0}`, type: 'chape', desc: `Forfait (${rangeLabel})`, qty: 1, unit: 'Forfait', price: charge });
                    }
                }
            }
        }
    }

    // ── Transport ──
    const distKm = parseFloat((wo.prices || {}).distance_km || 0);
    let truckCost = parseFloat((wo.prices || {}).truck_cost || 0);
    
    if (truckCost <= 0 && distKm > 0 && totalChapeSurface > 0) {
        const truckFlat = getVal(ps, 'truck_extra_price_flat', 0);
        const distThreshold = getVal(ps, 'truck_distance_threshold_km', 50);
        const surfThreshold = getVal(ps, 'truck_surface_threshold_free_sqm', 500);
        if (truckFlat > 0 && distKm > distThreshold && totalChapeSurface <= surfThreshold) truckCost = truckFlat;
    }
    const transportItems = [];
    if (truckCost > 0) {
        transportItems.push({ id: 'transport', type: 'transport', desc: `Transport${distKm > 0 ? ` (${Math.round(distKm)} km)` : ''}`, qty: 1, unit: 'Forfait', price: truckCost });
    }

    // PUR discount + historical minimum execution price (ONLY for legacy pre-2026 PUR snapshots; 2026 matrix has Forfait <50 m² built in)
    const purGrossBeforeMin = isolationItems.filter(i => i.type === 'pur').reduce((s, i) => s + i.qty * i.price, 0);
    const woDisc = wo.prices || {};
    const purDiscountPct = parseFloat(woDisc.pur_discount_pct !== undefined && woDisc.pur_discount_pct !== null ? woDisc.pur_discount_pct : getVal(ps, 'pur_discount_pct', 0));
    const purDiscount = purGrossBeforeMin * (purDiscountPct / 100);
    if (isLegacyPur) {
        const purMinPrice = getVal(ps, 'pur_minimum_execution_price', 1375);
        const purNetBeforeMin = purGrossBeforeMin - purDiscount;
        if (purGrossBeforeMin > 0 && purNetBeforeMin < purMinPrice) {
            isolationItems.push({ id: 'pur_min_adj', type: 'pur', desc: `Ajustement minimum PUR`, qty: 1, unit: 'forfait', price: purMinPrice - purNetBeforeMin });
        }
    }

    // ── Facturare Minimă (Preferențiali) ──
    const minThreshold = getVal(ps, 'min_invoice_threshold_sqm', 0);
    const currentChapeSum = chapeItems.reduce((s, i) => s + i.qty * i.price, 0);
    const currentIsoSum = isolationItems.reduce((s, i) => s + i.qty * i.price, 0);
    const currentTransportSum = transportItems.reduce((s, i) => s + i.qty * i.price, 0);
    const subtotalBeforeMin = currentChapeSum + currentIsoSum + currentTransportSum;
    
    if (minThreshold > 0 && totalChapeSurface > 0) {
        const fixedUnder = getVal(ps, 'min_invoice_fixed_price_under', 0);
        const minOver = getVal(ps, 'min_invoice_min_price_over', 0);
        if (totalChapeSurface <= minThreshold && fixedUnder > 0 && subtotalBeforeMin !== fixedUnder) {
            chapeItems.push({ id: 'min_invoice_adj', type: 'chape', desc: 'Ajustement prix minimum chantier', qty: 1, unit: 'Forfait', price: fixedUnder - subtotalBeforeMin });
        } else if (totalChapeSurface > minThreshold && minOver > 0 && subtotalBeforeMin < minOver) {
            chapeItems.push({ id: 'min_invoice_adj', type: 'chape', desc: 'Ajustement prix minimum chantier', qty: 1, unit: 'Forfait', price: minOver - subtotalBeforeMin });
        }
    }

    // ── Subtotaluri pe categorii ──
    const chapeSubtotal = chapeItems.reduce((s, i) => s + (i.qty * i.price), 0);
    const isolationSubtotal = isolationItems.reduce((s, i) => s + (i.qty * i.price), 0);

    const hasChape = chapeItems.length > 0;
    const hasIsolation = isolationItems.length > 0;
    const shouldShowChapeSubtotal = hasChape && (hasIsolation || chapeCount > 1);
    const shouldShowIsolationSubtotal = hasIsolation && (hasChape || (purCount + epsCount > 1));

    // ── Discounts ──
    const chapeGross = chapeSubtotal + (truckCost > 0 ? truckCost : 0);
    const purGross = isolationItems.filter(i => i.type === 'pur').reduce((s, i) => s + i.qty * i.price, 0);
    const epsGross = isolationItems.filter(i => i.type === 'eps').reduce((s, i) => s + i.qty * i.price, 0);
    
    const globalDiscountPct = parseFloat(woDisc.discount_pct !== undefined && woDisc.discount_pct !== null ? woDisc.discount_pct : getVal(ps, 'discount_pct', 0));
    const epsDiscountPct = parseFloat(woDisc.eps_discount_pct !== undefined && woDisc.eps_discount_pct !== null ? woDisc.eps_discount_pct : getVal(ps, 'eps_discount_pct', 0));

    const chapeDiscount = chapeGross * (globalDiscountPct / 100);
    const epsDiscount = epsGross * (epsDiscountPct / 100);
    
    const discountItems = [];
    if (globalDiscountPct > 0 && chapeDiscount > 0) discountItems.push({ id: 'discount_chape', type: 'discount', desc: `Remise Chape (${globalDiscountPct}%)`, qty: 1, unit: 'forfait', price: -chapeDiscount });
    if (purDiscountPct > 0 && purDiscount > 0) discountItems.push({ id: 'discount_pur', type: 'discount', desc: `Remise PUR (${purDiscountPct}%)`, qty: 1, unit: 'forfait', price: -purDiscount });
    if (epsDiscountPct > 0 && epsDiscount > 0) discountItems.push({ id: 'discount_eps', type: 'discount', desc: `Remise EPS (${epsDiscountPct}%)`, qty: 1, unit: 'forfait', price: -epsDiscount });

    // ── Asamblare Items Finale ──
    const items = [
        ...(shouldShowChapeSubtotal ? [{ id: 'header_chape', isHeader: true, category: 'chape', headerLabel: 'Chape' }] : []),
        ...chapeItems,
        ...(shouldShowChapeSubtotal ? [{ id: 'subtotal_chape', isSubtotal: true, category: 'chape', subtotalLabel: 'Sous-total Chape', subtotalAmount: chapeSubtotal, qty: 0, price: 0 }] : []),
        ...(shouldShowIsolationSubtotal ? [{ id: 'header_isolation', isHeader: true, category: 'isolation', headerLabel: 'Isolation' }] : []),
        ...isolationItems,
        ...(shouldShowIsolationSubtotal ? [{ id: 'subtotal_isolation', isSubtotal: true, category: 'isolation', subtotalLabel: 'Sous-total Isolation', subtotalAmount: isolationSubtotal, qty: 0, price: 0 }] : []),
        ...otherItems,
        ...transportItems,
        ...discountItems
    ];

    // ── NET ──
    const net = items.reduce((s, i) => (i.isHeader || i.isSubtotal) ? s : s + i.qty * i.price, 0);
    
    // ── TVA ──
    const clientType = wo.client_type || 'fizica';
    const workType = wo.work_type || 'new';
    let vatRate = 21;
    
    if ((wo.prices || {}).vat_type !== undefined) {
        vatRate = parseFloat(wo.prices.vat_type);
    } else if (clientType === 'juridica') {
        vatRate = getVal(ps, 'vat_legal_entity', 0);
    } else {
        vatRate = workType === 'repair' ? getVal(ps, 'vat_physical_repair', 6) : getVal(ps, 'vat_physical_new', 21);
    }
    
    const useVat = (wo.prices || {}).useVat !== false;
    const effectiveVatRate = useVat ? vatRate : 0;
    const vatAmount = net * (effectiveVatRate / 100);
    
    return {
        items,
        net,
        vatRate: effectiveVatRate,
        vatAmount,
        totalGross: net + vatAmount,
        breakdown: { chapeGross, purGross, epsGross, globalDiscountPct, chapeDiscount, purDiscountPct, purDiscount, epsDiscountPct, epsDiscount, truckCost, distKm, totalChapeSurface }
    };
};

/**
 * Helper: extrage preț cu fallback.
 * Acceptă 0 ca valoare validă (clienți preferențiali).
 */
export const getPrice = (woPrice, etalonPrice, defaultPrice) => {
    if (woPrice !== undefined && woPrice !== null && woPrice !== '') return parseFloat(woPrice);
    if (etalonPrice !== undefined && etalonPrice !== null && etalonPrice !== '') return parseFloat(etalonPrice);
    return defaultPrice;
};
