import React, { useState, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../../lib/api'
import { Mail, Inbox, Send, CheckCircle, XCircle, CalendarDays, Eye, Loader2, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import DataTable from '../../components/DataTable'
import EmailInboxSection from '../../components/EmailInboxSection'

const EmailLogs = () => {
    const { t } = useTranslation()
    const [activeSection, setActiveSection] = useState('inbox') // 'inbox' | 'sent'
    const [logs, setLogs] = useState([])
    const [loading, setLoading] = useState(true)
    
    // Modal state
    const [selectedLog, setSelectedLog] = useState(null)
    const [modalHtml, setModalHtml] = useState('')
    const [loadingHtml, setLoadingHtml] = useState(false)

    const fetchLogs = async () => {
        setLoading(true)
        try {
            const res = await api.get(`/admin/emails?limit=1000&offset=0`)
            setLogs(res.data.items || [])
        } catch (error) {
            console.error("Failed to fetch email logs", error)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        fetchLogs()
    }, [])

    const viewHtmlContent = async (log) => {
        setSelectedLog(log)
        setLoadingHtml(true)
        try {
            const res = await api.get(`/admin/emails/${log.id}/content`)
            setModalHtml(res.data.html_content)
        } catch (e) {
            console.error(e)
            setModalHtml(`<p class="text-red-500">${t('emails.load_error', 'Erreur lors du chargement du contenu.')}</p>`)
        } finally {
            setLoadingHtml(false)
        }
    }

    const formatDate = (isoString) => {
        if (!isoString) return '-'
        const d = new Date(isoString)
        return d.toLocaleDateString('fr-FR') + ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    }

    const columns = useMemo(() => [
        {
            key: 'id',
            label: 'ID',
            sortable: true,
            render: (row) => <span className="tabular-nums text-xs text-slate-400">{row.id.substring(0,8)}</span>
        },
        {
            key: 'sent_at',
            label: t('common.date_time', 'Date / Heure'),
            sortable: true,
            render: (row) => (
                <div className="flex items-center gap-2 text-sm text-slate-700">
                    <CalendarDays className="w-4 h-4 text-slate-400" />
                    {formatDate(row.sent_at)}
                </div>
            )
        },
        {
            key: 'client_name',
            label: t('common.client', 'Client'),
            sortable: true,
            render: (row) => <span className="text-sm font-bold text-slate-700">{row.client_name || '-'}</span>
        },
        {
            key: 'client_email',
            label: t('common.email', 'E-mail'),
            sortable: true,
            render: (row) => <span className="text-sm text-slate-600 font-medium">{row.client_email || '-'}</span>
        },
        {
            key: 'subject',
            label: t('common.subject', 'Sujet'),
            sortable: true,
            render: (row) => (
                <span className="text-sm text-slate-700 truncate max-w-[200px] inline-block" title={row.subject}>
                    {row.subject || '-'}
                </span>
            )
        },
        {
            key: 'status',
            label: t('common.status', 'Statut'),
            sortable: true,
            render: (row) => (
                (['sent', 'delivered', 'success'].includes(row.status?.toLowerCase())) ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold tracking-wide uppercase">
                        <CheckCircle className="w-3.5 h-3.5" />
                        {t('emails.status_sent', 'Envoyé')}
                    </span>
                ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-50 text-red-700 text-xs font-bold tracking-wide uppercase" title={row.error_message}>
                        <XCircle className="w-3.5 h-3.5" />
                        {t('emails.status_failed', 'Échoué')}
                    </span>
                )
            )
        },
        {
            key: 'actions',
            label: t('common.actions', 'Actions'),
            render: (row) => (
                <button
                    onClick={() => viewHtmlContent(row)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 text-slate-600 text-xs font-bold rounded-lg hover:bg-slate-50 hover:text-blue-600 transition-colors shadow-sm"
                >
                    <Eye className="w-3.5 h-3.5" />
                    {t('emails.view_email', 'Voir l\'E-mail')}
                </button>
            )
        }
    ], [t])

    return (
        <div className="w-full space-y-5 relative">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <div className="flex items-center gap-3">
                        <h1 className="text-[28px] font-black text-slate-900 dark:text-white tracking-tight leading-none">
                            {activeSection === 'inbox'
                                ? t('email_inbox.page_title', 'E-mails & Demandes de Devis')
                                : t('emails.title', 'Journaux d\'E-mails')}
                        </h1>
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[15px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                            Live
                        </span>
                    </div>
                    <p className="text-[15.5px] font-medium text-slate-500 dark:text-slate-400 mt-1">
                        {activeSection === 'inbox'
                            ? t('email_inbox.page_subtitle', 'Suivi des demandes reçues par e-mail : non lues, sans réponse, répondues et converties en devis')
                            : t('emails.subtitle', 'Historique des e-mails envoyés depuis l\'application')}
                    </p>
                </div>

                {/* Apple Segmented Control: Demandes de Devis (Inbox) | E-mails Envoyés */}
                <div className="inline-flex items-center p-1 rounded-full bg-slate-100/90 dark:bg-[#262629] border border-slate-200/80 dark:border-white/10">
                    <button
                        type="button"
                        onClick={() => setActiveSection('inbox')}
                        className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                            activeSection === 'inbox'
                                ? 'bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] shadow-sm'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                    >
                        <Inbox className="w-4 h-4" />
                        <span>{t('email_inbox.tab_inbox', 'Boîte de réception Devis')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveSection('sent')}
                        className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                            activeSection === 'sent'
                                ? 'bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] shadow-sm'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                    >
                        <Send className="w-4 h-4" />
                        <span>{t('email_inbox.tab_sent', 'E-mails Envoyés')}</span>
                    </button>
                </div>
            </div>

            {activeSection === 'inbox' ? (
                <EmailInboxSection />
            ) : (
                <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-[24px] shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] overflow-hidden flex flex-col">
                    <DataTable
                        columns={columns}
                        data={logs}
                        loading={loading}
                        searchable
                        searchPlaceholder={t('common.search', 'Rechercher...')}
                        emptyText={t('emails.no_data', 'Aucun e-mail enregistré.')}
                        defaultSortKey="sent_at"
                        defaultSortDir="desc"
                    />
                </div>
            )}

            {/* Email Viewer Modal — Apple HIG System Sheet */}
            {selectedLog && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/45 backdrop-blur-md p-4 animate-in fade-in duration-200">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden relative">
                        <div className="flex items-center justify-between px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-b border-slate-200/85">
                            <div>
                                <h3 className="text-[17px] font-black text-slate-900 dark:text-white tracking-tight">{selectedLog.subject || t('emails.content_title', 'Contenu de l\'E-mail')}</h3>
                                <p className="text-xs font-medium text-slate-500 mt-0.5">{t('emails.to', 'À :')} {selectedLog.client_email}</p>
                            </div>
                            <button 
                                onClick={() => setSelectedLog(null)}
                                className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 border border-slate-300/80 flex items-center justify-center text-slate-500 transition-colors shadow-2xs"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        
                        <div className="flex-1 overflow-auto p-6 bg-slate-50 relative">
                            {loadingHtml ? (
                                <div className="flex items-center justify-center h-48">
                                    <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
                                </div>
                            ) : (
                                <div 
                                    className="bg-white p-6 rounded-xl shadow-sm border border-slate-200 email-preview-container"
                                    dangerouslySetInnerHTML={{ __html: modalHtml }}
                                />
                            )}
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </div>
    )
}

export default EmailLogs
