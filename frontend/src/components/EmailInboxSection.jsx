import { useState, useEffect, useMemo, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
    Mail,
    MailOpen,
    CheckCircle2,
    FilePlus2,
    RefreshCw,
    Settings,
    Eye,
    Send,
    Clock,
    Paperclip,
    Archive,
    X,
    Loader2,
    AlertTriangle,
    Inbox,
    ExternalLink,
    RotateCcw,
} from 'lucide-react'
import api from '../lib/api'
import DataTable from './DataTable'
import { useUIStore } from '../store/uiStore'

function formatAgeCompact(isoString, t) {
    if (!isoString) return ''
    const diffMs = Date.now() - new Date(isoString).getTime()
    if (diffMs < 0) return ''
    const mins = Math.floor(diffMs / 60000)
    if (mins < 60) return `${Math.max(1, mins)}m`
    const hrs = Math.floor(mins / 60)
    if (hrs < 24) return `${hrs}h`
    const days = Math.floor(hrs / 24)
    return `${days}${t('common.day_short', 'j')}`
}

function isOverdue24h(row) {
    if (!row || !['unread', 'read'].includes(row.status) || !row.received_at) return false
    return Date.now() - new Date(row.received_at).getTime() > 24 * 3600 * 1000
}

const REPLY_TEMPLATES = [
    {
        id: 'fr_ack',
        label: 'FR · Accusé de réception',
        text: "Bonjour,\n\nNous avons bien reçu votre demande de devis et vous remercions de votre intérêt pour Davide Chape.\nNous analysons votre dossier et revenons vers vous très rapidement avec notre offre.\n\nCordialement,\nL'équipe Davide Chape",
    },
    {
        id: 'nl_ack',
        label: 'NL · Ontvangstbevestiging',
        text: "Beste,\n\nWij hebben uw offerteaanvraag goed ontvangen en danken u voor uw interesse in Davide Chape.\nWij bekijken uw dossier en bezorgen u zo snel mogelijk onze offerte.\n\nMet vriendelijke groet,\nHet Davide Chape Team",
    },
    {
        id: 'fr_info',
        label: 'FR · Demander m² / épaisseur / adresse',
        text: "Bonjour,\n\nMerci pour votre message. Afin de vous établir un devis précis, pourriez-vous nous communiquer :\n- L'adresse complète du chantier\n- La surface approximative (m²) et l'épaisseur souhaitée (cm)\n- Le type de travaux (chape traditionnelle, isolation PUR/EPS, etc.)\n- La période souhaitée\n\nCordialement,\nL'équipe Davide Chape",
    },
]

export default function EmailInboxSection() {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { showToast } = useUIStore()

    const [filterTab, setFilterTab] = useState('quotes') // quotes | unread | unanswered | replied | converted | all | archived
    const [loading, setLoading] = useState(true)
    const [syncing, setSyncing] = useState(false)
    const [configured, setConfigured] = useState(true)
    const [mailboxAddress, setMailboxAddress] = useState('')
    const [lastSyncAt, setLastSyncAt] = useState(null)
    const [lastSyncError, setLastSyncError] = useState(null)
    const [items, setItems] = useState([])
    const [counts, setCounts] = useState({
        total_quotes: 0,
        unread: 0,
        read_unanswered: 0,
        replied: 0,
        converted: 0,
        overdue_24h: 0,
        archived: 0,
        total_all: 0,
    })

    // Detail & Reply Sheet state
    const [selectedEmail, setSelectedEmail] = useState(null)
    const [loadingDetail, setLoadingDetail] = useState(false)
    const [replyBody, setReplyBody] = useState('')
    const [sendingReply, setSendingReply] = useState(false)
    const [convertingId, setConvertingId] = useState(null)

    const fetchMessages = useCallback(async (tabToLoad = filterTab) => {
        setLoading(true)
        try {
            const res = await api.get('/admin/email-inbox/messages', {
                params: { tab: tabToLoad, limit: 300 },
            })
            if (res?.data) {
                setConfigured(Boolean(res.data.configured))
                setMailboxAddress(res.data.email_address || '')
                setLastSyncAt(res.data.last_sync_at || null)
                setLastSyncError(res.data.last_sync_error || null)
                setCounts(res.data.counts || {})
                setItems(res.data.items || [])
            }
        } catch (err) {
            console.error('Failed to fetch inbox messages', err)
        } finally {
            setLoading(false)
        }
    }, [filterTab])

    useEffect(() => {
        void fetchMessages(filterTab)
    }, [filterTab, fetchMessages])

    const handleSyncNow = async () => {
        setSyncing(true)
        try {
            const res = await api.post('/admin/email-inbox/sync')
            if (res.data?.ok) {
                showToast(
                    `${t('email_inbox.sync_done', 'Synchronisation terminée')} : +${res.data.synced_new || 0} ${t('email_inbox.new_short', 'nouveaux')}, ${res.data.replies_detected || 0} ${t('email_inbox.replies_detected', 'réponses détectées')}`,
                    'success'
                )
            } else if (res.data?.error) {
                showToast(res.data.error, 'error')
            }
            await fetchMessages(filterTab)
        } catch (err) {
            showToast(err?.response?.data?.detail || t('common.error', 'Erreur de synchronisation.'), 'error')
        } finally {
            setSyncing(false)
        }
    }

    const handleOpenEmail = async (row) => {
        setSelectedEmail(row)
        setReplyBody('')
        setLoadingDetail(true)
        try {
            const res = await api.get(`/admin/email-inbox/messages/${row.id}`)
            if (res?.data) {
                setSelectedEmail(res.data)
                if (row.status === 'unread') {
                    void fetchMessages(filterTab)
                }
            }
        } catch (err) {
            showToast(t('emails.load_error', 'Erreur lors du chargement du contenu.'), 'error')
        } finally {
            setLoadingDetail(false)
        }
    }

    const handlePatchEmail = async (emailId, patchObj, toastMsg) => {
        try {
            await api.patch(`/admin/email-inbox/messages/${emailId}`, patchObj)
            if (toastMsg) showToast(toastMsg, 'success')
            if (selectedEmail && selectedEmail.id === emailId) {
                setSelectedEmail(prev => (prev ? { ...prev, ...patchObj } : prev))
            }
            await fetchMessages(filterTab)
        } catch (err) {
            showToast(err?.response?.data?.detail || t('common.error', 'Erreur'), 'error')
        }
    }

    const handleSendReply = async () => {
        if (!selectedEmail || !replyBody.trim()) return
        setSendingReply(true)
        try {
            await api.post(`/admin/email-inbox/messages/${selectedEmail.id}/reply`, {
                body: replyBody.trim(),
            })
            showToast(t('email_inbox.reply_sent', 'Réponse envoyée par e-mail avec succès.'), 'success')
            setReplyBody('')
            const detail = await api.get(`/admin/email-inbox/messages/${selectedEmail.id}`)
            if (detail?.data) setSelectedEmail(detail.data)
            await fetchMessages(filterTab)
        } catch (err) {
            showToast(err?.response?.data?.detail || t('common.error', 'Erreur lors de l\'envoi.'), 'error')
        } finally {
            setSendingReply(false)
        }
    }

    const handleConvertToQuote = async (row) => {
        if (row.work_order_id) {
            navigate(`/admin/work-orders/${row.work_order_id}`)
            return
        }
        setConvertingId(row.id)
        try {
            const res = await api.post(`/admin/email-inbox/messages/${row.id}/convert-quote`)
            if (res?.data?.work_order_id) {
                showToast(
                    `${t('email_inbox.quote_created', 'Devis créé')} ${res.data.quote_number || ''}`.trim(),
                    'success'
                )
                setSelectedEmail(null)
                navigate(`/admin/work-orders/${res.data.work_order_id}`)
            }
        } catch (err) {
            showToast(err?.response?.data?.detail || t('common.error', 'Erreur lors de la création du devis.'), 'error')
        } finally {
            setConvertingId(null)
        }
    }

    const formatDateTime = (isoString) => {
        if (!isoString) return '—'
        const d = new Date(isoString)
        return `${d.toLocaleDateString('fr-FR')} ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
    }

    const columns = useMemo(() => [
        {
            key: 'status',
            label: t('common.status', 'Statut'),
            sortable: true,
            render: (row) => {
                const overdue = isOverdue24h(row)
                const age = formatAgeCompact(row.received_at, t)
                if (row.status === 'unread') {
                    return (
                        <div className="flex flex-col items-start gap-1">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200/80 dark:border-rose-800/50 text-xs font-bold whitespace-nowrap">
                                <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                                {t('email_inbox.status_unread', 'Non lu')}
                            </span>
                            {overdue && (
                                <span className="text-[10.5px] font-extrabold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                                    ⚠ {age} {t('email_inbox.without_reply', 'sans réponse')}
                                </span>
                            )}
                        </div>
                    )
                }
                if (row.status === 'read') {
                    return (
                        <div className="flex flex-col items-start gap-1">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/50 text-xs font-bold whitespace-nowrap">
                                <MailOpen className="w-3.5 h-3.5" />
                                {t('email_inbox.status_unanswered', 'Lu · Sans réponse')}
                            </span>
                            <span className={`text-[10.5px] font-bold tabular-nums whitespace-nowrap ${overdue ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400'}`}>
                                {overdue ? '⚠ ' : ''}{t('email_inbox.waiting_since', 'depuis')} {age}
                            </span>
                        </div>
                    )
                }
                if (row.status === 'replied') {
                    return (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/50 text-xs font-bold whitespace-nowrap">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {t('email_inbox.status_replied', 'Répondu')}
                        </span>
                    )
                }
                if (row.status === 'converted') {
                    return (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-800/50 text-xs font-bold whitespace-nowrap">
                            <FilePlus2 className="w-3.5 h-3.5" />
                            {t('email_inbox.status_converted', 'Devis créé')}
                        </span>
                    )
                }
                return (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-slate-300 text-xs font-bold whitespace-nowrap">
                        <Archive className="w-3.5 h-3.5" />
                        {t('email_inbox.status_archived', 'Archivé')}
                    </span>
                )
            },
        },
        {
            key: 'from_name',
            label: t('common.client', 'Client / Expéditeur'),
            sortable: true,
            render: (row) => (
                <div className="min-w-0 max-w-[220px]">
                    <div className={`text-sm truncate ${row.status === 'unread' ? 'font-extrabold text-slate-900 dark:text-white' : 'font-semibold text-slate-800 dark:text-slate-100'}`}>
                        {row.from_name || row.from_email || '—'}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {row.from_email}
                    </div>
                </div>
            ),
        },
        {
            key: 'subject',
            label: t('common.subject', 'Objet & Aperçu'),
            sortable: true,
            render: (row) => (
                <div className="min-w-0 max-w-[340px]">
                    <div className="flex items-center gap-1.5">
                        <span className={`text-sm truncate ${row.status === 'unread' ? 'font-extrabold text-slate-900 dark:text-white' : 'font-semibold text-slate-800 dark:text-slate-200'}`}>
                            {row.subject || '(Sans objet)'}
                        </span>
                        {Array.isArray(row.attachments) && row.attachments.length > 0 && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-white/10 text-[10.5px] font-bold text-slate-600 dark:text-slate-300 shrink-0 tabular-nums">
                                <Paperclip className="w-3 h-3" />
                                {row.attachments.length}
                            </span>
                        )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {row.snippet || '—'}
                    </p>
                </div>
            ),
        },
        {
            key: 'received_at',
            label: t('common.date_time', 'Reçu le'),
            sortable: true,
            render: (row) => (
                <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                    {formatDateTime(row.received_at)}
                </div>
            ),
        },
        {
            key: 'replied_by_name',
            label: t('email_inbox.col_tracking', 'Suivi'),
            render: (row) => (
                <div className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
                    {row.replied_at ? (
                        <div className="text-emerald-700 dark:text-emerald-400 font-semibold whitespace-nowrap">
                            ✓ {row.replied_by_name || 'Admin'}
                            {row.reply_source === 'external_sent' && (
                                <span className="ml-1 text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/40">Gmail</span>
                            )}
                        </div>
                    ) : row.read_by_name ? (
                        <div className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {t('email_inbox.read_by', 'Lu par')} {row.read_by_name}
                        </div>
                    ) : (
                        <span className="text-slate-400">—</span>
                    )}
                </div>
            ),
        },
        {
            key: 'actions',
            label: t('common.actions', 'Actions'),
            render: (row) => (
                <div className="flex items-center gap-1.5">
                    <button
                        type="button"
                        onClick={() => void handleOpenEmail(row)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#262629] border border-slate-200 dark:border-white/15 text-slate-700 dark:text-slate-200 text-xs font-bold hover:border-[color:var(--tenant-accent)] hover:text-[color:var(--tenant-accent-on-light)] transition-colors cursor-pointer"
                        title={t('email_inbox.open_reply', 'Lire & Répondre')}
                    >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{t('common.view', 'Voir')}</span>
                    </button>

                    <button
                        type="button"
                        disabled={convertingId === row.id}
                        onClick={() => void handleConvertToQuote(row)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                            row.work_order_id
                                ? 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-800/50'
                                : 'bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] hover:opacity-90'
                        }`}
                        title={row.work_order_id ? t('email_inbox.open_quote', 'Ouvrir le devis') : t('email_inbox.create_quote', 'Créer un devis')}
                    >
                        {convertingId === row.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : row.work_order_id ? (
                            <ExternalLink className="w-3.5 h-3.5" />
                        ) : (
                            <FilePlus2 className="w-3.5 h-3.5" />
                        )}
                        <span className="whitespace-nowrap">
                            {row.work_order_id ? t('email_inbox.open_quote_short', 'Devis') : t('email_inbox.create_quote_short', '+ Devis')}
                        </span>
                    </button>
                </div>
            ),
        },
    ], [t, convertingId])

    const kpiCards = [
        {
            key: 'unread',
            label: t('email_inbox.kpi_unread', 'Non lus'),
            value: counts.unread || 0,
            icon: Mail,
            accent: 'text-rose-600 dark:text-rose-400',
            bg: 'bg-rose-50/80 dark:bg-rose-950/30 border-rose-200/80 dark:border-rose-800/40',
        },
        {
            key: 'unanswered',
            label: t('email_inbox.kpi_unanswered', 'Lus · Sans réponse'),
            value: counts.read_unanswered || 0,
            sub: counts.overdue_24h > 0 ? `${counts.overdue_24h} > 24h` : null,
            icon: Clock,
            accent: 'text-amber-600 dark:text-amber-400',
            bg: 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200/80 dark:border-amber-800/40',
        },
        {
            key: 'replied',
            label: t('email_inbox.kpi_replied', 'Répondus'),
            value: counts.replied || 0,
            icon: CheckCircle2,
            accent: 'text-emerald-600 dark:text-emerald-400',
            bg: 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200/80 dark:border-emerald-800/40',
        },
        {
            key: 'converted',
            label: t('email_inbox.kpi_converted', 'Devis créés'),
            value: counts.converted || 0,
            icon: FilePlus2,
            accent: 'text-sky-600 dark:text-sky-400',
            bg: 'bg-sky-50/80 dark:bg-sky-950/30 border-sky-200/80 dark:border-sky-800/40',
        },
        {
            key: 'quotes',
            label: t('email_inbox.kpi_total_quotes', 'Total demandes'),
            value: counts.total_quotes || 0,
            icon: Inbox,
            accent: 'text-[color:var(--tenant-accent-on-light)] dark:text-[color:var(--tenant-accent-text)]',
            bg: 'bg-slate-50 dark:bg-[#262629] border-slate-200/90 dark:border-white/10',
        },
    ]

    return (
        <div className="space-y-4">
            {/* Setup Required Banner when IMAP not yet configured */}
            {!loading && !configured && (
                <div className="rounded-[22px] bg-white dark:bg-[#1C1C1E] border border-slate-200/90 dark:border-white/10 p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-xs">
                    <div className="flex items-start gap-3.5">
                        <span className="w-11 h-11 rounded-2xl bg-[color:var(--tenant-accent-soft)] text-[color:var(--tenant-accent-on-light)] dark:text-[color:var(--tenant-accent-text)] flex items-center justify-center shrink-0">
                            <Mail className="w-5 h-5" />
                        </span>
                        <div>
                            <h3 className="text-base font-bold text-slate-900 dark:text-white">
                                {t('email_inbox.setup_banner_title', 'Connectez votre boîte e-mail (info@davidechape.be)')}
                            </h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-2xl">
                                {t('email_inbox.setup_banner_desc', 'Suivez automatiquement toutes les demandes de devis entrantes : non lues, lues sans réponse (>24h), répondues (y compris depuis Gmail/iPhone) et créez des devis en 1 clic.')}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => navigate('/admin/settings?tab=email_inbox')}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] text-sm font-bold shadow-sm hover:opacity-95 transition-all shrink-0 cursor-pointer whitespace-nowrap"
                    >
                        <Settings className="w-4 h-4" />
                        <span>{t('email_inbox.configure_btn', 'Configurer la boîte e-mail')}</span>
                    </button>
                </div>
            )}

            {/* Top Action Bar when configured */}
            {configured && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/40 font-bold">
                            <span className="w-2 h-2 rounded-full bg-emerald-500" />
                            {mailboxAddress}
                        </span>
                        {lastSyncAt && (
                            <span>
                                {t('email_inbox.last_sync', 'Dernière synchronisation :')} {formatDateTime(lastSyncAt)}
                            </span>
                        )}
                        {lastSyncError && (
                            <span className="text-rose-600 dark:text-rose-400 font-bold flex items-center gap-1">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                {lastSyncError}
                            </span>
                        )}
                    </div>

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setFilterTab(filterTab === 'all' ? 'quotes' : 'all')}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                                filterTab === 'all'
                                    ? 'bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] border-transparent'
                                    : 'bg-white dark:bg-[#262629] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-white/15'
                            }`}
                        >
                            {filterTab === 'all'
                                ? `${t('email_inbox.showing_all', 'Tous les e-mails')} (${counts.total_all || 0})`
                                : `${t('email_inbox.show_all_emails', 'Voir tous les e-mails')} (${counts.total_all || 0})`}
                        </button>
                        <button
                            type="button"
                            onClick={handleSyncNow}
                            disabled={syncing}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] text-xs font-bold shadow-xs hover:opacity-95 disabled:opacity-50 transition-all cursor-pointer"
                        >
                            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                            <span>{t('email_inbox.sync_short', 'Synchroniser')}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => navigate('/admin/settings?tab=email_inbox')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#262629] border border-slate-200 dark:border-white/15 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-50 transition-colors cursor-pointer"
                            title={t('email_inbox.configure_btn', 'Configurer la boîte e-mail')}
                        >
                            <Settings className="w-3.5 h-3.5" />
                        </button>
                    </div>
                </div>
            )}

            {/* 5 Clickable KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {kpiCards.map((card) => {
                    const Icon = card.icon
                    const isActive = filterTab === card.key
                    return (
                        <button
                            key={card.key}
                            type="button"
                            onClick={() => setFilterTab(card.key)}
                            className={`text-left rounded-2xl p-3.5 border transition-all cursor-pointer ${card.bg} ${
                                isActive ? 'ring-2 ring-[color:var(--tenant-accent)] shadow-sm' : 'hover:shadow-xs'
                            }`}
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-[11.5px] font-bold text-slate-600 dark:text-slate-300 truncate">
                                    {card.label}
                                </span>
                                <Icon className={`w-4 h-4 shrink-0 ${card.accent}`} />
                            </div>
                            <div className="mt-1.5 flex items-baseline justify-between gap-2">
                                <span className={`text-2xl font-black tabular-nums leading-none ${card.accent}`}>
                                    {card.value}
                                </span>
                                {card.sub && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-extrabold tabular-nums whitespace-nowrap">
                                        {card.sub}
                                    </span>
                                )}
                            </div>
                        </button>
                    )
                })}
            </div>

            {/* Standard DataTable */}
            <div className="bg-white dark:bg-[#1C1C1E] border border-slate-200/90 dark:border-white/10 rounded-[24px] shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] overflow-hidden flex flex-col">
                <DataTable
                    data={items}
                    columns={columns}
                    loading={loading}
                    searchable
                    searchPlaceholder={t('email_inbox.search_placeholder', 'Rechercher par client, e-mail, objet...')}
                    emptyText={
                        configured
                            ? t('email_inbox.empty', 'Aucune demande de devis dans cette catégorie.')
                            : t('email_inbox.empty_unconfigured', 'Connectez votre boîte e-mail dans Paramètres pour afficher les demandes de devis.')
                    }
                    defaultSortKey="received_at"
                    defaultSortDir="desc"
                />
            </div>

            {/* Apple Sheet Modal: Read Email + Direct Reply + Convert to Quote */}
            {selectedEmail && createPortal(
                <div
                    className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/50 backdrop-blur-md p-3 sm:p-5"
                    onClick={() => setSelectedEmail(null)}
                >
                    <div
                        className="w-full max-w-4xl max-h-[92vh] rounded-[24px] bg-white dark:bg-[#1C1C1E] border border-slate-200/90 dark:border-white/15 shadow-[0_32px_80px_-12px_rgba(15,23,42,0.45)] flex flex-col overflow-hidden"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Modal Header */}
                        <div className="px-5 py-4 border-b border-slate-200/80 dark:border-white/10 flex items-start justify-between gap-3 shrink-0 bg-slate-50/70 dark:bg-[#262629]/70">
                            <div className="min-w-0 flex-1">
                                <h3 className="text-base font-bold text-slate-900 dark:text-white leading-snug">
                                    {selectedEmail.subject || '(Sans objet)'}
                                </h3>
                                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                                    <span className="font-bold text-slate-900 dark:text-white">
                                        {selectedEmail.from_name || selectedEmail.from_email}
                                    </span>
                                    <span className="opacity-80">&lt;{selectedEmail.from_email}&gt;</span>
                                    <span className="tabular-nums opacity-75">{formatDateTime(selectedEmail.received_at)}</span>
                                </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                    type="button"
                                    disabled={convertingId === selectedEmail.id}
                                    onClick={() => void handleConvertToQuote(selectedEmail)}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] text-xs font-bold shadow-xs hover:opacity-95 cursor-pointer whitespace-nowrap"
                                >
                                    {convertingId === selectedEmail.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FilePlus2 className="w-3.5 h-3.5" />}
                                    <span>
                                        {selectedEmail.work_order_id
                                            ? t('email_inbox.open_quote', 'Ouvrir le devis')
                                            : t('email_inbox.create_quote', 'Créer un devis')}
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSelectedEmail(null)}
                                    className="w-8 h-8 rounded-full bg-slate-200/80 dark:bg-white/10 hover:bg-slate-300 dark:hover:bg-white/20 flex items-center justify-center text-slate-700 dark:text-slate-200 cursor-pointer"
                                    aria-label={t('common.close', 'Fermer')}
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            </div>
                        </div>

                        {/* Status & Quick Actions Bar */}
                        <div className="px-5 py-2.5 border-b border-slate-100 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-[#1C1C1E] shrink-0">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                                {selectedEmail.read_by_name && (
                                    <span className="text-slate-500 dark:text-slate-400">
                                        {t('email_inbox.read_by', 'Lu par')} <strong>{selectedEmail.read_by_name}</strong>
                                    </span>
                                )}
                                {selectedEmail.replied_at && (
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold">
                                        ✓ {t('email_inbox.replied_by', 'Répondu par')} {selectedEmail.replied_by_name || 'Admin'} ({formatDateTime(selectedEmail.replied_at)})
                                    </span>
                                )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => void handlePatchEmail(selectedEmail.id, { status: 'unread' }, t('email_inbox.marked_unread', 'Marqué comme non lu'))}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-white/10 hover:bg-slate-200 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                                >
                                    <RotateCcw className="w-3 h-3" />
                                    {t('email_inbox.mark_unread', 'Marquer non lu')}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handlePatchEmail(selectedEmail.id, { status: 'replied' }, t('email_inbox.marked_replied', 'Marqué comme répondu'))}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 text-xs font-semibold text-emerald-700 dark:text-emerald-300 cursor-pointer"
                                >
                                    <CheckCircle2 className="w-3 h-3" />
                                    {t('email_inbox.mark_replied', 'Marquer répondu')}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handlePatchEmail(
                                        selectedEmail.id,
                                        { is_quote_request: !selectedEmail.is_quote_request },
                                        selectedEmail.is_quote_request
                                            ? t('email_inbox.removed_from_quotes', 'Retiré des demandes de devis')
                                            : t('email_inbox.added_to_quotes', 'Classé comme demande de devis')
                                    )}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-white/10 hover:bg-slate-200 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                                >
                                    <Archive className="w-3 h-3" />
                                    {selectedEmail.is_quote_request
                                        ? t('email_inbox.not_a_quote', 'Pas une demande')
                                        : t('email_inbox.mark_as_quote', 'Marquer demande devis')}
                                </button>
                            </div>
                        </div>

                        {/* Scrollable Email Body */}
                        <div className="flex-1 overflow-y-auto p-5 space-y-4 min-h-0">
                            {Array.isArray(selectedEmail.attachments) && selectedEmail.attachments.length > 0 && (
                                <div className="flex flex-wrap gap-2">
                                    {selectedEmail.attachments.map((att, idx) => (
                                        <span
                                            key={idx}
                                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#262629] border border-slate-200 dark:border-white/10 text-xs font-semibold text-slate-700 dark:text-slate-200"
                                        >
                                            <Paperclip className="w-3.5 h-3.5 text-slate-400" />
                                            <span>{att.filename}</span>
                                            {att.size > 0 && (
                                                <span className="text-[10.5px] opacity-65 tabular-nums">
                                                    ({Math.max(1, Math.round(att.size / 1024))} KB)
                                                </span>
                                            )}
                                        </span>
                                    ))}
                                </div>
                            )}

                            {loadingDetail ? (
                                <div className="py-12 flex items-center justify-center">
                                    <Loader2 className="w-6 h-6 animate-spin text-[color:var(--tenant-accent)]" />
                                </div>
                            ) : selectedEmail.body_html ? (
                                <iframe
                                    title="Email Content"
                                    sandbox=""
                                    srcDoc={selectedEmail.body_html}
                                    className="w-full min-h-[260px] h-[340px] rounded-xl border border-slate-200 dark:border-white/10 bg-white"
                                />
                            ) : (
                                <pre className="whitespace-pre-wrap font-sans text-sm text-slate-800 dark:text-slate-200 bg-slate-50 dark:bg-[#262629] rounded-xl p-4 border border-slate-200/80 dark:border-white/10 leading-relaxed">
                                    {selectedEmail.body_text || selectedEmail.snippet || '—'}
                                </pre>
                            )}

                            {selectedEmail.reply_preview && (
                                <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200/80 dark:border-emerald-800/40 p-3.5">
                                    <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 mb-1">
                                        {t('email_inbox.last_reply_preview', 'Dernière réponse envoyée')}
                                    </div>
                                    <p className="text-xs text-emerald-900 dark:text-emerald-100">{selectedEmail.reply_preview}</p>
                                </div>
                            )}
                        </div>

                        {/* Direct Reply Composer */}
                        <div className="px-5 py-4 border-t border-slate-200/80 dark:border-white/10 bg-slate-50/80 dark:bg-[#262629]/80 shrink-0 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                    {t('email_inbox.direct_reply_title', 'Répondre directement depuis')} {mailboxAddress || 'info@davidechape.be'}
                                </span>
                                <div className="flex flex-wrap gap-1.5">
                                    {REPLY_TEMPLATES.map((tpl) => (
                                        <button
                                            key={tpl.id}
                                            type="button"
                                            onClick={() => setReplyBody(tpl.text)}
                                            className="px-2.5 py-1 rounded-full bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:border-[color:var(--tenant-accent)] cursor-pointer"
                                        >
                                            {tpl.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div className="flex flex-col sm:flex-row gap-2">
                                <textarea
                                    rows={3}
                                    value={replyBody}
                                    onChange={(e) => setReplyBody(e.target.value)}
                                    placeholder={t('email_inbox.reply_placeholder', 'Écrivez votre réponse au client...')}
                                    className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-accent)] resize-none"
                                />
                                <button
                                    type="button"
                                    disabled={sendingReply || !replyBody.trim()}
                                    onClick={() => void handleSendReply()}
                                    className="sm:self-end inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] text-sm font-bold shadow-sm hover:opacity-95 disabled:opacity-50 transition-all cursor-pointer shrink-0"
                                >
                                    {sendingReply ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                                    <span>{t('common.send', 'Envoyer')}</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </div>
    )
}
