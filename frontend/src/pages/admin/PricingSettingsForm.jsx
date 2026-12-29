import React, { useState, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Settings, Plus, Trash2, Layers, Truck, Calculator, RotateCcw, SlidersHorizontal, CheckCircle2 } from 'lucide-react'
import {
    DEFAULT_PUR_PRICE_MATRIX_2026,
    DEFAULT_PUR_OPTIONS_2026,
    normalizePurMatrix,
    applyBulkPurDelta,
} from '../../utils/purPricing'

function PriceRow({ label, sublabel, value, onChange, unit = '€/m²', isMandatory = undefined, onMandatoryChange = null, formatDecimals = null }) {
    const { t } = useTranslation();
    const [focused, setFocused] = useState(false);
    const [rawDraft, setRawDraft] = useState('');
    const displayValue = (formatDecimals !== null && !focused && value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value)))
        ? Number(value).toFixed(formatDecimals)
        : (focused && formatDecimals !== null ? rawDraft : (value ?? ''));
    return (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 py-2 border-b border-slate-100 dark:border-slate-800 last:border-0">
            <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-2">
                <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-300 leading-tight">{label}</span>
                {sublabel && <span className="text-[11px] text-slate-400 shrink-0">{sublabel}</span>}
            </div>
            <div className="flex items-center gap-3 shrink-0">
                {isMandatory !== undefined && onMandatoryChange !== null && (
                    <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={isMandatory} onChange={e => onMandatoryChange(e.target.checked)} className="rounded border-slate-300 text-blue-500 focus:ring-blue-500 bg-slate-50 dark:bg-slate-800 dark:border-slate-700" />
                        <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">{t("pricing_settings.mandatory", "Obligatoire")}</span>
                    </label>
                )}
                <div className="flex items-center gap-1">
                    <input
                        type={formatDecimals !== null ? 'text' : 'number'}
                        inputMode="decimal"
                        step={formatDecimals !== null ? undefined : 'any'}
                        value={displayValue}
                        onFocus={() => {
                            if (formatDecimals !== null) {
                                setFocused(true);
                                setRawDraft(value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value).toFixed(formatDecimals) : '');
                            }
                        }}
                        onBlur={() => {
                            if (formatDecimals !== null) {
                                setFocused(false);
                                const parsed = parseFloat(String(rawDraft).replace(',', '.'));
                                if (Number.isFinite(parsed)) onChange(Math.round(Math.max(0, parsed) * 100) / 100);
                            }
                        }}
                        onChange={e => {
                            if (formatDecimals !== null) {
                                const cleaned = e.target.value.replace(/[^0-9.,]/g, '');
                                setRawDraft(cleaned);
                                const parsed = parseFloat(cleaned.replace(',', '.'));
                                if (Number.isFinite(parsed)) onChange(Math.max(0, parsed));
                            } else {
                                onChange(e.target.value);
                            }
                        }}
                        className="w-24 px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:ring-2 focus:ring-blue-500 font-bold text-right tabular-nums text-slate-900 dark:text-white text-sm"
                    />
                    <span className="text-[11px] text-slate-400 w-9 shrink-0">{unit}</span>
                </div>
            </div>
        </div>
    )
}

function SectionHeader({ label }) {
    return (
        <div className="flex items-center gap-2 mt-4 mb-1">
            <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">{label}</span>
            <div className="flex-1 h-px bg-slate-100 dark:bg-slate-800" />
        </div>
    )
}

export default function PricingSettingsForm({
    settings,
    onSettingChange,
    onAddThreshold,
    onRemoveThreshold,
    onUpdateThreshold,
    isCustomClient = false
}) {
    const { t } = useTranslation()
    const [activeTab, setActiveTab] = useState('sapa')
    const [bulkSqmDelta, setBulkSqmDelta] = useState('')
    const [bulkForfaitDelta, setBulkForfaitDelta] = useState('')
    const [bulkFeedback, setBulkFeedback] = useState('')
    const [editingPurCell, setEditingPurCell] = useState(null)

    const purMatrix = useMemo(
        () => normalizePurMatrix(settings.pur_price_matrix),
        [settings.pur_price_matrix]
    )

    const updatePurCell = (cm, col, rawVal) => {
        const parsed = rawVal === '' ? 0 : parseFloat(String(rawVal).replace(',', '.'))
        const safeVal = Number.isFinite(parsed) ? Math.round(Math.max(0, parsed) * 100) / 100 : 0
        const next = purMatrix.map(row => row.cm === cm ? { ...row, [col]: safeVal } : row)
        onSettingChange('pur_price_matrix', next)
    }

    const handleBulkSqmApply = (deltaOverride = null) => {
        const raw = deltaOverride !== null ? deltaOverride : bulkSqmDelta
        const delta = parseFloat(String(raw).replace(',', '.'))
        if (!Number.isFinite(delta) || delta === 0) return
        const next = applyBulkPurDelta(purMatrix, delta, 0)
        onSettingChange('pur_price_matrix', next)
        const sign = delta > 0 ? '+' : ''
        setBulkFeedback(`${sign}${delta.toFixed(2)} €/m²`)
        if (deltaOverride === null) setBulkSqmDelta('')
    }

    const handleBulkForfaitApply = (deltaOverride = null) => {
        const raw = deltaOverride !== null ? deltaOverride : bulkForfaitDelta
        const delta = parseFloat(String(raw).replace(',', '.'))
        if (!Number.isFinite(delta) || delta === 0) return
        const next = applyBulkPurDelta(purMatrix, 0, delta)
        onSettingChange('pur_price_matrix', next)
        const sign = delta > 0 ? '+' : ''
        setBulkFeedback(`${sign}${delta.toFixed(0)} € (${t('pricing_settings.pur_col_forfait', 'Forfait <50 m²')})`)
        if (deltaOverride === null) setBulkForfaitDelta('')
    }

    const handleResetPur2026 = () => {
        onSettingChange('pur_price_matrix', DEFAULT_PUR_PRICE_MATRIX_2026.map(r => ({ ...r })))
        onSettingChange('pur_opt_poncage', DEFAULT_PUR_OPTIONS_2026.pur_opt_poncage)
        onSettingChange('pur_opt_aspiration', DEFAULT_PUR_OPTIONS_2026.pur_opt_aspiration)
        onSettingChange('pur_opt_niveller', DEFAULT_PUR_OPTIONS_2026.pur_opt_niveller)
        onSettingChange('pur_opt_protection', DEFAULT_PUR_OPTIONS_2026.pur_opt_protection)
        setBulkFeedback(t('pricing_settings.pur_reset_done', 'Tarif 2026 restauré'))
    }

    const updateEpsRow = (idx, field, val) => {
        const arr = [...(settings.eps_volume_thresholds || [])]
        arr[idx] = { ...arr[idx], [field]: val === '' ? null : parseFloat(val) }
        onSettingChange('eps_volume_thresholds', arr)
    }
    const addEpsRow = () => {
        const arr = [...(settings.eps_volume_thresholds || [])]
        arr.push({ max_m3: 0, price_flat: null, price_per_m3: 0 })
        onSettingChange('eps_volume_thresholds', arr)
    }
    const removeEpsRow = (idx) => {
        const arr = [...(settings.eps_volume_thresholds || [])]
        arr.splice(idx, 1)
        onSettingChange('eps_volume_thresholds', arr)
    }

    return (
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden">
            {/* Tabs Header */}
            <div className="flex flex-wrap border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                <button
                    onClick={() => setActiveTab('sapa')}
                    className={`flex items-center gap-2 px-4 py-3 text-sm font-bold transition-colors ${activeTab === 'sapa' ? 'text-blue-600 border-b-2 border-blue-600 bg-white dark:bg-slate-900' : 'text-slate-500 hover:text-slate-700'}`}
                >
                    <Layers className="w-4 h-4" />
                    {t('pricing_settings.tab_chape', 'Chape')}
                </button>
                <button
                    onClick={() => setActiveTab('pur')}
                    className={`flex items-center gap-2 px-4 py-3 text-sm font-bold transition-colors ${activeTab === 'pur' ? 'text-amber-600 border-b-2 border-amber-600 bg-white dark:bg-slate-900' : 'text-slate-500 hover:text-slate-700'}`}
                >
                    <Settings className="w-4 h-4" />
                    {t('pricing_settings.tab_pur', 'Isolation PUR')}
                </button>
                <button
                    onClick={() => setActiveTab('eps')}
                    className={`flex items-center gap-2 px-4 py-3 text-sm font-bold transition-colors ${activeTab === 'eps' ? 'text-sky-600 border-b-2 border-sky-600 bg-white dark:bg-slate-900' : 'text-slate-500 hover:text-slate-700'}`}
                >
                    <Calculator className="w-4 h-4" />
                    {t('pricing_settings.tab_eps', 'Isolation EPS')}
                </button>
                <button
                    onClick={() => setActiveTab('logistics')}
                    className={`flex items-center gap-2 px-4 py-3 text-sm font-bold transition-colors ${activeTab === 'logistics' ? 'text-emerald-600 border-b-2 border-emerald-600 bg-white dark:bg-slate-900' : 'text-slate-500 hover:text-slate-700'}`}
                >
                    <Truck className="w-4 h-4" />
                    {t('pricing_settings.tab_logistics', 'Logistique & TVA')}
                </button>
            </div>

            <div className="px-5 pt-1 pb-4">
                {activeTab === 'sapa' && (
                    <>
                        <SectionHeader label={t('pricing_settings.section_chape', 'Chape')} />
                        <PriceRow label={t('pricing_settings.base', 'Prix de Base (petite surf.)')} sublabel={`≤ ${settings.base_large_threshold_sqm} m²`} value={settings.base_price_sqm} onChange={v => onSettingChange('base_price_sqm', v)} />
                        <PriceRow label={t('pricing_settings.base_large', 'Prix de Base (grande surf.)')} sublabel={`> ${settings.base_large_threshold_sqm} m²`} value={settings.base_price_sqm_large} onChange={v => onSettingChange('base_price_sqm_large', v)} />
                        <PriceRow label={t('pricing_settings.base_threshold', 'Seuil Grande Surface')} value={settings.base_large_threshold_sqm} onChange={v => onSettingChange('base_large_threshold_sqm', v)} unit="m²" />

                        <SectionHeader label={t('pricing_settings.section_thick', 'Épaisseur Supplémentaire')} />
                        <PriceRow label={t('pricing_settings.standard_thickness', 'Épaisseur Standard')} sublabel={t('pricing_settings.standard_thickness_sub', 'sans supplément')} value={settings.standard_thickness_cm} onChange={v => onSettingChange('standard_thickness_cm', v)} unit="cm" />
                        <PriceRow label={t('pricing_settings.extra_thickness_price', 'Prix/cm suppl. (petite surf.)')} sublabel={`≤ ${settings.extra_thickness_large_threshold_sqm} m²`} value={settings.extra_thickness_price_per_cm} onChange={v => onSettingChange('extra_thickness_price_per_cm', v)} unit="€/cm" />
                        <PriceRow label={t('pricing_settings.extra_thickness_price_large', 'Prix/cm suppl. (grande surf.)')} sublabel={`> ${settings.extra_thickness_large_threshold_sqm} m²`} value={settings.extra_thickness_price_per_cm_large} onChange={v => onSettingChange('extra_thickness_price_per_cm_large', v)} unit="€/cm" />
                        <PriceRow label={t('pricing_settings.extra_thickness_threshold', 'Seuil Grande Surface (Épaisseur)')} value={settings.extra_thickness_large_threshold_sqm} onChange={v => onSettingChange('extra_thickness_large_threshold_sqm', v)} unit="m²" />

                        <SectionHeader label={t('pricing_settings.section_options', 'Options')} />
                        <PriceRow label={t('pricing_settings.foil', 'Film Plastique (Foil)')} value={settings.plastic_foil_price_sqm} onChange={v => onSettingChange('plastic_foil_price_sqm', v)} isMandatory={settings.is_foil_mandatory} onMandatoryChange={v => onSettingChange('is_foil_mandatory', v)} />
                        <PriceRow label={t('pricing_settings.mesh', 'Treillis Métallique')} value={settings.metal_mesh_price_sqm} onChange={v => onSettingChange('metal_mesh_price_sqm', v)} isMandatory={settings.is_mesh_mandatory} onMandatoryChange={v => onSettingChange('is_mesh_mandatory', v)} />

                        <SectionHeader label={t('pricing_settings.section_fiber', 'Fibre / Duramint')} />
                        <PriceRow label={t('pricing_settings.fiber_small', 'Fibre / Duramint (petite surf.)')} sublabel={`≤ ${settings.fiber_large_threshold_sqm} m²`} value={settings.fiber_price_sqm} onChange={v => onSettingChange('fiber_price_sqm', v)} isMandatory={settings.is_fiber_mandatory} onMandatoryChange={v => onSettingChange('is_fiber_mandatory', v)} />
                        <PriceRow label={t('pricing_settings.fiber_large', 'Fibre / Duramint (grande surf.)')} sublabel={`> ${settings.fiber_large_threshold_sqm} m²`} value={settings.fiber_price_sqm_large} onChange={v => onSettingChange('fiber_price_sqm_large', v)} />
                        <PriceRow label={t('pricing_settings.fiber_threshold', 'Seuil surface Fibre')} sublabel={t('pricing_settings.fiber_threshold_sub', '→ tarif grande surf.')} value={settings.fiber_large_threshold_sqm} onChange={v => onSettingChange('fiber_large_threshold_sqm', v)} unit="m²" />


                        {/* Seuils de surface */}
                        <div className="mt-4 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                            <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
                                <span className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-widest">{t('pricing_settings.thresholds', 'Seuils de Surface')}</span>
                                <button onClick={onAddThreshold} className="flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold rounded-full border border-slate-300 dark:border-slate-600 shadow-sm hover:bg-slate-50 transition-colors">
                                    <Plus className="w-3 h-3" /> {t("common.add", "Ajouter")}
                                </button>
                            </div>
                            <div className="p-3">
                                {(settings.surface_thresholds || []).map(row => (
                                    <div key={row.id} className="grid grid-cols-4 gap-2 py-1 items-center border-b border-slate-200 dark:border-slate-700 last:border-0">
                                        <input type="number" step="any" value={row.min_sqm} onChange={e => onUpdateThreshold(row.id, 'min_sqm', e.target.value)} className="px-2 py-1 rounded text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600" placeholder="Min m²" />
                                        <input type="number" step="any" value={row.max_sqm} onChange={e => onUpdateThreshold(row.id, 'max_sqm', e.target.value)} className="px-2 py-1 rounded text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600" placeholder="Max m²" />
                                        <input type="number" step="any" value={row.extra_charge} onChange={e => onUpdateThreshold(row.id, 'extra_charge', e.target.value)} className="px-2 py-1 rounded text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600" placeholder="Taxe €" />
                                        <button onClick={() => onRemoveThreshold(row.id)} className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 rounded-full justify-self-end transition-colors"><Trash2 className="w-4 h-4" /></button>
                                    </div>
                                ))}
                            </div>
                            <div className="px-3 py-2 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-200 dark:border-slate-700 text-[11px] text-slate-500 dark:text-slate-400">
                                {t('pricing_settings.threshold_rule_hint', 'Les intervalles ne doivent pas se chevaucher (ex: 0 à 40 m², puis 41 à 60 m²). Le minimum doit être strictement supérieur au maximum précédent.')}
                            </div>
                        </div>

                        {isCustomClient && (
                            <div className="mt-6 mb-4">
                                <SectionHeader label={t('pricing_settings.min_invoice_section', 'Limitation de Facturation (Clients Préférentiels)')} />
                                <div className="text-[11px] text-slate-500 mb-2 leading-relaxed">
                                    {t('pricing_settings.min_invoice_desc', 'Si la surface (m²) est inférieure ou égale au seuil défini, la facture est fixée au montant du premier champ. Si la surface est supérieure, la facture aura un minimum garanti selon le deuxième champ.')}
                                </div>
                                <PriceRow 
                                    label={t('pricing_settings.min_invoice_threshold', 'Seuil Surface Petit Chantier')} 
                                    sublabel="ex: 40" 
                                    value={settings.min_invoice_threshold_sqm} 
                                    onChange={v => onSettingChange('min_invoice_threshold_sqm', v)} 
                                    unit="m²" 
                                />
                                <PriceRow 
                                    label={t('pricing_settings.min_invoice_under', `Prix fixe si ≤ ${settings.min_invoice_threshold_sqm || 40} m²`)} 
                                    sublabel="ex: 850" 
                                    value={settings.min_invoice_fixed_price_under} 
                                    onChange={v => onSettingChange('min_invoice_fixed_price_under', v)} 
                                    unit="€" 
                                />
                                <PriceRow 
                                    label={t('pricing_settings.min_invoice_over', `Prix minimum si > ${settings.min_invoice_threshold_sqm || 40} m²`)} 
                                    sublabel="ex: 1050" 
                                    value={settings.min_invoice_min_price_over} 
                                    onChange={v => onSettingChange('min_invoice_min_price_over', v)} 
                                    unit="€" 
                                />
                            </div>
                        )}
                    </>
                )}

                {activeTab === 'pur' && (
                    <div className="space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mt-4">
                            <div className="min-w-0">
                                <div className="text-[11px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-widest">
                                    {t('pricing_settings.pur_matrix_title', 'Grille Isolation PUR 2026 (Épaisseur × Surface)')}
                                </div>
                                <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    {t('pricing_settings.pur_matrix_subtitle', 'Modifiez directement chaque cellule ou ajustez toute la grille en masse (± €), puis cliquez sur Enregistrer.')}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={handleResetPur2026}
                                className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-full text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors shrink-0 cursor-pointer"
                            >
                                <RotateCcw className="w-3.5 h-3.5" />
                                {t('pricing_settings.pur_reset_2026', 'Réinitialiser tarif 2026')}
                            </button>
                        </div>

                        {/* Bulk +/- EUR Adjustment Bar */}
                        <div className="rounded-2xl bg-[#F2F2F4] dark:bg-[#141416] border border-slate-200/90 dark:border-neutral-800 p-3.5 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800 dark:text-neutral-200 uppercase tracking-wider">
                                    <SlidersHorizontal className="w-3.5 h-3.5 text-[color:var(--tenant-bg)]" />
                                    {t('pricing_settings.pur_bulk_title', 'Ajustement groupé (± €)')}
                                </div>
                                {bulkFeedback && (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 whitespace-nowrap">
                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                        {bulkFeedback} · {t('pricing_settings.pur_click_save_hint', 'Pensez à Enregistrer')}
                                    </span>
                                )}
                            </div>

                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                                {/* Bulk €/m² adjustment */}
                                <div className="rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200/80 dark:border-neutral-800 p-3 space-y-2.5 min-w-0">
                                    <div className="text-[11px] font-bold text-slate-600 dark:text-neutral-300">
                                        {t('pricing_settings.pur_bulk_sqm_label', 'Colonnes €/m² (50–100, 100–200, 200–400, 400+ m²)')}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {[-2, -1, -0.5, 0.5, 1, 2].map(val => (
                                            <button
                                                key={val}
                                                type="button"
                                                onClick={() => handleBulkSqmApply(val)}
                                                className={`px-2.5 h-8 rounded-lg text-xs font-bold tabular-nums whitespace-nowrap border transition-all cursor-pointer ${
                                                    val > 0
                                                        ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:hover:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800/60'
                                                        : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:hover:bg-rose-950/70 dark:text-rose-300 dark:border-rose-800/60'
                                                }`}
                                            >
                                                {val > 0 ? `+${val}` : val} €
                                            </button>
                                        ))}
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="number"
                                            step="0.1"
                                            value={bulkSqmDelta}
                                            onChange={e => setBulkSqmDelta(e.target.value)}
                                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleBulkSqmApply(); } }}
                                            placeholder={t('pricing_settings.pur_bulk_sqm_placeholder', 'Ex: +1.5 ou -1')}
                                            className="flex-1 min-w-0 h-9 px-3 rounded-lg text-sm font-semibold tabular-nums bg-slate-50 dark:bg-neutral-900 border border-slate-200 dark:border-neutral-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => handleBulkSqmApply()}
                                            className="px-3.5 h-9 rounded-lg text-xs font-bold whitespace-nowrap bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#FFFFFF)] hover:brightness-95 transition-all cursor-pointer shrink-0"
                                        >
                                            {t('pricing_settings.pur_apply_sqm', 'Appliquer €/m²')}
                                        </button>
                                    </div>
                                </div>

                                {/* Bulk Forfait <50 m² adjustment */}
                                <div className="rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200/80 dark:border-neutral-800 p-3 space-y-2.5 min-w-0">
                                    <div className="text-[11px] font-bold text-slate-600 dark:text-neutral-300">
                                        {t('pricing_settings.pur_bulk_forfait_label', 'Colonne Forfait <50 m² (€)')}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {[-100, -50, 50, 100].map(val => (
                                            <button
                                                key={val}
                                                type="button"
                                                onClick={() => handleBulkForfaitApply(val)}
                                                className={`px-2.5 h-8 rounded-lg text-xs font-bold tabular-nums whitespace-nowrap border transition-all cursor-pointer ${
                                                    val > 0
                                                        ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:hover:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800/60'
                                                        : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:hover:bg-rose-950/70 dark:text-rose-300 dark:border-rose-800/60'
                                                }`}
                                            >
                                                {val > 0 ? `+${val}` : val} €
                                            </button>
                                        ))}
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="number"
                                            step="5"
                                            value={bulkForfaitDelta}
                                            onChange={e => setBulkForfaitDelta(e.target.value)}
                                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleBulkForfaitApply(); } }}
                                            placeholder={t('pricing_settings.pur_bulk_forfait_placeholder', 'Ex: +50 ou -50')}
                                            className="flex-1 min-w-0 h-9 px-3 rounded-lg text-sm font-semibold tabular-nums bg-slate-50 dark:bg-neutral-900 border border-slate-200 dark:border-neutral-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => handleBulkForfaitApply()}
                                            className="px-3.5 h-9 rounded-lg text-xs font-bold whitespace-nowrap bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#FFFFFF)] hover:brightness-95 transition-all cursor-pointer shrink-0"
                                        >
                                            {t('pricing_settings.pur_apply_forfait', 'Appliquer Forfait')}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Editable PUR 2026 Matrix Grid */}
                        <div className="rounded-2xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-[#1C1C1E] overflow-hidden">
                            <div className="overflow-x-auto">
                                <div className="min-w-[680px]">
                                    {/* Matrix Header */}
                                    <div className="grid grid-cols-6 gap-2 px-3.5 py-2.5 bg-[#F2F2F4] dark:bg-[#141416] border-b border-slate-200 dark:border-neutral-800 text-[11px] font-extrabold text-slate-600 dark:text-neutral-300 uppercase tracking-wider">
                                        <div className="flex items-center">{t('pricing_settings.pur_col_thickness', 'Épaisseur')}</div>
                                        <div className="text-right whitespace-nowrap">{t('pricing_settings.pur_col_forfait', 'Forfait <50 m²')}</div>
                                        <div className="text-right whitespace-nowrap">50–100 m²</div>
                                        <div className="text-right whitespace-nowrap">100–200 m²</div>
                                        <div className="text-right whitespace-nowrap">200–400 m²</div>
                                        <div className="text-right whitespace-nowrap">400+ m²</div>
                                    </div>

                                    {/* Matrix Rows (3 cm .. 15 cm) */}
                                    <div className="divide-y divide-slate-100 dark:divide-neutral-800/80">
                                        {purMatrix.map((row, rIdx) => (
                                            <div
                                                key={row.cm}
                                                className={`grid grid-cols-6 gap-2 px-3.5 py-2 items-center transition-colors ${
                                                    rIdx % 2 === 1 ? 'bg-slate-50/50 dark:bg-neutral-900/30' : 'bg-white dark:bg-[#1C1C1E]'
                                                } hover:bg-slate-100/60 dark:hover:bg-neutral-800/40`}
                                            >
                                                <div className="flex items-center">
                                                    <span className="inline-flex items-center justify-center min-w-[54px] px-2.5 py-1 rounded-lg text-xs font-extrabold tabular-nums bg-slate-100 dark:bg-neutral-800 text-slate-800 dark:text-neutral-100 border border-slate-200/80 dark:border-neutral-700 whitespace-nowrap">
                                                        {row.cm} cm
                                                    </span>
                                                </div>

                                                {[
                                                    { key: 'forfait_under_50', unit: '€' },
                                                    { key: 'sqm_50_100', unit: '€' },
                                                    { key: 'sqm_100_200', unit: '€' },
                                                    { key: 'sqm_200_400', unit: '€' },
                                                    { key: 'sqm_400_plus', unit: '€' },
                                                ].map(col => {
                                                    const cellKey = `${row.cm}_${col.key}`;
                                                    const isEditing = editingPurCell?.key === cellKey;
                                                    const formatted = Number.isFinite(Number(row[col.key])) ? Number(row[col.key]).toFixed(2) : '0.00';
                                                    return (
                                                        <div key={col.key} className="flex items-center justify-end gap-1 min-w-0">
                                                            <input
                                                                type="text"
                                                                inputMode="decimal"
                                                                value={isEditing ? editingPurCell.raw : formatted}
                                                                onFocus={e => {
                                                                    setEditingPurCell({ key: cellKey, raw: formatted });
                                                                    e.target.select();
                                                                }}
                                                                onChange={e => {
                                                                    const cleaned = e.target.value.replace(/[^0-9.,]/g, '');
                                                                    setEditingPurCell({ key: cellKey, raw: cleaned });
                                                                    const parsed = parseFloat(cleaned.replace(',', '.'));
                                                                    if (Number.isFinite(parsed)) {
                                                                        updatePurCell(row.cm, col.key, parsed);
                                                                    }
                                                                }}
                                                                onBlur={() => {
                                                                    if (isEditing) {
                                                                        updatePurCell(row.cm, col.key, editingPurCell.raw);
                                                                    }
                                                                    setEditingPurCell(null);
                                                                }}
                                                                onKeyDown={e => {
                                                                    if (e.key === 'Enter') e.target.blur();
                                                                }}
                                                                className="w-full max-w-[104px] h-8 px-2 rounded-lg bg-slate-50 dark:bg-neutral-900 border border-slate-200 dark:border-neutral-700 text-right text-[13px] font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                                            />
                                                            <span className="text-[11px] font-semibold text-slate-400 whitespace-nowrap shrink-0">{col.unit}</span>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                            <div className="px-3.5 py-2.5 bg-[#F2F2F4]/70 dark:bg-[#141416] border-t border-slate-200/80 dark:border-neutral-800 text-[11.5px] text-slate-500 dark:text-neutral-400 leading-relaxed">
                                {t('pricing_settings.pur_matrix_hint', 'Pour les surfaces < 50 m², le Forfait s\'applique automatiquement (les options ci-dessous s\'ajoutent au m²). Au-delà de 15 cm, le tarif est extrapolé automatiquement selon le pas du dernier centimètre (+1,80 €/m² et +90 € forfait par cm).')}
                            </div>
                        </div>

                        <SectionHeader label={t("pricing_settings.pur_options", "Options Supplémentaires PUR")} />
                        <PriceRow formatDecimals={2} label={t("pricing_settings.pur_opt_poncage", "Rabotage")} sublabel={t("pricing_settings.pur_opt_poncage_sub", "(obligatoire pour chauffage au sol)")} value={settings.pur_opt_poncage} onChange={v => onSettingChange('pur_opt_poncage', v)} isMandatory={settings.is_pur_poncage_mandatory} onMandatoryChange={v => onSettingChange('is_pur_poncage_mandatory', v)} />
                        <PriceRow formatDecimals={2} label={t("pricing_settings.pur_opt_aspiration", "Nettoyage")} value={settings.pur_opt_aspiration} onChange={v => onSettingChange('pur_opt_aspiration', v)} isMandatory={settings.is_pur_aspiration_mandatory} onMandatoryChange={v => onSettingChange('is_pur_aspiration_mandatory', v)} />
                        <PriceRow formatDecimals={2} label={t("pricing_settings.pur_opt_niveller", "Projection PUR au laser")} value={settings.pur_opt_niveller} onChange={v => onSettingChange('pur_opt_niveller', v)} isMandatory={settings.is_pur_niveller_mandatory} onMandatoryChange={v => onSettingChange('is_pur_niveller_mandatory', v)} />
                        <PriceRow formatDecimals={2} label={t("pricing_settings.pur_opt_protection", "Protection au-dessus 1M")} value={settings.pur_opt_protection} onChange={v => onSettingChange('pur_opt_protection', v)} isMandatory={settings.is_pur_protection_mandatory} onMandatoryChange={v => onSettingChange('is_pur_protection_mandatory', v)} />
                    </div>
                )}

                {activeTab === 'eps' && (
                    <>
                        <SectionHeader label={t("pricing_settings.eps_grid", "Grille Volumétrique EPS")} />
                        <div className="mt-2 text-[11px] text-slate-500 mb-4 leading-relaxed">
                            {t("pricing_settings.eps_desc_1", "Les prix de l'isolation EPS sont calculés par")} <strong>{t("pricing_settings.eps_desc_m3", "mètre cube (m³)")}</strong> {t("pricing_settings.eps_desc_2", "(Surface * Épaisseur).")} <br/>
                            {t("pricing_settings.eps_desc_3", "Veuillez définir les paliers de volume. Laissez")} <strong>{t("pricing_settings.eps_desc_fixed", "Prix Fixe")}</strong> {t("pricing_settings.eps_desc_4", "vide pour appliquer le tarif par m³. Laissez")} <strong>{t("pricing_settings.eps_desc_rate", "Tarif / m³")}</strong> {t("pricing_settings.eps_desc_5", "vide si c'est un montant d'exécution minimum.")}
                        </div>

                        <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden mb-4">
                            <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
                                <span className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-widest">{t("pricing_settings.eps_thresholds", "Paliers de Prix")}</span>
                                <button onClick={addEpsRow} className="flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold rounded-full border border-slate-300 dark:border-slate-600 shadow-sm hover:bg-slate-50 transition-colors">
                                    <Plus className="w-3 h-3" /> {t("common.add", "Ajouter")}
                                </button>
                            </div>
                            <div className="p-3">
                                <div className="grid grid-cols-4 gap-2 pb-1 border-b border-slate-200 dark:border-slate-700 mb-2">
                                    <span className="text-[10px] font-bold text-slate-400 uppercase">Max m³</span>
                                    <span className="text-[10px] font-bold text-slate-400 uppercase">{t("pricing_settings.eps_desc_fixed", "Prix Fixe")} (€)</span>
                                    <span className="text-[10px] font-bold text-slate-400 uppercase">{t("pricing_settings.eps_desc_rate", "Tarif / m³")}</span>
                                    <span />
                                </div>
                                {(settings.eps_volume_thresholds || []).map((row, idx) => (
                                    <div key={idx} className="grid grid-cols-4 gap-2 py-1 items-center">
                                        <div className="flex items-center gap-1">
                                            <span className="text-xs font-bold text-slate-400">{'<'}</span>
                                            <input type="number" step="any" value={row.max_m3 ?? ''} onChange={e => updateEpsRow(idx, 'max_m3', e.target.value)} className="w-full px-2 py-1 rounded text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600" />
                                        </div>
                                        <input type="number" step="any" value={row.price_flat ?? ''} onChange={e => updateEpsRow(idx, 'price_flat', e.target.value)} placeholder="Fixe" className="w-full px-2 py-1 rounded text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600" />
                                        <input type="number" step="any" value={row.price_per_m3 ?? ''} onChange={e => updateEpsRow(idx, 'price_per_m3', e.target.value)} placeholder="/ m³" className="w-full px-2 py-1 rounded text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600" />
                                        <button onClick={() => removeEpsRow(idx)} className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 rounded-full justify-self-end transition-colors"><Trash2 className="w-4 h-4" /></button>
                                    </div>
                                ))}
                            </div>
                        </div>

                    </>
                )}

                {activeTab === 'logistics' && (
                    <>
                        <SectionHeader label={t('pricing_settings.section_tva_rules', 'Règles TVA (Calcul Automatique)')} />
                        <div className="text-[11px] text-slate-500 mb-4 leading-relaxed bg-blue-50 dark:bg-blue-900/20 p-3 rounded-xl border border-blue-100 dark:border-blue-800">
                            <strong className="text-blue-800 dark:text-blue-300">{t('pricing_settings.tva_auto_info', 'L\'application de la TVA est automatique et suit ces règles stricte :')}</strong>
                            <ul className="list-disc pl-4 mt-2 space-y-1 text-blue-700/80 dark:text-blue-200/80">
                                <li><strong>0%</strong> : {t('pricing_settings.tva_0', 'Client Personne Morale / Juridique (Autoliquidation)')}</li>
                                <li><strong>6%</strong> : {t('pricing_settings.tva_6', 'Client Personne Physique - Travaux de Rénovation')}</li>
                                <li><strong>21%</strong> : {t('pricing_settings.tva_21', 'Client Personne Physique - Construction Neuve')}</li>
                            </ul>
                            <div className="mt-2 text-blue-600 dark:text-blue-400 font-medium italic">
                                {t('pricing_settings.tva_note', '* La modification manuelle du taux n\'est possible qu\'à la Création Rapide ou dans l\'édition du devis individuel.')}
                            </div>
                        </div>

                        <SectionHeader label={t('pricing_settings.section_transport_chape', 'Transport Chape')} />
                        <PriceRow label={t('pricing_settings.truck_distance', 'Distance de facturation')} sublabel={t('pricing_settings.truck_distance_sub', 'Si trajet > km, appliquer frais')} value={settings.truck_distance_threshold_km} onChange={v => onSettingChange('truck_distance_threshold_km', v)} unit="km" />
                        <PriceRow label={t('pricing_settings.truck_price', 'Frais de transport (Fixe)')} value={settings.truck_extra_price_flat} onChange={v => onSettingChange('truck_extra_price_flat', v)} unit="€" />
                        <PriceRow label={t('pricing_settings.truck_free_surface', 'Gratuit pour grande surface')} sublabel={t('pricing_settings.truck_free_surface_sub', 'Pas de frais si surface >')} value={settings.truck_surface_threshold_free_sqm} onChange={v => onSettingChange('truck_surface_threshold_free_sqm', v)} unit="m²" />
                        <SectionHeader label={t('pricing_settings.section_transport_pur', 'Transport PUR')} />
                        <PriceRow label={t('pricing_settings.truck_distance', 'Distance de facturation')} sublabel={t('pricing_settings.truck_distance_sub', 'Si trajet > km, appliquer frais')} value={settings.pur_truck_distance_threshold_km} onChange={v => onSettingChange('pur_truck_distance_threshold_km', v)} unit="km" />
                        <PriceRow label={t('pricing_settings.truck_price', 'Frais de transport (Fixe)')} value={settings.pur_truck_extra_price_flat} onChange={v => onSettingChange('pur_truck_extra_price_flat', v)} unit="€" />
                        <PriceRow label={t('pricing_settings.truck_free_surface', 'Gratuit pour grande surface')} sublabel={t('pricing_settings.truck_free_surface_sub', 'Pas de frais si surface >')} value={settings.pur_truck_surface_threshold_free_sqm} onChange={v => onSettingChange('pur_truck_surface_threshold_free_sqm', v)} unit="m²" />
                        <SectionHeader label={t('pricing_settings.section_transport_eps', 'Transport EPS')} />
                        <PriceRow label={t('pricing_settings.truck_distance', 'Distance de facturation')} sublabel={t('pricing_settings.truck_distance_sub', 'Si trajet > km, appliquer frais')} value={settings.eps_truck_distance_threshold_km} onChange={v => onSettingChange('eps_truck_distance_threshold_km', v)} unit="km" />
                        <PriceRow label={t('pricing_settings.truck_price', 'Frais de transport (Fixe)')} value={settings.eps_truck_extra_price_flat} onChange={v => onSettingChange('eps_truck_extra_price_flat', v)} unit="€" />
                        <PriceRow label={t("pricing_settings.eps_truck_free", "Gratuit pour grand volume")} sublabel={t("pricing_settings.eps_truck_free_sub", "Pas de frais si volume > m³")} value={settings.eps_truck_volume_threshold_free_m3} onChange={v => onSettingChange('eps_truck_volume_threshold_free_m3', v)} unit="m³" />

                        <SectionHeader label={t('pricing_settings.section_vat', 'TVA (Taxes)')} />
                        <PriceRow label={t('pricing_settings.vat_legal', 'Entreprise (Cocontractant)')} sublabel={t('pricing_settings.vat_legal_sub', 'Auto-liquidation')} value={settings.vat_legal_entity ?? 0} onChange={v => onSettingChange('vat_legal_entity', v)} unit="%" />
                        <PriceRow label={t('pricing_settings.vat_physical_new', 'Particulier (Nouvelle Constr.)')} sublabel={t('pricing_settings.vat_physical_new_sub', '< 10 ans')} value={settings.vat_physical_new ?? 21} onChange={v => onSettingChange('vat_physical_new', v)} unit="%" />
                        <PriceRow label={t('pricing_settings.vat_physical_repair', 'Particulier (Rénovation)')} sublabel={t('pricing_settings.vat_physical_repair_sub', '> 10 ans')} value={settings.vat_physical_repair ?? 6} onChange={v => onSettingChange('vat_physical_repair', v)} unit="%" />
                    </>
                )}
            </div>
        </div>
    )
}
