import { useState, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
    FlaskConical, CheckCircle2, AlertTriangle, RefreshCw, ChevronDown, ChevronUp,
    Search, X, Copy, Check, SlidersHorizontal, Eye
} from 'lucide-react'
import api from '../../lib/api'
import { buildQuoteItems } from '../../utils/pricingEngine'
import { useUIStore } from '../../store/uiStore'

const fmtEur = (val) => {
    const n = Number(val || 0)
    return `${n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
}

const CATEGORY_META = {
    all: { label: 'Tous', color: 'slate' },
    chape: { label: 'Chape', color: 'sky' },
    pur: { label: 'Isolation PUR 2026', color: 'violet' },
    eps: { label: 'Isolation EPS', color: 'amber' },
    mix: { label: 'Mixte', color: 'indigo' },
    transport: { label: 'Transport', color: 'cyan' },
    preferential: { label: 'Préférentiels', color: 'emerald' },
    diffs: { label: 'Écarts uniquement', color: 'rose' },
}

export default function PricingTestSuite50() {
    const { t } = useTranslation()
    const showToast = useUIStore(state => state.showToast)
    const [loading, setLoading] = useState(true)
    const [payload, setPayload] = useState(null)
    const [category, setCategory] = useState('all')
    const [search, setSearch] = useState('')
    const [expandedIds, setExpandedIds] = useState(() => new Set([1, 19, 46]))
    const [showTariffs, setShowTariffs] = useState(false)
    const [copiedLink, setCopiedLink] = useState(false)

    const fetchSimulations = async () => {
        setLoading(true)
        try {
            const res = await api.get('/admin/pricing-settings/simulate-50')
            setPayload(res.data)
        } catch (err) {
            console.error('Failed to load 50 quote simulations:', err)
            showToast(t('pricing_test.load_error', 'Impossible de charger la simulation des 50 devis.'), 'error')
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        fetchSimulations()
    }, [])

    // Run Frontend pricingEngine.js (buildQuoteItems) live on every scenario and compare vs Backend
    const evaluated = useMemo(() => {
        if (!payload?.scenarios) return []
        const profiles = payload.profiles || {}
        return payload.scenarios.map(sc => {
            const ps = profiles[sc.pricing_profile] || profiles.global || {}
            const fe = buildQuoteItems(sc.mock_wo, ps)
            const feNet = Math.round((Number(fe?.net || 0) + Number.EPSILON) * 100) / 100
            const feVatRate = Number(fe?.vatRate ?? 0)
            const feVatAmt = Math.round((Number(fe?.vatAmount || 0) + Number.EPSILON) * 100) / 100
            const feGross = Math.round((Number(fe?.totalGross || 0) + Number.EPSILON) * 100) / 100

            const beNet = Math.round((Number(sc.backend?.total_net || 0) + Number.EPSILON) * 100) / 100
            const beVatRate = Number(sc.backend?.vat_rate ?? 0)
            const beGross = Math.round((Number(sc.backend?.total_gross || 0) + Number.EPSILON) * 100) / 100

            const diffNet = Math.round((feNet - beNet) * 100) / 100
            const diffGross = Math.round((feGross - beGross) * 100) / 100
            const isMatch = Math.abs(diffNet) <= 0.02 && Math.abs(diffGross) <= 0.02 && Math.abs(feVatRate - beVatRate) <= 0.01

            return {
                ...sc,
                frontend: {
                    total_net: feNet,
                    vat_rate: feVatRate,
                    vat_amount: feVatAmt,
                    total_gross: feGross,
                    items: fe?.items || [],
                },
                diffNet,
                diffGross,
                isMatch,
            }
        })
    }, [payload])

    const stats = useMemo(() => {
        const total = evaluated.length
        const matched = evaluated.filter(e => e.isMatch).length
        const diffs = total - matched
        const byCat = {}
        evaluated.forEach(e => {
            byCat[e.category] = (byCat[e.category] || 0) + 1
        })
        return { total, matched, diffs, byCat }
    }, [evaluated])

    const filtered = useMemo(() => {
        return evaluated.filter(sc => {
            if (category === 'diffs' && sc.isMatch) return false
            if (category !== 'all' && category !== 'diffs' && sc.category !== category) return false
            const q = search.trim().toLowerCase()
            if (!q) return true
            return (
                String(sc.id).includes(q) ||
                (sc.title || '').toLowerCase().includes(q) ||
                (sc.note || '').toLowerCase().includes(q) ||
                (sc.profile_label || '').toLowerCase().includes(q)
            )
        })
    }, [evaluated, category, search])

    const toggleExpand = (id) => {
        setExpandedIds(prev => {
            const next = new Set(prev)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
        })
    }

    const expandAllVisible = () => {
        const allExpanded = filtered.length > 0 && filtered.every(sc => expandedIds.has(sc.id))
        if (allExpanded) {
            setExpandedIds(new Set())
        } else {
            setExpandedIds(new Set(filtered.map(sc => sc.id)))
        }
    }

    const handleCopyLink = async () => {
        try {
            await navigator.clipboard.writeText(window.location.href)
            setCopiedLink(true)
            showToast(t('pricing_test.link_copied', 'Lien de la page de test copié !'), 'success')
            setTimeout(() => setCopiedLink(false), 2000)
        } catch {
            showToast(window.location.href, 'info')
        }
    }

    const globalPs = payload?.profiles?.global

    return (
        <div className="space-y-4 w-full pb-10">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-2.5 flex-wrap">
                        <span className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
                            <FlaskConical className="w-5 h-5" />
                        </span>
                        <h1 className="text-[24px] font-black text-slate-900 dark:text-white tracking-tight">
                            {t('pricing_test.title', 'Test Calcul — {{count}} Devis Simulés', { count: stats.total || 100 })}
                        </h1>
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25">
                            {t('pricing_test.badge_temp', 'Page temporaire · 0 écriture DB')}
                        </span>
                    </div>
                    <p className="text-[13.5px] font-medium text-slate-500 mt-1">
                        {t('pricing_test.subtitle', 'Comparaison en temps réel Backend (Python) vs Frontend (UI / PDF) sur vos tarifs actifs. Aucun devis réel n\'est créé.')}
                    </p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                    <button
                        type="button"
                        onClick={handleCopyLink}
                        className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                        {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {t('pricing_test.copy_link', 'Copier le lien')}
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowTariffs(v => !v)}
                        className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        {showTariffs ? t('pricing_test.hide_tariffs', 'Masquer tarifs actifs') : t('pricing_test.show_tariffs', 'Voir tarifs actifs')}
                    </button>
                    <button
                        type="button"
                        onClick={fetchSimulations}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 px-4 h-9 rounded-full bg-[color:var(--tenant-bg)] hover:opacity-95 text-white text-xs font-extrabold cursor-pointer whitespace-nowrap"
                    >
                        <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                        {t('common.refresh', 'Actualiser')}
                    </button>
                </div>
            </div>

            {/* KPI Summary Bar */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-4">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                        {t('pricing_test.kpi_total', 'Scénarios simulés')}
                    </div>
                    <div className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
                        {stats.total}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                        {t('pricing_test.kpi_zero_db', '0 ligne ajoutée en base')}
                    </div>
                </div>

                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-emerald-200/90 dark:border-emerald-800/60 p-4">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                        {t('pricing_test.kpi_match', 'Parité Backend = UI/PDF')}
                    </div>
                    <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums flex items-center gap-2">
                        <CheckCircle2 className="w-5 h-5" />
                        {stats.matched} / {stats.total}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                        {t('pricing_test.kpi_match_hint', 'Écart ≤ 0,02 €')}
                    </div>
                </div>

                <button
                    type="button"
                    onClick={() => setCategory(stats.diffs > 0 ? 'diffs' : 'all')}
                    className={`text-left rounded-2xl border p-4 transition-all cursor-pointer ${
                        stats.diffs > 0
                            ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-700'
                            : 'bg-white dark:bg-slate-900 border-slate-200/90 dark:border-slate-800'
                    }`}
                >
                    <div className={`text-[11px] font-bold uppercase tracking-wide ${stats.diffs > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500'}`}>
                        {t('pricing_test.kpi_diffs', 'Écarts détectés')}
                    </div>
                    <div className={`text-2xl font-black mt-1 tabular-nums flex items-center gap-2 ${stats.diffs > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                        {stats.diffs > 0 ? <AlertTriangle className="w-5 h-5" /> : <CheckCircle2 className="w-5 h-5" />}
                        {stats.diffs}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                        {stats.diffs > 0
                            ? t('pricing_test.kpi_click_diffs', 'Cliquez pour filtrer les écarts')
                            : t('pricing_test.kpi_perfect', '100% cohérent sur tous les seuils')}
                    </div>
                </button>

                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-4">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                        {t('pricing_test.kpi_profiles', 'Profils testés')}
                    </div>
                    <div className="text-sm font-extrabold text-slate-900 dark:text-white mt-1.5 leading-snug">
                        {Object.values(payload?.profile_names || {}).join(' · ') || '—'}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                        {t('pricing_test.kpi_live_rates', 'Tarifs lus en direct de la DB')}
                    </div>
                </div>
            </div>

            {/* Collapsible Live Tariffs Reference Card */}
            {showTariffs && globalPs && (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-4 space-y-3 text-xs">
                    <div className="font-extrabold text-sm text-slate-900 dark:text-white">
                        {t('pricing_test.active_reference', 'Référentiel Tarifs Standard (Global) utilisé pour les calculs :')}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-1">
                            <div className="font-bold text-slate-700 dark:text-slate-200">Chape</div>
                            <div>Base : <b>{fmtEur(globalPs.base_price_sqm)}/m²</b> (≤{globalPs.base_large_threshold_sqm} m²) · <b>{fmtEur(globalPs.base_price_sqm_large)}/m²</b> (&gt;{globalPs.base_large_threshold_sqm} m²)</div>
                            <div>Extra cm (&gt;{globalPs.standard_thickness_cm} cm) : <b>{fmtEur(globalPs.extra_thickness_price_per_cm)}</b> / <b>{fmtEur(globalPs.extra_thickness_price_per_cm_large)}</b></div>
                            <div>Folie : <b>{fmtEur(globalPs.plastic_foil_price_sqm)}</b> · Treillis : <b>{fmtEur(globalPs.metal_mesh_price_sqm)}</b> · Fibre : <b>{fmtEur(globalPs.fiber_price_sqm)} / {fmtEur(globalPs.fiber_price_sqm_large)}</b></div>
                        </div>
                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-1">
                            <div className="font-bold text-slate-700 dark:text-slate-200">Forfaits Petite Surface & Transport</div>
                            {(globalPs.surface_thresholds || []).map((st, idx) => (
                                <div key={idx}>
                                    {st.min_sqm}–{st.max_sqm >= 10000 ? '∞' : st.max_sqm} m² : <b>+{fmtEur(st.extra_charge)}</b>
                                </div>
                            ))}
                            <div className="pt-1 border-t border-slate-200 dark:border-slate-700">
                                Transport : <b>+{fmtEur(globalPs.truck_extra_price_flat)}</b> si &gt;{globalPs.truck_distance_threshold_km} km (gratuit &gt;{globalPs.truck_surface_threshold_free_sqm} m²)
                            </div>
                        </div>
                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-1">
                            <div className="font-bold text-slate-700 dark:text-slate-200">Isolation PUR 2026 & EPS</div>
                            <div>PUR Forfait &lt;50 m² : <b>1 495,00 €</b> (3–10 cm) → <b>1 945,00 €</b> (15 cm)</div>
                            <div>Options PUR : Rabotage <b>{fmtEur(globalPs.pur_opt_poncage)}</b> · Nettoyage <b>{fmtEur(globalPs.pur_opt_aspiration)}</b> · Laser <b>{fmtEur(globalPs.pur_opt_niveller)}</b> · Protection <b>{fmtEur(globalPs.pur_opt_protection)}</b></div>
                            <div>EPS : ≤10 m³ <b>1 495,00 €</b> · 10–20 m³ <b>155 €/m³</b> · 20–40 m³ <b>150 €/m³</b> · &gt;40 m³ <b>145 €/m³</b></div>
                        </div>
                    </div>
                </div>
            )}

            {/* Filters & Search Toolbar */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 flex-wrap">
                    {Object.entries(CATEGORY_META).map(([key, meta]) => {
                        const count = key === 'all'
                            ? stats.total
                            : key === 'diffs'
                                ? stats.diffs
                                : (stats.byCat[key] || 0)
                        const active = category === key
                        return (
                            <button
                                key={key}
                                type="button"
                                onClick={() => setCategory(key)}
                                className={`px-3 py-1.5 rounded-full text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap ${
                                    active
                                        ? 'bg-[color:var(--tenant-bg)] text-white shadow-2xs'
                                        : key === 'diffs' && count > 0
                                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-700'
                                }`}
                            >
                                {key === 'all' ? `${t('common.all', 'Tous')} (${count})` : `${meta.label} (${count})`}
                            </button>
                        )
                    })}
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                    <div className="relative flex-1 sm:w-64">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                            type="text"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder={t('pricing_test.search', 'Rechercher (ex: PUR, 250, Isoflex)...')}
                            className="w-full h-9 pl-9 pr-8 rounded-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white focus:border-[color:var(--tenant-bg)] outline-none"
                        />
                        {search && (
                            <button
                                type="button"
                                onClick={() => setSearch('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                            >
                                <X className="w-3.5 h-3.5" />
                            </button>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={expandAllVisible}
                        className="inline-flex items-center gap-1.5 px-3 h-9 rounded-full border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                        <Eye className="w-3.5 h-3.5" />
                        {filtered.length > 0 && filtered.every(sc => expandedIds.has(sc.id))
                            ? t('pricing_test.collapse_all', 'Tout réduire')
                            : t('pricing_test.expand_all', 'Tout détailler')}
                    </button>
                </div>
            </div>

            {/* 50 Scenarios List */}
            {loading ? (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 py-16 text-center text-sm text-slate-400">
                    {t('common.loading', 'Calcul des 50 scénarios en cours...')}
                </div>
            ) : (
                <div className="space-y-2.5">
                    {filtered.map(sc => {
                        const isExpanded = expandedIds.has(sc.id)
                        return (
                            <div
                                key={sc.id}
                                className={`bg-white dark:bg-slate-900 rounded-2xl border overflow-hidden transition-shadow ${
                                    sc.isMatch
                                        ? 'border-slate-200/90 dark:border-slate-800'
                                        : 'border-rose-400 dark:border-rose-600 ring-1 ring-rose-500/20'
                                }`}
                            >
                                {/* Clickable Row Header */}
                                <button
                                    type="button"
                                    onClick={() => toggleExpand(sc.id)}
                                    className="w-full px-4 py-3 text-left flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                                >
                                    <div className="flex items-start gap-3 min-w-0 flex-1">
                                        <span className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-black flex items-center justify-center shrink-0 tabular-nums">
                                            #{String(sc.id).padStart(2, '0')}
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="font-bold text-[14px] text-slate-900 dark:text-white">
                                                    {sc.title}
                                                </span>
                                                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase">
                                                    {CATEGORY_META[sc.category]?.label || sc.category}
                                                </span>
                                                {sc.pricing_profile !== 'global' && (
                                                    <span className="px-2 py-0.5 rounded-full text-[10.5px] font-extrabold bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">
                                                        {sc.profile_label}
                                                    </span>
                                                )}
                                                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-sky-500/10 text-sky-700 dark:text-sky-300 tabular-nums">
                                                    TVA {sc.backend.vat_rate}%
                                                </span>
                                                {(() => {
                                                    const chapeM3 = (sc.surfaces || []).reduce((acc, s) => acc + ((Number(s.surface || 0) * Number(s.thickness || 0)) / 100), 0)
                                                    const isoM3 = (sc.isolations || []).reduce((acc, i) => acc + ((Number(i.surface || 0) * Number(i.thickness || 0)) / 100), 0)
                                                    const totalM3 = chapeM3 + isoM3
                                                    if (totalM3 <= 0) return null
                                                    return (
                                                        <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 tabular-nums whitespace-nowrap">
                                                            {totalM3.toFixed(2)} m³
                                                        </span>
                                                    )
                                                })()}
                                            </div>
                                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                                {sc.note}
                                            </p>
                                        </div>
                                    </div>

                                    {/* Right Price Comparison Cells */}
                                    <div className="flex items-center gap-3 sm:gap-4 shrink-0 pl-11 lg:pl-0 flex-wrap sm:flex-nowrap">
                                        <div className="text-right">
                                            <div className="text-[10px] font-bold uppercase text-slate-400">Backend HTVA</div>
                                            <div className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                {fmtEur(sc.backend.total_net)}
                                            </div>
                                        </div>
                                        <div className="text-right">
                                            <div className="text-[10px] font-bold uppercase text-slate-400">UI / PDF HTVA</div>
                                            <div className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                {fmtEur(sc.frontend.total_net)}
                                            </div>
                                        </div>
                                        <div className="text-right">
                                            <div className="text-[10px] font-bold uppercase text-slate-400">Total TTC</div>
                                            <div className="text-sm font-black text-[color:var(--tenant-bg)] tabular-nums whitespace-nowrap">
                                                {fmtEur(sc.frontend.total_gross)}
                                            </div>
                                        </div>
                                        <div className="min-w-[92px] flex justify-end">
                                            {sc.isMatch ? (
                                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-extrabold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300 tabular-nums whitespace-nowrap">
                                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                                    0,00 €
                                                </span>
                                            ) : (
                                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-extrabold bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300 tabular-nums whitespace-nowrap">
                                                    <AlertTriangle className="w-3.5 h-3.5" />
                                                    {sc.diffNet > 0 ? '+' : ''}{fmtEur(sc.diffNet)}
                                                </span>
                                            )}
                                        </div>
                                        <span className="text-slate-400">
                                            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                                        </span>
                                    </div>
                                </button>

                                {/* Line-by-line Detailed Breakdown */}
                                {isExpanded && (
                                    <div className="px-4 pb-4 pt-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 grid grid-cols-1 xl:grid-cols-2 gap-4">
                                        {/* Backend breakdown */}
                                        <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                                            <div className="px-3.5 py-2 bg-slate-100/80 dark:bg-slate-800/70 border-b border-slate-200/70 dark:border-slate-700 flex items-center justify-between">
                                                <span className="text-xs font-extrabold text-slate-700 dark:text-slate-200 uppercase">
                                                    {t('pricing_test.be_breakdown', 'Détail Backend (Python)')}
                                                </span>
                                                <span className="text-xs font-black text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                    HTVA : {fmtEur(sc.backend.total_net)}
                                                </span>
                                            </div>
                                            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                                                {(sc.backend.items || []).map((it, idx) => (
                                                    <div key={idx} className="px-3.5 py-2 grid grid-cols-12 gap-2 items-center">
                                                        <div className="col-span-6 font-medium text-slate-800 dark:text-slate-200 truncate" title={it.label}>
                                                            {it.label}
                                                        </div>
                                                        <div className="col-span-2 text-right text-slate-500 tabular-nums whitespace-nowrap">
                                                            {Number(it.quantity).toLocaleString('fr-BE')} {it.unit}
                                                        </div>
                                                        <div className="col-span-2 text-right text-slate-500 tabular-nums whitespace-nowrap">
                                                            {fmtEur(it.price)}
                                                        </div>
                                                        <div className="col-span-2 text-right font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                            {fmtEur(it.total)}
                                                        </div>
                                                    </div>
                                                ))}
                                                {Math.abs(sc.backend.min_invoice_adj || 0) > 0.001 && (
                                                    <div className="px-3.5 py-2 grid grid-cols-12 gap-2 items-center bg-amber-50/60 dark:bg-amber-950/20">
                                                        <div className="col-span-10 font-semibold text-amber-800 dark:text-amber-300">
                                                            Ajustement facturation minimale (Forfait client)
                                                        </div>
                                                        <div className="col-span-2 text-right font-bold text-amber-800 dark:text-amber-300 tabular-nums whitespace-nowrap">
                                                            {sc.backend.min_invoice_adj > 0 ? '+' : ''}{fmtEur(sc.backend.min_invoice_adj)}
                                                        </div>
                                                    </div>
                                                )}
                                                <div className="px-3.5 py-2 bg-slate-900 text-white flex items-center justify-between font-bold">
                                                    <span>TVA {sc.backend.vat_rate}% ({fmtEur(sc.backend.vat_amount)})</span>
                                                    <span className="tabular-nums whitespace-nowrap">TTC : {fmtEur(sc.backend.total_gross)}</span>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Frontend breakdown (identical to Devis PDF) */}
                                        <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                                            <div className="px-3.5 py-2 bg-slate-100/80 dark:bg-slate-800/70 border-b border-slate-200/70 dark:border-slate-700 flex items-center justify-between">
                                                <span className="text-xs font-extrabold text-slate-700 dark:text-slate-200 uppercase">
                                                    {t('pricing_test.fe_breakdown', 'Détail Frontend (UI / Devis PDF)')}
                                                </span>
                                                <span className="text-xs font-black text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                    HTVA : {fmtEur(sc.frontend.total_net)}
                                                </span>
                                            </div>
                                            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                                                {(sc.frontend.items || []).map((it, idx) => (
                                                    <div key={idx} className="px-3.5 py-2 grid grid-cols-12 gap-2 items-center">
                                                        <div className="col-span-6 font-medium text-slate-800 dark:text-slate-200 truncate" title={it.desc || it.label}>
                                                            {it.desc || it.label}
                                                        </div>
                                                        <div className="col-span-2 text-right text-slate-500 tabular-nums whitespace-nowrap">
                                                            {Number(it.qty ?? it.quantity ?? 1).toLocaleString('fr-BE')} {it.unit || ''}
                                                        </div>
                                                        <div className="col-span-2 text-right text-slate-500 tabular-nums whitespace-nowrap">
                                                            {fmtEur(it.price ?? it.unitPrice ?? 0)}
                                                        </div>
                                                        <div className="col-span-2 text-right font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                            {fmtEur(it.total ?? ((it.qty ?? 1) * (it.price ?? 0)))}
                                                        </div>
                                                    </div>
                                                ))}
                                                <div className="px-3.5 py-2 bg-slate-900 text-white flex items-center justify-between font-bold">
                                                    <span>TVA {sc.frontend.vat_rate}% ({fmtEur(sc.frontend.vat_amount)})</span>
                                                    <span className="tabular-nums whitespace-nowrap">TTC : {fmtEur(sc.frontend.total_gross)}</span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )
                    })}
                </div>
            )}
        </div>
    )
}
