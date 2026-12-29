import { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import {
    Mail,
    ShieldCheck,
    KeyRound,
    CheckCircle2,
    AlertTriangle,
    RefreshCw,
    Save,
    ExternalLink,
    Loader2,
    PlugZap,
    Inbox,
} from 'lucide-react'
import api from '../lib/api'
import { useUIStore } from '../store/uiStore'

const PRESETS = {
    gmail: {
        label: 'Google Workspace / Gmail',
        imap_host: 'imap.gmail.com',
        imap_port: 993,
        smtp_host: 'smtp.gmail.com',
        smtp_port: 465,
    },
    outlook: {
        label: 'Microsoft 365 / Outlook',
        imap_host: 'outlook.office365.com',
        imap_port: 993,
        smtp_host: 'smtp.office365.com',
        smtp_port: 587,
    },
    custom: {
        label: 'Autre serveur IMAP',
        imap_host: '',
        imap_port: 993,
        smtp_host: '',
        smtp_port: 465,
    },
}

export default function EmailInboxSettingsPanel() {
    const { t } = useTranslation()
    const { showToast } = useUIStore()

    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const [testing, setTesting] = useState(false)
    const [syncing, setSyncing] = useState(false)
    const [testResult, setTestResult] = useState(null)

    const [form, setForm] = useState({
        enabled: false,
        provider: 'gmail',
        email_address: '',
        imap_host: 'imap.gmail.com',
        imap_port: 993,
        smtp_host: 'smtp.gmail.com',
        smtp_port: 465,
        app_password: '',
        has_password: false,
        sync_days: 30,
        auto_classify_quotes: true,
        extra_keywords: '',
        last_sync_at: null,
        last_sync_error: null,
        detected_sent_folder: null,
    })

    useEffect(() => {
        let active = true
        const load = async () => {
            try {
                const res = await api.get('/admin/email-inbox/settings')
                if (active && res?.data) {
                    setForm(prev => ({
                        ...prev,
                        ...res.data,
                        app_password: res.data.has_password ? '••••••••••••••••' : '',
                    }))
                }
            } catch (err) {
                console.error('Failed to load email inbox settings', err)
            } finally {
                if (active) setLoading(false)
            }
        }
        void load()
        return () => { active = false }
    }, [])

    const handleSelectProvider = (providerKey) => {
        const preset = PRESETS[providerKey] || PRESETS.custom
        setForm(prev => ({
            ...prev,
            provider: providerKey,
            imap_host: providerKey === 'custom' ? prev.imap_host : preset.imap_host,
            imap_port: preset.imap_port,
            smtp_host: providerKey === 'custom' ? prev.smtp_host : preset.smtp_host,
            smtp_port: preset.smtp_port,
        }))
        setTestResult(null)
    }

    const handleSave = async () => {
        setSaving(true)
        try {
            const payload = {
                enabled: form.enabled,
                provider: form.provider,
                email_address: form.email_address.trim(),
                imap_host: form.imap_host.trim(),
                imap_port: form.imap_port,
                smtp_host: form.smtp_host.trim(),
                smtp_port: form.smtp_port,
                app_password: form.app_password,
                sync_days: form.sync_days,
                auto_classify_quotes: form.auto_classify_quotes,
                extra_keywords: form.extra_keywords,
            }
            const res = await api.put('/admin/email-inbox/settings', payload)
            if (res?.data) {
                setForm(prev => ({
                    ...prev,
                    ...res.data,
                    app_password: res.data.has_password ? '••••••••••••••••' : '',
                }))
            }
            showToast(t('email_inbox.settings_saved', 'Configuration e-mail enregistrée avec succès.'), 'success')
        } catch (err) {
            showToast(err?.response?.data?.detail || t('common.error', 'Erreur lors de l\'enregistrement.'), 'error')
        } finally {
            setSaving(false)
        }
    }

    const handleTestConnection = async () => {
        setTesting(true)
        setTestResult(null)
        try {
            const res = await api.post('/admin/email-inbox/test-connection', {
                provider: form.provider,
                email_address: form.email_address.trim(),
                imap_host: form.imap_host.trim(),
                imap_port: form.imap_port,
                smtp_host: form.smtp_host.trim(),
                smtp_port: form.smtp_port,
                app_password: form.app_password,
            })
            setTestResult(res.data)
            if (res.data?.ok) {
                showToast(t('email_inbox.test_ok', 'Connexion IMAP & SMTP réussie !'), 'success')
            } else {
                showToast(res.data?.message || t('email_inbox.test_failed', 'Échec de connexion.'), 'error')
            }
        } catch (err) {
            const msg = err?.response?.data?.detail || t('email_inbox.test_failed', 'Échec de connexion.')
            setTestResult({ ok: false, message: msg })
            showToast(msg, 'error')
        } finally {
            setTesting(false)
        }
    }

    const handleSyncNow = async () => {
        setSyncing(true)
        try {
            const res = await api.post('/admin/email-inbox/sync')
            if (res.data?.ok) {
                showToast(
                    `${t('email_inbox.sync_done', 'Synchronisation terminée')} : +${res.data.synced_new || 0} ${t('email_inbox.new_short', 'nouveaux')}, ${res.data.replies_detected || 0} ${t('email_inbox.replies_detected', 'réponses détectées')}`,
                    'success'
                )
                const refreshed = await api.get('/admin/email-inbox/settings')
                if (refreshed?.data) {
                    setForm(prev => ({
                        ...prev,
                        ...refreshed.data,
                        app_password: refreshed.data.has_password ? '••••••••••••••••' : '',
                    }))
                }
            } else {
                showToast(res.data?.error || res.data?.reason || t('email_inbox.sync_skipped', 'Synchronisation ignorée (vérifiez que la boîte est activée).'), 'error')
            }
        } catch (err) {
            showToast(err?.response?.data?.detail || t('common.error', 'Erreur de synchronisation.'), 'error')
        } finally {
            setSyncing(false)
        }
    }

    if (loading) {
        return (
            <div className="py-12 flex items-center justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-[color:var(--tenant-accent)]" />
            </div>
        )
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2.5">
                        <span className="w-9 h-9 rounded-2xl bg-[color:var(--tenant-accent-soft)] text-[color:var(--tenant-accent-on-light)] dark:text-[color:var(--tenant-accent-text)] flex items-center justify-center shrink-0">
                            <Inbox className="w-5 h-5" />
                        </span>
                        <div>
                            <h2 className="text-lg font-bold text-slate-900 dark:text-white tracking-tight">
                                {t('email_inbox.settings_title', 'Boîte E-mail · Suivi des Demandes de Devis (IMAP)')}
                            </h2>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                                {t('email_inbox.settings_subtitle', 'Lecture seule sécurisée (PEEK) — détecte automatiquement les demandes non lues, lues sans réponse et les réponses envoyées depuis Gmail / Outlook.')}
                            </p>
                        </div>
                    </div>
                </div>

                {/* Enable Switch */}
                <label className="inline-flex items-center gap-3 px-3.5 py-2 rounded-2xl bg-slate-50 dark:bg-[#262629] border border-slate-200/90 dark:border-white/10 cursor-pointer select-none">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                        {form.enabled
                            ? t('email_inbox.status_active', 'Synchronisation active')
                            : t('email_inbox.status_inactive', 'Désactivé')}
                    </span>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={form.enabled}
                        onClick={() => setForm(prev => ({ ...prev, enabled: !prev.enabled }))}
                        className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer ${
                            form.enabled ? 'bg-[color:var(--tenant-accent)]' : 'bg-slate-300 dark:bg-zinc-600'
                        }`}
                    >
                        <span
                            className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                                form.enabled ? 'translate-x-5' : 'translate-x-0'
                            }`}
                        />
                    </button>
                </label>
            </div>

            {/* Security Guarantee Banner */}
            <div className="rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200/80 dark:border-emerald-800/40 px-4 py-3 flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="text-xs text-emerald-900 dark:text-emerald-200 space-y-0.5">
                    <p className="font-bold">
                        {t('email_inbox.security_title', 'Sécurité maximale · Mode lecture seule (IMAP PEEK) & chiffrement AES')}
                    </p>
                    <p className="opacity-85">
                        {t('email_inbox.security_desc', 'Votre mot de passe d\'application est chiffré en base de données. L\'application ne supprime, ne déplace et ne modifie jamais vos e-mails dans Gmail.')}
                    </p>
                </div>
            </div>

            {/* Provider Presets */}
            <div className="space-y-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {t('email_inbox.provider_label', 'Fournisseur de messagerie')}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {Object.entries(PRESETS).map(([key, item]) => {
                        const isActive = form.provider === key
                        return (
                            <button
                                key={key}
                                type="button"
                                onClick={() => handleSelectProvider(key)}
                                className={`px-3.5 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                                    isActive
                                        ? 'border-[color:var(--tenant-accent)] bg-[color:var(--tenant-accent-soft)] text-slate-900 dark:text-white shadow-xs'
                                        : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#262629] text-slate-600 dark:text-slate-300 hover:border-slate-300'
                                }`}
                            >
                                <div className="text-xs font-bold">{item.label}</div>
                                <div className="text-[11px] opacity-70 truncate mt-0.5">
                                    {item.imap_host || t('email_inbox.custom_hint', 'Serveur IMAP/SMTP manuel')}
                                </div>
                            </button>
                        )
                    })}
                </div>
            </div>

            {/* Google App Password 3-Step Mini Guide */}
            {form.provider === 'gmail' && (
                <div className="rounded-2xl bg-slate-50 dark:bg-[#262629] border border-slate-200/90 dark:border-white/10 p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                            <KeyRound className="w-4 h-4 text-[color:var(--tenant-accent-on-light)] dark:text-[color:var(--tenant-accent-text)]" />
                            {t('email_inbox.gmail_guide_title', 'Comment obtenir votre App Password Google (30 secondes)')}
                        </span>
                        <a
                            href="https://myaccount.google.com/apppasswords"
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-bold text-[color:var(--tenant-accent-on-light)] dark:text-[color:var(--tenant-accent-text)] hover:underline"
                        >
                            <span>myaccount.google.com/apppasswords</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                    </div>
                    <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-1 list-decimal list-inside">
                        <li>{t('email_inbox.gmail_step1', 'Connectez-vous sur le compte Google de votre boîte (ex: info@davidechape.be) avec la validation en 2 étapes activée.')}</li>
                        <li>{t('email_inbox.gmail_step2', 'Ouvrez App Passwords, saisissez « Davide Chape App » et cliquez sur Créer pour générer le code de 16 lettres.')}</li>
                        <li>{t('email_inbox.gmail_step3', 'Collez le code ci-dessous et cliquez sur Tester la connexion puis Enregistrer.')}</li>
                    </ol>
                </div>
            )}

            {/* Main Credentials Form */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
                        {t('email_inbox.email_address', 'Adresse e-mail')}
                    </label>
                    <input
                        type="email"
                        value={form.email_address}
                        onChange={(e) => setForm(prev => ({ ...prev, email_address: e.target.value }))}
                        placeholder="info@davidechape.be"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-accent)]"
                    />
                </div>

                <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-between">
                        <span>{t('email_inbox.app_password', 'Mot de passe d\'application (App Password)')}</span>
                        {form.has_password && (
                            <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                                {t('email_inbox.password_saved_badge', 'Chiffré et enregistré')}
                            </span>
                        )}
                    </label>
                    <input
                        type="password"
                        autoComplete="new-password"
                        value={form.app_password}
                        onFocus={(e) => {
                            if (e.target.value.startsWith('••')) {
                                setForm(prev => ({ ...prev, app_password: '' }))
                            }
                        }}
                        onChange={(e) => setForm(prev => ({ ...prev, app_password: e.target.value }))}
                        placeholder="xxxx xxxx xxxx xxxx"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-accent)]"
                    />
                </div>

                <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
                        {t('email_inbox.imap_host', 'Serveur IMAP (réception)')}
                    </label>
                    <div className="flex gap-2">
                        <input
                            type="text"
                            value={form.imap_host}
                            onChange={(e) => setForm(prev => ({ ...prev, imap_host: e.target.value }))}
                            placeholder="imap.gmail.com"
                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-accent)]"
                        />
                        <input
                            type="number"
                            value={form.imap_port}
                            onChange={(e) => setForm(prev => ({ ...prev, imap_port: e.target.value }))}
                            className="w-24 px-3 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-sm tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-accent)]"
                        />
                    </div>
                </div>

                <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
                        {t('email_inbox.smtp_host', 'Serveur SMTP (réponse directe)')}
                    </label>
                    <div className="flex gap-2">
                        <input
                            type="text"
                            value={form.smtp_host}
                            onChange={(e) => setForm(prev => ({ ...prev, smtp_host: e.target.value }))}
                            placeholder="smtp.gmail.com"
                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-accent)]"
                        />
                        <input
                            type="number"
                            value={form.smtp_port}
                            onChange={(e) => setForm(prev => ({ ...prev, smtp_port: e.target.value }))}
                            className="w-24 px-3 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-sm tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-accent)]"
                        />
                    </div>
                </div>

                <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
                        {t('email_inbox.sync_days', 'Historique initial à importer (jours)')}
                    </label>
                    <input
                        type="number"
                        min="1"
                        max="180"
                        value={form.sync_days}
                        onChange={(e) => setForm(prev => ({ ...prev, sync_days: e.target.value }))}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-sm tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-accent)]"
                    />
                </div>

                <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
                        {t('email_inbox.extra_keywords', 'Mots-clés supplémentaires (séparés par virgule)')}
                    </label>
                    <input
                        type="text"
                        value={form.extra_keywords}
                        onChange={(e) => setForm(prev => ({ ...prev, extra_keywords: e.target.value }))}
                        placeholder="chape liquide, isolation PUR, urgent..."
                        className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/15 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-accent)]"
                    />
                </div>
            </div>

            {/* Auto-classify toggle */}
            <label className="flex items-center gap-3 cursor-pointer select-none">
                <input
                    type="checkbox"
                    checked={Boolean(form.auto_classify_quotes)}
                    onChange={(e) => setForm(prev => ({ ...prev, auto_classify_quotes: e.target.checked }))}
                    className="w-4 h-4 rounded accent-[color:var(--tenant-accent)]"
                />
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    {t('email_inbox.auto_classify_label', 'Filtrer automatiquement les demandes de devis (FR / NL / EN / RO) et écarter les newsletters / notifications automatiques')}
                </span>
            </label>

            {/* Live Connection Test Result */}
            {testResult && (
                <div
                    className={`rounded-2xl px-4 py-3 border text-xs font-semibold flex items-center gap-2.5 ${
                        testResult.ok
                            ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/50 text-emerald-800 dark:text-emerald-200'
                            : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/50 text-rose-800 dark:text-rose-200'
                    }`}
                >
                    {testResult.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
                    <span>{testResult.message}</span>
                </div>
            )}

            {/* Last sync metadata */}
            {(form.last_sync_at || form.last_sync_error) && (
                <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-3 tabular-nums">
                    {form.last_sync_at && (
                        <span>
                            {t('email_inbox.last_sync', 'Dernière synchronisation :')}{' '}
                            <strong className="text-slate-700 dark:text-slate-200">
                                {new Date(form.last_sync_at).toLocaleString('fr-FR')}
                            </strong>
                        </span>
                    )}
                    {form.detected_sent_folder && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-white/10 text-[11px] font-semibold">
                            Sent : {form.detected_sent_folder}
                        </span>
                    )}
                    {form.last_sync_error && (
                        <span className="text-rose-600 dark:text-rose-400 font-semibold">
                            {form.last_sync_error}
                        </span>
                    )}
                </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200/80 dark:border-white/10">
                <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] font-bold text-sm shadow-sm hover:opacity-95 disabled:opacity-50 transition-all cursor-pointer"
                >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    <span>{t('common.save', 'Enregistrer')}</span>
                </button>

                <button
                    type="button"
                    onClick={handleTestConnection}
                    disabled={testing || !form.email_address}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white dark:bg-[#262629] border border-slate-200 dark:border-white/15 text-slate-700 dark:text-slate-200 font-bold text-sm hover:bg-slate-50 dark:hover:bg-white/10 disabled:opacity-50 transition-all cursor-pointer"
                >
                    {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlugZap className="w-4 h-4" />}
                    <span>{t('email_inbox.test_connection', 'Tester la connexion')}</span>
                </button>

                <button
                    type="button"
                    onClick={handleSyncNow}
                    disabled={syncing || !form.enabled || !form.has_password}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white dark:bg-[#262629] border border-slate-200 dark:border-white/15 text-slate-700 dark:text-slate-200 font-bold text-sm hover:bg-slate-50 dark:hover:bg-white/10 disabled:opacity-50 transition-all cursor-pointer"
                >
                    {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                    <span>{t('email_inbox.sync_now', 'Synchroniser maintenant')}</span>
                </button>
            </div>
        </div>
    )
}
