import { useState, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
    X, GitMerge, AlertTriangle, CheckCircle2, ShieldCheck,
    FileText, Building2, Phone, Mail, Tag, Users, Loader2, RefreshCw, Search
} from 'lucide-react'
import api from '../lib/api'
import { useUIStore } from '../store/uiStore'

function formatReasonBadge(reason, t) {
    if (reason === 'same_name') return t('clients.merge_reason_name', 'Nom identique')
    if (reason === 'same_cui') return t('clients.merge_reason_cui', 'Même TVA / BCE')
    if (reason === 'same_phone') return t('clients.merge_reason_phone', 'Même téléphone')
    if (reason === 'same_email') return t('clients.merge_reason_email', 'Même email')
    if (reason === 'name_prefix') return t('clients.merge_reason_prefix', 'Nom proche')
    if (reason?.startsWith('similar_name:')) {
        const pct = reason.split(':')[1] || ''
        return `${t('clients.merge_reason_similar', 'Similaire')} ${pct}%`
    }
    return reason
}

function MergeGroupCard({ group, onMerged }) {
    const { t } = useTranslation()
    const showToast = useUIStore(state => state.showToast)
    const [primaryId, setPrimaryId] = useState(group.suggested_primary_id || group.clients[0]?.id)
    const [selectedDupIds, setSelectedDupIds] = useState(() =>
        group.clients
            .filter(c => c.id !== (group.suggested_primary_id || group.clients[0]?.id))
            .map(c => c.id)
    )
    const [confirming, setConfirming] = useState(false)
    const [merging, setMerging] = useState(false)

    // Keep selections valid if group prop changes
    useEffect(() => {
        const suggested = group.suggested_primary_id || group.clients[0]?.id
        setPrimaryId(suggested)
        setSelectedDupIds(group.clients.filter(c => c.id !== suggested).map(c => c.id))
        setConfirming(false)
    }, [group.group_id, group.suggested_primary_id, group.clients])

    const handleSelectPrimary = (newPrimaryId) => {
        const oldPrimary = primaryId
        setPrimaryId(newPrimaryId)
        setSelectedDupIds(prev => {
            const next = prev.filter(id => id !== newPrimaryId)
            if (oldPrimary && oldPrimary !== newPrimaryId && !next.includes(oldPrimary)) {
                next.push(oldPrimary)
            }
            return next
        })
        setConfirming(false)
    }

    const handleToggleDup = (cid) => {
        if (cid === primaryId) return
        setSelectedDupIds(prev =>
            prev.includes(cid) ? prev.filter(id => id !== cid) : [...prev, cid]
        )
        setConfirming(false)
    }

    const primaryClient = group.clients.find(c => c.id === primaryId)
    const selectedDups = group.clients.filter(c => selectedDupIds.includes(c.id))
    const hasPricingConflict =
        (primaryClient?.has_pricing && selectedDups.some(d => d.has_pricing)) ||
        selectedDups.filter(d => d.has_pricing).length > 1

    const totalMovedWo = selectedDups.reduce((acc, d) => acc + (d.work_orders_count || 0), 0)
    const totalMovedSites = selectedDups.reduce((acc, d) => acc + (d.sites_count || 0), 0)

    const handleConfirmMerge = async () => {
        if (!primaryId || selectedDupIds.length === 0 || hasPricingConflict) return
        setMerging(true)
        try {
            const res = await api.post('/admin/clients/merge', {
                primary_id: primaryId,
                duplicate_ids: selectedDupIds,
            })
            const data = res.data
            showToast(
                t(
                    'clients.merge_success',
                    'Fusion réussie : {{count}} doublon(s) fusionné(s) dans {{name}} ({{wo}} devis transférés).',
                    {
                        count: data.merged_count,
                        name: data.primary_name,
                        wo: data.moved_work_orders,
                    }
                ),
                'success'
            )
            onMerged(data)
        } catch (err) {
            const detail = err.response?.data?.detail || t('clients.merge_error', 'Erreur lors de la fusion des clients.')
            showToast(detail, 'error')
            setConfirming(false)
        } finally {
            setMerging(false)
        }
    }

    return (
        <div className="rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-white dark:bg-slate-900 overflow-hidden shadow-2xs">
            {/* Group Header */}
            <div className="px-4 py-2.5 bg-slate-50/90 dark:bg-slate-800/60 border-b border-slate-200/70 dark:border-slate-700/70 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                    {(group.reasons || []).map(r => (
                        <span
                            key={r}
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                                group.match_type === 'exact'
                                    ? 'bg-sky-500/15 text-[color:var(--tenant-bg)] border border-sky-500/25'
                                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25'
                            }`}
                        >
                            {formatReasonBadge(r, t)}
                        </span>
                    ))}
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        {group.clients.length} {t('clients.merge_records', 'fiches')}
                    </span>
                </div>
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {t('clients.merge_pick_primary_hint', 'Sélectionnez le client principal à conserver')}
                </span>
            </div>

            {/* Client rows */}
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {group.clients.map(c => {
                    const isPrimary = c.id === primaryId
                    const isCheckedDup = selectedDupIds.includes(c.id)
                    return (
                        <div
                            key={c.id}
                            className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors ${
                                isPrimary
                                    ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
                                    : isCheckedDup
                                        ? 'bg-white dark:bg-slate-900'
                                        : 'opacity-50 bg-slate-50/40 dark:bg-slate-900/40'
                            }`}
                        >
                            <div className="flex items-start gap-3 min-w-0 flex-1">
                                {/* Primary radio */}
                                <button
                                    type="button"
                                    onClick={() => handleSelectPrimary(c.id)}
                                    className={`mt-0.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold border transition-all shrink-0 cursor-pointer whitespace-nowrap ${
                                        isPrimary
                                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                                            : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-emerald-400'
                                    }`}
                                >
                                    {isPrimary
                                        ? t('clients.merge_keep_primary', 'Principal')
                                        : t('clients.merge_make_primary', 'Garder')}
                                </button>

                                {/* Merge checkbox for non-primary rows */}
                                {!isPrimary && (
                                    <label className="mt-1 inline-flex items-center gap-1.5 cursor-pointer shrink-0 select-none">
                                        <input
                                            type="checkbox"
                                            checked={isCheckedDup}
                                            onChange={() => handleToggleDup(c.id)}
                                            className="w-4 h-4 rounded accent-[color:var(--tenant-bg)] cursor-pointer"
                                        />
                                        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                            {t('clients.merge_absorb', 'Fusionner')}
                                        </span>
                                    </label>
                                )}

                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <span className="font-bold text-[14px] text-slate-900 dark:text-white truncate">
                                            {c.name}
                                        </span>
                                        {c.has_pricing && (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300 whitespace-nowrap">
                                                <Tag className="w-3 h-3" />
                                                {t('clients.merge_custom_pricing', 'Tarifs préférentiels')}
                                            </span>
                                        )}
                                        {c.partner_admins_count > 0 && (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300 whitespace-nowrap">
                                                <Users className="w-3 h-3" />
                                                {t('clients.merge_partner_account', 'Compte Partenaire')}
                                            </span>
                                        )}
                                    </div>
                                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                                        {c.cui && (
                                            <span className="font-medium text-slate-700 dark:text-slate-300">
                                                TVA: {c.cui}
                                            </span>
                                        )}
                                        {c.phone && (
                                            <span className="inline-flex items-center gap-1 tabular-nums">
                                                <Phone className="w-3 h-3" /> {c.phone}
                                            </span>
                                        )}
                                        {c.email && (
                                            <span className="inline-flex items-center gap-1 truncate max-w-[240px]">
                                                <Mail className="w-3 h-3 shrink-0" /> {c.email}
                                            </span>
                                        )}
                                        {!c.cui && !c.phone && !c.email && (
                                            <span className="italic text-slate-400">
                                                {t('clients.merge_no_contact', 'Sans téléphone / email / TVA')}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Stats pills */}
                            <div className="flex items-center gap-1.5 shrink-0 pl-10 sm:pl-0">
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap">
                                    <FileText className="w-3.5 h-3.5 text-slate-400" />
                                    {c.work_orders_count} {t('clients.merge_orders_short', 'devis')}
                                </span>
                                {c.sites_count > 0 && (
                                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                                        <Building2 className="w-3.5 h-3.5 text-slate-400" />
                                        {c.sites_count}
                                    </span>
                                )}
                            </div>
                        </div>
                    )
                })}
            </div>

            {/* Footer action bar */}
            <div className="px-4 py-2.5 bg-slate-50/70 dark:bg-slate-800/40 border-t border-slate-200/70 dark:border-slate-700/70 flex flex-wrap items-center justify-between gap-2.5">
                {hasPricingConflict ? (
                    <div className="flex items-center gap-2 text-xs font-semibold text-red-600 dark:text-red-400">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>
                            {t(
                                'clients.merge_pricing_conflict',
                                'Conflit : deux fiches sélectionnées ont des tarifs préférentiels différents.'
                            )}
                        </span>
                    </div>
                ) : selectedDups.length === 0 ? (
                    <span className="text-xs text-slate-400">
                        {t('clients.merge_select_one', 'Cochez au moins un doublon à fusionner.')}
                    </span>
                ) : (
                    <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>
                            {t(
                                'clients.merge_preview',
                                '{{count}} fiche(s) → {{primary}} ({{wo}} devis, {{sites}} chantiers + données manquantes transférés)',
                                {
                                    count: selectedDups.length,
                                    primary: primaryClient?.name || '',
                                    wo: totalMovedWo,
                                    sites: totalMovedSites,
                                }
                            )}
                        </span>
                    </div>
                )}

                <div className="flex items-center gap-2 ml-auto">
                    {!confirming ? (
                        <button
                            type="button"
                            disabled={selectedDups.length === 0 || hasPricingConflict || merging}
                            onClick={() => setConfirming(true)}
                            className="inline-flex items-center gap-1.5 px-4 h-9 rounded-full bg-[color:var(--tenant-bg)] hover:opacity-95 disabled:opacity-40 text-white text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap"
                        >
                            <GitMerge className="w-3.5 h-3.5" />
                            {t('clients.merge_btn', 'Fusionner')} ({selectedDups.length})
                        </button>
                    ) : (
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                disabled={merging}
                                onClick={() => setConfirming(false)}
                                className="px-3 h-9 rounded-full border border-slate-300 dark:border-slate-600 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button
                                type="button"
                                disabled={merging}
                                onClick={handleConfirmMerge}
                                className="inline-flex items-center gap-1.5 px-4 h-9 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs cursor-pointer whitespace-nowrap"
                            >
                                {merging ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                                {t('clients.merge_confirm_btn', 'Confirmer la fusion')}
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}

export default function ClientDuplicatesModal({
    isOpen,
    onClose,
    onClientsChanged,
    manualClientIds = null,
}) {
    const { t } = useTranslation()
    const [loading, setLoading] = useState(false)
    const [tab, setTab] = useState('exact') // 'exact' | 'similar'
    const [searchFilter, setSearchFilter] = useState('')
    const [data, setData] = useState({ exact_groups: [], similar_groups: [] })
    const [manualGroup, setManualGroup] = useState(null)

    const isManualMode = Array.isArray(manualClientIds) && manualClientIds.length >= 2

    const fetchData = async () => {
        setLoading(true)
        try {
            if (isManualMode) {
                const res = await api.get(`/admin/clients/batch-stats?ids=${encodeURIComponent(manualClientIds.join(','))}`)
                setManualGroup({
                    group_id: `manual_${manualClientIds.join('_')}`,
                    match_type: 'exact',
                    reasons: [],
                    suggested_primary_id: res.data.suggested_primary_id,
                    clients: res.data.clients || [],
                })
            } else {
                const res = await api.get('/admin/clients/duplicates')
                setData(res.data || { exact_groups: [], similar_groups: [] })
            }
        } catch (err) {
            console.error('Failed to load duplicate clients:', err)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        if (isOpen) {
            setSearchFilter('')
            fetchData()
        }
    }, [isOpen, isManualMode, manualClientIds?.join(',')])

    const activeGroups = useMemo(() => {
        const list = tab === 'exact' ? (data.exact_groups || []) : (data.similar_groups || [])
        const q = searchFilter.trim().toLowerCase()
        if (!q) return list
        return list.filter(g =>
            g.clients.some(c =>
                (c.name || '').toLowerCase().includes(q) ||
                (c.cui || '').toLowerCase().includes(q) ||
                (c.phone || '').toLowerCase().includes(q) ||
                (c.email || '').toLowerCase().includes(q)
            )
        )
    }, [data, tab, searchFilter])

    const handleMerged = async () => {
        if (onClientsChanged) await onClientsChanged()
        if (isManualMode) {
            onClose()
        } else {
            await fetchData()
        }
    }

    if (!isOpen) return null

    return createPortal(
        <div
            className="fixed inset-0 z-[99999] flex items-center justify-center p-3 sm:p-5 bg-black/50 backdrop-blur-xs"
            onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
        >
            <div className="bg-white dark:bg-slate-900 rounded-[24px] shadow-2xl border border-slate-200/90 dark:border-slate-700 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden overscroll-contain">
                {/* Header */}
                <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/25 flex items-center justify-center text-[color:var(--tenant-bg)] shrink-0">
                            <GitMerge className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                            <h2 className="text-[18px] font-black text-slate-900 dark:text-white tracking-tight truncate">
                                {isManualMode
                                    ? t('clients.merge_manual_title', 'Fusion manuelle de clients')
                                    : t('clients.merge_modal_title', 'Doublons & Fusion des clients')}
                            </h2>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                                {t(
                                    'clients.merge_modal_subtitle',
                                    'Tous les devis, factures, chantiers et tarifs préférentiels sont conservés en toute sécurité.'
                                )}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                        {!isManualMode && (
                            <button
                                type="button"
                                onClick={fetchData}
                                disabled={loading}
                                className="w-9 h-9 rounded-full border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                                title={t('common.refresh', 'Actualiser')}
                            >
                                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={onClose}
                            className="w-9 h-9 rounded-full border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                </div>

                {/* Tabs & Search (Auto mode only) */}
                {!isManualMode && (
                    <div className="px-5 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 flex flex-wrap items-center justify-between gap-3 shrink-0">
                        <div className="inline-flex p-1 rounded-full bg-slate-200/70 dark:bg-slate-800 gap-1">
                            <button
                                type="button"
                                onClick={() => setTab('exact')}
                                className={`px-3.5 py-1.5 rounded-full text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap ${
                                    tab === 'exact'
                                        ? 'bg-[color:var(--tenant-bg)] text-white shadow-2xs'
                                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                                }`}
                            >
                                {t('clients.merge_tab_exact', 'Doublons exacts')} ({data.exact_groups?.length || 0})
                            </button>
                            <button
                                type="button"
                                onClick={() => setTab('similar')}
                                className={`px-3.5 py-1.5 rounded-full text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap ${
                                    tab === 'similar'
                                        ? 'bg-[color:var(--tenant-bg)] text-white shadow-2xs'
                                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                                }`}
                            >
                                {t('clients.merge_tab_similar', 'Clients similaires')} ({data.similar_groups?.length || 0})
                            </button>
                        </div>

                        <div className="relative w-full sm:w-64">
                            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                value={searchFilter}
                                onChange={(e) => setSearchFilter(e.target.value)}
                                placeholder={t('clients.merge_filter_placeholder', 'Filtrer un groupe...')}
                                className="w-full h-9 pl-9 pr-8 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white focus:border-[color:var(--tenant-bg)] outline-none"
                            />
                            {searchFilter && (
                                <button
                                    type="button"
                                    onClick={() => setSearchFilter('')}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>
                    </div>
                )}

                {/* Body */}
                <div className="p-5 overflow-y-auto flex-1 space-y-4 overscroll-contain bg-slate-50/40 dark:bg-slate-950/30">
                    {loading ? (
                        <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
                            <Loader2 className="w-7 h-7 animate-spin text-[color:var(--tenant-bg)]" />
                            <span className="text-sm font-medium">{t('common.loading', 'Chargement...')}</span>
                        </div>
                    ) : isManualMode ? (
                        manualGroup && manualGroup.clients.length >= 2 ? (
                            <MergeGroupCard group={manualGroup} onMerged={handleMerged} />
                        ) : (
                            <div className="py-12 text-center text-sm text-slate-500">
                                {t('clients.merge_manual_min', 'Sélectionnez au moins 2 clients à fusionner.')}
                            </div>
                        )
                    ) : activeGroups.length === 0 ? (
                        <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-500">
                            <CheckCircle2 className="w-10 h-10 text-emerald-500" />
                            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                                {t('clients.merge_empty', 'Aucun doublon détecté dans cette catégorie.')}
                            </p>
                        </div>
                    ) : (
                        activeGroups.map(group => (
                            <MergeGroupCard key={group.group_id} group={group} onMerged={handleMerged} />
                        ))
                    )}
                </div>
            </div>
        </div>,
        document.body
    )
}
