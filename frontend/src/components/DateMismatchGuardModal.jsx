import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Calendar, Send, Loader2, ArrowRight } from 'lucide-react';

/**
 * Normalizes a date value ('YYYY-MM-DD', 'YYYY-MM-DDTHH:MM...', 'DD/MM/YYYY', 'DD.MM.YYYY')
 * into { iso: 'YYYY-MM-DD', display: 'DD/MM/YYYY' } or { iso: null, display: null }.
 */
export function parseFlexDate(raw) {
    if (!raw) return { iso: null, display: null };
    const str = String(raw).trim();
    if (!str) return { iso: null, display: null };

    // ISO YYYY-MM-DD...
    const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) {
        const [, y, m, d] = isoMatch;
        return { iso: `${y}-${m}-${d}`, display: `${d}/${m}/${y}` };
    }

    // DD/MM/YYYY or DD.MM.YYYY or DD-MM-YYYY (with 2 or 4 digit year)
    const euMatch = str.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
    if (euMatch) {
        const d = euMatch[1].padStart(2, '0');
        const m = euMatch[2].padStart(2, '0');
        const y = euMatch[3].length === 2 ? `20${euMatch[3]}` : euMatch[3];
        return { iso: `${y}-${m}-${d}`, display: `${d}/${m}/${y}` };
    }

    return { iso: null, display: str };
}

/**
 * Checks whether a work order has a client reschedule request whose requested date
 * does not match the currently scheduled date.
 */
export function getReminderDateMismatch(wo) {
    if (!wo) return { hasMismatch: false };

    const scheduled = parseFlexDate(wo.start_date || wo.deadline_date);
    const rawRequested = wo.prices?.reminder_requested_date || wo.reschedule_requested_date || null;
    const requested = parseFlexDate(rawRequested);

    // If the scheduled date already equals the client's requested date, there is no mismatch
    if (requested.iso && scheduled.iso && requested.iso === scheduled.iso) {
        return { hasMismatch: false };
    }

    // Ignore stale reminder_issue_at that predates the latest admin date change
    let issueIsStale = false;
    const issueAt = wo.prices?.reminder_issue_at;
    if (issueAt && Array.isArray(wo.date_history)) {
        let lastChangeTs = null;
        wo.date_history.forEach((h) => {
            if (h && h.action === 'changed_by_admin' && h.timestamp) {
                lastChangeTs = h.timestamp;
            }
        });
        if (lastChangeTs) {
            const tIssue = new Date(issueAt).getTime();
            const tChange = new Date(lastChangeTs).getTime();
            if (!isNaN(tIssue) && !isNaN(tChange) && tIssue < tChange) {
                issueIsStale = true;
            }
        }
    }

    const hasRescheduleFlag = !issueIsStale && Boolean(
        wo.reschedule_requested ||
        wo.prices?.reminder_issue_type === 'reschedule'
    );
    const datesDiffer = !issueIsStale && Boolean(requested.iso && scheduled.iso && requested.iso !== scheduled.iso);

    if (!hasRescheduleFlag && !datesDiffer) {
        return { hasMismatch: false };
    }

    return {
        hasMismatch: true,
        scheduledIso: scheduled.iso,
        scheduledDisplay: scheduled.display || '—',
        requestedIso: requested.iso,
        requestedDisplay: requested.display || null,
        issueMessage: wo.prices?.reminder_issue_message || wo.reschedule_reason || null,
    };
}

export default function DateMismatchGuardModal({
    open,
    wo,
    mismatch,
    busy = false,
    onCancel,
    onSendAnyway,
    onReschedule,
}) {
    const { t } = useTranslation();
    const [pickedDate, setPickedDate] = useState('');

    useEffect(() => {
        if (open && mismatch) {
            setPickedDate(mismatch.requestedIso || mismatch.scheduledIso || '');
        }
    }, [open, mismatch?.requestedIso, mismatch?.scheduledIso]);

    if (!open || !mismatch?.hasMismatch) return null;

    const pickedDisplay = parseFlexDate(pickedDate).display;

    return createPortal(
        <div
            className="fixed inset-0 z-[999999] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4 overscroll-contain"
            onClick={() => !busy && onCancel?.()}
        >
            <div
                className="w-full max-w-[440px] max-h-[90vh] overflow-y-auto overscroll-contain rounded-[24px] bg-white dark:bg-slate-900 border-[1.5px] border-amber-400/70 dark:border-amber-500/50 shadow-2xl p-5 space-y-4"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-start gap-3">
                    <span className="w-11 h-11 rounded-full bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
                        <AlertTriangle className="w-5 h-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                        <h3 className="text-[16.5px] font-black text-slate-900 dark:text-white leading-snug">
                            {t('planning.date_mismatch_title', 'Date différente de la demande client !')}
                        </h3>
                        <p className="text-[12.5px] font-medium text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                            {t(
                                'planning.date_mismatch_desc',
                                'La date actuellement planifiée ne correspond pas à la date souhaitée par le client. Voulez-vous reprogrammer le chantier ou envoyer quand même ?'
                            )}
                        </p>
                    </div>
                </div>

                {/* Comparison Card: Scheduled vs Client Requested */}
                <div className="rounded-[16px] bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/90 dark:border-amber-700/50 p-3.5 space-y-2.5">
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center">
                        <div className="rounded-xl bg-white dark:bg-slate-900/90 border border-slate-200/90 dark:border-slate-700 px-2.5 py-2">
                            <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                                {t('planning.date_mismatch_scheduled', 'Planifié')}
                            </p>
                            <p className="text-[15px] font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                                {mismatch.scheduledDisplay}
                            </p>
                        </div>
                        <ArrowRight className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                        <div className="rounded-xl bg-amber-500/15 dark:bg-amber-500/20 border border-amber-400/50 px-2.5 py-2">
                            <p className="text-[10.5px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                                {t('planning.date_mismatch_requested', 'Demandé client')}
                            </p>
                            <p className="text-[15px] font-black text-amber-900 dark:text-amber-200 tabular-nums mt-0.5">
                                {mismatch.requestedDisplay || t('planning.date_mismatch_unspecified', 'Autre date')}
                            </p>
                        </div>
                    </div>

                    {mismatch.issueMessage && (
                        <p className="text-[11.5px] font-semibold text-amber-900 dark:text-amber-200 bg-white/80 dark:bg-slate-900/60 px-3 py-1.5 rounded-lg border border-amber-300/50 truncate" title={mismatch.issueMessage}>
                            💬 {mismatch.issueMessage}
                        </p>
                    )}
                </div>

                {/* Inline Calendar Date Picker to Move Order Directly */}
                <div className="rounded-[14px] bg-slate-50 dark:bg-slate-800/80 border border-slate-200/90 dark:border-slate-700 p-3 space-y-2">
                    <label className="block text-[11.5px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        {t('planning.date_mismatch_pick_new', 'Nouvelle date pour déplacer le chantier')}
                    </label>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <input
                            type="date"
                            value={pickedDate}
                            onChange={(e) => setPickedDate(e.target.value)}
                            disabled={busy}
                            className="flex-1 min-w-0 h-11 sm:h-10 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-300/90 dark:border-slate-600 text-[16px] sm:text-[13.5px] font-bold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]/40 tabular-nums"
                        />
                        <button
                            type="button"
                            disabled={busy || !pickedDate}
                            onClick={() => onReschedule?.(pickedDate)}
                            className="h-11 sm:h-10 px-4 rounded-xl bg-[color:var(--tenant-bg)] hover:brightness-95 disabled:opacity-50 text-[color:var(--tenant-accent-fg,#ffffff)] text-[13px] font-extrabold inline-flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer whitespace-nowrap shrink-0"
                        >
                            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Calendar className="w-4 h-4 shrink-0" />}
                            <span>
                                {pickedDisplay
                                    ? `${t('planning.date_mismatch_move_btn', 'Reprogrammer')} (${pickedDisplay})`
                                    : t('planning.date_mismatch_move_btn', 'Reprogrammer')}
                            </span>
                        </button>
                    </div>
                </div>

                {/* Footer Actions */}
                <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2 pt-1">
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => onCancel?.()}
                        className="h-11 sm:h-10 px-4 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[13px] font-bold transition-colors cursor-pointer"
                    >
                        {t('common.cancel', 'Annuler')}
                    </button>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => onSendAnyway?.()}
                        className="h-11 sm:h-10 px-4 rounded-full bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-[13px] font-extrabold inline-flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer whitespace-nowrap"
                    >
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-3.5 h-3.5 shrink-0" />}
                        <span>
                            {t('planning.date_mismatch_send_anyway', 'Envoyer quand même')} ({mismatch.scheduledDisplay})
                        </span>
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
}
