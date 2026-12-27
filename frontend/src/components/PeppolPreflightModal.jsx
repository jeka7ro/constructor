import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, ShieldCheck, AlertTriangle, CheckCircle2, XCircle, FileCode, Send, Loader2, Globe } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'

export default function PeppolPreflightModal({ wo, onClose, onDownloadXml, onSendPeppol }) {
    const { t } = useTranslation()
    const [loading, setLoading] = useState(true)
    const [sending, setSending] = useState(false)
    const [data, setData] = useState(null)
    const [error, setError] = useState(null)

    useEffect(() => {
        if (!wo?.id) return
        let active = true
        const runCheck = async () => {
            try {
                setLoading(true)
                setError(null)
                const res = await api.get(`/admin/peppol/validate/${wo.id}?check_directory=true`)
                if (active) setData(res?.data || null)
            } catch (err) {
                if (active) setError(err?.response?.data?.detail || t('peppol.validate_error', 'Erreur lors de la validation Peppol'))
            } finally {
                if (active) setLoading(false)
            }
        }
        runCheck()
        return () => { active = false }
    }, [wo?.id])

    if (!wo) return null

    const handleSend = async () => {
        if (!onSendPeppol || sending) return
        try {
            setSending(true)
            await onSendPeppol(wo.id)
            onClose()
        } finally {
            setSending(false)
        }
    }

    const summary = data?.summary || {}
    const dir = data?.directory || null

    return createPortal(
        <div
            className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/50 backdrop-blur-md p-4 animate-in fade-in duration-150"
            onClick={() => !sending && onClose()}
        >
            <div
                className="w-full max-w-[540px] max-h-[90vh] overflow-y-auto overscroll-contain rounded-[24px] bg-[#F2F2F4] dark:bg-[#1C1C1E] text-slate-900 dark:text-white border border-slate-300/90 dark:border-zinc-700/80 shadow-2xl p-3.5"
                onClick={e => e.stopPropagation()}
            >
                <div className="rounded-[18px] bg-white dark:bg-[#141416] border border-slate-200/90 dark:border-zinc-800 p-5 space-y-4">
                    {/* Header */}
                    <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                                <ShieldCheck className="w-5 h-5" />
                            </div>
                            <div className="min-w-0">
                                <h3 className="text-[16px] font-bold tracking-tight text-slate-900 dark:text-white truncate">
                                    {t('peppol.preflight_title', 'Contrôle Peppol BIS 3.0 (EN 16931)')}
                                </h3>
                                <p className="text-[12.5px] font-semibold text-slate-500 dark:text-zinc-400 truncate">
                                    {wo.client_name || wo.title} {wo.invoice_number ? `• ${wo.invoice_number}` : ''}
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            className="w-8 h-8 rounded-full bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 flex items-center justify-center text-slate-500 dark:text-zinc-300 cursor-pointer shrink-0"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>

                    {loading ? (
                        <div className="py-10 flex flex-col items-center justify-center gap-2 text-slate-500">
                            <Loader2 className="w-6 h-6 animate-spin text-[color:var(--tenant-bg)]" />
                            <span className="text-[13px] font-medium">
                                {t('peppol.validating_msg', 'Validation UBL 2.1 et vérification sur directory.peppol.eu...')}
                            </span>
                        </div>
                    ) : error ? (
                        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[13px] font-semibold">
                            {error}
                        </div>
                    ) : data ? (
                        <>
                            {/* Live Peppol Directory Status */}
                            <div className={`p-3 rounded-[14px] border flex items-start gap-2.5 ${
                                dir?.registered
                                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
                                    : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
                            }`}>
                                <Globe className={`w-4.5 h-4.5 shrink-0 mt-0.5 ${dir?.registered ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`} />
                                <div className="min-w-0 text-[12.5px]">
                                    <p className="font-bold">
                                        {dir?.registered
                                            ? `${t('peppol.client_on_peppol', 'Client inscrit sur Peppol')} ✓ (${dir.participant_id})`
                                            : summary.client_vat
                                                ? `${t('peppol.client_not_found_peppol', 'Client non détecté dans l’annuaire Peppol')} (${summary.client_peppol_id || summary.client_vat})`
                                                : t('peppol.no_vat_to_check', 'Aucun numéro de TVA client à vérifier sur Peppol')}
                                    </p>
                                    {dir?.name && (
                                        <p className="text-[11.5px] opacity-85 mt-0.5">{dir.name} ({dir.country})</p>
                                    )}
                                </div>
                            </div>

                            {/* Invoice Arithmetic Summary */}
                            <div className="grid grid-cols-3 gap-2 p-3 rounded-[14px] bg-slate-50 dark:bg-zinc-900/70 border border-slate-200/80 dark:border-zinc-800 text-center">
                                <div>
                                    <p className="text-[10.5px] font-bold uppercase text-slate-400">{t('invoicing.net_ht', 'Net HT')}</p>
                                    <p className="text-[14px] font-extrabold tabular-nums whitespace-nowrap text-slate-900 dark:text-white mt-0.5">
                                        {Number(summary.total_net || 0).toFixed(2)} €
                                    </p>
                                </div>
                                <div>
                                    <p className="text-[10.5px] font-bold uppercase text-slate-400">
                                        TVA ({summary.tax_category || 'S'} · {summary.vat_percent ?? 0}%)
                                    </p>
                                    <p className="text-[14px] font-extrabold tabular-nums whitespace-nowrap text-slate-900 dark:text-white mt-0.5">
                                        {Number(summary.total_vat || 0).toFixed(2)} €
                                    </p>
                                </div>
                                <div>
                                    <p className="text-[10.5px] font-bold uppercase text-slate-400">{t('invoicing.total_ttc', 'Total TTC')}</p>
                                    <p className="text-[14px] font-extrabold tabular-nums whitespace-nowrap text-[color:var(--tenant-bg)] mt-0.5">
                                        {Number(summary.total_gross || 0).toFixed(2)} €
                                    </p>
                                </div>
                            </div>

                            {/* Blocking Errors */}
                            {Array.isArray(data.errors) && data.errors.length > 0 && (
                                <div className="space-y-1.5">
                                    <p className="text-[11.5px] font-extrabold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                                        {t('peppol.blocking_errors', 'Champs bloquants à corriger')} ({data.errors.length})
                                    </p>
                                    {data.errors.map((e, idx) => (
                                        <div key={idx} className="flex items-start gap-2 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-[12.5px] text-rose-800 dark:text-rose-200 font-medium">
                                            <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                                            <span>{e.message}</span>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {/* Warnings */}
                            {Array.isArray(data.warnings) && data.warnings.length > 0 && (
                                <div className="space-y-1.5">
                                    <p className="text-[11.5px] font-extrabold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                                        {t('peppol.warnings', 'Recommandations')} ({data.warnings.length})
                                    </p>
                                    {data.warnings.map((w, idx) => (
                                        <div key={idx} className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[12px] text-amber-900 dark:text-amber-200 font-medium">
                                            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                                            <span>{w.message}</span>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {/* Ready Banner */}
                            {data.ready && (
                                <div className="flex items-center gap-2 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-[13px] font-bold text-emerald-800 dark:text-emerald-200">
                                    <CheckCircle2 className="w-4.5 h-4.5 text-emerald-600 shrink-0" />
                                    <span>
                                        {t('peppol.ready_to_send', 'XML Peppol BIS 3.0 (UBL 2.1) 100% conforme — prêt pour transmission')} ({data.provider})
                                    </span>
                                </div>
                            )}
                        </>
                    ) : null}
                </div>

                {/* Footer Actions */}
                <div className="flex flex-wrap items-center gap-2 mt-3">
                    <button
                        type="button"
                        onClick={onClose}
                        className="flex-1 h-10 px-3.5 bg-white hover:bg-slate-100 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 border border-slate-300/90 dark:border-zinc-700 rounded-[14px] text-[13px] font-semibold cursor-pointer"
                    >
                        {t('common.close', 'Fermer')}
                    </button>
                    {onDownloadXml && (
                        <button
                            type="button"
                            onClick={() => onDownloadXml(wo)}
                            className="flex-1 h-10 px-3.5 bg-white hover:bg-indigo-50 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-indigo-700 dark:text-indigo-300 border border-indigo-300/80 dark:border-indigo-700/70 rounded-[14px] text-[13px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                            <FileCode className="w-4 h-4 shrink-0" />
                            <span>{t('invoicing.download_ubl_short', 'XML UBL 2.1')}</span>
                        </button>
                    )}
                    {onSendPeppol && (
                        <button
                            type="button"
                            disabled={loading || sending || !data?.ready}
                            onClick={handleSend}
                            className="flex-[1.3] h-10 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-[14px] text-[13px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                            <span>{t('peppol.send_now_btn', 'Envoyer sur Peppol')}</span>
                        </button>
                    )}
                </div>
            </div>
        </div>,
        document.body
    )
}
